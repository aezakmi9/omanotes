import QtQuick
import Quickshell
import Quickshell.Io
import qs.Ui

// Bar button that opens the omanotes window (main.py), or closes it if it is
// already open. Shows how many notes are still open, and the first one in the
// tooltip.
BarWidget {
  id: root
  moduleName: "io.github.aezakmi9.omanotes"

  readonly property string icon: ""
  // Same location main.py uses.
  readonly property string notesPath: (Quickshell.env("XDG_DATA_HOME")
    || Quickshell.env("HOME") + "/.local/share") + "/omanotes/notes.json"

  property int openCount: 0
  property string firstOpen: ""

  function applyNotes(raw) {
    try {
      var notes = JSON.parse(raw || "[]")
      if (!Array.isArray(notes)) notes = []
      var open = notes.filter(function(n) { return n && !n.done })
      root.openCount = open.length
      root.firstOpen = open.length ? String(open[0].Content || "") : ""
    } catch (error) {
      // Leave the last good values while the file is mid-write or invalid.
    }
  }

  function tooltipLine(value) {
    var line = String(value).replace(/\s+/g, " ").trim()
    if (line.length > 80) line = line.slice(0, 79) + "…"
    return line.replace(/</g, "‹").replace(/>/g, "›")
  }

  FileView {
    id: notesFile
    path: root.notesPath
    watchChanges: true
    printErrors: false
    onLoaded: root.applyNotes(text())
    onLoadFailed: { root.openCount = 0; root.firstOpen = "" }
    onFileChanged: reload()
  }

  // Fallback: main.py saves by replacing the file, which can drop the watch,
  // and the file may not exist yet when the bar starts.
  Timer {
    interval: 10000
    running: true
    repeat: true
    onTriggered: notesFile.reload()
  }

  readonly property string appPath: decodeURIComponent(
    Qt.resolvedUrl("main.py").toString().replace(/^file:\/\//, ""))

  function shellQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'"
  }

  function regexEscape(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  }

  // Matches "python3 /path/main.py" or "/usr/bin/python /path/main.py".
  // The "$" anchor keeps it from matching the shell that runs the toggle
  // command, because that command line ends with a quote, not "main.py".
  readonly property string appPattern: "python[0-9.]* " + regexEscape(appPath) + "$"

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    // A vertical bar has no room for the number, so show only the icon there.
    text: root.openCount > 0 && !root.vertical
      ? root.icon + " " + root.openCount
      : root.icon
    tooltipText: (root.openCount === 0
      ? "omanotes: no open notes"
      : "omanotes: " + root.openCount + " open · " + root.tooltipLine(root.firstOpen))
      + "\nRight-click to add a note"

    onPressed: function(mouseButton) {
      if (!root.bar) return
      if (mouseButton === Qt.RightButton) {
        // Quick add: Omarchy's themed one-line prompt, then save without
        // opening the window. Cancelling the prompt exits non-zero, so nothing
        // is added.
        root.bar.run("text=$(omarchy-menu-input 'New note' --width 400) && "
          + "python3 " + root.shellQuote(root.appPath) + " --add \"$text\"")
        return
      }
      root.bar.run("pkill -f -- " + root.shellQuote(root.appPattern)
        + " || exec python3 " + root.shellQuote(root.appPath))
    }
  }
}
