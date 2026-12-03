#!/usr/bin/env python3
"""Native GTK/WebKit shell host for the Ubuntu-based HexOS guest."""
import getpass
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import html
import re
import urllib.parse
import urllib.request

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2
import psutil

PAGE = "/opt/hexos/desktop.html"
BRIDGE_SCRIPT = r"""
(() => {
  window.__hexosHostStats = null;
  const post = (action, value = {}) => {
    try { window.webkit.messageHandlers.hexos.postMessage(JSON.stringify({ action, ...value })); } catch (_) {}
  };
  window.HexOSBridge = Object.freeze({
    getStats: () => window.__hexosHostStats,
    endTask: pid => post('end-task', { pid }),
    launchApp: id => {
      if (!['files', 'settings', 'browser', 'terminal'].includes(id)) return false;
      post('launch-app', { id, account: window.__hexosAccount || {}, barPosition: window.__hexosAccount?.barPosition || 'top', theme: window.HexOSBoot?.getTheme() });
      return true;
    },
    chooseFile: (kind, target) => post('choose-file', { kind, target }),
    launchGame: (engine, core, game, title) => post('launch-game', { engine, core, game, title }),
    gaming: (operation, target) => post('gaming', { operation, target }),
    searchFiles: (query, requestId) => post('search-files', { query, requestId }),
    openFile: path => post('open-file', { path }),
    lookupMetadata: request => post('metadata-lookup', request || {}),
    saveEntertainmentLibrary: library => post('export-entertainment', { library }),
    guestAgentAccess: (operation, agent, capability, requestId) => post('guest-agent-access', {
      operation, agent, capability, requestId, account: window.__hexosAccount || {}
    }),
    setConnection: (key, on) => post('connection', { key, on }),
    setSound: settings => post('sound', settings || {}),
    lock: () => post('lock'),
    restart: () => { post('restart'); return true; }
  });
})();
"""


def number(value, default=0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


class HexOS(Gtk.Window):
    def __init__(self):
        super().__init__(title="HexOS")
        self.set_default_size(1280, 800)
        self.set_position(Gtk.WindowPosition.CENTER)
        self.fullscreen()
        self.connect("destroy", Gtk.main_quit)
        self.connect("key-press-event", self.on_key)

        self.content = WebKit2.UserContentManager.new()
        self.content.register_script_message_handler("hexos")
        self.content.connect("script-message-received::hexos", self.on_message)
        script = WebKit2.UserScript.new(
            BRIDGE_SCRIPT,
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START,
            ["file://" + PAGE],
            None,
        )
        self.content.add_script(script)
        self.view = WebKit2.WebView.new_with_user_content_manager(self.content)
        self.view.set_background_color(Gdk.RGBA(0.02, 0.04, 0.08, 1.0))
        self.view.connect("load-changed", self.on_load_changed)
        self.view.connect("decide-policy", self.on_policy)
        self.add(self.view)
        self.connect("focus-in-event", self.update_focus, True)
        self.connect("focus-out-event", self.update_focus, False)
        self.view.load_uri("file://" + PAGE)
        self.last_stats = None
        psutil.cpu_percent(interval=None)
        psutil.cpu_percent(interval=None, percpu=True)
        self.last_io = (psutil.disk_io_counters(), psutil.net_io_counters(), time.monotonic())
        GLib.timeout_add_seconds(1, self.publish_stats)

    def on_key(self, _window, event):
        ctrl_alt_t = event.keyval == Gdk.KEY_t and event.state & Gdk.ModifierType.CONTROL_MASK and event.state & Gdk.ModifierType.MOD1_MASK
        if ctrl_alt_t:
            self.launch_terminal()
            return True
        if event.keyval == Gdk.KEY_F11:
            self.unfullscreen() if self.get_window().get_state() & Gdk.WindowState.FULLSCREEN else self.fullscreen()
            return True
        return False

    def update_focus(self, _window, _event, focused):
        value = "true" if focused else "false"
        self.view.evaluate_javascript(f"window.HexOSShell?.setWindowFocused({value})", -1, None, None, None, None)
        return False

    def on_load_changed(self, view, event):
        if event == WebKit2.LoadEvent.FINISHED and view.get_uri() == "file://" + PAGE:
            view.evaluate_javascript(
                "window.HexOSShell.mount(" + json.dumps(getpass.getuser()) + ");",
                -1, None, None, None, None,
            )

    def on_policy(self, view, decision, kind):
        if kind in (WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION, WebKit2.PolicyDecisionType.NAVIGATION_ACTION):
            uri = decision.get_navigation_action().get_request().get_uri()
            if uri == "file://" + PAGE:
                return False
            parsed = urllib.parse.urlparse(uri)
            official_embed = parsed.scheme == "https" and (
                (parsed.hostname in {"www.youtube-nocookie.com", "youtube-nocookie.com"} and parsed.path.startswith("/embed/")) or
                (parsed.hostname == "player.vimeo.com" and parsed.path.startswith("/video/")) or
                (parsed.hostname == "open.spotify.com" and parsed.path.startswith("/embed/"))
            )
            if official_embed:
                return False
            decision.ignore()
            return True
        return False

    def notify(self, message):
        dialog = Gtk.MessageDialog(
            transient_for=self,
            flags=Gtk.DialogFlags.MODAL,
            message_type=Gtk.MessageType.INFO,
            buttons=Gtk.ButtonsType.OK,
            text="HexOS",
        )
        dialog.format_secondary_text(str(message)[:400])
        dialog.run()
        dialog.destroy()

    def on_message(self, _manager, result):
        if self.view.get_uri() != "file://" + PAGE:
            return
        try:
            data = json.loads(result.get_js_value().to_string())
            action = data.get("action")
            if action == "launch-app":
                self.launch_app(data.get("id"), data.get("account"), data.get("barPosition"), data.get("theme"))
            elif action == "choose-file":
                self.choose_file(data.get("kind"), data.get("target"))
            elif action == "launch-game":
                self.launch_game(data.get("engine"), data.get("core"), data.get("game"), data.get("title"))
            elif action == "gaming":
                self.gaming(data.get("operation"), data.get("target"))
            elif action == "search-files":
                threading.Thread(target=self.search_files, args=(data.get("query"), data.get("requestId")), daemon=True).start()
            elif action == "open-file":
                self.open_file(data.get("path"))
            elif action == "metadata-lookup":
                self.lookup_metadata(data)
            elif action == "export-entertainment":
                self.save_entertainment_library(data.get("library"))
            elif action == "guest-agent-access":
                self.guest_agent_access(data)
            elif action == "end-task":
                self.end_task(data.get("pid"))
            elif action == "connection":
                self.set_connection(data.get("key"), data.get("on") is True)
            elif action == "sound":
                self.set_sound(data)
            elif action == "restart":
                self.restart_guest()
            elif action == "lock":
                self.launch(["dm-tool", "lock"])
        except Exception as error:
            self.notify("The requested desktop action could not be completed: " + str(error))

    def launch(self, command, env=None):
        executable = shutil.which(command[0])
        if not executable:
            self.notify(f"{command[0]} is not installed in this HexOS image.")
            return
        try:
            subprocess.Popen([executable, *command[1:]], stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True, close_fds=True,
                             env={**os.environ, **env} if env else None)
        except OSError as error:
            self.notify("Linux could not open that application: " + str(error))

    def launch_app(self, app, account=None, bar_position="top", theme=None):
        home = os.path.expanduser("~")
        if app == "terminal":
            self.launch_terminal()
            return
        if app == "files":
            self.launch(["pcmanfm", home])
        elif app == "settings":
            self.launch(["lxappearance"])
        elif app == "browser":
            profile = account if isinstance(account, dict) else {}
            account_id = re.sub(r"[^a-zA-Z0-9_-]", "-", str(profile.get("id", "hexos-user"))).lower()[:48] or "hexos-user"
            account_name = str(profile.get("name", getpass.getuser()))[:48]
            position = "bottom" if bar_position == "bottom" else "top"
            clean_theme = {key: value for key, value in (theme.items() if isinstance(theme, dict) else ())
                           if isinstance(key, str) and re.fullmatch(r"[A-Za-z]{1,12}", key)
                           and isinstance(value, str) and re.fullmatch(r"\d{1,3} \d{1,3} \d{1,3}", value)}
            self.launch(["/opt/hexos/browser/launch"], {
                "HEXOS_USER_ID": account_id, "HEXOS_USER_NAME": account_name,
                "HEXOS_BAR_POSITION": position, "HEXOS_DESKTOP_THEME": json.dumps(clean_theme),
            })

    def choose_file(self, kind, target=None):
        labels = {"game": "Select a game file", "engine": "Select an emulator executable", "core": "Select a RetroArch-compatible core", "media": "Add audio or video files"}
        if kind not in labels:
            return
        dialog = Gtk.FileChooserDialog(
            title=labels[kind], transient_for=self, action=Gtk.FileChooserAction.OPEN,
            buttons=("Cancel", Gtk.ResponseType.CANCEL, "Open", Gtk.ResponseType.ACCEPT),
        )
        dialog.set_select_multiple(kind == "media")
        if kind == "media":
            media_filter = Gtk.FileFilter(); media_filter.set_name("MP3 audio and MP4 video")
            media_filter.add_mime_type("audio/mpeg"); media_filter.add_mime_type("video/mp4")
            media_filter.add_pattern("*.mp3"); media_filter.add_pattern("*.MP3")
            media_filter.add_pattern("*.mp4"); media_filter.add_pattern("*.MP4")
            dialog.add_filter(media_filter)
            all_filter = Gtk.FileFilter(); all_filter.set_name("All files"); all_filter.add_pattern("*"); dialog.add_filter(all_filter)
        elif kind == "core":
            core_filter = Gtk.FileFilter(); core_filter.set_name("Linux emulator cores (*.so)")
            core_filter.add_pattern("*.so"); core_filter.add_pattern("*.so.*"); dialog.add_filter(core_filter)
            all_filter = Gtk.FileFilter(); all_filter.set_name("All files"); all_filter.add_pattern("*"); dialog.add_filter(all_filter)
        response = dialog.run()
        paths = dialog.get_filenames() if response == Gtk.ResponseType.ACCEPT else []
        dialog.destroy()
        if paths:
            self.dispatch_js("hexos:file-selected", {"kind": kind, "target": target, "paths": paths})

    def search_files(self, query, request_id):
        query = str(query or "").strip().casefold()[:80]
        request_id = str(request_id or "")[:40]
        results = []
        if len(query) >= 2:
            home = os.path.realpath(os.path.expanduser("~"))
            scanned = 0
            scan_limit = 30000
            try:
                for current, directories, filenames in os.walk(home, followlinks=False):
                    relative = os.path.relpath(current, home)
                    depth = 0 if relative == "." else len(relative.split(os.sep))
                    directories[:] = sorted(name for name in directories if not name.startswith(".") and not os.path.islink(os.path.join(current, name)))
                    if depth >= 8:
                        directories[:] = []
                    entries = [(name, True) for name in directories] + [(name, False) for name in filenames if not name.startswith(".")]
                    for name, is_directory in entries:
                        scanned += 1
                        if query in name.casefold():
                            results.append({"name": name[:180], "path": os.path.join(current, name),
                                            "kind": "Folder" if is_directory else "File"})
                            if len(results) >= 40:
                                break
                        if scanned >= scan_limit:
                            break
                    if len(results) >= 40 or scanned >= scan_limit:
                        break
            except OSError:
                pass
        GLib.idle_add(self.dispatch_js, "hexos:file-search-results", {"requestId": request_id, "results": results})

    def open_file(self, path_value):
        home = os.path.realpath(os.path.expanduser("~"))
        try:
            path = os.path.realpath(str(path_value or ""))
            if os.path.commonpath((home, path)) != home or not os.path.exists(path):
                raise ValueError("Choose a file or folder in your home directory.")
        except (OSError, ValueError):
            self.notify("That search result is unavailable or outside your HexOS home folder.")
            return
        self.launch(["xdg-open", path])

    def launch_game(self, engine, core, game, title="Game"):
        current = getattr(self, "game_process", None)
        if current is not None and current.poll() is None:
            self.notify("A game is already running. Close it before launching another game.")
            return
        engine = os.path.abspath(str(engine or ""))
        core = os.path.abspath(str(core or "")) if core else ""
        game = os.path.abspath(str(game or ""))
        if not os.path.isfile(game):
            self.notify("The selected game file is no longer available.")
            return
        if not os.path.isfile(engine) or not os.access(engine, os.X_OK):
            self.notify("Choose an installed executable emulator engine or core for this compatibility target.")
            return
        if core and not os.path.isfile(core):
            self.notify("The selected emulator core is no longer available.")
            return
        try:
            command = [engine, "-L", core, game] if core else [engine, game]
            self.game_process = subprocess.Popen(command, cwd=os.path.dirname(game), stdin=subprocess.DEVNULL,
                                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                                 start_new_session=True, close_fds=True)
        except OSError as error:
            self.notify("The emulator could not start: " + str(error))

    def gaming(self, operation, target):
        if operation == "use-retroarch":
            engine = shutil.which("retroarch")
            if engine:
                self.dispatch_js("hexos:file-selected", {"kind": "engine", "target": target, "paths": [engine]})
            else:
                self.notify("Install RetroArch, then select it again for this compatibility target.")
        elif operation == "install-retroarch":
            self.launch(["lxterminal", "--title=Install RetroArch", "-e", "sudo apt install retroarch"])
        elif operation == "steam":
            if shutil.which("steam"):
                self.launch(["steam"])
            else:
                self.launch(["/opt/hexos/browser/launch", "--url=https://store.steampowered.com/about/"])
        elif operation == "steam-link":
            self.launch(["/opt/hexos/browser/launch", "--url=https://store.steampowered.com/remoteplay"])
        elif operation == "steamos":
            self.launch(["/opt/hexos/browser/launch", "--url=https://store.steampowered.com/steamos/download/"])

    def dispatch_js(self, event, payload):
        if self.view.get_uri() != "file://" + PAGE:
            return
        detail = json.dumps(payload, separators=(",", ":"), ensure_ascii=True)
        script = "window.dispatchEvent(new CustomEvent(" + json.dumps(event) + ", {detail:" + detail + "}));"
        self.view.evaluate_javascript(script, -1, None, None, None, None)

    def save_entertainment_library(self, library):
        if not isinstance(library, dict) or library.get("format") != "hexigrid-entertainment-v1":
            raise ValueError("Choose the HexOS library export from Settings.")
        payload = json.dumps(library, ensure_ascii=False, indent=2).encode("utf-8")
        if len(payload) > 2 * 1024 * 1024:
            raise ValueError("The library is too large for a single export.")
        dialog = Gtk.FileChooserNative.new("Export HexOS library", self, Gtk.FileChooserAction.SAVE, "Save export", "Cancel")
        dialog.set_current_name("hexos-entertainment-library.json")
        dialog.set_do_overwrite_confirmation(True)
        try:
            if dialog.run() != Gtk.ResponseType.ACCEPT:
                return
            destination = dialog.get_filename()
            if not destination:
                return
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(dir=os.path.dirname(destination), delete=False) as output:
                    temporary = output.name
                    output.write(payload)
                os.replace(temporary, destination)
            finally:
                if temporary and os.path.exists(temporary):
                    os.unlink(temporary)
            self.notify("Library export saved. In HexiGrid, open Entertainment and choose Import from HexOS.")
        finally:
            dialog.destroy()

    def guest_agent_access(self, request):
        request_id = str(request.get("requestId", ""))[:20]
        agent = str(request.get("agent", ""))
        operation = request.get("operation")
        capability = request.get("capability")
        profile = request.get("account")
        profile = profile if isinstance(profile, dict) else {}
        try:
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", agent):
                raise ValueError("Choose a valid lowercase agent identifier.")
            if operation not in {"status", "allow", "revoke"} or (operation != "status" and capability not in {"terminal", "browser"}):
                raise ValueError("Choose terminal or browser access.")
            arguments = [operation, agent]
            if operation != "status":
                label = "its own sandbox terminal" if capability == "terminal" else "tabs in this HexOS browser profile"
                verb = "Allow" if operation == "allow" else "Revoke"
                dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.QUESTION,
                                           buttons=Gtk.ButtonsType.NONE, text=f"{verb} {agent} access to {label}?")
                dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
                dialog.add_button(verb + " access", Gtk.ResponseType.ACCEPT)
                dialog.set_default_response(Gtk.ResponseType.CANCEL)
                try:
                    approved = dialog.run() == Gtk.ResponseType.ACCEPT
                finally:
                    dialog.destroy()
                if not approved:
                    arguments = ["status", agent]
                else:
                    arguments.append(capability)
                    if operation == "allow" and capability == "browser":
                        profile_id = re.sub(r"[^a-zA-Z0-9_-]", "-", str(profile.get("id", "hexos-user"))).lower()[:48] or "hexos-user"
                        arguments.append(profile_id)
            result = subprocess.run([sys.executable, "/opt/hexos/hexos-agent.py", *arguments],
                                    capture_output=True, text=True, timeout=4, check=False)
            response = json.loads(result.stdout or '{}')
            if result.returncode and "error" not in response:
                raise ValueError("HexOS could not read or change the agent’s sandbox permissions.")
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            response = {"error": str(error)}
        self.dispatch_js("hexos:guest-agent-access", {**response, "requestId": request_id})

    def lookup_metadata(self, request):
        provider = str(request.get("provider", ""))
        query = str(request.get("query", "")).strip()[:160]
        request_id = str(request.get("requestId", ""))[:80]
        if provider not in {"tvmaze", "musicbrainz", "wikipedia"} or not query:
            self.dispatch_js("hexos:metadata-results", {"requestId": request_id, "response": {"error": "Choose a provider and enter a search title."}})
            return
        threading.Thread(target=self._metadata_lookup, args=(provider, query, request_id), daemon=True).start()

    def _metadata_lookup(self, provider, query, request_id):
        try:
            if provider == "tvmaze":
                results = self._tvmaze_results(query)
            elif provider == "musicbrainz":
                results = self._musicbrainz_results(query)
            else:
                results = self._wikipedia_results(query)
            response = {"results": results, "provider": provider}
        except Exception:
            response = {"error": "Metadata lookup is unavailable. Check the guest internet connection or try another provider."}
        GLib.idle_add(self.dispatch_js, "hexos:metadata-results", {"requestId": request_id, "response": response})

    @staticmethod
    def _fetch_json(url, user_agent):
        request = urllib.request.Request(url, headers={"User-Agent": user_agent, "Accept": "application/json"})
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read(2_000_000).decode("utf-8"))

    @staticmethod
    def _plain(value):
        return html.unescape(re.sub(r"<[^>]+>", " ", str(value or ""))).strip()

    def _tvmaze_results(self, query):
        url = "https://api.tvmaze.com/search/shows?" + urllib.parse.urlencode({"q": query})
        rows = self._fetch_json(url, "HexOS Media Hub/1.0 (local metadata lookup)")[:5]
        results = []
        for row in rows:
            show = row.get("show") or {}
            show_id = show.get("id")
            seasons = self._fetch_json(f"https://api.tvmaze.com/shows/{int(show_id)}/seasons", "HexOS Media Hub/1.0") if show_id else []
            episodes = self._fetch_json(f"https://api.tvmaze.com/shows/{int(show_id)}/episodes?specials=0", "HexOS Media Hub/1.0") if show_id else []
            results.append({
                "provider": "TVMaze", "title": show.get("name", "Untitled"),
                "summary": self._plain(show.get("summary"))[:600],
                "year": (show.get("premiered") or "")[:4],
                "image": (show.get("image") or {}).get("medium", ""),
                "url": show.get("url", ""),
                "seasons": [{"number": season.get("number"), "name": season.get("name"), "episodeOrder": season.get("episodeOrder")} for season in seasons[:20]],
                "episodes": [{"season": episode.get("season"), "number": episode.get("number"), "name": episode.get("name"), "summary": self._plain(episode.get("summary"))[:240]} for episode in episodes[:100]],
            })
        return results

    def _musicbrainz_results(self, query):
        url = "https://musicbrainz.org/ws/2/release/?" + urllib.parse.urlencode({"query": query, "fmt": "json", "limit": 5})
        rows = self._fetch_json(url, "HexOS Media Hub/1.0 (local metadata lookup)").get("releases", [])
        results = []
        for row in rows:
            release_id = row.get("id", "")
            artist = ", ".join(item.get("name", "") for item in row.get("artist-credit", []) if isinstance(item, dict))
            artwork = ""
            if release_id:
                try:
                    art = self._fetch_json("https://coverartarchive.org/release/" + urllib.parse.quote(release_id), "HexOS Media Hub/1.0")
                    front = next((image for image in art.get("images", []) if image.get("front")), None)
                    if front:
                        artwork = front.get("image", "")
                except Exception:
                    pass
            results.append({"provider": "MusicBrainz", "title": " — ".join(part for part in (artist, row.get("title")) if part),
                            "summary": "Album release" + (" · " + row.get("date", "") if row.get("date") else ""),
                            "year": (row.get("date") or "")[:4], "image": artwork,
                            "url": "https://musicbrainz.org/release/" + release_id if release_id else ""})
        return results

    def _wikipedia_results(self, query):
        params = {"action": "query", "generator": "search", "gsrsearch": query, "gsrlimit": 5,
                  "prop": "extracts|pageimages|info", "exintro": 1, "explaintext": 1,
                  "pithumbsize": 512, "inprop": "url", "format": "json", "origin": "*"}
        data = self._fetch_json("https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode(params), "HexOS Media Hub/1.0 (local metadata lookup)")
        pages = (data.get("query") or {}).get("pages") or {}
        return [{"provider": "Wikipedia", "title": page.get("title", "Untitled"),
                 "summary": page.get("extract", "")[:600], "image": (page.get("thumbnail") or {}).get("source", ""),
                 "url": page.get("fullurl", "")} for page in pages.values()]

    def restart_guest(self):
        try:
            result = subprocess.run(
                ["systemctl", "reboot"],
                check=False, text=True, capture_output=True, timeout=8,
            )
        except (OSError, subprocess.TimeoutExpired):
            self.notify("HexOS could not restart the virtual machine.")
            return
        if result.returncode:
            detail = (result.stderr or result.stdout or "Restart was blocked by the guest system.").strip()
            self.notify(detail[:400])

    def launch_terminal(self):
        self.launch(["lxterminal", "--working-directory=" + os.path.expanduser("~")])

    def set_connection(self, key, enabled):
        if key == "wifi":
            command = ["nmcli", "networking", "on" if enabled else "off"]
        elif key == "bt":
            command = ["bluetoothctl", "power", "on" if enabled else "off"]
        else:
            self.notify("This virtual machine has no configured " + str(key) + " device or profile yet.")
            return
        try:
            result = subprocess.run(command, check=False, text=True, capture_output=True, timeout=8)
        except (OSError, subprocess.TimeoutExpired):
            self.notify("The virtual machine could not change that connection.")
            return
        if result.returncode:
            self.notify((result.stderr or result.stdout or "The device is not available in this virtual machine.").strip())

    def set_sound(self, settings):
        pactl = shutil.which("pactl")
        if not pactl:
            self.notify("Sound controls are not available in this HexOS session.")
            return
        commands = []
        if isinstance(settings.get("mute"), bool):
            commands.append([pactl, "set-sink-mute", "@DEFAULT_SINK@", "1" if settings["mute"] else "0"])
        if isinstance(settings.get("vol"), (int, float)):
            volume = max(0, min(100, int(settings["vol"])))
            commands.append([pactl, "set-sink-volume", "@DEFAULT_SINK@", str(volume) + "%"])
        for command in commands:
            try:
                result = subprocess.run(command, check=False, text=True, capture_output=True, timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                result = None
            if result is None or result.returncode:
                self.notify("No active sound device is available in this virtual machine.")
                return

    def end_task(self, pid_value):
        pid = int(number(pid_value, -1))
        if pid <= 1 or pid in {os.getpid(), os.getppid()}:
            self.notify("This protected system task cannot be stopped from Task Manager.")
            return
        try:
            process = psutil.Process(pid)
            if process.username() != getpass.getuser():
                self.notify("Only tasks in this HexOS user session can be stopped here.")
                return
            process.terminate()
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.Error):
            self.notify("That task has already stopped or cannot be ended.")

    def sample_stats(self):
        cpu_cores = psutil.cpu_percent(interval=None, percpu=True)
        cpu_total = psutil.cpu_percent(interval=None)
        memory = psutil.virtual_memory()
        disk = psutil.disk_usage("/")
        disk_io = psutil.disk_io_counters()
        net_io = psutil.net_io_counters()
        now = time.monotonic()
        old_disk, old_net, old_time = self.last_io
        elapsed = max(0.1, now - old_time)
        self.last_io = (disk_io, net_io, now)

        def diff(current, previous, field):
            return max(0, getattr(current, field, 0) - getattr(previous, field, 0)) / elapsed if current and previous else 0

        processes = []
        username = getpass.getuser()
        for process in psutil.process_iter(["pid", "name", "username", "memory_info", "cpu_percent"]):
            try:
                info = process.info
                name = info.get("name") or "Process"
                owner = info.get("username") or ""
                processes.append({
                    "pid": info["pid"], "name": name[:80], "desc": name,
                    "cpu": max(0, number(info.get("cpu_percent"))),
                    "mem": max(0, number(getattr(info.get("memory_info"), "rss", 0))) / (1024 ** 2),
                    "system": owner != username or info["pid"] <= 1,
                    "app": "monitor" if info["pid"] == os.getpid() else "",
                })
            except (psutil.NoSuchProcess, psutil.AccessDenied, KeyError, TypeError):
                continue
        processes.sort(key=lambda item: (item["system"], -item["cpu"]))
        return {
            "cpu": {"total": cpu_total, "cores": cpu_cores},
            "mem": {"used": memory.used / (1024 ** 2), "total": memory.total / (1024 ** 2),
                    "cached": (getattr(memory, "cached", 0) + getattr(memory, "buffers", 0)) / (1024 ** 2)},
            "disk": {"read": diff(disk_io, old_disk, "read_bytes") / (1024 ** 2),
                     "write": diff(disk_io, old_disk, "write_bytes") / (1024 ** 2),
                     "used": disk.used / (1024 ** 2), "total": disk.total / (1024 ** 2)},
            "net": {"down": diff(net_io, old_net, "bytes_recv") / 1024,
                    "up": diff(net_io, old_net, "bytes_sent") / 1024},
            "gpu": {"available": False}, "uptime": max(0, time.time() - psutil.boot_time()), "procs": processes[:160],
        }

    def publish_stats(self):
        try:
            stats = self.sample_stats()
            payload = json.dumps(stats, separators=(",", ":"))
            self.view.evaluate_javascript("window.__hexosHostStats=" + payload, -1, None, None, None, None)
        except Exception:
            pass
        return GLib.SOURCE_CONTINUE


if not os.path.isfile(PAGE):
    sys.exit("The HexOS desktop shell is missing.")
HexOS().show_all()
Gtk.main()
