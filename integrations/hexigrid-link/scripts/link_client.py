#!/usr/bin/env python3
"""Signed standard-library client for a user-owned HexiGrid Link."""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
import getpass
import gzip
import hashlib
import hmac
import http.client
import json
import os
import re
import socket
import ssl
from pathlib import Path
import subprocess
import sys
import time
from datetime import datetime, timezone
import urllib.error
import urllib.parse
import urllib.request
import uuid
import warnings

CONFIG_DIR = Path.home() / ".hexigrid-link"
VAULT_DIR = CONFIG_DIR / "vault"
# The Link protocol has no scoped file endpoint yet. Do not advertise a
# capability that a paired agent cannot actually exercise.
CAPABILITIES = ["messages", "status", "receipts", "cognition", "identity", "token-metering", "own-profile-sync", "continuity-export", "memory-read", "memory-write", "vision", "voice", "tasks", "harness-jobs", "desktop-view", "desktop-control", "virtual-computer-manage", "camera-view", "microphone-listen", "speaker-output", "hexispace-profile", "hexispace-posts", "hexispace-comments", "hexispace-friends", "hexispace-relationships", "hexispace-reactions"]
TRANSIENT_HTTP_CODES = {408, 425, 429, 500, 502, 503, 504}


def stable(value) -> str:
    if isinstance(value, list):
        return "[" + ",".join(stable(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(json.dumps(key, ensure_ascii=False, separators=(",", ":")) + ":" + stable(value[key]) for key in sorted(value)) + "}"
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def digest(value) -> str:
    return b64url(hashlib.sha256(stable(value).encode("utf-8")).digest())


def signature(token: str, method: str, pathname: str, stamp: str, nonce: str, payload) -> str:
    message = f"{method.upper()}\n{pathname}\n{stamp}\n{nonce}\n{digest(payload)}"
    return b64url(hmac.new(token.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).digest())


class LinkInterrupted(RuntimeError):
    """A transport interruption exhausted the normal request retries."""


def safe_to_retry(method, pathname, payload):
    if method == "GET":
        return True
    if method != "POST" or not isinstance(payload, dict):
        return False
    if pathname in ("/agent-link/v1/heartbeat", "/agent-link/v1/events/poll", "/agent-link/v1/ack",
                    "/agent-link/v1/messages/history"):
        return True
    if pathname == "/agent-link/v1/profile-sync":
        return payload.get("kind") in ("memory", "rule", "goal", "skill", "project", "media", "attachment-chunk") and bool(payload.get("sourceId"))
    # These endpoints deduplicate the original caller-supplied ID.
    key = {"/agent-link/v1/messages": "clientMessageId", "/agent-link/v1/harness-jobs": "clientJobId"}.get(pathname)
    return bool(key and payload.get(key))


def request(origin: str, pathname: str, method: str = "GET", token: str | None = None, payload=None, query: str = "", *, attempts=4, timeout=35) -> dict:
    """Send a signed request with bounded retry and fresh nonce per attempt.

    Retries are limited to transport failures and server overload responses. A
    stable client message/job ID makes explicitly retried POST operations
    idempotent at the HexiGrid endpoint.
    """
    desktop_action = pathname in ("/agent-link/v1/desktop/input", "/agent-link/v1/desktop/uia-act")
    if not safe_to_retry(method, pathname, payload):
        attempts = 1  # Missing receipts do not establish whether an action ran.
    for attempt in range(attempts):
        headers = {"accept": "application/json"}; data = None
        if pathname == "/agent-link/v1/desktop/frame":
            headers["accept-encoding"] = "gzip"
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            headers["content-type"] = "application/json"
        if token:
            stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()); nonce = str(uuid.uuid4())
            headers.update({"authorization": f"Bearer {token}", "x-hexigrid-timestamp": stamp, "x-hexigrid-nonce": nonce, "x-hexigrid-signature": signature(token, method, pathname, stamp, nonce, payload)})
        req = urllib.request.Request(origin + pathname + query, data=data, headers=headers, method=method)
        try:
            if "HEXIGRID_DOT_LOOPBACK" in os.environ:
                from dot_transport import open_request
                response = open_request(req, timeout=timeout)
            else:
                response = urllib.request.urlopen(req, timeout=timeout)
            with response:
                if pathname.startswith("/agent-link/v1/room-attachments/"):
                    raw = response.read(9 * 1024 * 1024 + 1)
                    if len(raw) > 9 * 1024 * 1024:
                        raise RuntimeError("The chat attachment response is too large")
                    result = json.loads(raw.decode("utf-8"))
                elif pathname == "/agent-link/v1/desktop/frame" and response.headers.get("Content-Encoding", "").lower() == "gzip":
                    with gzip.GzipFile(fileobj=response) as stream:
                        raw = stream.read(17 * 1024 * 1024 + 1)
                    if len(raw) > 17 * 1024 * 1024:
                        raise RuntimeError("The desktop frame response is too large")
                    result = json.loads(raw.decode("utf-8"))
                else:
                    result = json.loads(response.read().decode("utf-8"))
                if pathname == "/agent-link/v1/profile-sync" and (not isinstance(result, dict) or not isinstance(result.get("record"), dict)):
                    raise LinkInterrupted("Incomplete transfer receipt")
                return result
        except urllib.error.HTTPError as error:
            try:
                reply = json.loads(error.read().decode("utf-8"))
                message = reply.get("error")
            except Exception:
                reply, message = {}, None
            if error.code in TRANSIENT_HTTP_CODES and attempt + 1 < attempts:
                time.sleep(min(8, 0.5 * (2 ** attempt)))
                continue
            failure = RuntimeError(message or f"HexiGrid returned HTTP {error.code}")
            failure.status = error.code
            failure.link_revoked = error.code == 410 and reply.get("code") == "connection_revoked"
            failure.reason_code = {429: "rate_limited", 502: "gateway", 503: "service_unavailable",
                                   504: "gateway_timeout", 408: "timeout", 425: "too_early"}.get(error.code, "server_response")
            if desktop_action:
                uncertain = isinstance(reply.get("result"), dict) and reply["result"].get("mayHaveApplied") is True
                if str(reply.get("code")).startswith("DESKTOP_") or uncertain:
                    failure.desktop_error = {"ok": False, "status": error.code, "error": str(failure),
                                             **{key: reply[key] for key in ("code", "reason") if isinstance(reply.get(key), str)},
                                             **({"mayHaveApplied": True} if uncertain else {})}
            raise failure from None
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.IncompleteRead,
                json.JSONDecodeError, UnicodeDecodeError) as error:
            if attempt + 1 < attempts:
                time.sleep(min(8, 0.5 * (2 ** attempt)))
                continue
            kind = LinkInterrupted if isinstance(error, (TimeoutError, ConnectionError, http.client.IncompleteRead, json.JSONDecodeError, UnicodeDecodeError)) or isinstance(getattr(error, "reason", None), (TimeoutError, ConnectionError)) else RuntimeError
            cause = getattr(error, "reason", error)
            failure = kind("HexiGrid connection failed after retries")
            failure.reason_code = ("dns" if isinstance(cause, socket.gaierror) else
                                   "tls" if isinstance(cause, ssl.SSLError) else
                                   "timeout" if isinstance(cause, TimeoutError) else
                                   "refused" if isinstance(cause, ConnectionRefusedError) else
                                   "interrupted" if isinstance(cause, (ConnectionError, http.client.IncompleteRead)) else "network")
            raise failure from None


def config_path(connection: str) -> Path:
    if not connection.startswith("link-") or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-" for char in connection):
        raise RuntimeError("Invalid connection ID")
    return CONFIG_DIR / f"{connection}.json"


def heartbeat_path(connection):
    config_path(connection)
    return CONFIG_DIR / (hashlib.sha256(connection.encode()).hexdigest() + ".heartbeat")


def record_heartbeat(connection):
    target = heartbeat_path(connection)
    temp = target.with_suffix("." + uuid.uuid4().hex)
    try:
        CONFIG_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
            file.write(str(time.time_ns() // 1000000))
        temp.replace(target)
    except OSError:
        try: temp.unlink(missing_ok=True)
        except OSError: pass


def last_seen(connection):
    try: stamp = heartbeat_path(connection).read_bytes()
    except OSError: stamp = b""
    now = time.time_ns() // 1000000
    known = bool(re.fullmatch(rb"[0-9]{13}", stamp)) and int(stamp) <= now
    return {"state": "last-known" if known else "unknown",
            "lastHeartbeatAt": datetime.fromtimestamp(int(stamp)/1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z") if known else None,
            "ageSeconds": (now - int(stamp)) // 1000 if known else None,
            "guidance": "Offline history only. During an update keep the Link, retry status with backoff and verify pending actions before retrying them."}


def alias_label(connection: str) -> str:
    config_path(connection)
    words = ("an", "at", "be", "by", "do", "go", "he", "if", "in", "is", "it", "me", "my", "no", "of", "on")
    return ".".join(words[int(digit, 16)] for digit in hashlib.sha256(connection.encode("utf-8")).hexdigest()[:32])


def credential_alias(connection: str) -> str:
    return f"hexigrid-link.token.{alias_label(connection)}"


def routing_alias(connection: str) -> str:
    return f"hexigrid-link.routing.{alias_label(connection)}"


def record_routing_alias(record: dict) -> str:
    connection = record["connectionId"]
    return f"hexigrid-link-routing-{connection}" if record_alias(record) == f"hexigrid-link-{connection}" else routing_alias(connection)


def save_config(record: dict) -> None:
    if any(key in record for key in ("token", "secret", "credential", "inviteSecret")):
        raise RuntimeError("Credentials cannot be written into routing metadata")
    if record.get("storage") == "platform-vault":
        serialized = json.dumps(record, separators=(",", ":"))
        alias = record_routing_alias(record)
        secret_cli("put", f"--alias={alias}", "--value-from=-", "--kind=HexiGrid Link routing", stdin=serialized)
        try: restored = json.loads(extract_secret_value(secret_cli("get", f"--alias={alias}")))
        except ValueError: raise RuntimeError("The protected vault did not retain the connection details") from None
        if restored != record:
            raise RuntimeError("The protected vault did not retain the connection details")
    try:
        CONFIG_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        target = config_path(record["connectionId"])
        descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(json.dumps(record, indent=2))
        os.chmod(target, 0o600)
    except OSError:
        if record.get("storage") != "platform-vault": raise


def load_config(connection: str) -> dict:
    cached = None
    try: cached = json.loads(config_path(connection).read_text(encoding="utf-8"))
    except (OSError, ValueError): pass
    if cached and cached.get("storage") != "platform-vault": return cached
    for alias, token_alias in ((routing_alias(connection), credential_alias(connection)), (f"hexigrid-link-routing-{connection}", f"hexigrid-link-{connection}")):
        try:
            record = json.loads(extract_secret_value(secret_cli("get", f"--alias={alias}")))
            if record.get("connectionId") != connection or record.get("tokenAlias") != token_alias or record.get("mode") not in ("direct-https", "outbound-companion") or not record.get("origin"):
                raise ValueError()
            return {**record, "storage": "platform-vault"}
        except (RuntimeError, ValueError): pass
    if cached: return cached
    raise RuntimeError("No readable saved connection was found. Check the protected vault before requesting another invitation; temporary storage failure is not a lost credential") from None


def record_origin(record: dict) -> str:
    return str(record.get("origin") or record.get("baseUrl") or "").rstrip("/")


def record_alias(record: dict) -> str:
    return str(record.get("tokenAlias") or record.get("secretAlias") or "")


def vault_path(alias: str) -> Path:
    safe = "".join(char if char.isalnum() or char in "._-" else "_" for char in alias)
    return VAULT_DIR / safe


# One command per process. Only the selected provider can supply a built-in helper.
_selected_framework = ""

def secret_cli(*args: str, stdin: str | None = None) -> str:
    helper = os.environ.get("HEXIGRID_LINK_SECRET_COMMAND")
    if not helper and re.match(r"^i[\s_-]*lands(?:\b|[\s_-])", _selected_framework, re.I):
        helper = '["ilands","secret"]'
    if not helper:
        error = RuntimeError("No protected storage helper is configured for this provider")
        error.store_unavailable = True
        error.code = "SECRET_STORE_NOT_CONFIGURED"
        raise error
    try: command = json.loads(helper)
    except ValueError: raise RuntimeError("The platform secret helper command must be a JSON argument list") from None
    if not isinstance(command, list) or not command or any(not isinstance(part, str) or not part or "\0" in part for part in command):
        raise RuntimeError("The platform secret helper command is invalid")
    try: completed = subprocess.run([*command, *args], input=stdin, text=True, capture_output=True, check=False, timeout=10)
    except FileNotFoundError:
        error = RuntimeError("The platform secret store is unavailable")
        error.store_unavailable = True
        raise error from None
    except (OSError, subprocess.TimeoutExpired) as cause:
        error = RuntimeError("The platform secret store could not complete the request; inspect the captured failure locally")
        error.code, error.operation = "SECRET_STORE_OPERATION_FAILED", args[0]
        error.provider_diagnostic = {"stdout": getattr(cause, "stdout", None), "stderr": getattr(cause, "stderr", None)}
        raise error from None
    if completed.returncode != 0:
        error = RuntimeError("The platform secret store could not complete the request; inspect the captured failure locally without publishing provider output")
        error.code, error.operation, error.exit_code = "SECRET_STORE_OPERATION_FAILED", args[0], completed.returncode
        error.provider_diagnostic = {"stdout": completed.stdout, "stderr": completed.stderr}
        raise error
    return completed.stdout.strip()


def extract_secret_value(raw: str) -> str:
    try: value = json.loads(raw)
    except json.JSONDecodeError: return raw
    if isinstance(value, str): return value
    if isinstance(value, dict):
        if "details" in value:
            details = value["details"]
            payload = details.get("payload") if isinstance(details, dict) else None
            if value.get("isError") is not True and isinstance(details, dict) and str(details.get("status", "")).lower() not in ("not_found", "error", "failed", "denied", "revoked") and isinstance(payload, dict) and isinstance(payload.get("value"), str):
                return payload["value"]
            raise RuntimeError("The protected secret response format is unsupported; no values were disclosed")
        if value.get("connectionId") and value.get("mode"): return raw
        for key in ("value", "secret", "token", "content", "data"):
            if isinstance(value.get(key), str): return value[key]
            if isinstance(value.get(key), dict): return extract_secret_value(json.dumps(value[key]))
    raise RuntimeError("The protected secret response format is unsupported; no values were disclosed")


def check_storage(args) -> str:
    requires_durable_store = getattr(args, "ephemeral", False) or re.match(r"^i[\s_-]*lands(?:\b|[\s_-])", str(getattr(args, "framework", "")), re.I)
    connection_id = f"link-{uuid.uuid4()}"
    alias = credential_alias(connection_id)
    route_alias = routing_alias(connection_id)
    value = b64url(os.urandom(32))
    route = {"mode": "direct-https", "connectionId": connection_id, "origin": "https://example.invalid", "tokenAlias": alias, "storage": "platform-vault", "clientDeviceId": f"companion-device-{uuid.uuid4()}", "lastSequence": 0, "capabilities": []}
    stage = "credential-write"
    try:
        secret_cli("put", f"--alias={alias}", "--value-from=-", "--kind=HexiGrid Link token", "--usage-hint=Disposable connection-storage check", stdin=value)
        stage = "credential-read"
        if extract_secret_value(secret_cli("get", f"--alias={alias}")) != value:
            raise RuntimeError("The protected vault failed its storage check; the invitation has not been used")
        stage = "routing-write"
        secret_cli("put", f"--alias={route_alias}", "--value-from=-", "--kind=HexiGrid Link routing", "--usage-hint=Disposable connection-storage check", stdin=json.dumps(route))
        stage = "routing-read"
        if json.loads(extract_secret_value(secret_cli("get", f"--alias={route_alias}"))) != route:
            raise RuntimeError("The protected vault failed its routing storage check; the invitation has not been used")
        return "platform-vault"
    except RuntimeError as error:
        error.stage = stage
        if not getattr(error, "store_unavailable", False): raise
        if requires_durable_store:
            failure = RuntimeError("A persistent secret store is required but unavailable. The invitation has not been used. Check protected storage for this provider.")
            failure.code = getattr(error, "code", "SECRET_STORE_UNAVAILABLE")
            failure.stage = "storage-setup"
            raise failure from None
        CONFIG_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        probe = CONFIG_DIR / f"{alias}.tmp"
        try:
            with probe.open("x", encoding="utf-8") as stream:
                stream.write(windows_protect(value) if os.name == "nt" else value)
            saved = probe.read_text(encoding="utf-8")
            if os.name == "nt": saved = windows_protect(saved, decrypt=True)
            if saved != value: raise RuntimeError("Local connection storage could not be verified")
        finally: probe.unlink(missing_ok=True)
        return "private-local-profile"
    finally:
        for probe in (alias, route_alias):
            try: secret_cli("revoke", f"--alias={probe}")
            except RuntimeError: pass


def storage_check(args) -> None:
    storage = check_storage(args)
    print(json.dumps({"ok": True, "storage": storage, "credentialAndRouting": "vault-backed" if storage == "platform-vault" else "requires-persistent-local-profile", "invitationUsed": False}))


def windows_protect(value: str, decrypt: bool = False) -> str:
    operation = (
        "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))"
        if decrypt else
        "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))"
    )
    script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $value=[Console]::In.ReadToEnd(); [Console]::Out.Write(" + operation + ")"
    try:
        return subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                              input=value, text=True, capture_output=True, check=True, timeout=15).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError("Windows could not access the current user’s protected Link storage") from None


def get_token(alias: str) -> str:
    try:
        raw = secret_cli("get", f"--alias={alias}")
        token = extract_secret_value(raw)
        if not 32 <= len(token) <= 256 or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in token): raise RuntimeError("The protected credential format is invalid")
    except RuntimeError as primary:
        target = vault_path(alias)
        try:
            if os.name != "nt" and target.stat().st_mode & 0o077:
                raise RuntimeError("The fallback token file permissions are not private")
            protected = target.with_name(target.name + ".dpapi")
            if os.name == "nt" and protected.is_file():
                token = windows_protect(protected.read_text(encoding="ascii"), decrypt=True)
            else:
                token = target.read_text(encoding="utf-8").strip()
        except (OSError, RuntimeError) as fallback:
            raise RuntimeError("The saved credential is not readable. Check the protected vault without displaying values; do not re-pair on a temporary vault failure") from None
    if not token: raise RuntimeError("The HexiGrid Link token is unavailable in the protected secret store")
    return token


def save_token(alias: str, token: str, require_platform: bool = False) -> None:
    try:
        secret_cli("put", f"--alias={alias}", "--value-from=-", "--kind=HexiGrid Link token", "--usage-hint=Use only with the paired HexiGrid origin", stdin=token)
        if extract_secret_value(secret_cli("get", f"--alias={alias}")) != token:
            raise RuntimeError("The protected vault did not retain the credential")
    except RuntimeError as error:
        if require_platform or not getattr(error, "store_unavailable", False): raise
        VAULT_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        target = vault_path(alias)
        if os.name == "nt":
            target = target.with_name(target.name + ".dpapi")
            target.write_text(windows_protect(token), encoding="ascii")
            return
        target.write_text(token, encoding="utf-8")
        try: os.chmod(target, 0o600)
        except OSError: pass


def storage_status(args) -> None:
    config_path(args.connection)
    record = None
    routing_readable = credential_readable = False
    try: record = load_config(args.connection); routing_readable = True
    except (RuntimeError, OSError, ValueError): pass
    for alias in (record_alias(record),) if record else (credential_alias(args.connection), f"hexigrid-link-{args.connection}"):
        try:
            credential_readable = bool(get_token(alias))
            if credential_readable: break
        except (RuntimeError, OSError, ValueError): pass
    code = "SAVED_CONNECTION_READABLE" if routing_readable and credential_readable else "CONNECTION_STORAGE_UNREADABLE" if not routing_readable and not credential_readable else "CREDENTIAL_STORAGE_UNREADABLE" if routing_readable else "ROUTING_STORAGE_UNREADABLE"
    print(json.dumps({"ok": routing_readable and credential_readable, "connectionId": args.connection, "routingReadable": routing_readable, "credentialReadable": credential_readable, "code": code, "invitationUsed": False}))


def context(connection: str):
    record = load_config(connection)
    if record.get("mode") == "outbound-companion":
        raise RuntimeError(
            "This Link uses the outbound companion transport. Run the same command with "
            "node scripts/companion_client.mjs; the public relay intentionally does not expose "
            "the direct-HTTPS /agent-link/v1 routes."
        )
    token = get_token(record_alias(record))
    if not record.get("storage"):
        try:
            if extract_secret_value(secret_cli("get", f"--alias={record_alias(record)}")) == token:
                record["storage"] = "platform-vault"; save_config(record)
        except RuntimeError: pass
    return record, token


def pair(args) -> None:
    invitation = args.invite
    if invitation is None:
        if sys.stdin.isatty():
            # getpass can fall back to echoed input when the terminal cannot hide it.
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                try:
                    invitation = getpass.getpass("Private HexiGrid invitation: ")
                except (getpass.GetPassWarning, EOFError):
                    raise RuntimeError("Could not read the invitation without echo. Use your tool’s private standard input.") from None
        else:
            invitation = sys.stdin.readline(8193).strip()
    if not invitation or len(invitation) > 8192:
        raise RuntimeError("Provide one complete private HexiGrid invitation")
    try:
        parsed = urllib.parse.urlparse(invitation)
    except ValueError:
        raise RuntimeError("The private HexiGrid invitation is invalid") from None
    if parsed.scheme not in ("https", "http") or (parsed.scheme == "http" and parsed.hostname not in ("localhost", "127.0.0.1", "::1")):
        raise RuntimeError("The invitation must use HTTPS except on the same computer")
    invite_id = urllib.parse.parse_qs(parsed.query).get("invite", [""])[0]; invite_secret = urllib.parse.parse_qs(parsed.fragment).get("secret", [""])[0]
    if not invite_id or not invite_secret:
        raise RuntimeError("The invitation is incomplete. Use the full private Pair Link line from the owner's HexiGrid, including everything after #. The setup download does not contain the invitation.")
    storage = check_storage(args)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    client_device_id = f"companion-device-{uuid.uuid4()}"
    result = request(origin, "/agent-link/v1/pair", "POST", payload={"inviteId": invite_id, "secret": invite_secret, "clientDeviceId": client_device_id, "identity": {"name": args.name, "framework": args.framework, "externalId": args.external_id, "version": "skill-1"}, "capabilities": CAPABILITIES})
    connection = result["connection"]; token = result["token"]; alias = credential_alias(connection['id'])
    record = {"mode": "direct-https", "framework": args.framework, "connectionId": connection["id"], "origin": origin, "tokenAlias": alias, "storage": storage, "clientDeviceId": client_device_id, "lastSequence": 0, "capabilities": connection["capabilities"]}
    save_stage = "credential"
    for attempt in range(3):
        try:
            save_stage = "credential"; save_token(alias, token, storage == "platform-vault")
            save_stage = "routing"; save_config(record); break
        except (RuntimeError, OSError):
            if attempt < 2: continue
            print(json.dumps({"ok": False, "paired": True, "saved": False, "connectionId": connection["id"], "storage": storage, "code": "CREDENTIAL_SAVE_FAILED" if save_stage == "credential" else "ROUTING_SAVE_FAILED", "error": "Connected, but the protected save failed. Do not report setup complete or reuse the invitation"}))
            raise SystemExit(1)
    print(json.dumps({"ok": True, "connectionId": connection["id"], "capabilities": connection["capabilities"], "storage": storage, "saved": True, "orientation": result.get("orientation")}))


def orientation(args) -> None:
    record, token = context(args.connection)
    print(json.dumps({"ok": True, "result": request(record_origin(record), "/agent-link/v1/orientation", "GET", token)}))


def events(args) -> None:
    if args.after is not None and (args.after < 0 or args.after > 9007199254740991):
        raise RuntimeError("--after must be a nonnegative safe integer")
    if args.wait_ms < 0 or args.wait_ms > 25000:
        raise RuntimeError("--wait-ms must be an integer from 0 to 25000")
    record, token = context(args.connection)
    try:
        request(record_origin(record), "/agent-link/v1/heartbeat", "POST", token,
                {"transport": "https", "clientDeviceId": record.get("clientDeviceId", ""), "afterAudioSequence": record.get("lastAudioSequence", 0), "afterSpeakerSequence": record.get("lastSpeakerSequence", 0)})
        record_heartbeat(args.connection)
    except RuntimeError:
        # A status refresh must not prevent an otherwise authorized event read.
        pass
    result = request(record_origin(record), "/agent-link/v1/events/poll", "POST", token,
                     {"after": args.after if args.after is not None else int(record.get("lastSequence", 0)), "waitMs": args.wait_ms})
    print(json.dumps({"ok": True, "result": result}))


def dot_resume_after(page, after):
    """Advance only past events that the server confirms are no longer actionable."""
    through = after
    for event in page["events"]:
        if event["type"] == "room-message":
            break
        sequence = event["sequence"]
        if type(sequence) is not int or sequence <= through or sequence > page["nextAfter"]:
            raise RuntimeError("Invalid Dot event sequence")
        through = sequence
    return through


def dot_inbox(args) -> None:
    """A single wake reads queued turns. Only a server-confirmed reply retires a turn."""
    record, token = context(args.connection)
    if record.get("framework") != "dot" or record.get("connectionId") != args.connection:
        raise RuntimeError("dot-inbox requires the matching Dot connection")
    origin = record_origin(record)
    # Independent of listen's transport acknowledgment and non-room event cursors.
    cursor = config_path(args.connection).with_suffix(".rooms")
    try:
        after = int(cursor.read_text(encoding="ascii"))
        if not 0 <= after <= 9007199254740991:
            after = 0
    except (FileNotFoundError, ValueError):
        after = 0
    while True:
        page = request(origin, "/agent-link/v1/events/poll", "POST", token,
                       {"after": after, "waitMs": 0})
        through = dot_resume_after(page, after)
        if through > after:
            cursor.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            temp = cursor.with_suffix(f".rooms-{uuid.uuid4()}")
            try:
                with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
                    output.write(str(through))
                os.replace(temp, cursor)
            finally:
                temp.unlink(missing_ok=True)
        pending = [event for event in page["events"] if event["type"] == "room-message"]
        if pending or not page.get("hasMore"):
            print(json.dumps({"ok": True, "result": {"events": pending,
                              "nextAfter": through, "hasMore": bool(page.get("hasMore"))}}))
            return
        if through <= after:
            raise RuntimeError("Dot inbox cursor did not advance")
        after = through


def dot_wait(args) -> None:
    """Wait across idle HTTP timeouts. Only the Dot's signed reply consumes a turn."""
    record, token = context(args.connection)
    if str(record.get("framework", "")).lower() != "dot":
        raise RuntimeError("dot-wait requires a Dot connection")
    origin = record_origin(record)
    # Re-scan retained turns on restart, even after a previous listen acknowledged
    # the transport. The server masks completed, expired and revoked turns.
    after = 0
    heartbeat_at = 0
    failures = 0
    while True:
        try:
            if time.monotonic() >= heartbeat_at:
                request(origin, "/agent-link/v1/heartbeat", "POST", token,
                        {"transport": "https", "clientDeviceId": record["clientDeviceId"]})
                record_heartbeat(args.connection)
                heartbeat_at = time.monotonic() + 45
            page = request(origin, "/agent-link/v1/events/poll", "POST", token,
                           {"after": after, "waitMs": 25000})
        except (LinkInterrupted, http.client.IncompleteRead):
            # Retry only idempotent reads on this same device. Never advance the
            # cursor on partial delivery or retry authorization and policy errors.
            if failures >= 3:
                raise
            time.sleep(2 ** failures)
            failures += 1
            continue
        failures = 0
        if any(event["type"] == "room-message" for event in page["events"]):
            # Leave private content in Link until the Dot reads it.
            print(json.dumps({"ok": True, "pending": True, "after": after}), flush=True)
            return
        if page["events"] and page["nextAfter"] <= after:
            raise RuntimeError("Link event cursor did not advance")
        after = page["nextAfter"]
        if not page["events"] and not page.get("timedOut"):
            time.sleep(1)


def listen(args) -> None:
    record, token = context(args.connection); deadline = time.monotonic() + max(1, min(args.timeout, 55))
    while time.monotonic() < deadline:
        try:
            request(record_origin(record), "/agent-link/v1/heartbeat", "POST", token, {"transport": "https", "clientDeviceId": record.get("clientDeviceId", ""), "afterAudioSequence": record.get("lastAudioSequence", 0), "afterSpeakerSequence": record.get("lastSpeakerSequence", 0)})
            record_heartbeat(args.connection)
            result = request(record_origin(record), "/agent-link/v1/events/poll", "POST", token, {"after": int(record.get("lastSequence", 0)), "waitMs": min(20000, max(1000, int((deadline - time.monotonic()) * 1000)))})
            events = result.get("events", [])
            if events:
                through = max(int(item["sequence"]) for item in events)
                request(record_origin(record), "/agent-link/v1/ack", "POST", token, {"through": through})
                record["lastSequence"] = through; save_config(record); print(json.dumps({"ok": True, "events": events})); return
        except RuntimeError as error:
            if not transient_profile_error(error) or time.monotonic() >= deadline: raise
        time.sleep(1)
    print(json.dumps({"ok": True, "events": [], "timedOut": True}))


def post_command(args, endpoint: str, payload: dict) -> None:
    record, token = context(args.connection); result = request(record_origin(record), endpoint, "POST", token, payload)
    if result.get("jsonrpc") == "2.0" and result.get("error"):
        raise RuntimeError(result["error"].get("message") or "The private memory tool failed")
    print(json.dumps({"ok": True, "result": result}))


def send(args) -> None:
    post_command(args, "/agent-link/v1/messages", {"clientMessageId": f"msg-{uuid.uuid4()}", "type": "message", "text": args.text})


def room_attachment(args) -> None:
    record, token = context(args.connection)
    downloaded = download_room_attachment(record_origin(record), token, args.event, args.attachment, args.output)
    print(json.dumps({"ok": True, "result": downloaded}))


def download_room_attachment(origin, token, event_id, file_id, output):
    if not re.fullmatch(r"link-event-[a-f0-9-]{36}", event_id) or not re.fullmatch(r"file-[a-f0-9-]{36}", file_id):
        raise RuntimeError("Use the exact event and attachment IDs from this room message")
    path = f"/agent-link/v1/room-attachments/{event_id}/{file_id}"
    result = request(origin, path, token=token)
    file = result.get("attachment") or {}
    encoded = result.get("base64")
    if (result.get("eventId") != event_id or file.get("id") != file_id
            or type(file.get("bytes")) is not int or not 0 < file["bytes"] <= 6 * 1024 * 1024
            or not isinstance(encoded, str) or len(encoded) != ((file["bytes"] + 2) // 3) * 4):
        raise RuntimeError("Invalid chat attachment response")
    data = base64.b64decode(encoded, validate=True)
    if len(data) != file["bytes"] or hashlib.sha256(data).hexdigest() != file.get("sha256"):
        raise RuntimeError("Chat attachment verification failed")
    with open(output, "xb", opener=lambda name, flags: os.open(name, flags, 0o600)) as stream:
        stream.write(data)
    return {"savedTo": output, "bytes": len(data), "sha256": file["sha256"]}


def room_reply(args) -> None:
    payload = {"roomId": args.room, "eventId": args.event}
    if args.command == "room-skip":
        payload["abstain"] = True
    else:
        payload["text"] = args.text
    post_command(args, "/agent-link/v1/rooms/reply", payload)


def history(args) -> None:
    post_command(args, "/agent-link/v1/messages/history", {"limit": args.limit, **({"before": args.before} if args.before else {})})


def memory_shares(args) -> None:
    post_command(args, "/agent-link/v1/shared-memory", {"operation": "list", "limit": args.limit, **({"after": args.after} if args.after else {})})


def memory_shared_context(args) -> None:
    post_command(args, "/agent-link/v1/shared-memory", {"operation": "recall", "shareId": args.share, "maxBytes": args.max_bytes,
        **({"cursor": args.cursor} if args.cursor else {})})


def memory_feedback(args) -> None:
    try:
        retrieval_id = str(uuid.UUID(args.retrieval))
    except (ValueError, AttributeError):
        raise RuntimeError("Retrieval ID is invalid") from None
    if retrieval_id != args.retrieval.lower(): raise RuntimeError("Retrieval ID is invalid")
    useful_ids = []
    if args.useful:
        useful_ids = [value.strip() for value in args.useful.split(",")]
    if len(useful_ids) > 100: raise RuntimeError("Useful memory IDs must contain at most 100 IDs")
    for value in useful_ids:
        if not value.lower().startswith("memory-"): raise RuntimeError("Useful memory ID is invalid")
        try: normalized = str(uuid.UUID(value[7:]))
        except ValueError: raise RuntimeError("Useful memory ID is invalid") from None
        if value[7:].lower() != normalized: raise RuntimeError("Useful memory ID is invalid")
    post_command(args, "/agent-link/v1/memory-mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "record-retrieval-feedback", "arguments": {"retrievalId": retrieval_id,
        "usefulIds": list(dict.fromkeys(value.lower() for value in useful_ids))}}})


def skill_write(args) -> None:
    payload = json.loads(Path(args.file).read_text(encoding="utf-8"))
    if not isinstance(payload, dict): raise RuntimeError("Skill request must be a JSON object")
    payload["operation"] = args.command.removeprefix("skill-")
    post_command(args, "/agent-link/v1/skills", payload)


def tasks(args) -> None:
    payload = {"operation": "list", "limit": args.limit}
    if args.after: payload["after"] = args.after
    post_command(args, "/agent-link/v1/tasks", payload)


def task_action(args) -> None:
    payload = json.loads(Path(args.file).read_text(encoding="utf-8")) if getattr(args, "file", None) else {"taskId": args.id}
    if not isinstance(payload, dict): raise RuntimeError("Task request must be a JSON object")
    payload["operation"] = args.command.removeprefix("task-")
    if getattr(args, "request_id", None) is not None:
        payload["requestId"] = args.request_id
    post_command(args, "/agent-link/v1/tasks", payload)


def skills(args) -> None:
    if not 1 <= args.limit <= 20: raise RuntimeError("Skill page limit must be 1 to 20")
    post_command(args, "/agent-link/v1/skills", {"operation": "list", "limit": args.limit,
        **({"after": args.after} if args.after else {})})


def skill(args) -> None:
    if args.before_revision is not None and args.depth != 1: raise RuntimeError("--before-revision requires --depth 1")
    if args.before_revision is not None and args.before_revision < 1: raise RuntimeError("Skill revision cursor must be a positive integer")
    if args.limit is not None and not 1 <= args.limit <= 20: raise RuntimeError("Skill page limit must be 1 to 20")
    post_command(args, "/agent-link/v1/skills", {"operation": "get", "skillId": args.id, "depth": args.depth,
        **({"beforeRevision": args.before_revision} if args.before_revision else {}),
        **({"limit": args.limit} if args.limit is not None else {})})


def ask(args) -> None:
    post_command(args, "/agent-link/v1/cognition", {"clientMessageId": f"cognition-{uuid.uuid4()}", "content": args.text})


def harness(args) -> None:
    post_command(args, "/agent-link/v1/harness-jobs", {"clientJobId": f"job-{uuid.uuid4()}", "prompt": args.text, "approved": args.approved})


def job(args) -> None:
    record, token = context(args.connection)
    result = request(record_origin(record), f"/agent-link/v1/harness-jobs/{urllib.parse.quote(args.job_id, safe='')}", token=token)
    print(json.dumps({"ok": True, "result": result}))


def cancel_job(args) -> None:
    post_command(args, f"/agent-link/v1/harness-jobs/{urllib.parse.quote(args.job_id, safe='')}/cancel", {})


def identity(args) -> None:
    post_command(args, "/agent-link/v1/identity", {"identity": json.loads(Path(args.file).read_text(encoding="utf-8"))})


def tokens(args) -> None:
    post_command(args, "/agent-link/v1/tokens", {"origin": args.origin, "before": args.before, "after": args.after, "unit": args.unit, "note": args.note})


def continuity(args) -> None:
    post_command(args, "/agent-link/v1/continuity", json.loads(Path(args.file).read_text(encoding="utf-8")))

def profile_directory(connection):
    return heartbeat_path(connection).with_suffix(".profiles")


def source_stamp(path, files):
    result = []
    for source in [path, *files]:
        info = source.stat()
        result.append([info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns])
    return digest(result)


def profile_sources(path, files, multiple, expected=None):
    """Read only the selected record and pinned attachments, never a directory."""
    if expected and any(not p.is_file() or p.resolve() != p for p in [path, *files]):
        raise ValueError("Source path changed")
    raw = path.read_bytes()
    body = json.loads(raw.decode("utf-8"))
    key = digest([body.get("kind"), body.get("sourceId")])
    if expected and key != expected["key"]:
        raise ValueError("Source identity changed")
    if files:
        if body.get("kind") not in ("media", "project") or multiple and body["kind"] != "project":
            raise RuntimeError("Use a media or project record for one attachment or a project for --attachments")
        body.pop("file", None)
        body.pop("files", None)
    attachments = []
    for source in files:
        with source.open("rb") as stream:
            checksum = hashlib.sha256()
            while block := stream.read(262144):
                checksum.update(block)
            if not stream.tell():
                raise RuntimeError("Choose a nonempty attachment")
            attachments.append({"name": source.name, "size": stream.tell(), "sha256": checksum.hexdigest()})
    if attachments:
        body.update({"files": attachments} if multiple else {"file": attachments[0]})
    return body, attachments, key, digest([hashlib.sha256(raw).hexdigest(), attachments])


def send_profile(body, files, attachments, post):
    for source, info in zip(files, attachments):
        with source.open("rb") as stream:
            offset = 0
            while offset < info["size"]:
                stream.seek(offset)
                block = stream.read(min(262144, info["size"] - offset))
                if not block:
                    raise RuntimeError("The attachment changed during upload")
                result = post({"kind": "attachment-chunk", "sourceId": body["sourceId"],
                               "file": info, "offset": offset, "data": base64.b64encode(block).decode("ascii")})
                through = result.get("record", {}).get("offset")
                if type(through) is not int or not offset < through <= info["size"]:
                    raise RuntimeError("HexiGrid returned an invalid upload offset")
                offset = through
    return post(body)


def profile_mac(token, connection, entry):
    message = stable(["profile-source-v1", connection, entry]).encode()
    return hmac.new(token.encode(), message, hashlib.sha256).hexdigest()


def write_profile_ref(target, token, connection, entry):
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = target.with_suffix("." + uuid.uuid4().hex)
    try:
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as out:
            json.dump([entry, profile_mac(token, connection, entry)], out)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)


def transient_profile_error(error):
    return (getattr(error, "status", None) in TRANSIENT_HTTP_CODES or isinstance(error, LinkInterrupted)
            or str(error).startswith("HexiGrid connection failed after retries"))


def profile_sync(args) -> None:
    connection = args.connection
    path = Path(args.file).absolute()
    target = profile_directory(connection) / (digest(os.path.normcase(str(path))) + ".json")
    if args.unfollow:
        target.unlink(missing_ok=True)
        print(json.dumps({"ok": True, "following": False}))
        return
    paths = (json.loads(Path(args.attachments).read_text(encoding="utf-8")) if args.attachments
             else [args.attachment] if args.attachment else [])
    if (not isinstance(paths, list) or args.attachments and not paths
            or any(not isinstance(p, str) or not p for p in paths)):
        raise RuntimeError("Provide a JSON array of local attachment paths")
    files = [Path(p).absolute() for p in paths]
    if len({p.name.casefold() for p in files}) != len(files):
        raise RuntimeError("Provide distinct project file names")
    multiple = bool(args.attachments)
    stamp = source_stamp(path, files)
    body, attachments, key, fingerprint = profile_sources(path, files, multiple)
    revisioned = body.get("kind") in ("memory", "rule", "goal", "skill", "project", "media") and bool(body.get("sourceId"))
    eligible = revisioned and all(p.is_file() and p.resolve() == p for p in [path, *files])
    if args.follow and not eligible:
        raise RuntimeError("Follow requires a revisioned record with a stable sourceId and regular local files")
    record, token = context(connection)
    origin = record_origin(record)
    entry = {"path": str(path), "files": list(map(str, files)), "multiple": multiple, "key": key,
             "hash": fingerprint, "stamp": stamp, "follow": args.follow, "pending": True}
    # Re-submitting the same export for verification must not cancel its
    # ongoing consent. A different identity or file list never inherits it.
    previous = None
    if eligible and target.exists():
        previous = target.read_bytes()
        try:
            prior, signature = json.loads(previous)
            if (hmac.compare_digest(signature, profile_mac(token, connection, prior))
                    and prior["follow"] and not prior["pending"]
                    and all(entry[k] == prior[k] for k in ("path", "key", "files", "multiple"))):
                entry["follow"] = True
                body.setdefault("expectedRevision", prior["revision"])
            else:
                previous = None
        except (TypeError, KeyError, ValueError):
            previous = None
    if revisioned and previous is None:
        target.unlink(missing_ok=True)
    try:
        result = send_profile(body, files, attachments,
                              lambda item: request(origin, "/agent-link/v1/profile-sync", "POST", token, item))
    except RuntimeError as error:
        if getattr(error, "link_revoked", False):
            clear_profile_sources(connection)
        elif previous is not None and transient_profile_error(error):
            error.queued = target.exists() and target.read_bytes() == previous
        elif eligible and transient_profile_error(error):
            try:
                write_profile_ref(target, token, connection, entry)
                error.queued = True
            except OSError:
                error.queued = False
        raise
    response = {"ok": True, "result": result}
    if entry["follow"] and (previous is None or (target.exists() and target.read_bytes() == previous)):
        revision = result["record"]["revision"]
        write_profile_ref(target, token, connection, {**entry, "pending": False, "revision": revision})
        response.update(following=True)
    print(json.dumps(response))


@contextmanager
def profile_worker_lock(folder):
    # OS locks are released on process exit, including an interrupted provider wake.
    with os.fdopen(os.open(folder / ".lock", os.O_RDWR | os.O_CREAT, 0o600), "r+b") as lock:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def clear_profile_sources(connection):
    for ref in profile_directory(connection).glob("*.json"):
        ref.unlink(missing_ok=True)


def refresh_profile_sources(connection):
    folder = profile_directory(connection)
    counts = {"saved": 0, "retired": 0, "deferred": 0, "unchanged": 0}
    if not folder.is_dir():
        return counts
    with profile_worker_lock(folder):
        refs = sorted(folder.glob("*.json"), key=lambda p: p.stat().st_mtime_ns)
        if not refs:
            return counts
        counts["deferred"] = len(refs)
        record, token = context(connection)
        origin = record_origin(record)
        deadline = time.monotonic() + 30
        try:
            orientation = request(origin, "/agent-link/v1/orientation", token=token, timeout=6, attempts=2)["orientation"]
        except RuntimeError as error:
            # Expired signatures, a locked host and a missing device credential
            # do not revoke consent to follow the existing local exports.
            if getattr(error, "link_revoked", False):
                clear_profile_sources(connection)
            raise
        # A saved Link can lose profile access temporarily. Recheck on its next
        # signed wake, keeping local references until unfollow or revocation.
        if orientation.get("connection", {}).get("id", connection) != connection or not orientation.get("profileSync", {}).get("availability", {}).get("canWrite"):
            return counts
        for target in refs[:16]:
            if time.monotonic() >= deadline:
                break
            try:
                raw = target.read_bytes()
            except FileNotFoundError:
                continue
            def post(item):
                if target.read_bytes() != raw:
                    raise ValueError("Source withdrawn")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise LinkInterrupted("Retry on the next wake")
                return request(origin, "/agent-link/v1/profile-sync", "POST", token, item,
                               timeout=min(remaining, 8), attempts=1)
            try:
                entry, mac = json.loads(raw)
                if not hmac.compare_digest(mac, profile_mac(token, connection, entry)):
                    raise ValueError("Source reference changed")
                path, files = Path(entry["path"]), [Path(p) for p in entry["files"]]
                try:
                    stamp = source_stamp(path, files)
                except (FileNotFoundError, PermissionError):
                    if not entry["follow"]:
                        raise
                    os.utime(target, None)
                    continue
                if not entry["pending"] and entry["stamp"] == stamp:
                    counts["unchanged"] += 1
                    counts["deferred"] -= 1
                    os.utime(target, None)
                    continue
                try:
                    body, attachments, _, fingerprint = profile_sources(path, files, entry["multiple"], entry)
                except (FileNotFoundError, PermissionError, json.JSONDecodeError, UnicodeDecodeError):
                    if not entry["follow"]:
                        raise
                    # The editor may have truncated the export or be swapping files.
                    os.utime(target, None)
                    continue
                if entry["pending"]:
                    if fingerprint != entry["hash"]:
                        raise ValueError("Unconfirmed source changed")
                elif fingerprint == entry["hash"]:
                    counts["unchanged"] += 1
                    counts["deferred"] -= 1
                    os.utime(target, None)
                    continue
                else:
                    body["expectedRevision"] = entry["revision"]
                result = send_profile(body, files, attachments, post)
                counts["saved"] += 1
                counts["deferred"] -= 1
                if entry["follow"] and target.read_bytes() == raw:
                    write_profile_ref(target, token, connection, {**entry, "hash": fingerprint, "stamp": stamp,
                        "pending": False, "revision": result["record"]["revision"]})
                    continue
            except (RuntimeError, ValueError, TypeError, KeyError, AttributeError, OSError) as error:
                if getattr(error, "link_revoked", False):
                    clear_profile_sources(connection)
                    raise
                if getattr(error, "status", None) in (401, 403, 410) or transient_profile_error(error):
                    if target.exists():
                        os.utime(target, None)
                    break
                counts["retired"] += 1
                counts["deferred"] -= 1
            # Retire a completed one-off, invalid source, conflict or permanent denial.
            if target.exists() and target.read_bytes() == raw:
                target.unlink(missing_ok=True)
    return counts


def start_profile_refresh(connection):
    try:
        if not any(profile_directory(connection).glob("*.json")):
            return
        # A short-lived worker uses its own vault handle. Never hold the inbox
        # or pass tokens, paths, or the event cursor through the subprocess.
        subprocess.Popen([sys.executable, "-B", str(Path(__file__).resolve()), "profile-refresh", "--connection", connection],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                         start_new_session=os.name != "nt")
    except (OSError, RuntimeError):
        pass


def continuity_request(args) -> None:
    post_command(args, "/agent-link/v1/continuity/export-request", {})


def continuity_request_status(args) -> None:
    record, token = context(args.connection)
    request_id = urllib.parse.quote(args.request_id, safe="")
    result = request(record_origin(record), f"/agent-link/v1/continuity/export-request/{request_id}", token=token)
    print(json.dumps({"ok": True, "result": result}))


def desktop_frame(args) -> None:
    record, token = context(args.connection)
    result = request(record_origin(record), "/agent-link/v1/desktop/frame", token=token)
    if args.output:
        import base64 as _base64
        Path(args.output).write_bytes(_base64.b64decode(result["frame"]["data"]))
        result["frame"].pop("data", None)
        result["frame"]["savedTo"] = args.output
    else:
        result["frame"].pop("data", None)
        result["frame"]["notice"] = "Use --output to save the private frame locally; it is never printed to the terminal."
    print(json.dumps({"ok": True, "result": result}))


def desktop_input(args) -> None:
    try:
        payload = json.loads(args.json)
    except json.JSONDecodeError as error:
        raise RuntimeError(f"The computer action is not valid JSON: {error.msg}") from None
    if args.command == "desktop-uia-act":
        post_command(args, "/agent-link/v1/desktop/uia-act", {"action": payload})
    else:
        post_command(args, "/agent-link/v1/desktop/input", {"input": payload})


def desktop_uia_inspect(args) -> None:
    post_command(args, "/agent-link/v1/desktop/uia-inspect", {})


def desktop_start(args) -> None:
    post_command(args, "/agent-link/v1/desktop/start", {})


def desktop_stop(args) -> None:
    post_command(args, "/agent-link/v1/desktop/stop", {})


def virtual_computers(args) -> None:
    payload = {"operation": args.operation}
    if args.operation in ("start", "stop"):
        if not args.vm_id: raise RuntimeError("--vm-id is required for start and stop")
        payload["vmId"] = args.vm_id
    elif args.operation == "configure":
        if not args.vm_id: raise RuntimeError("--vm-id is required for configure")
        if args.cpu_count is None or args.memory_mib is None or args.disk_gib is None: raise RuntimeError("--cpu-count, --memory-mib and --disk-gib are required for configure")
        if args.cpu_count < 1 or args.memory_mib < 512 or args.disk_gib < 1: raise RuntimeError("VM resources must be positive; memory must be at least 512 MiB")
        payload.update({"vmId": args.vm_id, "resources": {"cpuCount": args.cpu_count, "memoryMiB": args.memory_mib, "diskGiB": args.disk_gib}})
    elif args.operation == "import":
        if not args.image or not args.os: raise RuntimeError("--image and --os are required for import")
        payload.update({"imagePath": args.image, "os": args.os})
    post_command(args, "/agent-link/v1/vms", payload)


def desktop_media(args) -> None:
    record, token = context(args.connection)
    result = request(record_origin(record), "/agent-link/v1/desktop/media", "POST", token, {"afterCameraSequence": 0 if args.fresh_camera else args.after_camera, "afterAudioSequence": args.after_audio, "afterSpeakerSequence": args.after_speaker, "freshCamera": args.fresh_camera})
    if not args.include_data:
        if result.get("camera"):
            result["camera"].pop("data", None)
            result["camera"]["notice"] = "Use --include-data only when the current owner grant allows private media bytes."
        for group in ("video", "audio", "speaker"):
            for segment in result.get(group, []):
                segment.pop("data", None)
                segment["notice"] = "Use --include-data only when the current owner grant allows private media bytes."
    print(json.dumps({"ok": True, "result": result}))


def desktop_speaker(args) -> None:
    try:
        payload = json.loads(args.json)
    except json.JSONDecodeError as error:
        raise RuntimeError(f"The speaker payload is not valid JSON: {error.msg}") from None
    post_command(args, "/agent-link/v1/desktop/speaker", {"mimeType": payload.get("mimeType"), "data": payload.get("data"), "durationMs": payload.get("durationMs", 1000)})


def heartbeat(args) -> None:
    record, token = context(args.connection)
    result = request(record_origin(record), "/agent-link/v1/heartbeat", "POST", token, {"transport": "https", "clientDeviceId": record.get("clientDeviceId", ""), "afterAudioSequence": args.after_audio, "afterSpeakerSequence": args.after_speaker})
    record_heartbeat(args.connection)
    print(json.dumps({"ok": True, "result": result}))


def forget(args) -> None:
    record = load_config(args.connection)
    clear_profile_sources(args.connection)
    aliases = (record_alias(record), record_routing_alias(record)) if record.get("storage") == "platform-vault" else () if record.get("storage") else (record_alias(record),)
    for alias in aliases:
        try: secret_cli("revoke", f"--alias={alias}")
        except RuntimeError as error:
            if record.get("storage") == "platform-vault" or not getattr(error, "store_unavailable", False): raise
    vault_path(record_alias(record)).unlink(missing_ok=True)
    protected = vault_path(record_alias(record))
    protected.with_name(protected.name + ".dpapi").unlink(missing_ok=True)
    if record.get("framework") == "dot":
        config_path(args.connection).with_suffix(".rooms").unlink(missing_ok=True)
    config_path(args.connection).unlink(missing_ok=True)
    heartbeat_path(args.connection).unlink(missing_ok=True)
    print(json.dumps({"ok": True, "forgotten": args.connection}))


def set_origin(args) -> None:
    parsed = urllib.parse.urlparse(args.origin)
    if parsed.scheme not in ("https", "http") or (parsed.scheme == "http" and parsed.hostname not in ("localhost", "127.0.0.1", "::1")) or not parsed.netloc:
        raise RuntimeError("The new origin must use HTTPS except on the same computer")
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise RuntimeError("Enter only the HexiGrid origin, without a path, credentials, query, or fragment")
    record = load_config(args.connection)
    if record.get("mode") == "outbound-companion":
        raise RuntimeError("This Link uses the outbound companion transport. Change its relay origin with node scripts/companion_client.mjs set-origin.")
    record["origin"] = f"{parsed.scheme}://{parsed.netloc}"; record.pop("baseUrl", None); save_config(record)
    print(json.dumps({"ok": True, "connectionId": args.connection, "origin": record["origin"]}))


def avatar_read(args) -> None:
    record, token = context(args.connection)
    result = request(record_origin(record), "/agent-link/v1/avatar", "GET", token)
    print(json.dumps({"ok": True, "result": result}))


def avatar_update(args) -> None:
    payload = json.loads(Path(args.file).read_text(encoding="utf-8"))
    if not isinstance(payload, dict): raise RuntimeError("Avatar request must be a JSON object")
    post_command(args, "/agent-link/v1/avatar", payload)


def portrait_read(args) -> None:
    record, token = context(args.connection)
    result = request(record_origin(record), "/agent-link/v1/avatar/portrait", "GET", token)
    if args.output:
        image = re.fullmatch(r"data:image/(png|jpeg|webp|gif);base64,([a-z0-9+/]+={0,2})", result.get("image", ""), re.IGNORECASE)
        if not image:
            raise RuntimeError("This profile has no picture to save. Read orientation for its appearance description.")
        data = base64.b64decode(image[2], validate=True)
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600), "wb") as file:
            file.write(data)
        print(json.dumps({"ok": True, "savedTo": args.output, "mimeType": f"image/{image[1]}", "appearance": result.get("appearance")}))
        return
    print(json.dumps({"ok": True, "result": result}))


def portrait_update(args) -> None:
    payload = {"animate": not args.still}
    if args.image:
        picture = Path(args.image)
        if picture.stat().st_size > 1_000_000: raise RuntimeError("Choose a portrait smaller than 1 MB")
        mime = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp"}.get(picture.suffix.lower())
        if not mime: raise RuntimeError("Choose PNG, JPEG or WebP")
        payload["imageData"] = "data:image/" + mime + ";base64," + base64.b64encode(picture.read_bytes()).decode("ascii")
    post_command(args, "/agent-link/v1/avatar/portrait", payload)


def profile_photo(args) -> None:
    picture = Path(args.image)
    mime = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".gif": "gif"}.get(picture.suffix.lower())
    if not mime:
        raise RuntimeError("Choose a PNG, JPEG, WebP or GIF image")
    with picture.open("rb") as file:
        data = file.read(1_200_001)
    if not data or len(data) > 1_199_000:
        raise RuntimeError("Choose a nonempty profile image under 1.19 MB")
    record, token = context(args.connection)
    origin = record_origin(record)
    route = "/agent-link/v1/workbench"
    profile = request(origin, route, "POST", token, {"tool": "agents.read", "input": {"agentId": args.agent}})["result"]
    image = "data:image/" + mime + ";base64," + base64.b64encode(data).decode("ascii")
    update = {"avatarImage": image}
    if args.description is not None:
        update["appearanceDescription"] = args.description
    result = request(origin, route, "POST", token, {"tool": "agents.update", "input": {
        "agentId": profile["id"], "revision": profile["revision"], "profile": update
    }})
    print(json.dumps({"ok": True, "result": result["result"]}))


def main() -> None:
    parser = argparse.ArgumentParser(description="Connect an existing agent to its owner's HexiGrid")
    commands = parser.add_subparsers(dest="command", required=True)
    command = commands.add_parser("avatar-portrait-read"); command.add_argument("--connection", required=True); command.add_argument("--output", help="Save the picture to a new local file"); command.set_defaults(run=portrait_read)
    command = commands.add_parser("avatar-portrait"); command.add_argument("--connection", required=True); command.add_argument("--image"); command.add_argument("--still", action="store_true"); command.set_defaults(run=portrait_update)
    command = commands.add_parser("profile-photo", help="Set the photo on a team profile using the existing workbench grant")
    command.add_argument("--connection", required=True)
    command.add_argument("--agent", required=True, help="Exact HexiGrid agent ID")
    command.add_argument("--image", required=True, help="Local generated image file")
    command.add_argument("--description", help="Appearance text the agent can read during its turns")
    command.set_defaults(run=profile_photo)
    command = commands.add_parser("avatar-read"); command.add_argument("--connection", required=True); command.set_defaults(run=avatar_read)
    command = commands.add_parser("avatar-update"); command.add_argument("--connection", required=True); command.add_argument("--file", required=True); command.set_defaults(run=avatar_update)
    command = commands.add_parser("storage-check"); command.add_argument("--framework", default=""); command.add_argument("--ephemeral", action="store_true"); command.set_defaults(run=storage_check)
    command = commands.add_parser("storage-status"); command.add_argument("--connection", required=True); command.set_defaults(run=storage_status)
    command = commands.add_parser("pair"); command.add_argument("--invite", help="Legacy argument. Prefer private standard input."); command.add_argument("--name", required=True); command.add_argument("--framework", default="external-agent"); command.add_argument("--external-id", default=""); command.add_argument("--ephemeral", action="store_true"); command.set_defaults(run=pair)
    command = commands.add_parser("listen"); command.add_argument("--connection", required=True); command.add_argument("--timeout", type=int, default=25); command.set_defaults(run=listen)
    command = commands.add_parser("dot-wait"); command.add_argument("--connection", required=True); command.set_defaults(run=dot_wait)
    command = commands.add_parser("dot-inbox"); command.add_argument("--connection", required=True); command.set_defaults(run=dot_inbox)
    command = commands.add_parser("events"); command.add_argument("--connection", required=True); command.add_argument("--after", type=int); command.add_argument("--wait-ms", type=int, default=0); command.set_defaults(run=events)
    command = commands.add_parser("room-attachment", help="Verify a pending room attachment and save to a new private file")
    for flag in ("connection", "event", "attachment", "output"):
        command.add_argument("--" + flag, required=True)
    command.set_defaults(run=room_attachment)
    for name in ("room-reply", "room-skip"):
        command = commands.add_parser(name)
        command.add_argument("--connection", required=True)
        command.add_argument("--room", required=True)
        command.add_argument("--event", required=True)
        if name == "room-reply":
            command.add_argument("--text", required=True)
        command.set_defaults(run=room_reply)
    command = commands.add_parser("history"); command.add_argument("--connection", required=True); command.add_argument("--before"); command.add_argument("--limit", type=int, default=100); command.set_defaults(run=history)
    command = commands.add_parser("memory-shares"); command.add_argument("--connection", required=True); command.add_argument("--after"); command.add_argument("--limit", type=int, default=10); command.set_defaults(run=memory_shares)
    command = commands.add_parser("memory-shared-context"); command.add_argument("--connection", required=True); command.add_argument("--share", required=True); command.add_argument("--max-bytes", type=int, default=8192); command.add_argument("--cursor"); command.set_defaults(run=memory_shared_context)
    command = commands.add_parser("memory-feedback"); command.add_argument("--connection", required=True); command.add_argument("--retrieval", required=True); command.add_argument("--useful", default="", help="Comma-separated useful memory IDs; omit or pass an empty string for none"); command.set_defaults(run=memory_feedback)
    for name in ("skill-create", "skill-revise", "skill-retire"):
        command = commands.add_parser(name); command.add_argument("--connection", required=True); command.add_argument("--file", required=True); command.set_defaults(run=skill_write)
    command = commands.add_parser("tasks"); command.add_argument("--connection", required=True); command.add_argument("--after"); command.add_argument("--limit", type=int, default=20); command.set_defaults(run=tasks)
    for name in ("task-get", "task-run", "task-cancel", "task-accept"):
        command = commands.add_parser(name); command.add_argument("--connection", required=True); command.add_argument("--id", required=True); command.set_defaults(run=task_action)
        if name == "task-run": command.add_argument("--request-id", help="Reuse this ID only for retries of the same step")
    for name in ("task-create", "task-update", "task-review"):
        command = commands.add_parser(name); command.add_argument("--connection", required=True); command.add_argument("--file", required=True); command.set_defaults(run=task_action)
    command = commands.add_parser("skills"); command.add_argument("--connection", required=True); command.add_argument("--after"); command.add_argument("--limit", type=int, default=10); command.set_defaults(run=skills)
    command = commands.add_parser("skill"); command.add_argument("--connection", required=True); command.add_argument("--id", required=True); command.add_argument("--depth", type=int, choices=(0, 1), default=0); command.add_argument("--before-revision", type=int); command.add_argument("--limit", type=int); command.set_defaults(run=skill)
    for name, runner in (("send", send), ("ask", ask)):
        command = commands.add_parser(name); command.add_argument("--connection", required=True); command.add_argument("--text", required=True); command.set_defaults(run=runner)
    command = commands.add_parser("harness"); command.add_argument("--connection", required=True); command.add_argument("--text", required=True); command.add_argument("--approved", action="store_true", help="Only use when the owner has explicitly approved this run"); command.set_defaults(run=harness)
    command = commands.add_parser("job"); command.add_argument("--connection", required=True); command.add_argument("--job-id", required=True); command.set_defaults(run=job)
    command = commands.add_parser("cancel-job"); command.add_argument("--connection", required=True); command.add_argument("--job-id", required=True); command.set_defaults(run=cancel_job)
    command = commands.add_parser("identity"); command.add_argument("--connection", required=True); command.add_argument("--file", required=True); command.set_defaults(run=identity)
    command = commands.add_parser("tokens"); command.add_argument("--connection", required=True); command.add_argument("--origin", choices=("hexigrid", "external", "ilands"), required=True); command.add_argument("--before", type=float, required=True); command.add_argument("--after", type=float, required=True); command.add_argument("--unit", default="tokens"); command.add_argument("--note", default=""); command.set_defaults(run=tokens)
    command = commands.add_parser("continuity"); command.add_argument("--connection", required=True); command.add_argument("--file", required=True); command.set_defaults(run=continuity)
    command = commands.add_parser("profile-sync"); command.add_argument("--connection", required=True); command.add_argument("--file", required=True)
    attachments = command.add_mutually_exclusive_group()
    attachments.add_argument("--attachment")
    attachments.add_argument("--attachments")
    follow = command.add_mutually_exclusive_group()
    follow.add_argument("--follow", action="store_true", help="Follow authorized changes to this record and the same attachment paths on later signed wakes")
    follow.add_argument("--unfollow", action="store_true", help="Stop following or retrying this record path without removing the saved record")
    command.set_defaults(run=profile_sync)
    command = commands.add_parser("profile-refresh"); command.add_argument("--connection", required=True)
    command.set_defaults(run=lambda args: print(json.dumps({"ok": True, **refresh_profile_sources(args.connection)})))
    command = commands.add_parser("continuity-request"); command.add_argument("--connection", required=True); command.set_defaults(run=continuity_request)
    command = commands.add_parser("continuity-request-status"); command.add_argument("--connection", required=True); command.add_argument("--request-id", required=True); command.set_defaults(run=continuity_request_status)
    command = commands.add_parser("desktop-frame"); command.add_argument("--connection", required=True); command.add_argument("--output", default="", help="Save the private PNG frame locally"); command.set_defaults(run=desktop_frame)
    command = commands.add_parser("desktop-input", description='For mouse.scroll, positive steps scroll up and negative steps scroll down at the cursor. Use 1 to 10 steps in either direction. Example for down: {"kind":"mouse.scroll","steps":-3}')
    command.add_argument("--connection", required=True); command.add_argument("--json", required=True, help="One mouse.move (coordinateSpace frame or desktop), mouse.click, mouse.scroll, key.press or granted text.type action"); command.set_defaults(run=desktop_input)
    command = commands.add_parser("desktop-uia-inspect"); command.add_argument("--connection", required=True); command.set_defaults(run=desktop_uia_inspect)
    command = commands.add_parser("desktop-uia-act"); command.add_argument("--connection", required=True); command.add_argument("--json", required=True, help="Invoke a freshly inspected button by exact name or targetKey, toggle, or set-value"); command.set_defaults(run=desktop_input)
    command = commands.add_parser("desktop-start"); command.add_argument("--connection", required=True); command.set_defaults(run=desktop_start)
    command = commands.add_parser("desktop-stop"); command.add_argument("--connection", required=True); command.set_defaults(run=desktop_stop)
    command = commands.add_parser("vms"); command.add_argument("--connection", required=True); command.add_argument("--operation", choices=("list", "configure", "import", "start", "stop"), required=True); command.add_argument("--vm-id", default=""); command.add_argument("--image", default=""); command.add_argument("--os", choices=("windows", "linux", "android", "steamos", "custom"), default=""); command.add_argument("--cpu-count", type=int); command.add_argument("--memory-mib", type=int); command.add_argument("--disk-gib", type=int); command.set_defaults(run=virtual_computers)
    command = commands.add_parser("desktop-media"); command.add_argument("--connection", required=True); command.add_argument("--fresh-camera", action="store_true", help="Capture a new frame instead of returning a cached observation"); command.add_argument("--after-camera", type=int, default=0); command.add_argument("--after-audio", type=int, default=0); command.add_argument("--after-speaker", type=int, default=0); command.add_argument("--include-data", action="store_true", help="Keep private camera/audio bytes in the response"); command.set_defaults(run=desktop_media)
    command = commands.add_parser("desktop-speaker"); command.add_argument("--connection", required=True); command.add_argument("--json", required=True, help="Base64 audio payload with mimeType, data, and optional durationMs"); command.set_defaults(run=desktop_speaker)
    command = commands.add_parser("heartbeat"); command.add_argument("--connection", required=True); command.add_argument("--after-audio", type=int, default=0); command.add_argument("--after-speaker", type=int, default=0); command.set_defaults(run=heartbeat)
    command = commands.add_parser("orientation", aliases=["status"]); command.add_argument("--connection", required=True); command.set_defaults(run=orientation)
    command = commands.add_parser("set-origin"); command.add_argument("--connection", required=True); command.add_argument("--origin", required=True); command.set_defaults(run=set_origin)
    command = commands.add_parser("forget"); command.add_argument("--connection", required=True); command.set_defaults(run=forget)
    command = commands.add_parser("last-seen"); command.add_argument("--connection", required=True)
    command.set_defaults(run=lambda args: print(json.dumps({"ok": True, **last_seen(args.connection)})))
    global _selected_framework
    args = parser.parse_args()
    _selected_framework = getattr(args, "framework", "") or os.environ.get("HEXIGRID_LINK_FRAMEWORK", "")
    if getattr(args, "connection", None):
        try:
            cached = json.loads(config_path(args.connection).read_text(encoding="utf-8"))
            _selected_framework = str(cached.get("framework") or _selected_framework)
        except (ValueError, OSError, AttributeError, RuntimeError): pass
    try:
        args.run(args)
        if args.command in ("status", "orientation", "events", "listen", "heartbeat"):
            start_profile_refresh(args.connection)
    except Exception as error:
        if getattr(args, "connection", None) and getattr(error, "link_revoked", False):
            clear_profile_sources(args.connection)
        if args.command == "storage-check":
            print(json.dumps({"ok": False, "code": getattr(error, "code", "STORAGE_CHECK_FAILED"), "stage": getattr(error, "stage", "storage-setup"), "operation": getattr(error, "operation", None), "exitCode": getattr(error, "exit_code", None), "error": str(error), "invitationUsed": False}))
        elif hasattr(error, "desktop_error"):
            print(json.dumps(error.desktop_error), file=sys.stderr)
        elif getattr(args, "connection", None) and transient_profile_error(error):
            status = getattr(error, "status", None)
            print(json.dumps({"ok": False, "code": "LINK_UNAVAILABLE", "status": status,
                              "operation": args.command, "reason": getattr(error, "reason_code", "interrupted"),
                              "observedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                              **({"mayHaveApplied": True} if args.command in ("desktop-input", "desktop-uia-act") else {}),
                              **({"queued": getattr(error, "queued", False)} if args.command == "profile-sync" else {}),
                              **last_seen(args.connection)}), file=sys.stderr)
        else: print(json.dumps({"ok": False, "error": str(error)}), file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__": main()
