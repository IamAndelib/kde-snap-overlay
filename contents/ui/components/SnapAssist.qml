// Snap Assist's windows: one per empty zone, lit with the zone overlay's
// look, the first (in reading order) holding a card for each window
// offered; and the copy that follows a dragged card. Created by main.qml's
// Loader only while an assist is open, so every window and thumbnail here
// goes when it ends.
//
// The zone windows take the mouse over their zone: a click there outside
// the cards is the assist's (dismissed), and under focus follows mouse the
// pointer crossing a zone is over this window, which never takes focus
// (KWin's internal windows don't), not over a window underneath. Every
// window here carries Qt.ToolTip, as the edge highlight (outline.qml)
// does: KWin then counts it as a popup, so Dim Inactive leaves the lit
// zones and cards undimmed like the zone overlay. Qt.ToolTip gives no
// popup grab (InternalWindow::hasPopupGrab excludes it; Qt.Popup alone
// would grab), and an internal window's layer is the overlay layer
// whatever its flags. A press on a card keeps the pointer on that window
// until the release (KWin's implicit grab), so a drag follows the global
// cursor and hit-tests the zones' rects.
//
// Picks and dismissals are emitted on the next event loop turn: main.qml
// may end the assist in response, destroying these windows, and no mouse
// handler of theirs may still be running then.
import QtQuick
import QtQuick.Templates as T
import org.kde.kwin as KWin
import org.kde.plasma.components as PlasmaComponents3

import "../../code/main.js" as Logic

Item {
    id: assist

    // The empty zones, [{id, rect, lit}] in reading order (global px
    // rects {x, y, width, height}): rect is the zone's quick tile, lit the
    // part shown and taking a drop (inset by Logic.ASSIST_ZONE_GAP, so lit
    // zones never touch each other or the work area's edges). The first
    // holds the cards.
    property var zones: []
    // The windows offered, one card each, in this order, and each one's
    // badges (one list of strings per window, same order).
    property var windows: []
    property var badges: []
    // Size-aware zones: for each window (same order), the empty zones it
    // doesn't fit. Its card is dimmed with a chip (Logic.UNFIT_CHIP) when
    // the zone holding the cards is one, a click there does nothing, and a
    // drag drops it only on a lit zone it fits.
    property var unfit: []
    // The window offered to swap places with the snapped one (null for
    // none): its card has the swap badge.
    property var partner: null

    // A card chose a zone for its window: a click (the zone holding the
    // cards) or a drop on an empty zone.
    signal picked(var window, string zoneId)
    // A click on an empty zone outside the cards.
    signal dismissed()

    // The card being dragged (its window, null when none), the cursor, the
    // empty zone under it ("" when none) and the copy's size; dragShown:
    // the copy shows the card (set after its size and place, cleared first).
    property var dragWindow: null
    property bool dragShown: false
    property point dragPos: Qt.point(0, 0)
    property string dragZone: ""
    property size dragSize: Qt.size(0, 0)

    readonly property string titlePrefix: Logic.ASSIST_TITLE_PREFIX

    function zoneById(id) {
        for (var i = 0; i < zones.length; i++) {
            if (zones[i].id === id) {
                return zones[i]
            }
        }
        return null
    }

    // The empty zone whose lit rect contains the global point (x, y) and
    // that `window` fits, "" when none: a drop in the gap between two lit
    // zones, or on one too small for the window, places nothing.
    function zoneAt(window, x, y) {
        for (var i = 0; i < zones.length; i++) {
            var r = zones[i].lit
            if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
                return fits(window, zones[i].id) ? zones[i].id : ""
            }
        }
        return ""
    }

    // Whether `window` fits the empty zone `zoneId` (size-aware zones).
    function fits(window, zoneId) {
        var i = windows.indexOf(window)
        return !(i >= 0 && unfit[i] && unfit[i].indexOf(zoneId) >= 0)
    }

    // The badges of an offered window ([] for none).
    function badgesOf(window) {
        var i = windows.indexOf(window)
        return i >= 0 && badges[i] ? badges[i] : []
    }

    function pick(window, zoneId) {
        Qt.callLater(function () { assist.picked(window, zoneId) })
    }

    function dismiss() {
        Qt.callLater(function () { assist.dismissed() })
    }

    // dragWindow gives the copy its size and place; dragShown, set last,
    // builds its card and thumbnail, which must see that real size, not
    // 1x1 (a thumbnail that size has no texture: Qt warns "No QSGTexture
    // provided"), and so never flashes at the idle size or place. A drag
    // starting raises the copy above the zone windows first. The size is
    // set as the copy shows: the card keeps its size while it is dragged
    // (new zones or windows drop the drag first), so a move builds nothing
    // but the cursor's place.
    function dragMove(window, width, height) {
        var c = KWin.Workspace.cursorPos
        if (!dragShown) {
            dragSize = Qt.size(Math.round(width * 0.6), Math.round(height * 0.6))
        }
        dragPos = c
        dragZone = zoneAt(window, c.x, c.y)
        dragWindow = window
        if (!dragShown) {
            raiseCopy()
            dragShown = true
        }
    }

    // The copy maps when the assist opens, and QML completes the windows
    // here in reverse order, so it is mapped before the zone windows (and
    // a zone lit again later maps after it): KWin stacks it under them.
    // Workspace.raiseWindow puts our own window on top again; it neither
    // activates anything nor changes the windows offered.
    function raiseCopy() {
        var order = KWin.Workspace.stackingOrder
        for (var i = order.length - 1; i >= 0; i--) {
            if (order[i] && order[i].caption === titlePrefix + "drag") {
                KWin.Workspace.raiseWindow(order[i])
                return
            }
        }
    }

    // No card dragged: the copy empties first, then shrinks back.
    function dragClear() {
        dragShown = false
        dragWindow = null
        dragZone = ""
    }

    // A drag ended: dropped on an empty zone, that window goes there;
    // anywhere else (or a cancel), the card simply stays.
    function dragEnd(window, canceled) {
        var c = KWin.Workspace.cursorPos
        var zone = canceled ? "" : zoneAt(window, c.x, c.y)
        dragClear()
        if (zone !== "") {
            pick(window, zone)
        }
    }

    // The zone windows follow the zone ids: a zone filled loses its window,
    // the others keep theirs (no unmap and remap of every highlight after
    // each placement).
    ListModel {
        id: zoneModel
    }

    function syncZones() {
        var ids = zones.map(function (z) { return z.id })
        for (var i = zoneModel.count - 1; i >= 0; i--) {
            if (ids.indexOf(zoneModel.get(i).zoneId) < 0) {
                zoneModel.remove(i)
            }
        }
        ids.forEach(function (id) {
            for (var j = 0; j < zoneModel.count; j++) {
                if (zoneModel.get(j).zoneId === id) {
                    return
                }
            }
            zoneModel.append({ zoneId: id })
        })
    }

    // main.qml assigns a list only when it changed. New zones can move the
    // cards to another zone window (the first empty zone holds them),
    // destroying the dragged card, whose release then never arrives: the
    // drag is dropped (its copy goes, nothing placed). A dragged card that
    // stays takes the drag up again at its next move, as after a list of
    // windows assigned again unchanged (a Repeater keeps its delegates for
    // an equal model).
    onZonesChanged: {
        syncZones()
        dragClear()
    }
    // A new list of windows rebuilds the cards, the dragged one included:
    // drop the drag too.
    onWindowsChanged: dragClear()
    Component.onCompleted: syncZones()

    Instantiator {
        model: zoneModel

        delegate: Window {
            id: zoneWindow

            property string zoneId: model.zoneId
            readonly property var zone: assist.zoneById(zoneId)
            readonly property bool holdsCards: assist.zones.length > 0 && assist.zones[0].id === zoneId

            title: assist.titlePrefix + zoneId
            flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint | Qt.ToolTip
            color: "transparent"
            // Not transient for the (usually hidden) popup dialog.
            transientParent: null
            x: zone ? zone.lit.x : 0
            y: zone ? zone.lit.y : 0
            width: zone ? Math.max(zone.lit.width, 1) : 1
            height: zone ? Math.max(zone.lit.height, 1) : 1
            visible: zone !== null

            // The zone overlay's look; stronger while a dragged card is over it.
            Rectangle {
                anchors.fill: parent
                radius: 12
                color: zoneColors.overlayFill
                border.color: zoneColors.overlayBorder
                border.width: 2
            }

            ColorHelper {
                id: zoneColors
                fillAlpha: assist.dragWindow !== null && assist.dragZone === zoneWindow.zoneId
                    ? Logic.OVERLAY_BORDER_ALPHA : Logic.OVERLAY_FILL_ALPHA
                borderAlpha: Logic.OVERLAY_BORDER_ALPHA
            }

            // A click on the zone, outside the cards (they sit above).
            MouseArea {
                anchors.fill: parent
                onClicked: assist.dismiss()
            }

            Loader {
                anchors.fill: parent
                active: zoneWindow.holdsCards

                sourceComponent: Item {
                    id: panel

                    readonly property var grid: Logic.assistCardGrid(assist.windows.length, width, height)
                    readonly property int gridW: grid.cols * grid.cardW + Math.max(grid.cols - 1, 0) * Logic.ASSIST_GAP
                    readonly property int gridH: grid.rows * grid.cardH + Math.max(grid.rows - 1, 0) * Logic.ASSIST_GAP

                    // Plasma's own scroll bar, in the zone's right padding
                    // (at least ASSIST_PADDING wide), so it never covers a
                    // card. It shows only when the cards don't all fit
                    // (Plasma's ScrollBar: AsNeeded and size < 1). It sits
                    // above the zone's MouseArea, so a press on it scrolls
                    // and doesn't dismiss the assist.
                    PlasmaComponents3.ScrollBar {
                        id: scrollBar
                        x: flick.x + flick.width + Math.round((Logic.ASSIST_PADDING - width) / 2)
                        y: flick.y
                        height: flick.height
                    }

                    // Centred in the zone; scrolls when the cards are at
                    // their minimum and still don't fit, with Plasma's
                    // scroll bar beside it to show that (and to drag).
                    Flickable {
                        id: flick
                        T.ScrollBar.vertical: scrollBar
                        x: Math.round((panel.width - width) / 2)
                        y: Math.round((panel.height - height) / 2)
                        width: panel.gridW
                        height: Math.min(panel.gridH, Math.max(panel.height - 2 * Logic.ASSIST_PADDING, 0))
                        contentWidth: panel.gridW
                        contentHeight: panel.gridH
                        interactive: panel.grid.scroll
                        clip: panel.grid.scroll

                        // Each card binds its own place in the grid, rather
                        // than a Grid placing it: a Grid lays out new cards
                        // only at its next polish, and until then they sit
                        // stacked where it starts. A new list of windows
                        // rebuilds every card, and when that happens on a
                        // timer (an arrival wait ending), the polish waits
                        // for the next frame: a click meanwhile landed on
                        // the last card, not on the one at the pointer
                        // (s_assist_click_on_rebuilt_cards).
                        Item {
                            width: panel.gridW
                            height: panel.gridH

                            Repeater {
                                model: assist.windows

                                AssistCard {
                                    required property var modelData
                                    required property int index

                                    readonly property int cols: Math.max(panel.grid.cols, 1)

                                    x: (index % cols) * (panel.grid.cardW + Logic.ASSIST_GAP)
                                    y: Math.floor(index / cols) * (panel.grid.cardH + Logic.ASSIST_GAP)
                                    width: panel.grid.cardW
                                    height: panel.grid.cardH
                                    window: modelData
                                    badges: assist.badges[index] || []
                                    swap: modelData === assist.partner
                                    note: assist.fits(modelData, zoneWindow.zoneId) ? "" : Logic.UNFIT_CHIP
                                    onChosen: {
                                        if (note === "") {
                                            assist.pick(modelData, zoneWindow.zoneId)
                                        }
                                    }
                                    onDragStarted: assist.dragMove(modelData, width, height)
                                    onDragMoved: assist.dragMove(modelData, width, height)
                                    onDragEnded: function (canceled) { assist.dragEnd(modelData, canceled) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // The copy following a dragged card: input-transparent, so the pointer
    // is never over it. Mapped for as long as the assist is open and never
    // hidden: KWin makes a window hidden and shown again a new one, and
    // Fading Popups fades each closed one out where it was (600 ms), so a
    // copy unmapped and mapped again during a drag would leave a trail.
    // With no card dragged it is empty, transparent and 1x1 in the corner
    // of the first lit zone; a drag only resizes, moves and fills it
    // (s_assist_drag_no_trail).
    Window {
        title: assist.titlePrefix + "drag"
        flags: Qt.WindowTransparentForInput | Qt.BypassWindowManagerHint | Qt.FramelessWindowHint | Qt.ToolTip
        color: "transparent"
        transientParent: null
        readonly property bool dragging: assist.dragWindow !== null
        readonly property var idle: assist.zones.length > 0 ? assist.zones[0].lit : null
        x: dragging ? Math.round(assist.dragPos.x - width / 2) : (idle ? idle.x : 0)
        y: dragging ? Math.round(assist.dragPos.y - height / 2) : (idle ? idle.y : 0)
        width: dragging ? Math.max(assist.dragSize.width, 1) : 1
        height: dragging ? Math.max(assist.dragSize.height, 1) : 1
        visible: true

        Loader {
            anchors.fill: parent
            active: assist.dragShown

            sourceComponent: AssistCard {
                window: assist.dragWindow
                badges: assist.badgesOf(assist.dragWindow)
                swap: assist.dragWindow !== null && assist.dragWindow === assist.partner
                note: assist.dragWindow !== null && assist.zones.length > 0
                    && !assist.fits(assist.dragWindow, assist.zones[0].id) ? Logic.UNFIT_CHIP : ""
                interactive: false
            }
        }
    }
}
