import QtQuick
import qs.Ui

// Bar button that opens the omanotes window (main.py), or closes it if it is
// already open.
BarWidget {
  id: root
  moduleName: "io.github.aezakmi9.omanotes"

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
    text: ""
    tooltipText: "omanotes"

    onPressed: function(mouseButton) {
      if (!root.bar) return
      root.bar.run("pkill -f -- " + root.shellQuote(root.appPattern)
        + " || exec python3 " + root.shellQuote(root.appPath))
    }
  }
}
