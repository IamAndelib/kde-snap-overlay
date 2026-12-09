// A plain test window for the KWin sandbox. The title comes from the last
// command-line argument, so the driver can find the window by caption;
// --fixed-size makes it non-resizable (minimum = maximum size); --dialog
// also opens a small non-modal dialog, transient for it, titled
// "<title> dialog"; --keys logs each Escape it gets ("KSOKEY Escape" on
// stderr, which Sandbox.open_window(keys=True) keeps); --min-size=WxH gives
// it that minimum size (KWin's Window.minSize, for size-aware zones).
import QtQuick

Window {
    id: main
    readonly property var args: Qt.application.arguments
    readonly property bool fixedSize: args.indexOf("--fixed-size") >= 0
    readonly property var minSize: {
        for (var i = 0; i < args.length; i++) {
            var m = /^--min-size=(\d+)x(\d+)$/.exec(args[i])
            if (m) {
                return { width: Number(m[1]), height: Number(m[2]) }
            }
        }
        return { width: 0, height: 0 }
    }

    visible: true
    width: 800
    height: 500
    minimumWidth: fixedSize ? 800 : minSize.width
    maximumWidth: fixedSize ? 800 : 16777215
    minimumHeight: fixedSize ? 500 : minSize.height
    maximumHeight: fixedSize ? 500 : 16777215
    color: "#3b6ea5"
    title: args[args.length - 1]

    Item {
        anchors.fill: parent
        focus: main.args.indexOf("--keys") >= 0
        Keys.onEscapePressed: console.info("KSOKEY Escape")
    }

    Window {
        transientParent: main
        visible: main.args.indexOf("--dialog") >= 0
        width: 300
        height: 200
        color: "#a5763b"
        title: main.title + " dialog"
    }
}
