// The README media's desktop in the nested KWin: Plasma's "Next" wallpaper
// on a background layer and a bottom panel with a few launchers and a clock
// (layer-shell, so KWin keeps windows and tiles above it). dev/media.py runs it.
import QtQuick
import org.kde.kirigami as Kirigami
import org.kde.layershell as LayerShell

Window {
    visible: true
    color: "black"
    title: "media-wallpaper"
    LayerShell.Window.scope: "kso-media-wallpaper"
    LayerShell.Window.layer: LayerShell.Window.LayerBackground
    LayerShell.Window.anchors: LayerShell.Window.AnchorTop | LayerShell.Window.AnchorBottom
                               | LayerShell.Window.AnchorLeft | LayerShell.Window.AnchorRight
    LayerShell.Window.exclusionZone: -1
    LayerShell.Window.keyboardInteractivity: LayerShell.Window.KeyboardInteractivityNone

    Image {
        anchors.fill: parent
        source: "file:///usr/share/wallpapers/Next/contents/images_dark/5120x2880.png"
        fillMode: Image.PreserveAspectCrop
    }

    property Window panel: Window {
        height: 44
        width: 400
        visible: true
        color: Qt.rgba(0.11, 0.12, 0.13, 0.92)
        title: "media-panel"
        LayerShell.Window.scope: "kso-media-panel"
        LayerShell.Window.layer: LayerShell.Window.LayerTop
        LayerShell.Window.anchors: LayerShell.Window.AnchorBottom | LayerShell.Window.AnchorLeft
                                   | LayerShell.Window.AnchorRight
        LayerShell.Window.exclusionZone: height
        LayerShell.Window.keyboardInteractivity: LayerShell.Window.KeyboardInteractivityNone

        Row {
            anchors.left: parent.left
            anchors.leftMargin: 8
            anchors.verticalCenter: parent.verticalCenter
            spacing: 10
            Repeater {
                model: ["start-here-kde", "system-file-manager", "utilities-terminal", "kate", "preferences-system"]
                Kirigami.Icon { source: modelData; width: 30; height: 30 }
            }
        }
        Text {
            anchors.right: parent.right
            anchors.rightMargin: 14
            anchors.verticalCenter: parent.verticalCenter
            color: "#eff0f1"
            font.pixelSize: 14
            text: "10:24"
        }
    }
}
