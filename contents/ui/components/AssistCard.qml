// One Snap Assist card: a window's live picture over its icon, its
// caption, badges for a window from elsewhere, and the swap badge (two
// arrows, ⇄) for the window offered to swap places. A card with a note
// (size-aware zones: Oversized) is dimmed, the note on a chip at the
// bottom of its picture; its owner ignores its click. A click picks it; a
// press moved past the drag threshold drags it instead (the owner,
// SnapAssist, follows the cursor and drops it).
// KWin's WindowThumbnail needs OpenGL compositing: without it nothing is
// drawn over the icon, so the card still shows the icon and the caption.
import QtQuick
import QtQuick.Shapes
import org.kde.kirigami as Kirigami
import org.kde.kwin as KWin

import "../../code/main.js" as Logic

Item {
    id: card

    // The KWin window this card offers.
    property var window: null
    // Where it comes from ("Minimized", the other screen's name, a desktop's name):
    // chips over the picture's top-left corner, wrapping left to right.
    property list<string> badges
    // The window offered to swap places with the snapped one: the swap
    // badge in the middle of the picture.
    property bool swap: false
    // Size-aware zones: "" or the chip saying it doesn't fit the zone
    // holding the cards; the card is dimmed then.
    property string note: ""
    // false for the drag copy: no mouse handling, no hover.
    property bool interactive: true
    // How far (px) a press must move before it becomes a drag.
    property int dragThreshold: 10

    // A click (press and release on the card without dragging).
    signal chosen()
    // A drag: started past the threshold, each move after that, and the
    // release (anywhere) or a cancel ending it.
    signal dragStarted()
    signal dragMoved()
    signal dragEnded(bool canceled)

    readonly property bool hovered: interactive && mouse.containsMouse

    Rectangle {
        anchors.fill: parent
        radius: 8
        color: card.hovered
            ? Kirigami.ColorUtils.tintWithAlpha(Kirigami.Theme.backgroundColor, Kirigami.Theme.hoverColor, 0.3)
            : Kirigami.Theme.backgroundColor
        border.width: card.hovered ? 2 : 1
        border.color: card.hovered ? Kirigami.Theme.highlightColor : colorHelper.getBorderColor(color)
    }

    // The picture area: the icon, large, with the live picture over it.
    Item {
        id: picture
        x: 8
        y: 8
        width: parent.width - 16
        height: parent.height - Logic.ASSIST_CAPTION_H - 8
        opacity: card.note !== "" ? 0.4 : 1

        Kirigami.Icon {
            anchors.centerIn: parent
            width: Math.min(64, picture.height * 0.6)
            height: width
            source: card.window ? card.window.icon : ""
        }

        KWin.WindowThumbnail {
            width: picture.width
            height: picture.height
            client: card.window
        }

        // The swap badge: on a round accent badge with the pills' border,
        // two arrows in its paired text colour, the upper one pointing
        // right and the lower one left. Theme bindings, like the pills, so
        // it follows the accent colour and colour scheme live.
        Rectangle {
            id: swapBadge

            readonly property real u: width / 12

            visible: card.swap
            anchors.centerIn: parent
            width: Math.round(Math.min(48, picture.height * 0.5))
            height: width
            radius: width / 2
            color: Kirigami.Theme.highlightColor
            border.width: 1
            border.color: colorHelper.getBorderColor(color)

            Shape {
                anchors.fill: parent
                preferredRendererType: Shape.CurveRenderer

                ShapePath {
                    strokeColor: Kirigami.Theme.highlightedTextColor
                    strokeWidth: Math.max(1.5, swapBadge.u * 0.9)
                    fillColor: "transparent"
                    capStyle: ShapePath.RoundCap
                    joinStyle: ShapePath.RoundJoin

                    // Upper arrow, pointing right.
                    startX: swapBadge.u * 3; startY: swapBadge.u * 4.5
                    PathLine { x: swapBadge.u * 9; y: swapBadge.u * 4.5 }
                    PathMove { x: swapBadge.u * 7; y: swapBadge.u * 2.5 }
                    PathLine { x: swapBadge.u * 9; y: swapBadge.u * 4.5 }
                    PathLine { x: swapBadge.u * 7; y: swapBadge.u * 6.5 }
                    // Lower arrow, pointing left.
                    PathMove { x: swapBadge.u * 9; y: swapBadge.u * 7.5 }
                    PathLine { x: swapBadge.u * 3; y: swapBadge.u * 7.5 }
                    PathMove { x: swapBadge.u * 5; y: swapBadge.u * 5.5 }
                    PathLine { x: swapBadge.u * 3; y: swapBadge.u * 7.5 }
                    PathLine { x: swapBadge.u * 5; y: swapBadge.u * 9.5 }
                }
            }
        }

        Flow {
            id: chips
            x: 6
            y: 6
            width: picture.width - 12
            spacing: 4

            Repeater {
                model: card.badges

                Rectangle {
                    id: chip
                    required property string modelData

                    // The accent colour with its paired text colour (as
                    // Plasma draws a selected item), so the pill stands out
                    // on any thumbnail and stays legible in any theme.
                    width: chipText.width + 14
                    height: chipText.implicitHeight + 6
                    radius: height / 2
                    color: Kirigami.Theme.highlightColor
                    border.width: 1
                    border.color: colorHelper.getBorderColor(color)

                    Text {
                        id: chipText
                        anchors.centerIn: parent
                        width: Math.min(implicitWidth, chips.width - 14)
                        text: chip.modelData
                        font.family: Kirigami.Theme.smallFont.family
                        font.pointSize: Kirigami.Theme.smallFont.pointSize
                        font.weight: Font.DemiBold
                        elide: Text.ElideRight
                        maximumLineCount: 1
                        color: Kirigami.Theme.highlightedTextColor
                    }
                }
            }
        }
    }

    // The note's chip, at full strength over the dimmed picture, in the
    // badges' style.
    Rectangle {
        id: noteChip
        visible: card.note !== ""
        anchors.horizontalCenter: picture.horizontalCenter
        anchors.bottom: picture.bottom
        anchors.bottomMargin: 6
        width: noteText.width + 14
        height: noteText.implicitHeight + 6
        radius: height / 2
        color: Kirigami.Theme.highlightColor
        border.width: 1
        border.color: colorHelper.getBorderColor(color)

        Text {
            id: noteText
            anchors.centerIn: parent
            width: Math.min(implicitWidth, picture.width - 26)
            text: card.note
            font.family: Kirigami.Theme.smallFont.family
            font.pointSize: Kirigami.Theme.smallFont.pointSize
            font.weight: Font.DemiBold
            elide: Text.ElideRight
            maximumLineCount: 1
            color: Kirigami.Theme.highlightedTextColor
        }
    }

    Text {
        x: 10
        y: parent.height - Logic.ASSIST_CAPTION_H
        opacity: card.note !== "" ? 0.6 : 1
        width: parent.width - 20
        height: Logic.ASSIST_CAPTION_H
        verticalAlignment: Text.AlignVCenter
        horizontalAlignment: Text.AlignHCenter
        text: card.window ? card.window.caption : ""
        elide: Text.ElideRight
        maximumLineCount: 1
        color: Kirigami.Theme.textColor
    }

    MouseArea {
        id: mouse

        property point pressPos: Qt.point(0, 0)
        property bool dragging: false

        anchors.fill: parent
        enabled: card.interactive
        hoverEnabled: true
        // A drag is the card's, even inside a scrolling panel.
        preventStealing: true

        onPressed: function (event) {
            pressPos = Qt.point(event.x, event.y)
            dragging = false
        }
        onPositionChanged: function (event) {
            if (!pressed) {
                return
            }
            if (!dragging && Math.abs(event.x - pressPos.x) + Math.abs(event.y - pressPos.y) >= card.dragThreshold) {
                dragging = true
                card.dragStarted()
            }
            if (dragging) {
                card.dragMoved()
            }
        }
        onReleased: function (event) {
            if (dragging) {
                dragging = false
                card.dragEnded(false)
            } else if (event.x >= 0 && event.y >= 0 && event.x < width && event.y < height) {
                card.chosen()
            }
        }
        onCanceled: {
            if (dragging) {
                dragging = false
                card.dragEnded(true)
            }
        }
    }

    ColorHelper {
        id: colorHelper
    }
}
