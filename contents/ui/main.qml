// KDE Snap Overlay: the popup, the zone overlay and the drag lifecycle.
// Adapts KZones' main.qml, Selector.qml and Zones.qml (panel styling, zone
// highlighting, the fullscreen overlay idea); see NOTICE. How this file is
// organised and the behaviour it promises: docs/architecture.md.
import QtQuick
import org.kde.kwin
import org.kde.plasma.core as PlasmaCore
import "../code/main.js" as Logic
import "components" as Components

PlasmaCore.Dialog {
    id: popup
    visible: false
    type: PlasmaCore.Dialog.OnScreenDisplay
    location: PlasmaCore.Types.Desktop
    // Default background hints: the Plasma theme's dialog background with
    // theme translucency and KWin blur-behind — the system shell look. (Do
    // not assign PlasmaCore.Types.NormalBackground explicitly: KWin's
    // trimmed org.kde.plasma.core module does not define that enum value.)
    flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint
    hideOnWindowDeactivate: false
    outputOnly: true
    // The Dialog sizes itself from the mainItem's implicit size (the
    // plasmashell pattern), so there is no manual setWidth/setHeight.
    // Reveal via window position (two-stage, KZones-style): retracted = fully
    // above the screen, peek = bottom sliver on-screen, expanded = resting
    // offset below the top edge (below any top panel). The Behavior animates
    // every transition and the fly-out is the retracted position plus a
    // delayed hide. Retracted and peek come from Logic.revealPositions: they
    // hang off the screen's real top edge, and where another monitor sits
    // above that edge the popup parks above every monitor and skips the
    // peek and the slide, which would otherwise be drawn on that monitor.
    x: screenArea.x + Math.floor((screenArea.width - width) / 2)
    y: retracted ? reveal.retracted
        : (fullZone ? screenArea.y + topGap : reveal.peek)
    Behavior on y {
        enabled: !popup.reveal.shared && !popup.placeInstantly
        NumberAnimation { duration: 150; easing.type: Easing.OutCubic }
    }

    // ---- Configuration ----
    // Bumped when KWin reconfigures (Options.configChanged, below). Every
    // setting reads through readSetting, which depends on it, so each
    // binding re-evaluates and a change made in the KWin Scripts dialog
    // applies without reloading the script (that dialog never tells KWin:
    // docs/kwin-notes.md).
    property int configRevision: 0
    function readSetting(key, fallback) {
        configRevision
        return KWin.readConfig(key, fallback)
    }
    // A selection names a card by its index among the shown cards, which a
    // reconfigure can change (cards turned on or off): drop it. (The drag
    // screen changing, which can re-wrap the cards, clears it in
    // retarget().) The next poll tick selects afresh. Only the selection:
    // the reveal stage stays, or a fully shown popup held up by its second
    // row below the band would slide to the peek and then retract.
    function onSettingsChanged() {
        configRevision++
        clearSelection()
    }
    readonly property int activationDistance: Logic.clampNumber(readSetting("activationDistance", 150), 150, 100, 400)
    // topGap is the popup's resting offset below the top edge. Clamped so
    // the whole card row (cardInsetTop + pad + cardH below the popup's top)
    // always lands inside the band.
    readonly property int topGap: Logic.clampNumber(readSetting("topGap", 25), 25, 0,
        Math.max(activationDistance - (cardInsetTop + pad + cardH), 0))
    // Cursor distance from the screen top below which the popup fully drops
    // (two-stage KZones-style reveal: peek sliver beyond this, full panel
    // within it). Defaults to KZones' trigger distance
    // (zoneSelectorTriggerDistance 1 -> 1*50+25 = 75px).
    readonly property int showDistance: Logic.clampNumber(readSetting("showDistance", 75), 75,
        topGap + 10, Math.max(activationDistance - 10, topGap + 10))
    // How far (px) the trigger band reaches beyond the popup on each side
    // (Logic.bandSpan), so the popup only wakes near itself and drags toward
    // the top corners (KWin's quarter-tiling) leave it alone, unless the
    // margin is so large that the band spans the screen.
    readonly property int activationMargin: Logic.clampNumber(readSetting("activationMargin", 60), 60, 0, 500)

    // ---- Overlay behavior (FancyZones' animation model) ----
    // Dwell time (ms) the cursor must rest on one zone before the fullscreen
    // overlay engages. The popup cards highlight instantly; only the big
    // screen overlay waits, so sweeping across the cards never pops it.
    // 0 = engage instantly (FancyZones' own behavior).
    readonly property int highlightDelay: Logic.clampNumber(readSetting("highlightDelay", 150), 150, 0, 500)
    // Fade-in duration (ms) of the overlay — FancyZones' FadeInDurationMillis
    // 200, a linear alpha ramp. This is the ONLY animation in the overlay:
    // upstream redraws zone switches instantly and hides instantly, and so
    // do we. 0 = instant.
    readonly property int overlayFadeIn: Logic.clampNumber(readSetting("overlayFadeIn", 200), 200, 0, 1000)
    // Alpha of the overlay's accent fill — FancyZones' highlightOpacity
    // (default 50). The border stays near-opaque; colors remain the live
    // Kirigami tokens.
    readonly property real highlightOpacity: Logic.clampNumber(readSetting("highlightOpacity", 50), 50, 5, 100) / 100
    // Journal diagnostics (grid source per drag/screen, overlay engage/
    // switch/map, skipped snaps), off by default. Read with:
    //   journalctl --user -b | grep kde-snap-overlay
    readonly property bool debugLog: readSetting("debugLog", false)

    // ---- Card / popup metrics (KZones indicator sizing) ----
    readonly property int cardW: 130
    readonly property int cardH: 70
    readonly property int gap: 10
    readonly property int pad: 14
    readonly property int popupH: cardH + 2 * pad
    // The layout cards to show (the settings' seven card positions, left to
    // right; the first three when every position is None) and their grid on
    // the drag screen: one row, or balanced rows when the screen is too narrow
    // (beside the cards: the padding, the theme frame and 10 px each side).
    readonly property var layouts: Logic.slotLayouts(Logic.SLOT_KEYS.map(
        function (key, i) { return readSetting(key, Logic.SLOT_DEFAULTS[i]) }))
    readonly property var grid: Logic.cardGrid(layouts.length, screenArea.width, cardW, gap,
        2 * pad + frameWidth + 20)
    // Visible sliver while the popup peeks (KZones showed 15px of panel).
    readonly property int peekHeight: Logic.clampNumber(readSetting("peekHeight", 15), 15, 10, popupH - 20)
    // Extra room above the edge for the retracted dialog: the theme shadow
    // (Breeze: about 10px below the frame) is painted outside the window.
    readonly property int shadowClearance: 40

    // ---- State ----
    // The drag screen's MaximizeArea (without panels): the band, the resting
    // popup, the overlay and the default-grid zones live in it.
    property rect screenArea: Qt.rect(0, 0, 1920, 1080)
    // The drag screen's full output geometry and the other outputs'
    // geometries: where the popup can hide (see revealPositions).
    property rect screenGeometry: Qt.rect(0, 0, 1920, 1080)
    property var otherScreens: []
    // True while the popup is placed without the slide: when it moves to
    // another screen (it would slide across the others), and when it first
    // maps (libplasma sizes a hidden dialog only on show, so the hidden
    // position jumps from a 0-height guess to the real one).
    property bool placeInstantly: false
    readonly property var reveal: Logic.revealPositions(screenGeometry, otherScreens,
        x, width, height, peekHeight, shadowClearance)
    property bool dragging: false
    // Cursor within showDistance of the screen top: the selector is fully
    // expanded; hovering the selector also keeps it expanded (KZones).
    property bool fullZone: false
    // Fly-out / fully-retracted state: the panel sits fully above the screen
    // edge (retracted position), inside the still-visible dialog.
    property bool retracted: true
    // Own static zone outline: the full-screen click-through overlay below
    // mirrors the native KWin outline look while a zone is hovered. Unlike
    // KWin's shared Outline — which the interactive-move code hides on every
    // motion step of the drag, tearing the visual's platform window down —
    // this is our window, so it stays up without churn while the cursor
    // moves. Screen-space rect of the highlighted zone; a plain binding, so
    // it only changes when the zone, the grid splits or the screen do.
    readonly property rect zoneOutlineRect: zoneRect(highlightedZone)

    // Theme dialog frames have asymmetric shadow borders (heavier at the
    // bottom/right). Compensate the content insets by half the difference
    // so the cards stay optically centered in the window. Guarded: falls
    // back to 0 if the margins property is not exposed on this build.
    readonly property real compensateTop: {
        try {
            return Math.max(0, (popup.margins.bottom - popup.margins.top) / 2)
        } catch (e) {
            return 0
        }
    }
    readonly property real compensateLeft: {
        try {
            return Math.max(0, (popup.margins.right - popup.margins.left) / 2)
        } catch (e) {
            return 0
        }
    }
    // The theme frame's left and right margins together: the dialog is the
    // Selector plus these. Guarded like the compensations above.
    readonly property real frameWidth: {
        try {
            return popup.margins.left + popup.margins.right
        } catch (e) {
            return 0
        }
    }
    // The card row's top below the dialog's top: the frame margin plus that
    // compensation (the Selector's extraTop), then the Selector's pad.
    readonly property real cardInsetTop: {
        try {
            return popup.margins.top + compensateTop
        } catch (e) {
            return compensateTop
        }
    }

    // Hovered zone id, "" when none, and the card it is on (index into
    // layouts, -1 when none): the same zone can be on several cards and
    // only the hovered card lights. The overlay, the dwell and the drop use
    // only the zone.
    property string highlightedZone: ""
    property int highlightedLayout: -1
    // Dwell-gated zone: the fullscreen overlay is engaged while it is set
    // (it then shows highlightedZone, so zone switches stay instant). Set
    // once the cursor has rested highlightDelay on one zone; cleared as soon
    // as it leaves the zones or the drag ends.
    property string overlayZone: ""
    // Zone the cursor is currently resting on, awaiting the dwell timer.
    property string dwellCandidate: ""
    // Zone chosen on drop and the dropped window, applied by commitTimer
    // once KWin has committed the drop.
    property string pendingZone: ""
    property var pendingWindow: null
    // Screen the popup was on at that drop: the snap goes there.
    property var pendingScreen: null
    // Set while a drop is being finished if KWin itself handled it (a
    // cancel restoring a tile or maximize, or KWin's own edge tiling), so
    // the popup never snaps on top of that.
    property bool dropHandled: false
    // Where the dragged window was when the drag started. A window back
    // there at the drop was cancelled with Escape or never moved.
    property point dragStartPos: Qt.point(0, 0)
    // Window being dragged right now; used to abort a stuck drag if it is
    // closed without ever finishing the move.
    property var dragWindow: null
    // Output the drag happens on; the tile tree is per-output/per-desktop.
    property var dragScreen: null

    // KWin's eight quick tiles for the drag's screen and desktop, keyed by
    // zone id (Logic.quickTilesOf), or null when no window there is
    // quick-tiled. Found at drag start; kept after the drop so the cards do
    // not jump back to the default grid during the fly-out.
    property var quickTiles: null

    // Current quick-tile grid splits (relative to the screen), read live
    // from KWin's own tiles. relativeGeometry notifies, so a split that
    // changes mid-drag (e.g. KWin resetting the grid when the dragged window
    // leaves its tile) updates the cards and the overlay at once. 0.5/0.5 is
    // the default grid — also what KWin resets to once nothing is
    // quick-tiled.
    readonly property real hSplit: tileEdge(quickTiles ? quickTiles.left : null, true)
    readonly property real vSplit: tileEdge(quickTiles ? quickTiles.top : null, false)

    onOverlayZoneChanged: {
        // Diagnostic only: upstream switches zones by redrawing the scene
        // instantly — there is no transition to trigger here.
        if (debugLog && overlayZone !== "" && zoneOverlay.engaged) {
            console.info("[kde-snap-overlay] overlay switch ->", overlayZone,
                "rect", JSON.stringify(zoneOutlineRect))
        }
    }

    // Right (horizontal) or bottom edge of a quick tile's relative geometry;
    // 0.5 when the tile is unavailable (none found, or destroyed with its
    // output).
    function tileEdge(tile, horizontal) {
        var g = tile ? tile.relativeGeometry : null
        if (!g) {
            return 0.5
        }
        return horizontal ? g.x + g.width : g.y + g.height
    }

    // The screen-space region a zone snaps to: the zone's own quick tile's
    // absoluteGeometry — exactly the rect KWin's quick tiling moves the
    // window to (quick tiles have no padding). Without quick tiles, the
    // default-grid math on the drag's screen. Zero rect for "" (no zone).
    // (Window.quickTileGeometry() is not scriptable: protected, not
    // Q_INVOKABLE.)
    function zoneRect(zoneId) {
        var tile = quickTiles ? quickTiles[zoneId] : null
        var g = tile ? tile.absoluteGeometry : null
        if (g && g.width > 0 && g.height > 0) {
            return Qt.rect(g.x, g.y, g.width, g.height)
        }
        var f = Logic.zoneRectFrac(zoneId, hSplit, vSplit)
        if (f.fw === 0 && f.fh === 0) {
            return Qt.rect(0, 0, 0, 0)
        }
        return Qt.rect(
            screenArea.x + screenArea.width * f.fx,
            screenArea.y + screenArea.height * f.fy,
            screenArea.width * f.fw,
            screenArea.height * f.fh)
    }

    // Find KWin's quick tiles for the drag's screen and current desktop.
    // Scripts cannot reach the quick-tile root directly (Workspace.rootTile()
    // is the custom-tiling root), so it is reached through any window that
    // is quick-tiled there: its tile's parent is the root holding all eight
    // tiles. Windows in a custom (Meta+T) layout are skipped. null when no
    // window qualifies.
    function findQuickTiles() {
        try {
            var wins = Workspace.stackingOrder
            var desktop = desktopFor(dragScreen)
            var desktopId = desktop ? desktop.id : null
            for (var i = 0; i < wins.length; i++) {
                var w = wins[i]
                if (!w || !w.normalWindow || !w.tile || (dragScreen && w.output !== dragScreen)) {
                    continue
                }
                // (w.desktops builds a new array on every read.)
                var desktops = desktopId !== null && !w.onAllDesktops ? w.desktops : null
                if (desktops) {
                    var onDesktop = false
                    for (var k = 0; k < desktops.length; k++) {
                        if (desktops[k].id === desktopId) {
                            onDesktop = true
                            break
                        }
                    }
                    if (!onDesktop) {
                        continue
                    }
                }
                var tiles = Logic.quickTilesOf(w.tile)
                if (tiles) {
                    return tiles
                }
            }
        } catch (e) {
            // Tile tree not reachable here: use the default grid.
        }
        return null
    }

    Component.onCompleted: startup()

    // Workspace signals are connected first, and every existing window is
    // hooked up on its own, so a surprise from one window (or an API
    // difference) can never leave the script deaf to new windows.
    // windowRemoved: a window closed mid-drag (before the move ever
    // finishes) must not leave the popup and poll stuck.
    function startup() {
        connectSignal(Workspace, "windowAdded", connectWindow)
        connectSignal(Workspace, "windowRemoved", onWindowRemoved)
        connectSignal(Workspace, "currentDesktopChanged", onDesktopChanged)
        var order = Workspace.stackingOrder
        for (var i = 0; i < order.length; i++) {
            connectWindow(order[i])
        }
        try {
            refreshScreenArea()
        } catch (e) {
            // Refreshed again at every drag start.
        }
    }

    // Connect a handler to obj's signal `name`; false (never a throw) if
    // the signal does not exist on this KWin build.
    function connectSignal(obj, name, handler) {
        try {
            if (obj && obj[name]) {
                obj[name].connect(handler)
                return true
            }
        } catch (e) {
            // Fall through.
        }
        return false
    }

    // Screen containing the given position, or null.
    function screenAt(pos) {
        var screens = Workspace.screens
        for (var i = 0; i < screens.length; i++) {
            var g = screens[i].geometry
            if (g && pos.x >= g.x && pos.x < g.x + g.width && pos.y >= g.y && pos.y < g.y + g.height) {
                return screens[i]
            }
        }
        return null
    }

    // Screen under the given position, falling back to the first screen.
    function screenForCursor(pos) {
        var screens = Workspace.screens
        return screenAt(pos) || (screens.length > 0 ? screens[0] : null)
    }

    // The virtual desktop a screen shows. With per-output desktops each
    // screen has its own; Workspace.currentDesktop is the *active* output's,
    // and activating the dragged window makes that the window's output,
    // which need not be the screen under the cursor. (Per-output desktops
    // and currentDesktopForScreen both arrived in Plasma 6.7.)
    function desktopFor(screen) {
        try {
            if (screen && Workspace.currentDesktopForScreen) {
                var desktop = Workspace.currentDesktopForScreen(screen)
                if (desktop) {
                    return desktop
                }
            }
        } catch (e) {
            // Fall through.
        }
        return Workspace.currentDesktop
    }

    // Target the screen under the cursor: its MaximizeArea, its geometry and
    // the other screens' (all can change with hotplug, rotation or scaling).
    // Called at startup and by retarget(), so the band, the popup and the
    // overlay always match the drag's current screen.
    function refreshScreenArea() {
        var screen = screenForCursor(Workspace.cursorPos)
        if (!screen) {
            return
        }
        var area = Workspace.clientArea(KWin.MaximizeArea, screen, desktopFor(screen))
        var others = []
        var screens = Workspace.screens
        for (var i = 0; i < screens.length; i++) {
            var o = screens[i].geometry
            if (screens[i] !== screen && o) {
                others.push(Qt.rect(o.x, o.y, o.width, o.height))
            }
        }
        var g = screen.geometry
        placeInstantly = true
        try {
            if (area.width > 0 && area.height > 0) {
                screenArea = Qt.rect(area.x, area.y, area.width, area.height)
            }
            screenGeometry = Qt.rect(g.x, g.y, g.width, g.height)
            otherScreens = others
        } finally {
            placeInstantly = false
        }
        dragScreen = screen
    }

    function connectWindow(window) {
        try {
            if (!window || !window.normalWindow) {
                return
            }
            // KWin tiles only resizable windows (Tile::manage) and skips the
            // others in its own edge tiling too: no popup for those (fixed
            // size dialogs, fullscreen windows).
            connectSignal(window, "interactiveMoveResizeStarted", function() {
                if (window.move && window.resizeable) {
                    onDragStarted(window)
                }
            })
            connectSignal(window, "interactiveMoveResizeFinished", function() {
                // Resize finishes and other windows' move ends must not
                // disturb an active drag or the idle state.
                if (dragWindow === window) {
                    onDrop()
                }
            })
            // KWin handles some drops itself, after the move has ended (move
            // is false) but before announcing the finish: a cancel (Escape)
            // restoring the window's tile or maximize state, KWin's own edge
            // tiling/maximize, or Shift custom tiling. The popup must not
            // snap on top of any of these. (Moving a tiled/maximized window
            // untiles/unmaximizes it with move still true, which is ignored.)
            // A cancel that only moves the window back is caught in onDrop.
            var handledByKWin = function() {
                if (dragging && dragWindow === window && !window.move) {
                    dropHandled = true
                }
            }
            connectSignal(window, "requestedTileChanged", handledByKWin)
            connectSignal(window, "maximizedAboutToChange", handledByKWin)
        } catch (e) {
            // This window simply gets no popup.
        }
    }

    function onDragStarted(window) {
        // KZones' activation: the dialog maps at grab time — long before
        // the cursor ever reaches the band — and the selector starts
        // fully retracted inside it.
        retracted = true
        hideTimer.stop()
        // A snap still pending from an earlier drop is stale now.
        clearPending()
        dragWindow = window
        dropHandled = false
        dragStartPos = Qt.point(window.x, window.y)
        // Zone state starts clean every drag; the screen area and KWin's
        // quick tiles are located for the screen under the cursor (the
        // tiles themselves are then read live: hSplit/vSplit/
        // zoneOutlineRect bind to them). A re-dragged snapped window is
        // still in its tile at this point, so it can serve as the way in.
        retarget()
        dragging = true
        // KZones' show(): visible at grab, so the first map after login
        // happens with seconds of slack instead of at the moment of
        // truth. The dialog starts retracted (fully above the screen),
        // placed there directly (see placeInstantly).
        placeInstantly = true
        visible = true
        placeInstantly = false
        pollTimer.start()
        onTick()
    }

    // (Re)target the drag at the screen under the cursor and the current
    // desktop: drag start, the cursor crossing to another monitor, or a
    // desktop switch mid-drag. Any selection belongs to the old target.
    function retarget() {
        clearZoneState()
        refreshScreenArea()
        quickTiles = findQuickTiles()
        if (debugLog) {
            console.info("[kde-snap-overlay] grid h=" + hSplit.toFixed(3),
                "v=" + vSplit.toFixed(3),
                "source=" + (quickTiles ? "quick-tiles" : "default"),
                "screen=" + (dragScreen ? dragScreen.name : "?"))
        }
    }

    // KWin reports a desktop switch once per output whose desktop changed
    // (all of them without per-output desktops). Only the drag screen's
    // matters: retargeting on another output's would blink the overlay off
    // and drop the selection for nothing.
    function onDesktopChanged(previous, current, output) {
        if (dragging && (!output || output === dragScreen)) {
            retarget()
        }
    }

    // KZones' isHovering pattern: cursor inside an item's global rect.
    function pointInRect(pos, rect) {
        return pos.x >= rect.x && pos.x <= rect.x + rect.width &&
            pos.y >= rect.y && pos.y <= rect.y + rect.height
    }

    // Drop every zone selection: card highlight, dwell and overlay.
    function clearSelection() {
        highlightedZone = ""
        highlightedLayout = -1
        dwellCandidate = ""
        dwellTimer.stop()
        overlayZone = ""
    }

    // The selection and the full reveal: for a new target (retarget), a
    // popup leaving the band and the end of the drag.
    function clearZoneState() {
        clearSelection()
        fullZone = false
    }

    function onTick() {
        if (!dragging) {
            return
        }
        // Watchdog: the move is over (or the window is gone) without its
        // finish ever arriving — end the drag without snapping rather than
        // leave the popup and poll running.
        if (!dragWindow || !dragWindow.move) {
            resetDrag(true)
            return
        }
        var pos = Workspace.cursorPos
        // Multi-monitor: follow the cursor to the screen it is on.
        var screen = screenAt(pos)
        if (screen && screen !== dragScreen) {
            retarget()
        }
        // The band reaches activationMargin beyond the popup on each side.
        // The dialog's width is 0 until libplasma first maps it; until then
        // the Selector plus the theme frame (what the dialog will be) stands
        // in.
        var band = Logic.bandSpan(screenArea.x, screenArea.width,
            Math.max(width, zoneSelector.implicitWidth + frameWidth), activationMargin)
        var nearTop =
            pos.y >= screenArea.y && pos.y <= screenArea.y + activationDistance &&
            pos.x >= band.left && pos.x <= band.right
        // A fully shown popup counts as band too (enlarged by the 6px leave
        // margin): with many cards on a narrow screen a second row lies
        // below activationDistance, and the popup must not retract under
        // the cursor that is reaching for it. Only once it is fully shown
        // (fullZone from the previous tick, read before it is reassigned
        // below): a peeking popup, or one on its way out, is no target and
        // must not be caught mid-slide. Never above the work area: a top
        // panel's strip is not band, whatever the popup's rect covers.
        var g = zoneSelector.mapToGlobal(Qt.point(0, 0))
        var hovering = pointInRect(pos, Qt.rect(g.x, g.y, zoneSelector.width, zoneSelector.height))
        var overPopup = fullZone && pos.y >= screenArea.y &&
            pointInRect(pos, Qt.rect(g.x - 6, g.y - 6, zoneSelector.width + 12, zoneSelector.height + 12))
        var inBand = overPopup || nearTop
        if (inBand) {
            // Back inside the band: reveal the selector again. The dialog
            // stays mapped for the whole drag (mapped at the grab, hidden
            // only once the drag ends), so this remap is only a safeguard;
            // it is safe, the window is sized from the mainItem's implicit
            // size.
            retracted = false
            if (!visible) {
                visible = true
            }
            // Two-stage KZones-style reveal: peek sliver in the outer band,
            // full drop within showDistance of the top. Hovering the selector
            // (panel + chrome) keeps it fully shown (the popup never slides
            // out from under the cursor), and so does its leave margin where
            // only the popup holds it up (outside nearTop: below the band or
            // beside it): sliding to the peek there would take the popup
            // away and retract it on the next tick. Inside nearTop the margin
            // peeks as always: a one-row popup with the default settings
            // lies wholly inside nearTop, so its reveal is unchanged.
            fullZone = hovering || (overPopup && !nearTop) || (pos.y - screenArea.y) < showDistance
            // Card-grid origin exactly as the Selector lays it out: its
            // insets are pad plus the shadow compensation on top/left, and
            // each card sits at Logic.cardOrigin (hit test and drawing).
            var ox = g.x + compensateLeft
            var oy = g.y + compensateTop
            // Selection is popup-area-only: only the cards highlight; the
            // panel padding and the rest of the screen stay inert, and
            // leaving the panel (it retracts to the peek sliver) clears the
            // zone, so a drop off the cards never snaps.
            var found = fullZone
                ? Logic.hitTestZones(layouts, grid.cols, pos.x, pos.y, ox, oy, cardW, cardH, gap, pad, hSplit, vSplit)
                : null
            var hit = found ? found.zone : ""
            var hitLayout = found ? found.layout : -1
            // Leave-margin hysteresis: a change — to another zone, the same
            // zone on another card, or to "" — only commits once the cursor
            // sits 6px clear of the current card zone's rect. The mini zone
            // targets inside the cards are small (a quadrant is ~65x35px)
            // and a resting hand trembles 1-2px; without the margin, edge
            // jitter on a single poll tick would flip the zone state, tear
            // down the overlay and re-arm the dwell. Entering from "" stays
            // instant; decisive moves commit within one tick. The margin is
            // well inside the panel padding and the gap between cards, so it
            // never holds a zone off-panel or over another card.
            if ((hit !== highlightedZone || hitLayout !== highlightedLayout) && highlightedZone !== "") {
                var r = Logic.zoneRectInPopup(layouts, highlightedLayout, highlightedZone, grid.cols,
                    ox, oy, cardW, cardH, gap, pad, hSplit, vSplit)
                var margin = 6
                if (pointInRect(pos, Qt.rect(r.x - margin, r.y - margin, r.width + 2 * margin, r.height + 2 * margin))) {
                    hit = highlightedZone
                    hitLayout = highlightedLayout
                }
            }
            if (hitLayout !== highlightedLayout) {
                highlightedLayout = hitLayout
            }
            if (hit !== highlightedZone) {
                highlightedZone = hit
            }
            // Dwell gating for the fullscreen overlay: track the candidate
            // zone and (re)arm the dwell timer only when it changes — the
            // cursor moving within one zone neither resets nor blocks the
            // dwell. highlightDelay 0 engages instantly (FancyZones).
            if (hit !== dwellCandidate) {
                dwellCandidate = hit
                if (hit === "") {
                    dwellTimer.stop()
                    overlayZone = ""
                } else if (highlightDelay <= 0) {
                    dwellTimer.stop()
                    overlayZone = hit
                } else {
                    dwellTimer.restart()
                }
            }
        } else {
            // Outside the band: fly the panel up off the top edge. The dialog
            // stays mapped, retracted, until the drag ends (resetDrag), so
            // the next reveal is only an animation (KZones' activation).
            clearZoneState()
            retracted = true
        }
    }

    // End the drag. flyOut=true: nothing was dropped on a layout (or the
    // watchdog ended a drag whose finish never came), so the panel flies away
    // the same way it dropped in, and the dialog hides once the animation
    // finishes. flyOut=false: hide instantly (a successful snap, or the
    // dragged window closed mid-drag).
    function resetDrag(flyOut) {
        dragging = false
        pollTimer.stop()
        dragWindow = null
        clearZoneState()
        retracted = true
        if (flyOut) {
            hideTimer.restart()
        } else {
            visible = false
        }
    }

    function onDrop() {
        var window = dragWindow
        // Never snap a drop KWin already handled (see connectWindow), nor a
        // window that ends where it started: KWin cancelled the move
        // (Escape puts it back) or it never moved (a press held until KWin
        // started the move, then released or cancelled in place).
        var unmoved = Math.abs(window.x - dragStartPos.x) < 1 && Math.abs(window.y - dragStartPos.y) < 1
        var chosen = dropHandled || unmoved ? "" : highlightedZone
        if (chosen === "" && highlightedZone !== "" && debugLog) {
            console.info("[kde-snap-overlay] drop cancelled, unmoved or handled by KWin, not snapping")
        }
        resetDrag(chosen === "")
        if (chosen !== "") {
            pendingZone = chosen
            pendingWindow = window
            pendingScreen = dragScreen
            // Delay so KWin has committed the drop before we snap the window.
            // restart(), not start(): start() is a no-op on a running timer,
            // which would fire a quick second drop early.
            commitTimer.restart()
        }
    }

    // Forget a snap waiting for commitTimer.
    function clearPending() {
        commitTimer.stop()
        pendingZone = ""
        pendingWindow = null
        pendingScreen = null
    }

    // A window going away: reset a drag it was the subject of (if its move
    // never finished), and forget a snap still pending for it.
    function onWindowRemoved(window) {
        if (window === pendingWindow) {
            clearPending()
        }
        if (dragging && window === dragWindow) {
            resetDrag(false)
        }
    }

    function onCommit() {
        var zone = pendingZone
        var window = pendingWindow
        var screen = pendingScreen
        clearPending()
        // A new drag started meanwhile: the intent is stale.
        if (dragging || !window) {
            return
        }
        var slot = Logic.zoneSlot(zone)
        if (slot === "" || !Workspace[slot]) {
            return
        }
        // KWin's quick-tile slots tile the *active* window
        // (Workspace::quickTileWindow), and a Meta+drag moves a window
        // without activating it. Activate the dropped window first, and
        // never tile a different window if that did not take.
        if (Workspace.activeWindow !== window) {
            Workspace.activeWindow = window
        }
        if (Workspace.activeWindow !== window) {
            if (debugLog) {
                console.info("[kde-snap-overlay] dropped window could not be activated, not snapping")
            }
            return
        }
        // KWin quick-tiles on the output under the window's centre
        // (Window::handleQuickTileShortcut), but the popup, and so the zone
        // preview the user dropped on, follows the cursor. A wide window
        // grabbed far off-centre can have its centre on another monitor.
        moveToScreen(window, screen)
        Workspace[slot]()
    }

    // Send a window whose centre is not on `screen` there (if that screen is
    // still connected). Window::sendToOutput keeps its relative position and
    // ends with finishInteractiveOutputChange, so with per-output desktops
    // the window also joins the desktop the new output shows, just as after
    // a drag across outputs.
    function moveToScreen(window, screen) {
        var g = window.frameGeometry
        if (!screen || !g || !Workspace.sendClientToScreen
            || Workspace.screens.indexOf(screen) < 0
            || screenAt(Qt.point(g.x + g.width / 2, g.y + g.height / 2)) === screen) {
            return
        }
        if (debugLog) {
            console.info("[kde-snap-overlay] window centre off the drop screen, sending it to", screen.name)
        }
        Workspace.sendClientToScreen(window, screen)
    }

    // Dialog's default property only accepts Items, so all UI and non-Item
    // children (Timers) live inside a plain Item (the KZones pattern), whose
    // implicit size the Dialog sizes itself from.
    Item {
        implicitWidth: zoneSelector.implicitWidth
        implicitHeight: zoneSelector.implicitHeight

        // KWin emits Options.configChanged on every reconfigure (its
        // reconfigure D-Bus call, a changed kwinrc). Lives in this Item:
        // the Dialog's default property takes only its one content Item.
        Connections {
            target: Options
            function onConfigChanged() { popup.onSettingsChanged() }
        }

        // KZones-style selector (forked from KZones' Selector.qml): the
        // chosen layout cards in their grid. The panel skin is this
        // Dialog's own theme background, and the reveal (resting offset /
        // peek sliver / retracted) is the Dialog's y Behavior above.
        Components.Selector {
            id: zoneSelector

            pad: popup.pad
            gap: popup.gap
            cardW: popup.cardW
            cardH: popup.cardH
            extraTop: popup.compensateTop
            extraLeft: popup.compensateLeft
            layouts: popup.layouts
            cols: popup.grid.cols
            highlightedLayout: popup.highlightedLayout
            highlightedZone: popup.highlightedZone
            hSplit: popup.hSplit
            vSplit: popup.vSplit
        }

        // Fullscreen, click-through overlay that mirrors the native KWin
        // outline while a zone is hovered. Unlike the shared Outline — which
        // KWin's own interactive-move code hides on every motion step of the
        // drag — this is our window: it stays up without churn while the
        // cursor moves, so the highlight reads as static. Position/size come
        // from zoneOutlineRect (KWin's own quick tile rect).
        PlasmaCore.Dialog {
            id: zoneOverlay
            // Engaged: the dwell-approved overlay should be on screen. The
            // dialog maps and hides directly on this binding — FancyZones'
            // model, where Show()/Hide() are plain window operations and
            // the only animation is the content's fade-in.
            readonly property bool engaged: popup.dragging && popup.visible
                && popup.overlayZone !== "" && popup.zoneOutlineRect.width > 0
            visible: engaged
            type: PlasmaCore.Dialog.OnScreenDisplay
            location: PlasmaCore.Types.Desktop
            backgroundHints: PlasmaCore.Types.NoBackground
            flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint | Qt.Popup
            hideOnWindowDeactivate: false
            outputOnly: true
            x: popup.screenArea.x
            y: popup.screenArea.y
            // Declared full-screen size properties, so the overlay window is
            // born at the full client area instead of being sized to its
            // first highlight.
            width: popup.screenArea.width
            height: popup.screenArea.height
            // Explicit resize whenever shown, never on the poll. The debug
            // line exposes the window's width BEFORE the imperative resize:
            // if the Dialog ever maps at a stale/auto-sized dimension and is
            // corrected a frame later, that shows up here as a blink whose
            // cause no animation code can explain.
            onVisibleChanged: {
                if (visible) {
                    if (popup.debugLog) {
                        console.info("[kde-snap-overlay] overlay map at",
                            zoneOverlay.width + "x" + zoneOverlay.height,
                            "-> resize to", popup.screenArea.width + "x" + popup.screenArea.height)
                    }
                    setWidth(popup.screenArea.width)
                    setHeight(popup.screenArea.height)
                }
            }

            // Full-size content host so the highlight always has a correctly
            // sized parent context. The explicit implicit size keeps the
            // Dialog's auto-sizing (from the mainItem) in agreement with the
            // declared window size, so mapping cannot thrash the dimensions.
            Item {
                implicitWidth: popup.screenArea.width
                implicitHeight: popup.screenArea.height
                width: zoneOverlay.width
                height: zoneOverlay.height

                // FancyZones' ONE animation: a linear alpha ramp over
                // overlayFadeIn on show (upstream FadeInDurationMillis 200).
                // The Behavior is gated on `engaged` so a disengage snaps the
                // alpha back to 0 immediately (upstream hides instantly) —
                // otherwise a re-engage during the invisible fade-out would
                // start mid-way and read as a blink.
                opacity: zoneOverlay.engaged ? 1 : 0
                Behavior on opacity {
                    enabled: zoneOverlay.engaged
                    NumberAnimation {
                        duration: popup.overlayFadeIn
                        easing.type: Easing.Linear
                    }
                }

                // Highlight, positioned by the zone geometry. No geometry
                // animation: FancyZones redraws zone switches by repainting
                // instantly, so the highlight is placed directly at its new
                // rect.
                Rectangle {
                    x: popup.zoneOutlineRect.x - popup.screenArea.x
                    y: popup.zoneOutlineRect.y - popup.screenArea.y
                    width: popup.zoneOutlineRect.width
                    height: popup.zoneOutlineRect.height
                    radius: 12
                    color: overlayHelper.overlayFill
                    border.color: overlayHelper.overlayBorder
                    border.width: 2
                }

                Components.ColorHelper {
                    id: overlayHelper
                    // FancyZones' highlightOpacity (default 50) on the fill.
                    fillAlpha: popup.highlightOpacity
                }
            }
        }

        Timer {
            id: pollTimer
            interval: 16
            repeat: true
            onTriggered: onTick()
        }

        Timer {
            id: commitTimer
            interval: 80
            onTriggered: onCommit()
        }

        // Dwell timer for the fullscreen overlay (FancyZones-style rest):
        // armed only when the candidate zone changes, so the cursor moving
        // within one zone neither resets nor blocks the dwell. The overlay
        // engages within the same beat (zoneOutlineRect is a binding).
        Timer {
            id: dwellTimer
            interval: popup.highlightDelay
            onTriggered: {
                if (dragging && dwellCandidate !== "") {
                    overlayZone = dwellCandidate
                    if (popup.debugLog) {
                        console.info("[kde-snap-overlay] overlay engage", overlayZone,
                            "rect", JSON.stringify(zoneOutlineRect))
                    }
                }
            }
        }

        // One-shot delay so the fly-out animation (the y Behavior easing the
        // panel above the screen) finishes before the dialog hides.
        Timer {
            id: hideTimer
            interval: 170
            onTriggered: {
                // retracted is already true whenever no drag is running.
                if (!dragging) {
                    visible = false
                }
            }
        }
    }
}
