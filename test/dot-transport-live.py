"""Run against a live local HexiGrid server. No pairing or credentials required."""
import http.client
import json
from pathlib import Path
import sys
import urllib.error

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/hexigrid-link/scripts"))
from dot_transport import read_link_response

def fetch(path):
    conn = http.client.HTTPConnection("127.0.0.1", int(sys.argv[1]), timeout=5)
    try:
        conn.request("GET", path)
        return read_link_response(conn, path)
    finally:
        conn.close()

health = json.load(fetch("/agent-link/v1/health"))
assert health["ok"] and health["service"] == "hexigrid-link"
assert len(json.load(fetch("/agent-link/skill"))["files"]) >= 11
try:
    fetch("/agent-link/v1/orientation")
except urllib.error.HTTPError as exc:
    assert exc.code in (401, 403) and json.load(exc)["error"]
else:
    raise AssertionError("Unsigned orientation request succeeded")
print("Health, client bundle and error body readable after connection close")
