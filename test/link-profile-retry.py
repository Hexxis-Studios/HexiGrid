"""Exercise Python Link retry and follow failure handling with isolated test state."""
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/hexigrid-link/scripts"))
import link_client as client


class LinkProfileRetry(unittest.TestCase):
    connection = "link-retry-test"
    credential = "synthetic-test-only"

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.source = root / "record.json"
        self.media = root / "track.wav"
        self.media.write_bytes(b"original audio")
        self.record = {"kind": "project", "sourceId": "project-id", "text": "private original"}
        self.write()
        self.submitted = []
        self.failure = None
        self.writable = True
        self.revision = 0
        for name, value in (("CONFIG_DIR", root / "config"), ("context", lambda _: ({"origin": "https://example.invalid"}, self.credential)),
                            ("request", self.request)):
            change = patch.object(client, name, value)
            change.start()
            self.addCleanup(change.stop)
        self.folder = client.profile_directory(self.connection)

    def write(self, **updates):
        self.record.update(updates)
        self.source.write_text(json.dumps(self.record), encoding="utf-8")

    def request(self, origin, path, method="GET", token=None, payload=None, **options):
        self.assertEqual(token, self.credential)
        if path.endswith("/orientation"):
            return {"orientation": {"profileSync": {"availability": {"canWrite": self.writable}}}}
        if path.endswith("/heartbeat") or path.endswith("/events/poll"):
            return {"events": []}
        self.assertEqual(path, "/agent-link/v1/profile-sync")
        self.submitted.append(payload)
        if self.failure and (self.failure != 409 or payload["kind"] != "attachment-chunk"):
            problem = RuntimeError("request failed")
            problem.status = self.failure
            raise problem
        if payload["kind"] == "attachment-chunk":
            return {"record": {"offset": payload["file"]["size"]}}
        saved = self.revision
        self.revision += 1
        return {"record": {"revision": saved}}

    def run_cli(self, command, *flags, failure=False):
        stream = io.StringIO()
        args = ["link_client.py", command, "--connection", self.connection, *flags]
        with patch.object(sys, "argv", args), contextlib.redirect_stdout(stream), contextlib.redirect_stderr(stream):
            if failure:
                with self.assertRaises(SystemExit):
                    client.main()
            else:
                client.main()
        return json.loads(stream.getvalue())

    def submit(self, *flags, failure=False):
        return self.run_cli("profile-sync", "--file", str(self.source), *flags, failure=failure)

    def refresh(self):
        return self.run_cli("profile-refresh")

    def test_transient_queue_replays_exact_file_once(self):
        self.failure = 502
        self.assertTrue(self.submit("--attachment", str(self.media), failure=True)["queued"])
        ref, = self.folder.glob("*.json")
        for secret in [self.credential, "private original", "original audio", "project-id"]:
            self.assertNotIn(secret, ref.read_text())
        if os.name != "nt":
            self.assertEqual(ref.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.folder.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.refresh()["deferred"], 1)
        self.failure = None
        self.assertEqual(self.refresh()["saved"], 1)
        self.assertEqual(self.submitted[-1]["text"], "private original")
        self.assertEqual(self.submitted[0], self.submitted[-2])
        self.assertFalse(ref.exists())
        self.assertEqual(self.refresh()["saved"], 0)

    def test_changed_pending_source_and_tampered_metadata_are_never_sent(self):
        self.failure = 503
        self.submit("--attachment", str(self.media), failure=True)
        self.media.write_bytes(b"wrong file")
        self.assertEqual(self.refresh()["retired"], 1)
        self.submit(failure=True)
        self.write(text="a different record")
        self.assertEqual(self.refresh()["retired"], 1)
        self.submit(failure=True)
        ref, = self.folder.glob("*.json")
        entry, mac = json.loads(ref.read_text())
        entry["follow"] = True
        ref.write_text(json.dumps([entry, mac]))
        self.assertEqual(self.refresh()["retired"], 1)
        self.assertEqual(len(self.submitted), 3)

    def test_no_retry_of_conflicts_or_unrevisioned_profiles(self):
        for self.failure in (400, 401, 403, 409, 410):
            self.submit(failure=True)
            self.assertEqual(list(self.folder.glob("*.json")), [])
        self.write(kind="profile")
        self.failure = 502
        self.assertFalse(self.submit(failure=True)["queued"])
        self.assertIn("revisioned", self.submit("--follow", failure=True)["error"])

    def test_follow_changes_and_pinned_attachments_require_grant_and_prior_revision(self):
        files = self.source.parent / "files.json"
        files.write_text(json.dumps([str(self.media)]))
        self.assertTrue(self.submit("--follow", "--attachments", str(files))["following"])
        self.assertEqual(self.refresh()["unchanged"], 1)
        files.write_text(json.dumps([str(self.source)]))
        self.media.write_bytes(b"changed audio content")
        self.writable = False
        self.assertEqual(self.refresh()["deferred"], 1)
        self.assertEqual(len(self.submitted), 2)
        self.writable = True
        self.assertEqual(self.refresh()["saved"], 1)
        self.assertEqual(self.submitted[-1]["expectedRevision"], 0)
        self.assertEqual(self.submitted[-1]["files"][0]["name"], self.media.name)
        self.write(text="updated project")
        self.failure = 409
        self.assertEqual(self.refresh()["retired"], 1)
        self.assertEqual(self.submitted[-1]["expectedRevision"], 1)
        self.assertEqual(self.refresh()["saved"], 0)

    def test_inbox_schedules_independent_worker_and_unfollow_survives_missing_file(self):
        with patch.object(client.subprocess, "Popen") as spawn:
            self.run_cli("heartbeat")
            spawn.assert_not_called()
            self.submit("--follow")
            for cmd in ("events", "heartbeat", "status", "orientation"):
                self.assertTrue(self.run_cli(cmd)["ok"])
                self.assertEqual(spawn.call_args.args[0][-3:], ["profile-refresh", "--connection", self.connection])
                self.assertNotIn(self.credential, repr(spawn.call_args))
            self.assertEqual(spawn.call_count, 4)
            self.source.unlink()
            self.assertFalse(self.submit("--unfollow")["following"])
            self.run_cli("heartbeat")
            self.assertEqual(spawn.call_count, 4)

    def test_invalid_identity_and_revoke_retire_refs(self):
        self.submit("--follow")
        self.write(sourceId="different")
        self.assertEqual(self.refresh()["retired"], 1)
        self.submit("--follow")
        client.clear_profile_sources(self.connection)
        self.assertEqual(list(self.folder.glob("*.json")), [])


if __name__ == "__main__":
    unittest.main()
