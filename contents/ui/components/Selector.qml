// Forked from KZones (https://github.com/gerritdevriese/kzones), Selector.qml
// as of 0.9.3 (GPL-3.0). Used under the project's license; see NOTICE.
// Adaptations: the panel background, border, shadow and the reveal
// (window-position) state machine are handled by the owning PlasmaCore.Dialog
// (native theme background with system translucency and blur); this
// component is the grid of chosen layout cards (placed with Logic.cardOrigin,
// the same positions the hit test uses) with this project's dynamic-grid
// Indicators driven by the live KWin tile splits.
import QtQuick

import "../../code/main.js" as Logic

Item {
    id: selector

    // Panel metrics (this project's card layout).
    property int pad: 14
    property int gap: 10
    property int cardW: 130
    property int cardH: 70
    // The cards to show, how many per row, and the lit zone: a zone id on
    // the card at index highlightedLayout (-1: none).
    property var layouts: []
    property int cols: 1
    property int highlightedLayout: -1
    property string highlightedZone: ""
    // Size-aware zones: the zones the dragged window doesn't fit, dimmed
    // on every card (they are never hit).
    property var unfitZones: []
    property real hSplit: 0.5
    property real vSplit: 0.5
    // Extra asymmetric insets compensating the theme frame's shadow borders,
    // so the cards stay optically centered in the dialog window.
    property real extraTop: 0
    property real extraLeft: 0
    readonly property int rows: Math.ceil(selector.layouts.length / selector.cols)

    // Implicit size drives the owning Dialog's auto-sizing (the standard
    // plasmashell pattern), so the window is born at the panel's size. The
    // extra insets go on top/left to cancel the theme frame's heavier
    // bottom/right shadow borders.
    implicitWidth: Logic.gridWidth(selector.layouts, selector.cols, selector.cardW, selector.gap)
        + 2 * selector.pad + selector.extraLeft
    implicitHeight: selector.rows * selector.cardH + (selector.rows - 1) * selector.gap
        + 2 * selector.pad + selector.extraTop

    function cardOrigin(index) {
        return Logic.cardOrigin(layouts, index, cols, cardW, cardH, gap)
    }

    Repeater {
        model: selector.layouts

        Indicator {
            // Logic.cardOrigin is the one source of card positions: the hit
            // test (Logic.hitTestZones) uses it too, so they never disagree.
            readonly property var origin: selector.cardOrigin(index)

            x: selector.pad + selector.extraLeft + origin.x
            y: selector.pad + selector.extraTop + origin.y
            width: selector.cardW
            height: selector.cardH
            zones: modelData.zones
            // Lit only on the hovered card: the same zone on another card
            // stays dark.
            activeZone: index === selector.highlightedLayout
                ? modelData.zones.findIndex(function (z) { return z.id === selector.highlightedZone })
                : -1
            unfit: selector.unfitZones
            hs: selector.hSplit
            vs: selector.vSplit
        }
    }

    // The divider before a card set apart, half-way to the card before it.
    Rectangle {
        readonly property var origin: selector.cardOrigin(selector.layouts.length - 1)

        visible: Logic.dividerRoom(selector.layouts, selector.cols, selector.gap) > 0
        x: selector.pad + selector.extraLeft + origin.x - selector.gap - width
        y: selector.pad + selector.extraTop + origin.y
        width: Logic.DIVIDER_W
        height: selector.cardH
        color: colorHelper.getBorderColor(colorHelper.buttonColor)
    }

    ColorHelper {
        id: colorHelper
    }
}
