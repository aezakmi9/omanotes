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
      // -x matches the whole command line, so the shell running this line
      // (whose command line also contains the path) is not killed.
      root.bar.run("pkill -xf -- " + root.shellQuote("python3 " + root.appPath)
        + " || exec python3 " + root.shellQuote(root.appPath))
    }
  }
}
