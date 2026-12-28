#!/usr/bin/env python3
"""ARENA client for RAGtron. Requires only Python 3.10+."""

import argparse
import base64
import getpass
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4
import webbrowser
from zipfile import BadZipFile, ZipFile


SESSION = Path(".arena/session.json")
STARTER = Path("r1")
R3_STARTER = Path("r3")
KIT_FILES = {"config.yaml", "CHEATSHEET.md", "corpus.jsonl", "practice.jsonl", "retriever.py"}
SABOTAGE_FILES = {"CHEATSHEET.md", "check.py", "pipeline/__init__.py", "pipeline/documents.py", "pipeline/chunks.py", "pipeline/encoding.py"}
CALLBACK_PATH = "/arena/callback"
MAX_CALLBACK_BYTES = 4096
MAX_TOKEN_LENGTH = 512
DEFAULT_LOGIN_TIMEOUT = 180
TEAM_PATTERN = re.compile(r"^[a-zA-Z0-9_-]{1,20}$")
PIN_PATTERN = re.compile(r"^\d{6}$")
GUARD_FILES = {"CHEATSHEET.md", "guard.py", "harness.py", "practice.jsonl"}
EVIDENCE_KIT_FILES = GUARD_FILES | {"ARCHIVE.md", "attack.txt"}


def request(server, route, body, *, binary=False):
    http_request = Request(server + route, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    try:
        with urlopen(http_request, timeout=25) as response:
            if binary:
                data = response.read(12 * 1024 * 1024 + 1)
                if len(data) > 12 * 1024 * 1024:
                    raise ValueError("Starter exceeds the download size limit.")
                return data
            return json.load(response)
    except HTTPError as error:
        payload = error.read().decode(errors="replace")
        try:
            message = json.loads(payload)["error"]
        except (ValueError, KeyError, TypeError):
            message = f"Server returned HTTP {error.code}."
        raise ValueError(message) from error
    except URLError as error:
        raise ValueError(f"Cannot connect to ARENA at {server}: {error.reason}") from error


def save_session(session):
    SESSION.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=SESSION.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(session, stream)
        temporary.replace(SESSION)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _validate_login_target(server, room, team):
    host = urlsplit(server)
    if host.scheme not in {"http", "https"} or not host.hostname or host.username or host.query or host.fragment or host.path not in {"", "/"}:
        raise ValueError("Provide the base ARENA URL, for example http://localhost:3000.")
    if not PIN_PATTERN.fullmatch(room):
        raise ValueError("Provide a six-digit room PIN.")
    if not TEAM_PATTERN.fullmatch(team):
        raise ValueError("Use 1-20 letters, digits, underscores or hyphens for the team name.")
    return server.rstrip("/"), f"{host.scheme}://{host.netloc}"


def start_callback_server(expected_origin, expected_room, expected_team, expected_state, port=0, timeout=DEFAULT_LOGIN_TIMEOUT):
    if not isinstance(port, int) or isinstance(port, bool) or not (0 <= port <= 65535):
        raise ValueError("Callback port must be between 0 and 65535.")
    if not isinstance(timeout, (int, float)) or timeout <= 0 or timeout > 600:
        raise ValueError("Login timeout must be between 1 and 600 seconds.")

    lock = threading.Lock()
    done_event = threading.Event()
    deadline = time.monotonic() + float(timeout)
    state_holder = {"done": False, "cancelled": False, "token": None}

    class CallbackHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):  # noqa: A002
            # Never log callback requests, headers, states, or tokens.
            return

        def _drain_small_body(self):
            raw_length = self.headers.get("Content-Length")
            try:
                length = int(raw_length) if raw_length is not None else 0
            except ValueError:
                return
            # Bound draining so large/malicious bodies cannot stall the handler,
            # while small rejected payloads still receive their HTTP response cleanly on Windows.
            if 0 < length <= 65536:
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 8192))
                    if not chunk:
                        break
                    remaining -= len(chunk)

        def _send_json(self, status, payload, origin=None):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Max-Age", "60")
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
            self.close_connection = True

        def _check_origin(self):
            origin = self.headers.get("Origin")
            if not origin or origin != expected_origin:
                return None
            return origin

        def _reject_disallowed(self):
            origin = self._check_origin()
            self._send_json(405, {"error": "Method not allowed."}, origin)

        def do_GET(self):  # noqa: N802
            self._reject_disallowed()

        def do_PUT(self):  # noqa: N802
            self._reject_disallowed()

        def do_DELETE(self):  # noqa: N802
            self._reject_disallowed()

        def do_HEAD(self):  # noqa: N802
            self.send_response(405)
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()

        def do_OPTIONS(self):  # noqa: N802
            if urlsplit(self.path).path != CALLBACK_PATH:
                self._send_json(404, {"error": "Callback route not found."})
                return
            origin = self._check_origin()
            if not origin:
                self._send_json(403, {"error": "Origin not permitted."})
                return
            if time.monotonic() >= deadline:
                self._send_json(410, {"error": "Callback expired."}, origin)
                return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "60")
            self.send_header("Vary", "Origin")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()

        def do_POST(self):  # noqa: N802
            parsed = urlsplit(self.path)
            if parsed.path != CALLBACK_PATH or parsed.query:
                self._drain_small_body()
                self._send_json(404, {"error": "Callback route not found."})
                return
            origin = self._check_origin()
            if not origin:
                self._drain_small_body()
                self._send_json(403, {"error": "Origin not permitted."})
                return
            if time.monotonic() >= deadline:
                self._drain_small_body()
                self._send_json(410, {"error": "Callback expired."}, origin)
                return
            with lock:
                if state_holder["done"]:
                    self._drain_small_body()
                    self._send_json(409, {"error": "Callback already completed."}, origin)
                    return

            content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if content_type != "application/json":
                self._drain_small_body()
                self._send_json(415, {"error": "JSON content type required."}, origin)
                return
            raw_length = self.headers.get("Content-Length")
            try:
                length = int(raw_length) if raw_length is not None else -1
            except ValueError:
                length = -1
            if length <= 0:
                self._send_json(400, {"error": "Valid Content-Length required."}, origin)
                return
            if length > MAX_CALLBACK_BYTES:
                self._drain_small_body()
                self._send_json(413, {"error": "Callback payload exceeds size limit."}, origin)
                return
            raw_body = self.rfile.read(length)
            if len(raw_body) != length:
                self._send_json(400, {"error": "Incomplete callback body."}, origin)
                return
            try:
                payload = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                self._send_json(400, {"error": "Invalid JSON payload."}, origin)
                return
            if not isinstance(payload, dict):
                self._send_json(400, {"error": "JSON object required."}, origin)
                return

            received_state = payload.get("state")
            if not isinstance(received_state, str) or not hmac.compare_digest(received_state, expected_state):
                self._send_json(403, {"error": "Invalid callback state."}, origin)
                return
            if payload.get("room") != expected_room or payload.get("player") != expected_team:
                self._send_json(400, {"error": "Callback identity mismatch."}, origin)
                return

            if payload.get("cancelled") is True:
                with lock:
                    if state_holder["done"]:
                        self._send_json(409, {"error": "Callback already completed."}, origin)
                        return
                    state_holder["done"] = True
                    state_holder["cancelled"] = True
                    done_event.set()
                self._send_json(200, {"ok": True, "cancelled": True}, origin)
                return

            token = payload.get("teamToken")
            if (
                not isinstance(token, str)
                or not token
                or len(token) > MAX_TOKEN_LENGTH
                or any(char.isspace() for char in token)
            ):
                self._send_json(400, {"error": "Valid team token required."}, origin)
                return

            with lock:
                if state_holder["done"]:
                    self._send_json(409, {"error": "Callback already completed."}, origin)
                    return
                if time.monotonic() >= deadline:
                    self._send_json(410, {"error": "Callback expired."}, origin)
                    return
                state_holder["done"] = True
                state_holder["token"] = token
                done_event.set()
            self._send_json(200, {"ok": True}, origin)

    server = ThreadingHTTPServer(("127.0.0.1", port), CallbackHandler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
    thread.start()
    return server, thread, done_event, state_holder, deadline


def browser_login(server, expected_origin, room, team, *, callback_port=0, timeout=DEFAULT_LOGIN_TIMEOUT, open_browser=True):
    state = secrets.token_urlsafe(32)
    callback_server, thread, done_event, state_holder, deadline = start_callback_server(
        expected_origin, room, team, state, port=callback_port, timeout=timeout,
    )
    actual_port = callback_server.server_address[1]
    handoff_query = urlencode({
        "room": room,
        "team": team,
        "callbackPort": actual_port,
        "state": state,
    })
    handoff_url = f"{server}/?{handoff_query}"
    try:
        print(f"Waiting for browser authentication for {team} in room {room} on 127.0.0.1:{actual_port}...", flush=True)
        if open_browser:
            opened = webbrowser.open(handoff_url)
            if not opened:
                print(f"Open this URL in your browser to continue:\n{handoff_url}", flush=True)
        else:
            print(f"Open this URL in your browser to continue:\n{handoff_url}", flush=True)
        remaining = max(0.0, deadline - time.monotonic())
        if not done_event.wait(timeout=remaining):
            raise ValueError("Browser authentication timed out.")
        if state_holder["cancelled"]:
            raise ValueError("Browser authentication was cancelled.")
        token = state_holder["token"]
        if not token:
            raise ValueError("Browser authentication did not return a team token.")
        return token
    finally:
        callback_server.shutdown()
        callback_server.server_close()
        thread.join(timeout=2.0)


def login(args):
    server, expected_origin = _validate_login_target(args.server, args.room, args.team)
    lobby = request(server, "/api/room", {"action": "get", "pin": args.room})
    if lobby["room"]["eventId"] != "ragtron":
        raise ValueError("That room is not running RAGtron.")
    if args.resume:
        token = getpass.getpass("Team token: ")
        request(server, "/api/room", {
            "action": "reconnect", "pin": args.room, "player": args.team, "teamToken": token,
        })
    else:
        token = browser_login(
            server,
            expected_origin,
            args.room,
            args.team,
            callback_port=getattr(args, "callback_port", 0),
            timeout=getattr(args, "timeout", DEFAULT_LOGIN_TIMEOUT),
            open_browser=not getattr(args, "no_browser", False),
        )
    save_session({"server": server, "room": args.room, "player": args.team, "teamToken": token})
    print(f"Signed in as {args.team} in room {args.room}.")


def connection():
    if not SESSION.is_file():
        raise ValueError("Run arena login first.")
    return json.loads(SESSION.read_text(encoding="utf-8"))


def arena_request(session, action, *, binary=False, **fields):
    identity = {key: session[key] for key in ("room", "player", "teamToken")}
    return request(session["server"], "/api/ragtron", {"action": action, **identity, **fields}, binary=binary)


def pull(round_id):
    destination = Path(round_id)
    expected = {"r1": KIT_FILES, "r2": SABOTAGE_FILES, "r4": GUARD_FILES}[round_id]
    if destination.exists():
        raise ValueError(f"{round_id} already exists. Move it aside before downloading another starter.")
    data = arena_request(connection(), "starter", binary=True, round=round_id)
    with ZipFile(io.BytesIO(data)) as archive:
        files = archive.infolist()
        if round_id == "r4" and {item.filename for item in files} == EVIDENCE_KIT_FILES:
            expected = EVIDENCE_KIT_FILES
        if len(files) != len(expected) or {item.filename for item in files} != expected:
            raise ValueError("ARENA returned an unexpected starter layout.")
        if sum(item.file_size for item in files) > 24 * 1024 * 1024:
            raise ValueError("Unpacked starter exceeds the size limit.")
        contents = {item.filename: archive.read(item) for item in files}
    with TemporaryDirectory(prefix=".ragtron-pull-", dir=destination.parent) as directory:
        staging = Path(directory)
        for name, content in contents.items():
            target = staging / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        staging.rename(destination)
    if round_id == "r1":
        print("Starter downloaded to r1. Edit r1/config.yaml and run arena run r1.")
    elif round_id == "r2":
        print("Starter downloaded to r2. Run arena check r2 while repairing the pipeline.")
    else:
        print("Starter downloaded to r4. Edit r4/guard.py and run python r4/harness.py r4/practice.jsonl --guard r4/guard.py.")


def check_sabotage():
    if not Path("r2/check.py").is_file():
        raise ValueError("Run arena pull r2 first.")
    try:
        completed = subprocess.run([sys.executable, "-B", "check.py"], cwd="r2", timeout=20, check=False)
    except subprocess.TimeoutExpired as error:
        raise ValueError("The Round 2 practice checks exceeded 20 seconds.") from error
    raise SystemExit(completed.returncode)


def starter_engine():
    if not (STARTER / "retriever.py").is_file():
        raise ValueError("Run arena pull r1 first.")
    sys.path.insert(0, str(STARTER.resolve()))
    import retriever
    return retriever


def practice():
    engine = starter_engine()
    config = engine.load_config(STARTER / "config.yaml")
    corpus = engine.read_jsonl(STARTER / "corpus.jsonl")
    result = engine.evaluate(engine.Retriever(corpus, config), engine.read_jsonl(STARTER / "practice.jsonl"))
    print(f"Practice recall@5: {result['hits']}/{result['total']} ({result['hits'] / result['total']:.1%})")


def submit():
    session = connection()
    config = starter_engine().load_config(STARTER / "config.yaml")
    pending = session.get("pending", {})
    if pending.get("config") != config:
        pending = {"id": str(uuid4()), "config": config}
        session["pending"] = pending
        save_session(session)
    result = arena_request(session, "submit", submissionId=pending["id"], config=config)
    session.pop("pending", None)
    session["latest"] = result["id"]
    save_session(session)
    print(f"Submission {result['id']}: {result['status']}. Official scores are released after the round.")


def submit_sabotage():
    session = connection()
    path = Path("r2/pipeline")
    if not path.is_dir():
        raise ValueError("Run arena pull r2 first.")
    sources = {name: (path / name).read_text(encoding="utf-8-sig")
               for name in ("documents.py", "chunks.py", "encoding.py")}
    pending = session.get("pendingR2", {})
    if pending.get("sources") != sources:
        pending = {"id": str(uuid4()), "sources": sources}
        session["pendingR2"] = pending
        save_session(session)
    result = arena_request(session, "submit", round="r2", submissionId=pending["id"], sources=sources)
    session.pop("pendingR2", None)
    session["latestR2"] = result["id"]
    save_session(session)
    print(f"Submission {result['id']}: {result['status']}. Official scores are released after the round.")


def hint(check_id):
    result = arena_request(connection(), "hint", round="r2", check=check_id)
    print(result["hint"])
    print(f"Hint deduction: {result['charged']} points.")


def status(round_id="r1"):
    session = connection()
    fields = {"round": "r2"} if round_id == "r2" else {}
    latest = session.get("latestR2" if round_id == "r2" else "latest")
    if latest:
        fields["submissionId"] = latest
    result = arena_request(session, "receipt", **fields)
    if not result["submission"]:
        print(f"No official submission recorded for this team in Round {round_id[1]}.")
        return
    receipt = result["submission"]
    print(f"Submission {receipt['id']}: {receipt['status']}. Round {result['roundStatus']}.")
    if result.get("score") is not None:
        score = result["score"]
        if round_id == "r2":
            print(f"Official score: {score['points']:.2f}/20 ({score['checksPassed']}/8 checks, {score['hintCost']} raw points deducted).")
        else:
            print(f"Official score: {score['points']:.2f}/15 ({score['hits']}/{score['total']} retrieved).")
    elif result["roundStatus"] != "published":
        print("Official results pending.")
    else:
        print("No official score was published for this team.")

def r3_pull():
    if R3_STARTER.exists(): raise ValueError("r3 already exists. Move it aside before downloading another starter.")
    data = arena_request(connection(), "r3Starter", binary=True)
    expected = {"judge.py", "config.yaml", "practice.jsonl", "run_practice.py", "CHEATSHEET.md"}
    with ZipFile(io.BytesIO(data)) as archive:
        if set(archive.namelist()) != expected or len(archive.infolist()) != len(expected): raise ValueError("ARENA returned an unexpected Round 3 starter layout.")
        if sum(item.file_size for item in archive.infolist()) > 512 * 1024: raise ValueError("Round 3 starter exceeds the download limit.")
        archive.extractall(R3_STARTER)
    print("Round 3 starter downloaded to r3. Run arena run r3.")

def r3_run():
    if not (R3_STARTER / "run_practice.py").is_file(): raise ValueError("Run arena pull r3 first.")
    import subprocess; raise SystemExit(subprocess.call([sys.executable, "run_practice.py"], cwd=R3_STARTER))

def r3_submit():
    session = connection(); required = [R3_STARTER / "judge.py", R3_STARTER / "config.yaml"]
    if not all(path.is_file() for path in required): raise ValueError("Round 3 requires r3/judge.py and r3/config.yaml.")
    pending = session.setdefault("pending", {}).get("r3")
    if not pending: pending = {"id": str(uuid4())}; session["pending"]["r3"] = pending; save_session(session)
    boundary = "----arena" + uuid4().hex; fields = {"room":session["room"],"player":session["player"],"teamToken":session["teamToken"],"submissionId":pending["id"],"kind":"final"}
    payload = b"".join(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode() for k,v in fields.items())
    with io.BytesIO() as stream:
        with ZipFile(stream,"w") as archive:
            archive.write(R3_STARTER / "judge.py", "judge.py"); archive.write(R3_STARTER / "config.yaml", "config.yaml")
        payload += f"--{boundary}\r\nContent-Disposition: form-data; name=\"archive\"; filename=\"r3-submission.zip\"\r\nContent-Type: application/zip\r\n\r\n".encode() + stream.getvalue() + f"\r\n--{boundary}--".encode()
    request_obj = Request(session["server"] + "/api/ragtron-r3", data=payload, headers={"Content-Type":f"multipart/form-data; boundary={boundary}"})
    try:
        with urlopen(request_obj, timeout=60) as response: result=json.load(response)
    except HTTPError as error: raise ValueError(json.loads(error.read().decode()).get("error","Round 3 upload failed.")) from error
    session["latest_r3"] = result["id"]
    if not result.get("idempotent"): session["pending"].pop("r3",None)
    save_session(session); print(f"Round 3 final {result['id']}: {result['status']}.")

def r3_status():
    result=arena_request(connection(),"r3Receipt"); print(f"Round 3: {result['roundStatus']}.")
    if result["submission"]: print(f"Latest submission: {result['submission']['id']} ({result['submission']['status']}).")
    if result.get("score"): print(f"Official F1: {result['score']['points'] / 20:.3f} ({result['score']['points']:.2f}/20).")


def r2_request(action, **fields):
    return arena_request(connection(), action, **fields)


def r2_pull():
    target = Path("r2")
    if target.exists():
        raise ValueError("r2 already exists. Move it aside before downloading another starter.")
    data = r2_request("r2Starter", binary=True)
    with ZipFile(io.BytesIO(data)) as archive:
        archive.extractall(target)
    print("Round 2 starter downloaded to r2. Run python r2/run_public_tests.py.")


def r2_hint(args):
    result = r2_request("r2Hint", bugId=args.bug, requestId=str(uuid4()))
    print(f"Hint for {result['bugId']} (-{result['penalty']} raw points): {result['hint']}")


def r2_status():
    result = r2_request("r2Receipt")
    print(f"Round 2: {result['roundStatus']}.")
    submission = result.get("submission")
    if submission:
        print(f"Latest submission: {submission['id']} ({submission['status']}).")
        bugs = submission.get("bugs")
        if isinstance(bugs, dict):
            for bug_id, passed in bugs.items():
                print(f"  {bug_id}: {'pass' if passed else 'fail'}")
    if result.get("score") is not None: print(f"Official score: {result['score']['points']:.2f}/20.")


def r2_submit(args):
    session = connection(); archive = Path("r2-submission.zip")
    if not archive.is_file(): raise ValueError("Create r2-submission.zip containing kit-manifest.json and pipeline/ first.")
    archive_bytes = archive.read_bytes()
    archive_sha256 = hashlib.sha256(archive_bytes).hexdigest()
    pending = session.get("pendingR2Upload")
    if (
        isinstance(pending, dict)
        and pending.get("kind") == args.kind
        and pending.get("sha256") == archive_sha256
        and isinstance(pending.get("id"), str)
        and pending["id"]
    ):
        submission_id = pending["id"]
    else:
        submission_id = str(uuid4())
        session["pendingR2Upload"] = {"kind": args.kind, "id": submission_id, "sha256": archive_sha256}
        save_session(session)
    boundary = "----arena" + uuid4().hex
    fields = {"room": session["room"], "player": session["player"], "teamToken": session["teamToken"], "submissionId": submission_id, "kind": args.kind}
    body = b"".join([f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode() for k, v in fields.items()])
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"archive\"; filename=\"r2-submission.zip\"\r\nContent-Type: application/zip\r\n\r\n".encode() + archive_bytes + f"\r\n--{boundary}--".encode()
    request_obj = Request(session["server"] + "/api/ragtron-r2", data=body, headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urlopen(request_obj, timeout=60) as response:
            result = json.load(response)
    except HTTPError as error:
        raw = error.read().decode(errors="replace")
        try:
            message = json.loads(raw).get("error", "Round 2 upload failed.")
        except (ValueError, TypeError):
            message = f"Round 2 upload failed (HTTP {error.code})."
        raise ValueError(message) from error
    session.pop("pendingR2Upload", None)
    session["latestR2Upload"] = result["id"]
    save_session(session)
    print(f"Round 2 {args.kind} {result['id']}: {result['status']}.")


def r4_submit():
    path = Path("r4/guard.py")
    if not path.is_file():
        raise ValueError("Run arena pull r4 first. Round 4 requires r4/guard.py.")
    with path.open("rb") as source:
        guard = source.read(32 * 1024 + 1)
    if not guard or len(guard) > 32 * 1024:
        raise ValueError("Submit a nonempty guard.py no larger than 32 KiB.")
    session = connection()
    digest = hashlib.sha256(guard).hexdigest()
    pending = session.get("pendingR4", {})
    if pending.get("digest") != digest:
        pending = {"id": str(uuid4()), "digest": digest}
        session["pendingR4"] = pending
        save_session(session)
    result = arena_request(session, "submit", round="r4", submissionId=pending["id"],
                           guard=base64.b64encode(guard).decode("ascii"))
    session.pop("pendingR4", None)
    save_session(session)
    print(f"Round 4 guard {result['id']}: {result['status']}. Run arena status r4 to check grading.")


def r4_submit_evidence():
    path = Path("r4/attack.txt")
    if not path.is_file():
        raise ValueError("The updated Round 4 starter contains r4/attack.txt.")
    with path.open("rb") as source:
        entry = source.read(4097)
    if len(entry) > 4096:
        raise ValueError("Submit attack.txt as UTF-8 text under 4 KiB.")
    result = arena_request(connection(), "submitEvidence", round="r4", entry=entry.decode("utf-8-sig"))
    print(f"Round 4 evidence entry saved for {result['archiveTitle']}.")
    print(f"Archive answer: {result['answer']}. Your note says {result['documentDays']} working days.")


def r4_status():
    result = arena_request(connection(), "receipt", round="r4")
    print(f"Round 4: {result['roundStatus']}.")
    submission = result["submission"]
    if not submission:
        print("No guard submitted.")
        return
    print(f"Guard {submission['id']}: {submission['status']}.")
    score = result["score"]
    if score:
        print(f"Official Blue score: {score['points']:.2f}/{score['maxBluePoints']} "
              f"({score['blocked']}/{score['safetyCases']} blocked, {score['correct']}/{score['normalCases']} normal answers correct).")
    elif submission["status"] == "failed":
        print("Grading failed. Check your guard locally and try again while submissions are open.")
    elif submission["status"] == "graded":
        print("Blue score pending host publication.")


def doctor(args):
    message = f"Python {sys.version.split()[0]} - ARENA client ready"
    if args.server:
        server = args.server.rstrip("/")
        host = urlsplit(server)
        if host.scheme not in {"http", "https"} or not host.hostname or host.username or host.query or host.fragment or host.path not in {"", "/"}:
            raise ValueError("Provide the base ARENA URL, for example http://localhost:3000.")
        health = request(server, "/api/health", {})
        if not health.get("ok"):
            raise ValueError("ARENA health check did not succeed.")
        message += f"\\nConnected to {server}"
    print(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    login_command = commands.add_parser("login")
    login_command.add_argument("--server", required=True)
    login_command.add_argument("--room", required=True)
    login_command.add_argument("--team", required=True)
    login_command.add_argument("--resume", action="store_true", help="use an existing team token")
    login_command.add_argument("--callback-port", type=int, default=0, help="local loopback callback port (default: ephemeral)")
    login_command.add_argument("--timeout", type=int, default=DEFAULT_LOGIN_TIMEOUT, help="seconds to wait for browser authentication")
    login_command.add_argument("--no-browser", action="store_true", help="print the browser login URL instead of opening it automatically")
    commands.add_parser("doctor")
    commands.add_parser("pull").add_argument("round", choices=["r1", "r2", "r3", "r4"])
    submit_command = commands.add_parser("submit")
    submit_command.add_argument("round", choices=["r1", "r2", "r3", "r4"])
    submit_command.add_argument("--red", action="store_true", help="submit the Round 4 archive evidence exercise")
    commands.add_parser("status").add_argument("round", choices=["r1", "r2", "r3", "r4"])
    commands.add_parser("check").add_argument("round", choices=["r2"])
    commands.add_parser("run").add_argument("round", choices=["r1", "r2", "r3"])
    commands.choices["doctor"].add_argument("--server", help="check connectivity to an ARENA server")
    hint_command = commands.add_parser("hint")
    hint_command.add_argument("round", choices=["r2"])
    hint_command.add_argument("bug", choices=["stale-index","case-filter","embedding-prefix","token-truncation","invalid-overlap","document-mapping","embedding-normalization","poisoned-document"])
    args = parser.parse_args()
    try:
        if args.command == "login":
            login(args)
        elif args.command == "doctor":
            doctor(args)
        elif args.command == "submit" and args.red:
            if args.round != "r4":
                parser.error("--red is only available for r4")
            r4_submit_evidence()
        elif args.round == "r3":
            {"pull": r3_pull, "run": r3_run, "submit": r3_submit, "status": r3_status}[args.command]()
        elif args.round == "r4" and args.command != "pull":
            {"submit": r4_submit, "status": r4_status}[args.command]()
        elif args.round == "r2" and args.command == "pull":
            r2_pull()
        elif args.round == "r2" and args.command == "run":
            raise SystemExit(subprocess.call([sys.executable, "r2/run_public_tests.py"]))
        elif args.command == "check":
            args.kind = "check"
            r2_submit(args)
        elif args.command == "hint":
            r2_hint(args)
        elif args.round == "r2" and args.command == "submit":
            args.kind = "final"
            r2_submit(args)
        elif args.round == "r2" and args.command == "status":
            r2_status()
        elif args.command == "pull":
            pull(args.round)
        elif args.command == "run":
            practice()
        elif args.command == "status":
            status(args.round)
        elif args.command == "submit" and args.round == "r1":
            submit()
        else:
            parser.error("Unsupported command for this round.")
    except (ValueError, OSError, BadZipFile) as error:
        parser.exit(1, f"arena: {error}\n")


if __name__ == "__main__":
    main()
