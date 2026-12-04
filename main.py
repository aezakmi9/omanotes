import argparse
import datetime
import json
import os
import shutil
import tomllib
import uuid

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(
    os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"),
    "omanotes",
)
NOTES_FILE = os.path.join(DATA_DIR, "notes.json")
# Older versions kept notes next to the app.
OLD_NOTES_FILE = os.path.join(BASE_DIR, "notes.json")
LEGACY_NOTES_FILE = os.path.join(BASE_DIR, "notes.txt")
# The active Omarchy theme; the shell reads its palette from the same file.
THEME_COLORS_FILE = os.path.join(
    os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"),
    "omarchy", "current", "theme", "colors.toml",
)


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


class Counter:
    def __init__(self):
        self.count = 0
        self.notes = self._load()

    # --- counter (unused by UI, kept as-is) ---
    def get_count(self):
        return self.count

    def add(self):
        self.count += 1
        return self.count

    def reset(self):
        self.count = 0
        return self.count

    # --- storage ---
    def _load(self):
        os.makedirs(DATA_DIR, exist_ok=True)
        if not os.path.exists(NOTES_FILE) and os.path.exists(OLD_NOTES_FILE):
            # Copy rather than move, so the old file stays as a backup.
            shutil.copy2(OLD_NOTES_FILE, NOTES_FILE)
        if os.path.exists(NOTES_FILE):
            with open(NOTES_FILE, "r") as f:
                return json.load(f)
        notes = _load_legacy()
        if notes:
            self.notes = notes
            self._save()
        return notes

    def _save(self):
        tmp = NOTES_FILE + ".tmp"
        with open(tmp, "w") as f:
            json.dump(self.notes, f, ensure_ascii=False, indent=2)
        os.replace(tmp, NOTES_FILE)

    def _refresh(self):
        """Re-read the file, so changes from `main.py --add` aren't overwritten."""
        try:
            with open(NOTES_FILE, "r") as f:
                notes = json.load(f)
        except (OSError, json.JSONDecodeError):
            return
        if isinstance(notes, list):
            self.notes = notes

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
        self._refresh()
        note = (note or "").strip()
        if not note:
            return self.notes
        self.notes.append(_new_note(note))
        self._save()
        return self.notes

    def toggle_note(self, note_id):
        self._refresh()
        n = self._find(note_id)
        if n:
            n["done"] = not n.get("done", False)
            self._save()
        return self.notes

    def edit_note(self, note_id, content):
        self._refresh()
        content = (content or "").strip()
        n = self._find(note_id)
        if n and content:
            n["Content"] = content
            self._save()
        return self.notes

    def delete_note(self, note_id):
        self._refresh()
        self.notes = [n for n in self.notes if n["id"] != note_id]
        self._save()
        return self.notes

    def get_theme(self):
        """Return the Omarchy theme palette, or None when there isn't one.

        "version" changes whenever the theme does, so the UI can poll cheaply.
        """
        try:
            version = os.stat(THEME_COLORS_FILE).st_mtime_ns
            with open(THEME_COLORS_FILE, "rb") as f:
                data = tomllib.load(f)
        except (OSError, tomllib.TOMLDecodeError):
            return None
        colors = {k: v for k, v in data.items() if isinstance(v, str)}
        return {"version": version, "colors": colors}

    def close(self):
        import webview
        webview.windows[0].destroy()

    def clear_done(self):
        self._refresh()
        self.notes = [n for n in self.notes if not n.get("done")]
        self._save()
        return self.notes


def main():
    parser = argparse.ArgumentParser(description="omanotes desktop notes widget")
    parser.add_argument("--add", metavar="TEXT",
                        help="add a note without opening the window")
    args = parser.parse_args()

    if args.add is not None:
        if not args.add.strip():
            parser.error("--add needs some text")
        Counter().add_note(args.add)
        return

    import webview
    webview.create_window(
        title="Focus Widget",
        url="index.html",
        js_api=Counter(),
        width=360,
        height=400,
        resizable=False,
        frameless=True,
        easy_drag=False,
        transparent=True,
    )

    webview.start(gui="gtk")


if __name__ == "__main__":
    main()
