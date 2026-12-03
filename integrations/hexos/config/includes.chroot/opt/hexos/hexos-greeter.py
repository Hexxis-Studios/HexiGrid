#!/usr/bin/python3
"""Present the HexOS lock screen and pass sign-in requests to LightDM."""
import json
import pathlib
import sys

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2

PAGE = "file:///opt/hexos/greeter.html#lock"
SETUP_HANDOFF = pathlib.Path("/var/lib/lightdm/.hexos-first-signin")


class Greeter:
    def __init__(self, setup=None):
        self.setup = setup
        self.pending_secret = None
        self.awaiting_reply = False
        self.accounts = []
        self.from_setup = False
        if setup is None:
            gi.require_version("LightDM", "1")
            from gi.repository import LightDM
            self.lightdm = LightDM
            self.greeter = LightDM.Greeter.new()
            self.greeter.connect_to_daemon_sync()
            self.greeter.connect("show-prompt", self.prompt)
            self.greeter.connect("authentication-complete", self.authenticated)
            selected = self.greeter.get_select_user_hint()
            self.accounts = [
                {"name": u.get_name(), "label": u.get_display_name() or u.get_name(),
                 "selected": u.get_name() == selected}
                for u in LightDM.UserList.get_instance().get_users()
            ]
            self.from_setup = SETUP_HANDOFF.exists()
            if self.from_setup:
                SETUP_HANDOFF.unlink(missing_ok=True)

        manager = WebKit2.UserContentManager.new()
        manager.register_script_message_handler("hexosStartup")
        manager.connect("script-message-received::hexosStartup", self.message)
        self.view = WebKit2.WebView.new_with_user_content_manager(manager)
        self.view.get_settings().set_enable_html5_local_storage(True)
        self.view.set_background_color(Gdk.RGBA(0, 0, 0, 1))
        self.view.connect("load-changed", self.loaded)
        self.view.connect("decide-policy", self.policy)
        self.view.connect("context-menu", lambda *_: True)
        self.view.connect("permission-request", self.deny_permission)
        self.view.connect("web-process-terminated", self.web_process_terminated)
        self.window = Gtk.Window(title="HexOS")
        provider = Gtk.CssProvider()
        provider.load_from_data(b"window#hexos-greeter { background-color: black; }")
        self.window.set_name("hexos-greeter")
        self.window.get_style_context().add_provider(provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        screen = Gdk.Screen.get_default()
        self.window.set_decorated(False)
        self.window.set_default_size(screen.get_width(), screen.get_height())
        self.window.move(0, 0)
        self.window.add(self.view)
        self.window.connect("delete-event", lambda *_: True)
        self.window.fullscreen()
        self.window.show_all()
        self.window.present()
        self.view.load_uri(PAGE)

    @staticmethod
    def deny_permission(_view, request):
        request.deny()
        return True

    def web_process_terminated(self, *_):
        self.crashed = True
        Gtk.main_quit()

    @staticmethod
    def policy(_view, decision, kind):
        if kind == WebKit2.PolicyDecisionType.RESPONSE:
            return False
        uri = decision.get_navigation_action().get_request().get_uri()
        if kind == WebKit2.PolicyDecisionType.NAVIGATION_ACTION and uri == PAGE:
            return False
        decision.ignore()
        return True

    def call(self, method, *args):
        script = f"window.HexOSStartup.{method}(...{json.dumps(args)})"
        self.view.evaluate_javascript(script, -1, None, None, None, None)

    def loaded(self, view, event):
        if event == WebKit2.LoadEvent.FINISHED and view.get_uri() == PAGE:
            self.call("show", self.accounts, self.setup is not None, self.from_setup)
            self.view.grab_focus()

    def message(self, _manager, result):
        if self.view.get_uri() != PAGE:
            return
        try:
            data = json.loads(result.get_js_value().to_string())
            if not isinstance(data, dict):
                return
            action, user, value = (data.get(k, "") for k in ("action", "user", "value"))
            if any(not isinstance(s, str) for s in (action, user, value)) or len(value.encode()) > 512:
                self.call("failed", "Enter a password or response of at most 512 bytes.")
                return
            if self.setup is not None:
                if action == "create":
                    error = self.setup(user, value)
                    if error:
                        self.call("failed", error)
                return
            if action == "sign-in" and user in {a["name"] for a in self.accounts} and not self.greeter.get_in_authentication():
                self.pending_secret = value
                self.greeter.authenticate(user)
            elif action == "respond" and self.awaiting_reply:
                self.awaiting_reply = False
                self.greeter.respond(value)
            elif action == "cancel" and self.greeter.get_in_authentication():
                self.pending_secret = None
                self.awaiting_reply = False
                self.greeter.cancel_authentication()
        except (ValueError, TypeError, GLib.Error):
            self.pending_secret = None
            self.awaiting_reply = False
            self.call("failed", "HexOS could not sign you in. Try again.")

    def prompt(self, greeter, message, kind):
        secret = kind == self.lightdm.PromptType.SECRET
        value, self.pending_secret = self.pending_secret, None
        if secret and value is not None:
            greeter.respond(value)
        else:
            self.awaiting_reply = True
            self.call("prompt", message, secret)

    def authenticated(self, greeter):
        self.pending_secret = None
        self.awaiting_reply = False
        if not greeter.get_is_authenticated():
            self.call("failed", "Sign-in failed. Check your password and try again.")
            return
        GLib.idle_add(self.start_session)

    def start_session(self):
        try:
            if self.greeter.start_session_sync(None):
                return False
        except GLib.Error:
            pass
        self.call("failed", "HexOS could not start your desktop. Try again.")
        return False


def run(setup=None):
    window = Greeter(setup)
    Gtk.main()
    if getattr(window, "crashed", False):
        raise RuntimeError("HexOS greeter renderer stopped.")


if __name__ == "__main__":
    try:
        run()
    except Exception as exc:
        # Preserve a working sign-in path if the custom greeter fails to start.
        print(f"HexOS greeter initialization failed: {type(exc).__name__}", file=sys.stderr)
        import os
        os.execv("/usr/sbin/lightdm-gtk-greeter", ["lightdm-gtk-greeter"])
