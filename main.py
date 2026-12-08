import argparse
import contextlib
import datetime
import fcntl
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
import uuid

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(
    os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"),
    "omanotes",
)
NOTES_FILE = os.path.join(DATA_DIR, "notes.json")
# Held while changing notes: the window, the bar and reminders all write them.
NOTES_LOCK = os.path.join(DATA_DIR, "notes.lock")
REMINDER_SNOOZE_MINUTES = 10
# Last position and size of the window (Hyprland only).
WINDOW_STATE_FILE = os.path.join(DATA_DIR, "window.json")
WINDOW_SIZE = (360, 400)
WINDOW_MIN_SIZE = (300, 320)
# Small UI preferences (e.g. the all/open/done filter). The page can't use
# localStorage: pywebview's WebKit window doesn't provide it.
SETTINGS_FILE = os.path.join(DATA_DIR, "settings.json")
# Desktop-widget mode: which layer (below/above other windows) and where.
LAYER_STATE_FILE = os.path.join(DATA_DIR, "layer.json")
# Window title and Wayland app id (Hyprland "class"), for window rules.
APP_ID = "omanotes"
# Older versions kept notes next to the app.
OLD_NOTES_FILE = os.path.join(BASE_DIR, "notes.json")
LEGACY_NOTES_FILE = os.path.join(BASE_DIR, "notes.txt")
# The active Omarchy theme; the shell reads its palette from the same file.
THEME_COLORS_FILE = os.path.join(
    os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"),
    "omarchy", "current", "theme", "colors.toml",
)
# Installed Omarchy themes, for the widget-only theme picker. A user theme
# folder overrides a stock one with the same name.
THEME_DIRS = [
    os.path.join(os.environ.get("OMARCHY_PATH") or "/usr/share/omarchy", "themes"),
    os.path.expanduser("~/.config/omarchy/themes"),
]
# Held by the open window for its whole life, so only one can be open.
RUNTIME_DIR = os.environ.get("XDG_RUNTIME_DIR") or DATA_DIR
LOCK_FILE = os.path.join(RUNTIME_DIR, "omanotes.lock")
# The open window listens here for --toggle and --toggle-layer.
CONTROL_SOCKET = os.path.join(RUNTIME_DIR, "omanotes.sock")


def _ensure_data_dir():
    """Create the data folder, readable only by this user."""
    os.makedirs(DATA_DIR, mode=0o700, exist_ok=True)
    if os.stat(DATA_DIR).st_mode & 0o077:
        os.chmod(DATA_DIR, 0o700)


def _open_lock(path):
    """Open (or create) a lock file without following a symlink."""
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    return os.fdopen(fd, "r+")


def _write_private(path, text):
    """Replace `path` with `text` atomically, through a fresh private temp file.

    The temp file gets a random name and mode 0600, so no other writer shares
    it and no link planted under a fixed name can redirect the write.
    """
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path),
                               prefix="." + os.path.basename(path) + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def _unescape(text):
    out, i = [], 0
    while i < len(text):
        if text[i] == "\\" and i + 1 < len(text):
            out.append("\n" if text[i + 1] == "n" else text[i + 1])
            i += 2
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def _new_note(content, date=None, done=False):
    return {
        "id": uuid.uuid4().hex,
        "date": date or datetime.datetime.now().isoformat().split(".")[0],
        "Content": content,
        "done": done,
    }


def _load_legacy():
    """Import notes from the old 'date: content' text format."""
    notes = []
    if not os.path.exists(LEGACY_NOTES_FILE):
        return notes
    with open(LEGACY_NOTES_FILE, "r") as f:
        for line in f:
            line = line.rstrip("\n")
            if ": " not in line:
                continue
            date, content = line.split(": ", 1)
            notes.append(_new_note(_unescape(content), date=date))
    return notes


def _theme_files():
    """{theme name: path to its colors.toml}; later THEME_DIRS win."""
    found = {}
    for base in THEME_DIRS:
        try:
            names = os.listdir(base)
        except OSError:
            continue
        for name in names:
            path = os.path.join(base, name, "colors.toml")
            if os.path.isfile(path):
                found[name] = path
    return found


def _read_colors(path):
    try:
        with open(path, "rb") as f:
            data = tomllib.load(f)
    except (OSError, tomllib.TOMLDecodeError):
        return None
    return {k: v for k, v in data.items() if isinstance(v, str)}


class NotesApi:
    """Notes storage. Its public methods are also the API the page calls."""

    def __init__(self, layer=None):
        self.notes = self._load()
        self._layer = layer  # DesktopLayer in desktop-widget mode, else None

    # --- UI settings ---
    def _read_settings(self):
        try:
            with open(SETTINGS_FILE) as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    def get_setting(self, key):
        return self._read_settings().get(key)

    def set_setting(self, key, value):
        if not isinstance(key, str) or not isinstance(value, (str, int, float, bool, type(None))):
            return
        data = self._read_settings()
        data[key] = value
        _ensure_data_dir()
        _write_private(SETTINGS_FILE, json.dumps(data))

    # --- desktop-widget mode (None in normal window mode) ---
    def _active_layer(self):
        # .window is only set once the window really became a layer surface.
        return self._layer if self._layer and self._layer.window else None

    def get_layer(self):
        layer = self._active_layer()
        return layer.mode if layer else None

    def toggle_layer(self):
        layer = self._active_layer()
        return layer.toggle() if layer else None

    def move_by(self, dx, dy):
        layer = self._active_layer()
        if layer:
            layer.move_by(dx, dy)

    def end_move(self):
        layer = self._active_layer()
        if layer:
            layer.save()

    # --- storage ---
    def _load(self):
        # Under the notes lock, so a migration can't race another writer.
        with self._notes_lock():
            if not os.path.exists(NOTES_FILE):
                self._migrate()
            if os.path.exists(NOTES_FILE):
                if os.stat(NOTES_FILE).st_mode & 0o077:
                    os.chmod(NOTES_FILE, 0o600)
                with open(NOTES_FILE, "r") as f:
                    return json.load(f)
            return []

    def _migrate(self):
        """Bring over notes from older versions. Call with the notes lock held."""
        if os.path.exists(OLD_NOTES_FILE):
            # Copy rather than move, so the old file stays as a backup.
            with open(OLD_NOTES_FILE, "r", encoding="utf-8") as f:
                _write_private(NOTES_FILE, f.read())
            return
        notes = _load_legacy()
        if notes:
            self.notes = notes
            self._save()

    def _save(self):
        _write_private(NOTES_FILE, json.dumps(self.notes, ensure_ascii=False, indent=2))

    def _refresh(self):
        """Re-read the file, so changes from `main.py --add` aren't overwritten."""
        try:
            with open(NOTES_FILE, "r") as f:
                notes = json.load(f)
        except (OSError, json.JSONDecodeError):
            return
        if isinstance(notes, list):
            self.notes = notes

    @contextlib.contextmanager
    def _notes_lock(self):
        """Hold the notes lock (shared by the window, the bar and reminders)."""
        _ensure_data_dir()
        with _open_lock(NOTES_LOCK) as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    @contextlib.contextmanager
    def _locked(self):
        """Take the notes lock and re-read the file for a read-modify-write."""
        with self._notes_lock():
            self._refresh()
            yield

    def _find(self, note_id):
        return next((n for n in self.notes if n["id"] == note_id), None)

    # --- API exposed to JS ---
    def show_notes(self):
        self._refresh()
        return self.notes

    def notes_version(self):
        """Changes whenever the notes file does, so the UI can poll cheaply."""
        try:
            return os.stat(NOTES_FILE).st_mtime_ns
        except OSError:
            return None

    def add_note(self, note):
        with self._locked():
            note = (note or "").strip()
            if not note:
                return self.notes
            self.notes.append(_new_note(note))
            self._save()
            return self.notes

    def toggle_note(self, note_id):
        with self._locked():
            n = self._find(note_id)
            if n:
                n["done"] = not n.get("done", False)
                self._save()
            return self.notes

    def edit_note(self, note_id, content):
        with self._locked():
            content = (content or "").strip()
            n = self._find(note_id)
            if n and content:
                n["Content"] = content
                self._save()
            return self.notes

    def pin_note(self, note_id):
        with self._locked():
            n = self._find(note_id)
            if n:
                n["pinned"] = not n.get("pinned", False)
                self._save()
            return self.notes

    def reorder_notes(self, ids):
        """Save a new order. Notes missing from `ids` (e.g. one just added
        from the bar) keep their relative order at the end."""
        with self._locked():
            if not isinstance(ids, list):
                return self.notes
            rank = {note_id: i for i, note_id in enumerate(ids)}
            self.notes.sort(key=lambda n: rank.get(n["id"], len(rank)))
            self._save()
            return self.notes

    def restore_notes(self, items):
        """Undo a delete: put notes back at their old positions.

        `items` is [{"note": {...}, "index": n}, ...] as the UI saved them.
        Notes whose id already exists again are skipped.
        """
        if not isinstance(items, list):
            return self.notes
        valid = [
            it for it in items
            if isinstance(it, dict) and isinstance(it.get("note"), dict)
            and isinstance(it["note"].get("id"), str)
            and isinstance(it["note"].get("Content"), str)
        ]
        with self._locked():
            existing = {n["id"] for n in self.notes}
            # Lowest index first, so earlier inserts don't shift later ones.
            for it in sorted(valid, key=lambda it: it.get("index") or 0):
                note = it["note"]
                if note["id"] in existing:
                    continue
                index = it.get("index")
                if not isinstance(index, int) or index < 0:
                    index = len(self.notes)
                self.notes.insert(min(index, len(self.notes)), note)
                existing.add(note["id"])
            self._save()
            return self.notes

    def delete_note(self, note_id):
        with self._locked():
            self.notes = [n for n in self.notes if n["id"] != note_id]
            self._save()
            return self.notes

    def get_theme(self):
        """Return the palette for the widget, or None when there isn't one:
        the theme picked in the widget, or else the current Omarchy theme.

        "version" changes whenever the theme does, so the UI can poll cheaply.
        """
        picked = self.get_setting("theme")
        path = _theme_files().get(picked) if picked else None
        path = path or THEME_COLORS_FILE
        colors = _read_colors(path)
        if colors is None:
            return None
        try:
            version = f"{picked or ''}:{os.stat(path).st_mtime_ns}"
        except OSError:
            return None
        return {"version": version, "colors": colors, "name": picked}

    def omarchy_colors(self):
        """The current Omarchy theme's colors (for the "Follow Omarchy" swatch)."""
        return _read_colors(THEME_COLORS_FILE)

    def list_themes(self):
        """Installed Omarchy themes with a few colors for swatches."""
        themes = []
        for name, path in sorted(_theme_files().items()):
            colors = _read_colors(path) or {}
            themes.append({
                "name": name,
                "background": colors.get("background"),
                "foreground": colors.get("foreground"),
                "accent": colors.get("accent"),
            })
        return themes

    def open_url(self, url):
        """Open a link from a note in the default browser (http/https only)."""
        if not isinstance(url, str) or not url.lower().startswith(("http://", "https://")):
            return False
        try:
            subprocess.Popen(["xdg-open", url], stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True)
        except FileNotFoundError:
            import webbrowser
            webbrowser.open(url)
        return True

    def close(self):
        import webview
        webview.windows[0].destroy()

    def clear_done(self):
        with self._locked():
            self.notes = [n for n in self.notes if not n.get("done")]
            self._save()
            return self.notes

    # --- reminders ---
    def set_reminder(self, note_id, when):
        """Set a reminder ("YYYY-MM-DDTHH:MM", local time), or clear it with ""."""
        when = (when or "").strip()
        if when:
            try:
                when = datetime.datetime.fromisoformat(when).isoformat(timespec="minutes")
            except ValueError:
                return self.notes
        with self._locked():
            n = self._find(note_id)
            if n:
                if when:
                    n["remind_at"] = when
                    n["reminded"] = False
                else:
                    n.pop("remind_at", None)
                    n.pop("reminded", None)
                self._save()
            return self.notes

    def mark_done(self, note_id):
        with self._locked():
            n = self._find(note_id)
            if n and not n.get("done"):
                n["done"] = True
                self._save()
            return self.notes

    def snooze(self, note_id, minutes=REMINDER_SNOOZE_MINUTES):
        when = datetime.datetime.now() + datetime.timedelta(minutes=minutes)
        return self.set_reminder(note_id, when.isoformat(timespec="minutes"))

    def check_reminders(self, notify=None):
        """Notify about every open note whose reminder is due. Returns how many."""
        notify = notify or _notify
        now = datetime.datetime.now()
        sent = 0
        with self._locked():
            for n in self.notes:
                if n.get("done") or n.get("reminded") or not n.get("remind_at"):
                    continue
                try:
                    due = datetime.datetime.fromisoformat(n["remind_at"])
                except (TypeError, ValueError):
                    continue
                if due <= now:
                    notify(n)
                    n["reminded"] = True
                    sent += 1
            if sent:
                self._save()
        return sent


def _notify(note):
    """Show a desktop notification for a due note.

    The note's text is deliberately left out: notification commands get their
    text as process arguments, which other local users may be able to read.
    """
    text = "A note reminder is due. Open omanotes to see it."
    app = os.path.abspath(__file__)
    if shutil.which("omarchy-notification-send"):
        cmd = [
            "omarchy-notification-send", "--app-name", "omanotes",
            "-g", "\U000f088c", "-u", "normal", "Reminder", text,
            "--action", "Mark done", sys.executable, app, "--done",
            "--action", f"Snooze {REMINDER_SNOOZE_MINUTES} min", sys.executable, app, "--snooze",
            # Appended to both buttons' commands: which note they act on.
            "--with", note["id"],
        ]
    elif shutil.which("notify-send"):
        cmd = ["notify-send", "--app-name=omanotes", "Reminder", text]
    else:
        print(f"omanotes reminder: {text}", file=sys.stderr)
        return
    # Don't wait: notification commands can stay running until a button is used.
    subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)


# --- Window position (Hyprland) ---------------------------------------------
# Wayland doesn't let apps place their own windows, so on Hyprland we ask the
# compositor where the window is while it's open, and move it back on start.

def _hypr(command):
    """Send one request to Hyprland's socket; return the reply, or None."""
    sig = os.environ.get("HYPRLAND_INSTANCE_SIGNATURE")
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if not sig or not runtime:
        return None
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(1)
            sock.connect(os.path.join(runtime, "hypr", sig, ".socket.sock"))
            sock.sendall(command.encode())
            reply = b""
            while chunk := sock.recv(65536):
                reply += chunk
        return reply.decode(errors="replace")
    except OSError:
        return None


def _hypr_json(command):
    try:
        return json.loads(_hypr("j/" + command) or "null")
    except json.JSONDecodeError:
        return None


def _own_window():
    for c in _hypr_json("clients") or []:
        if c.get("pid") == os.getpid() and c.get("mapped", True):
            return c
    return None


def _monitor_names():
    return {m.get("name"): m for m in _hypr_json("monitors") or []}


def _fits(state, monitors):
    """True if the saved spot is fully on a monitor that is still connected."""
    m = monitors.get(state.get("monitor"))
    if not m:
        return False
    scale = m.get("scale") or 1
    mx, my = m.get("x", 0), m.get("y", 0)
    mw, mh = m.get("width", 0) / scale, m.get("height", 0) / scale
    return (mx <= state["x"] and my <= state["y"]
            and state["x"] + state["w"] <= mx + mw and state["y"] + state["h"] <= my + mh)


def _load_window_state():
    try:
        with open(WINDOW_STATE_FILE) as f:
            state = json.load(f)
        if all(isinstance(state.get(k), int) for k in ("x", "y", "w", "h")):
            return state
    except (OSError, json.JSONDecodeError, AttributeError):
        pass
    return None


def _dispatch(lua, legacy):
    """Run a dispatcher: Lua syntax (Hyprland 0.56+), else the old syntax."""
    reply = _hypr("dispatch " + lua)
    if reply is None or reply.strip() != "ok":
        _hypr("dispatch " + legacy)


def _restore_window():
    """Move the window back to where it was last time (if it still fits)."""
    window = None
    for _ in range(30):  # wait up to 3 s for the window to appear
        window = _own_window()
        if window:
            break
        time.sleep(0.1)
    state = _load_window_state()
    if not window or not state or not window.get("floating"):
        return
    if not _fits(state, _monitor_names()):
        return
    target = f'"address:{window["address"]}"'
    w = max(state["w"], WINDOW_MIN_SIZE[0])
    h = max(state["h"], WINDOW_MIN_SIZE[1])
    _dispatch(f"hl.dsp.window.resize({{ x = {w}, y = {h}, relative = false, window = {target} }})",
              f"resizewindowpixel exact {w} {h},address:{window['address']}")
    _dispatch(f"hl.dsp.window.move({{ x = {state['x']}, y = {state['y']}, relative = false, window = {target} }})",
              f"movewindowpixel exact {state['x']} {state['y']},address:{window['address']}")


def _track_window(stop):
    """Save the window's spot whenever it moves or is resized."""
    last = _load_window_state()
    while not stop.wait(2):
        window = _own_window()
        if not window or not window.get("floating"):
            continue
        (x, y), (w, h) = window.get("at", (0, 0)), window.get("size", (0, 0))
        monitors = {m.get("id"): m.get("name") for m in _monitor_names().values()}
        state = {"x": x, "y": y, "w": w, "h": h, "monitor": monitors.get(window.get("monitor"))}
        if state != last:
            _write_private(WINDOW_STATE_FILE, json.dumps(state))
            last = state


def _start_window_tracking():
    _restore_window()
    threading.Thread(target=_track_window, args=(threading.Event(),), daemon=True).start()


# --- Desktop-widget mode (layer shell) --------------------------------------
# With gtk-layer-shell the window becomes a layer surface, like the bar or the
# wallpaper: on the "bottom" layer it sits on the desktop behind every window,
# on the "top" layer it stays above them all. Hyprland window rules and moves
# don't apply to layer surfaces, so position is kept here instead.

class DesktopLayer:
    MODES = ("bottom", "top")

    def __init__(self, start_mode=None):
        import gi
        gi.require_version("GtkLayerShell", "0.1")
        from gi.repository import GtkLayerShell
        self.L = GtkLayerShell
        self.window = None
        state = {}
        try:
            with open(LAYER_STATE_FILE) as f:
                state = json.load(f)
        except (OSError, json.JSONDecodeError):
            pass
        if not isinstance(state, dict):
            state = {}
        self.mode = start_mode or (state.get("layer") if state.get("layer") in self.MODES else "bottom")
        self.x, self.y = state.get("x"), state.get("y")
        self.size = WINDOW_SIZE

    @staticmethod
    def available():
        try:
            import gi
            gi.require_version("Gtk", "3.0")
            gi.require_version("GtkLayerShell", "0.1")
            from gi.repository import GtkLayerShell  # noqa: F401
            return True
        except (ImportError, ValueError):
            return False

    def _monitor_size(self):
        from gi.repository import Gdk
        display = Gdk.Display.get_default()
        monitor = display.get_primary_monitor() or display.get_monitor(0)
        g = monitor.get_geometry()
        return g.width, g.height

    def _clamp(self, x, y):
        """Keep the widget fully on screen. Margins count from the edge of the
        area other layer surfaces (the bar) leave free, so subtract that."""
        mw, mh = self._monitor_size()
        w, h = self.size
        left = top = right = bottom = 0
        for m in _hypr_json("monitors") or []:
            if m.get("focused") and len(m.get("reserved") or []) == 4:
                left, top, right, bottom = m["reserved"]
        return (max(0, min(int(x), mw - left - right - w)),
                max(0, min(int(y), mh - top - bottom - h)))

    def setup(self, window):
        """Turn the GTK window into a layer surface. Must run before it is shown.
        Returns False (leave it a normal window) if the compositor can't."""
        L = self.L
        if not L.is_supported():
            return False
        self.window = window
        L.init_for_window(window)
        L.set_namespace(window, APP_ID)
        # A layer surface takes its size from the size request, which pywebview
        # set to the minimum size.
        window.set_size_request(*self.size)
        L.set_layer(window, self._layer_value())
        # Typing in notes needs the keyboard, but only after a click.
        L.set_keyboard_mode(window, L.KeyboardMode.ON_DEMAND)
        L.set_anchor(window, L.Edge.TOP, True)
        L.set_anchor(window, L.Edge.LEFT, True)
        if not isinstance(self.x, int) or not isinstance(self.y, int):
            mw, mh = self._monitor_size()  # default: top-right corner
            self.x, self.y = mw - self.size[0] - 30, int(mh * 0.03)
        self.x, self.y = self._clamp(self.x, self.y)
        self._apply_margins()
        return True

    def _layer_value(self):
        return self.L.Layer.TOP if self.mode == "top" else self.L.Layer.BOTTOM

    def _apply_margins(self):
        self.L.set_margin(self.window, self.L.Edge.LEFT, self.x)
        self.L.set_margin(self.window, self.L.Edge.TOP, self.y)

    def _on_main(self, fn):
        """Run fn on the GTK main thread and wait for it (the page's API calls
        arrive on other threads)."""
        from gi.repository import GLib
        done = threading.Event()
        result = []

        def run():
            result.append(fn())
            done.set()
            return False
        GLib.idle_add(run)
        done.wait(2)
        return result[0] if result else None

    def _set_mode(self, mode):
        self.mode = mode
        self.L.set_layer(self.window, self._layer_value())
        if mode == "top":
            self.window.present()
        self.save()
        return mode

    def toggle(self):
        if not self.window:
            return self.mode
        return self._on_main(lambda: self._set_mode("top" if self.mode == "bottom" else "bottom"))

    def move_by(self, dx, dy):
        if not self.window:
            return

        def move():
            self.x, self.y = self._clamp(self.x + int(dx), self.y + int(dy))
            self._apply_margins()
        self._on_main(move)

    def save(self):
        _write_private(LAYER_STATE_FILE, json.dumps({"layer": self.mode, "x": self.x, "y": self.y}))


def _install_layer_hook(layer):
    """Make pywebview's GTK window a layer surface just before it is shown.
    Returns False if this pywebview version doesn't look like we expect."""
    try:
        from webview.platforms import gtk as webview_gtk
        original_show = webview_gtk.BrowserView.show
    except (ImportError, AttributeError):
        return False

    def show(view):
        if not layer.setup(view.window):
            print("omanotes: compositor has no layer shell; using a normal window", file=sys.stderr)
            # Fall back to the normal window's Hyprland position tracking.
            threading.Thread(target=_start_window_tracking, daemon=True).start()
        original_show(view)
    webview_gtk.BrowserView.show = show
    return True


def _take_window_lock():
    """Return the lock file if this process may open the window, else None.

    The open window keeps the lock until it exits, so a second window can't
    start.
    """
    if RUNTIME_DIR == DATA_DIR:
        _ensure_data_dir()
    lock = _open_lock(LOCK_FILE)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        return None
    return lock


# The open window takes requests from --toggle / --toggle-layer over a Unix
# socket that only it listens on, instead of being sent a signal by PID: a
# stale PID could belong to some other process by then.

def _send_command(command):
    """Send a command to the open window. Returns True if it accepted it."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(3)
            sock.connect(CONTROL_SOCKET)
            sock.sendall(command.encode() + b"\n")
            return sock.recv(16).strip() == b"ok"
    except OSError:
        return False


def _open_control_socket():
    """Start listening for commands. Call only while holding the window lock,
    which guarantees any socket file already there is a stale one."""
    with contextlib.suppress(FileNotFoundError):
        os.unlink(CONTROL_SOCKET)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old_umask = os.umask(0o177)  # socket file mode 0600
    try:
        server.bind(CONTROL_SOCKET)
    except OSError:
        server.close()
        raise
    finally:
        os.umask(old_umask)
    server.listen(4)
    return server


def _serve_commands(server, handlers):
    """Run handlers[command] for each request; stops when server is closed."""
    creds = struct.Struct("3i")  # struct ucred: pid, uid, gid
    while True:
        try:
            conn, _ = server.accept()
        except OSError:
            return
        with conn:
            try:
                conn.settimeout(2)
                _, uid, _ = creds.unpack(
                    conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, creds.size))
                if uid != os.getuid():
                    continue
                command = conn.recv(64).decode(errors="replace").strip()
                handler = handlers.get(command)
                conn.sendall(b"ok" if handler else b"unknown")
            except OSError:
                continue
        if handler:
            try:
                handler()
            except Exception as error:  # keep serving
                print(f"omanotes: {command} failed: {error}", file=sys.stderr)


def _close_windows():
    import webview
    for window in list(webview.windows):
        window.destroy()


def _quick_add():
    """Ask for a note with Omarchy's prompt and save it."""
    try:
        result = subprocess.run(
            ["omarchy-menu-input", "New note", "--width", "400"],
            capture_output=True, text=True,
        )
    except FileNotFoundError:
        sys.exit("omanotes: --quick-add needs Omarchy (omarchy-menu-input)")
    text = result.stdout.strip()
    if result.returncode == 0 and text:  # non-zero means the prompt was cancelled
        NotesApi().add_note(text)


def main():
    parser = argparse.ArgumentParser(description="omanotes desktop notes widget")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--add", metavar="TEXT",
                        help="add a note without opening the window; "
                             "use - to read it from standard input")
    action.add_argument("--quick-add", action="store_true",
                        help="ask for a note with the Omarchy prompt and add it")
    action.add_argument("--toggle", action="store_true",
                        help="close the window if it is open, otherwise open it")
    action.add_argument("--toggle-layer", action="store_true",
                        help="desktop-widget mode: switch between below and above "
                             "other windows (opens it on top if it isn't open)")
    action.add_argument("--check-reminders", action="store_true",
                        help="send notifications for reminders that are due")
    action.add_argument("--done", metavar="ID", help="mark a note done")
    action.add_argument("--snooze", metavar="ID",
                        help=f"remind about a note again in {REMINDER_SNOOZE_MINUTES} minutes")
    parser.add_argument("--window", action="store_true",
                        help="use a normal window, not desktop-widget mode")
    args = parser.parse_args()

    if args.check_reminders:
        NotesApi().check_reminders()
        return
    if args.done:
        NotesApi().mark_done(args.done)
        return
    if args.snooze:
        NotesApi().snooze(args.snooze)
        return

    if args.add is not None:
        # "-" reads the note from stdin, which keeps it out of the process
        # arguments that other local users may be able to see.
        text = sys.stdin.read() if args.add == "-" else args.add
        if not text.strip():
            parser.error("--add needs some text")
        NotesApi().add_note(text)
        return
    if args.quick_add:
        _quick_add()
        return

    lock = _take_window_lock()
    if lock is None:
        # The window is already open.
        if args.toggle:
            _send_command("close")
        elif args.toggle_layer:
            _send_command("toggle-layer")
        return

    try:
        server = _open_control_socket()
    except OSError as error:
        # Still usable; --toggle just can't reach this window.
        print(f"omanotes: can't listen on {CONTROL_SOCKET}: {error}", file=sys.stderr)
        server = None

    # GTK takes the Wayland app id from the program name, which would otherwise
    # be "main.py". Must happen before GTK starts.
    from gi.repository import GLib
    GLib.set_prgname(APP_ID)

    import webview
    layer = None
    if not args.window and DesktopLayer.available():
        layer = DesktopLayer(start_mode="top" if args.toggle_layer else None)
        if not _install_layer_hook(layer):
            layer = None

    api = NotesApi(layer)
    if server:
        threading.Thread(target=_serve_commands, daemon=True, args=(server, {
            "close": _close_windows,
            "toggle-layer": api.toggle_layer,  # does nothing in a normal window
        })).start()

    webview.create_window(
        title=APP_ID,
        url="index.html",
        js_api=api,
        width=WINDOW_SIZE[0],
        height=WINDOW_SIZE[1],
        min_size=WINDOW_MIN_SIZE,
        resizable=True,
        frameless=True,
        easy_drag=False,
        transparent=True,
    )

    # Hyprland window tracking only applies to a normal window; a layer
    # surface keeps its own position (see DesktopLayer).
    if layer:
        webview.start(gui="gtk")
        if layer.window:
            layer.save()
    else:
        webview.start(_start_window_tracking, gui="gtk")
    if server:
        server.close()
        with contextlib.suppress(OSError):
            os.unlink(CONTROL_SOCKET)
    lock.close()


if __name__ == "__main__":
    main()
