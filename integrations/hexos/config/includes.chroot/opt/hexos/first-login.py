#!/usr/bin/python3
"""Create the first local guest account before LightDM accepts a login."""
import json
import os
import pathlib
import pwd
import re
import shutil
import subprocess
import sys
import tempfile


def valid_name(name):
    return re.fullmatch(r"[a-z][a-z0-9_-]{0,30}", name) is not None


def available(name):
    try:
        pwd.getpwnam(name)
        return False
    except KeyError:
        return True


def collect():
    import runpy
    greeter = runpy.run_path("/opt/hexos/hexos-greeter.py")
    gtk = greeter["Gtk"]

    def accept(user, secret):
        if not valid_name(user) or not available(user):
            return "Choose an available lowercase username."
        if not secret or any(c in secret for c in ":\r\n\0"):
            return "Enter a password without a colon."
        print(json.dumps([user, secret]), flush=True)
        gtk.main_quit()
        return None

    greeter["run"](accept)


def setup():
    # Cover the X root window while the greeter renders its first frame.
    subprocess.run(["/usr/bin/xsetroot", "-solid", "black"], check=False)
    marker = pathlib.Path("/var/lib/hexos/first-account")
    if marker.exists():
        return
    # A persistent guest from an earlier release may already have a real account.
    import spwd
    for account in pwd.getpwall():
        if 1000 <= account.pw_uid < 60000 and spwd.getspnam(account.pw_name).sp_pwdp[:1] not in ("", "!", "*"):
            return
    greeter = pwd.getpwnam("lightdm")
    with tempfile.NamedTemporaryFile(dir="/run") as cookie:
        with open(os.environ["XAUTHORITY"], "rb") as source:
            shutil.copyfileobj(source, cookie)
        cookie.flush()
        os.fchown(cookie.fileno(), greeter.pw_uid, greeter.pw_gid)
        result = subprocess.run(
            ["/usr/bin/python3", __file__, "--form"], stdout=subprocess.PIPE,
            user=greeter.pw_uid, group=greeter.pw_gid, extra_groups=[],
            env={"DISPLAY": os.environ["DISPLAY"], "XAUTHORITY": cookie.name,
                 "HOME": greeter.pw_dir, "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}, check=True,
        )
    username, secret = json.loads(result.stdout)
    if not valid_name(username) or not available(username) or not secret or any(c in secret for c in ":\n\r\0"):
        raise SystemExit("Invalid HexOS account details.")
    subprocess.run(["/usr/sbin/useradd", "-m", "-s", "/bin/bash", "-G", "sudo", username], check=True)
    try:
        subprocess.run(["/usr/sbin/chpasswd"], input=f"{username}:{secret}\n", text=True, check=True)
    except Exception:
        subprocess.run(["/usr/sbin/userdel", "-r", username], check=True)
        raise
    marker.parent.mkdir(mode=0o755, exist_ok=True)
    marker.touch(mode=0o600)
    # The next greeter continues from account creation to sign-in.
    handoff = pathlib.Path(greeter.pw_dir) / ".hexos-first-signin"
    try:
        fd = os.open(handoff, os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600)
        os.close(fd)
    except FileExistsError:
        pass


if __name__ == "__main__":
    collect() if sys.argv[1:] == ["--form"] else setup()
