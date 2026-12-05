// KDE Snap Overlay: how KWin's edge-tiling highlight is drawn, the zone
// overlay's look. Not loaded by the script: the highlight file
// (outline.qml, copied to ~/.local/share/kwin/outline/plasma/) loads it from
// this package, so once the script is removed KWin's own look comes back.
// Keep the alphas in step with OVERLAY_FILL_ALPHA and OVERLAY_BORDER_ALPHA in
// contents/code/main.js (tests/outline.test.mjs compares them).
import QtQuick
import org.kde.kirigami as Kirigami

Rectangle {
    radius: 12
    color: Qt.alpha(Kirigami.Theme.highlightColor, 0.5)
    border.width: 2
    border.color: Qt.alpha(Kirigami.Theme.highlightColor, 0.85)
}
