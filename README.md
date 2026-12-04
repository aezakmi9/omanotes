# omanotes

A small frameless desktop notes widget built with [pywebview](https://pywebview.flowrl.com/) (GTK backend) and plain HTML/CSS/JS.

<img src="docs/screenshot.png" alt="omanotes widget" width="360">

## Features

- Add notes (Enter to add, Shift+Enter for a new line)
- Click a note to mark it done; double-click it to edit (Enter saves, Esc cancels)
- Delete single notes or clear all done notes at once; changed your mind? Click "undo" or press Ctrl+Z within 6 seconds
- Reminders: click the bell on a note to set one (or pick "in 1 h", "in 3 h", "tomorrow 9:00"). When it is due you get a desktop notification with "Mark done" and "Snooze 10 min" buttons. Reminders are sent by the bar widget, so the window doesn't need to be open
- Pin notes to the top, and drag notes by the ⋮⋮ handle to reorder them
- Light formatting: `- [ ] task` checkboxes (click to tick), `- item` bullets, `**bold**`, `` `code` ``, and links that open in your browser
- Tags: write `#work`, `#home` etc. anywhere in a note. Tags get theme colors; click one (in a note or in the tag row) to show only those notes, click again to show all
- Search notes (Ctrl+F, Esc clears) and switch between all, open and done notes
- Follows the current Omarchy theme colors, and switches live when you change themes
- Remembers the window's position and size (Hyprland)
- Notes are saved to `~/.local/share/omanotes/notes.json` (or `$XDG_DATA_HOME/omanotes/`), so they survive reinstalling or updating the plugin
- A `notes.json` next to the app from older versions is copied there automatically on first run
- Old `notes.txt` files (`date: content` per line) are imported automatically on first run

## Requirements

- Python 3
- [pywebview](https://pywebview.flowrl.com/) 6+ with the GTK backend (needs WebKitGTK and PyGObject)

Install with pip:

```sh
pip install -r requirements.txt
```

Or on Arch / Omarchy, from the system packages:

```sh
sudo pacman -S python-pywebview python-gobject webkit2gtk-4.1
```

## Install as an Omarchy plugin

omanotes ships as an Omarchy bar widget. Install the Python requirements above, then:

```sh
omarchy plugin add https://github.com/aezakmi9/omanotes --enable
```

Click the notes icon in the bar to open the widget, and click it again to close it. The icon shows how many notes are still open. Right-click it to add a note without opening the window.

### Keyboard shortcuts

Plugins can't add keybindings themselves, so add them to `~/.config/hypr/bindings.lua`:

```lua
local omanotes = os.getenv("HOME") .. "/.config/omarchy/plugins/io.github.aezakmi9.omanotes/main.py"
o.bind("SUPER + N", "Notes", "python3 " .. omanotes .. " --toggle")
o.bind("SUPER + ALT + N", "Quick note", "python3 " .. omanotes .. " --quick-add")
```

Both keys are free in a default Omarchy setup; check yours with `omarchy menu keybindings --print`.

### Floating window

omanotes is a small widget, so it's best as a floating window. Add this to `~/.config/hypr/autostart.lua` (or any file Hyprland loads):

```lua
o.window({ title = "^Focus Widget$" }, { float = true, size = { 360, 400 } })
```

Move it with `Super` + drag (or drag the header) and resize it with `Super` + right-drag. omanotes remembers where you left it and puts it back there next time, as long as that monitor is still connected.

### Command line

```sh
python3 main.py              # open the window (does nothing if it's already open)
python3 main.py --toggle     # open the window, or close it if it's open
python3 main.py --quick-add  # ask for a note with the Omarchy prompt
python3 main.py --add "Buy milk"
```

To remove it:

```sh
omarchy plugin remove io.github.aezakmi9.omanotes
```

## Run without Omarchy

```sh
python main.py
```

## Files

| File         | Purpose                                  |
|--------------|------------------------------------------|
| `manifest.json` | Omarchy plugin manifest               |
| `BarWidget.qml` | Bar button that opens/closes the widget |
| `main.py`    | Window setup and the Python API used by the UI |
| `index.html` | Widget markup                            |
| `app.js`     | UI logic, calls the Python API           |
| `style.css`  | Styling                                  |

## License

[MIT](LICENSE)
