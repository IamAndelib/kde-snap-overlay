// kde-snap-overlay outline: KWin's edge-tiling highlight, drawn like the zone overlay
/*
    SPDX-FileCopyrightText: 2014 Martin Gräßlin <mgraesslin@kde.org>
    SPDX-FileCopyrightText: 2017 Kai Uwe Broulik <kde@privat.broulik.de>
    SPDX-FileCopyrightText: 2026 IamAndelib

    SPDX-License-Identifier: GPL-2.0-only OR GPL-3.0-only OR LicenseRef-KDE-Accepted-GPL

    Derived from KWin's src/qml/outline/plasma/outline.qml (Plasma 6.8). The
    window, the outline bindings and the grow animation are KWin's; only the
    window flag Qt.ToolTip (below) and the drawn item differ: a Rectangle in
    the look of KDE Snap Overlay's zone overlay (keep the alphas in step with
    OVERLAY_FILL_ALPHA and OVERLAY_BORDER_ALPHA in contents/code/main.js; a
    test compares them).
    KWin loads this file at the first highlight of a session. Delete it to get
    KWin's default highlight back.
*/
import QtQuick
import QtQuick.Window as QuickWindow
import org.kde.kwin
import org.kde.kirigami as Kirigami

QuickWindow.Window {
    id: window

    readonly property int animationDuration: Kirigami.Units.longDuration
    property bool animationEnabled: false

    // Qt.ToolTip (ours): KWin then counts the window as a popup, as it does
    // the zone overlay, so Dim Inactive leaves it undimmed like the overlay;
    // unlike Qt.Popup it takes no input grab.
    flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint | Qt.ToolTip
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

    Rectangle {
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

        radius: 12
        color: Qt.alpha(Kirigami.Theme.highlightColor, 0.5)
        border.width: 2
        border.color: Qt.alpha(Kirigami.Theme.highlightColor, 0.85)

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
