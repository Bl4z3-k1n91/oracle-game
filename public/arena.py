#!/usr/bin/env python3
"""ARENA client for RAGtron. Requires only Python 3.10+."""

import argparse
import base64
import getpass
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4
from zipfile import BadZipFile, ZipFile


SESSION = Path(".arena/session.json")
STARTER = Path("r1")
R3_STARTER = Path("r3")
KIT_FILES = {"config.yaml", "CHEATSHEET.md", "corpus.jsonl", "practice.jsonl", "retriever.py"}
SABOTAGE_FILES = {"CHEATSHEET.md", "check.py", "pipeline/__init__.py", "pipeline/documents.py", "pipeline/chunks.py", "pipeline/encoding.py"}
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


def login(args):
    host = urlsplit(args.server)
    if host.scheme not in {"http", "https"} or not host.hostname or host.username or host.query or host.fragment or host.path not in {"", "/"}:
        raise ValueError("Provide the base ARENA URL, for example http://localhost:3000.")
    server = args.server.rstrip("/")
    lobby = request(server, "/api/room", {"action": "get", "pin": args.room})
    if lobby["room"]["eventId"] != "ragtron":
        raise ValueError("That room is not running RAGtron.")
    token = getpass.getpass("Team token: ") if args.resume else None
    result = request(server, "/api/room", {
        "action": "reconnect" if token else "join", "pin": args.room, "player": args.team, "teamToken": token,
    })
    save_session({"server": server, "room": args.room, "player": args.team, "teamToken": token or result["teamToken"]})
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


def r4_submit():
    path = Path("r4/guard.py")
    if not path.is_file():
        raise ValueError("Run arena pull r4 first. Round 4 requires r4/guard.py.")
    with path.open("rb") as source:
        guard = source.read(32 * 1024 + 1)
    if not guard or len(guard) > 32 * 1024:
        raise ValueError("Submit a nonempty guard.py no larger than 32 KiB.")
    session = connection()
    digest = sha256(guard).hexdigest()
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    login_command = commands.add_parser("login")
    login_command.add_argument("--server", required=True)
    login_command.add_argument("--room", required=True)
    login_command.add_argument("--team", required=True)
    login_command.add_argument("--resume", action="store_true", help="use an existing team token")
    commands.add_parser("doctor")
    commands.add_parser("pull").add_argument("round", choices=["r1", "r2", "r3", "r4"])
    submit_command = commands.add_parser("submit")
    submit_command.add_argument("round", choices=["r1", "r2", "r3", "r4"])
    submit_command.add_argument("--red", action="store_true", help="submit the Round 4 archive evidence exercise")
    commands.add_parser("status").add_argument("round", choices=["r1", "r2", "r3", "r4"])
    commands.add_parser("check").add_argument("round", choices=["r2"])
    commands.add_parser("run").add_argument("round", choices=["r1", "r3"])
    hint_command = commands.add_parser("hint")
    hint_command.add_argument("round", choices=["r2"])
    hint_command.add_argument("check_id")
    args = parser.parse_args()
    try:
        if args.command == "login":
            login(args)
        elif args.command == "doctor":
            print(f"Python {sys.version.split()[0]} - ARENA client ready")
        elif args.command == "submit" and args.red:
            if args.round != "r4":
                parser.error("--red is only available for r4")
            r4_submit_evidence()
        elif args.round == "r3":
            {"pull": r3_pull, "run": r3_run, "submit": r3_submit, "status": r3_status}[args.command]()
        elif args.round == "r4" and args.command != "pull":
            {"submit": r4_submit, "status": r4_status}[args.command]()
        elif args.command == "pull":
            pull(args.round)
        elif args.command == "check":
            check_sabotage()
        elif args.command == "hint":
            hint(args.check_id)
        elif args.command == "status":
            status(args.round)
        elif args.command == "submit":
            (submit if args.round == "r1" else submit_sabotage)()
        else:
            practice()
    except (ValueError, OSError, BadZipFile) as error:
        parser.exit(1, f"arena: {error}\n")


if __name__ == "__main__":
    main()
