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
  // Earliest pending reminder (ms since epoch), or 0 when there is none.
  property real nextReminder: 0
  property real lastReminderCheck: 0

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

      var next = 0
      open.forEach(function(n) {
        if (!n.remind_at || n.reminded) return
        // "YYYY-MM-DDTHH:MM" without an offset is parsed as local time.
        var t = new Date(n.remind_at).getTime()
        if (isFinite(t) && (next === 0 || t < next)) next = t
      })
      root.nextReminder = next
      root.checkReminders()
    } catch (error) {
      // Leave the last good values while the file is mid-write or invalid.
    }
  }

  // main.py sends the notification and marks the note, under the notes lock.
  function checkReminders() {
    var now = Date.now()
    if (!root.bar || root.nextReminder === 0 || now < root.nextReminder) return
    if (now - root.lastReminderCheck < 60000) return  // don't hammer it if it fails
    root.lastReminderCheck = now
    root.runApp("--check-reminders")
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
    onTriggered: {
      notesFile.reload()
      root.checkReminders()
    }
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
      + "\nRight-click to add a note · middle-click to bring above / send below"

    onPressed: function(mouseButton) {
      if (!root.bar) return
      // Right-click: quick add with Omarchy's prompt, without opening the window.
      // Middle-click: desktop-widget mode, switch between below/above windows.
      root.runApp(mouseButton === Qt.RightButton ? "--quick-add"
        : mouseButton === Qt.MiddleButton ? "--toggle-layer"
        : "--toggle")
    }
  }
}
