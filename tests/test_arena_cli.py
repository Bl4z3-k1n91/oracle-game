import argparse
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import runpy
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen


ARENA = runpy.run_path(str(Path(__file__).resolve().parents[1] / "public" / "arena.py"))
ARENA_GLOBALS = ARENA["status"].__globals__


def _post_json(url, payload, origin="http://localhost:3000"):
    data = json.dumps(payload).encode("utf-8")
    req = Request(url, data=data, headers={"Content-Type": "application/json", "Origin": origin}, method="POST")
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8"))


class ArenaReceiptTests(unittest.TestCase):
    def test_doctor_can_check_the_arena_server(self):
        args = argparse.Namespace(server="http://arena.local:3000")
        with patch.dict(ARENA_GLOBALS, {"request": lambda server, route, body: {"ok": True}}), redirect_stdout(StringIO()) as output:
            ARENA["doctor"](args)
        self.assertIn("ARENA client ready", output.getvalue())
        self.assertIn("Connected to http://arena.local:3000", output.getvalue())

    def status_after_resume(self, receipt):
        session = {"server": "http://localhost:3000", "room": "123456", "player": "memory-team", "teamToken": "team-token"}
        args = argparse.Namespace(server=session["server"], room=session["room"], team=session["player"], resume=True)
        room = {"room": {"eventId": "ragtron"}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".arena" / "session.json"
            with patch.dict(ARENA_GLOBALS, {"SESSION": path}), patch("getpass.getpass", return_value=session["teamToken"]):
                def request(server, route, body, *, binary=False):
                    self.assertEqual(server, session["server"])
                    if route == "/api/room":
                        if body["action"] == "reconnect":
                            self.assertEqual(body["teamToken"], session["teamToken"])
                        else:
                            self.assertEqual(body["action"], "get")
                        return room
                    self.assertEqual(route, "/api/ragtron")
                    self.assertEqual(body, {"action": "receipt", **{key: session[key] for key in ("room", "player", "teamToken")}})
                    return receipt

                with patch.dict(ARENA_GLOBALS, {"request": request}), redirect_stdout(StringIO()) as output:
                    ARENA["login"](args)
                    self.assertEqual(json.loads(path.read_text(encoding="utf-8")), session)
                    ARENA["status"]()
        return output.getvalue()

    def test_fresh_cli_session_fetches_published_zero_score(self):
        output = self.status_after_resume({
            "submission": {"id": "official-id", "status": "graded"},
            "roundStatus": "published",
            "score": {"points": 0, "hits": 0, "total": 150},
        })
        self.assertIn("Submission official-id: graded", output)
        self.assertIn("Official score: 0.00/15 (0/150 retrieved)", output)

    def test_fresh_cli_session_distinguishes_pending_from_no_submission(self):
        pending = self.status_after_resume({
            "submission": {"id": "pending-id", "status": "graded"},
            "roundStatus": "closing", "score": None,
        })
        empty = self.status_after_resume({"submission": None, "roundStatus": "open", "score": None})
        self.assertIn("Official results pending.", pending)
        self.assertIn("No official submission recorded for this team", empty)
        self.assertNotIn("pending", empty)


class ArenaBrowserHandoffTests(unittest.TestCase):
    def test_browser_login_ephemeral_port_saves_session_and_hides_token(self):
        token = "super-secret-team-token-value-12345"
        captured = {}

        def fake_open(url):
            captured["url"] = url
            parsed = urlsplit(url)
            params = parse_qs(parsed.query)
            self.assertNotIn("teamToken", params)
            self.assertNotIn(token, url)
            callback_url = f"http://127.0.0.1:{params['callbackPort'][0]}/arena/callback"
            threading.Thread(
                target=lambda: _post_json(callback_url, {
                    "state": params["state"][0],
                    "room": "123456",
                    "player": "alpha",
                    "teamToken": token,
                }),
                daemon=True,
            ).start()
            return True

        args = argparse.Namespace(
            server="http://localhost:3000", room="123456", team="alpha",
            resume=False, callback_port=0, timeout=5, no_browser=False,
        )
        stdout_buf, stderr_buf = StringIO(), StringIO()
        with tempfile.TemporaryDirectory() as directory:
            session_path = Path(directory) / ".arena" / "session.json"
            with patch.dict(ARENA_GLOBALS, {
                "SESSION": session_path,
                "request": lambda server, route, body: {"room": {"eventId": "ragtron"}},
            }), patch.object(ARENA_GLOBALS["webbrowser"], "open", side_effect=fake_open), redirect_stdout(stdout_buf), redirect_stderr(stderr_buf):
                ARENA["login"](args)
            saved = json.loads(session_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["teamToken"], token)
            self.assertEqual(saved["room"], "123456")
            self.assertEqual(saved["player"], "alpha")
        self.assertNotIn(token, stdout_buf.getvalue())
        self.assertNotIn(token, stderr_buf.getvalue())
        self.assertNotIn(token, captured["url"])

    def test_callback_rejects_bad_state_origin_route_method_size_and_duplicate(self):
        server, thread, done_event, holder, deadline = ARENA["start_callback_server"](
            "http://localhost:3000", "123456", "alpha", "expected-state-value-123456", port=0, timeout=5,
        )
        try:
            port = server.server_address[1]
            self.assertEqual(server.server_address[0], "127.0.0.1")
            base = f"http://127.0.0.1:{port}"

            # Wrong route
            status, _ = _post_json(f"{base}/wrong", {"state": "expected-state-value-123456"})
            self.assertEqual(status, 404)

            # Wrong HTTP method
            try:
                with urlopen(f"{base}/arena/callback", timeout=5) as resp:
                    status = resp.status
            except HTTPError as error:
                status = error.code
            self.assertEqual(status, 405)

            # Wrong origin
            status, _ = _post_json(f"{base}/arena/callback", {
                "state": "expected-state-value-123456", "room": "123456", "player": "alpha", "teamToken": "tok-1",
            }, origin="https://evil.example")
            self.assertEqual(status, 403)

            # Invalid state
            status, _ = _post_json(f"{base}/arena/callback", {
                "state": "wrong-state", "room": "123456", "player": "alpha", "teamToken": "tok-1",
            })
            self.assertEqual(status, 403)
            self.assertFalse(done_event.is_set())

            # Oversized payload
            status, _ = _post_json(f"{base}/arena/callback", {
                "state": "expected-state-value-123456", "room": "123456", "player": "alpha", "teamToken": "x" * 5000,
            })
            self.assertEqual(status, 413)

            # Valid callback
            status, body = _post_json(f"{base}/arena/callback", {
                "state": "expected-state-value-123456", "room": "123456", "player": "alpha", "teamToken": "valid-tok",
            })
            self.assertEqual(status, 200)
            self.assertTrue(body["ok"])
            self.assertTrue(done_event.is_set())
            self.assertEqual(holder["token"], "valid-tok")

            # Duplicate callback rejected
            status, _ = _post_json(f"{base}/arena/callback", {
                "state": "expected-state-value-123456", "room": "123456", "player": "alpha", "teamToken": "second-tok",
            })
            self.assertEqual(status, 409)
            self.assertEqual(holder["token"], "valid-tok")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2.0)

    def test_callback_timeout_fails_cleanly(self):
        with patch.object(ARENA_GLOBALS["webbrowser"], "open", return_value=True), redirect_stdout(StringIO()):
            with self.assertRaisesRegex(ValueError, "timed out"):
                ARENA["browser_login"](
                    "http://localhost:3000", "http://localhost:3000", "123456", "alpha",
                    callback_port=0, timeout=0.2, open_browser=True,
                )

    def test_browser_cancellation_does_not_save_session(self):
        def fake_open(url):
            params = parse_qs(urlsplit(url).query)
            callback_url = f"http://127.0.0.1:{params['callbackPort'][0]}/arena/callback"
            threading.Thread(
                target=lambda: _post_json(callback_url, {
                    "state": params["state"][0], "room": "123456", "player": "alpha", "cancelled": True,
                }),
                daemon=True,
            ).start()
            return True

        args = argparse.Namespace(
            server="http://localhost:3000", room="123456", team="alpha",
            resume=False, callback_port=0, timeout=5, no_browser=False,
        )
        with tempfile.TemporaryDirectory() as directory:
            session_path = Path(directory) / ".arena" / "session.json"
            with patch.dict(ARENA_GLOBALS, {
                "SESSION": session_path,
                "request": lambda server, route, body: {"room": {"eventId": "ragtron"}},
            }), patch.object(ARENA_GLOBALS["webbrowser"], "open", side_effect=fake_open), redirect_stdout(StringIO()):
                with self.assertRaisesRegex(ValueError, "cancelled"):
                    ARENA["login"](args)
            self.assertFalse(session_path.exists())

    def test_login_rejects_invalid_room_before_opening_browser(self):
        args = argparse.Namespace(
            server="http://localhost:3000", room="badpin", team="alpha",
            resume=False, callback_port=0, timeout=5, no_browser=False,
        )
        with self.assertRaisesRegex(ValueError, "six-digit"):
            ARENA["login"](args)

    def test_r2_submit_multipart_closing_boundary_matches_server_contract(self):
        captured = {}

        class FakeResponse:
            def __enter__(self):
                return self
            def __exit__(self, *exc):
                return False
            def read(self):
                return b'{"id":"sub-1","status":"queued"}'

        def fake_urlopen(req, timeout=60):
            captured["url"] = req.full_url
            captured["content_type"] = req.headers["Content-type"]
            captured["body"] = req.data
            return FakeResponse()

        session = {"server": "http://localhost:3000", "room": "123456", "player": "alpha", "teamToken": "tok"}
        with tempfile.TemporaryDirectory() as directory:
            session_path = Path(directory) / ".arena" / "session.json"
            archive = Path(directory) / "r2-submission.zip"
            archive.write_bytes(b"PK-test")
            old_cwd = Path.cwd()
            try:
                import os
                os.chdir(directory)
                with patch.dict(ARENA_GLOBALS, {"SESSION": session_path, "connection": lambda: dict(session), "urlopen": fake_urlopen}), redirect_stdout(StringIO()):
                    ARENA["r2_submit"](argparse.Namespace(kind="final"))
            finally:
                os.chdir(old_cwd)
            saved = json.loads(session_path.read_text(encoding="utf-8"))
            self.assertNotIn("pendingR2Upload", saved)
            self.assertEqual(saved["latestR2Upload"], "sub-1")
        boundary = captured["content_type"].split("boundary=", 1)[1].encode("ascii")
        self.assertTrue(captured["body"].endswith(b"\r\n--" + boundary + b"--"))
        self.assertFalse(captured["body"].endswith(b"\r\n"))

    def test_r2_submit_reuses_submission_id_after_lost_response_and_rotates_on_change(self):
        seen_ids = []
        should_drop = [True]

        class FakeResponse:
            def __init__(self, sub_id):
                self.sub_id = sub_id
            def __enter__(self):
                return self
            def __exit__(self, *exc):
                return False
            def read(self):
                return json.dumps({"id": self.sub_id, "status": "queued"}).encode("utf-8")

        def extract_submission_id(body):
            marker = b'name="submissionId"\r\n\r\n'
            start = body.index(marker) + len(marker)
            end = body.index(b"\r\n", start)
            return body[start:end].decode("utf-8")

        def fake_urlopen(req, timeout=60):
            sub_id = extract_submission_id(req.data)
            seen_ids.append(sub_id)
            if should_drop[0]:
                should_drop[0] = False
                raise TimeoutError("simulated lost HTTP response after server accepted upload")
            return FakeResponse(sub_id)

        base_session = {"server": "http://localhost:3000", "room": "123456", "player": "alpha", "teamToken": "tok"}
        with tempfile.TemporaryDirectory() as directory:
            session_path = Path(directory) / ".arena" / "session.json"
            session_path.parent.mkdir(parents=True, exist_ok=True)
            session_path.write_text(json.dumps(base_session), encoding="utf-8")
            archive = Path(directory) / "r2-submission.zip"
            archive.write_bytes(b"PK-same-archive")
            old_cwd = Path.cwd()
            try:
                import os
                os.chdir(directory)
                with patch.dict(ARENA_GLOBALS, {"SESSION": session_path, "urlopen": fake_urlopen}), redirect_stdout(StringIO()):
                    # First attempt uploads and loses HTTP response -> pendingR2Upload stays persisted.
                    with self.assertRaises(TimeoutError):
                        ARENA["r2_submit"](argparse.Namespace(kind="final"))
                    pending = json.loads(session_path.read_text(encoding="utf-8"))["pendingR2Upload"]
                    self.assertEqual(pending["kind"], "final")
                    self.assertEqual(pending["id"], seen_ids[0])

                    # Retry of identical archive & kind MUST reuse the exact same submissionId.
                    ARENA["r2_submit"](argparse.Namespace(kind="final"))
                    self.assertEqual(seen_ids[1], seen_ids[0])
                    after_ok = json.loads(session_path.read_text(encoding="utf-8"))
                    self.assertNotIn("pendingR2Upload", after_ok)
                    self.assertEqual(after_ok["latestR2Upload"], seen_ids[0])

                    # Modified archive generates a brand-new submissionId.
                    archive.write_bytes(b"PK-modified-archive")
                    ARENA["r2_submit"](argparse.Namespace(kind="final"))
                    self.assertNotEqual(seen_ids[2], seen_ids[0])
            finally:
                os.chdir(old_cwd)
