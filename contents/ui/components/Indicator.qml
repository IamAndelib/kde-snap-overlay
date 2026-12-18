// Ported from KZones (https://github.com/gerritdevriese/kzones), Indicator.qml
// as of 0.9.3 (GPL-3.0). Used under the project's license; see NOTICE.
// Modified: zone rectangles are resolved live from the current KWin tile-grid
// splits (hs/vs) via Logic.zoneFrac instead of static percentages, so the
// mini diagrams track the real split while KWin re-tiles windows. Cells are
// painted with Kirigami theme tokens — KWin's trimmed org.kde.plasma.core
// module does not export FrameSvgItem to scripts. The root is a plain Item
// (the upstream root is a transparent Rectangle that paints nothing).
// Size-aware zones: a zone the dragged window doesn't fit is drawn faded
// with a diagonal stroke (it can't be picked). A floating Meta+T tile has an
// outline in the panel's colour, so it reads as lying on top.
import QtQuick
import QtQuick.Shapes

import "../../code/main.js" as Logic

Item {
    id: indicator

    property int activeZone: -1
    property var zones: []
    // Ids of the zones drawn as unfit (size-aware zones).
    property var unfit: []
    property real hs: 0.5
    property real vs: 0.5

    // Sized by the Selector delegate (cardW/cardH).

    Repeater {
        model: zones

        Item {
            property var frac: Logic.zoneFrac(modelData, indicator.hs, indicator.vs)

            x: frac.fx * indicator.width
            y: frac.fy * indicator.height
            width: frac.fw * indicator.width
            height: frac.fh * indicator.height
            // Zones come topmost first (Logic.customLayoutOf).
            z: -index

            Rectangle {
                anchors.fill: parent
                visible: modelData.floating === true
                color: colorHelper.panelColor
                radius: cell.radius + cell.padding
            }

            Rectangle {
                id: cell
                property int padding: 2
                readonly property bool unfit: indicator.unfit.indexOf(modelData.id) >= 0

                anchors.fill: parent
                anchors.margins: padding
                opacity: unfit ? 0.35 : 1
                color: activeZone === index
                    ? colorHelper.accentColor
                    : colorHelper.buttonColor
                border.color: colorHelper.getBorderColor(color)
                border.width: 1
                radius: 5

                Behavior on color {
                    ColorAnimation {
                        duration: 150
                    }
                }

                // The stroke, corner to corner, in the border's colour.
                Shape {
                    anchors.fill: parent
                    visible: cell.unfit
                    preferredRendererType: Shape.CurveRenderer

                    ShapePath {
                        strokeColor: cell.border.color
                        strokeWidth: 1.5
                        fillColor: "transparent"
                        capStyle: ShapePath.RoundCap
                        startX: 4; startY: cell.height - 4
                        PathLine { x: cell.width - 4; y: 4 }
                    }
                }
            }
        }
    }

    ColorHelper {
        id: colorHelper
    }
}
