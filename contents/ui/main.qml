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
        var assistWasOn = snapAssist
        var trackedBefore = tracksSnaps
        configRevision++
        clearSelection()
        // Snap Assist turned off: close an open assist. Snap tracking
        // (tracksSnaps) turned off: forget a snap and the windows' zones
        // (kept only while it is on, onTileRequested).
        // Turned on: every window's zone at once, so the first tile change
        // is judged against it. Snap Assist still on: an open assist offers
        // what the scope and minimized settings cover now.
        if (!snapAssist) {
            endAssist("setting")
        }
        if (!tracksSnaps) {
            cancelSnap()
            lastQuickZones = ({})
            maximizedFromZones = ({})
        } else if (!trackedBefore) {
            rememberQuickZones()
        } else if (assistWasOn && snapAssist) {
            refreshAssist()
        }
        if (!remembersGroups) {
            groupMemory = []
        }
        // Snap groups turned off: every hookup goes. On: the quick-tiled
        // windows are hooked (syncGroupHook adds none twice).
        if (!snapGroups) {
            Object.keys(groupHooks).forEach(dropGroupHook)
            groupRaised = []
        } else {
            var order = Workspace.stackingOrder
            for (var i = 0; i < order.length; i++) {
                if (order[i] && order[i].normalWindow && !isAssistWindow(order[i])) {
                    syncGroupHook(order[i])
                }
            }
        }
    }
    // Off: the popup is never shown, so there is no card, zone or overlay to
    // drop on. Drags are still followed: one closes an open Snap Assist, and
    // KWin's own edge snap is told from an Escape cancel (onDrop).
    readonly property bool showPopup: readSetting("showPopup", true)
    readonly property int activationDistance: Logic.clampNumber(readSetting("activationDistance", 150), 150, 100, 400)
    // topGap is the popup's resting offset below the top edge: the setting,
    // clamped so the whole card row (cardInsetTop + pad + cardH below the
    // popup's top) always lands inside the band. cardSize leaves room for
    // the setting first, so only a card at its smallest clamps it.
    readonly property int topGapWanted: Logic.clampNumber(readSetting("topGap", 25), 25, 0, activationDistance)
    readonly property int topGap: Math.min(topGapWanted,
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
    // Journal diagnostics (grid source per drag/screen, overlay engage/
    // switch/map, skipped snaps), off by default. Read with:
    //   journalctl --user -b | grep kde-snap-overlay
    readonly property bool debugLog: readSetting("debugLog", false)
    // Snap Assist: after a snap, offer the other windows on this screen
    // for the remaining empty zones. Opt in, off by default.
    readonly property bool snapAssist: readSetting("snapAssist", false)
    readonly property int snapAssistScope: Logic.clampNumber(readSetting("snapAssistScope", 0), 0, 0, 3)
    readonly property bool snapAssistMinimized: readSetting("snapAssistMinimized", false)
    // Snap groups: a snapped window brought up brings up the windows
    // snapped beside it on that screen, raised behind it. Opt in, off by
    // default.
    readonly property bool snapGroups: readSetting("snapGroups", false)
    // Which windows were snapped together is remembered (rememberGroup).
    // Opt in, off by default: a group is then whatever is seen side by side
    // at that moment.
    readonly property bool snapGroupsRemember: readSetting("snapGroupsRemember", false)
    readonly property bool remembersGroups: snapGroups && snapGroupsRemember
    // Auto swap: a snapped window moved onto another of the same shape
    // trades places with it at once (Logic.swapPartner), Snap Assist on or
    // off. Opt in, off by default.
    readonly property bool autoSwap: readSetting("autoSwap", false)
    // Snap tracking (the windows' zones, telling snaps from moves) runs
    // while Snap Assist, auto swap or remembered snap groups use it, and not
    // at all otherwise.
    readonly property bool tracksSnaps: snapAssist || autoSwap || remembersGroups
    // Auto swap leaves the other window where it is when it doesn't fit
    // the zone left (Logic.fitsZone). Opt in, off by default.
    readonly property bool autoSwapFitCheck: readSetting("autoSwapFitCheck", false)
    // Size-aware zones: a dragged window's zones it can't fit are dimmed in
    // the popup and can't be picked, and a Snap Assist card doesn't place
    // its window in a zone it can't fit. Opt in, off by default.
    readonly property bool sizeAwareZones: readSetting("sizeAwareZones", false)
    // The user's own Meta+T layout as one more card (customLayout). Opt in,
    // off by default.
    readonly property bool customCard: readSetting("customCard", false)

    // ---- Card / popup metrics (KZones indicator sizing) ----
    // Every card has the shape of the drag screen's work area (portrait,
    // ultrawide, rotated: screenArea is read again at every retarget), as
    // tall as the band has room for below topGap.
    readonly property var cardSize: Logic.cardSize(screenArea.width, screenArea.height,
        activationDistance - (cardInsetTop + pad) - topGapWanted)
    readonly property int cardW: cardSize.width
    readonly property int cardH: cardSize.height
    readonly property int gap: 10
    readonly property int pad: 14
    // The layout cards to show (the settings' seven card positions, left to
    // right; the first three when every position is None) and their grid on
    // the drag screen: one row, or balanced rows when the screen is too narrow
    // (beside the cards: the padding, the theme frame, 10 px each side and
    // the divider of the Meta+T card, always the last one).
    readonly property var slotCards: Logic.slotLayouts(Logic.SLOT_KEYS.map(
        function (key, i) { return readSetting(key, Logic.SLOT_DEFAULTS[i]) }))
    readonly property var layouts: customLayout ? slotCards.concat([customLayout.card]) : slotCards
    readonly property var grid: Logic.cardGrid(layouts.length, screenArea.width, cardW, gap,
        2 * pad + frameWidth + 20 + (customLayout ? gap + Logic.DIVIDER_W : 0))
    // Visible sliver while the popup peeks (KZones showed 15px of panel).
    readonly property int peekHeight: Logic.clampNumber(readSetting("peekHeight", 15), 15, 10, 78)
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
    // The dialog's size with the cards as they are now (see fitPopup).
    readonly property int fittedW: Math.round(zoneSelector.implicitWidth + frameWidth)
    readonly property int fittedH: Math.round(zoneSelector.implicitHeight + frameHeight)
    // A popup about to grow (fitPopup) counts with its new size, so it never
    // hangs below its hidden spot or over a monitor above. Not while it has
    // no size yet: a move during the first show makes libplasma size the
    // cards from the empty window (DialogPrivate::slotWindowPositionChanged).
    readonly property int revealW: height > 0 ? Math.max(width, fittedW) : width
    readonly property int revealH: height > 0 ? Math.max(height, fittedH) : height
    readonly property var reveal: Logic.revealPositions(screenGeometry, otherScreens,
        screenArea.x + Math.floor((screenArea.width - revealW) / 2), revealW, revealH,
        peekHeight, shadowClearance)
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
    // The frames of the windows the dropped one goes behind (windowsInFront):
    // the preview leaves them uncovered.
    property var previewCovers: []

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
    readonly property real frameHeight: {
        try {
            return popup.margins.top + popup.margins.bottom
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
    // Size-aware zones: the dragged window's smallest frame
    // (Logic.minFrameSize, read as the drag starts) and the zones on the
    // drag screen it doesn't fit (worked out on every retarget): dimmed on
    // the cards, never hit. [] with the setting off.
    property var dragMinFrame: null
    property var unfitZones: []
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
    // Zone ids of the card that drop was on: the zones Snap Assist offers.
    property var pendingCardZones: []
    // The dropped window's tile when its drag started (the swap offer).
    property var pendingFromTile: null
    // The Meta+T tile dropped on, null for a quick-tile zone.
    property var pendingCustomTile: null
    // Set while a drop is being finished if KWin itself handled it (a
    // cancel restoring a tile or maximize, or KWin's own edge tiling), so
    // the popup never snaps on top of that.
    property bool dropHandled: false
    // Where the dragged window was when the drag started. A window back
    // there at the drop was cancelled with Escape or never moved.
    property point dragStartPos: Qt.point(0, 0)
    // Where the cursor was then, and whether the window was maximized and
    // is still to be let go (letGoMaximized).
    property point dragStartCursor: Qt.point(0, 0)
    property bool dragHeldMaximized: false
    // The window came off maximized during the drag, so a cancel maximizes
    // it again (dropHandled): its position has nothing to tell.
    property bool dragUnmaximized: false
    // Window being dragged right now; used to abort a stuck drag if it is
    // closed without ever finishing the move.
    property var dragWindow: null
    // Output the drag happens on; the tile tree is per-output/per-desktop.
    property var dragScreen: null

    // KWin's eight quick tiles for the drag's screen and desktop, keyed by
    // zone id (Logic.quickTilesOf), or null when no window there is
    // quick-tiled. Found at drag start; kept after the drop so the cards do
    // not jump back to the default grid during the fly-out, and let go once
    // the popup is hidden (hidePopup).
    property var quickTiles: null
    // The drag screen's and desktop's Meta+T layout as a card with KWin's
    // tiles (Logic.customLayoutOf), or null: setting off, or fewer than two
    // tiles. Read on every retarget, and kept in between: its shapes are a
    // copy, so the hidden popup follows nothing.
    property var customLayout: null

    // ---- Snap Assist state ----
    // Open while assistActive (its windows exist only then). The snapped
    // window, its monitor, that monitor's desktop and KWin's quick tiles
    // there (Logic.quickTilesOf); the empty zones in reading order, each
    // {id, rect, lit} with rect its quick tile's absoluteGeometry and lit
    // the part lit (Logic.insetZoneRect); the windows offered (in card
    // order, Logic.assistOrder) with each one's badges (Logic.assistBadges,
    // one list per window, same order), and those placed so far, in order.
    property bool assistActive: false
    // Escape closes the assist (a global shortcut held only meanwhile; see
    // releaseAssistEscape).
    property bool assistEscapeHeld: false
    property var assistScreen: null
    property var assistDesktop: null
    property var assistSnapped: null
    property var assistTiles: null
    property var assistEmpty: []
    property var assistWindows: []
    property var assistBadges: []
    // Size-aware zones: for each offered window (same order), the empty
    // zones it doesn't fit ([] each with the setting off).
    property var assistUnfit: []
    property var assistPlaced: []
    // The window an auto swap moved just before this assist opened (null for
    // none): it holds its zone like a placed one, but is none of the picks.
    property var assistSwapped: null
    // What the open assist was worked out from (recomputed after every
    // placement): the snapped window's zone, the snap source ("card" or
    // "kwin") with the dropped card's zones, and windows no longer offered
    // (refused by Tile.manage; a closed one is marked deleted).
    property string assistSnappedZone: ""
    property string assistSource: ""
    property var assistCardZones: []
    property var assistExcluded: []
    // The zone the snapped window left on this monitor and desktop ("" for
    // none), and the window offered to swap with it (null for none).
    property string assistFromZone: ""
    property var assistPartner: null
    // Set while the assist itself places a window (bringHere, Tile.manage,
    // sendBack), or an auto swap moves one (autoSwapInto): the tile changes
    // that causes are neither a snap nor the snapped window leaving its
    // tile, its own minimized, desktop and monitor changes are nothing to
    // work the assist out again for, and its raise brings up no group.
    property bool assistOwnTileChange: false
    // A window just placed, and its zone, until KWin has applied the tile
    // (on Wayland the geometry follows the client's ack): the zone stays
    // lit until then, so under focus follows mouse the pointer is never
    // left over the window behind it in between.
    property var assistArriving: null
    property string assistArrivingZone: ""
    // When it was placed (Date.now()): its wait is over 300 ms later even
    // if assistArriveTimer, which fires on the animation tick, has not run.
    property real assistArriveStart: 0
    // Under a hover focus policy: the top of the active window's layer when
    // the focus last moved, or when the assist opened (a dialog of that
    // window included); null once the active window is seen covered
    // (onWindowActivated, onActiveRestacked).
    property var assistFocusTop: null
    // The latest snap, waiting out assistTimer before the assist opens.
    property var snapWindow: null
    property string snapSource: ""
    property var snapCardZones: []
    property var snapFromTile: null
    // The window KWin's own edge tiling snapped at the drop being finished.
    property var kwinSnapWindow: null
    // The dragged window's tile when the drag started (KWin untiles it only
    // on the first step): a drop back into it is a cancel, not a snap.
    property var dragStartTile: null
    // Each quick-tiled window's quick zone and its tile ({zone, tile}), by
    // internalId, while snaps are tracked (tracksSnaps; a window not listed
    // has none): a tile change outside a drag is a snap only when it changes
    // the zone.
    property var lastQuickZones: ({})
    // The quick zone each window was maximized from, by internalId, while
    // it is maximized and until the app confirms the restore (only while snaps
    // are tracked, tracksSnaps): going back into it without a drag is a restore,
    // not a snap.
    property var maximizedFromZones: ({})
    // Windows KWin is announcing (onWindowAdded), until the next pass of
    // the event loop: tiled meanwhile, they were not snapped.
    property var windowsBeingAdded: []

    // ---- Snap groups state ----
    // While snapGroups is on, each quick-tiled window's stackingOrderChanged
    // hookup, by windowKey: {window, handler, lastIndex}, lastIndex being its
    // Window.stackingOrder when last seen (syncGroupHook). Empty while off.
    property var groupHooks: ({})
    // Hooked windows raised since the last group pass, waiting for it.
    property var groupRaised: []
    // Set while groupPass raises a group: those raises are its own.
    property bool groupRaising: false
    // The groups snapped side by side (Logic's SnapGroup), the newest first,
    // windows by windowKey (rememberGroup). Which one a window is in now:
    // Logic.groupsNow. A window makes one at most, but one on several desktops
    // one for each tile tree (KWin gives it a tile per desktop, Tile::manage);
    // one whose maker has left stays while it alone holds its others together
    // (Logic.pruneGroups). Empty while remembersGroups is off.
    property var groupMemory: []
    property int groupCount: 0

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

    // The screen-space region a zone snaps to. A Meta+T tile's: the tile
    // less its padding. Otherwise the zone's own quick tile's
    // absoluteGeometry — exactly the rect KWin's quick tiling moves the
    // window to (quick tiles have no padding). Without quick tiles, the
    // default-grid math on the drag's screen. Zero rect for "" (no zone).
    // (Window.quickTileGeometry() is not scriptable: protected, not
    // Q_INVOKABLE.)
    function zoneRect(zoneId) {
        var custom = customLayout ? customLayout.tiles[zoneId] : null
        if (custom) {
            var w = Logic.tileWindowRect(custom)
            return w ? Qt.rect(w.x, w.y, w.width, w.height) : Qt.rect(0, 0, 0, 0)
        }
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
            for (var i = 0; i < wins.length; i++) {
                var w = wins[i]
                if (!w || !w.normalWindow || !w.tile || (dragScreen && w.output !== dragScreen)) {
                    continue
                }
                if (desktop && !isOnDesktop(w, desktop)) {
                    continue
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

    // The Meta+T layout KWin has for the drag's screen and desktop
    // (Workspace.rootTile arrived in Plasma 6.4).
    function findCustomLayout() {
        try {
            if (customCard && dragScreen) {
                return Logic.customLayoutOf(Workspace.rootTile(dragScreen, desktopFor(dragScreen)), cardW, cardH)
            }
        } catch (e) {
            // Tile tree not reachable here: no card.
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
        connectSignal(Workspace, "windowAdded", onWindowAdded)
        connectSignal(Workspace, "windowRemoved", onWindowRemoved)
        connectSignal(Workspace, "currentDesktopChanged", onDesktopChanged)
        // Snap Assist ends on a focus change to a window it did not place
        // and on any monitor change.
        connectSignal(Workspace, "windowActivated", onWindowActivated)
        connectSignal(Workspace, "screensChanged", function() {
            endAssist("screens")
        })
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

    // KWin announces a new window (windowAdded) after placing and
    // activating it (Workspace::addWaylandWindow). Until the next pass of the
    // event loop it is "being added": another script putting it into its
    // tile meanwhile (Window Geometry Restore reopening an app, in its own
    // windowAdded handler, before or after ours as the scripts' load order
    // has it) is no snap. A key press can't come in between.
    function onWindowAdded(window) {
        windowsBeingAdded.push(window)
        Qt.callLater(windowsAdded)
        connectWindow(window)
    }

    function windowsAdded() {
        var added = windowsBeingAdded
        windowsBeingAdded = []
        if (remembersGroups) {
            added.forEach(rejoinGroup)
        }
    }

    function connectWindow(window) {
        try {
            // Snap groups: a window KWin maps without activating it goes
            // under the active window, which lifts that one's index just
            // before KWin announces the new window (Workspace::
            // addWaylandWindow, docs/kwin-notes.md). No raise: what that
            // burst noted is dropped, before the deferred pass.
            if (groupRaised.length > 0) {
                groupRaised = []
            }
            if (assistActive && window) {
                keepOnAssistDesktop(window)
            }
            // Snap Assist's own windows (internal, Window::pid -1, and titled
            // so) are never dragged, tiled or offered: none of the hooks
            // below would ever act for them, and an assist adds one per lit
            // zone plus the drag copy.
            if (!window || !window.normalWindow || isAssistWindow(window)) {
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
                    // KWin's own edge tiling put it in a quick tile: a snap
                    // for Snap Assist (onDrop tells it from a cancel).
                    kwinSnapWindow = quickZoneOf(window) !== "" ? window : null
                }
            }
            // Snap tracking: keyboard snaps and the snapped window leaving
            // its tile. The window's zone is remembered from the start.
            if (tracksSnaps) {
                rememberQuickZone(window)
            }
            connectSignal(window, "requestedTileChanged", function() {
                handledByKWin()
                syncGroupHook(window)
                onTileRequested(window)
            })
            connectSignal(window, "maximizedAboutToChange", function(mode) {
                handledByKWin()
                if (dragging && dragWindow === window && window.move) {
                    dragUnmaximized = mode === 0
                }
                onMaximizeRequested(window, mode)
            })
            connectSignal(window, "maximizedChanged", function() {
                onMaximizeConfirmed(window)
            })
            // Snap Assist: any window being minimized or leaving the desktop
            // or monitor while it is open (an offered one leaves the cards,
            // KWin's Tile.manage would still tile a minimized one, hidden;
            // a placed one or one holding a zone empties it): worked out
            // again. Not for the assist's own moves while it places a window.
            // The snapped window minimized (KWin keeps it in its tile, hidden)
            // or moved off the assist's desktop (not on all of them) ends the
            // assist, nothing activated.
            var assistChanged = function() {
                if (assistActive && !assistOwnTileChange && window === assistSnapped) {
                    if (window.minimized) {
                        endAssist("snapped minimized")
                    } else if (assistDesktop && !isOnDesktop(window, assistDesktop)) {
                        endAssist("snapped desktop")
                    }
                    return
                }
                if (assistActive && !assistOwnTileChange) {
                    refreshAssist()
                }
            }
            connectSignal(window, "minimizedChanged", assistChanged)
            connectSignal(window, "desktopsChanged", assistChanged)
            connectSignal(window, "outputChanged", assistChanged)
            // Snap groups: a quick-tiled window is watched while the
            // setting is on, from now on and as it tiles or floats (the
            // requestedTileChanged handler above). Last, after its other
            // hookups.
            syncGroupHook(window)
            // A window opening during the assist without taking the focus
            // (that would end it) is offered if the scope covers it.
            if (assistActive) {
                refreshAssist()
            }
        } catch (e) {
            // This window simply gets no popup.
        }
    }

    // One of Snap Assist's own windows: an internal window (KWin's
    // InternalWindow keeps Window::pid's -1; a client's is its process)
    // titled with the assist's prefix.
    function isAssistWindow(window) {
        return window.pid === -1 && String(window.caption).indexOf(Logic.ASSIST_TITLE_PREFIX) === 0
    }

    // Snap Assist's own windows (the lit zones, the drag copy) go on the
    // assist's desktop only, as KWin adds each one (Workspace.windowAdded,
    // emitted at its first frame, before KWin composites it). KWin puts every
    // internal window on all desktops (InternalWindow's constructor), and
    // Overview draws each window on a desktop in that desktop's thumbnail, so
    // the assist showed on every desktop there. They take no focus either way
    // (InternalWindow::wantsInput is false: FocusChain::update leaves them
    // out). The copy follows a dragged card onto another monitor, whose
    // desktop (per-output desktops) may be another: KWin draws a window only
    // on a desktop its output shows (WindowItem::computeVisibility), so it
    // goes on that one meanwhile. See docs/kwin-notes.md.
    function keepOnAssistDesktop(window) {
        if (!assistDesktop || !isAssistWindow(window)) {
            return
        }
        // The drag copy is keep-above. A drag starting raises it over the
        // zone windows, and KWin's Slide Back slides the windows a raised
        // window overlaps away and back (the cards' zone jumped), but it
        // skips keep-above windows (SlideBackEffect::isWindowUsable). An
        // internal window stays in the overlay layer either way, so the
        // raise is still needed (docs/kwin-notes.md).
        if (window.caption === Logic.ASSIST_TITLE_PREFIX + "drag") {
            window.keepAbove = true
        }
        var follow = function() {
            if (assistActive) {
                var screen = window.output
                window.desktops = [screen && screen !== assistScreen ? desktopFor(screen) : assistDesktop]
            }
        }
        follow()
        connectSignal(window, "outputChanged", follow)
    }

    function onDragStarted(window) {
        // KZones' activation: the dialog maps at grab time — long before
        // the cursor ever reaches the band — and the selector starts
        // fully retracted inside it.
        retracted = true
        hideTimer.stop()
        // A snap still pending from an earlier drop is stale now.
        clearPending()
        // So is a Snap Assist open or waiting to open.
        cancelSnap()
        endAssist("drag")
        kwinSnapWindow = null
        dragStartTile = window.tile
        dragWindow = window
        dropHandled = false
        dragStartPos = Qt.point(window.x, window.y)
        dragStartCursor = Qt.point(Workspace.cursorPos.x, Workspace.cursorPos.y)
        dragHeldMaximized = !!window.maximizeMode
        dragUnmaximized = false
        // Read while the window still has its size (KWin untiles it on the
        // first step): the decoration is frame minus client.
        dragMinFrame = sizeAwareZones ? Logic.minFrameSize(window) : null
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
        visible = showPopup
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
        customLayout = findCustomLayout()
        var minFrame = dragMinFrame
        var zones = Logic.ZONE_IDS.concat(customLayout ? Object.keys(customLayout.tiles) : [])
        unfitZones = minFrame ? Logic.unfitZones(minFrame, zones.map(function (id) {
            return { id: id, rect: zoneRect(id) }
        })) : []
        if (debugLog && unfitZones.length > 0) {
            console.info("[kde-snap-overlay] zones too small", unfitZones.join(","),
                "min=" + Math.round(minFrame.width) + "x" + Math.round(minFrame.height))
        }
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
        // Snap Assist ends on a desktop switch on its monitor.
        if (assistActive && (!output || output === assistScreen)) {
            endAssist("desktop")
        } else if (assistActive && output && snapAssistScope >= 2) {
            // Another output's switch changes which windows these scopes
            // cover there (each screen's current desktop): offer them anew.
            refreshAssist()
        }
        // A snap waiting there gives way too: just before announcing the
        // switch, KWin moves each window shown there into its tile of the
        // new desktop (none, for a window on all desktops tiled on another),
        // which looks like a keyboard snap.
        if (snapWindow && (!output || output === snapWindow.output)) {
            cancelSnap()
        }
    }

    // KZones' isHovering pattern: cursor inside an item's global rect
    // (edges included). Plain numbers, so the 16 ms poll builds no rect.
    function pointInRect(pos, x, y, width, height) {
        return pos.x >= x && pos.x <= x + width &&
            pos.y >= y && pos.y <= y + height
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

    // Keep the mapped dialog the size of its cards, which change with the
    // drag screen (their shape, their rows) and the settings. libplasma only
    // sizes it to the Selector when it is first shown: after that,
    // Dialog::resizeEvent has written the window's size into the Selector,
    // which then no longer follows its implicit size. Last in the tick, and
    // again on the next ones until it took: QWindow's setters send the whole
    // geometry as Qt last knew it, and Qt learns a new size only with the
    // next event, so any setter in between sends the old size back (hence
    // also one dimension at a time).
    function fitPopup() {
        if (!visible || width <= 0) {
            return
        }
        if (width !== fittedW) {
            width = fittedW
        } else if (height !== fittedH) {
            height = fittedH
        }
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
        var g = zoneSelector.mapToGlobal(0, 0)
        var hovering = pointInRect(pos, g.x, g.y, zoneSelector.width, zoneSelector.height)
        var overPopup = fullZone && pos.y >= screenArea.y &&
            pointInRect(pos, g.x - 6, g.y - 6, zoneSelector.width + 12, zoneSelector.height + 12)
        var inBand = showPopup && (overPopup || nearTop)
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
                ? Logic.hitTestZones(layouts, grid.cols, pos.x, pos.y, ox, oy, cardW, cardH, gap, pad, hSplit, vSplit,
                    unfitZones)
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
            // never holds a zone off-panel or over another card. Well inside
            // the zone itself, another hit is a floating tile lying on top:
            // that one commits at once. A floating tile beside the lit one
            // (two in a stack show strips of 10 px or so) takes 2px.
            if ((hit !== highlightedZone || hitLayout !== highlightedLayout) && highlightedZone !== "") {
                var r = Logic.zoneRectInPopup(layouts, highlightedLayout, highlightedZone, grid.cols,
                    ox, oy, cardW, cardH, gap, pad, hSplit, vSplit)
                var floating = customLayout !== null && customLayout.card.zones.some(function (z) {
                    return z.id === hit && z.floating
                })
                var margin = floating ? 2 : 6
                if (pointInRect(pos, r.x - margin, r.y - margin, r.width + 2 * margin, r.height + 2 * margin)
                        && !pointInRect(pos, r.x + 1, r.y + 1, r.width - 2, r.height - 2)) {
                    hit = highlightedZone
                    hitLayout = highlightedLayout
                }
            }
            if (hitLayout !== highlightedLayout) {
                highlightedLayout = hitLayout
            }
            if (hit !== highlightedZone) {
                previewCovers = windowsInFront(hit, dragWindow).map(function (w) {
                    var g = w.frameGeometry
                    return { x: g.x, y: g.y, width: g.width, height: g.height }
                })
                highlightedZone = hit
            }
            if (dragHeldMaximized && highlightedZone !== "") {
                letGoMaximized(pos)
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
        fitPopup()
    }

    // KWin holds a dragged maximized window in place until the drag has gone
    // about 1/16 of the screen (Workspace::adjustWindowPosition), and the
    // popup's nearest cards are closer than that. Dropped there it has not
    // moved, and an Escape cancel looks exactly the same (KWin has nothing to
    // restore, so it signals nothing). Once the cursor has travelled to a
    // card, take the window off maximized as KWin would a little further on:
    // a cancel then maximizes it again, which is seen (dropHandled). Asked
    // once a drag (a window rule may refuse), and never for a press held
    // still, which is no drag.
    function letGoMaximized(pos) {
        if (Math.abs(pos.x - dragStartCursor.x) < 10 && Math.abs(pos.y - dragStartCursor.y) < 10) {
            return
        }
        dragHeldMaximized = false
        dragWindow.setMaximize(false, false)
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
        dragMinFrame = null
        unfitZones = []
        clearZoneState()
        retracted = true
        if (flyOut) {
            hideTimer.restart()
        } else {
            hidePopup()
        }
    }

    // Unmap the popup and stop following KWin's tiles: their splits move
    // with every resize of a tiled window, and would redraw the hidden cards.
    function hidePopup() {
        visible = false
        quickTiles = null
    }

    function onDrop() {
        var window = dragWindow
        // Never snap a drop KWin already handled (see connectWindow), nor a
        // window that ends where it started: KWin cancelled the move
        // (Escape puts it back) or it never moved (a press held until KWin
        // started the move, then released or cancelled in place). One that
        // came off maximized is no such window: its cancel is dropHandled.
        var unmoved = !dragUnmaximized && Math.abs(window.x - dragStartPos.x) < 1 && Math.abs(window.y - dragStartPos.y) < 1
        var chosen = dropHandled || unmoved ? "" : highlightedZone
        // The card the zone was chosen on (cleared with the drag below), and
        // the Meta+T tile, if it is one.
        var chosenCard = chosen !== "" ? layouts[highlightedLayout] : null
        var customTile = chosen !== "" && customLayout && customLayout.tiles[chosen] || null
        if (chosen === "" && highlightedZone !== "" && debugLog) {
            console.info("[kde-snap-overlay] drop cancelled, unmoved or handled by KWin, not snapping")
        }
        resetDrag(chosen === "")
        if (chosen !== "") {
            pendingZone = chosen
            pendingWindow = window
            pendingScreen = dragScreen
            pendingCardZones = chosenCard ? chosenCard.zones.map(function (z) { return z.id }) : []
            pendingFromTile = dragStartTile
            pendingCustomTile = customTile
            // Delay so KWin has committed the drop before we snap the window.
            // restart(), not start(): start() is a no-op on a running timer,
            // which would fire a quick second drop early.
            commitTimer.restart()
        }
        // KWin's own edge tiling snapped the window: Snap Assist. A cancel
        // restoring the window's tile also requests a quick tile, the one
        // the drag started in (Window::finishInteractiveMoveResize); its
        // position cannot tell, as it follows the client's ack of the size
        // change. The tile is requested synchronously: a drop into the tile
        // the drag started from is no snap (nor is a re-snap there).
        var kwinSnapped = kwinSnapWindow
        var startTile = dragStartTile
        kwinSnapWindow = null
        dragStartTile = null
        if (kwinSnapped === window && window.tile !== startTile && quickZoneOf(window) !== "") {
            onSnap(window, "kwin", [], startTile)
        } else if (kwinSnapped === window && remembersGroups && screenArea
                && tileScreen(window) === dragScreen && Logic.atSideEdge(Workspace.cursorPos.x, screenArea)) {
            // Dropped at the edge into the tile it came from: for its snap
            // group it is snapped anew, beside what is seen there now.
            rememberGroup(window, dragScreen, [])
        }
    }

    // Forget a snap waiting for commitTimer.
    function clearPending() {
        commitTimer.stop()
        pendingZone = ""
        pendingWindow = null
        pendingScreen = null
        pendingCardZones = []
        pendingFromTile = null
        pendingCustomTile = null
    }

    // A window going away: reset a drag it was the subject of (if its move
    // never finished), and forget a snap still pending for it. Snap Assist:
    // the snapped window closing ends it, an offered one leaves the cards,
    // any other one may leave a zone empty again.
    function onWindowRemoved(window) {
        if (window === pendingWindow) {
            clearPending()
        }
        if (dragging && window === dragWindow) {
            resetDrag(false)
        }
        try {
            delete lastQuickZones[windowKey(window)]
            delete maximizedFromZones[windowKey(window)]
            forgetGroups(windowKey(window))
            dropGroupHook(windowKey(window))
        } catch (e) {
            // Nothing remembered for it.
        }
        if (window === snapWindow) {
            cancelSnap()
        }
        if (assistActive) {
            if (window === assistSnapped) {
                endAssist("snapped")
            } else {
                // Its card goes now, whatever else it was (a placed window
                // that left its zone is offered too), even while a
                // placement's arrival wait holds the refresh: no card may
                // outlive its window (a Repeater building a card for a
                // destroyed window crashes KWin, docs/kwin-notes.md). Still
                // in Workspace.stackingOrder until its close animation ends,
                // it is never offered again: KWin has marked it deleted.
                var card = assistWindows.indexOf(window)
                if (card >= 0) {
                    assistBadges = assistBadges.filter(function (b, i) { return i !== card })
                    assistUnfit = assistUnfit.filter(function (u, i) { return i !== card })
                    assistWindows = assistWindows.filter(function (w) { return w !== window })
                }
                var placed = assistPlaced.indexOf(window) >= 0
                if (placed) {
                    assistPlaced = assistPlaced.filter(function (w) { return w !== window })
                }
                if (window === assistSwapped) {
                    assistSwapped = null
                }
                if (window === assistArriving) {
                    onAssistArrival(true)
                } else if (card >= 0 || placed || (window.normalWindow && !isAssistWindow(window))) {
                    // A zone it held is empty again, and a window it covered
                    // shows (KWin's tiles dropped it already). Not the
                    // assist's own windows: a zone window goes while a
                    // refresh assigns the zones.
                    refreshAssist()
                }
            }
        }
        logSizes("removed")
    }

    // debugLog: how much the script remembers per window (lastQuickZones,
    // kept for each quick-tiled window while snaps are tracked) and for the
    // open assist, next to how many windows KWin has: none may outgrow that
    // (groupMemory can, by a group or so: see there)
    // (the test bed's endurance run, tests/kwin/stress.py --endurance,
    // reads it). Logged when a window goes away and when an assist ends.
    function logSizes(reason) {
        if (debugLog) {
            console.info("[kde-snap-overlay] sizes", reason, "windows=" + Workspace.stackingOrder.length,
                "lastQuickZones=" + Object.keys(lastQuickZones).length,
                "maximizedFromZones=" + Object.keys(maximizedFromZones).length,
                "groupHooks=" + Object.keys(groupHooks).length,
                "groupMemory=" + groupMemory.length, "assistWindows=" + assistWindows.length,
                "assistBadges=" + assistBadges.length,
                "assistPlaced=" + assistPlaced.length, "assistExcluded=" + assistExcluded.length,
                "assistEmpty=" + assistEmpty.length)
        }
    }

    function onCommit() {
        var zone = pendingZone
        var window = pendingWindow
        var screen = pendingScreen
        var cardZones = pendingCardZones
        var fromTile = pendingFromTile
        var customTile = pendingCustomTile
        clearPending()
        // A new drag started meanwhile: the intent is stale.
        if (dragging || !window) {
            return
        }
        var slot = Logic.zoneSlot(zone)
        // A Meta+T tile deleted since the drop has lost its methods.
        if (customTile ? !customTile.manage : slot === "" || !Workspace[slot]) {
            return
        }
        // Read before the activation raises the window over them.
        var front = windowsInFront(zone, window)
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
        if (customTile) {
            // No quick tile: Snap Assist, auto swap and snap groups stay out.
            // Tiles have no front and back in KWin: the windows in front
            // come up over this one, which keeps the focus.
            if (tileWindow(customTile, window)) {
                front.forEach(function (w) { Workspace.raiseWindow(w) })
            }
            return
        }
        Workspace[slot]()
        // Snap Assist, for the zones of the card dropped on, once the slot
        // has quick-tiled the window. (The slot's tile change already counted
        // as a keyboard snap; this, the latest, replaces it.)
        if (quickZoneOf(window) !== "") {
            onSnap(window, "card", cardZones, fromTile)
        }
    }

    // The windows `window`, dropped on zone `id`, goes behind, lowest first:
    // those in the Meta+T tiles in front of that one (Logic.tilesInFront)
    // that can be seen now. None for a quick tile, nor if nothing of the
    // zone would show behind them: a drop never hides the window.
    function windowsInFront(id, window) {
        var front = []
        if (!customLayout || !customLayout.tiles[id] || !Workspace.raiseWindow) {
            return front
        }
        var desktop = desktopFor(dragScreen)
        // Bottom to top, less what can't be seen. An internal window (pid -1,
        // see isAssistWindow) hides none: the preview itself fills the screen.
        var seen = []
        var order = Workspace.stackingOrder
        for (var i = 0; i < order.length; i++) {
            var w = order[i]
            if (w && w !== window && w.normalWindow && w.pid !== -1 && !w.minimized && !w.deleted
                    && isOnDesktop(w, desktop)) {
                seen.push(w)
            }
        }
        seen = seen.filter(function (w, i) {
            return Logic.uncoveredParts(w.frameGeometry,
                seen.slice(i + 1).map(function (above) { return above.frameGeometry })).length > 0
        })
        Logic.tilesInFront(customLayout, id).forEach(function (tile) {
            front = front.concat(seen.filter(function (w) { return w.tile === tile }))
        })
        var shows = Logic.uncoveredParts(zoneRect(id), front.map(function (w) { return w.frameGeometry }))
        return shows.length > 0 ? front : []
    }

    // Put a window in one of KWin's tiles; true if KWin tiled it. A tile can
    // still list a window that has left its desktop (setDesktops has no tile
    // code), and Tile::manage returns at once for a window its tile lists,
    // tiling nothing: that stale listing goes first. Tile::manage also lists
    // a window a rule keeps maximized and returns true, but
    // Window::requestTile then tiles nothing: refused, without the listing.
    // `window.tile` is the requested tile, set at once; maximizeMode follows
    // the client's ack, so it can't tell. See docs/kwin-notes.md.
    function tileWindow(tile, window) {
        if (window.tile !== tile && tile.windows.indexOf(window) >= 0) {
            tile.unmanage(window)
        }
        if (!tile.manage(window)) {
            return false
        }
        if (window.tile !== tile) {
            tile.unmanage(window)
            return false
        }
        return true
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

    // ---- Snap Assist ----
    // After a snap into a KWin quick tile, the empty zones of that monitor
    // are offered to the other windows there (see the Snap Assist contract
    // in docs/architecture.md). The decisions are Logic's; this
    // part follows the snaps and KWin's tiles. Placing uses Tile.manage,
    // which neither activates nor raises; nothing is activated until the
    // assist ends by filling up, then the last window placed.

    // The key lastQuickZones remembers a window by.
    function windowKey(window) {
        return String(window.internalId)
    }

    // Remember a window's quick zone now; one with none needs no entry
    // (onTileRequested reads a missing one as "").
    function rememberQuickZone(window) {
        var zone = quickZoneOf(window)
        if (zone !== "") {
            lastQuickZones[windowKey(window)] = { zone: zone, tile: window.tile }
        } else {
            delete lastQuickZones[windowKey(window)]
        }
        return zone
    }

    // Snap tracking turned on: the zone of every window, as remembering them
    // all along would have it. A zone is told by its tile's edges
    // (Logic.quickZoneFor), so a split moved since changes none. Not a
    // closing window's: it keeps its tile (docs/kwin-notes.md), and its
    // windowRemoved, which would forget it, has passed.
    function rememberQuickZones() {
        lastQuickZones = ({})
        var order = Workspace.stackingOrder
        for (var i = 0; i < order.length; i++) {
            if (order[i] && order[i].normalWindow && !order[i].deleted) {
                rememberQuickZone(order[i])
            }
        }
    }

    // The quick zone a window's requested tile is ("" for none, or a custom
    // Meta+T tile).
    function quickZoneOf(window) {
        try {
            var tile = window ? window.tile : null
            if (!Logic.quickTilesOf(tile)) {
                return ""
            }
            var g = tile.relativeGeometry
            return g ? Logic.quickZoneFor(g.x, g.y, g.width, g.height) : ""
        } catch (e) {
            return ""
        }
    }

    // The zone `tile` is in a tile tree's quick tiles (Logic.quickTilesOf):
    // "" for none, or for a tile of another monitor or desktop.
    function zoneOfTile(tiles, tile) {
        return (tiles && tile && Logic.ZONE_IDS.find(function (id) { return tiles[id] === tile })) || ""
    }

    // The monitor a quick-tiled window's tile tree covers (its root is that
    // monitor's work area): on Wayland a window sent on to a monitor of
    // another size changes `output` only once the client has acked, which a
    // slow app may not have done by now (docs/kwin-notes.md). null for none.
    function tileScreen(window) {
        var root = window.tile && window.tile.parent ? window.tile.parent.absoluteGeometry : null
        return root ? screenAt(Qt.point(root.x + root.width / 2, root.y + root.height / 2)) : null
    }

    // Whether a window is shown on a desktop.
    function isOnDesktop(window, desktop) {
        if (window.onAllDesktops) {
            return true
        }
        var desktops = window.desktops
        for (var i = 0; desktops && i < desktops.length; i++) {
            if (desktops[i] === desktop || (desktop && desktops[i] && desktops[i].id === desktop.id)) {
                return true
            }
        }
        return false
    }

    // A window's requested tile changed (Window::requestTile, synchronous).
    // Outside a drag, a change of its quick zone is a snap (Meta+arrow, or
    // a repeat sending it on to the next monitor); keeping the zone is a
    // move (Meta+Shift+arrow, KWin re-homing windows). The assist's own
    // placements (and an auto swap's) are neither a snap nor the snapped
    // window leaving. With no snap tracking (tracksSnaps) none of this
    // applies (turning them off forgets a snap and the zones): it returns
    // at once.
    function onTileRequested(window) {
        if (!tracksSnaps) {
            return
        }
        var last = lastQuickZones[windowKey(window)]
        var previous = last ? last.zone : ""
        var zone = rememberQuickZone(window)
        // Back in the very tile it was maximized from (same monitor and
        // desktop), not just a zone of the same name.
        var from = maximizedFromZones[windowKey(window)]
        var maximizedFrom = from && window.tile === from.tile ? from.zone : ""
        if (zone !== "") {
            delete maximizedFromZones[windowKey(window)]
        }
        if (assistOwnTileChange) {
            return
        }
        if (assistActive && window === assistSnapped && window.tile !== assistTiles[assistSnappedZone]) {
            endAssist("snapped")
        } else if (assistActive) {
            // Another window entering or leaving a tile (its app maximized
            // it, a script tiled it): the zones are worked out again.
            refreshAssist()
        }
        var opening = windowsBeingAdded.indexOf(window) >= 0
        if (!dragging && !opening && Logic.isKeyboardSnap(previous, zone, maximizedFrom)) {
            onSnap(window, "kwin", [], last ? last.tile : null)
        } else if (!dragging && zone !== "" && zone !== previous && debugLog) {
            console.info("[kde-snap-overlay] " + (opening ? "tiled as it opened"
                : "back in the zone it was maximized from") + ", not a snap")
        }
    }

    // A maximize (any mode) of a window in a quick tile: KWin announces it
    // while the window still has its tile, then drops the tile
    // (XdgToplevelWindow::maximize, docs/kwin-notes.md). Its tile and zone
    // are kept, so another script putting it back there on restore is no
    // snap. A change between maximize modes (no tile by then) keeps them.
    // The restore itself (mode 0) coming from KWin tiling the window
    // (Meta+arrow, a drag into a tile: Tile::manage lists the window in the
    // tile, then Window::requestTile unmaximizes it) is the user's snap, so
    // the kept tile goes: Meta+arrow back into it opens the assist as ever.
    function onMaximizeRequested(window, mode) {
        if (!tracksSnaps) {
            return
        }
        var key = windowKey(window)
        if (mode === 0) {
            var from = maximizedFromZones[key]
            if (from && tileLists(from.tile, window)) {
                delete maximizedFromZones[key]
            }
            return
        }
        var zone = quickZoneOf(window)
        if (zone !== "") {
            maximizedFromZones[key] = { zone: zone, tile: window.tile }
        }
    }

    // Whether KWin's `tile` lists `window` (Tile.windows); false for a tile
    // gone with its monitor.
    function tileLists(tile, window) {
        try {
            var listed = tile ? tile.windows : null
            for (var i = 0; listed && i < listed.length; i++) {
                if (listed[i] === window) {
                    return true
                }
            }
        } catch (e) {
        }
        return false
    }

    // The app confirmed a maximize change. Restored: the tile is forgotten,
    // so a later Meta+arrow back there is a snap again. Only after the
    // event loop's next pass, and only if it is still restored: a script
    // putting it back on restore does so then (Qt.callLater from
    // maximizedAboutToChange(0), queued before this), and an X11 window
    // confirms within the maximize call itself (X11Window::maximize), also
    // in a change between maximize modes, which restores on the way.
    function onMaximizeConfirmed(window) {
        if (!window.maximizeMode && maximizedFromZones[windowKey(window)]) {
            Qt.callLater(function () {
                if (!window.maximizeMode) {
                    delete maximizedFromZones[windowKey(window)]
                }
            })
        }
    }

    // A snap into a quick tile ("card": dropped on the popup, with the
    // card's zone ids; "kwin": KWin's edge tiling or the keyboard), from
    // `fromTile`, the tile the window was in before (null for none). The
    // new assist opens once KWin has applied the tile (assistTimer), for
    // the latest snap only; an open assist gives way then (openAssist), so
    // a snap cancelled meanwhile (KWin re-tiling on a desktop switch, see
    // onDesktopChanged) leaves it alone.
    function onSnap(window, source, cardZones, fromTile) {
        if (!tracksSnaps || !window) {
            return
        }
        snapWindow = window
        snapSource = source
        snapCardZones = cardZones || []
        snapFromTile = fromTile || null
        assistTimer.restart()
    }

    // Forget a snap waiting for assistTimer.
    function cancelSnap() {
        assistTimer.stop()
        snapWindow = null
        snapSource = ""
        snapCardZones = []
        snapFromTile = null
    }

    // The quick-tiled windows of a tile tree other than `snapped`, on
    // `desktop` and not minimized, each with the zone of its own tile, else
    // the first tile listing it (defensive: KWin lists a window in one tile
    // per desktop at most, Tile::manage, see docs/kwin-notes.md); in
    // stacking order (`order`, Workspace.stackingOrder) from the top, any
    // not in the stack below them. For Logic.topLayer and Logic.swapPartner.
    function tiledAround(tiles, snapped, desktop, order) {
        var held = []
        var heldZones = []
        for (var i = 0; i < Logic.ZONE_IDS.length; i++) {
            var id = Logic.ZONE_IDS[i]
            var listed = tiles[id] ? tiles[id].windows : null
            for (var k = 0; listed && k < listed.length; k++) {
                var w = listed[k]
                if (!w || w === snapped || held.indexOf(w) >= 0 || w.minimized || !isOnDesktop(w, desktop)) {
                    continue
                }
                held.push(w)
                heldZones.push(zoneOfTile(tiles, w.tile) || id)
            }
        }
        var tiled = []
        for (var s = order.length - 1; s >= 0; s--) {
            var at = held.indexOf(order[s])
            if (at >= 0) {
                tiled.push({ window: held[at], zone: heldZones[at] })
                held[at] = null
            }
        }
        for (var r = 0; r < held.length; r++) {
            if (held[r]) {
                tiled.push({ window: held[r], zone: heldZones[r] })
            }
        }
        return tiled
    }

    // The empty zones ({id, rect: the tile's, lit: what the assist lights},
    // reading order), the windows to offer for them (Logic.assistOrder) and
    // each one's badges (where it comes from, Logic.assistBadges), from
    // KWin's quick tiles now. Only the visible top layer occupies its zone
    // (Logic.topLayer): the snapped window, then each quick-tiled window on
    // the desktop and not minimized that no window above it overlaps and no
    // maximized one hides (Logic.uncoveredTiled). A
    // covered window is offered like any other, and so is one in a tile that
    // is no zone of the card dropped on; one seen in a quarter of the half
    // holding the cards comes first (Logic.sittersFirst). A snap from `fromZone` (""
    // for none) puts that zone and the window to swap first
    // (Logic.swapPartner, Logic.swapFirst; `partner`, else null). `swapped`:
    // the window an auto swap just moved (assistSwapped), else null.
    function assistOffer(tiles, snapped, snappedZone, source, cardZones, screen, desktop, fromZone, swapped) {
        var order = Workspace.stackingOrder
        var placed = assistPlaced.concat(swapped ? [swapped] : [])
        var tiled = tiledInSight(tiles, snapped, screen, desktop, placed)
        var layer = Logic.topLayer(snappedZone, tiled, cardZones, placed)
        var occupiedZones = layer.zones
        var occupiedWindows = [snapped].concat(layer.windows)
        var offered = []
        var ctx = { output: screen, desktop: desktop, snapped: snapped, occupied: occupiedWindows,
            scope: snapAssistScope, includeMinimized: snapAssistMinimized, desktopOf: desktopFor,
            screens: Workspace.screens }
        for (var n = order.length - 1; n >= 0; n--) {
            if (assistExcluded.indexOf(order[n]) < 0 && Logic.isAssistCandidate(order[n], ctx)) {
                offered.push(order[n])
            }
        }
        // As for autoSwapInto: a swap needs `fromZone` really empty, whatever
        // card X was dropped on.
        var seen = Logic.topLayer(snappedZone, tiled)
        var partner = fromZone ? Logic.swapPartner(fromZone, snappedZone, tiled, seen.zones) : null
        var swap = Logic.swapFirst(Logic.assistZones(source, snappedZone, cardZones, occupiedZones),
            Logic.assistOrder(offered, ctx), fromZone, partner)
        var zones = swap.zones
        // By the zone holding the cards. Never ahead of a swap's partner: that
        // zone is then `fromZone`, which nothing seen sits in.
        var windows = Logic.sittersFirst(swap.windows, zones[0], tiled, seen.windows)
        var empty = []
        for (var j = 0; j < zones.length; j++) {
            var g = tiles[zones[j]] ? tiles[zones[j]].absoluteGeometry : null
            if (g && g.width > 0 && g.height > 0) {
                var rect = { x: g.x, y: g.y, width: g.width, height: g.height }
                // What is lit (and takes a drop): the tile inset by
                // ASSIST_ZONE_GAP inside the quick-tile root, the work area.
                var root = tiles[zones[j]].parent ? tiles[zones[j]].parent.absoluteGeometry : null
                var area = root ? { x: root.x, y: root.y, width: root.width, height: root.height } : rect
                empty.push({ id: zones[j], rect: rect, lit: Logic.insetZoneRect(rect, area, Logic.ASSIST_ZONE_GAP) })
            }
        }
        var badges = windows.map(function (w) { return Logic.assistBadges(w, ctx) })
        var unfit = windows.map(function (w) {
            return sizeAwareZones ? Logic.unfitZones(Logic.minFrameSize(w), empty) : []
        })
        return { empty: empty, windows: windows, badges: badges, unfit: unfit, partner: swap.partner }
    }

    // debugLog: the empty zones an offer lights, the first holding the
    // cards, then the cards it shows, in order, each [caption, badges].
    function logOffer(offer) {
        if (debugLog) {
            console.info("[kde-snap-overlay] assist zones", offer.empty.map(function (z) { return z.id }).join(","))
            console.info("[kde-snap-overlay] assist offer", JSON.stringify(offer.windows.map(function (w, i) {
                return [w.caption, offer.badges[i]]
            })))
            if (offer.unfit.some(function (u) { return u.length > 0 })) {
                console.info("[kde-snap-overlay] assist unfit", JSON.stringify(offer.windows.map(function (w, i) {
                    return [w.caption, offer.unfit[i]]
                })))
            }
        }
    }

    // assistTimer ran out: for the latest snap, if no drag runs and the
    // window is still in that quick tile, first an auto swap (the setting
    // on and a partner, autoSwapInto), then the assist (Snap Assist on, an
    // empty zone and a window to offer), with no swap offer after an auto
    // swap. The zone it came from counts only in the same tile tree
    // (monitor and desktop).
    function openAssist() {
        var window = snapWindow
        var source = snapSource
        var cardZones = snapCardZones
        var fromTile = snapFromTile
        cancelSnap()
        if (!tracksSnaps || dragging || !window) {
            return
        }
        try {
            var zone = quickZoneOf(window)
            var tiles = zone !== "" ? Logic.quickTilesOf(window.tile) : null
            var screen = (tiles && tileScreen(window)) || window.output
            var desktop = desktopFor(screen)
            if (!tiles || tiles[zone] !== window.tile || window.minimized
                || (desktop && !isOnDesktop(window, desktop))) {
                if (debugLog) {
                    console.info("[kde-snap-overlay] assist skipped, the window left its quick tile, was minimized or left the desktop")
                }
                return
            }
            endAssist("snap")
            assistExcluded = []
            var fromZone = fromTile !== window.tile ? zoneOfTile(tiles, fromTile) : ""
            var swapped = autoSwap && fromZone !== "" ? autoSwapInto(window, tiles, zone, fromZone, desktop) : null
            if (swapped) {
                fromZone = ""
            }
            rememberGroup(window, screen, swapped ? [swapped] : [])
            if (!snapAssist) {
                return
            }
            var offer = assistOffer(tiles, window, zone, source, cardZones, screen, desktop, fromZone, swapped)
            if (offer.empty.length === 0 || offer.windows.length === 0) {
                if (debugLog) {
                    console.info("[kde-snap-overlay] assist skipped,", offer.empty.length, "empty zones,",
                        offer.windows.length, "windows to offer")
                }
                return
            }
            assistScreen = screen
            assistDesktop = desktop
            assistSnapped = window
            assistTiles = tiles
            assistSnappedZone = zone
            assistSource = source
            assistCardZones = cardZones
            assistFromZone = fromZone
            assistPlaced = []
            assistSwapped = swapped
            assistEmpty = offer.empty
            assistBadges = offer.badges
            assistUnfit = offer.unfit
            assistPartner = offer.partner
            assistWindows = offer.windows
            assistFocusTop = Workspace.activeWindow ? layerTop(Workspace.activeWindow) : null
            assistActive = true
            assistEscapeHeld = true
            if (debugLog) {
                console.info("[kde-snap-overlay] assist open", source, zone,
                    "zones=" + offer.empty.map(function (z) { return z.id }).join(","),
                    "windows=" + offer.windows.length, "screen=" + (screen ? screen.name : "?")
                    + (offer.partner ? " swap=" + fromZone : ""))
            }
            logOffer(offer)
        } catch (e) {
            // Tile tree not reachable: no assist.
        }
    }

    // tiledAround without the windows hidden under a maximized or fullscreen
    // one on `screen` (Logic.uncoveredTiled); those in `placed` always stay.
    function tiledInSight(tiles, snapped, screen, desktop, placed) {
        var order = Workspace.stackingOrder
        return Logic.uncoveredTiled(tiledAround(tiles, snapped, desktop, order), order,
            { snapped: snapped, output: screen, desktop: desktop, placed: placed })
    }

    // Auto swap: `snapped` left `fromZone` for `zone`, in the tile tree
    // `tiles`. The window right under it there (Logic.swapPartner: the same
    // shape, `fromZone` empty, the window in exactly `zone`, not keep-above)
    // that Snap Assist could offer (Logic.isTileable) is tiled into
    // `fromZone` with KWin's own tiling and raised, not activated. Its tile
    // change is the script's own (assistOwnTileChange): no snap, no assist
    // or swap of its own, no group raise. Returns that window; null for none or
    // refused, the window left where it was.
    function autoSwapInto(snapped, tiles, zone, fromZone, desktop) {
        var tiled = tiledAround(tiles, snapped, desktop, Workspace.stackingOrder)
        var partner = Logic.swapPartner(fromZone, zone, tiled, Logic.topLayer(zone, tiled).zones)
        var tile = tiles[fromZone]
        if (!partner || !tile || !Logic.isTileable(partner)) {
            return null
        }
        if (autoSwapFitCheck && !Logic.fitsZone(Logic.minFrameSize(partner), tile.absoluteGeometry)) {
            if (debugLog) {
                console.info("[kde-snap-overlay] auto swap", fromZone, zone, "too small for it")
            }
            return null
        }
        var placed = false
        assistOwnTileChange = true
        try {
            placed = tileWindow(tile, partner)
            if (placed && Workspace.raiseWindow) {
                Workspace.raiseWindow(partner)
            }
        } catch (e) {
            // Gone meanwhile: nothing swapped.
        } finally {
            assistOwnTileChange = false
        }
        if (debugLog) {
            console.info("[kde-snap-overlay] auto swap", fromZone, zone, placed ? "tiled" : "refused by KWin")
        }
        return placed ? partner : null
    }

    // Work the open assist out again from KWin's tiles. It ends once no
    // empty zone or no window to offer is left: by completion if it placed
    // a window (which then gets the focus), quietly otherwise. Not while a
    // placed window is still on its way to its tile: it already counts as
    // in its zone, which would go dark before it arrives; onAssistArrival
    // works it out then.
    function refreshAssist() {
        if (!assistActive || assistArriving) {
            return
        }
        var offer = null
        try {
            offer = assistOffer(assistTiles, assistSnapped, assistSnappedZone, assistSource,
                assistCardZones, assistScreen, assistDesktop, assistFromZone, assistSwapped)
        } catch (e) {
            // Tile tree gone (its output removed): nothing to offer.
            offer = { empty: [], windows: [], badges: [], unfit: [], partner: null }
        }
        if (offer.empty.length === 0 || offer.windows.length === 0) {
            endAssist(assistPlaced.length > 0 ? "done" : "empty")
            return
        }
        // Only what changed is assigned. An equal list assigned again still
        // notifies: SnapAssist drops a card drag (its copy blinks out until
        // the next move) and every zone window and card re-evaluates what
        // reads it. The cards themselves stay either way: a Repeater keeps
        // its delegates for an equal model (QQuickRepeater::setModel).
        if (!Logic.sameList(assistEmpty, offer.empty, Logic.sameZone)) {
            assistEmpty = offer.empty
        }
        if (!Logic.sameList(assistBadges, offer.badges, Logic.sameList)) {
            assistBadges = offer.badges
        }
        if (!Logic.sameList(assistUnfit, offer.unfit, Logic.sameList)) {
            assistUnfit = offer.unfit
        }
        if (assistPartner !== offer.partner) {
            assistPartner = offer.partner
        }
        if (!Logic.sameList(assistWindows, offer.windows)) {
            assistWindows = offer.windows
        }
        logOffer(offer)
    }

    // Tile an offered window into an empty zone with KWin's own tiling
    // (Tile.manage), then raise it; no activation. One from elsewhere is
    // brought here first (bringHere). A window KWin refuses (no longer
    // resizable, kept elsewhere or minimized by a window rule) goes back
    // where it was (sendBack) and is no longer offered. Either way the
    // assist is worked out again, after a placement once the window fills
    // its tile (no pick meanwhile). Returns whether it took.
    function placeInZone(window, zoneId) {
        // The previous placement's wait ends 300 ms after it: a QML Timer
        // fires on the animation tick, some 8 ms past its interval
        // (docs/kwin-notes.md), and a pick after the 300 ms is taken.
        if (assistArriving && Date.now() - assistArriveStart >= assistArriveTimer.interval) {
            onAssistArrival(true)
        }
        if (!assistActive || assistArriving || assistWindows.indexOf(window) < 0
            || !assistEmpty.some(function (z) { return z.id === zoneId })) {
            return false
        }
        // Size-aware zones: never into a zone it doesn't fit (its card is
        // dimmed there; nothing is placed and the assist stays as it is).
        var unfit = assistUnfit[assistWindows.indexOf(window)]
        if (unfit && unfit.indexOf(zoneId) >= 0) {
            if (debugLog) {
                console.info("[kde-snap-overlay] assist place", zoneId, "too small for it")
            }
            return false
        }
        var tile = assistTiles[zoneId]
        var placed = false
        // Filled by bringHere before each write, so a throw halfway is
        // undone too.
        var saved = { minimized: false, desktops: null, output: null }
        assistOwnTileChange = true
        try {
            bringHere(window, saved)
            // Never tiled hidden: a window rule can keep it minimized.
            placed = !!tile && !window.minimized && tileWindow(tile, window)
        } catch (e) {
            placed = false
        }
        try {
            if (!placed) {
                sendBack(window, saved)
            }
        } catch (e) {
            // Gone meanwhile: nothing to put back.
        } finally {
            assistOwnTileChange = false
        }
        if (placed) {
            assistPlaced = assistPlaced.concat([window])
            if (Workspace.raiseWindow) {
                Workspace.raiseWindow(window)
            }
            rememberGroup(window, assistScreen,
                [assistSnapped].concat(assistSwapped ? [assistSwapped] : [], assistPlaced))
        } else {
            assistExcluded = assistExcluded.concat([window])
        }
        if (debugLog) {
            console.info("[kde-snap-overlay] assist place", zoneId, placed ? "tiled" : "refused by KWin")
        }
        if (placed && !fillsTile(window, tile)) {
            // Moved on once KWin has applied the tile (onAssistArrival).
            assistArriving = window
            assistArrivingZone = zoneId
            assistArriveStart = Date.now()
            assistArriveTimer.restart()
            return placed
        }
        refreshAssist()
        return placed
    }

    // Bring a window offered from elsewhere to the assist's monitor and
    // desktop before it is tiled, with KWin's own calls, none of which
    // activates or raises it (docs/kwin-notes.md): un-minimized, given this
    // desktop (one on all desktops already is), then sent to this monitor.
    // Desktops go first, so the desktop swap that ends KWin's
    // sendToOutput leaves them alone. Never a geometry write. Records in
    // `saved`, before each write, what sendBack restores: the minimized
    // state and the desktops it had (a copy: a list read from a property
    // can follow it), and the monitor it left (null if not sent). Stops
    // early if a window rule keeps it minimized. Run inside the
    // own-placement guard (placeInZone).
    function bringHere(window, saved) {
        saved.minimized = !!window.minimized
        var desktops = []
        for (var i = 0; window.desktops && i < window.desktops.length; i++) {
            desktops.push(window.desktops[i])
        }
        saved.desktops = desktops
        if (window.minimized) {
            window.minimized = false
            if (window.minimized) {
                return
            }
        }
        if (!isOnDesktop(window, assistDesktop)) {
            window.desktops = [assistDesktop]
        }
        if (window.output !== assistScreen && Workspace.sendClientToScreen
            && Workspace.screens.indexOf(assistScreen) >= 0) {
            saved.output = window.output
            Workspace.sendClientToScreen(window, assistScreen)
        }
    }

    // Put a window KWin would not tile back where bringHere found it: its
    // monitor first, then its desktops (overwriting the desktop swap KWin
    // makes when it sends a window to another monitor; no change if they
    // are the same), then minimized again. Nothing is activated
    // (minimizing a window that is not the active one leaves the focus).
    function sendBack(window, saved) {
        try {
            if (saved.output && Workspace.screens.indexOf(saved.output) >= 0) {
                Workspace.sendClientToScreen(window, saved.output)
            }
        } catch (e) {
            // The desktops and minimized state are still put back.
        }
        if (saved.desktops) {
            window.desktops = saved.desktops
        }
        if (saved.minimized && !window.minimized) {
            window.minimized = true
        }
    }

    // Whether a window fills its tile (inside it, short of the tile's
    // padding by at most a pixel).
    function fillsTile(window, tile) {
        try {
            var g = window.frameGeometry
            var t = tile.absoluteGeometry
            var inset = 2 * (tile.padding || 0) + 1
            return g.x >= t.x - 1 && g.y >= t.y - 1
                && g.x + g.width <= t.x + t.width + 1 && g.y + g.height <= t.y + t.height + 1
                && g.width >= t.width - inset && g.height >= t.height - inset
        } catch (e) {
            return true
        }
    }

    // The window just placed changed geometry (or `force`: it closed, or
    // assistArriveTimer ran out, e.g. a window that cannot fill its tile):
    // once it fills its tile the assist moves on.
    function onAssistArrival(force) {
        var window = assistArriving
        if (!window || (!force && !fillsTile(window, assistTiles[assistArrivingZone]))) {
            return
        }
        assistArriving = null
        assistArrivingZone = ""
        assistArriveTimer.stop()
        refreshAssist()
    }

    // Close the assist (assistActive false frees its windows and their
    // thumbnails). Only "done", the zones filled, activates: the last
    // window placed that is still shown there (activating a minimized one
    // would unminimize it, one on another desktop switch to it). State is
    // cleared first, so that activation is no focus change to react to.
    function endAssist(reason) {
        if (!assistActive) {
            return
        }
        var desktop = assistDesktop
        // Shown there: in one of its zones (a window sent to another monitor
        // leaves them: KWin's sendToOutput re-tiles it there), on its
        // desktop, not minimized. Not judged by output, which on Wayland
        // follows a window brought from another monitor only once the
        // client has acked its new size.
        var tiles = assistTiles
        var shown = reason === "done" ? assistPlaced.filter(function (w) {
            return !w.minimized && isOnDesktop(w, desktop) && zoneOfTile(tiles, w.tile) !== ""
        }) : []
        var last = shown.length > 0 ? shown[shown.length - 1] : null
        assistActive = false
        Qt.callLater(releaseAssistEscape)
        assistScreen = null
        assistDesktop = null
        assistSnapped = null
        assistTiles = null
        assistEmpty = []
        assistWindows = []
        assistBadges = []
        assistUnfit = []
        assistPlaced = []
        assistSwapped = null
        assistSnappedZone = ""
        assistSource = ""
        assistCardZones = []
        assistFromZone = ""
        assistPartner = null
        assistExcluded = []
        assistArriving = null
        assistArrivingZone = ""
        assistArriveTimer.stop()
        assistFocusTop = null
        if (debugLog) {
            console.info("[kde-snap-overlay] assist end", reason)
        }
        logSizes("end")
        if (last) {
            Workspace.activeWindow = last
        }
    }

    // Escape is let go a pass after the assist ends, unless one opened
    // again meanwhile (a new snap replaces an open assist within one call,
    // openAssist): the Escape handler then stays. Destroying it and making
    // a new one in the same pass would let the old one's late removal
    // (deleteLater, then KGlobalAccel's setInactive for the same name)
    // unregister the key under the new one (docs/kwin-notes.md).
    function releaseAssistEscape() {
        if (!assistActive) {
            assistEscapeHeld = false
        }
    }

    // The active window changed. Only a window the assist placed may take
    // the focus without ending it (e.g. one placed under the pointer, with
    // focus follows mouse). Nor does KWin handing the focus back to the
    // snapped window because a placed one that had it is closing: it
    // hands the focus on (activateNextWindow) after marking the window
    // deleted and before windowRemoved, whose refresh then lights its zone
    // (docs/kwin-notes.md). Under a hover focus policy only a raise ends
    // it, as a click raises a window and the pointer resting on it does
    // not: a window on top of its layer as it gets the focus whose layer's
    // top changed since the focus last moved (raised on the press), or the
    // active window raised later (on the release, the default;
    // onActiveRestacked).
    function onWindowActivated(window) {
        if (!assistActive) {
            return
        }
        if (!hoverFocus()) {
            if (!focusKeepsAssist(window)) {
                endAssist("focus")
            }
        } else if (window) {
            // An exempt window taking the focus still sets the top: after the
            // close hand-off the snapped window may be on top, unraised.
            var top = layerTop(window)
            if (!focusKeepsAssist(window) && onTop(window, top) && top !== assistFocusTop) {
                endAssist("focus")
            } else {
                assistFocusTop = top
            }
        }
    }

    // A window the assist placed, or the snapped window handed the focus
    // by a placed one closing (onWindowActivated).
    function focusKeepsAssist(window) {
        return assistPlaced.indexOf(window) >= 0
            || (window === assistSnapped && assistPlaced.some(function (w) { return w.deleted }))
    }

    // Whether KWin's focus policy is a hover one (anything but click to
    // focus): the window under the pointer gets the focus without a raise
    // (Window::pointerEnterEvent → requestDelayFocus → requestFocus); only a
    // click (or autoraise) raises it (docs/kwin-notes.md).
    function hoverFocus() {
        return Options.focusPolicy !== Options.ClickToFocus
    }

    // The top-most window of `window`'s layer in KWin's stacking order
    // (closing windows aside).
    function layerTop(window) {
        var order = Workspace.stackingOrder
        for (var i = order.length - 1; i >= 0; i--) {
            var w = order[i]
            if (w === window || (w && w.layer === window.layer && !w.deleted)) {
                return w
            }
        }
        return null
    }

    // Whether `window` is on top of its layer: `top` (layerTop) is the
    // window or one of its dialogs, which KWin keeps above it.
    function onTop(window, top) {
        return top === window || (top !== null && top.transientFor === window)
    }

    // Under a hover focus policy, the active window's place in the stacking
    // order changed (connected only then, while an assist is open): raised
    // to the top of its layer since the focus moved to it, or since it was
    // seen covered (a placement raises the placed window over it), by a
    // click (the release after the press that focused it, or clickRaise for
    // a window focused by the pointer) or autoraise, it ends the assist.
    // Covered, the next window to get the focus on top was raised too (on
    // the press, or by autoraise before the focus delay ran out).
    function onActiveRestacked() {
        var window = Workspace.activeWindow
        if (!assistActive || !window || focusKeepsAssist(window)) {
            return
        }
        var top = layerTop(window)
        if (!onTop(window, top)) {
            assistFocusTop = null
        } else if (top !== assistFocusTop) {
            endAssist("focus")
        }
    }

    // ---- Snap groups ----
    // A quick-tiled window brought up (a click, its taskbar entry, Alt+Tab)
    // that is then on top of its screen's windows brings up the windows of
    // its group right behind it (rememberGroup): raised, never activated
    // (see the snap groups contract in docs/architecture.md). Brought up
    // means its Window.stackingOrder index rose, which a window closing,
    // minimized or moved away above it, a new window and a hover focus
    // never do. Scripts have no workspace-wide stacking signal, so each
    // quick-tiled window is watched, only while the setting is on.

    // Hook a window's stackingOrderChanged, or unhook it, to match the
    // setting and whether it is quick-tiled now.
    function syncGroupHook(window) {
        var key = windowKey(window)
        var entry = groupHooks[key]
        var wanted = snapGroups && !window.deleted && quickZoneOf(window) !== ""
        if (wanted && !entry) {
            entry = { window: window, handler: null, lastIndex: window.stackingOrder }
            entry.handler = function() { onGroupRestack(entry) }
            if (connectSignal(window, "stackingOrderChanged", entry.handler)) {
                groupHooks[key] = entry
            }
        } else if (!wanted && entry) {
            dropGroupHook(key)
        }
    }

    // `window` was just snapped (or placed by Snap Assist) on `screen`: it and
    // the snapped windows seen beside it (seenBeside) are one group from now
    // on. Alone, it is a group of one. `beside`: the windows the assist or a
    // swap put beside it, or it was placed beside: seen first, whatever is
    // above them (a keep-above window).
    function rememberGroup(window, screen, beside) {
        if (!remembersGroups) {
            return
        }
        try {
            var zone = quickZoneOf(window)
            var tiles = zone !== "" ? Logic.quickTilesOf(window.tile) : null
            if (!tiles) {
                return
            }
            var desktop = desktopFor(screen)
            var members = [window].concat(seenBeside(tiles, window, zone, screen, desktop, beside))
            // It leaves the groups it was in, but for those in a tile it
            // still has on another desktop.
            var own = windowKey(window)
            var manyDesktops = window.onAllDesktops || (window.desktops && window.desktops.length > 1)
            forgetGroups(own, function (tile) {
                return manyDesktops && zoneOfTile(tiles, tile) === "" && tileLists(tile, window)
            })
            var held = {}
            members.forEach(function (w) { held[windowKey(w)] = w.tile })
            groupMemory = Logic.addGroup(groupMemory, { id: ++groupCount, maker: own, tiles: held, desktop: desktop },
                currentTiles())
            if (debugLog) {
                console.info("[kde-snap-overlay] group of", JSON.stringify(members.map(function (w) {
                    return [w.caption, quickZoneOf(w)]
                })))
            }
        } catch (e) {
            // Tile tree gone (its output removed): nothing to remember.
        }
    }

    // The snapped windows seen beside `window` in `zone`, those in `beside`
    // first, whatever is above them. Not one KWin still lists in a tile it has
    // left.
    function seenBeside(tiles, window, zone, screen, desktop, beside) {
        var seen = tiledInSight(tiles, window, screen, desktop, beside).filter(function (t) {
            return zoneOfTile(tiles, t.window.tile) !== ""
        })
        var isBeside = function (t) { return beside.indexOf(t.window) >= 0 }
        seen = seen.filter(isBeside).concat(seen.filter(function (t) { return !isBeside(t) }))
        return Logic.topLayer(zone, seen).windows
    }

    // A window tiled as it opened (Window Geometry Restore reopening an app)
    // is no snap and makes no group, but joins the one it is seen beside if
    // none of that group's windows, minimized ones too, holds any of its place.
    function rejoinGroup(window) {
        try {
            var zone = window.deleted ? "" : quickZoneOf(window)
            var tiles = zone !== "" ? Logic.quickTilesOf(window.tile) : null
            if (!tiles) {
                return
            }
            var screen = tileScreen(window) || window.output
            var desktop = desktopFor(screen)
            var beside = seenBeside(tiles, window, zone, screen, desktop, [])
            var groups = currentGroups()
            for (var i = 0; i < beside.length; i++) {
                var id = groups[windowKey(beside[i])]
                var mates = beside.filter(function (w) { return groups[windowKey(w)] === id })
                // Their earlier groups too, so they stay together if this
                // one's maker goes.
                var open = groupMemory.filter(function (g) {
                    return mates.some(function (w) { return g.tiles[windowKey(w)] === w.tile })
                        && !groupHolds(g, tiles, zone, desktop)
                })
                if (open.some(function (g) { return g.id === id })) {
                    open.forEach(function (g) {
                        // One that left this place is out for good.
                        Object.keys(g.tiles).forEach(function (k) {
                            var z = zoneOfTile(tiles, g.tiles[k])
                            if (z !== "" && Logic.zonesOverlap(z, zone)) {
                                delete g.tiles[k]
                            }
                        })
                        g.tiles[windowKey(window)] = window.tile
                    })
                    groupMemory = Logic.pruneGroups(groupMemory)
                    if (debugLog) {
                        console.info("[kde-snap-overlay] opened into the group beside it", zone)
                    }
                    return
                }
            }
        } catch (e) {
            // Closed meanwhile, or its tile tree gone: it joins nothing.
        }
    }

    // Whether a window of `group` on `desktop` is still in its tile there, one
    // that overlaps `zone`. By each window's own tile: a tile goes on listing a
    // window sent to another desktop (docs/kwin-notes.md).
    function groupHolds(group, tiles, zone, desktop) {
        var windows = Workspace.stackingOrder
        for (var i = 0; i < windows.length; i++) {
            var w = windows[i]
            if (w.tile && group.tiles[windowKey(w)] === w.tile && isOnDesktop(w, desktop)
                    && Logic.zonesOverlap(zoneOfTile(tiles, w.tile), zone)) {
                return true
            }
        }
        return false
    }

    // Takes a window (by windowKey) out of every group but those where
    // `keep` (optional) says so of its tile.
    function forgetGroups(key, keep) {
        groupMemory.forEach(function (g) {
            if (key in g.tiles && !(keep && keep(g.tiles[key]))) {
                delete g.tiles[key]
            }
        })
        groupMemory = Logic.pruneGroups(groupMemory)
    }

    // Each window's tile now, by windowKey. Not one its groups know to be on a
    // desktop the window has left: KWin leaves it that tile until the window's
    // new desktop is shown (docs/kwin-notes.md).
    function currentTiles() {
        var tileOf = {}
        var windows = Workspace.stackingOrder
        for (var i = 0; i < windows.length; i++) {
            var w = windows[i]
            var key = windowKey(w)
            var left = groupMemory.some(function (g) { return g.tiles[key] === w.tile && !isOnDesktop(w, g.desktop) })
            tileOf[key] = left ? null : w.tile
        }
        return tileOf
    }

    // The group each window is in now, by windowKey (Logic.groupsNow).
    function currentGroups() {
        return groupMemory.length > 0 ? Logic.groupsNow(groupMemory, currentTiles()) : {}
    }

    function dropGroupHook(key) {
        var entry = groupHooks[key]
        if (!entry) {
            return
        }
        delete groupHooks[key]
        try {
            entry.window.stackingOrderChanged.disconnect(entry.handler)
        } catch (e) {
            // Gone already.
        }
    }

    // A hooked window's index changed. KWin reindexes every window as a
    // raise returns, so a burst of these comes at once: one deferred pass.
    // Our own raises, and raises while the feature is suspended (Snap
    // Assist open or placing, a drag), are noted but not counted.
    function onGroupRestack(entry) {
        var index = entry.window.stackingOrder
        var raised = index > entry.lastIndex
        entry.lastIndex = index
        if (raised && !groupRaising && !assistActive && !assistOwnTileChange && !dragging
            && groupRaised.indexOf(entry.window) < 0) {
            groupRaised = groupRaised.concat([entry.window])
            Qt.callLater(groupPass)
        }
    }

    // Each window raised since the last pass that is still quick-tiled and
    // now the top of its group stack (Logic.groupStack: its screen and
    // desktop) brings up its group (Logic.groupToRaise), lowest first,
    // then itself again, unless that layer already sits right below it
    // (Logic.isGroupInPlace), which is what our own raises leave.
    function groupPass() {
        var raised = groupRaised
        groupRaised = []
        if (!snapGroups || groupRaising || assistActive || assistOwnTileChange || dragging
            || !Workspace.raiseWindow) {
            return
        }
        for (var i = 0; i < raised.length; i++) {
            var trigger = raised[i]
            // Closed or no longer quick-tiled since (its hookup went).
            var zone = groupHooks[windowKey(trigger)] && !trigger.deleted ? quickZoneOf(trigger) : ""
            if (zone === "") {
                continue
            }
            var stack = Logic.groupStack(Workspace.stackingOrder,
                { output: trigger.output, desktop: desktopFor(trigger.output), isOwn: isAssistWindow })
            if (stack[0] !== trigger) {
                continue
            }
            var groups = currentGroups()
            var tiled = []
            for (var k = 1; k < stack.length; k++) {
                var at = quickZoneOf(stack[k])
                if (at !== "") {
                    tiled.push({ window: stack[k], zone: at, group: groups[windowKey(stack[k])] })
                }
            }
            var members = Logic.groupToRaise(zone, tiled, groups[windowKey(trigger)])
            if (Logic.isGroupInPlace(stack, trigger, members)) {
                continue
            }
            groupRaising = true
            try {
                for (var m = 0; m < members.length; m++) {
                    Workspace.raiseWindow(members[m])
                }
                Workspace.raiseWindow(trigger)
            } finally {
                groupRaising = false
            }
            if (debugLog) {
                console.info("[kde-snap-overlay] group raise " + trigger.caption + " + " + members.length)
            }
        }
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

        // Snap Assist: a split moved while it is open (a tiled window
        // resized, KWin's tryReset) moves the empty zones; their lit rects
        // follow at the next refresh. The left tile's edge is the vertical
        // split, the top tile's the horizontal one; connected only while an
        // assist is open, and once per batch of changes (an interactive
        // resize moves the split at every step).
        Connections {
            target: popup.assistActive && popup.assistTiles ? popup.assistTiles.left : null
            ignoreUnknownSignals: true
            function onAbsoluteGeometryChanged() { Qt.callLater(popup.refreshAssist) }
        }
        Connections {
            target: popup.assistActive && popup.assistTiles ? popup.assistTiles.top : null
            ignoreUnknownSignals: true
            function onAbsoluteGeometryChanged() { Qt.callLater(popup.refreshAssist) }
        }

        // Snap Assist: a window it placed reaching its tile. Connected to
        // that window alone, while it is on its way: every step of every
        // window's move or resize emits this.
        Connections {
            target: popup.assistArriving
            function onFrameGeometryChanged() { popup.onAssistArrival(false) }
        }

        // Snap Assist under a hover focus policy: the active window raised
        // (a click on it, autoraise) ends the assist. Connected only while
        // one is open under such a policy, to the active window alone.
        Connections {
            target: popup.assistActive && popup.hoverFocus() ? Workspace.activeWindow : null
            ignoreUnknownSignals: true
            function onStackingOrderChanged() { popup.onActiveRestacked() }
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
            unfitZones: popup.unfitZones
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
                // rect. One whole rectangle, seen through the parts of it no
                // window in front covers: usually one part, all of it.
                Repeater {
                    model: Logic.uncoveredParts(popup.zoneOutlineRect, popup.previewCovers)

                    Item {
                        x: modelData.x - popup.screenArea.x
                        y: modelData.y - popup.screenArea.y
                        width: modelData.width
                        height: modelData.height
                        clip: popup.previewCovers.length > 0

                        Rectangle {
                            x: popup.zoneOutlineRect.x - modelData.x
                            y: popup.zoneOutlineRect.y - modelData.y
                            width: popup.zoneOutlineRect.width
                            height: popup.zoneOutlineRect.height
                            radius: 12
                            color: overlayHelper.overlayFill
                            border.color: overlayHelper.overlayBorder
                            border.width: 2
                        }
                    }
                }

                Components.ColorHelper {
                    id: overlayHelper
                    // One fixed look, shared with the edge-tiling highlight.
                    fillAlpha: Logic.OVERLAY_FILL_ALPHA
                    borderAlpha: Logic.OVERLAY_BORDER_ALPHA
                }
            }
        }

        // Snap Assist's windows (the lit empty zones, the cards, the drag
        // copy), created only while an assist is open: closing it destroys
        // them and their thumbnails. SnapAssist emits a pick or a dismissal
        // after its own handlers have returned, so ending the assist here
        // never destroys an item mid-handler.
        Loader {
            active: popup.assistActive

            sourceComponent: Components.SnapAssist {
                zones: popup.assistEmpty
                windows: popup.assistWindows
                badges: popup.assistBadges
                unfit: popup.assistUnfit
                partner: popup.assistPartner
                onPicked: function (window, zoneId) { popup.placeInZone(window, zoneId) }
                onDismissed: popup.endAssist("click")
            }
        }

        // Escape closes Snap Assist, nothing activated. Its windows never take
        // the keyboard focus, so Escape is a global shortcut, and one that
        // exists only while the assist is open: the rest of the time Escape
        // reaches the apps. KGlobalAccel keeps the entry, inactive, once it
        // goes (docs/kwin-notes.md), so it can be rebound in System Settings.
        Instantiator {
            active: popup.assistEscapeHeld
            model: 1
            delegate: ShortcutHandler {
                name: "KDE Snap Overlay: Close Snap Assist"
                text: "KDE Snap Overlay: Close Snap Assist"
                sequence: "Escape"
                onActivated: if (popup.assistActive) popup.endAssist("escape")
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

        // Snap Assist's settle wait: opens the assist once KWin has applied
        // the latest snap's tile.
        Timer {
            id: assistTimer
            interval: 150
            onTriggered: openAssist()
        }

        // Snap Assist: the longest wait for KWin to apply a placement
        // before the assist moves on regardless.
        Timer {
            id: assistArriveTimer
            interval: 300
            onTriggered: onAssistArrival(true)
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
                    hidePopup()
                }
            }
        }
    }
}
