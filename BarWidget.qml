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
      // Same order as the window: pinned notes first.
      var pinned = open.filter(function(n) { return n.pinned })
      open = pinned.concat(open.filter(function(n) { return !n.pinned }))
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

  // main.py handles both actions, so a keybinding can run the same commands.
  function runApp(flag) {
    root.bar.run("exec python3 " + root.shellQuote(root.appPath) + " " + flag)
  }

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
      // Right-click: quick add with Omarchy's prompt, without opening the window.
      root.runApp(mouseButton === Qt.RightButton ? "--quick-add" : "--toggle")
    }
  }
}
