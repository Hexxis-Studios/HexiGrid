#!/usr/bin/python3
"""Owner-operated, guest-local agent grants and isolated workspaces."""
import argparse
import json
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import socket
import subprocess
import tempfile
import time

ROOT = Path.home() / ".local/share/hexos/agents"
APP = "/opt/hexos/browser/launch"
CAPABILITIES = ("terminal", "browser")
LIMIT = 1024 * 1024
IDENTIFIER = re.compile(r"[a-z0-9][a-z0-9_-]{0,47}")


def grants(directory):
    try:
        values = json.loads((directory / "grants.json").read_text())
        return values if isinstance(values, dict) else {}
    except (OSError, ValueError):
        return {}


def change_grant(directory, capability, value):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    values = grants(directory)
    values[capability] = value
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as temp:
        json.dump(values, temp)
    os.replace(temp.name, directory / "grants.json")
    return values


def require(directory, capability, value=True):
    if grants(directory).get(capability) != value:
        raise PermissionError(f"The owner has not granted this agent {capability} access.")


def enforce_limits():
    for limit, amount in ((resource.RLIMIT_CPU, 20), (resource.RLIMIT_FSIZE, LIMIT),
                          (resource.RLIMIT_NOFILE, 64), (resource.RLIMIT_NPROC, 96),
                          (resource.RLIMIT_AS, 768 * 1024 * 1024)):
        resource.setrlimit(limit, (amount, amount))


def run(directory, argv):
    require(directory, "terminal")
    if not argv or len(argv) > 64 or any(len(arg) > 2048 for arg in argv):
        raise ValueError("Pass an executable and up to 63 arguments after --.")
    bubblewrap = shutil.which("bwrap")
    if not bubblewrap:
        raise RuntimeError("The required HexOS sandbox engine is unavailable.")
    workspace = directory / "workspace"
    workspace.mkdir(mode=0o700, exist_ok=True)
    command = [bubblewrap, "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--clearenv",
               "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
               "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
               "--proc", "/proc", "--dev", "/dev", "--size", str(64 * LIMIT), "--tmpfs", "/tmp",
               "--bind", str(workspace), "/work", "--chdir", "/work", "--setenv", "HOME", "/work",
               "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8", "--", *argv]
    with tempfile.TemporaryFile() as output:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=output,
                                   stderr=subprocess.STDOUT, start_new_session=True, preexec_fn=enforce_limits)
        try:
            deadline = time.monotonic() + 25
            while process.poll() is None:
                require(directory, "terminal")
                if time.monotonic() >= deadline:
                    raise TimeoutError("The sandbox command exceeded 25 seconds.")
                time.sleep(.2)
        finally:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
        output.seek(0)
        return {"exitCode": process.returncode, "output": output.read(LIMIT).decode(errors="replace")}


def browser_request(directory, profile, operation, tab_id):
    require(directory, "browser", profile)
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if not runtime:
        raise RuntimeError("HexOS needs an active desktop session for browser actions.")
    address = str(Path(runtime) / f"hexos-browser-{profile}.sock")
    deadline = time.monotonic() + 10
    if operation == "open" and not Path(address).exists():
        subprocess.Popen([APP, f"--profile={profile}"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    while True:
        require(directory, "browser", profile)
        try:
            with socket.socket(socket.AF_UNIX) as connection:
                connection.settimeout(4)
                connection.connect(address)
                message = {"operation": operation, "tabId": tab_id, "agent": directory.name}
                connection.sendall(json.dumps(message).encode() + b"\n")
                with connection.makefile("rb") as reply:
                    return json.loads(reply.readline(128 * 1024))
        except FileNotFoundError:
            if operation != "open" or time.monotonic() >= deadline:
                raise RuntimeError("That browser profile is closed.") from None
            time.sleep(.25)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("status", "allow", "revoke", "run", "browser"))
    parser.add_argument("agent", help="Owner-selected identifier, e.g. studio-agent")
    parser.add_argument("args", nargs=argparse.REMAINDER)
    request = parser.parse_args()
    if os.getuid() == 0 or not IDENTIFIER.fullmatch(request.agent):
        parser.error("Run as the signed-in guest user and use a lowercase agent identifier.")
    directory = ROOT / request.agent
    argv = request.args[1:] if request.args[:1] == ["--"] else request.args
    try:
        if request.operation == "status":
            result = {"grants": grants(directory)}
        elif request.operation in {"allow", "revoke"}:
            if not argv or argv[0] not in CAPABILITIES:
                raise ValueError("Choose terminal or browser.")
            value = request.operation == "allow"
            if value and argv[0] == "browser":
                if len(argv) != 2 or not IDENTIFIER.fullmatch(argv[1]):
                    raise ValueError("Choose the exact browser profile to grant.")
                value = argv[1]
            elif len(argv) != 1:
                raise ValueError("This grant takes one capability.")
            result = {"grants": change_grant(directory, argv[0], value)}
        elif request.operation == "run":
            result = run(directory, argv)
        else:
            if len(argv) not in (2, 3) or not IDENTIFIER.fullmatch(argv[0]) or argv[1] not in {"open", "tabs", "new-tab", "select-tab"} or (argv[1] == "select-tab") != (len(argv) == 3):
                raise ValueError("Use browser AGENT PROFILE open|tabs|new-tab|select-tab [TAB-ID].")
            result = browser_request(directory, argv[0], argv[1], argv[2] if len(argv) == 3 else "")
        print(json.dumps(result, ensure_ascii=False))
        return int("error" in result or result.get("exitCode", 0) != 0)
    except (OSError, ValueError, RuntimeError) as error:
        print(json.dumps({"error": str(error)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
