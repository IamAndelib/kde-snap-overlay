// kde-snap-overlay outline: KWin's edge-tiling highlight, drawn like the zone overlay
/*
    SPDX-FileCopyrightText: 2014 Martin Gräßlin <mgraesslin@kde.org>
    SPDX-FileCopyrightText: 2017 Kai Uwe Broulik <kde@privat.broulik.de>
    SPDX-FileCopyrightText: 2026 IamAndelib

    SPDX-License-Identifier: GPL-2.0-only OR GPL-3.0-only OR LicenseRef-KDE-Accepted-GPL

    Derived from KWin's src/qml/outline/plasma/outline.qml (Plasma 6.8). The
    window, the outline bindings, the grow animation and the SVG frame are
    KWin's. Ours: the frame is drawn by Frame.qml from KDE Snap Overlay's
    installed package (the zone overlay's look), with KWin's SVG frame only
    when that package is gone (the script was removed); and with our look the
    window flag Qt.ToolTip (below).
    KWin loads this file at the first highlight of a session. Delete it to get
    KWin's default highlight back.
*/
import QtQuick
import QtQuick.Window as QuickWindow
import org.kde.kwin
import org.kde.ksvg as KSvg
import org.kde.kirigami as Kirigami

QuickWindow.Window {
    id: window

    readonly property int animationDuration: Kirigami.Units.longDuration
    property bool animationEnabled: false

    // Qt.ToolTip (ours, with our look only): KWin then counts the window as a
    // popup, as it does the zone overlay, so Dim Inactive leaves it undimmed
    // like the overlay; unlike Qt.Popup it takes no input grab. KWin's own
    // look keeps KWin's flags.
    flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint
        | (ourLook.status === Loader.Ready ? Qt.ToolTip : 0)
    color: "transparent"

    // outline is a context property
    x: outline.unifiedGeometry.x
    y: outline.unifiedGeometry.y
    width: outline.unifiedGeometry.width
    height: outline.unifiedGeometry.height

    visible: outline.active

    onSceneGraphError: (error, message) => {
        console.warn("outline: scene graph error:", message);
    }

    onVisibleChanged: {
        if (visible) {
            if (outline.visualParentGeometry.width > 0 && outline.visualParentGeometry.height > 0) {
                window.animationEnabled = false
                // move our frame to the visual parent geometry
                frame.setGeometry(outline.visualParentGeometry)
                window.animationEnabled = true
                // and then animate it nicely to its destination
                frame.setGeometry(outline.geometry)
            } else {
                // no visual parent? just move it to its destination right away
                window.animationEnabled = false
                frame.setGeometry(outline.geometry)
                window.animationEnabled = true
            }
        }
    }

    Connections {
        target: outline
        // when unified geometry changes, this means our window position changed and any
        // animation will potentially be offset and/or cut off, skip the animation in this case
        function onUnifiedGeometryChanged() {
            if (window.visible) {
                window.animationEnabled = false
                frame.setGeometry(outline.geometry)
                window.animationEnabled = true
            }
        }
    }

    Item {
        id: frame

        // takes into account the offset inside unified geometry
        function setGeometry(geometry) {
            x = geometry.x - outline.unifiedGeometry.x
            y = geometry.y - outline.unifiedGeometry.y
            width = geometry.width
            height = geometry.height
        }

        x: 0
        y: 0
        width: 0
        height: 0

        // Our look, from the script's package next to this folder:
        // <data>/kwin/outline/plasma/ -> <data>/kwin/scripts/kde-snap-overlay/.
        // Gone (the script was removed) or broken: KWin's own frame below.
        Loader {
            id: ourLook
            anchors.fill: parent
            source: Qt.resolvedUrl("../../scripts/kde-snap-overlay/contents/outline/Frame.qml")
        }

        Loader {
            anchors.fill: parent
            active: ourLook.status === Loader.Error
            sourceComponent: KSvg.FrameSvgItem {
                imagePath: "widgets/translucentbackground"

                enabledBorders: {
                    var maximizedArea = Workspace.clientArea(Workspace.MaximizeArea, Workspace.screenAt(Qt.point(outline.geometry.x, outline.geometry.y)), Workspace.currentDesktop);

                    var left = outline.geometry.x === maximizedArea.x;
                    var right = outline.geometry.x + outline.geometry.width === maximizedArea.x + maximizedArea.width;
                    var top = outline.geometry.y === maximizedArea.y;
                    var bottom = outline.geometry.y + outline.geometry.height === maximizedArea.y + maximizedArea.height;

                    var borders = KSvg.FrameSvgItem.AllBorders;
                    if (left) {
                        borders = borders & ~KSvg.FrameSvgItem.LeftBorder;
                    }
                    if (right) {
                        borders = borders & ~KSvg.FrameSvgItem.RightBorder;
                    }
                    if (top) {
                        borders = borders & ~KSvg.FrameSvgItem.TopBorder;
                    }
                    if (bottom) {
                        borders = borders & ~KSvg.FrameSvgItem.BottomBorder;
                    }
                    if (left && right && bottom && top) {
                        borders = KSvg.FrameSvgItem.AllBorders;
                    }
                    return borders;
                }
            }
        }

        Behavior on x {
            NumberAnimation { duration: window.animationDuration; easing.type: Easing.InOutCubic; }
            enabled: window.animationEnabled
        }
        Behavior on y {
            NumberAnimation { duration: window.animationDuration; easing.type: Easing.InOutCubic; }
            enabled: window.animationEnabled
        }
        Behavior on width {
            NumberAnimation { duration: window.animationDuration; easing.type: Easing.InOutCubic; }
            enabled: window.animationEnabled
        }
        Behavior on height {
            NumberAnimation { duration: window.animationDuration; easing.type: Easing.InOutCubic; }
            enabled: window.animationEnabled
        }
    }
}
