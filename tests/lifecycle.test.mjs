// Drag/drop lifecycle: extracts the real Dialog-level functions from
// contents/ui/main.qml and drives them against a fake KWin (Workspace,
// windows with connectable signals, timers, an activation policy). Each
// scenario guards a behaviour verified against KWin's source; see
// docs/kwin-notes.md. State properties are plain variables; the settings
// are taken verbatim from main.qml and cached per configRevision, as QML
// bindings that read through readSetting are; the Selector's global
// position follows the reveal state (retracted, peek, fully shown) the way
// main.qml's y binding places the dialog.
//
// KSO_ROOT=/path/to/copy runs the suite against another checkout (handy for
// mutation-testing a change: break the code, confirm a test fails).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const qml = readFileSync(ROOT + '/contents/ui/main.qml', 'utf8')
const logicSrc = readFileSync(ROOT + '/contents/code/main.js', 'utf8').replace(/^\s*\.pragma library.*$/m, '')

// Dialog-level functions are declared at 4-space indent in main.qml.
function extract(src) {
    const out = {}
    const re = /^    function (\w+)\(([^)]*)\) \{/gm
    let m
    while ((m = re.exec(src))) {
        const start = m.index + m[0].length - 1
        let depth = 0
        let end = -1
        for (let i = start; i < src.length; i++) {
            if (src[i] === '{') depth++
            else if (src[i] === '}' && --depth === 0) { end = i; break }
        }
        out[m[1]] = `function ${m[1]}(${m[2]}) ${src.slice(start, end + 1)}`
    }
    return out
}
const fns = extract(qml)

// The popup's metrics and config settings, taken verbatim from main.qml's
// `readonly property` declarations (continuation lines included), in an
// order that satisfies their dependencies. BINDINGS also depend on state
// that changes without a reconfigure, the drag screen's work area and Meta+T
// layout, so they are also re-evaluated whenever one of those is assigned. LIVE ones follow
// the dialog's own size and are evaluated at every read.
const SETTINGS = ['showPopup', 'gap', 'pad', 'activationDistance', 'topGapWanted',
    'activationMargin', 'highlightDelay', 'overlayFadeIn', 'shadowClearance',
    'customCard', 'slotCards', 'snapAssist', 'snapAssistScope', 'snapAssistMinimized', 'snapGroups', 'snapGroupsRemember', 'remembersGroups', 'autoSwap', 'tracksSnaps',
    'autoSwapFitCheck', 'sizeAwareZones']
const BINDINGS = ['cardSize', 'cardW', 'cardH', 'topGap', 'showDistance', 'peekHeight', 'layouts', 'grid']
const LIVE = ['fittedW', 'fittedH', 'revealW', 'revealH', 'reveal']
function extractSettings(src) {
    const found = {}
    const lines = src.split('\n')
    for (let i = 0; i < lines.length; i++) {
        const m = /^    readonly property \w+ (\w+): (.*)$/.exec(lines[i])
        if (!m || !SETTINGS.concat(BINDINGS, LIVE).includes(m[1])) continue
        let expr = m[2]
        while (i + 1 < lines.length && /^ {5,}\S/.test(lines[i + 1])) expr += ' ' + lines[++i].trim()
        found[m[1]] = expr
    }
    // A direct KWin.readConfig has no configRevision dependency in QML, so it
    // would never re-evaluate on reconfigure, which the harness's cache would
    // hide: refuse it here.
    for (const [n, e] of Object.entries(found)) {
        assert.ok(!/KWin\.readConfig/.test(e), n + ' reads KWin.readConfig directly; use readSetting')
    }
    // Each setting is a value cached per configRevision, like a QML binding
    // that depends on it through readSetting: re-evaluated only when
    // configRevision changed since its last read.
    return SETTINGS.concat(BINDINGS, LIVE).map((n) => {
        assert.ok(found[n], 'harness drift: main.qml no longer declares ' + n)
        const define = LIVE.includes(n) ? 'defineLive' : BINDINGS.includes(n) ? 'defineBinding' : 'defineSetting'
        return `${define}(${JSON.stringify(n)}, function () { return ${found[n]}; });`
    }).join('\n')
}
const settingsSrc = extractSettings(qml)
// Every top-level function and var of main.js, as the QML import `Logic`.
const logicNames = [...logicSrc.matchAll(/^(?:function|var) (\w+)/gm)].map((m) => m[1])
for (const n of ['startup', 'connectSignal', 'screenAt', 'screenForCursor', 'refreshScreenArea', 'connectWindow', 'onWindowAdded',
    'onDragStarted', 'retarget', 'onDesktopChanged', 'pointInRect', 'clearSelection', 'clearZoneState', 'onTick', 'resetDrag',
    'onDrop', 'onWindowRemoved', 'onCommit', 'findQuickTiles', 'findCustomLayout', 'tileWindow', 'zoneRect', 'tileEdge', 'desktopFor',
    'moveToScreen', 'onSnap', 'openAssist', 'refreshAssist', 'placeInZone', 'endAssist', 'onTileRequested',
    'fillsTile', 'onAssistArrival', 'bringHere', 'sendBack', 'logOffer']) {
    assert.ok(fns[n], 'harness drift: main.qml no longer defines ' + n)
}

const signal = () => {
    const hs = []
    return { connect: (f) => hs.push(f), emit: (...a) => hs.slice().forEach((f) => f(...a)), hs,
        disconnect: (f) => { if (hs.includes(f)) hs.splice(hs.indexOf(f), 1) } }
}
// Workspace::windowRemoved: KWin marks a closing window deleted first
// (Window::markAsDeleted, in XdgSurfaceWindow::destroyWindow and
// X11Window::releaseWindow), and it stays in the stacking order meanwhile.
const removal = () => {
    const s = signal()
    const emit = s.emit
    s.emit = (w) => { if (w) w.deleted = true; emit(w) }
    return s
}
const mkOutput = (name, x, y, w, h) => ({ name, geometry: { x, y, width: w, height: h } })

// Snap Assist state the harness declares in the functions' scope: main.qml
// must still declare each of them.
const ASSIST_STATE = ['pendingCardZones', 'kwinSnapWindow', 'lastQuickZones', 'maximizedFromZones', 'windowsBeingAdded', 'assistActive', 'assistEscapeHeld', 'assistScreen',
    'assistDesktop', 'assistSnapped', 'assistTiles', 'assistEmpty', 'assistWindows', 'assistBadges', 'assistPlaced',
    'assistSnappedZone', 'assistSource', 'assistCardZones', 'assistExcluded', 'assistOwnTileChange',
    'assistFromZone', 'assistPartner', 'assistSwapped', 'pendingFromTile', 'snapFromTile',
    'snapWindow', 'snapSource', 'snapCardZones', 'dragStartTile', 'assistArriving', 'assistArrivingZone',
    'assistArriveStart', 'assistFocusTop', 'assistUnfit', 'dragMinFrame', 'unfitZones',
    'dragStartCursor', 'dragHeldMaximized', 'dragUnmaximized',
    'customLayout', 'pendingCustomTile', 'previewCovers']
for (const n of ASSIST_STATE) {
    assert.match(qml, new RegExp('^    property \\w+ ' + n + ':', 'm'), 'harness drift: main.qml no longer declares ' + n)
}
// The harness's arrival timer has main.qml's interval.
assert.match(qml, /id: assistArriveTimer\s+interval: 300\b/, 'harness drift: assistArriveTimer is no longer 300 ms')

const D1 = { id: 'd1' }
const D2 = { id: 'd2' }

// perOutputDesktops: { screenName: desktop } enables KWin 6.7's
// currentDesktopForScreen (absent before 6.7); Workspace.currentDesktop
// stays the active output's (D1).
// focusPolicy: KWin's Options.focusPolicy (0 click to focus, the default;
// 1 focus follows mouse, 2 focus under mouse, 3 focus strictly under mouse).
function runtime({ screens = [mkOutput('A', 0, 0, 1920, 1080)], config = {}, perOutputDesktops = null,
    focusPolicy = 0 } = {}) {
    const calls = []
    const logs = []
    // Tile.manage calls and Workspace.raiseWindow calls, in order.
    const manages = []
    const raises = []
    // Every KWin call and state change the script makes or causes, in one
    // order: window writes (minimized, desktops, output), sendClientToScreen,
    // Tile.manage, raiseWindow and activation.
    const order = []
    const timer = () => ({ running: false, start() { this.running = true }, stop() { this.running = false },
        restart() { this.running = true } })
    const Workspace = {
        screens, stackingOrder: [], cursorPos: { x: 960, y: 500 }, currentDesktop: D1,
        windowAdded: signal(), windowRemoved: removal(), currentDesktopChanged: signal(),
        windowActivated: signal(), screensChanged: signal(),
        _active: null, refuseActivation: false, clientAreaDesktops: [], order,
        get activeWindow() { return this._active },
        // Workspace::setActiveWindow announces a change synchronously.
        set activeWindow(w) {
            if (this.refuseActivation || this._active === w) return
            order.push('activate ' + (w ? w.id : null))
            this._active = w
            this.windowActivated.emit(w)
        },
        // Workspace::raiseWindow: a closed window is refused; a transient's
        // main windows go up first (nogroup), then the window, above the
        // rest (restack).
        raiseWindow(w) {
            raises.push(w)
            order.push('raise ' + w.id)
            if (!w.deleted) restack(w)
        },
        clientArea(_area, screen, desktop) {
            this.clientAreaDesktops.push(desktop)
            return { ...screen.geometry }
        },
        // Window::sendToOutput: a quick-tiled window goes to the same quick
        // tile of the new output's current desktop (Tile::manage, so
        // requestedTileChanged; refused for a window not on that desktop),
        // the window keeps its relative position (moveToArea; the output
        // follows at once, as for a move that keeps the size, unless marked
        // `deferOutput`: on Wayland a size change follows the client's ack),
        // then finishInteractiveOutputChange: with per-output desktops, a
        // window not on the new output's desktop swaps the old output's
        // desktop for it. Nothing activates or raises it. `sendThrows`
        // stands for a window gone meanwhile.
        sendClientToScreen(w, screen) {
            calls.push({ send: screen.name, window: w })
            order.push('send ' + w.id + ' ' + screen.name)
            if (w.sendThrows) throw new TypeError('window gone')
            const from = w.output
            if (from === screen) return
            const there = desktopOf(screen)
            if (w.tile && w.tile.zone && w.tile.parent && w.tile.parent.quick
                && (w.onAllDesktops || w.desktops.includes(there))) {
                placeInTile(w, tilesFor(screen, there)[w.tile.zone])
            }
            const to = screen.geometry
            w.x = to.x + (w.x - from.geometry.x) * to.width / from.geometry.width
            w.y = to.y + (w.y - from.geometry.y) * to.height / from.geometry.height
            if (!w.deferOutput) w.output = screen
            if (this.currentDesktopForScreen && w.desktops.length) {
                const now = this.currentDesktopForScreen(screen)
                const before = this.currentDesktopForScreen(from)
                if (!w.desktops.includes(now) && now !== before) {
                    w.desktops = w.desktops.filter((d) => d !== before).concat([now])
                }
            }
        },
    }
    // KWin restacking `w` to the top (layers.cpp): a transient's main
    // windows first, then the window, each window's own transients kept
    // right above it (constrainedStackingOrder), all under one
    // StackingUpdatesBlocker, so updateStackingOrder runs once as it
    // returns and reindexes every window: Window::setStackingOrder emits
    // stackingOrderChanged for each window whose index changed, at once.
    // (No layers here: every fake window is in the normal layer.)
    function restack(w) {
        const before = Workspace.stackingOrder.slice()
        const chain = []
        for (let p = w; p && chain.length < 8; p = p.transientFor) chain.unshift(p)
        let next = before
        for (const x of chain) {
            const up = [x]
            for (let i = 0; i < up.length; i++) up.push(...next.filter((t) => t.transientFor === up[i] && !up.includes(t)))
            next = next.filter((t) => !up.includes(t)).concat(up)
        }
        Workspace.stackingOrder = next
        next.forEach((x, i) => { if (before[i] !== x) x.stackingOrderChanged.emit() })
    }
    // Qt.callLater: each function once per turn of the event loop (queued
    // here, run by runLater), however often it was asked for.
    const later = []
    const laterRuns = []
    const runLater = () => {
        while (later.length) {
            const f = later.shift()
            laterRuns.push(f.name)
            f()
        }
    }
    if (perOutputDesktops) {
        Workspace.currentDesktopForScreen = (screen) => perOutputDesktops[screen.name] || D1
    }
    // KWin's quick tiles: per output and desktop, eight overlapping tiles
    // under a parentless root (QuickRootTile), reached from a script only
    // through a tiled window's tile.parent. Tile.manage refuses a window
    // that cannot be tiled (marked `unmanageable` here) or is not on the
    // tile's desktop, and neither activates nor raises. The window then takes the tile's geometry at
    // once (frameGeometryChanged), unless marked `deferGeometry`: on
    // Wayland it follows the client's ack (ack() below).
    const FRACS = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5],
        topLeft: [0, 0, 0.5, 0.5], topRight: [0.5, 0, 0.5, 0.5], bottomLeft: [0, 0.5, 0.5, 0.5],
        bottomRight: [0.5, 0.5, 0.5, 0.5] }
    const trees = new Map()
    function tilesFor(output, desktop) {
        const key = output.name + '/' + desktop.id
        if (!trees.has(key)) {
            const g = output.geometry
            // The root covers the work area (no panels here: the output).
            const root = { parent: null, tiles: [], quick: true,
                absoluteGeometry: { x: g.x, y: g.y, width: g.width, height: g.height } }
            for (const [zone, [fx, fy, fw, fh]] of Object.entries(FRACS)) {
                const tile = { zone, parent: root, windows: [],
                    relativeGeometry: { x: fx, y: fy, width: fw, height: fh },
                    absoluteGeometry: { x: g.x + fx * g.width, y: g.y + fy * g.height,
                        width: fw * g.width, height: fh * g.height },
                    manage(w) {
                        manages.push({ zone, window: w })
                        order.push('manage ' + w.id + ' ' + zone)
                        if (w.unmanageable) return false
                        // A window the tile lists already: true, nothing
                        // tiled (even one listed there from a desktop it
                        // has left, which KWin keeps listing).
                        if (tile.windows.includes(w)) return true
                        if (!(w.onAllDesktops || w.desktops.includes(desktop))) return false
                        // Window::requestTile unmaximizes a maximized
                        // window first (its maximizeMode follows the
                        // client's ack, applyTile); one a rule keeps
                        // maximized stays so: listed, true, nothing tiled.
                        if (w.ruleKeepsMaximized) {
                            tile.windows = tile.windows.concat([w])
                            return true
                        }
                        // Tile::manage lists the window, then
                        // Window::requestTile unmaximizes it
                        // (maximizedAboutToChange(0)) before the tile.
                        unmaximizeIntoTile(w, tile)
                        placeInTile(w, tile)
                        if (!w.deferGeometry) applyTile(w)
                        return true
                    },
                    // Tile::unmanage: out of the list; untiled if it was
                    // the window's requested tile.
                    unmanage(w) {
                        order.push('unmanage ' + w.id + ' ' + zone)
                        if (!tile.windows.includes(w)) return false
                        tile.windows = tile.windows.filter((x) => x !== w)
                        if (w.tile === tile) placeInTile(w, null)
                        return true
                    } }
                root.tiles.push(tile)
            }
            trees.set(key, root)
        }
        return Object.fromEntries(trees.get(key).tiles.map((t) => [t.zone, t]))
    }
    const desktopOf = (output) => (Workspace.currentDesktopForScreen
        ? Workspace.currentDesktopForScreen(output) : Workspace.currentDesktop)
    // Tile::manage lists a maximized window, then Window::requestTile
    // unmaximizes it (maximizedAboutToChange(0)) before tiling it.
    function unmaximizeIntoTile(w, tile) {
        if (!w.requestedMaximizeMode) return
        tile.windows = tile.windows.concat([w])
        w.requestedMaximizeMode = 0
        w.maximizedAboutToChange.emit(0)
        tile.windows = tile.windows.filter((x) => x !== w)
    }
    // Window::requestTile: the window leaves its old tile for the new one
    // (null: untiled) and requestedTileChanged is emitted synchronously.
    function placeInTile(w, tile) {
        if (w.tile) w.tile.windows = w.tile.windows.filter((x) => x !== w)
        w.tile = tile
        if (tile) tile.windows = tile.windows.concat([w])
        w.requestedTileChanged.emit()
    }
    // The window takes its tile's geometry (Wayland: the client acked).
    function applyTile(w) {
        if (w.maximizeMode) w.maximizeMode = 0
        Object.assign(w, { x: w.tile.absoluteGeometry.x, y: w.tile.absoluteGeometry.y,
            width: w.tile.absoluteGeometry.width, height: w.tile.absoluteGeometry.height })
        w.frameGeometryChanged.emit()
    }
    // KWin's slots tile the *active* window (Workspace::quickTileWindow),
    // on its output and that output's current desktop, unless Tile::manage
    // refuses it.
    for (const z of ['Left', 'Right', 'Top', 'Bottom', 'TopLeft', 'TopRight', 'BottomLeft', 'BottomRight']) {
        Workspace['slotWindowQuickTile' + z] = () => {
            const w = Workspace._active
            calls.push({ slot: z, window: w })
            if (w && !w.unmanageable) {
                const tile = tilesFor(w.output, desktopOf(w.output))[z[0].toLowerCase() + z.slice(1)]
                unmaximizeIntoTile(w, tile)
                placeInTile(w, tile)
            }
        }
    }
    // KWin's Options (a QML singleton, options.h): the focus policy and its
    // enum values.
    const Options = { focusPolicy, ClickToFocus: 0, FocusFollowsMouse: 1, FocusUnderMouse: 2,
        FocusStrictlyUnderMouse: 3 }
    const env = new Function('Workspace', 'KWin', 'Qt', 'console', 'timers', 'Options', `
        ${logicSrc}
        var Logic = { ${logicNames.map((n) => `${n}: ${n}`).join(', ')} };
        var compensateLeft = 0, compensateTop = 0, cardInsetTop = 0, frameWidth = 0, frameHeight = 0;  // no dialog frame here
        var configRevision = 0, S = {};
        function defineSetting(name, evaluate) {
            var seen = -1, value;
            Object.defineProperty(S, name, { get: function () {
                if (seen !== configRevision) { value = evaluate(); seen = configRevision }
                return value } });
        }
        function defineLive(name, evaluate) {
            Object.defineProperty(S, name, { get: evaluate });
        }
        function defineBinding(name, evaluate) {
            var seen = -1, area = null, custom = null, value;
            Object.defineProperty(S, name, { get: function () {
                if (seen !== configRevision || area !== screenArea || custom !== customLayout) {
                    value = evaluate(); seen = configRevision; area = screenArea; custom = customLayout }
                return value } });
        }
        with (S) {
        ${settingsSrc}
        var debugLog = true;
        var screenArea = { x: 0, y: 0, width: 1920, height: 1080 };
        var screenGeometry = { x: 0, y: 0, width: 1920, height: 1080 }, otherScreens = [], placeInstantly = false;
        // The popup dialog's own size: 0 until libplasma first maps it.
        var width = 0, height = 0;
        var dragging = false, fullZone = false, retracted = true, visible = false;
        var highlightedZone = "", highlightedLayout = -1, overlayZone = "", dwellCandidate = "", pendingZone = "", pendingWindow = null;
        var pendingScreen = null, pendingCardZones = [], pendingFromTile = null, kwinSnapWindow = null, lastQuickZones = {}, maximizedFromZones = {}, windowsBeingAdded = [];
        var assistActive = false, assistEscapeHeld = false, assistScreen = null, assistDesktop = null, assistSnapped = null, assistTiles = null;
        var assistEmpty = [], assistWindows = [], assistBadges = [], assistPlaced = [], assistSnappedZone = "", assistSource = "";
        var assistCardZones = [], assistExcluded = [], assistOwnTileChange = false, assistFromZone = "", assistPartner = null, assistSwapped = null;
        var assistArriving = null, assistArrivingZone = "", assistArriveStart = 0, assistFocusTop = null, assistUnfit = [];
        var dragMinFrame = null, unfitZones = [];
        var snapWindow = null, snapSource = "", snapCardZones = [], snapFromTile = null, dragStartTile = null;
        var groupHooks = {}, groupRaised = [], groupRaising = false, groupMemory = [], groupCount = 0;
        var dropHandled = false, dragStartPos = { x: 0, y: 0 }, dragStartCursor = { x: 0, y: 0 }, dragHeldMaximized = false, dragUnmaximized = false, dragWindow = null, dragScreen = null, quickTiles = null, customLayout = null, pendingCustomTile = null, previewCovers = [];
        var hSplit = 0.5, vSplit = 0.5;
        var pollTimer = timers.poll, commitTimer = timers.commit, dwellTimer = timers.dwell, hideTimer = timers.hide;
        var assistTimer = timers.assist, assistArriveTimer = timers.arrive;
        // Selector.qml's size: the card grid (grid.cols x grid.rows cards,
        // placed with Logic.cardOrigin), its padding, and extraLeft. Its
        // global origin follows the reveal state the way main.qml's y
        // binding places the dialog (no frame here, so the Selector is the
        // dialog): retracted, the peek sliver, or resting topGap below the
        // work area. The slide is instant: each tick sees the popup where
        // the previous tick sent it.
        var zoneSelector = {
            get width() { return Logic.gridWidth(layouts, grid.cols, cardW, gap) + 2 * pad },
            get implicitWidth() { return this.width + compensateLeft },
            get height() { return grid.rows * cardH + (grid.rows - 1) * gap + 2 * pad },
            get implicitHeight() { return this.height + compensateTop },
            mapToGlobal: function () {
                var x = screenArea.x + Math.floor((screenArea.width - this.width) / 2);
                var r = Logic.revealPositions(screenGeometry, otherScreens, x, this.width, this.height,
                    peekHeight, shadowClearance);
                return { x: x, y: retracted ? r.retracted : (fullZone ? screenArea.y + topGap : r.peek) } } };
        ${Object.values(fns).join('\n')}
        return { get: function (k) { return eval(k) }, set: function (k, v) { eval(k + ' = v') },
                 startup: startup, onTick: onTick, onCommit: onCommit,
                 desktopFor: desktopFor, onSettingsChanged: onSettingsChanged };
        }
    `)
    const timers = { poll: timer(), commit: timer(), dwell: timer(), hide: timer(), assist: timer(),
        arrive: Object.assign(timer(), { interval: 300 }) }
    const readConfig = (k, d) => (k in config ? config[k] : d)
    const rt = env.call({}, Workspace, { MaximizeArea: 2, readConfig },
        { rect: (x, y, w, h) => ({ x, y, width: w, height: h }), point: (x, y) => ({ x, y }),
            callLater: (f) => { if (!later.includes(f)) later.push(f) } },
        { info: (...a) => logs.push(a.join(' ')) }, timers, Options)
    return { rt, Workspace, Options, calls, logs, timers, config, manages, raises, order, placeInTile, applyTile,
        restack, runLater, laterRuns,
        tilesOf: (output, desktop) => tilesFor(output, desktop || desktopOf(output)) }
}

let windowIds = 0
// `minimized`, `desktops` and `output` behave as KWin's Window: a write
// (Window::setMinimized, Window::setDesktops, the output following the
// geometry) emits its NOTIFY signal synchronously, only for a change, and is
// logged in Workspace.order. `keepMinimized` stands for a window rule that
// keeps it minimized (rules()->checkMinimize). onAllDesktops follows an
// empty desktop list.
function mkWindow(W, { x = 300, y = 300, width = 800, height = 500, output, desktops = null } = {}) {
    let minimized = false
    let list = desktops || []
    let screen = output || W.screens[0]
    const log = (entry) => { if (W.order) W.order.push(entry) }
    const w = { id: ++windowIds, internalId: '{uuid-' + windowIds + '}', normalWindow: true, resizeable: true,
        fullScreen: false, skipTaskbar: false, skipSwitcher: false, move: false, x, y, width, height,
        tile: null, onAllDesktops: !desktops, layer: 2, transientFor: null, transient: false, keepAbove: false,
        // Window::stackingOrder: its index in Workspace.stackingOrder.
        get stackingOrder() { return W.stackingOrder.indexOf(this) },
        get minimized() { return minimized },
        set minimized(v) {
            const next = this.keepMinimized ? true : !!v
            if (next === minimized) return
            minimized = next
            log('minimized ' + this.id + ' ' + next)
            this.minimizedChanged.emit()
        },
        get desktops() { return list },
        set desktops(v) {
            if (v.length === list.length && v.every((d, i) => d === list[i])) return
            list = v.slice()
            this.onAllDesktops = list.length === 0
            log('desktops ' + this.id + ' ' + list.map((d) => d.id).join(','))
            this.desktopsChanged.emit()
        },
        get output() { return screen },
        set output(v) {
            if (v === screen) return
            const old = screen
            screen = v
            log('output ' + this.id + ' ' + v.name)
            this.outputChanged.emit(old)
        },
        get frameGeometry() { return { x: this.x, y: this.y, width: this.width, height: this.height } },
        interactiveMoveResizeStarted: signal(), interactiveMoveResizeFinished: signal(),
        requestedTileChanged: signal(), maximizedAboutToChange: signal(), maximizedChanged: signal(),
        frameGeometryChanged: signal(),
        minimizedChanged: signal(), desktopsChanged: signal(), outputChanged: signal(), stackingOrderChanged: signal() }
    W.stackingOrder.push(w)
    return w
}

// Two side-by-side 1920x1080 screens, A on the left.
const twoScreens = () => [mkOutput('A', 0, 0, 1920, 1080), mkOutput('B', 1920, 0, 1920, 1080)]

// The Selector's global origin while the popup rests fully shown on the
// current screen (wherever it is now: a cursor aims at the popup it is
// reaching for).
function restingOrigin(rt) {
    const [area, sel] = [rt.get('screenArea'), rt.get('zoneSelector')]
    return { x: area.x + Math.floor((area.width - sel.width) / 2), y: area.y + rt.get('topGap') }
}

// Cursor over the centre of zone `zoneId` on card `layoutIndex` (of the
// cards main.qml shows), on the popup as it rests on the current screen:
// the Selector places each card with Logic.cardOrigin.
function overZone(rt, layoutIndex, zoneId) {
    const [pad, cardW, cardH, gap] = [rt.get('pad'), rt.get('cardW'), rt.get('cardH'), rt.get('gap')]
    const [Logic, layouts, grid] = [rt.get('Logic'), rt.get('layouts'), rt.get('grid')]
    assert.ok(layouts[layoutIndex].zones.some((z) => z.id === zoneId), `card ${layoutIndex} has no ${zoneId}`)
    const g = restingOrigin(rt)
    const o = Logic.cardOrigin(layouts, layoutIndex, grid.cols, cardW, cardH, gap)
    const f = Logic.zoneFrac(layouts[layoutIndex].zones.find((z) => z.id === zoneId), rt.get('hSplit'), rt.get('vSplit'))
    return { x: g.x + pad + o.x + (f.fx + f.fw / 2) * cardW, y: g.y + pad + o.y + (f.fy + f.fh / 2) * cardH }
}
// The topRight zone of the third (quadrants) card, with the default cards.
const overTopRight = (rt) => overZone(rt, 2, 'topRight')

// Cursor to `pt`, then two poll ticks: the first reveals the popup (it
// slides into place between ticks), the second hit-tests it where it now
// rests, as the poll does while the cursor sits there.
function hoverAt(env, pt) {
    env.Workspace.cursorPos = pt
    env.rt.onTick()
    env.rt.onTick()
}

// Start dragging `w` and hover the topRight zone. By default the drag
// starts on screen A and moves the window to (700, 400); with `at`, it
// starts with the cursor at `at` (on whichever screen that is) and moves
// the window 40 px right. (A real drag always moves the window; one that
// ends where it started is a cancel.)
function dragOntoCard(env, w, { active = true, at = null } = {}) {
    const { rt, Workspace } = env
    if (active) Workspace._active = w
    if (at) Workspace.cursorPos = at
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    if (at) {
        w.x += 40
    } else {
        Workspace.cursorPos = { x: 960, y: 600 }
        w.x = 700
        w.y = 400
    }
    hoverAt(env, overTopRight(rt))
    assert.equal(rt.get('highlightedZone'), 'topRight')
}

// A 2400 px wide window on A, dragged by its part over B and dropped on
// B's topRight zone with its centre (x 1500) still on A; then the commit.
function dropWideWindowOnB(env, w) {
    env.Workspace._active = w
    w.x = 0
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    env.Workspace.cursorPos = { x: 2500, y: 600 }
    env.rt.onTick()
    w.x = 300
    hoverAt(env, overTopRight(env.rt))
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    finish(w)
    fireCommit(env)
}

// KWin's finish: move goes false, any restore/tiling happens, then the signal.
const finish = (w, kwinActions) => {
    w.move = false
    if (kwinActions) kwinActions()
    w.interactiveMoveResizeFinished.emit()
}
const fireCommit = (env) => {
    if (env.timers.commit.running) {
        env.timers.commit.running = false
        env.rt.onCommit()
    }
}
const setup = (opts) => {
    const env = runtime(opts)
    env.rt.startup()
    return env
}
// A window KWin announces, then the event loop's next pass ends its being
// added (onWindowAdded's Qt.callLater), as before any user input can reach
// it; only that deferred call runs here, the others stay queued.
const addWindow = (env, opts) => {
    const w = mkWindow(env.Workspace, opts)
    env.Workspace.windowAdded.emit(w)
    // main.qml's Connections on assistArriving.
    w.frameGeometryChanged.connect(() => {
        if (env.rt && env.rt.get('assistArriving') === w) env.rt.get('onAssistArrival')(false)
    })
    if (env.rt) env.rt.get('windowsAdded')()
    return w
}

test('normal hover + drop snaps the dropped window', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'TopRight', window: w }])
})

test('Escape cancel of a floating window (restored to its start position) does not snap', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    finish(w, () => { w.x = 300; w.y = 300 }) // moveResize(initialGeometry)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
})

test('Escape cancel of a tiled / maximized window does not snap', () => {
    for (const sig of ['requestedTileChanged', 'maximizedAboutToChange']) {
        const env = setup()
        const w = addWindow(env)
        env.Workspace._active = w
        w.move = true
        w.interactiveMoveResizeStarted.emit()
        w[sig].emit() // untile/unmaximize on the first step: move still true, ignored
        w.x = 900     // moved away, so only KWin's restore signal can stop the snap
        hoverAt(env, overTopRight(env.rt))
        assert.equal(env.rt.get('highlightedZone'), 'topRight', sig)
        finish(w, () => w[sig].emit()) // cancel restores tile/maximize with move false
        fireCommit(env)
        assert.deepEqual(env.calls, [], sig)
    }
})

// KWin tiles only resizable windows (Tile::manage) (tests/kwin: s_fixed_size_window).
test('a window KWin cannot tile (not resizable) gets no popup', () => {
    const env = setup()
    const w = addWindow(env)
    w.resizeable = false
    env.Workspace._active = w
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    assert.equal(env.rt.get('dragging'), false)
    assert.equal(env.rt.get('visible'), false)
})

// KWin starts a move after a press held still for startDragTime; Escape or
// a release then leaves the window where it was (tests/kwin: s_escape_never_snaps).
test('a held press released or cancelled in place over a card does not snap', () => {
    const env = setup()
    const w = addWindow(env)
    env.Workspace._active = w
    env.Workspace.cursorPos = overTopRight(env.rt)
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    env.rt.onTick()
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
})

// KWin holds a dragged maximized window in place until the drag has gone
// about 1/16 of the screen (Workspace::adjustWindowPosition), past the
// popup's first cards (tests/kwin: s_maximized_held_drop). `setMaximize`
// behaves as XdgToplevelWindow::maximize: the mode is announced at once and
// only if it changes (never under a rule keeping it: `ruled`), the geometry
// waits for the client's ack (here it never comes).
function dragHeldMaximized(env, { from, ruled = false }) {
    const w = addWindow(env, { x: 0, y: 0, width: 1920, height: 1080 })
    w.maximizeMode = 3
    let requested = 3
    w.asked = []
    w.setMaximize = (v, h) => {
        const mode = (v ? 1 : 0) | (h ? 2 : 0)
        w.asked.push(mode)
        if (ruled || mode === requested) return
        w.maximizedAboutToChange.emit(mode)
        requested = mode
    }
    env.Workspace._active = w
    env.Workspace.cursorPos = from
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    hoverAt(env, overTopRight(env.rt))
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    return w
}

test('a maximized window KWin still holds in place snaps when dropped on a card', () => {
    const env = setup()
    const w = dragHeldMaximized(env, { from: { x: 1000, y: 14 } })
    assert.deepEqual([w.x, w.y], [0, 0], 'it never moved')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'TopRight', window: w }])
    assert.deepEqual(w.asked, [0], 'taken off maximized once')
})

test('Escape on that window (KWin maximizes it again) does not snap', () => {
    const env = setup()
    const w = dragHeldMaximized(env, { from: { x: 1000, y: 14 } })
    finish(w, () => w.setMaximize(true, true))
    fireCommit(env)
    assert.deepEqual(env.calls, [])
})

test('a held press on a maximized window under a card leaves it maximized', () => {
    const env = setup()
    const at = overTopRight(env.rt)
    const w = dragHeldMaximized(env, { from: { x: at.x - 4, y: at.y - 4 } })
    finish(w)
    fireCommit(env)
    assert.deepEqual(w.asked, [])
    assert.deepEqual(env.calls, [])
})

test('a window a rule keeps maximized is asked once and, still held, does not snap', () => {
    const env = setup()
    const w = dragHeldMaximized(env, { from: { x: 1000, y: 14 }, ruled: true })
    env.rt.onTick()
    finish(w)
    fireCommit(env)
    assert.deepEqual(w.asked, [0])
    assert.deepEqual(env.calls, [])
})

test('mid-drag untile (move still true) does not suppress a normal drop', () => {
    const env = setup()
    const w = addWindow(env)
    env.Workspace._active = w
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    w.requestedTileChanged.emit()
    w.x = 900
    hoverAt(env, overTopRight(env.rt))
    finish(w)
    fireCommit(env)
    assert.equal(env.calls.length, 1)
})

test('KWin repositioning elsewhere at finish (not the start position) still snaps', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    finish(w, () => { w.x = 1234 })
    fireCommit(env)
    assert.equal(env.calls.length, 1)
})

test('Meta+drag of an inactive window activates it, then tiles it (not the active one)', () => {
    const env = setup()
    const other = mkWindow(env.Workspace)
    const w = addWindow(env)
    env.Workspace._active = other
    dragOntoCard(env, w, { active: false })
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'TopRight', window: w }])
})

test('a window refusing activation: nothing is tiled (never the wrong window)', () => {
    const env = setup()
    const other = mkWindow(env.Workspace)
    const w = addWindow(env)
    env.Workspace._active = other
    env.Workspace.refuseActivation = true
    dragOntoCard(env, w, { active: false })
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
})

test('window closed during the commit delay: nothing is tiled', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    finish(w)
    env.Workspace.windowRemoved.emit(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
    assert.equal(env.timers.commit.running, false)
})

test('a new drag during the commit delay drops the stale snap', () => {
    const env = setup()
    const a = addWindow(env)
    const b = addWindow(env)
    dragOntoCard(env, a)
    finish(a)
    env.Workspace._active = b
    b.move = true
    b.interactiveMoveResizeStarted.emit()
    env.Workspace.cursorPos = { x: 960, y: 700 }
    env.rt.onTick()
    finish(b)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
})

test('watchdog: a drag whose finish never arrives is ended without snapping', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    w.move = false // finish signal lost
    env.rt.onTick()
    assert.equal(env.rt.get('dragging'), false)
    assert.equal(env.timers.poll.running, false)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
})

// Cursor at (x, y) on a running drag: does the popup come out (peek or
// full)? y = 100 is inside activationDistance but beyond showDistance.
function revealsAt(env, x, y = 100) {
    env.Workspace.cursorPos = { x, y }
    env.rt.onTick()
    return !env.rt.get('retracted')
}
function startDrag(env, w) {
    w.move = true
    w.interactiveMoveResizeStarted.emit()
}

test('trigger band hugs the popup: 50 px beside it reveals, 100 px beside it does not', () => {
    const env = setup()
    startDrag(env, addWindow(env))
    // Unmapped in the harness, so the band is measured from the card row:
    // 438 px centred on 1920, i.e. 741 to 1179, plus the 60 px margin.
    const half = env.rt.get('zoneSelector').implicitWidth / 2
    const [left, right] = [960 - half, 960 + half]
    assert.equal(revealsAt(env, left - 50), true, '50 px left of the popup')
    assert.equal(revealsAt(env, left - 100), false, '100 px left of the popup')
    assert.equal(revealsAt(env, right + 50), true, '50 px right of the popup')
    assert.equal(revealsAt(env, right + 100), false, '100 px right of the popup')
    assert.equal(revealsAt(env, 960), true, 'over the popup')
})

test('trigger band: from the dialog once it is mapped, from the cards plus the frame before', () => {
    const env = setup()
    startDrag(env, addWindow(env))
    const dialog = env.rt.get('zoneSelector').implicitWidth + 8   // Breeze: a 4 px frame each side
    const edge = 960 - dialog / 2 - env.rt.get('activationMargin')
    // Mapped: libplasma has sized the dialog.
    env.rt.set('width', dialog)
    assert.equal(revealsAt(env, edge + 1), true, 'just inside the band of the mapped dialog')
    assert.equal(revealsAt(env, edge - 1), false, 'just outside it')
    // Not mapped yet (width 0): the cards plus the theme frame stand in.
    env.rt.set('width', 0)
    env.rt.set('frameWidth', 8)
    assert.equal(revealsAt(env, edge + 1), true, 'before the first map, the frame counts too')
    assert.equal(revealsAt(env, edge - 1), false, 'and the band ends at the same place')
})

test('the mapped popup is resized to its cards, one dimension per tick', () => {
    // A landscape, B portrait: 3 cards of 130x73, then of 56x100.
    const env = setup({ screens: [mkOutput('A', 0, 0, 1920, 1080), mkOutput('B', 1920, 0, 1080, 1920)] })
    env.rt.set('frameWidth', 8)
    env.rt.set('frameHeight', 8)
    const size = () => [env.rt.get('width'), env.rt.get('height')]
    startDrag(env, addWindow(env))
    revealsAt(env, 960, 40)
    assert.deepEqual(size(), [0, 0], 'not mapped yet: its first size is libplasma\'s')
    env.rt.set('width', 446)
    env.rt.set('height', 109)
    revealsAt(env, 960, 40)
    assert.deepEqual(size(), [446, 109], 'already the size of its cards: left alone')
    revealsAt(env, 1920 + 540, 40)
    assert.deepEqual(size(), [224, 109], 'on the portrait screen: the width first')
    revealsAt(env, 1920 + 540, 40)
    assert.deepEqual(size(), [224, 136], 'then the height')
    // Qt put the old height back (a move in between): asked for again.
    env.rt.set('height', 109)
    revealsAt(env, 1920 + 540, 40)
    assert.deepEqual(size(), [224, 136], 'again until it took')
})

test('a popup about to grow hides where its new size is hidden too', () => {
    // P portrait beside W landscape; U above W's right part: over the spot
    // of W's 446 px popup (737 to 1183 on it), not of P's 224 px one.
    const env = setup({ screens: [mkOutput('P', 0, 1080, 1080, 1920), mkOutput('W', 1080, 1080, 1920, 1080),
        mkOutput('U', 1080 + 1150, 0, 1920, 1080)] })
    env.rt.set('frameWidth', 8)
    env.rt.set('frameHeight', 8)
    startDrag(env, addWindow(env, { x: 200, y: 1700, width: 600, height: 400 }))
    revealsAt(env, 540, 1500)
    assert.equal(env.rt.get('reveal').retracted, 1080 - env.rt.get('shadowClearance'),
        'not mapped yet, no size: the new one doesn\'t count')
    env.rt.set('width', 224)
    env.rt.set('height', 136)
    assert.equal(env.rt.get('reveal').shared, false, 'nothing above the portrait screen')
    env.Workspace.cursorPos = { x: 1080 + 960, y: 1700 }
    env.rt.onTick()
    env.rt.set('width', 224)   // Qt hasn't reported the new size yet
    assert.equal(env.rt.get('reveal').shared, true, 'the wide popup would reach under U: parked above every screen')
    assert.equal(env.rt.get('reveal').retracted, 0 - 136 - env.rt.get('shadowClearance'))
    // Growing taller (more rows): hidden by the new height at once.
    env.rt.set('width', 446)
    env.rt.set('height', 60)
    assert.equal(env.rt.get('revealH'), 109)
})

test('trigger band on another screen is measured from that screen\'s popup', () => {
    const env = setup({ screens: twoScreens() })
    startDrag(env, addWindow(env))
    const left = 1920 + 960 - env.rt.get('zoneSelector').implicitWidth / 2
    assert.equal(revealsAt(env, left - 50), true, '50 px left of B\'s popup')
    assert.equal(revealsAt(env, left - 100), false, '100 px left of B\'s popup')
})

test('multi-monitor: crossing to another screen retargets it; popup + snap work there', () => {
    const B = mkOutput('B', 1920, 0, 2560, 1440)
    const env = setup({ screens: [mkOutput('A', 0, 0, 1920, 1080), B] })
    const w = addWindow(env)
    dragOntoCard(env, w)
    env.Workspace.cursorPos = { x: 3000, y: 700 }
    env.rt.onTick()
    assert.equal(env.rt.get('dragScreen'), B)
    assert.deepEqual(env.rt.get('screenArea'), B.geometry)
    assert.equal(env.rt.get('highlightedZone'), '', 'old selection cleared on retarget')
    hoverAt(env, overTopRight(env.rt))
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    finish(w)
    fireCommit(env)
    // The (fake) window never left A, so it is sent to B before tiling.
    assert.deepEqual(env.calls, [{ send: 'B', window: w }, { slot: 'TopRight', window: w }])
    assert.ok(env.logs.some((l) => l.includes('screen=B')))
})

// KWin quick-tiles on the output under the window's centre, the popup
// follows the cursor (tests/kwin: s_wide_window_off_centre).
test('multi-monitor: a window whose centre is off the drop screen is sent there, then tiled', () => {
    const [A, B] = twoScreens()
    const env = setup({ screens: [A, B] })
    const w = addWindow(env, { width: 2400 })
    dropWideWindowOnB(env, w)
    assert.deepEqual(env.calls, [{ send: 'B', window: w }, { slot: 'TopRight', window: w }])
    assert.equal(w.output, B)
})

test('multi-monitor: a window centred on the drop screen is not moved', () => {
    const [A, B] = twoScreens()
    const env = setup({ screens: [A, B] })
    const w = addWindow(env, { output: B, x: 2300 })
    dragOntoCard(env, w, { at: { x: 2500, y: 600 } })
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'TopRight', window: w }])
})

test('multi-monitor: drop screen unplugged before the commit: tiled where it is, not sent', () => {
    const [A, B] = twoScreens()
    const env = setup({ screens: [A, B] })
    const w = addWindow(env)
    dragOntoCard(env, w)
    env.Workspace.cursorPos = { x: 2500, y: 600 }
    env.rt.onTick()
    hoverAt(env, overTopRight(env.rt))
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    finish(w)
    env.Workspace.screens = [A]
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'TopRight', window: w }])
})

test('per-output desktops: a window sent to the drop screen joins the desktop it shows', () => {
    const D3 = { id: 'd3' }
    const env = setup({ screens: twoScreens(), perOutputDesktops: { A: D1, B: D2 } })
    const w = addWindow(env, { width: 2400, desktops: [D1, D3] })
    dropWideWindowOnB(env, w)
    assert.equal(env.calls[0].send, 'B')
    // KWin's own swap (finishInteractiveOutputChange): A's desktop for B's.
    assert.deepEqual(w.desktops, [D3, D2])
})

test('per-output desktops: a window already on the drop screen\'s desktop keeps all its desktops', () => {
    const env = setup({ screens: twoScreens(), perOutputDesktops: { A: D1, B: D2 } })
    const w = addWindow(env, { width: 2400, desktops: [D1, D2] })
    dropWideWindowOnB(env, w)
    assert.equal(env.calls[0].send, 'B')
    assert.deepEqual(w.desktops, [D1, D2])
})

test('per-output desktops: the drag screen\'s own desktop is used, not the active output\'s', () => {
    const [A, B] = twoScreens()
    const env = setup({ screens: [A, B], perOutputDesktops: { A: D1, B: D2 } })
    env.Workspace.clientAreaDesktops.length = 0
    const w = addWindow(env, { output: B, x: 2300 })
    dragOntoCard(env, w, { at: { x: 2500, y: 600 } })
    assert.equal(env.rt.get('dragScreen'), B)
    assert.equal(env.Workspace.clientAreaDesktops.at(-1), D2)
    assert.equal(env.rt.desktopFor(B), D2)
    assert.equal(env.rt.desktopFor(null), D1)
})

test('desktop switch mid-drag retargets and clears the selection', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    const gridLogs = () => env.logs.filter((l) => l.includes('grid')).length
    const before = gridLogs()
    env.Workspace.currentDesktopChanged.emit()
    assert.equal(env.rt.get('highlightedZone'), '')
    assert.equal(gridLogs(), before + 1)
})

// KWin emits currentDesktopChanged(previous, current, output) per output
// (tests/kwin: s_desktop_switch_other_monitor).
test('desktop switch on another output mid-drag keeps the selection', () => {
    const [A, B] = twoScreens()
    const env = setup({ screens: [A, B] })
    const w = addWindow(env)
    dragOntoCard(env, w)
    env.Workspace.currentDesktopChanged.emit(D1, D2, B)
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    env.Workspace.currentDesktopChanged.emit(D1, D2, A)
    assert.equal(env.rt.get('highlightedZone'), '')
})

test('startup: a throwing window does not stop the others or windowAdded', () => {
    const env = runtime()
    const good = mkWindow(env.Workspace)
    env.Workspace.stackingOrder.unshift({ get normalWindow() { throw new Error('boom') } })
    env.rt.startup()
    assert.equal(env.Workspace.windowAdded.hs.length, 1)
    assert.equal(good.interactiveMoveResizeStarted.hs.length, 1)
    const late = mkWindow(env.Workspace)
    env.Workspace.windowAdded.emit(late)
    assert.equal(late.interactiveMoveResizeStarted.hs.length, 1)
})

test('config: defaults, fallback for non-numbers, clamping to each range', () => {
    const d = runtime().rt
    for (const [k, v] of Object.entries({ activationDistance: 150, topGap: 25, showDistance: 75, activationMargin: 60,
        highlightDelay: 150, overlayFadeIn: 200, peekHeight: 15 })) {
        assert.equal(d.get(k), v, k)
    }
    const bad = runtime({ config: { activationDistance: 'abc', activationMargin: 'x', topGap: NaN, peekHeight: '' } }).rt
    assert.equal(bad.get('activationDistance'), 150)
    assert.equal(bad.get('activationMargin'), 60)
    assert.equal(bad.get('topGap'), 25)
    assert.equal(bad.get('peekHeight'), 10, "'' is the number 0, clamped up")
    const hi = runtime({ config: { activationDistance: 999, showDistance: 5, topGap: 30,
        peekHeight: 999, highlightDelay: -5, activationMargin: 9999 } }).rt
    assert.equal(hi.get('activationDistance'), 400)
    assert.equal(hi.get('activationMargin'), 500)
    assert.equal(runtime({ config: { activationMargin: -5 } }).rt.get('activationMargin'), 0)
    assert.equal(hi.get('showDistance'), 40, 'at least topGap + 10')
    assert.equal(hi.get('peekHeight'), 78)
    assert.equal(hi.get('highlightDelay'), 0)
    // topGap keeps the card row inside the band: at most activationDistance - (pad + cardH).
    assert.equal(runtime({ config: { activationDistance: 100, topGap: 90 } }).rt.get('topGap'), 16)
    // Windows offered: 0-3 like its drop-down; a hand-typed value outside it clamps, a non-number is 0.
    assert.equal(d.get('snapAssistScope'), 0)
    assert.equal(runtime({ config: { snapAssistScope: 9 } }).rt.get('snapAssistScope'), 3)
    assert.equal(runtime({ config: { snapAssistScope: -2 } }).rt.get('snapAssistScope'), 0)
    assert.equal(runtime({ config: { snapAssistScope: 'abc' } }).rt.get('snapAssistScope'), 0)
})

// The cards take the drag screen's shape, read at every retarget.
test('cards follow the drag screen: crossing to a portrait monitor, and a rotation between two drags', () => {
    const land = mkOutput('A', 0, 0, 1920, 1080)
    const port = mkOutput('B', 1920, 0, 1080, 1920)
    const env = setup({ screens: [land, port] })
    const w = addWindow(env)
    const size = () => [env.rt.get('cardW'), env.rt.get('cardH')]
    hoverCard(env, w, 0, 'left')
    assert.deepEqual(size(), [130, 73])
    assert.equal(env.rt.get('highlightedZone'), 'left')
    env.Workspace.cursorPos = { x: port.geometry.x + 540, y: 30 }
    env.rt.onTick()
    assert.deepEqual(size(), [56, 100])
    // The middle of the portrait card's bottom half is hit where it is drawn.
    hoverAt(env, overZone(env.rt, 1, 'bottom'))
    assert.deepEqual([env.rt.get('highlightedLayout'), env.rt.get('highlightedZone')], [1, 'bottom'])
    w.interactiveMoveResizeFinished.emit()
    // B turned back to landscape: the next drag there has landscape cards.
    port.geometry = { x: 1920, y: 0, width: 1920, height: 1080 }
    env.Workspace.cursorPos = { x: 2880, y: 500 }
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    assert.deepEqual(size(), [130, 73])
})

test('the gap above the popup wins over taller cards, and the card row stays in the band', () => {
    const portrait = (config) => {
        const env = setup({ screens: [mkOutput('A', 0, 0, 1080, 1920)], config })
        env.rt.get('refreshScreenArea')()
        return [env.rt.get('cardH'), env.rt.get('topGap')]
    }
    assert.deepEqual(portrait({}), [100, 25])
    assert.deepEqual(portrait({ topGap: 50 }), [86, 50])
    assert.deepEqual(portrait({ topGap: 999 }), [70, 66])
    assert.deepEqual(portrait({ activationDistance: 100 }), [70, 16])
    for (const topGap of [0, 10, 40, 66]) {
        const [h, g] = portrait({ topGap })
        assert.equal(g, topGap)
        assert.ok(g + 14 + h <= 150, `topGap ${topGap}: the cards end at ${g + 14 + h}`)
    }
})

test('the zone overlay fill is the fixed OVERLAY_FILL_ALPHA', () => {
    assert.doesNotMatch(qml, /highlightOpacity/, 'main.qml no longer knows the old setting')
    assert.match(qml, /fillAlpha:\s*Logic\.OVERLAY_FILL_ALPHA\b/, 'the overlay ColorHelper gets the constant')
    assert.match(qml, /borderAlpha:\s*Logic\.OVERLAY_BORDER_ALPHA\b/, 'and the border alpha too')
    assert.doesNotMatch(readFileSync(ROOT + '/contents/ui/components/ColorHelper.qml', 'utf8'), /withAlpha\(highColor,\s*0\.\d+\)/,
        'ColorHelper holds no alpha literal')
    const L = new Function(logicSrc +
        '\nreturn { OVERLAY_FILL_ALPHA, OVERLAY_BORDER_ALPHA }')()
    assert.equal(L.OVERLAY_FILL_ALPHA, 0.5)
    assert.equal(L.OVERLAY_BORDER_ALPHA, 0.85)
})

test('settings re-evaluate after onSettingsChanged', () => {
    const { rt, config } = runtime()
    assert.equal(rt.get('activationMargin'), 60)
    config.activationMargin = 100
    assert.equal(rt.get('activationMargin'), 60, 'cached until KWin reconfigures')
    rt.onSettingsChanged()
    assert.equal(rt.get('activationMargin'), 100)
})

// Every `Connections { ... }` block's body, braces counted (a handler's own
// braces nest inside it).
function connectionsBlocks(src) {
    const out = []
    const re = /Connections \{/g
    let m
    while ((m = re.exec(src))) {
        const start = m.index + m[0].length - 1
        let depth = 0
        for (let i = start; i < src.length; i++) {
            if (src[i] === '{') depth++
            else if (src[i] === '}' && --depth === 0) { out.push(src.slice(start + 1, i)); break }
        }
    }
    return out
}

test('main.qml connects Options.configChanged to onSettingsChanged', () => {
    const blocks = connectionsBlocks(qml)
    assert.ok(blocks.some((b) => /target:\s*Options\b/.test(b) && /onConfigChanged[\s\S]*onSettingsChanged\(\)/.test(b)),
        'no Connections { target: Options } calling onSettingsChanged()')
})

test('every config-reading setting goes through readSetting and re-evaluates on reconfigure', () => {
    const keys = ['activationDistance', 'topGap', 'showDistance', 'activationMargin', 'highlightDelay',
        'overlayFadeIn', 'peekHeight', 'debugLog']
    for (const k of keys) {
        assert.ok(new RegExp('readSetting\\("' + k + '"').test(qml), k + ' must be read through readSetting')
    }
    assert.ok(!/KWin\.readConfig\(/.test(qml.replace(/^    function readSetting[\s\S]*?\n    }\n/m, '')),
        'main.qml reads KWin.readConfig outside readSetting')
    const { rt, config } = runtime()
    const before = rt.get('peekHeight')
    config.peekHeight = 30
    assert.equal(rt.get('peekHeight'), before)
    rt.onSettingsChanged()
    assert.equal(rt.get('peekHeight'), 30)
})

// ---- Layout cards: which cards show, and selection per card ----

// Start dragging `w` (moved away from its start, so a drop is no cancel) and
// hover zone `zoneId` on card `layoutIndex`, the way a real drag gets there:
// up into the band near the top edge (the popup drops fully), then down
// onto the card. (A card on a second row lies below the band: the cursor
// cannot reach it from a retracted popup.)
function hoverCard(env, w, layoutIndex, zoneId) {
    const { rt, Workspace } = env
    Workspace._active = w
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    w.x = 700
    const target = overZone(rt, layoutIndex, zoneId)
    Workspace.cursorPos = { x: target.x, y: rt.get('screenArea').y + 10 }
    rt.onTick()
    assert.equal(rt.get('fullZone'), true, 'setup: near the top edge the popup drops fully')
    Workspace.cursorPos = target
    rt.onTick()
}
const ALL_CARDS = { layoutSlot4: 3, layoutSlot5: 4, layoutSlot6: 5, layoutSlot7: 6 }

test('defaults: the three cards, one row', () => {
    const { rt } = runtime()
    assert.deepEqual(rt.get('layouts').map((l) => l.id), ['columns', 'rows', 'quadrants'])
    assert.deepEqual(rt.get('grid'), { cols: 3, rows: 1 })
    assert.equal(rt.get('zoneSelector').width, 438, 'the popup as it always was')
})

test('the chosen cards show, in slot order; none chosen shows the first three', () => {
    const { rt } = runtime({ config: { layoutSlot1: 6, layoutSlot2: '2', layoutSlot3: 7 } })
    assert.deepEqual(rt.get('layouts').map((l) => l.id), ['bottomHalfTopQuarters', 'quadrants'])
    assert.deepEqual(rt.get('grid'), { cols: 2, rows: 1 })
    const none = runtime({ config: { layoutSlot1: 7, layoutSlot2: 7, layoutSlot3: 7 } }).rt
    assert.deepEqual(none.get('layouts').map((l) => l.id), ['columns', 'rows', 'quadrants'])
})

test('drop on a half + quarters card snaps with the zone\'s slot', () => {
    for (const [zone, slot] of [['left', 'Left'], ['topRight', 'TopRight'], ['bottomRight', 'BottomRight']]) {
        const env = setup({ config: { layoutSlot4: 3 } })
        assert.equal(env.rt.get('layouts')[3].id, 'leftHalfRightQuarters')
        const w = addWindow(env)
        hoverCard(env, w, 3, zone)
        assert.equal(env.rt.get('highlightedLayout'), 3, zone)
        assert.equal(env.rt.get('highlightedZone'), zone)
        finish(w)
        fireCommit(env)
        assert.deepEqual(env.calls, [{ slot, window: w }], zone)
    }
})

test('only the hovered card is highlighted', () => {
    const env = setup({ config: { layoutSlot4: 3 } })
    const w = addWindow(env)
    hoverCard(env, w, 3, 'topRight')
    assert.equal(env.rt.get('highlightedLayout'), 3)
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    // The same zone on the quadrants card: that card lights, not this one.
    env.Workspace.cursorPos = overZone(env.rt, 2, 'topRight')
    env.rt.onTick()
    assert.equal(env.rt.get('highlightedLayout'), 2)
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
    // Off the cards (the padding): nothing is lit.
    const g = env.rt.get('zoneSelector').mapToGlobal()
    env.Workspace.cursorPos = { x: g.x + 2, y: g.y + 40 }
    env.rt.onTick()
    assert.equal(env.rt.get('highlightedLayout'), -1)
    assert.equal(env.rt.get('highlightedZone'), '')
})

test('leave hysteresis holds the zone of the highlighted card', () => {
    const env = setup({ config: { layoutSlot4: 3 } })
    const w = addWindow(env)
    hoverCard(env, w, 3, 'left')
    // 3 px past the left zone's right edge, into the card's topRight: held.
    const r = env.rt.get('Logic').zoneRectInPopup(env.rt.get('layouts'), 3, 'left', env.rt.get('grid').cols,
        env.rt.get('zoneSelector').mapToGlobal().x, env.rt.get('zoneSelector').mapToGlobal().y,
        env.rt.get('cardW'), env.rt.get('cardH'), 10, 14, 0.5, 0.5)
    env.Workspace.cursorPos = { x: r.x + r.width + 3, y: r.y + 10 }
    env.rt.onTick()
    assert.equal(env.rt.get('highlightedLayout'), 3)
    assert.equal(env.rt.get('highlightedZone'), 'left')
    // 10 px past it: the topRight zone commits.
    env.Workspace.cursorPos = { x: r.x + r.width + 10, y: r.y + 10 }
    env.rt.onTick()
    assert.equal(env.rt.get('highlightedLayout'), 3)
    assert.equal(env.rt.get('highlightedZone'), 'topRight')
})

test('a reconfigure that changes the cards clears the selection', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    assert.equal(env.rt.get('highlightedLayout'), 2)
    env.config.layoutSlot3 = 7
    env.rt.onSettingsChanged()
    assert.deepEqual(env.rt.get('layouts').map((l) => l.id), ['columns', 'rows'])
    assert.equal(env.rt.get('highlightedZone'), '')
    assert.equal(env.rt.get('highlightedLayout'), -1)
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [], 'a card that is gone is never snapped to')
})

test('a reconfigure that changes the slot order changes the cards\' order, and the snap follows it', () => {
    const env = setup()
    assert.deepEqual(env.rt.get('layouts').map((l) => l.id), ['columns', 'rows', 'quadrants'])
    env.config.layoutSlot1 = 2
    env.config.layoutSlot2 = 0
    env.config.layoutSlot3 = 7
    assert.deepEqual(env.rt.get('layouts').map((l) => l.id), ['columns', 'rows', 'quadrants'],
        'cached until KWin reconfigures')
    env.rt.onSettingsChanged()
    assert.deepEqual(env.rt.get('layouts').map((l) => l.id), ['quadrants', 'columns'])
    assert.deepEqual(env.rt.get('grid'), { cols: 2, rows: 1 })
    // The leftmost card is now quadrants: its topLeft zone snaps to the top-left quarter.
    const w = addWindow(env)
    hoverCard(env, w, 0, 'topLeft')
    assert.equal(env.rt.get('highlightedLayout'), 0)
    assert.equal(env.rt.get('highlightedZone'), 'topLeft')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'TopLeft', window: w }])
})

test('moving to a narrower screen re-wraps and clears the selection', () => {
    const env = setup({ screens: [mkOutput('A', 0, 0, 1920, 1080), mkOutput('B', 1920, 0, 960, 540)],
        config: ALL_CARDS })
    const w = addWindow(env)
    hoverCard(env, w, 6, 'topRight')
    assert.deepEqual(env.rt.get('grid'), { cols: 7, rows: 1 })
    assert.equal(env.rt.get('highlightedLayout'), 6)
    // Cross straight into B's band, just right of where card 6's topRight
    // zone lies on B's wrapped popup (within the leave margin of it, on the
    // gap): the cursor is in reach of B's popup, so only retarget() can
    // clear the old selection (the leave-margin hysteresis would otherwise
    // hold the zone).
    const onB = setup({ screens: [mkOutput('B', 1920, 0, 960, 540)], config: ALL_CARDS })
    hoverCard(onB, addWindow(onB), 0, 'left')  // a drag on B lays its popup out
    const zone = overZone(onB.rt, 6, 'topRight')
    env.Workspace.cursorPos = { x: zone.x + 32.5 + 3, y: zone.y }
    env.rt.onTick()
    assert.deepEqual(env.rt.get('grid'), { cols: 4, rows: 2 })
    assert.equal(env.rt.get('retracted'), false, 'the cursor is in the band of B')
    assert.equal(env.rt.get('highlightedZone'), '')
    assert.equal(env.rt.get('highlightedLayout'), -1)
    // A first-row card on the wrapped popup selects and snaps there (once
    // the popup, peeking on B, has dropped fully under the cursor).
    const first = overZone(env.rt, 3, 'left')
    hoverAt(env, { x: first.x, y: 10 })
    hoverAt(env, first)
    assert.equal(env.rt.get('highlightedLayout'), 3)
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls.at(-1), { slot: 'Left', window: w })
})

test('a zone on the second row keeps the popup up and snaps', () => {
    const env = setup({ screens: [mkOutput('A', 0, 0, 960, 540)], config: ALL_CARDS })
    const w = addWindow(env, { width: 200, height: 200 })
    assert.deepEqual(env.rt.get('grid'), { cols: 4, rows: 2 })
    hoverCard(env, w, 5, 'bottomLeft')
    // Below the 150 px trigger band: only the popup itself holds it up.
    assert.ok(env.Workspace.cursorPos.y > env.rt.get('activationDistance'), 'the second row is below the band')
    assert.equal(env.rt.get('retracted'), false)
    assert.equal(env.rt.get('highlightedLayout'), 5)
    assert.equal(env.rt.get('highlightedZone'), 'bottomLeft')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'BottomLeft', window: w }])
})

// A two-row popup: seven cards on a 960 px screen, fully shown with the
// cursor on card 5's bottomLeft zone (second row, below the band).
function twoRowPopupUp() {
    const env = setup({ screens: [mkOutput('A', 0, 0, 960, 540)], config: ALL_CARDS })
    const w = addWindow(env, { width: 200, height: 200 })   // its centre stays on the screen
    hoverCard(env, w, 5, 'bottomLeft')
    assert.deepEqual(env.rt.get('grid'), { cols: 4, rows: 2 })
    assert.equal(env.rt.get('highlightedLayout'), 5, 'setup: card 5 selected')
    return { env, w }
}

test('a two-row popup stays fully shown inside its leave margin, below the band', () => {
    const { env } = twoRowPopupUp()
    const sel = env.rt.get('zoneSelector')
    const [g, h] = [sel.mapToGlobal(), sel.height]
    for (const [pt, where] of [[{ x: g.x + 50, y: g.y + h + 5 }, '5 px below the popup'],
        [{ x: g.x - 4, y: g.y + h - 20 }, '4 px left of the second row'],
        [{ x: g.x + sel.width + 4, y: g.y + h - 20 }, '4 px right of the second row']]) {
        assert.ok(pt.y > env.rt.get('activationDistance'), 'setup: ' + where + ' is below the band')
        env.Workspace.cursorPos = pt
        env.rt.onTick()
        assert.equal(env.rt.get('fullZone'), true, where + ': fully shown')
        // The popup has not slid away from under the cursor.
        env.rt.onTick()
        assert.equal(env.rt.get('retracted'), false, where + ': still up on the next tick')
        assert.equal(env.rt.get('fullZone'), true, where + ': still fully shown on the next tick')
        assert.equal(env.rt.get('highlightedZone'), '', where + ': off the cards, nothing selected')
    }
    env.Workspace.cursorPos = { x: g.x + 50, y: g.y + h + 8 }
    env.rt.onTick()
    assert.equal(env.rt.get('retracted'), true, 'past the margin, below the band: retracted')
})

test('defaults: beside or below the one-row popup, past showDistance, it peeks as it always has', () => {
    const env = setup()
    const w = addWindow(env)
    dragOntoCard(env, w)
    const sel = env.rt.get('zoneSelector')
    const g = sel.mapToGlobal()
    for (const [pt, where] of [[{ x: g.x - 3, y: 100 }, '3 px left of the popup'],
        [{ x: g.x + sel.width + 3, y: 100 }, '3 px right of the popup'],
        [{ x: g.x + 50, y: g.y + sel.height + 3 }, '3 px below the popup']]) {
        hoverAt(env, overTopRight(env.rt))
        assert.equal(env.rt.get('fullZone'), true, 'setup: fully shown')
        assert.ok(pt.y - 0 >= env.rt.get('showDistance') && pt.y <= env.rt.get('activationDistance'),
            'setup: ' + where + ' is in the band, past showDistance')
        env.Workspace.cursorPos = pt
        env.rt.onTick()
        assert.equal(env.rt.get('retracted'), false, where + ': in the band')
        assert.equal(env.rt.get('fullZone'), false, where + ': off the popup, past showDistance: the peek')
    }
})

test('only a fully shown popup extends the band: one on its way out is not caught', () => {
    const { env } = twoRowPopupUp()
    const sel = env.rt.get('zoneSelector')
    const g = sel.mapToGlobal()
    // Out sideways, beyond the band: the popup flies up.
    env.Workspace.cursorPos = { x: 50, y: 200 }
    env.rt.onTick()
    assert.equal(env.rt.get('retracted'), true, 'setup: outside the band, retracted')
    // The harness's slide is instant; the real one takes 150 ms, and for
    // those the popup passes through here, 40 px short of its rest.
    sel.mapToGlobal = () => ({ x: g.x, y: g.y - 40 })
    const pt = { x: g.x + 50, y: g.y - 40 + sel.height + 3 }
    assert.ok(pt.y > env.rt.get('activationDistance'), 'setup: below the band')
    env.Workspace.cursorPos = pt
    env.rt.onTick()
    assert.equal(env.rt.get('retracted'), true, 'the leaving popup does not come back under the cursor')
})

test('a reconfigure mid-drag keeps a fully shown popup up (a second row below the band)', () => {
    for (const dropBeforeTick of [true, false]) {
        const { env, w } = twoRowPopupUp()
        env.config.activationMargin = 100   // any change: KWin reconfigures
        env.rt.onSettingsChanged()
        assert.equal(env.rt.get('highlightedZone'), '', 'the selection is dropped')
        assert.equal(env.rt.get('highlightedLayout'), -1)
        assert.equal(env.rt.get('overlayZone'), '')
        assert.equal(env.timers.dwell.running, false)
        assert.equal(env.rt.get('fullZone'), true, 'the popup stays fully shown')
        if (dropBeforeTick) {
            finish(w)
            fireCommit(env)
            assert.deepEqual(env.calls, [], 'no snap without a fresh hover')
            continue
        }
        env.rt.onTick()
        assert.equal(env.rt.get('retracted'), false, 'still up on the next tick')
        assert.equal(env.rt.get('fullZone'), true, 'still fully shown on the next tick')
        assert.equal(env.rt.get('highlightedLayout'), 5, 'the card under the cursor selects afresh')
        finish(w)
        fireCommit(env)
        assert.deepEqual(env.calls, [{ slot: 'BottomLeft', window: w }])
    }
})

// A 44 px top panel: the work area starts below the screen's top edge.
test('the band never extends above the work area (a top panel\'s strip)', () => {
    const env = setup({ config: { topGap: 0 } })
    env.Workspace.clientArea = (_area, screen) => ({ ...screen.geometry, y: 44, height: 1036 })
    const w = addWindow(env)
    env.Workspace._active = w
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    w.x = 700
    assert.equal(env.rt.get('screenArea').y, 44, 'setup: the work area starts below the panel')
    const sel = env.rt.get('zoneSelector')
    // Peeking, the popup hangs from the real top edge, over the panel.
    env.Workspace.cursorPos = { x: 960, y: 44 + 100 }
    env.rt.onTick()
    assert.equal(env.rt.get('fullZone'), false, 'setup: peeking')
    let g = sel.mapToGlobal()
    assert.ok(10 >= g.y && 10 <= g.y + sel.height, 'setup: y 10 is on the peeking popup, on the panel')
    env.Workspace.cursorPos = { x: 960, y: 10 }
    env.rt.onTick()
    assert.equal(env.rt.get('retracted'), true, 'the panel strip under the peek is not band')
    // Fully shown with topGap 0, the popup's leave margin reaches 6 px up
    // onto the panel.
    hoverAt(env, { x: 960, y: 44 + 20 })
    assert.equal(env.rt.get('fullZone'), true, 'setup: fully shown')
    g = sel.mapToGlobal()
    assert.equal(g.y, 44, 'setup: resting at the work area top')
    env.Workspace.cursorPos = { x: 960, y: 41 }
    env.rt.onTick()
    assert.equal(env.rt.get('retracted'), true, 'the panel strip in the leave margin is not band')
    assert.equal(env.rt.get('highlightedZone'), '')
})

// ---- Snap Assist: snap detection, placement, ending ----
// The fake KWin tiles for real here: the quick-tile slots and Tile.manage
// put the window in its tile and emit requestedTileChanged synchronously,
// as Window::requestTile does (docs/kwin-notes.md).

const assistSetup = (opts = {}) => setup({ ...opts, config: { snapAssist: true, ...opts.config } })
const call = (env, name, ...args) => env.rt.get(name)(...args)
// The remembered group a window is in now, 0 for none.
const groupIdOf = (env, w) => call(env, 'currentGroups')[call(env, 'windowKey', w)] || 0
const st = (env, name) => env.rt.get(name)
const emptyIds = (env) => st(env, 'assistEmpty').map((z) => z.id)
// The settle wait after a snap (assistTimer) runs out.
const settle = (env) => {
    if (env.timers.assist.running) {
        env.timers.assist.running = false
        call(env, 'openAssist')
    }
}
// Meta+arrow: KWin quick-tiles the active window (one slot per zone here;
// KWin combines Meta+Left then Meta+Up into the top-left quarter).
const keySnap = (env, w, zone) => {
    env.Workspace._active = w
    env.Workspace['slotWindowQuickTile' + zone[0].toUpperCase() + zone.slice(1)]()
}
// Drop `w` on zone `zone` of card `layoutIndex`, then the commit.
const dropOnCard = (env, w, layoutIndex, zone) => {
    hoverCard(env, w, layoutIndex, zone)
    finish(w)
    fireCommit(env)
}
// KWin's own edge tiling: a drag held at the screen edge, released; KWin
// tiles the window (move already false) before announcing the finish.
const edgeSnap = (env, w, zone) => {
    env.Workspace._active = w
    startDrag(env, w)
    w.x += 200
    env.Workspace.cursorPos = { x: 2, y: 500 }
    env.rt.onTick()
    finish(w, () => env.placeInTile(w, env.tilesOf(w.output)[zone]))
}
// The window moved (Meta+Shift+arrow, sendClientToScreen) to `screen`,
// into that screen's tile for `zone`.
const moveTiled = (env, w, screen, zone) => {
    w.output = screen
    env.placeInTile(w, env.tilesOf(screen)[zone])
}
const assistEnds = (env) => env.logs.filter((l) => l.includes('assist end'))
// Snapped window `a` (left half, by keyboard) and offered windows; returns
// them with the assist open on the right half.
function openOnRight(opts) {
    const env = assistSetup(opts)
    const [a, b, c] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: the assist is open')
    assert.deepEqual(emptyIds(env), ['right'], 'setup: on the right half')
    return { env, a, b, c }
}
// Snapped window `a` dropped on the quadrants card's top-left zone, three
// offered windows: three empty quarters.
function openOnQuarters(opts) {
    const env = assistSetup(opts)
    const [a, b, c, d] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
    dropOnCard(env, a, 2, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: the assist is open')
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'setup: three quarters')
    return { env, a, b, c, d }
}

test('popup drop opens the assist on the other zones', () => {
    const env = assistSetup()
    const [a, b, c] = [addWindow(env), addWindow(env), addWindow(env)]
    dropOnCard(env, a, 0, 'left')
    assert.deepEqual(env.calls, [{ slot: 'Left', window: a }])
    assert.equal(st(env, 'assistActive'), false, 'not before KWin has applied the tile')
    assert.equal(env.timers.assist.running, true, 'the settle wait runs')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    // Lit (and taking a drop) inset by ASSIST_ZONE_GAP: 8 px from the
    // screen's edges, 4 px from the snapped half's side.
    assert.deepEqual(st(env, 'assistEmpty'), [{ id: 'right', rect: { x: 960, y: 0, width: 960, height: 1080 },
        lit: { x: 964, y: 8, width: 948, height: 1064 } }])
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'most recently used first, never the snapped one')
    assert.equal(st(env, 'assistSnapped'), a)
    assert.equal(st(env, 'assistScreen'), env.Workspace.screens[0])
    assert.equal(st(env, 'assistDesktop'), D1)
    assert.equal(st(env, 'assistTiles').right, env.tilesOf(env.Workspace.screens[0]).right)
    assert.deepEqual(st(env, 'assistPlaced'), [])
    // The zones are the dropped card's: half + quarters, dropped on its
    // top-right quarter, offers its left half and bottom-right quarter
    // (KWin's own quarter snap would offer the other three quarters).
    const q = assistSetup({ config: { layoutSlot4: 3 } })
    const qa = addWindow(q)
    addWindow(q)
    dropOnCard(q, qa, 3, 'topRight')
    settle(q)
    assert.deepEqual(emptyIds(q), ['left', 'bottomRight'])
})

test('popup drop on a half + quarters card offers its quarters over a window tiled in that half', () => {
    const env = assistSetup({ config: { layoutSlot4: 3 } })
    const [r, a, b] = [addWindow(env), addWindow(env), addWindow(env)]
    env.placeInTile(r, env.tilesOf(r.output).right)
    settle(env)
    dropOnCard(env, a, 3, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomRight'])
    assert.deepEqual(new Set(st(env, 'assistWindows')), new Set([r, b]), 'the window in that half is offered too')
    // One quarter filled: the other stays lit, still over the half.
    assert.equal(call(env, 'placeInZone', b, 'topRight'), true)
    settle(env)
    assert.deepEqual(emptyIds(env), ['bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [r])
    // The columns card keeps the half whole: taken, no assist.
    const c = assistSetup()
    const [cr, ca] = [addWindow(c), addWindow(c), addWindow(c)]
    c.placeInTile(cr, c.tilesOf(cr.output).right)
    settle(c)
    dropOnCard(c, ca, 0, 'left')
    settle(c)
    assert.equal(st(c, 'assistActive'), false)
    // KWin's edge tiling and Meta+arrow name no card: a plain half, no assist,
    // even with that card in the popup.
    for (const snap of [edgeSnap, keySnap]) {
        const k = assistSetup({ config: { layoutSlot4: 3 } })
        const [kr, ka] = [addWindow(k), addWindow(k), addWindow(k)]
        k.placeInTile(kr, k.tilesOf(kr.output).right)
        settle(k)
        snap(k, ka, 'left')
        settle(k)
        assert.equal(ka.tile, k.tilesOf(ka.output).left)
        assert.equal(st(k, 'assistActive'), false)
    }
})

test('popup drop on the columns card offers the other half over a quarter in it, that window first', () => {
    const env = assistSetup()
    const [q, b, a] = [addWindow(env), addWindow(env), addWindow(env)]
    const tiles = env.tilesOf(q.output)
    env.placeInTile(q, tiles.topRight)
    settle(env)
    dropOnCard(env, a, 0, 'left')
    settle(env)
    assert.deepEqual(emptyIds(env), ['right'])
    assert.deepEqual(st(env, 'assistWindows'), [q, b], 'q first, though b was used later')
    assert.equal(call(env, 'placeInZone', q, 'right'), true)
    settle(env)
    assert.equal(q.tile, tiles.right)
    assert.equal(st(env, 'assistActive'), false)
    // KWin's edge tiling and Meta+arrow: the empty quarter alone, as ever.
    for (const snap of [edgeSnap, keySnap]) {
        const k = assistSetup()
        const [kq, kb, ka] = [addWindow(k), addWindow(k), addWindow(k)]
        k.placeInTile(kq, k.tilesOf(kq.output).topRight)
        settle(k)
        snap(k, ka, 'left')
        settle(k)
        assert.deepEqual(emptyIds(k), ['bottomRight'])
        assert.deepEqual(st(k, 'assistWindows'), [kb])
    }
})

test('swap offer and a window in a quarter of the zone lit: never both first', () => {
    // X from the right half dropped on the left of the columns card, over Y.
    const drop = (tileQ) => {
        const env = assistSetup()
        const [y, q, c, x] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
        const tiles = env.tilesOf(x.output)
        env.placeInTile(y, tiles.left)
        if (tileQ) env.placeInTile(q, tiles.topRight)
        keySnap(env, x, 'right')
        settle(env)
        call(env, 'endAssist', 'test')
        dropOnCard(env, x, 0, 'left')
        settle(env)
        assert.deepEqual(emptyIds(env), ['right'])
        return { env, y, q, c }
    }
    // The place X left is empty: a swap, Y first.
    const s = drop(false)
    assert.equal(st(s.env, 'assistPartner'), s.y)
    assert.equal(st(s.env, 'assistWindows')[0], s.y)
    // Q shows in it: no swap, Q first; Y, under X, is offered after.
    const n = drop(true)
    assert.equal(st(n.env, 'assistPartner'), null)
    assert.deepEqual(st(n.env, 'assistWindows'), [n.q, n.c, n.y])
})

test('swap offer first, then the window in a quarter of the next zone', () => {
    // X from the bottom right dropped on the top right of "left half + right
    // quarters", over Y; Q in the top left, C used later.
    const env = assistSetup({ config: { layoutSlot4: 3 } })
    const [y, q, c, x] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
    const tiles = env.tilesOf(x.output)
    env.placeInTile(y, tiles.topRight)
    env.placeInTile(q, tiles.topLeft)
    keySnap(env, x, 'bottomRight')
    settle(env)
    call(env, 'endAssist', 'test')
    dropOnCard(env, x, 3, 'topRight')
    settle(env)
    assert.deepEqual(emptyIds(env), ['bottomRight', 'left'])
    assert.deepEqual(st(env, 'assistWindows'), [y, c, q], 'the swap first; Q is not in the zone holding the cards')
    assert.equal(call(env, 'placeInZone', y, 'bottomRight'), true)
    settle(env)
    assert.deepEqual(emptyIds(env), ['left'])
    assert.deepEqual(st(env, 'assistWindows'), [q, c], 'now it is')
})

test('auto swap into a quarter: the card\'s half around it stays dark', () => {
    // X from the top left dropped on the top right of "left half + right
    // quarters", over Y, which goes to the top left.
    const env = setup({ config: { snapAssist: true, autoSwap: true, layoutSlot4: 3 } })
    const tiles = env.tilesOf(env.Workspace.screens[0])
    const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, y, 'topRight')
    keySnap(env, x, 'topLeft')
    settle(env)
    call(env, 'endAssist', 'test')
    dropOnCard(env, x, 3, 'topRight')
    settle(env)
    assert.equal(y.tile, tiles.topLeft)
    assert.deepEqual(emptyIds(env), ['bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [c], 'nor is Y offered again')
    // Y gone: that place is free again, the whole half of the card.
    env.placeInTile(y, null)
    env.Workspace.stackingOrder.splice(env.Workspace.stackingOrder.indexOf(y), 1)
    env.Workspace.windowRemoved.emit(y)
    assert.equal(st(env, 'assistSwapped'), null)
    settle(env)
    assert.deepEqual(emptyIds(env), ['left', 'bottomRight'])
    // Snap Assist off: the swap leaves nothing behind.
    const off = swapPair({ autoSwap: true })
    keySnap(off.env, off.x, 'right')
    settle(off.env)
    assert.equal(off.y.tile, off.tiles.left)
    assert.deepEqual(st(off.env, 'assistExcluded'), [])
})

test('KWin edge snap opens the assist', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    edgeSnap(env, a, 'left')
    assert.deepEqual(env.calls, [], 'KWin tiled it, the popup does not snap')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['right'])
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

// Window::finishInteractiveMoveResize(cancel): moveResize(initial geometry),
// then setQuickTileMode(initial mode) requests the original tile again.
// The window was untiled to its restore size on the first step, so that
// moveResize is a size change: XdgSurfaceWindow::moveResizeInternal only
// schedules a configure, and the position follows the client's ack, after
// the finish. Either way the window is back in the tile it started in.
test('an Escape cancel restoring a tile opens nothing', () => {
    for (const positionBack of [false, true]) {
        const env = assistSetup()
        const [a] = [addWindow(env), addWindow(env)]
        keySnap(env, a, 'left')
        settle(env)
        call(env, 'endAssist', 'test')
        const tile = a.tile
        const start = { x: a.x, y: a.y }
        startDrag(env, a)
        env.placeInTile(a, null) // untiled on the first step, move still true
        a.x += 300
        env.Workspace.cursorPos = { x: 1200, y: 600 }
        env.rt.onTick()
        finish(a, () => {
            if (positionBack) {
                a.x = start.x
                a.y = start.y
            }
            env.placeInTile(a, tile)
        })
        assert.equal(env.timers.assist.running, false, 'position back: ' + positionBack)
        settle(env)
        assert.equal(st(env, 'assistActive'), false, 'position back: ' + positionBack)
    }
})

// The same zone on another monitor is another tile: a snap.
test('a tiled window dragged to the same zone on another monitor opens the assist there', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const a = addWindow(env)
    addWindow(env, { output: B, x: 2300 })
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), false, 'setup: nothing to offer on A')
    env.Workspace._active = a
    startDrag(env, a)
    env.placeInTile(a, null)
    a.x += 1500
    env.Workspace.cursorPos = { x: 1922, y: 500 }
    env.rt.onTick()
    finish(a, () => {
        a.output = B
        env.placeInTile(a, env.tilesOf(B).left)
    })
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(st(env, 'assistScreen'), B)
    assert.deepEqual(emptyIds(env), ['right'])
})

test('keyboard snap opens the assist, a move to another monitor in the same zone does not', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const [a, b] = [addWindow(env), addWindow(env)]
    addWindow(env, { output: B, x: 2300 })
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['right'])
    assert.deepEqual(st(env, 'assistWindows'), [b], 'only this monitor\'s windows')
    // Meta+Shift+Right: same zone on B. The snapped window left its tile
    // (the assist ends), and it is a move, not a snap.
    moveTiled(env, a, B, 'left')
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(env.timers.assist.running, false, 'no new snap')
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    // A repeated Meta+Left sending it on to the other side of B is a snap.
    moveTiled(env, a, B, 'right')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(st(env, 'assistScreen'), B)
    assert.deepEqual(emptyIds(env), ['left'])
    assert.equal(st(env, 'assistEmpty')[0].rect.x, 1920)
})

// On Wayland a window KWin sends on to a monitor of another size changes
// `output` only once the client acks (tests/kwin s_assist_next_monitor_slow_client):
// the assist's monitor is the one its tile tree covers.
test('a snap sent on to the next monitor opens there before the window\'s output follows', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const [b, a] = [addWindow(env), addWindow(env)]
    const d = addWindow(env, { output: B, x: 2200 })
    keySnap(env, a, 'right')
    settle(env)
    call(env, 'endAssist', 'click')
    // KWin's Meta+Right again: the same window into B's left tile, its
    // output still A (the client has not acked the new size).
    env.placeInTile(a, env.tilesOf(B).left)
    settle(env)
    assert.equal(a.output, A, 'setup: the output has not followed')
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(st(env, 'assistScreen'), B, 'the monitor its tile is on')
    assert.deepEqual(st(env, 'assistWindows'), [d], 'that monitor\'s windows')
    assert.notEqual(st(env, 'assistWindows')[0], b)
})

test('setting off opens nothing', () => {
    const env = setup()
    const [a, b, c] = [addWindow(env), addWindow(env), addWindow(env)]
    assert.equal(st(env, 'snapAssist'), false, 'off by default')
    dropOnCard(env, a, 0, 'left')
    edgeSnap(env, b, 'right')
    keySnap(env, c, 'topLeft')
    assert.equal(env.timers.assist.running, false)
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    assert.deepEqual(env.manages, [])
    assert.deepEqual(env.raises, [])
    assert.ok(!env.logs.some((l) => l.includes('assist')), 'not even a log line')
})

// With the setting off a tile change does no Snap Assist work: no window's
// zone is remembered. Turned on by a reconfigure, the zone of every window
// is known at once, so a move that keeps the zone is still no snap.
test('setting off remembers no zones; turned on, it knows every window\'s zone', () => {
    const [A, B] = twoScreens()
    const env = setup({ screens: [A, B] })
    const [a, b] = [addWindow(env), addWindow(env)]
    addWindow(env)
    keySnap(env, a, 'left')
    assert.deepEqual(st(env, 'lastQuickZones'), {}, 'nothing remembered with the setting off')
    env.config.snapAssist = true
    env.rt.onSettingsChanged()
    // Meta+Shift+Right: the same zone on B is a move, not a snap.
    moveTiled(env, a, B, 'left')
    assert.equal(env.timers.assist.running, false, 'a move kept in its zone is no snap')
    // A zone change is.
    keySnap(env, b, 'right')
    assert.equal(env.timers.assist.running, true, 'a keyboard snap')
    // Turned off again: forgotten, and nothing waits.
    env.config.snapAssist = false
    env.rt.onSettingsChanged()
    assert.deepEqual(st(env, 'lastQuickZones'), {})
    assert.equal(env.timers.assist.running, false)
})

test('KWin\'s tiles are let go once the popup is hidden, not during the fly-out', () => {
    const env = setup()
    const tiled = addWindow(env)
    env.tilesOf(env.Workspace.screens[0]).left.manage(tiled)
    const w = addWindow(env)
    startDrag(env, w)
    assert.ok(env.rt.get('quickTiles'), 'setup: found through the tiled window')
    env.Workspace.cursorPos = { x: 960, y: 900 }
    env.rt.onTick()
    finish(w)
    assert.ok(env.rt.get('quickTiles'), 'kept while the popup flies out')
    assert.equal(env.timers.hide.running, true)
    env.rt.get('hidePopup')()
    assert.equal(env.rt.get('quickTiles'), null)
    assert.equal(env.rt.get('visible'), false)
    // A snap hides it at once.
    const other = addWindow(env)
    dragOntoCard(env, other)
    finish(other)
    assert.equal(env.rt.get('quickTiles'), null)
})

test('turning Snap Assist on remembers no closing window', () => {
    const env = setup()
    const open = addWindow(env), closing = addWindow(env)
    const tiles = env.tilesOf(env.Workspace.screens[0])
    tiles.left.manage(open)
    tiles.right.manage(closing)
    closing.deleted = true   // still in the stack, with its tile, until its animation ends
    env.config.snapAssist = true
    env.rt.onSettingsChanged()
    assert.deepEqual(Object.keys(st(env, 'lastQuickZones')), [open.internalId])
})

// lastQuickZones is keyed by window: a quick-tiled window closing (no
// requestedTileChanged then: Window::requestTile returns early for a
// deleted window) must leave no entry behind, or it grows with every
// window ever tiled. The sizes line reports it with the assist's lists.
test('a quick-tiled window closing leaves no remembered zone', () => {
    const env = assistSetup()
    const [b, a] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    keySnap(env, b, 'right')
    assert.deepEqual(Object.values(st(env, 'lastQuickZones')).map((e) => e.zone).sort(), ['left', 'right'], 'setup: both remembered')
    a.deleted = true
    a.tile.windows = a.tile.windows.filter((x) => x !== a)
    env.Workspace.stackingOrder = env.Workspace.stackingOrder.filter((x) => x !== a)
    env.Workspace.windowRemoved.emit(a)
    assert.deepEqual(st(env, 'lastQuickZones'), { [b.internalId]: { zone: 'right', tile: b.tile } })
    const sizes = env.logs.filter((l) => l.includes('sizes removed')).at(-1)
    assert.match(sizes, /lastQuickZones=1 maximizedFromZones=0 groupHooks=0 groupMemory=0 assistWindows=\d+ assistBadges=\d+ assistPlaced=/)
})

test('no other window opens nothing', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const a = addWindow(env)
    // Not offerable: another monitor, minimized, another desktop, skips the
    // switcher (our own windows), not resizable.
    addWindow(env, { output: B, x: 2300 })
    addWindow(env).minimized = true
    addWindow(env, { desktops: [D2] })
    addWindow(env).skipSwitcher = true
    addWindow(env).resizeable = false
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    // A full screen of zones: no empty zone, nothing to show either.
    const full = assistSetup()
    const [x, y] = [addWindow(full), addWindow(full)]
    keySnap(full, y, 'right')
    keySnap(full, x, 'left')
    addWindow(full)
    settle(full)
    assert.equal(st(full, 'assistActive'), false)
})

test('a tile holding only a minimized window or another desktop\'s window is empty', () => {
    const env = assistSetup()
    const [a, b, c, d] = [addWindow(env), addWindow(env), addWindow(env, { desktops: [D2] }), addWindow(env)]
    env.placeInTile(b, env.tilesOf(env.Workspace.screens[0]).topRight)
    b.minimized = true
    env.placeInTile(c, env.tilesOf(env.Workspace.screens[0]).bottomRight)
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(emptyIds(env), ['right'])
    assert.deepEqual(st(env, 'assistWindows'), [d])
    // A window there that is shown occupies its quarter.
    call(env, 'endAssist', 'test')
    b.minimized = false
    keySnap(env, a, 'top')
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(emptyIds(env), ['bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [d])
})

test('the scope and minimized settings widen what is offered, here-windows first', () => {
    const env = assistSetup({ config: { snapAssistScope: 1, snapAssistMinimized: true } })
    const [a, b, c, d] = [addWindow(env), addWindow(env, { desktops: [D2] }), addWindow(env), addWindow(env)]
    c.minimized = true
    keySnap(env, a, 'left')
    settle(env)
    // Any desktop here and minimized: d (here) first, then b (desktop 2) and c (minimized), most recent first.
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b])
    call(env, 'endAssist', 'test')
    env.config.snapAssistScope = 0
    env.config.snapAssistMinimized = false
    env.rt.onSettingsChanged()
    keySnap(env, a, 'top')
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [d])
})

// tests/kwin s_assist_reconfigure_refreshes_offer.
test('a reconfigure changing the scope or minimized setting changes the open assist\'s cards at once', () => {
    const env = assistSetup()
    const [a, b, c, d] = [addWindow(env), addWindow(env, { desktops: [D2] }), addWindow(env), addWindow(env)]
    c.minimized = true
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [d], 'setup: the defaults')
    env.config.snapAssistScope = 1
    env.rt.onSettingsChanged()
    assert.deepEqual(st(env, 'assistWindows'), [d, b], 'any desktop')
    env.config.snapAssistMinimized = true
    env.rt.onSettingsChanged()
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b], 'and minimized')
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(env.Workspace.activeWindow, a)
})

test('each offered window carries its badges, in card order, logged on every refresh', () => {
    const env = assistSetup({ config: { snapAssistScope: 1, snapAssistMinimized: true } })
    const two = { id: 'd2', name: 'Desktop 2' }
    const [a, b, c, d] = [addWindow(env), addWindow(env, { desktops: [two] }), addWindow(env), addWindow(env)]
    ;[a, b, c, d].forEach((w, i) => { w.caption = 'ABCD'[i] })
    c.minimized = true
    const offers = () => env.logs.filter((l) => l.includes('assist offer'))
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b])
    assert.deepEqual(st(env, 'assistBadges'), [[], ['Minimized'], ['Desktop 2']], 'one list per card, same order')
    assert.equal(offers().at(-1), '[kde-snap-overlay] assist offer [["D",[]],["C",["Minimized"]],["B",["Desktop 2"]]]')
    c.minimized = false
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b])
    assert.deepEqual(st(env, 'assistBadges'), [[], [], ['Desktop 2']], 'the badges follow a refresh')
    assert.equal(offers().at(-1), '[kde-snap-overlay] assist offer [["D",[]],["C",[]],["B",["Desktop 2"]]]')
    call(env, 'endAssist', 'test')
    assert.deepEqual(st(env, 'assistBadges'), [])
})

// The assist's own windows (internal: KWin's InternalWindow keeps pid -1)
// go on its desktop and get none of the per-window hooks, which could never
// act for them; a client window with such a title is hooked up as any other.
// tests/kwin s_assist_new_window_offered.
test('a window opening during the assist is offered; the assist\'s own windows refresh nothing', () => {
    const { env, a, b, c } = openOnRight()
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'setup')
    let refreshes = 0
    const refresh = st(env, 'refreshAssist')
    env.rt.set('refreshAssist', function () { refreshes++; return refresh() })
    const ours = mkWindow(env.Workspace)
    // KWin's InternalWindow is skip-switcher, so never offered either.
    Object.assign(ours, { pid: -1, caption: 'kde-snap-overlay assist drag', skipSwitcher: true })
    env.Workspace.windowAdded.emit(ours)
    assert.equal(refreshes, 0, 'no refresh for our own window')
    const n = addWindow(env)
    assert.equal(refreshes, 1)
    assert.deepEqual(st(env, 'assistWindows'), [n, c, b], 'the new window is offered, most recent first')
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(env.Workspace.activeWindow, a)
})

test('the assist\'s own windows get no per-window hooks', () => {
    const { env } = openOnRight()
    const ours = mkWindow(env.Workspace)
    Object.assign(ours, { pid: -1, caption: 'kde-snap-overlay assist right' })
    env.Workspace.windowAdded.emit(ours)
    assert.deepEqual(ours.desktops, [D1], 'kept on the assist\'s desktop')
    for (const s of ['interactiveMoveResizeStarted', 'interactiveMoveResizeFinished', 'requestedTileChanged',
        'maximizedAboutToChange', 'minimizedChanged', 'desktopsChanged']) {
        assert.equal(ours[s].hs.length, 0, s + ' not connected')
    }
    assert.equal(ours.outputChanged.hs.length, 1, 'only keepOnAssistDesktop follows its output')
    assert.notEqual(ours.keepAbove, true, 'a zone window is not keep-above')
    // The drag copy is keep-above: KWin's Slide Back skips keep-above
    // windows, so raising it over the zone windows slides none of them
    // (tests/kwin s_assist_drag_slide_back).
    const copy = mkWindow(env.Workspace)
    Object.assign(copy, { pid: -1, caption: 'kde-snap-overlay assist drag' })
    env.Workspace.windowAdded.emit(copy)
    assert.equal(copy.keepAbove, true, 'the drag copy is keep-above')
    assert.deepEqual(copy.desktops, [D1], 'and kept on the assist\'s desktop')
    const client = mkWindow(env.Workspace)
    Object.assign(client, { pid: 4242, caption: 'kde-snap-overlay assist drag', desktops: [D1, D2] })
    env.Workspace.windowAdded.emit(client)
    assert.notEqual(client.keepAbove, true, 'a client window titled so is left alone')
    assert.equal(client.interactiveMoveResizeStarted.hs.length, 1, 'a client window gets its hooks')
    // Not kept on the assist's desktop: a client's desktops are its own.
    assert.deepEqual(client.desktops, [D1, D2], 'a client window\'s desktops left alone')
    assert.equal(client.outputChanged.hs.length, 1, 'and no desktop follower on its output')
})

// An equal list assigned again still notifies (SnapAssist drops a card
// drag, every zone window and card re-evaluates): a refresh that finds the
// same zones, windows and badges keeps the lists it has, and one that
// changes only the badges keeps the windows. Each refresh is still logged
// (the test bed reads it).
test('a refresh keeps the offer\'s lists that did not change', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B], perOutputDesktops: { A: D1, B: D1 },
        config: { snapAssistScope: 2 } })
    const two = { id: 'd2', name: 'Desktop 2' }
    const [a, b, c] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    const offers = () => env.logs.filter((l) => l.includes('assist offer')).length
    const [empty, windows, badges, logged] = [st(env, 'assistEmpty'), st(env, 'assistWindows'),
        st(env, 'assistBadges'), offers()]
    assert.deepEqual(windows, [c, b], 'setup: two cards')
    // Scope 2 works the offer out again when another monitor switches desktop.
    env.Workspace.currentDesktopChanged.emit(D1, D2, B)
    assert.equal(offers(), logged + 1, 'setup: refreshed')
    assert.equal(st(env, 'assistEmpty'), empty, 'the same zones: the list kept')
    assert.equal(st(env, 'assistWindows'), windows, 'the same windows: the list kept')
    assert.equal(st(env, 'assistBadges'), badges, 'the same badges: the list kept')
    // Only the badges change: with scope 1 (this monitor, any desktop) an
    // offered window taken to another desktop is still offered, badged.
    env.config.snapAssistScope = 1
    env.rt.onSettingsChanged()
    call(env, 'refreshAssist')
    assert.equal(st(env, 'assistWindows'), windows, 'setup: still the same windows')
    b.desktops = [two]
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'setup: b still offered, now from desktop 2')
    assert.deepEqual(st(env, 'assistBadges'), [[], ['Desktop 2']], 'the new badges shown')
    assert.equal(st(env, 'assistWindows'), windows, 'the same windows: the list kept')
    assert.equal(st(env, 'assistEmpty'), empty, 'the same zones: the list kept')
    // A window going: a new list of windows.
    env.Workspace.windowRemoved.emit(c)
    assert.deepEqual(st(env, 'assistWindows'), [b])
    assert.notEqual(st(env, 'assistWindows'), windows)
})

// Layered tiling: A left and C right, then D snapped to the top-left quarter
// over A. Only the visible top layer occupies its zone, so the bottom-left
// quarter (A showing through) is empty and A, covered, is offered.
test('a window covered by a newer snap is offered and its visible quarter lights', () => {
    const env = assistSetup()
    const [a, c, d] = [addWindow(env), addWindow(env), addWindow(env)]
    const tiles = env.tilesOf(env.Workspace.screens[0])
    env.placeInTile(a, tiles.left)
    env.placeInTile(c, tiles.right)
    keySnap(env, d, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['bottomLeft'])
    assert.deepEqual(st(env, 'assistWindows'), [a], 'the covered window, not C on top of its half')
    assert.equal(call(env, 'placeInZone', a, 'bottomLeft'), true)
    assert.deepEqual(env.manages, [{ zone: 'bottomLeft', window: a }])
    assert.equal(a.tile, tiles.bottomLeft)
    assert.equal(st(env, 'assistActive'), false, 'every zone filled')
    assert.ok(assistEnds(env).at(-1).includes('done'))
    assert.equal(env.Workspace.activeWindow, a)
})

test('of two windows in the same half, the upper one occupies it and the lower one is offered', () => {
    const env = assistSetup()
    // Y first, so X is above it in the stacking order.
    const [y, x, d] = [addWindow(env), addWindow(env), addWindow(env)]
    const tiles = env.tilesOf(env.Workspace.screens[0])
    env.placeInTile(y, tiles.left)
    env.placeInTile(x, tiles.left)
    keySnap(env, d, 'topRight')
    settle(env)
    assert.deepEqual(emptyIds(env), ['bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [y], 'the covered Y, not X on top of the half')
})

// Defensive: KWin lists a window in one tile per desktop at most (Tile::manage
// evacuates every root of that desktop first), but should a window be listed
// in several, its own tile decides its zone.
test('defensive: a window listed in several quick tiles counts in the zone of its own tile', () => {
    const env = assistSetup()
    const [c, b, d] = [addWindow(env), addWindow(env), addWindow(env)]
    const tiles = env.tilesOf(env.Workspace.screens[0])
    env.placeInTile(c, tiles.bottomLeft)
    tiles.right.windows = tiles.right.windows.concat([c]) // listed there too
    keySnap(env, d, 'topLeft')
    settle(env)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomRight'], 'C holds the bottom-left quarter, not the right half')
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

test('clicking a card places it with Tile.manage and raises it without activating', () => {
    const { env, a, b, c, d } = openOnQuarters()
    assert.equal(env.Workspace.activeWindow, a)
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b])
    assert.equal(call(env, 'placeInZone', c, 'topRight'), true)
    assert.deepEqual(env.manages, [{ zone: 'topRight', window: c }])
    assert.equal(c.tile, env.tilesOf(env.Workspace.screens[0]).topRight)
    assert.deepEqual(env.raises, [c])
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistPlaced'), [c])
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'the cards move to the next empty zone')
    assert.deepEqual(st(env, 'assistWindows'), [d, b])
    assert.deepEqual(env.calls.filter((x) => x.slot), [{ slot: 'TopLeft', window: a }], 'no quick-tile slot for a placement')
    // Not offered, or not an empty zone: refused without asking KWin.
    assert.equal(call(env, 'placeInZone', a, 'bottomLeft'), false)
    assert.equal(call(env, 'placeInZone', b, 'topRight'), false)
    assert.equal(env.manages.length, 1)
})

test('filling the last zone activates the last window placed', () => {
    const { env, b, c, d } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    call(env, 'placeInZone', d, 'bottomRight')
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['bottomLeft'])
    call(env, 'placeInZone', c, 'bottomLeft')
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(env.Workspace.activeWindow, c)
    assert.deepEqual(st(env, 'assistEmpty'), [])
    assert.deepEqual(st(env, 'assistWindows'), [])
    assert.deepEqual(st(env, 'assistPlaced'), [])
    assert.equal(st(env, 'assistSnapped'), null)
    // Nothing left to offer after a placement ends it the same way.
    const one = assistSetup()
    const [x, y] = [addWindow(one), addWindow(one)]
    dropOnCard(one, x, 2, 'topLeft')
    settle(one)
    call(one, 'placeInZone', y, 'bottomRight')
    assert.equal(st(one, 'assistActive'), false)
    assert.equal(one.Workspace.activeWindow, y)
    assert.ok(assistEnds(one).at(-1).includes('done'))
})

// On Wayland a placed window takes its tile's geometry only once the client
// acks; until then the window behind it shows there. Under focus follows
// mouse the pointer, resting on the card just clicked, would land on that
// window (tests/kwin: s_assist_ffm_cross_to_cards).
test('a placed window\'s zone stays lit until KWin has applied its tile', () => {
    const { env, a, b, c, d } = openOnQuarters()
    c.deferGeometry = true
    assert.equal(call(env, 'placeInZone', c, 'topRight'), true)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'still lit before the ack')
    assert.equal(call(env, 'placeInZone', d, 'bottomLeft'), false, 'no second pick meanwhile')
    assert.equal(env.manages.length, 1)
    c.x += 10
    c.frameGeometryChanged.emit()
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'a geometry short of the tile')
    env.applyTile(c)
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'moved on at the ack')
    assert.deepEqual(st(env, 'assistWindows'), [d, b])
    assert.equal(env.timers.arrive.running, false)
    // One that never fills its tile (a maximum size): moved on at the timeout.
    d.deferGeometry = true
    call(env, 'placeInZone', d, 'bottomLeft')
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'])
    assert.equal(env.timers.arrive.running, true)
    env.timers.arrive.running = false
    call(env, 'onAssistArrival', true)
    assert.deepEqual(emptyIds(env), ['bottomRight'])
    // The last placement: done (and the activation) at the ack.
    b.deferGeometry = true
    call(env, 'placeInZone', b, 'bottomRight')
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated before the ack')
    env.applyTile(b)
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(env.Workspace.activeWindow, b)
    // Ended meanwhile: the wait goes with it.
    const other = openOnQuarters()
    other.c.deferGeometry = true
    call(other.env, 'placeInZone', other.c, 'topRight')
    other.env.Workspace.activeWindow = other.d
    assert.equal(st(other.env, 'assistActive'), false)
    assert.equal(other.env.timers.arrive.running, false)
    assert.equal(st(other.env, 'assistArriving'), null)
    other.env.applyTile(other.c)
    assert.equal(other.env.Workspace.activeWindow, other.d, 'a late ack activates nothing')
    // Closed meanwhile: moved on.
    const closing = openOnQuarters()
    closing.c.deferGeometry = true
    call(closing.env, 'placeInZone', closing.c, 'topRight')
    closing.c.tile.windows = closing.c.tile.windows.filter((x) => x !== closing.c)
    closing.env.Workspace.stackingOrder = closing.env.Workspace.stackingOrder.filter((x) => x !== closing.c)
    closing.env.Workspace.windowRemoved.emit(closing.c)
    assert.deepEqual(emptyIds(closing.env), ['topRight', 'bottomLeft', 'bottomRight'])
    assert.equal(st(closing.env, 'assistArriving'), null)
})

// A QML Timer fires on the animation tick, so assistArriveTimer runs out
// about 308 ms after a placement (tests/kwin, docs/kwin-notes.md): a pick
// past the 300 ms the contract promises is taken by the clock.
test('a pick 300 ms or more after a placement is taken though the arrival timer has not fired yet', () => {
    const realNow = Date.now
    let now = 1000000
    Date.now = () => now
    try {
        const { env, b, c, d } = openOnQuarters()
        c.deferGeometry = true
        assert.equal(call(env, 'placeInZone', c, 'topRight'), true)
        now += 290
        assert.equal(call(env, 'placeInZone', d, 'bottomLeft'), false, '290 ms after: inside the wait, ignored')
        assert.equal(env.manages.length, 1)
        now += 15
        assert.equal(env.timers.arrive.running, true, 'setup: the timer has not fired')
        assert.equal(call(env, 'placeInZone', d, 'bottomLeft'), true, '305 ms after: taken')
        assert.deepEqual(env.manages.map((m) => m.zone), ['topRight', 'bottomLeft'])
        assert.equal(st(env, 'assistArriving'), null)
        assert.equal(env.timers.arrive.running, false)
        assert.deepEqual(emptyIds(env), ['bottomRight'], 'c counts in its zone once its wait is over')
        assert.deepEqual(st(env, 'assistWindows'), [b])
    } finally {
        Date.now = realNow
    }
})

test('a focus change to another window ends it with nothing activated', () => {
    const { env, b, c, d } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    env.Workspace.activeWindow = d
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(env.Workspace.activeWindow, d, 'the window the user chose keeps the focus')
    assert.ok(assistEnds(env).at(-1).includes('focus'))
    assert.equal(call(env, 'placeInZone', c, 'bottomLeft'), false, 'nothing is placed after it ended')
    assert.equal(env.manages.length, 1)
})

test('focus moving to a placed window does not end it', () => {
    const { env, b, c } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    env.Workspace.activeWindow = b // e.g. under the pointer, focus follows mouse
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(call(env, 'placeInZone', c, 'bottomLeft'), true)
    assert.equal(st(env, 'assistActive'), true)
    env.Workspace.activeWindow = c
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(assistEnds(env).length, 0)
})

// Per-output desktops: A shows D1, B shows D3. A window on B's desktop is
// offered with scope 2 (each screen's current desktop); once B switches, it
// is no longer on what B shows, so the cards follow. The assist's own
// screen switching ends it (next test).
// KWin hands the focus on (activateNextWindow) before it announces that
// the focused window closed (marked deleted first): a placed window closing
// with the focus hands it to the snapped window, which ends nothing
// (tests/kwin s_assist_placed_focused_closes). A user's own click on it
// still does.
test('the focus handed back to the snapped window by a placed one closing ends nothing', () => {
    const { env, a, b } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    env.Workspace.activeWindow = b
    assert.equal(st(env, 'assistActive'), true, 'setup: the placed b took the focus')
    b.deleted = true
    env.Workspace.activeWindow = a
    assert.equal(st(env, 'assistActive'), true, 'closing: still open')
    b.tile.windows = b.tile.windows.filter((x) => x !== b)
    env.Workspace.windowRemoved.emit(b)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'its zone lit again')
    // A click on the snapped window while a placed one has the focus ends it.
    const u = openOnQuarters()
    call(u.env, 'placeInZone', u.b, 'topRight')
    u.env.Workspace.activeWindow = u.b
    u.env.Workspace.activeWindow = u.a
    assert.equal(st(u.env, 'assistActive'), false)
    assert.ok(assistEnds(u.env).at(-1).includes('focus'))
})

// Under a hover focus policy (anything but click to focus) KWin activates
// the window under the pointer without raising it (Window::pointerEnterEvent
// → Workspace::requestDelayFocus → requestFocus), and a click raises it: a
// window without the focus is focused on the press and raised on the
// release by default (MouseActivateRaiseOnReleaseAndPassClick), or raised
// then focused on the press (MouseActivateRaiseAndPassClick); the active one
// is raised on the press by clickRaise; autoraise raises too. Only a raise
// ends the assist there.
// Raise `w` as Workspace::raiseWindow does: on top of the stacking order,
// every window whose place changed told so (Window::stackingOrderChanged).
function raise(env, w) {
    const before = env.Workspace.stackingOrder.slice()
    env.Workspace.stackingOrder = before.filter((x) => x !== w).concat([w])
    env.Workspace.stackingOrder.forEach((x, i) => { if (before[i] !== x) x.stackingOrderChanged.emit() })
}
// The active window's place in the stacking order changed: main.qml's
// Connections on Workspace.activeWindow, connected only while an assist
// is open under a hover focus policy.
const restacked = (env) => call(env, 'onActiveRestacked')
// Focus follows mouse; the snapped `a` on top (its drag raised it) and
// dropped top-left, b, c and d offered.
function openHover(focusPolicy = 1) {
    const env = assistSetup({ focusPolicy })
    const [b, c, d, a] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
    dropOnCard(env, a, 2, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: the assist is open')
    assert.equal(env.Workspace.stackingOrder.at(-1), a, 'setup: a on top')
    assert.equal(env.Workspace.activeWindow, a, 'setup: a has the focus')
    return { env, a, b, c, d }
}

test('focus follows mouse: hovering other windows does not end it, the snapped one again included', () => {
    for (const policy of [1, 2, 3]) {
        const { env, a, b, c } = openHover(policy)
        env.Workspace.activeWindow = c
        assert.equal(st(env, 'assistActive'), true, 'hovering c (not raised) ends nothing, policy ' + policy)
        env.Workspace.activeWindow = b
        env.Workspace.activeWindow = null // focus strictly under mouse: over the desktop or our zones
        assert.equal(st(env, 'assistActive'), true, 'nor hovering b or nothing')
        // Back over the snapped window: on top all along, so not raised now.
        env.Workspace.activeWindow = a
        restacked(env)
        assert.equal(st(env, 'assistActive'), true, 'hovering the snapped window, on top already, ends nothing')
        assert.equal(assistEnds(env).length, 0)
        assert.equal(call(env, 'placeInZone', b, 'topRight'), true, 'the assist still places')
    }
})

test('focus follows mouse: a click raising another window ends it', () => {
    // A click on a window without the focus, raised on the press
    // (Activate, raise and pass click): raised, then activated.
    const { env, c } = openHover()
    raise(env, c)
    restacked(env) // the snapped a, still active, moved down: not on top
    assert.equal(st(env, 'assistActive'), true, 'setup: a raise alone ends nothing')
    env.Workspace.activeWindow = c
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('focus'))
    assert.equal(env.Workspace.activeWindow, c, 'nothing else activated')
    // A click on a window without the focus by default (activated on the
    // press, raised on the release), on the window that took the focus
    // under the pointer (clickRaise), or autoraise: raised while it has
    // the focus.
    const h = openHover()
    h.env.Workspace.activeWindow = h.c
    assert.equal(st(h.env, 'assistActive'), true, 'setup: hovering c ends nothing')
    raise(h.env, h.c)
    restacked(h.env)
    assert.equal(st(h.env, 'assistActive'), false)
    assert.ok(assistEnds(h.env).at(-1).includes('focus'))
    // The snapped window, still focused, clicked once a placement raised
    // another over it (clickRaise).
    const k = openHover()
    call(k.env, 'placeInZone', k.b, 'topRight')
    raise(k.env, k.b)
    restacked(k.env)
    assert.equal(st(k.env, 'assistActive'), true, 'setup: covered by the placed b')
    raise(k.env, k.a)
    restacked(k.env)
    assert.equal(st(k.env, 'assistActive'), false, 'a click raising the focused snapped window ends it')
    // The snapped window clicked once a placement raised another over it.
    const s = openHover()
    call(s.env, 'placeInZone', s.b, 'topRight')
    raise(s.env, s.b) // Workspace.raiseWindow(b): the fake only records it
    restacked(s.env)
    s.env.Workspace.activeWindow = s.c
    s.env.Workspace.activeWindow = s.a
    assert.equal(st(s.env, 'assistActive'), true, 'setup: hovering a, under b, ends nothing')
    raise(s.env, s.a)
    restacked(s.env)
    assert.equal(st(s.env, 'assistActive'), false, 'a click into the snapped window ends it')
})

test('focus follows mouse: a window on top of its layer counts its own transients, not other layers', () => {
    const { env, c, d } = openHover()
    // A keep-above window (its own layer) and c's dialog stay above c.
    d.layer = 3
    raise(env, d)
    const dialog = addWindow(env)
    dialog.transientFor = c
    raise(env, c)
    raise(env, dialog)
    restacked(env)
    assert.equal(st(env, 'assistActive'), true, 'setup')
    env.Workspace.activeWindow = c
    assert.equal(st(env, 'assistActive'), false, 'c raised to the top of its layer ends it')
})

// KWin keeps a window's dialogs above it (constrainedStackingOrder): a
// non-modal dialog of the window on top is the top of the layer, and
// hovering it, or its main window again, raises nothing.
test('focus follows mouse: hovering a dialog of the window on top, or that window again, ends nothing', () => {
    const env = assistSetup({ focusPolicy: 1 })
    const [b, c, d, a] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
    const dialog = mkWindow(env.Workspace)
    dialog.transientFor = a
    dropOnCard(env, a, 2, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: the assist is open')
    assert.equal(env.Workspace.stackingOrder.at(-1), dialog, 'setup: a\'s dialog on top, a under it')
    env.Workspace.activeWindow = dialog
    assert.equal(st(env, 'assistActive'), true, 'hovering a\'s dialog ends nothing')
    env.Workspace.activeWindow = c
    env.Workspace.activeWindow = a
    restacked(env)
    assert.equal(st(env, 'assistActive'), true, 'nor hovering a again, under its dialog')
    env.Workspace.activeWindow = d
    raise(env, b)
    env.Workspace.activeWindow = b
    assert.equal(st(env, 'assistActive'), false, 'a click raising b still ends it')
})

test('focus follows mouse: placed windows and the hand-off to the snapped window still end nothing', () => {
    const { env, a, b } = openHover()
    call(env, 'placeInZone', b, 'topRight')
    raise(env, b)
    restacked(env) // the snapped a, still focused, covered by b
    env.Workspace.activeWindow = b // under the pointer
    restacked(env)
    assert.equal(st(env, 'assistActive'), true, 'a placed window raised and focused ends nothing')
    b.deleted = true
    env.Workspace.activeWindow = a // KWin hands the focus on: no raise
    assert.equal(st(env, 'assistActive'), true, 'closing: still open')
    // b gone (the exemption with it): a, on top now without a raise, moving
    // in the stack from below (a lower window closing) ends nothing.
    env.Workspace.stackingOrder = env.Workspace.stackingOrder.filter((x) => x !== b)
    b.tile.windows = b.tile.windows.filter((x) => x !== b)
    env.Workspace.windowRemoved.emit(b)
    assert.equal(st(env, 'assistActive'), true, 'setup: b closed, the assist open')
    const lower = env.Workspace.stackingOrder[0]
    env.Workspace.stackingOrder = env.Workspace.stackingOrder.slice(1)
    lower.deleted = true
    restacked(env)
    assert.equal(st(env, 'assistActive'), true, 'a restack of the handed-back snapped window ends nothing')
})

test('click to focus: a focus change ends it, raised or not', () => {
    const { env, c } = openHover(0)
    env.Workspace.activeWindow = c
    assert.equal(st(env, 'assistActive'), false, 'any activation ends it, as always')
    const n = openHover(0)
    n.env.Workspace.activeWindow = null
    assert.equal(st(n.env, 'assistActive'), false, 'even of nothing')
})

test('main.qml watches the geometry of no window but the one being placed', () => {
    const watch = connectionsBlocks(qml).find((b) => /onFrameGeometryChanged[\s\S]*onAssistArrival\(false\)/.test(b))
    assert.ok(watch, 'no Connections calling onAssistArrival(false) on frameGeometryChanged')
    assert.match(watch, /^\s*target: popup\.assistArriving$/m)
    assert.doesNotMatch(qml, /connectSignal\(\w+, "frameGeometryChanged"/)
})

// The restack watch is connected only while an assist is open under a
// hover focus policy, to the active window.
test('main.qml watches the active window\'s restacks only during an assist, under a hover policy', () => {
    const blocks = connectionsBlocks(qml)
    const watch = blocks.find((b) => /onStackingOrderChanged[\s\S]*onActiveRestacked\(\)/.test(b))
    assert.ok(watch, 'no Connections calling onActiveRestacked() on stackingOrderChanged')
    const target = /target:\s*([^\n]+)/.exec(watch)[1]
    assert.match(target, /assistActive/)
    assert.match(target, /hoverFocus\(\)/)
    assert.match(target, /\? Workspace\.activeWindow : null$/)
    const { env } = openHover(0)
    assert.equal(call(env, 'hoverFocus'), false)
    for (const p of [1, 2, 3]) {
        env.Options.focusPolicy = p
        assert.equal(call(env, 'hoverFocus'), true, 'policy ' + p)
    }
})

function openWithWindowOnB(scope) {
    const [A, B] = twoScreens()
    const shown = { A: D1, B: D3 }
    const env = assistSetup({ screens: [A, B], perOutputDesktops: shown, config: { snapAssistScope: scope } })
    const [a, b] = [addWindow(env), addWindow(env)]
    const x = addWindow(env, { output: B, x: 2300, desktops: [D3] })
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: the assist is open')
    return { env, a, b, x, A, B, shown }
}

test('a desktop switch on another screen refreshes what the scope offers', () => {
    const { env, b, x, B, shown } = openWithWindowOnB(2)
    assert.deepEqual(st(env, 'assistWindows'), [b, x], 'setup: x on B\'s desktop is offered')
    shown.B = D2
    env.Workspace.currentDesktopChanged.emit(D3, D2, B)
    assert.equal(st(env, 'assistActive'), true, 'the assist stays')
    assert.deepEqual(st(env, 'assistWindows'), [b], 'x is no longer on what B shows')
    assert.equal(assistEnds(env).length, 0)
})

test('a desktop switch on another screen changes nothing with the default scope', () => {
    const { env, b, B, shown } = openWithWindowOnB(0)
    assert.deepEqual(st(env, 'assistWindows'), [b])
    env.rt.set('refreshAssist', () => assert.fail('no refresh for scope 0'))
    shown.B = D2
    env.Workspace.currentDesktopChanged.emit(D3, D2, B)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

test('desktop switch, new drag and the snapped window leaving its tile end it', () => {
    // A desktop switch on the assist's monitor; one on another monitor does not.
    const [A, B] = twoScreens()
    let { env } = openOnRight({ screens: [A, B] })
    env.Workspace.currentDesktopChanged.emit(D1, D2, B)
    assert.equal(st(env, 'assistActive'), true, 'another monitor\'s desktop')
    env.Workspace.currentDesktopChanged.emit(D1, D2, A)
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('desktop'))
    // Without per-output desktops KWin names no output.
    ;({ env } = openOnRight())
    env.Workspace.currentDesktopChanged.emit(D1)
    assert.equal(st(env, 'assistActive'), false)
    // A new drag.
    let c
    ;({ env, c } = openOnRight())
    startDrag(env, c)
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('drag'))
    // The snapped window untiled (or maximized: KWin untiles it).
    let a
    ;({ env, a } = openOnRight())
    env.placeInTile(a, null)
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('snapped'))
    // Monitors changing, and the setting turned off by a reconfigure.
    ;({ env } = openOnRight())
    env.Workspace.screensChanged.emit()
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('screens'))
    ;({ env, a } = openOnRight())
    env.rt.onSettingsChanged()
    assert.equal(st(env, 'assistActive'), true, 'a reconfigure that keeps it on')
    env.config.snapAssist = false
    env.rt.onSettingsChanged()
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('setting'))
    assert.equal(env.Workspace.activeWindow, a, 'none of these activates anything')
})

// Escape closes Snap Assist: a global shortcut that exists only while it is
// open (an Instantiator on assistActive), so Escape reaches the apps the
// rest of the time (tests/kwin s_assist_escape_closes).
test('main.qml: Escape ends the assist through a shortcut held only while it is open', () => {
    const m = qml.match(/\n(\s*)Instantiator \{\n([\s\S]*?)\n\1\}\n/)
    assert.ok(m, 'no Instantiator')
    const body = m[2]
    assert.match(body, /active:\s*popup\.assistEscapeHeld\s*\n/, 'the shortcut must exist only while the assist is open')
    assert.match(body, /ShortcutHandler \{/)
    assert.match(body, /sequence:\s*"Escape"/)
    assert.match(body, /onActivated:\s*if \(popup\.assistActive\) popup\.endAssist\("escape"\)/)
})

// The Escape handler is held from the assist opening until a pass after it
// ends: a new snap replacing an open assist (one call) keeps the same one,
// since a destroyed handler's late removal would unregister the key under
// a new one (docs/kwin-notes.md).
test('Escape stays held while a new snap replaces the assist, and goes a pass after it ends', () => {
    const { env, a } = openOnRight()
    assert.equal(st(env, 'assistEscapeHeld'), true, 'held while open')
    keySnap(env, a, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: a new assist replaced the old one')
    assert.equal(st(env, 'assistEscapeHeld'), true, 'held through the replacement')
    env.runLater()
    assert.equal(st(env, 'assistEscapeHeld'), true, 'still held a pass later: the assist is open')
    call(env, 'endAssist', 'escape')
    assert.equal(st(env, 'assistEscapeHeld'), true, 'held until the next pass')
    env.runLater()
    assert.equal(st(env, 'assistEscapeHeld'), false, 'let go once ended')
})

test('an assist ended by Escape activates nothing', () => {
    const { env, a } = openOnRight()
    call(env, 'endAssist', 'escape')
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(env.Workspace._active, a, 'the snapped window keeps the focus')
    assert.ok(assistEnds(env).some((l) => l.endsWith('assist end escape')), assistEnds(env).join('; '))
})

test('closing windows mid-assist', () => {
    const { env, a, b, c, d } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    // An offered window closing: its card goes.
    env.Workspace.stackingOrder.splice(env.Workspace.stackingOrder.indexOf(d), 1)
    env.Workspace.windowRemoved.emit(d)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [c])
    // A placed window closing just leaves the bookkeeping.
    env.Workspace.windowRemoved.emit(b)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistPlaced'), [])
    // The snapped window closing ends it, nothing activated.
    env.Workspace.windowRemoved.emit(a)
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('snapped'))
    assert.equal(env.Workspace.activeWindow, a, 'no activation by the assist')
    // The last offered window closing, nothing placed: it ends quietly.
    const r = openOnRight()
    r.env.Workspace.windowRemoved.emit(r.b)
    assert.equal(st(r.env, 'assistActive'), true)
    r.env.Workspace.windowRemoved.emit(r.c)
    assert.equal(st(r.env, 'assistActive'), false)
    assert.equal(r.env.Workspace.activeWindow, r.a)
})

// KWin's tiles drop a closing window before the script hears of it: each
// Tile connected to Workspace::windowRemoved first (Tile::unmanage, which
// requests no tile for it), so the zone it was placed in is empty again.
// The window is still in the stacking order then (Workspace::removeWindow
// emits windowRemoved before restacking), so it must not be offered again.
test('a placed window closing lights its zone again', () => {
    const { env, b, c, d } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'setup: topRight filled')
    env.placeInTile(b, null)
    env.Workspace.windowRemoved.emit(b)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistPlaced'), [])
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'its zone is lit again')
    assert.deepEqual(st(env, 'assistWindows'), [d, c])
})

// Tile::manage tiles a minimized window too (hidden), and 'done' would then
// activate (unminimize) it: a window offered or placed that is minimized or
// leaves the desktop or monitor is worked out again at once.
test('an offered or placed window minimized or moved away mid-assist', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map(() => addWindow(env))
    dropOnCard(env, a, 2, 'topLeft')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [f, e, d, c, b], 'setup: five windows offered')
    f.minimized = true
    assert.deepEqual(st(env, 'assistWindows'), [e, d, c, b], 'a minimized one leaves the cards')
    assert.equal(call(env, 'placeInZone', f, 'topRight'), false, 'and is never placed')
    assert.deepEqual(env.manages, [])
    e.desktops = [D2]
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b], 'one sent to another desktop')
    d.output = B
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'one sent to another monitor')
    call(env, 'placeInZone', c, 'topRight')
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'setup: topRight filled')
    c.minimized = true
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'a placed one minimized empties its zone')
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
})

// A zone emptied while the assist is open by a window it neither offered
// nor placed lights again (tests/kwin s_assist_occupier_leaves_relights).
test('a window holding a zone leaving it mid-assist lights the zone again', () => {
    const env = assistSetup()
    const [b, p, a] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, p, 'topRight')
    settle(env)
    call(env, 'endAssist', 'click')
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(emptyIds(env), ['bottomRight'], 'setup: p holds the top-right quarter')
    assert.deepEqual(st(env, 'assistWindows'), [b], 'setup: p is not offered')
    p.minimized = true
    assert.deepEqual(emptyIds(env), ['right'], 'minimized: the whole right half is empty')
    p.minimized = false
    assert.deepEqual(emptyIds(env), ['bottomRight'], 'back: it holds its quarter again')
    // Closing: KWin's tiles drop it first (Tile::unmanage), with no
    // requestedTileChanged: Window::requestTile returns early for a
    // window marked deleted.
    p.deleted = true
    p.tile.windows = p.tile.windows.filter((x) => x !== p)
    env.Workspace.windowRemoved.emit(p)
    assert.deepEqual(emptyIds(env), ['right'], 'closed: its quarter is empty')
    assert.deepEqual(st(env, 'assistWindows'), [b], 'and the closed window is not offered')
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
    // A placed window leaving its tile (its app maximized it).
    const q = openOnQuarters()
    call(q.env, 'placeInZone', q.b, 'topRight')
    assert.deepEqual(emptyIds(q.env), ['bottomLeft', 'bottomRight'], 'setup: placed')
    q.env.placeInTile(q.b, null)
    assert.deepEqual(emptyIds(q.env), ['topRight', 'bottomLeft', 'bottomRight'], 'its zone is lit again')
    assert.equal(st(q.env, 'assistActive'), true)
})

// Minimizing does not untile in KWin, so the snapped window would stay in
// its tile, hidden, with the assist open over it: that ends the assist,
// activating nothing.
test('the snapped window minimized ends the assist, activating nothing', () => {
    const { env, a, b } = openOnRight()
    assert.equal(st(env, 'assistActive'), true, 'setup: open')
    a.minimized = true
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('snapped minimized'), assistEnds(env).at(-1))
    assert.deepEqual(st(env, 'assistWindows'), [])
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
    assert.notEqual(env.Workspace.activeWindow, b)
    // Unminimized again: no assist comes back.
    a.minimized = false
    assert.equal(st(env, 'assistActive'), false)
    // Another window minimized does not end it (it just leaves the cards).
    const r = openOnRight()
    r.b.minimized = true
    assert.equal(st(r.env, 'assistActive'), true)
})

// The snapped window moved to another desktop is hidden here, still in its
// tile: the assist ends, nothing activated; on all desktops it still shows.
test('the snapped window moved to another desktop ends the assist, activating nothing', () => {
    let { env, a, b } = openOnRight()
    a.desktops = [D2]
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('snapped desktop'), assistEnds(env).at(-1))
    assert.deepEqual(st(env, 'assistWindows'), [])
    assert.deepEqual(env.manages, [])
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
    assert.notEqual(env.Workspace.activeWindow, b)
    // On all desktops: still shown, the assist stays.
    ;({ env, a } = openOnRight())
    a.onAllDesktops = true
    a.desktops = []
    assert.equal(st(env, 'assistActive'), true, 'all desktops')
    // Another desktop that includes this one: still shown.
    ;({ env, a } = openOnRight())
    a.desktops = [D2, D1]
    assert.equal(st(env, 'assistActive'), true, 'on this desktop among others')
})

test('the snapped window moved to another desktop in the settle wait opens no assist', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    assert.equal(env.timers.assist.running, true, 'setup: the settle wait runs')
    a.desktops = [D2]
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    assert.deepEqual(env.manages, [])
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
    assert.notEqual(env.Workspace.activeWindow, b)
})

// Minimized inside the 150 ms settle wait after the snap: the assist would
// open over a hidden window, which its ending on minimizing rules out.
test('the snapped window minimized in the settle wait opens no assist', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    assert.equal(env.timers.assist.running, true, 'setup: the settle wait runs')
    a.minimized = true
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    assert.deepEqual(env.manages, [])
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated')
    assert.notEqual(env.Workspace.activeWindow, b)
})

// Completing activates the last window placed; one minimized or sent away
// since would be unminimized (or its desktop switched to): the last one
// still shown there gets the focus instead, or none.
test('completing never activates a placed window minimized meanwhile', () => {
    const { env, b, c, d } = openOnQuarters()
    call(env, 'placeInZone', b, 'topRight')
    call(env, 'placeInZone', c, 'bottomLeft')
    c.minimized = true
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'setup: its zone is empty again')
    env.Workspace.stackingOrder = env.Workspace.stackingOrder.filter((x) => x !== d)
    env.Workspace.windowRemoved.emit(d)
    assert.equal(st(env, 'assistActive'), false, 'nothing left to offer')
    assert.ok(assistEnds(env).at(-1).includes('done'))
    assert.equal(env.Workspace.activeWindow, b, 'the last placed window still shown')
    // None shown any more: nothing is activated.
    const q = openOnQuarters()
    call(q.env, 'placeInZone', q.b, 'topRight')
    q.b.desktops = [D2]
    q.env.Workspace.windowRemoved.emit(q.c)
    q.env.Workspace.windowRemoved.emit(q.d)
    assert.equal(st(q.env, 'assistActive'), false)
    assert.equal(q.env.Workspace.activeWindow, q.a, 'no activation')
})

// While a placed window is on its way to its tile it already counts as in
// its zone: a refresh then (another window closing) must not darken that
// zone early; the arrival works the assist out.
test('a refresh while a placed window is on its way keeps its zone lit', () => {
    const { env, b, c, d } = openOnQuarters()
    c.deferGeometry = true
    call(env, 'placeInZone', c, 'topRight')
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'setup: still lit before the ack')
    env.Workspace.stackingOrder = env.Workspace.stackingOrder.filter((x) => x !== d)
    env.Workspace.windowRemoved.emit(d)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'the arriving zone stays lit')
    assert.equal(st(env, 'assistArriving'), c)
    env.applyTile(c)
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'moved on at the ack')
    assert.deepEqual(st(env, 'assistWindows'), [b], 'the closed window\'s card went with it')
})

// A Repeater building a card for a destroyed window crashes KWin
// (docs/kwin-notes.md, tests/kwin s_assist_offered_closes_during_arrival):
// an offered window closing leaves the cards at once, even while a
// placement's arrival wait holds the refresh, badges and all.
test('an offered window closing during an arrival wait leaves the cards at once', () => {
    const { env, b, c, d } = openOnQuarters()
    c.deferGeometry = true
    call(env, 'placeInZone', c, 'topRight')
    assert.equal(st(env, 'assistArriving'), c, 'setup: c on its way')
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b], 'setup: no refresh yet')
    env.rt.set('assistBadges', [['d'], ['c'], ['b']])
    env.rt.set('assistUnfit', [['dz'], ['cz'], ['bz']])
    d.deleted = true
    env.Workspace.windowRemoved.emit(d)
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'its card is gone before the wait ends')
    assert.deepEqual(st(env, 'assistBadges'), [['c'], ['b']], 'and its badges, the others kept in step')
    assert.deepEqual(st(env, 'assistUnfit'), [['cz'], ['bz']], 'and its unfit zones (size-aware), in step too')
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'the arriving zone stays lit')
    env.applyTile(c)
    assert.deepEqual(st(env, 'assistWindows'), [b])
    // A closed window still in the stacking order is never offered again,
    // whoever it was (here one never offered: on another desktop).
    const r = openOnRight()
    const e = addWindow(r.env)
    e.deleted = true
    r.c.minimized = true
    assert.deepEqual(st(r.env, 'assistWindows'), [r.b], 'a refresh offers no closed window')
})

// A placed window that leaves its zone (its app maximizes it) is offered
// again, so it is placed and has a card at once: closing it during another
// placement's arrival wait must drop that card too (tests/kwin
// s_assist_placed_offered_closes_during_arrival, which crashed KWin).
test('a placed window offered again closing during an arrival wait leaves the cards at once', () => {
    const { env, b, c, d } = openOnQuarters()
    call(env, 'placeInZone', d, 'topRight')
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'], 'setup: d placed')
    env.placeInTile(d, null)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'setup: d\'s zone lit again')
    assert.deepEqual(st(env, 'assistWindows'), [d, c, b], 'setup: d offered again')
    assert.deepEqual(st(env, 'assistPlaced'), [d], 'setup: and still placed')
    c.deferGeometry = true
    call(env, 'placeInZone', c, 'topRight')
    assert.equal(st(env, 'assistArriving'), c, 'setup: c on its way')
    env.rt.set('assistBadges', [['d'], ['c'], ['b']])
    d.deleted = true
    env.Workspace.windowRemoved.emit(d)
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'its card is gone before the wait ends')
    assert.deepEqual(st(env, 'assistBadges'), [['c'], ['b']], 'and its badges, the others kept in step')
    assert.deepEqual(st(env, 'assistPlaced'), [c], 'no longer placed')
    assert.equal(st(env, 'assistArriving'), c, 'c\'s wait goes on')
    env.applyTile(c)
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

// Tile::manage lists a window a rule keeps maximized and returns true, but
// Window::requestTile keeps the maximize mode (tests/kwin
// s_assist_rule_kept_maximized_refused): refused, without the listing. One
// maximized without a rule is unmaximized and tiled: placed, though its
// maximizeMode reads maximized until the client acks.
test('a window a rule keeps maximized is refused, not reported placed', () => {
    const { env, a, b, c, d } = openOnQuarters()
    d.maximizeMode = 3
    d.ruleKeepsMaximized = true
    const tile = env.tilesOf(env.Workspace.screens[0]).topRight
    assert.equal(call(env, 'placeInZone', d, 'topRight'), false)
    assert.ok(!tile.windows.includes(d), 'its listing is dropped')
    assert.equal(d.tile, null)
    assert.deepEqual(st(env, 'assistPlaced'), [])
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'its card goes')
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'its zone stays lit')
    assert.deepEqual(env.raises, [])
    assert.equal(env.Workspace.activeWindow, a)
    assert.ok(env.logs.some((l) => l.includes('assist place topRight refused by KWin')))
    Object.assign(c, { maximizeMode: 3, deferGeometry: true })
    assert.equal(call(env, 'placeInZone', c, 'topRight'), true, 'maximized without a rule: placed')
    assert.equal(c.tile, tile)
    assert.equal(c.maximizeMode, 3, 'setup: still reads maximized before the ack')
    assert.deepEqual(st(env, 'assistPlaced'), [c])
    env.applyTile(c)
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'bottomRight'])
})

test('a refused placement drops the card', () => {
    const { env, a, b, c, d } = openOnQuarters()
    d.unmanageable = true
    assert.equal(call(env, 'placeInZone', d, 'topRight'), false)
    assert.deepEqual(env.manages, [{ zone: 'topRight', window: d }])
    assert.deepEqual(env.raises, [])
    assert.equal(env.Workspace.activeWindow, a)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [c, b], 'the card is gone and stays gone')
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'])
    // Refused with nothing else to offer, nothing placed: it ends, no activation.
    const r = openOnRight()
    r.env.Workspace.windowRemoved.emit(r.c)
    r.b.unmanageable = true
    assert.equal(call(r.env, 'placeInZone', r.b, 'right'), false)
    assert.equal(st(r.env, 'assistActive'), false)
    assert.equal(r.env.Workspace.activeWindow, r.a)
    // After a placement, a refusal that leaves nothing: done, the placed one activated.
    const q = openOnQuarters()
    call(q.env, 'placeInZone', q.b, 'topRight')
    q.env.Workspace.windowRemoved.emit(q.c)
    q.d.unmanageable = true
    call(q.env, 'placeInZone', q.d, 'bottomLeft')
    assert.equal(st(q.env, 'assistActive'), false)
    assert.equal(q.env.Workspace.activeWindow, q.b)
})

// Stage 3b: a window offered from elsewhere is brought here with KWin's own
// calls before Tile.manage (un-minimized, given this desktop, then sent to
// this monitor: desktops first, so KWin's desktop swap leaves them alone);
// none of them activates or raises it (docs/kwin-notes.md). They run inside
// the own-placement guard: no change for the assist to work out again
// midway, and no snap. Each refreshAssist is logged in env.order.
const D3 = { id: 'd3' }
const spyRefresh = (env) => {
    const refresh = st(env, 'refreshAssist')
    env.rt.set('refreshAssist', function () {
        env.order.push('refresh')
        return refresh()
    })
}
// The snapped window `a` on A's top-left quarter (desktop D1 there, D3 on B),
// windows offered from everywhere.
function openFromEverywhere(make) {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B], perOutputDesktops: { A: D1, B: D3 },
        config: { snapAssistScope: 3, snapAssistMinimized: true } })
    const a = addWindow(env)
    const made = make(env, A, B)
    dropOnCard(env, a, 2, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup: the assist is open')
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'], 'setup: three quarters')
    spyRefresh(env)
    env.order.length = 0
    return { env, a, A, B, ...made }
}

test('a window from elsewhere is brought here before it is tiled, nothing activated before the end', () => {
    const { env, a, A, B, m, o, x } = openFromEverywhere((env, A, B) => {
        const x = addWindow(env, { output: B, x: 2300, desktops: [D2] }) // another screen and desktop, minimized
        x.minimized = true
        env.placeInTile(x, env.tilesOf(B).left) // quick-tiled there
        const o = addWindow(env, { desktops: [D2] }) // here, another desktop
        const m = addWindow(env) // here, minimized
        m.minimized = true
        return { m, o, x }
    })
    assert.deepEqual(st(env, 'assistWindows'), [m, o, x])
    assert.equal(call(env, 'placeInZone', m, 'topRight'), true)
    assert.deepEqual(env.order, [`minimized ${m.id} false`, `manage ${m.id} topRight`, `raise ${m.id}`, 'refresh'])
    env.order.length = 0
    assert.equal(call(env, 'placeInZone', o, 'bottomLeft'), true)
    assert.deepEqual(env.order, [`desktops ${o.id} d1`, `manage ${o.id} bottomLeft`, `raise ${o.id}`, 'refresh'])
    assert.equal(env.Workspace.activeWindow, a, 'nothing activated before the end')
    assert.equal(st(env, 'assistActive'), true)
    env.order.length = 0
    assert.equal(call(env, 'placeInZone', x, 'bottomRight'), true)
    // KWin's sendToOutput re-homes the quick-tiled window into A's left tile
    // on the way (requestedTileChanged): neither a snap nor the snapped
    // window leaving.
    assert.deepEqual(env.order, [`minimized ${x.id} false`, `desktops ${x.id} d1`, `send ${x.id} A`, `output ${x.id} A`,
        `manage ${x.id} bottomRight`, `raise ${x.id}`, 'refresh', `activate ${x.id}`])
    assert.equal(x.output, A)
    assert.deepEqual(x.desktops, [D1])
    assert.equal(x.tile, env.tilesOf(A).bottomRight)
    assert.equal(env.timers.assist.running, false, 'no snap')
    assert.ok(assistEnds(env).at(-1).includes('done'), 'every zone filled')
    assert.equal(env.Workspace.activeWindow, x, 'the last window placed, now shown here')
    assert.ok(B, 'two screens')
})

// The anti-goal: a window left half-moved. If Tile.manage refuses, the
// window goes back exactly where it was (output first, then desktops, then
// minimized) and is no longer offered.
test('a refused placement from elsewhere restores its desktops, output and minimized state', () => {
    const { env, a, x, y } = openFromEverywhere((env, A, B) => {
        const x = addWindow(env, { output: B, x: 2300, y: 200, desktops: [D2] })
        x.minimized = true
        x.unmanageable = true
        const y = addWindow(env)
        return { x, y }
    })
    assert.equal(call(env, 'placeInZone', x, 'topRight'), false)
    // Sent back, KWin swaps A's desktop for B's (finishInteractiveOutputChange);
    // the desktops written next are the window's own.
    assert.deepEqual(env.order, [`minimized ${x.id} false`, `desktops ${x.id} d1`, `send ${x.id} A`, `output ${x.id} A`,
        `manage ${x.id} topRight`, `send ${x.id} B`, `output ${x.id} B`, `desktops ${x.id} d3`, `desktops ${x.id} d2`,
        `minimized ${x.id} true`, 'refresh'])
    assert.equal(x.minimized, true)
    assert.deepEqual(x.desktops, [D2])
    assert.equal(x.output.name, 'B')
    assert.deepEqual([x.x, x.y], [2300, 200])
    assert.deepEqual(env.raises, [])
    assert.equal(env.Workspace.activeWindow, a)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [y], 'no longer offered')
    // A window rule keeping it minimized (rules()->checkMinimize): not tiled
    // hidden, nothing else changed, and it is no longer offered.
    const kept = openFromEverywhere((env) => {
        const z = addWindow(env, { desktops: [D2] })
        z.minimized = true
        z.keepMinimized = true
        const y = addWindow(env)
        return { z, y }
    })
    assert.equal(call(kept.env, 'placeInZone', kept.z, 'topRight'), false)
    assert.deepEqual(kept.env.order, ['refresh'])
    assert.deepEqual(kept.z.desktops, [D2])
    assert.deepEqual(kept.env.manages.filter((p) => p.window === kept.z), [])
    assert.deepEqual(st(kept.env, 'assistWindows'), [kept.y])
})

// Sent home, KWin swaps the desktop the assist's monitor shows for the one
// the window's monitor shows (finishInteractiveOutputChange): a window only
// moved between monitors still gets its own desktops back.
test('a refused window moved only between monitors keeps its desktops', () => {
    const { env, x, y } = openFromEverywhere((env, A, B) => {
        const x = addWindow(env, { output: B, x: 2300, desktops: [D1] }) // on D1 while B shows D3
        x.unmanageable = true
        const y = addWindow(env)
        return { x, y }
    })
    assert.equal(call(env, 'placeInZone', x, 'topRight'), false)
    assert.deepEqual(env.order, [`send ${x.id} A`, `output ${x.id} A`, `manage ${x.id} topRight`,
        `send ${x.id} B`, `output ${x.id} B`, `desktops ${x.id} d3`, `desktops ${x.id} d1`, 'refresh'])
    assert.deepEqual(x.desktops, [D1])
    assert.equal(x.output.name, 'B')
    assert.deepEqual(st(env, 'assistWindows'), [y])
})

// A throw halfway (the window gone meanwhile): what was already changed is
// put back all the same.
test('a placement failing halfway puts back what it changed', () => {
    const { env, x, y } = openFromEverywhere((env, A, B) => {
        const x = addWindow(env, { output: B, x: 2300, desktops: [D2] })
        x.minimized = true
        x.sendThrows = true
        const y = addWindow(env)
        return { x, y }
    })
    assert.equal(call(env, 'placeInZone', x, 'topRight'), false)
    assert.deepEqual(env.order, [`minimized ${x.id} false`, `desktops ${x.id} d1`, `send ${x.id} A`,
        `send ${x.id} B`, `desktops ${x.id} d2`, `minimized ${x.id} true`, 'refresh'])
    assert.equal(st(env, 'assistOwnTileChange'), false)
    assert.deepEqual(st(env, 'assistWindows'), [y])
})

// On Wayland a window brought from a monitor of another size reports its new
// output only once the client acks: one that never fills its tile (moved on
// at the timeout) still counts as shown, by its tile.
test('completing activates a window brought from another monitor before its output follows', () => {
    const { env, a, A, x } = openFromEverywhere((env, A, B) => {
        const x = addWindow(env, { output: B, x: 2300, desktops: [D3] })
        x.deferOutput = true
        x.deferGeometry = true
        return { x }
    })
    assert.equal(call(env, 'placeInZone', x, 'bottomRight'), true)
    assert.equal(x.output.name, 'B', 'setup: the output not followed yet')
    assert.equal(x.tile, env.tilesOf(A).bottomRight)
    // The two other quarters filled by windows already here.
    const tiles = env.tilesOf(A)
    const [p, q] = [addWindow(env), addWindow(env)]
    env.placeInTile(p, tiles.topRight)
    env.placeInTile(q, tiles.bottomLeft)
    env.applyTile(p)
    env.applyTile(q)
    env.timers.arrive.running = false
    call(env, 'onAssistArrival', true)
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('done'))
    assert.equal(env.Workspace.activeWindow, x)
    assert.notEqual(env.Workspace.activeWindow, a)
})

test('a placed minimized window counts as shown: completing activates it', () => {
    const env = assistSetup({ config: { snapAssistMinimized: true } })
    const [a, b] = [addWindow(env), addWindow(env)]
    b.minimized = true
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [b], 'setup: the minimized window offered')
    assert.equal(call(env, 'placeInZone', b, 'right'), true)
    assert.equal(b.minimized, false)
    assert.equal(st(env, 'assistActive'), false)
    assert.ok(assistEnds(env).at(-1).includes('done'))
    assert.equal(env.Workspace.activeWindow, b)
})

// KWin keeps a window listed in its tile of a desktop it has left
// (setDesktops has no tile code), and Tile::manage returns true at once for
// a window its tile lists, tiling nothing (tests/kwin:
// s_assist_stale_tile_listing). A placement drops such a listing first.
test('a window still listed in the target tile from an earlier stay is tiled there', () => {
    const env = assistSetup({ config: { snapAssistScope: 1 } })
    const [a, b] = [addWindow(env), addWindow(env, { desktops: [D2] })]
    const screen = env.Workspace.screens[0]
    // B was tiled right on desktop 1 before it left for desktop 2.
    env.tilesOf(screen, D1).right.windows = [b]
    env.placeInTile(b, env.tilesOf(screen, D2).top)
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [b], 'setup: B offered from desktop 2')
    env.order.length = 0
    assert.equal(call(env, 'placeInZone', b, 'right'), true)
    assert.deepEqual(b.desktops, [D1])
    assert.equal(b.tile, env.tilesOf(screen, D1).right, 'B is tiled in the right half here')
    assert.deepEqual(env.order.filter((x) => x.includes('manage')), ['unmanage ' + b.id + ' right', 'manage ' + b.id + ' right'])
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(env.Workspace.activeWindow, b)
})

test('a desktop switch before a pick moves nothing', () => {
    const env = assistSetup({ config: { snapAssistScope: 1 } })
    const [a, b] = [addWindow(env), addWindow(env, { desktops: [D2] })]
    keySnap(env, a, 'left')
    settle(env)
    assert.deepEqual(st(env, 'assistWindows'), [b], 'setup: the other desktop\'s window offered')
    env.order.length = 0
    env.Workspace.currentDesktopChanged.emit(D1, D2)
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(call(env, 'placeInZone', b, 'right'), false)
    assert.deepEqual(env.order, [])
    assert.deepEqual(b.desktops, [D2])
    assert.equal(env.Workspace.activeWindow, a)
})

// Maximize (any mode): KWin emits maximizedAboutToChange while the window
// still has its tile, then drops the tile (exitQuickTileMode); the client
// acks (maximizedChanged). Restore: maximizedAboutToChange(0) and, later,
// the ack. `between` runs before the ack, as another script's
// Qt.callLater re-tile does (docs/kwin-notes.md).
const maximize = (env, w, mode = 3) => {
    w.maximizedAboutToChange.emit(mode)
    w.requestedMaximizeMode = mode
    env.placeInTile(w, null)
    w.maximizeMode = mode
    w.maximizedChanged.emit()
}
const unmaximize = (env, w, between) => {
    w.maximizedAboutToChange.emit(0)
    w.requestedMaximizeMode = 0
    if (between) between()
    w.maximizeMode = 0
    w.maximizedChanged.emit()
}
const fromZones = (env) => Object.values(st(env, 'maximizedFromZones')).map((e) => e.zone)

test('a window put back in the zone it was maximized from is not a snap', () => {
    for (const mode of [3, 1, 2]) {
        const env = assistSetup()
        const [a, b] = [addWindow(env), addWindow(env)]
        keySnap(env, a, 'left')
        settle(env)
        assert.equal(st(env, 'assistActive'), true, 'setup: the snap opened the assist')
        maximize(env, a, mode)
        assert.equal(st(env, 'assistActive'), false, 'setup: maximizing the snapped window ended it')
        // Another script (Window Geometry Restore) re-tiles it on restore.
        unmaximize(env, a, () => {
            env.tilesOf(a.output).left.manage(a)
            // Used up by the return, before the app confirms the restore.
            assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [], 'mode ' + mode + ': used up')
        })
        assert.equal(a.tile, env.tilesOf(a.output).left, 'setup: back in its tile')
        assert.equal(env.timers.assist.running, false, 'mode ' + mode + ': no snap')
        settle(env)
        assert.equal(st(env, 'assistActive'), false, 'mode ' + mode + ': no assist')
        env.runLater()
        assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [], 'mode ' + mode + ': forgotten')
        // A real snap afterwards still counts.
        keySnap(env, a, 'right')
        settle(env)
        assert.equal(st(env, 'assistActive'), true, 'mode ' + mode + ': a later snap opens the assist')
        assert.deepEqual(st(env, 'assistWindows'), [b])
    }
})

test('a window maximized from a zone and put in another one is a snap', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    maximize(env, a)
    unmaximize(env, a, () => keySnap(env, a, 'right'))
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['left'])
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

// KWin activates a new window, then announces it (windowAdded); another
// script reopening it into its tile (Window Geometry Restore) does so while
// the announcement runs, before or after our handler, as the scripts' load
// order has it (docs/kwin-notes.md). Either way that is no snap; a Meta+arrow
// afterwards is.
test('a window tiled while KWin announces it is not a snap, whichever script hears first', () => {
    for (const ours of ['first', 'second']) {
        const env = assistSetup()
        const b = addWindow(env)
        const a = mkWindow(env.Workspace)
        env.Workspace._active = a
        const tileIt = () => env.placeInTile(a, env.tilesOf(a.output).left)
        if (ours === 'first') {
            env.Workspace.windowAdded.emit(a)
            tileIt() // the other script's handler, same announcement
        } else {
            tileIt()
            env.Workspace.windowAdded.emit(a)
        }
        assert.equal(a.tile, env.tilesOf(a.output).left, 'setup: tiled')
        assert.equal(env.timers.assist.running, false, ours + ': no snap')
        env.runLater()
        settle(env)
        assert.equal(st(env, 'assistActive'), false, ours + ': no assist')
        assert.deepEqual(Object.values(st(env, 'lastQuickZones')).map((e) => e.zone), ['left'], ours + ': its zone is known')
        // Later, Meta+Right is a snap like any other.
        keySnap(env, a, 'right')
        settle(env)
        assert.equal(st(env, 'assistActive'), true, ours + ': a later snap opens the assist')
        assert.deepEqual(st(env, 'assistWindows'), [b])
    }
})

test('a window announced earlier and tiled after the announcement is a snap', () => {
    const env = assistSetup()
    const b = addWindow(env)
    const a = addWindow(env)
    env.runLater()
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

// Two windows tiled side by side, a third maximized over them, a fourth
// snapped over that one: only the maximized one is seen beside it.
test('Snap Assist: tiled windows under a maximized one hold no zone', () => {
    const snaps = { popup: (env, w) => dropOnCard(env, w, 0, 'right'), keyboard: (env, w) => keySnap(env, w, 'right') }
    for (const [how, snap] of Object.entries(snaps)) {
        const env = assistSetup()
        const [t1, t2, chrome, code] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
        env.placeInTile(t1, env.tilesOf(t1.output).left)
        env.placeInTile(t2, env.tilesOf(t2.output).right)
        settle(env)
        if (st(env, 'assistActive')) call(env, 'endAssist', 'test')
        maximize(env, chrome)
        snap(env, code)
        settle(env)
        assert.equal(st(env, 'assistActive'), true, how + ': the assist opens')
        assert.deepEqual(emptyIds(env), ['left'], how + ': on the left half')
        assert.deepEqual(st(env, 'assistWindows'), [chrome, t2, t1], how + ': the maximized window first')
        assert.equal(call(env, 'placeInZone', chrome, 'left'), true, how)
        assert.equal(chrome.tile, env.tilesOf(chrome.output).left, how + ': tiled beside it')
    }
})

// The card dropped on still decides the zones, its own ones hidden under the
// maximized window included.
test('Snap Assist: over a maximized window every other zone of the card lights', () => {
    const env = assistSetup()
    const [t1, t2, chrome, code] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
    env.placeInTile(t1, env.tilesOf(t1.output).topLeft)
    env.placeInTile(t2, env.tilesOf(t2.output).right)
    settle(env)
    if (st(env, 'assistActive')) call(env, 'endAssist', 'test')
    maximize(env, chrome)
    dropOnCard(env, code, 2, 'bottomRight')
    settle(env)
    assert.deepEqual(emptyIds(env), ['topLeft', 'topRight', 'bottomLeft'])
    assert.deepEqual(st(env, 'assistWindows'), [chrome, t2, t1])
})

test('Snap Assist: a picked keep-below window holds its zone, though the maximized one stays over it', () => {
    const env = assistSetup()
    const [low, chrome, code] = [addWindow(env), addWindow(env), addWindow(env)]
    maximize(env, chrome)
    dropOnCard(env, code, 2, 'bottomRight')
    settle(env)
    // KWin keeps it in the layer below: raising it doesn't lift it over chrome.
    const raiseWindow = env.Workspace.raiseWindow
    env.Workspace.raiseWindow = (w) => { if (w !== low) raiseWindow(w) }
    assert.equal(call(env, 'placeInZone', low, 'topLeft'), true)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft'])
})

// Meta+arrow (or a drag) on a maximized window: Tile::manage lists it in
// the tile, then Window::requestTile unmaximizes it. That is the user's
// snap, into the zone it was maximized from too, as in 2.0.0.
test('Meta+arrow on a maximized window back into the zone it was maximized from is a snap', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    maximize(env, a)
    assert.deepEqual(fromZones(env), ['left'], 'setup: remembered')
    keySnap(env, a, 'left')
    assert.equal(a.tile, env.tilesOf(a.output).left, 'setup: tiled left')
    assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [], 'forgotten as KWin tiles it')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

// The kept tile is the tile itself, not its zone's name: another
// monitor's left half is a snap.
test('a window maximized from a zone and put in that zone on another monitor is a snap', () => {
    const env = assistSetup({ screens: twoScreens() })
    const [A, B] = env.Workspace.screens
    const b = addWindow(env, { output: B })
    const a = addWindow(env, { output: A })
    keySnap(env, a, 'left')
    settle(env)
    if (st(env, 'assistActive')) call(env, 'endAssist', 'click')
    maximize(env, a)
    // Restored on the other monitor and re-tiled there by another script.
    unmaximize(env, a, () => env.tilesOf(B).left.manage(a))
    a.output = B
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

// An X11 window confirms within the maximize call (X11Window::maximize
// emits maximizedChanged at its end): another script's Qt.callLater re-tile,
// queued at maximizedAboutToChange(0), still runs before the forgetting.
// A change between maximize modes restores on the way and keeps the zone.
test('an X11 window put back in the zone it was maximized from is not a snap', () => {
    const env = assistSetup()
    const [a] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    maximize(env, a, 2)
    // Vertical to horizontal: X11 restores first, within the same call.
    a.maximizedAboutToChange.emit(0)
    a.maximizeMode = 0
    a.maximizedChanged.emit()
    a.maximizedAboutToChange.emit(1)
    a.maximizeMode = 1
    a.requestedMaximizeMode = 1
    a.maximizedChanged.emit()
    env.runLater()
    assert.deepEqual(fromZones(env), ['left'], 'kept through the mode change')
    // Restore, confirmed at once; the other script's re-tile comes next.
    a.maximizedAboutToChange.emit(0)
    a.requestedMaximizeMode = 0
    a.maximizeMode = 0
    a.maximizedChanged.emit()
    env.tilesOf(a.output).left.manage(a)
    env.runLater()
    assert.equal(env.timers.assist.running, false, 'no snap')
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [])
})

test('the zone a window was maximized from is forgotten once the restore is confirmed', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    maximize(env, a)
    assert.deepEqual(fromZones(env), ['left'], 'setup: remembered')
    // Restored floating (nothing re-tiles it): the memory goes after the
    // ack (the next pass of the event loop), so Meta+Left later is a snap
    // like any other.
    unmaximize(env, a)
    assert.deepEqual(fromZones(env), ['left'], 'kept until the next pass')
    env.runLater()
    assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [])
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(st(env, 'assistWindows'), [b])
})

test('the zone a window was maximized from: kept through a mode change, forgotten on close and with Snap Assist off', () => {
    const env = assistSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    // Vertically maximized from the zone, then fully: no tile by then, the
    // zone stays the one it came from.
    maximize(env, a, 2)
    a.maximizedAboutToChange.emit(3)
    a.maximizeMode = 3
    a.maximizedChanged.emit()
    assert.deepEqual(fromZones(env), ['left'])
    env.Workspace.windowRemoved.emit(a)
    assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [], 'closed')
    // Snap Assist off: nothing is remembered, and turning it off forgets.
    keySnap(env, b, 'right')
    maximize(env, b)
    assert.deepEqual(fromZones(env), ['right'], 'setup: remembered')
    env.config.snapAssist = false
    env.rt.onSettingsChanged()
    assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [], 'turned off')
    unmaximize(env, b, () => env.tilesOf(b.output).right.manage(b))
    maximize(env, b)
    assert.deepEqual(Object.keys(st(env, 'maximizedFromZones')), [], 'off: nothing remembered')
})

// ---- The swap offer: a snapped window moved onto another snapped window
// of the same shape offers that window first for the zone it left ----

// Y in the right half, X in the left half, C floating above Y and X on top
// of all (the most recent). No assist open. `config`: the settings besides
// Snap Assist.
function sideBySide(config = {}) {
    const env = assistSetup({ config })
    const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, y, 'right')
    keySnap(env, x, 'left')
    settle(env)
    call(env, 'endAssist', 'test')
    env.logs.length = 0
    return { env, x, y, c, tiles: env.tilesOf(env.Workspace.screens[0]) }
}
const openLine = (env) => env.logs.find((l) => l.includes('assist open')) || ''

test('swap offer: Meta+arrow onto the other half offers the covered window first; picking it swaps the two', () => {
    const { env, x, y, c, tiles } = sideBySide()
    keySnap(env, x, 'right')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['left'])
    assert.deepEqual(st(env, 'assistWindows'), [y, c], 'Y first, though C is more recent')
    assert.equal(st(env, 'assistPartner'), y)
    assert.equal(st(env, 'assistFromZone'), 'left')
    assert.match(openLine(env), / swap=left$/)
    assert.equal(call(env, 'placeInZone', y, 'left'), true)
    assert.equal(y.tile, tiles.left)
    assert.equal(x.tile, tiles.right)
    assert.equal(st(env, 'assistActive'), false, 'both halves filled')
    assert.equal(st(env, 'assistPartner'), null)
    assert.equal(env.Workspace.activeWindow, y, 'the window picked gets the focus')
})

test('swap offer: a drag to KWin\'s edge tiling onto the other half', () => {
    const { env, x, y, c } = sideBySide()
    edgeSnap(env, x, 'right')
    settle(env)
    assert.deepEqual(emptyIds(env), ['left'])
    assert.deepEqual(st(env, 'assistWindows'), [y, c])
    assert.equal(st(env, 'assistPartner'), y)
})

test('swap offer: a drop on the popup, the zone left lit even where the card has other zones there', () => {
    // Columns card: the left half itself.
    {
        const { env, x, y, c } = sideBySide()
        hoverCard(env, x, 0, 'right')
        env.placeInTile(x, null) // KWin untiles it on the first step
        finish(x)
        fireCommit(env)
        settle(env)
        assert.deepEqual(emptyIds(env), ['left'])
        assert.deepEqual(st(env, 'assistWindows'), [y, c])
        assert.equal(st(env, 'assistPartner'), y)
    }
    // Right half + left quarters: the left half wins over the card's quarters.
    {
        const { env, x, y, c } = sideBySide({ layoutSlot4: 4 })
        hoverCard(env, x, 3, 'right')
        env.placeInTile(x, null)
        finish(x)
        fireCommit(env)
        settle(env)
        assert.deepEqual(emptyIds(env), ['left'])
        assert.deepEqual(st(env, 'assistWindows'), [y, c])
    }
})

test('swap offer: quarters, the quarter left first and the other empty ones after it', () => {
    const env = assistSetup()
    const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, y, 'topRight')
    keySnap(env, x, 'bottomLeft')
    settle(env)
    call(env, 'endAssist', 'test')
    keySnap(env, x, 'topRight')
    settle(env)
    assert.deepEqual(emptyIds(env), ['bottomLeft', 'topLeft', 'bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [y, c])
    // Picked: Y in the quarter X left; the assist goes on for the others.
    assert.equal(call(env, 'placeInZone', y, 'bottomLeft'), true)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['topLeft', 'bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [c])
    assert.equal(st(env, 'assistPartner'), null)
})

test('swap offer: ignored, the snapped window simply stays on top', () => {
    const { env, x, y, tiles } = sideBySide()
    keySnap(env, x, 'right')
    settle(env)
    call(env, 'endAssist', 'click')
    assert.equal(x.tile, tiles.right)
    assert.equal(y.tile, tiles.right)
    assert.deepEqual(env.manages, [])
    assert.equal(st(env, 'assistPartner'), null)
    assert.equal(st(env, 'assistFromZone'), '')
})

test('swap offer: built in, with Snap Assist alone (an old swapOffer=false changes nothing); nothing without Snap Assist', () => {
    for (const config of [{}, { swapOffer: false }]) {
        const { env, x, y, c } = sideBySide(config)
        keySnap(env, x, 'right')
        settle(env)
        assert.deepEqual(st(env, 'assistWindows'), [y, c], 'Y first, though C is more recent')
        assert.equal(st(env, 'assistPartner'), y)
        assert.match(openLine(env), / swap=left$/)
    }
    const env = setup({ config: {} })
    const [y, x] = [addWindow(env), addWindow(env)]
    keySnap(env, y, 'right')
    keySnap(env, x, 'left')
    keySnap(env, x, 'right')
    assert.equal(env.timers.assist.running, false)
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(st(env, 'assistPartner'), null)
})

test('swap offer: none from a floating window, nor from a half onto a quarter', () => {
    {
        const env = assistSetup()
        const [y, c, f] = [addWindow(env), addWindow(env), addWindow(env)]
        keySnap(env, y, 'right')
        settle(env)
        call(env, 'endAssist', 'test')
        keySnap(env, f, 'right')
        settle(env)
        assert.deepEqual(emptyIds(env), ['left'])
        assert.equal(st(env, 'assistPartner'), null, 'floating')
        assert.deepEqual(st(env, 'assistWindows'), [c, y], 'floating: most recent first')
    }
    {
        const env = assistSetup()
        const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
        keySnap(env, y, 'topRight')
        keySnap(env, x, 'left')
        settle(env)
        call(env, 'endAssist', 'test')
        keySnap(env, x, 'topRight')
        settle(env)
        assert.equal(st(env, 'assistPartner'), null, 'half onto a quarter')
        assert.deepEqual(st(env, 'assistWindows'), [c, y])
    }
})

test('swap offer: none across monitors, the zone left being another monitor\'s', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const y = addWindow(env, { output: B, x: 2300 })
    const x = addWindow(env)
    env.placeInTile(y, env.tilesOf(B).left)
    keySnap(env, x, 'right')
    settle(env)
    call(env, 'endAssist', 'test')
    env.logs.length = 0
    // Meta+Right again: on to B's left half, over Y; A's right half is
    // not B's.
    moveTiled(env, x, B, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(st(env, 'assistScreen'), B)
    assert.deepEqual(emptyIds(env), ['right'])
    assert.deepEqual(st(env, 'assistWindows'), [y])
    assert.equal(st(env, 'assistPartner'), null)
    assert.equal(st(env, 'assistFromZone'), '')
    assert.doesNotMatch(openLine(env), /swap=/)
})

test('swap offer: kept through the assist being worked out again; turning Snap Assist off ends it', () => {
    const { env, x, y, c } = sideBySide()
    keySnap(env, x, 'right')
    settle(env)
    assert.equal(st(env, 'assistPartner'), y)
    // A reconfigure with it still on works the assist out again.
    env.rt.onSettingsChanged()
    assert.equal(st(env, 'assistPartner'), y)
    assert.deepEqual(st(env, 'assistWindows'), [y, c])
    env.config.snapAssist = false
    env.rt.onSettingsChanged()
    assert.equal(st(env, 'assistActive'), false)
    assert.equal(st(env, 'assistPartner'), null)
})

// ---- Auto swap: a snapped window moved onto another snapped window of
// the same shape trades places with it at once ----

// Y in the right half, X in the left half, C floating, X on top and active.
// `config`: the settings (auto swap on, Snap Assist off, unless given).
function swapPair(config = { autoSwap: true }) {
    const env = setup({ config })
    const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, y, 'right')
    keySnap(env, x, 'left')
    settle(env)
    call(env, 'endAssist', 'test')
    env.logs.length = 0
    env.manages.length = 0
    env.raises.length = 0
    return { env, x, y, c, tiles: env.tilesOf(env.Workspace.screens[0]) }
}
const swapLines = (env) => env.logs.filter((l) => l.includes('auto swap'))

test('auto swap: Meta+arrow onto the other half swaps the two, Snap Assist off; Y raised, X keeps the focus', () => {
    const { env, x, y, tiles } = swapPair({ autoSwap: true, debugLog: true })
    keySnap(env, x, 'right')
    assert.equal(y.tile, tiles.right, 'nothing before KWin has applied the tile (assistTimer)')
    settle(env)
    assert.equal(x.tile, tiles.right)
    assert.equal(y.tile, tiles.left)
    assert.deepEqual(env.manages, [{ zone: 'left', window: y }])
    assert.deepEqual(env.raises, [y])
    assert.equal(env.Workspace.activeWindow, x, 'Y is not activated')
    assert.equal(st(env, 'assistActive'), false)
    assert.deepEqual(swapLines(env), ['[kde-snap-overlay] auto swap left right tiled'])
    // Y's move is the script's own: no snap of its own waits.
    assert.equal(env.timers.assist.running, false, 'no snap for Y')
    assert.equal(st(env, 'snapWindow'), null)
    // Its zone is remembered: Meta+Right on Y now is a snap onto X, which
    // swaps them back.
    keySnap(env, y, 'right')
    settle(env)
    assert.equal(y.tile, tiles.right)
    assert.equal(x.tile, tiles.left)
})

test('auto swap: a drag to KWin\'s edge tiling and a drop on the popup', () => {
    {
        const { env, x, y, tiles } = swapPair()
        edgeSnap(env, x, 'right')
        settle(env)
        assert.equal(x.tile, tiles.right)
        assert.equal(y.tile, tiles.left)
    }
    {
        const { env, x, y, tiles } = swapPair()
        hoverCard(env, x, 0, 'right')
        env.placeInTile(x, null)
        finish(x)
        fireCommit(env)
        settle(env)
        assert.equal(x.tile, tiles.right)
        assert.equal(y.tile, tiles.left)
    }
})

test('auto swap with Snap Assist on: halves leave nothing to offer; quarters open the assist for the rest, no swap offer', () => {
    {
        const { env, x, y, tiles } = swapPair({ autoSwap: true, snapAssist: true })
        keySnap(env, x, 'right')
        settle(env)
        assert.equal(y.tile, tiles.left)
        assert.equal(st(env, 'assistActive'), false, 'both halves filled')
    }
    const env = setup({ config: { autoSwap: true, snapAssist: true } })
    const tiles = env.tilesOf(env.Workspace.screens[0])
    const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, y, 'topRight')
    keySnap(env, x, 'bottomLeft')
    settle(env)
    call(env, 'endAssist', 'test')
    env.logs.length = 0
    keySnap(env, x, 'topRight')
    settle(env)
    assert.equal(x.tile, tiles.topRight)
    assert.equal(y.tile, tiles.bottomLeft)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['topLeft', 'bottomRight'])
    assert.deepEqual(st(env, 'assistWindows'), [c])
    assert.equal(st(env, 'assistPartner'), null)
    assert.equal(st(env, 'assistFromZone'), '')
    assert.doesNotMatch(openLine(env), /swap=/)
})

test('a swap into a half fills it, though the card dropped on splits that half', () => {
    // X from the right half dropped on the left of "left half + right
    // quarters", over Y. Y ends in the right half: its quarters stay dark.
    for (const autoSwap of [false, true]) {
        const env = setup({ config: { snapAssist: true, autoSwap, layoutSlot4: 3 } })
        const tiles = env.tilesOf(env.Workspace.screens[0])
        const [y, c, x] = [addWindow(env), addWindow(env), addWindow(env)]
        keySnap(env, y, 'left')
        keySnap(env, x, 'right')
        settle(env)
        call(env, 'endAssist', 'test')
        dropOnCard(env, x, 3, 'left')
        settle(env)
        if (!autoSwap) {
            assert.deepEqual(emptyIds(env), ['right'], 'the swap offer')
            assert.equal(call(env, 'placeInZone', y, 'right'), true)
            settle(env)
        }
        assert.equal(x.tile, tiles.left)
        assert.equal(y.tile, tiles.right)
        assert.equal(st(env, 'assistActive'), false, 'autoSwap ' + autoSwap + ': nothing left to fill, though ' + (c.tile ? 'C is tiled' : 'C floats'))
    }
})

test('auto swap: none when off (the default), from a floating window, between shapes, or under a keep-above window', () => {
    // Off: X simply stays on top of Y, as ever.
    for (const config of [{}, { snapAssist: true }]) {
        const { env, x, y, tiles } = swapPair(config)
        keySnap(env, x, 'right')
        settle(env)
        assert.equal(x.tile, tiles.right)
        assert.equal(y.tile, tiles.right, 'off: ' + JSON.stringify(config))
        assert.deepEqual(env.manages, [])
    }
    {
        const env = setup({ config: { autoSwap: true } })
        const tiles = env.tilesOf(env.Workspace.screens[0])
        const [y, f] = [addWindow(env), addWindow(env)]
        keySnap(env, y, 'right')
        settle(env)
        keySnap(env, f, 'right')
        settle(env)
        assert.equal(y.tile, tiles.right, 'floating')
        assert.deepEqual(env.manages, [])
    }
    {
        const env = setup({ config: { autoSwap: true } })
        const tiles = env.tilesOf(env.Workspace.screens[0])
        const [y, x] = [addWindow(env), addWindow(env)]
        keySnap(env, y, 'topRight')
        keySnap(env, x, 'left')
        settle(env)
        keySnap(env, x, 'topRight')
        settle(env)
        assert.equal(y.tile, tiles.topRight, 'half onto a quarter')
        assert.deepEqual(env.manages, [])
    }
    {
        const { env, x, y, tiles } = swapPair()
        y.keepAbove = true
        keySnap(env, x, 'right')
        settle(env)
        assert.equal(y.tile, tiles.right, 'keep-above')
        assert.deepEqual(env.manages, [])
    }
})

test('auto swap: a window KWin refuses stays where it was, and the assist then offers the swap', () => {
    const { env, x, y, c, tiles } = swapPair({ autoSwap: true, snapAssist: true, debugLog: true })
    y.unmanageable = true
    keySnap(env, x, 'right')
    settle(env)
    assert.equal(y.tile, tiles.right)
    assert.deepEqual(swapLines(env), ['[kde-snap-overlay] auto swap left right refused by KWin'])
    assert.equal(st(env, 'assistActive'), true)
    assert.equal(st(env, 'assistPartner'), y)
    assert.deepEqual(st(env, 'assistWindows'), [y, c])
})

test('auto swap: tracks snaps on its own; turning it on remembers the zones, turning both off forgets them', () => {
    const env = setup()
    const tiles = env.tilesOf(env.Workspace.screens[0])
    const [y, x] = [addWindow(env), addWindow(env)]
    keySnap(env, y, 'right')
    keySnap(env, x, 'left')
    assert.equal(env.timers.assist.running, false, 'nothing tracked with both off')
    assert.deepEqual(Object.keys(st(env, 'lastQuickZones')), [])
    env.config.autoSwap = true
    env.rt.onSettingsChanged()
    assert.equal(Object.keys(st(env, 'lastQuickZones')).length, 2, 'both zones remembered at once')
    keySnap(env, x, 'right')
    settle(env)
    assert.equal(y.tile, tiles.left, 'the first Meta+arrow is judged against them')
    env.config.autoSwap = false
    env.rt.onSettingsChanged()
    assert.deepEqual(Object.keys(st(env, 'lastQuickZones')), [])
})

test('successive snaps open one assist', () => {
    const env = assistSetup()
    const [a] = [addWindow(env), addWindow(env)]
    // Meta+Left then Meta+Up within the settle wait: KWin ends in the
    // top-left quarter; only that snap opens an assist.
    keySnap(env, a, 'left')
    keySnap(env, a, 'topLeft')
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomLeft', 'bottomRight'])
    assert.equal(env.logs.filter((l) => l.includes('assist open')).length, 1)
    // A new snap while one is open ends it and starts a fresh one.
    keySnap(env, a, 'left')
    assert.equal(st(env, 'assistActive'), false)
    settle(env)
    assert.equal(st(env, 'assistActive'), true)
    assert.deepEqual(emptyIds(env), ['right'])
    assert.equal(env.logs.filter((l) => l.includes('assist open')).length, 2)
})

// Workspace::updateWindowVisibilityAndActivateOnDesktopChange: before
// announcing a switch, KWin requests each window's tile of the new desktop
// (none for a window on all desktops tiled on another desktop, its old tile
// again on the way back), which looks like a keyboard snap
// (tests/kwin: s_assist_desktop_switch_ends).
test('a desktop switch cancels a snap waiting on that monitor', () => {
    const [A, B] = twoScreens()
    const env = assistSetup({ screens: [A, B] })
    const [a] = [addWindow(env), addWindow(env)]
    env.placeInTile(a, env.tilesOf(A).left)
    assert.equal(env.timers.assist.running, true, 'setup: a tile change outside a drag counts as a snap')
    env.Workspace.currentDesktopChanged.emit(D2, D1, B)
    assert.equal(env.timers.assist.running, true, 'another monitor\'s switch leaves it')
    env.Workspace.currentDesktopChanged.emit(D2, D1, A)
    assert.equal(env.timers.assist.running, false)
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    // Without per-output desktops KWin names no output.
    keySnap(env, a, 'right')
    env.Workspace.currentDesktopChanged.emit(D1)
    assert.equal(env.timers.assist.running, false)
})

// The same re-tile on another monitor while an assist is open: no snap, so
// that assist stays (tests/kwin: s_assist_other_monitor_retile_keeps). A
// real new snap ends it once it has survived the settle wait.
test('a snap ends an open assist only after the settle wait', () => {
    const [A, B] = twoScreens()
    const { env, a } = openOnRight({ screens: [A, B] })
    const w = addWindow(env, { output: B, x: 2300 })
    env.placeInTile(w, env.tilesOf(B).left)
    assert.equal(env.timers.assist.running, true, 'setup: it counts as a snap')
    assert.equal(st(env, 'assistActive'), true, 'not ended before the settle wait')
    env.Workspace.currentDesktopChanged.emit(D1, D2, B)
    assert.equal(st(env, 'assistActive'), true, 'KWin re-tiling on another monitor\'s switch')
    assert.equal(st(env, 'assistSnapped'), a)
    assert.equal(assistEnds(env).length, 0)
    // A real snap on the other monitor: the open assist gives way to it.
    addWindow(env, { output: B, x: 2400 })
    env.placeInTile(w, env.tilesOf(B).right)
    assert.equal(st(env, 'assistActive'), true)
    settle(env)
    assert.ok(assistEnds(env)[0].includes('snap'))
    assert.equal(st(env, 'assistSnapped'), w)
    assert.equal(st(env, 'assistScreen'), B)
})

test('no assist when the popup snap did not happen', () => {
    const env = assistSetup()
    const other = addWindow(env)
    const w = addWindow(env)
    addWindow(env)
    env.Workspace._active = other
    env.Workspace.refuseActivation = true
    hoverCard(env, w, 0, 'left')
    env.Workspace._active = other // a Meta+drag: the dragged window is not active
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
    assert.equal(env.timers.assist.running, false)
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    // The slot ran, but KWin did not tile the window (Tile::manage refused
    // it): no snap is waiting either.
    const refused = assistSetup()
    const x = addWindow(refused)
    addWindow(refused)
    hoverCard(refused, x, 0, 'left')
    x.unmanageable = true
    finish(x)
    fireCommit(refused)
    assert.deepEqual(refused.calls, [{ slot: 'Left', window: x }])
    assert.equal(x.tile, null)
    assert.equal(refused.timers.assist.running, false)
    settle(refused)
    assert.equal(st(refused, 'assistActive'), false)
})

test('own placements and final activation open nothing', () => {
    const { env, b, c, d } = openOnQuarters()
    for (const [w, zone] of [[b, 'topRight'], [c, 'bottomLeft']]) {
        call(env, 'placeInZone', w, zone)
        assert.equal(st(env, 'assistActive'), true, 'its own placement does not end it')
        assert.equal(env.timers.assist.running, false, 'nor start a new one')
    }
    call(env, 'placeInZone', d, 'bottomRight')
    assert.equal(env.Workspace.activeWindow, d)
    assert.equal(env.timers.assist.running, false)
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
    assert.deepEqual(assistEnds(env).length, 1)
    assert.ok(assistEnds(env)[0].includes('done'))
    // The placed windows' zones are remembered: moving one on by keyboard
    // later is a snap again, keeping its zone (another monitor) is not.
    keySnap(env, b, 'topRight')
    assert.equal(env.timers.assist.running, false, 'same zone: not a snap')
})

// ---- Snap groups: bring up snapped windows together ----
// A quick-tiled window brought up (its Window.stackingOrder index rose) and
// now on top of its screen's windows brings up the windows snapped beside it
// (its visible top layer, Logic.groupToRaise) right behind it, with
// Workspace.raiseWindow only (never activates, docs/kwin-notes.md). The
// fake's raiseWindow restacks as KWin does: every window whose index changed
// emits stackingOrderChanged at once (layers.cpp, window.cpp:326).

const groupSetup = (opts = {}) => setup({ ...opts, config: { snapGroups: true, ...opts.config } })
// How many stackingOrderChanged handlers a window has.
const hooks = (w) => w.stackingOrderChanged.hs.length
// A click on `w`: KWin raises it and activates it.
const click = (env, w) => {
    env.restack(w)
    env.Workspace.activeWindow = w
}
// KWin removing a window from the stacking order (a close, once its
// animation ends): every window whose index changed is told.
const unstack = (env, w) => {
    const before = env.Workspace.stackingOrder.slice()
    env.Workspace.stackingOrder = before.filter((x) => x !== w)
    env.Workspace.stackingOrder.forEach((x, i) => { if (before[i] !== x) x.stackingOrderChanged.emit() })
}
// The stacking order from the top.
const topDown = (env) => env.Workspace.stackingOrder.slice().reverse()
// A left and B right (Meta+arrow), floating C above them: the stack is
// A, B, C from the bottom; nothing raised yet.
function groupOf(opts) {
    const env = groupSetup(opts)
    const [A, B, C] = [addWindow(env), addWindow(env), addWindow(env)]
    A.caption = 'Editor'
    keySnap(env, A, 'left')
    keySnap(env, B, 'right')
    env.runLater()
    assert.deepEqual(env.raises, [], 'setup: snapping raises nothing')
    return { env, A, B, C }
}

test('snap groups: main.qml declares the setting, the state and the functions', () => {
    for (const n of ['groupHooks', 'groupRaised', 'groupRaising', 'groupMemory', 'groupCount']) {
        assert.match(qml, new RegExp('^    property \\w+ ' + n + ':', 'm'), 'main.qml declares ' + n)
    }
    for (const n of ['syncGroupHook', 'dropGroupHook', 'onGroupRestack', 'groupPass', 'rememberGroup', 'currentGroups']) {
        assert.ok(fns[n], 'main.qml defines ' + n)
    }
})

test('snap groups: off by default, no stacking hookups', () => {
    const env = setup()
    const [A, B, C] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, A, 'left')
    keySnap(env, B, 'right')
    for (const w of [A, B, C]) assert.equal(hooks(w), 0, 'window ' + w.id)
    click(env, A)
    env.runLater()
    assert.deepEqual(env.raises, [])
    assert.deepEqual(Object.keys(st(env, 'groupHooks')), [])
})

test('snap groups: clicking A raises B behind it', () => {
    const { env, A, B, C } = groupOf()
    click(env, A)
    env.runLater()
    assert.deepEqual(topDown(env), [A, B, C], 'A, then B, with C below')
    assert.equal(env.Workspace.activeWindow, A, 'only A has the focus')
    assert.deepEqual(env.raises, [B, A], 'B raised, then A')
    assert.deepEqual(env.order.filter((o) => o.startsWith('activate')), ['activate ' + A.id], 'nothing else activated')
    assert.ok(env.logs.includes('[kde-snap-overlay] group raise Editor + 1'), 'the debug line')
})

test('snap groups: clicking a dialog of A brings A up with its group', () => {
    const { env, A, B, C } = groupOf()
    const dialog = addWindow(env)
    dialog.transient = true
    dialog.transientFor = A
    click(env, C)
    env.runLater()
    assert.deepEqual(env.raises, [], 'setup: a floating window raised brings nothing up')
    click(env, dialog)
    env.runLater()
    assert.deepEqual(env.raises, [B, A])
    assert.deepEqual(topDown(env), [dialog, A, B, C], 'the dialog stays above A')
})

// A hover focus policy activates without raising (docs/kwin-notes.md).
test('snap groups: activation alone raises nothing', () => {
    const env = groupSetup()
    const [B, C, A] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, A, 'left')
    keySnap(env, B, 'right')
    assert.deepEqual(topDown(env), [A, C, B], 'setup: A on top, C over B')
    env.Workspace.activeWindow = B
    env.Workspace.activeWindow = A
    env.runLater()
    assert.deepEqual(env.raises, [])
    assert.deepEqual(topDown(env), [A, C, B])
})

test('snap groups: a window leaving from above raises nothing', () => {
    const { env, A, B, C } = groupOf()
    const D = mkWindow(env.Workspace)
    env.Workspace.stackingOrder = [D].concat(env.Workspace.stackingOrder.filter((x) => x !== D))
    env.Workspace.windowAdded.emit(D)
    // C over B minimized (KWin keeps it in the stack), then closed: B is
    // the top-most window now, without being raised.
    C.minimized = true
    env.runLater()
    env.Workspace.windowRemoved.emit(C)
    unstack(env, C)
    env.runLater()
    assert.deepEqual(env.raises, [])
    // A window below them closing lowers their indices: no raise either.
    env.Workspace.windowRemoved.emit(D)
    unstack(env, D)
    env.runLater()
    assert.deepEqual(env.raises, [])
    assert.deepEqual(topDown(env), [B, A])
})

// Workspace::addWaylandWindow: a window KWin maps without activating it
// (focus stealing prevention, a window taking no input) goes under the
// active window (restackWindowUnderActive → stackBelow), which lifts the
// active window's index; updateStackingOrder tells every moved window, then
// windowAdded is emitted, all in one call.
test('snap groups: a new window KWin does not activate brings nothing up', () => {
    const { env, A, B, C } = groupOf()
    click(env, A)
    env.runLater()
    assert.deepEqual(env.raises, [B, A], 'setup: the group raise')
    const N = mkWindow(env.Workspace)
    const before = env.Workspace.stackingOrder.filter((x) => x !== N)
    const at = before.indexOf(A)
    env.Workspace.stackingOrder = before.slice(0, at).concat([N], before.slice(at))
    env.Workspace.stackingOrder.forEach((x, i) => { if (x !== N && before[i] !== x) x.stackingOrderChanged.emit() })
    env.Workspace.windowAdded.emit(N)
    env.runLater()
    assert.deepEqual(env.raises, [B, A], 'nothing more raised')
    assert.deepEqual(topDown(env), [A, N, B, C], 'the new window stays right under A')
})

// Idempotent: our own raises re-fire the signals, the group is found in
// place and nothing more happens.
test('snap groups: no loop', () => {
    const { env, A, B, C } = groupOf()
    click(env, A)
    env.runLater()
    assert.deepEqual(env.raises, [B, A], 'setup: the group raise')
    env.runLater()
    assert.deepEqual(env.raises, [B, A], 'the signals it caused raise nothing more')
    // B clicked, with A right below it: the group is in place already.
    click(env, B)
    env.runLater()
    assert.deepEqual(env.raises, [B, A], 'a group already in place is left alone')
    assert.deepEqual(topDown(env), [B, A, C])
})

// Workspace::lowerWindow puts a window at the bottom: every window that was
// below it moves up an index without being raised. Only one then on top of
// its screen's windows could count (architecture: known limitations).
test('snap groups: windows lifted by a window lowered under them stay put unless on top', () => {
    const { env, A, B, C } = groupOf()
    const W = addWindow(env)
    env.runLater()
    const before = env.Workspace.stackingOrder.slice()
    env.Workspace.stackingOrder = [W].concat(before.filter((x) => x !== W))
    env.Workspace.stackingOrder.forEach((x, i) => { if (before[i] !== x) x.stackingOrderChanged.emit() })
    env.runLater()
    assert.deepEqual(env.raises, [], 'A and B moved up, under C: nothing')
    assert.deepEqual(topDown(env), [C, B, A, W])
})

test('group pass runs once per burst', () => {
    // Nine tiled windows (the left side layered) and a floating one on top.
    const env = groupSetup()
    const zones = ['left', 'topLeft', 'bottomLeft', 'left', 'topLeft', 'bottomLeft', 'left', 'topLeft', 'right']
    const wins = zones.map(() => addWindow(env))
    addWindow(env)
    zones.forEach((z, i) => keySnap(env, wins[i], z))
    const pass = env.rt.get('groupPass')
    let runs = 0
    env.rt.set('groupPass', function groupPass() { runs++; return pass() })
    click(env, wins[0])
    assert.equal(runs, 0, 'deferred: nothing runs inside the burst')
    env.runLater()
    assert.equal(runs, 1, 'one pass for the ten windows reindexed')
    assert.equal(env.laterRuns.filter((n) => n === 'groupPass').length, 1)
    assert.deepEqual(env.raises, [wins[8], wins[0]], 'the right half, then the clicked window')
})

test('group pass survives a closed window', () => {
    const { env, A, B } = groupOf()
    click(env, A)
    env.Workspace.windowRemoved.emit(A)
    assert.doesNotThrow(() => env.runLater())
    assert.deepEqual(env.raises, [], 'the closed trigger raises nothing')
    // A member closed before the pass is never raised.
    const m = groupOf()
    click(m.env, m.A)
    m.env.Workspace.windowRemoved.emit(m.B)
    assert.doesNotThrow(() => m.env.runLater())
    assert.ok(!m.env.raises.includes(m.B), 'the closed member is not raised')
    assert.equal(hooks(m.B), 0, 'a closed window\'s hook is gone')
})

test('snap groups: suspended during an assist and a drag', () => {
    for (const flag of ['assistActive', 'dragging']) {
        const { env, A } = groupOf()
        env.rt.set(flag, true)
        click(env, A)
        env.runLater()
        assert.deepEqual(env.raises, [], flag)
    }
    // A raise while either was on counts not even once it is over.
    const { env, A } = groupOf()
    env.rt.set('dragging', true)
    click(env, A)
    env.rt.set('dragging', false)
    env.runLater()
    assert.deepEqual(env.raises, [], 'a raise during a drag')
    // Snap Assist's own placement raises the placed window, and its last
    // one ends the assist before the deferred pass: still no group raise.
    const a = groupSetup({ config: { snapAssist: true } })
    const [x, y, f] = [addWindow(a), addWindow(a), addWindow(a)]
    keySnap(a, x, 'left')
    settle(a)
    assert.equal(st(a, 'assistActive'), true, 'setup: the assist is open')
    call(a, 'placeInZone', y, 'right')
    assert.equal(st(a, 'assistActive'), false, 'setup: the assist filled up')
    a.runLater()
    assert.deepEqual(a.raises, [y], 'only the placement\'s own raise')
    assert.deepEqual(topDown(a), [y, f, x])
})

test('snap groups: a floating or maximized window raised does nothing', () => {
    const { env, B, C } = groupOf()
    click(env, C)
    env.runLater()
    assert.deepEqual(env.raises, [], 'floating C')
    // B maximized by its app: KWin takes it out of its tile.
    env.placeInTile(B, null)
    click(env, B)
    env.runLater()
    assert.deepEqual(env.raises, [], 'maximized B')
})

test('snap groups: the other screen is untouched', () => {
    const [SA, SB] = twoScreens()
    const env = groupSetup({ screens: [SA, SB] })
    const [L, R, F] = [addWindow(env), addWindow(env), addWindow(env)]
    const [X, Y, G] = [0, 1, 2].map(() => addWindow(env, { output: SB, x: 2300 }))
    keySnap(env, L, 'left')
    keySnap(env, R, 'right')
    keySnap(env, X, 'left')
    keySnap(env, Y, 'right')
    click(env, L)
    env.runLater()
    assert.deepEqual(env.raises, [R, L], 'only the screen\'s own group')
    const onB = (env) => env.Workspace.stackingOrder.filter((w) => w.output === SB)
    assert.deepEqual(onB(env), [X, Y, G], 'the other screen\'s windows keep their order')
    click(env, X)
    env.runLater()
    assert.deepEqual(env.raises, [R, L, Y, X], 'its own group there, not screen A\'s windows')
    assert.deepEqual(onB(env), [G, Y, X])
    assert.deepEqual(env.Workspace.stackingOrder.filter((w) => w.output === SA), [F, R, L])
})

// Remembered groups: what was snapped side by side stays together.
const rememberSetup = (opts = {}) => groupSetup({ ...opts, config: { snapGroupsRemember: true, ...opts.config } })
const cancelTimers = (env) => { env.timers.assist.running = false; call(env, 'cancelSnap') }
const snapNow = (env, w, zone) => { keySnap(env, w, zone); settle(env); env.runLater() }
// Brings `w` up; returns what came up with it (the windows raised but it).
const brings = (env, w) => {
    env.raises.length = 0
    click(env, w)
    env.runLater()
    return env.raises.filter((x) => x !== w)
}
// Opens a window another script tiles in `zone` as KWin announces it, heard
// before our script or after it.
function openTiled(env, zone, oursFirst) {
    const w = mkWindow(env.Workspace)
    env.Workspace._active = w
    if (oursFirst) env.Workspace.windowAdded.emit(w)
    env.placeInTile(w, env.tilesOf(w.output)[zone])
    if (!oursFirst) env.Workspace.windowAdded.emit(w)
    env.runLater()
    settle(env)
    return w
}
const closeWindow = (env, w) => {
    env.placeInTile(w, null)
    env.Workspace.stackingOrder = env.Workspace.stackingOrder.filter((x) => x !== w)
    env.Workspace.windowRemoved.emit(w)
}
// T1 left + T2 right, then M maximized over them, X right and M picked left.
function twoPairs(config = {}) {
    const env = rememberSetup({ config: { snapAssist: true, ...config } })
    const [T1, T2, M, X] = [addWindow(env), addWindow(env), addWindow(env), addWindow(env)]
    snapNow(env, T1, 'left')
    if (st(env, 'assistActive')) call(env, 'placeInZone', T2, 'right')
    maximize(env, M)
    click(env, X)
    snapNow(env, X, 'right')
    assert.deepEqual(emptyIds(env), ['left'], 'setup: the assist beside X')
    return { env, T1, T2, M, X }
}

test('remembered groups: two pairs stay two pairs, whatever is clicked between', () => {
    const { env, T1, T2, M, X } = twoPairs()
    call(env, 'placeInZone', M, 'left')
    env.runLater()
    for (const [w, mate] of [[T1, T2], [X, M], [T2, T1], [M, X], [T1, T2], [T2, T1], [X, M], [T1, T2]]) {
        const up = brings(env, w)
        assert.deepEqual(topDown(env).slice(0, 2), [w, mate])
        assert.ok(up.every((u) => u === mate), 'nothing but its partner came up')
    }
})

test('remembered groups: the assist dismissed leaves the snapped window alone', () => {
    const { env, T1, T2, M, X } = twoPairs()
    call(env, 'endAssist', 'escape')
    click(env, M)
    env.runLater()
    assert.deepEqual(brings(env, X), [], 'X comes up alone, no terminal')
    assert.deepEqual(brings(env, T1), [T2], 'and the pair under it is whole')
})

test('remembered groups: a new snap changes partners, by dropping on the zone it already fills too', () => {
    const { env, T1, T2, M, X } = twoPairs()
    call(env, 'placeInZone', M, 'left')
    env.runLater()
    brings(env, X)
    // T2, in the right half under X, dropped there again beside M.
    dropOnCard(env, T2, 0, 'right')
    settle(env)
    env.runLater()
    brings(env, T1)
    assert.deepEqual(brings(env, M), [T2])
    assert.deepEqual(brings(env, X), [], 'X lost its partner')
    assert.deepEqual(brings(env, T1), [], 'and so did T1')
})

test('remembered groups: back to the same tile at the screen edge is a snap, an Escape is not', () => {
    for (const [x, mates] of [[1910, 'M'], [900, 'T1']]) {
        const { env, T1, T2, M, X } = twoPairs()
        call(env, 'placeInZone', M, 'left')
        env.runLater()
        brings(env, X)
        const tile = T2.tile
        env.restack(T2)
        env.Workspace._active = T2
        startDrag(env, T2)
        env.placeInTile(T2, null)
        T2.x += 200
        env.Workspace.cursorPos = { x, y: 500 }
        env.rt.onTick()
        finish(T2, () => env.placeInTile(T2, tile))
        settle(env)
        env.runLater()
        assert.equal(st(env, 'assistActive'), false, 'no assist either way')
        brings(env, X)
        assert.deepEqual(brings(env, T2), [mates === 'M' ? M : T1], 'released at x=' + x)
    }
})

test('remembered groups: a member that leaves its tile is out, the others stay together', () => {
    const env = rememberSetup()
    const [a, b, c, d, f] = [0, 1, 2, 3, 4].map(() => addWindow(env))
    for (const [w, z] of [[a, 'topLeft'], [b, 'topRight'], [c, 'bottomLeft'], [d, 'bottomRight']]) snapNow(env, w, z)
    assert.deepEqual(new Set([a, b, c, d].map((w) => groupIdOf(env, w))).size, 1, 'one group of four')
    maximize(env, b)
    env.restack(b)
    env.runLater()
    assert.deepEqual(brings(env, a), [c, d], 'without the maximized b')
    // Put back where it was as it is restored (Window Geometry Restore): in again.
    unmaximize(env, b, () => env.placeInTile(b, env.tilesOf(b.output).topRight))
    env.restack(f)
    env.runLater()
    assert.ok(brings(env, a).includes(b), 'back in its tile')
    // f snapped over the left half takes a's and c's place.
    snapNow(env, f, 'left')
    brings(env, a)
    assert.deepEqual(new Set(brings(env, f)), new Set([b, d]))
    assert.deepEqual(brings(env, a), [c], 'the two it replaced stay together')
    env.Workspace.windowRemoved.emit(d)
    assert.equal(groupIdOf(env, d), 0, 'a closed window is forgotten')
    assert.equal(st(env, 'groupMemory').some((g) => Object.keys(g.tiles).includes(String(d.internalId))), false)
})

test('remembered groups: a window moved to another monitor leaves its group', () => {
    const [SA, SB] = twoScreens()
    const env = rememberSetup({ screens: [SA, SB] })
    const [a, b] = [addWindow(env), addWindow(env)]
    const q = addWindow(env, { output: SB, x: 2300 })
    env.placeInTile(q, env.tilesOf(SB).right)
    cancelTimers(env)
    snapNow(env, a, 'left')
    snapNow(env, b, 'right')
    moveTiled(env, a, SB, 'left') // Meta+Shift+arrow: a move, no snap
    settle(env)
    assert.deepEqual(brings(env, b), [], 'b lost it')
    env.restack(q)
    env.runLater()
    const f = addWindow(env, { output: SB, x: 2300 })
    env.restack(f)
    assert.deepEqual(brings(env, a), [q], 'and it goes by what it sees there')
})

test('remembered groups: a layout filled over a group leaves that group whole', () => {
    // Card 3: left half + right quarters. b's half is no zone of it, so b is
    // seen beside d until q and r cover it.
    const env = rememberSetup({ config: { snapAssist: true, layoutSlot4: 3 } })
    const [a, b, q, r, d] = [0, 1, 2, 3, 4].map(() => addWindow(env))
    snapNow(env, a, 'left')
    if (st(env, 'assistActive')) call(env, 'placeInZone', b, 'right')
    click(env, d)
    env.runLater()
    dropOnCard(env, d, 3, 'left')
    settle(env)
    assert.deepEqual(emptyIds(env), ['topRight', 'bottomRight'], 'setup')
    call(env, 'placeInZone', q, 'topRight')
    assert.equal(groupIdOf(env, b), groupIdOf(env, a), 'b is back with a')
    call(env, 'placeInZone', r, 'bottomRight')
    env.runLater()
    assert.deepEqual(brings(env, a), [b], 'the pair under it')
    assert.deepEqual(new Set(brings(env, d)), new Set([q, r]))
    // Dismissed instead: b is seen beside d, so they are a pair.
    const e = rememberSetup({ config: { snapAssist: true, layoutSlot4: 3 } })
    const [a2, b2, , d2] = [0, 1, 2, 3].map(() => addWindow(e))
    snapNow(e, a2, 'left')
    if (st(e, 'assistActive')) call(e, 'placeInZone', b2, 'right')
    click(e, d2)
    e.runLater()
    dropOnCard(e, d2, 3, 'left')
    settle(e)
    call(e, 'endAssist', 'escape')
    assert.equal(groupIdOf(e, d2), groupIdOf(e, b2))
})

test('remembered groups: a pair snapped over another, one window at a time, leaves that one whole', () => {
    for (const snapAssist of [false, true]) {
        const env = rememberSetup({ config: { snapAssist } })
        const [a, b, d, e] = [0, 1, 2, 3].map(() => addWindow(env))
        const over = (w, zone) => {
            click(env, w)
            env.runLater()
            snapNow(env, w, zone)
            call(env, 'endAssist', 'test')
            env.runLater()
        }
        over(a, 'left')
        over(b, 'right')
        over(d, 'left')
        assert.equal(groupIdOf(env, d), groupIdOf(env, b), 'd is seen beside b')
        over(e, 'right')
        for (const [w, mate] of [[a, b], [d, e], [b, a], [e, d], [a, b]]) {
            brings(env, w)
            assert.deepEqual(topDown(env).slice(0, 2), [w, mate])
        }
        // e pulled off its tile again: a and b are still a pair.
        env.placeInTile(e, null)
        assert.equal(groupIdOf(env, a), groupIdOf(env, b), 'a and b')
        assert.notEqual(groupIdOf(env, d), groupIdOf(env, b), 'd on its own')
    }
})

test('remembered groups: quarters over a group, one at a time, leave that group whole', () => {
    const env = rememberSetup()
    const [a, b, c, d, e, f] = [0, 1, 2, 3, 4, 5].map(() => addWindow(env))
    for (const [w, z] of [[a, 'left'], [b, 'topRight'], [c, 'bottomRight'], [d, 'left'], [e, 'topRight'], [f, 'bottomRight']]) {
        click(env, w)
        env.runLater()
        snapNow(env, w, z)
    }
    assert.deepEqual(new Set(brings(env, a)), new Set([b, c]))
    assert.deepEqual(new Set(brings(env, d)), new Set([e, f]))
})

// Whole layouts snapped one over the other, each in any order: every one is a
// group, and still is as windows close, whichever they are.
test('remembered groups: layouts stacked at random stay whole, also as windows close', () => {
    let seed = 7
    const tl = 'topLeft', tr = 'topRight', bl = 'bottomLeft', br = 'bottomRight'
    const cards = [['left', 'right'], ['top', 'bottom'], [tl, tr, bl, br], ['left', tr, br], [tl, bl, 'right'],
        ['top', bl, br], [tl, tr, 'bottom']]
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
    for (let round = 0; round < 150; round++) {
        const env = rememberSetup()
        const layers = []
        const log = []
        for (let k = 0; k < 2 + rnd(2); k++) {
            const zones = [...cards[rnd(cards.length)]]
            const layer = []
            while (zones.length) {
                const zone = zones.splice(rnd(zones.length), 1)[0]
                const w = addWindow(env)
                click(env, w)
                env.runLater()
                snapNow(env, w, zone)
                layer.push(w)
                log.push(k + zone)
            }
            layers.push(layer)
        }
        const whole = (when) => {
            const ids = layers.map((l) => [...new Set(l.map((w) => groupIdOf(env, w)))])
            layers.forEach((l, k) => {
                if (l.length < 2) return
                assert.equal(ids[k].length, 1, 'round ' + round + ' layer ' + k + ' split ' + when + ': ' + log)
                assert.ok(ids[k][0] > 0)
                layers.forEach((m, j) => assert.ok(j === k || !ids[j].includes(ids[k][0]),
                    'round ' + round + ' layers ' + k + ' and ' + j + ' mixed ' + when + ': ' + log))
            })
        }
        whole('as snapped')
        while (layers.some((l) => l.length)) {
            const l = layers[rnd(layers.length)]
            if (!l.length) continue
            const w = l.splice(rnd(l.length), 1)[0]
            const zone = w.tile.zone
            closeWindow(env, w)
            whole('after closing ' + zone)
        }
        assert.equal(st(env, 'groupMemory').length, 0)
    }
})

test('remembered groups: a reopened window joins its pair with another pair under it', () => {
    const env = rememberSetup()
    const [a, b, d, e] = [0, 1, 2, 3].map(() => addWindow(env))
    for (const [w, z] of [[a, 'left'], [b, 'right'], [d, 'left'], [e, 'right']]) {
        click(env, w)
        env.runLater()
        snapNow(env, w, z)
    }
    brings(env, d)
    closeWindow(env, e)
    const again = openTiled(env, 'right', true)
    assert.equal(groupIdOf(env, again), groupIdOf(env, d))
    assert.equal(groupIdOf(env, a), groupIdOf(env, b))
    assert.notEqual(groupIdOf(env, a), groupIdOf(env, d))
})

test('remembered groups: a window restored to a place taken meanwhile is out of that group', () => {
    const env = rememberSetup()
    const [a, b] = [addWindow(env), addWindow(env)]
    snapNow(env, a, 'left')
    snapNow(env, b, 'right')
    const right = b.tile
    env.placeInTile(b, null)
    brings(env, a)
    const c = openTiled(env, 'right', true)
    env.placeInTile(b, right)
    const [ia, ib, ic] = [a, b, c].map((w) => groupIdOf(env, w))
    assert.equal(ia, ic)
    assert.notEqual(ib, ic)
})

test('remembered groups: a placement goes with the snapped window, not with one above it', () => {
    const env = rememberSetup({ config: { snapAssist: true } })
    const [k, d, m] = [addWindow(env), addWindow(env), addWindow(env)]
    env.placeInTile(k, env.tilesOf(k.output).right)
    k.keepAbove = true
    cancelTimers(env)
    snapNow(env, d, 'right')
    env.restack(k) // keep-above: over the snapped window
    env.runLater()
    assert.deepEqual(emptyIds(env), ['left'], 'setup')
    call(env, 'placeInZone', m, 'left')
    assert.equal(groupIdOf(env, m), groupIdOf(env, d))
    assert.equal(groupIdOf(env, k), 0)
})

test('remembered groups: an Escape at another monitor\'s edge changes nothing', () => {
    const [SA, SB] = twoScreens()
    const env = rememberSetup({ screens: [SA, SB] })
    const [a, b] = [addWindow(env), addWindow(env)]
    snapNow(env, a, 'left')
    snapNow(env, b, 'right')
    const id = groupIdOf(env, a)
    const tile = a.tile
    env.Workspace._active = a
    startDrag(env, a)
    env.placeInTile(a, null)
    a.x += 200
    env.Workspace.cursorPos = { x: 3835, y: 500 }
    env.rt.onTick()
    finish(a, () => env.placeInTile(a, tile))
    assert.equal(groupIdOf(env, a), id)
})

// KWin keeps one tile per desktop for a window on all desktops, and
// Window.tile is the current desktop's.
for (const [what, on] of [['all', {}], ['some', { desktops: [D1, D2] }]]) test('remembered groups: a window on ' + what + ' desktops has a group on each', () => {
    const env = rememberSetup()
    const w = addWindow(env, on)
    const [b, c] = [addWindow(env, { desktops: [D1] }), addWindow(env, { desktops: [D2] })]
    const [one, two] = [env.tilesOf(w.output, D1), env.tilesOf(w.output, D2)]
    assert.notEqual(one.left, two.left, 'setup: a tile tree per desktop')
    snapNow(env, b, 'right')
    snapNow(env, w, 'left')
    const id = groupIdOf(env, b)
    assert.equal(groupIdOf(env, w), id, 'setup: w and b')
    env.Workspace.currentDesktop = D2
    env.placeInTile(c, two.right)
    env.placeInTile(w, two.left)
    one.left.windows = [w] // Tile::manage clears that desktop's tiles only
    env.timers.assist.running = false
    call(env, 'cancelSnap')
    call(env, 'rememberGroup', w, w.output, [])
    assert.equal(groupIdOf(env, w), groupIdOf(env, c), 'w and c there')
    w.tile = one.left // back on the first desktop
    assert.equal(groupIdOf(env, w), id, 'still b\'s here')
    // b's own first, w's on each; no other is kept.
    assert.equal(st(env, 'groupMemory').length, 3)
    call(env, 'rememberGroup', w, w.output, [])
    assert.equal(st(env, 'groupMemory').length, 3, 'nothing piles up')
})

test('remembered groups: a window sent to another desktop leaves its partner to the group before', () => {
    const env = rememberSetup()
    const [a, b, c] = [0, 1, 2].map(() => addWindow(env, { desktops: [D1] }))
    snapNow(env, a, 'left')
    snapNow(env, b, 'right')
    snapNow(env, c, 'right')
    assert.equal(groupIdOf(env, a), groupIdOf(env, c), 'setup: c over b')
    c.desktops = [D2]
    assert.equal(c.tile, env.tilesOf(c.output, D1).right, 'setup: KWin leaves it its tile')
    assert.equal(groupIdOf(env, c), 0)
    assert.ok(groupIdOf(env, a) > 0)
    assert.equal(groupIdOf(env, a), groupIdOf(env, b))
    c.desktops = [D1]
    assert.equal(groupIdOf(env, a), groupIdOf(env, c), 'back in its place')
})

test('remembered groups: a window reopened into its place joins the group again', () => {
    for (const oursFirst of [true, false]) {
        const env = rememberSetup()
        const [a, b] = [addWindow(env), addWindow(env)]
        snapNow(env, a, 'left')
        snapNow(env, b, 'right')
        closeWindow(env, b)
        const again = openTiled(env, 'right', oursFirst)
        assert.ok(groupIdOf(env, again) > 0)
        assert.equal(groupIdOf(env, again), groupIdOf(env, a))
        const over = addWindow(env)
        click(env, over)
        env.runLater()
        assert.deepEqual(brings(env, a), [again])
    }
})

test('remembered groups: a reopened window stays with the rest when the last one snapped goes', () => {
    const env = rememberSetup()
    const [a, b, c, d] = [0, 1, 2, 3].map(() => addWindow(env))
    for (const [w, z] of [[a, 'topLeft'], [b, 'topRight'], [c, 'bottomLeft'], [d, 'bottomRight']]) snapNow(env, w, z)
    closeWindow(env, a)
    const again = openTiled(env, 'topLeft', true)
    env.placeInTile(d, null)
    assert.deepEqual(new Set([again, b, c].map((w) => groupIdOf(env, w))).size, 1)
    assert.ok(groupIdOf(env, again) > 0)
})

test('remembered groups: a window that opens tiled joins only a group with that place free', () => {
    // The place is still held (by a window under it, or a minimized one).
    for (const minimized of [false, true]) {
        const env = rememberSetup()
        const [a, b] = [addWindow(env), addWindow(env)]
        snapNow(env, a, 'left')
        snapNow(env, b, 'right')
        b.minimized = minimized
        const c = openTiled(env, 'right', true)
        assert.equal(groupIdOf(env, c), 0, 'minimized: ' + minimized)
        assert.equal(groupIdOf(env, b), groupIdOf(env, a))
    }
    // The one that had it was sent to another desktop: KWin's tile lists it on.
    const sent = rememberSetup()
    const [p, q] = [addWindow(sent), addWindow(sent)]
    snapNow(sent, p, 'left')
    snapNow(sent, q, 'right')
    p.desktops = [{ name: 'elsewhere' }]
    assert.ok(sent.tilesOf(p.output).left.windows.includes(p), 'setup: still listed')
    const r = openTiled(sent, 'left', true)
    assert.ok(groupIdOf(sent, q) > 0)
    assert.equal(groupIdOf(sent, r), groupIdOf(sent, q), 'its place is free')
    // The group is out of sight, under a maximized window.
    const env = rememberSetup()
    const [a, m] = [addWindow(env), addWindow(env)]
    snapNow(env, a, 'left')
    maximize(env, m)
    env.runLater()
    assert.equal(groupIdOf(env, openTiled(env, 'right', true)), 0, 'hidden')
    // The setting off: nothing kept.
    const off = groupSetup({})
    const x = addWindow(off)
    snapNow(off, x, 'left')
    openTiled(off, 'right', true)
    assert.deepEqual(st(off, 'groupMemory'), [])
})

test('remembered groups: an auto swap keeps the pair', () => {
    const env = rememberSetup({ config: { autoSwap: true } })
    const [a, b, f] = [addWindow(env), addWindow(env), addWindow(env)]
    snapNow(env, a, 'left')
    snapNow(env, b, 'right')
    click(env, a)
    env.runLater()
    snapNow(env, a, 'right')
    assert.equal(b.tile, env.tilesOf(b.output).left, 'setup: swapped')
    click(env, f)
    env.runLater()
    assert.deepEqual(brings(env, a), [b])
})

test('remembered groups: windows tiled with no snap see only one another', () => {
    const { env, M, X } = twoPairs()
    call(env, 'placeInZone', M, 'left')
    const [p, q] = [addWindow(env), addWindow(env)]
    env.placeInTile(p, env.tilesOf(p.output).left)
    env.placeInTile(q, env.tilesOf(q.output).right)
    cancelTimers(env)
    brings(env, X)
    assert.deepEqual(brings(env, p), [q], 'not X on top')
})

test('remembered groups: not remembered with the option off, as before', () => {
    const { env, T1, T2, M, X } = twoPairs({ snapGroupsRemember: false })
    call(env, 'placeInZone', M, 'left')
    env.runLater()
    assert.deepEqual(st(env, 'groupMemory'), [])
    assert.deepEqual(brings(env, T1), [X], 'the window seen beside it')
    // Turned on: from the next snap on. Turned off again: forgotten.
    env.config.snapGroupsRemember = true
    env.rt.onSettingsChanged()
    brings(env, T2)
    snapNow(env, T2, 'left')
    assert.equal(st(env, 'groupMemory').length > 0, true)
    env.config.snapGroupsRemember = false
    env.rt.onSettingsChanged()
    assert.deepEqual(st(env, 'groupMemory'), [])
    // Alone on, it tracks nothing.
    const off = groupSetup()
    assert.equal(st(off, 'tracksSnaps'), false)
})

test('remembered groups: nothing kept while snap groups is off', () => {
    const env = setup({ config: { snapAssist: true, snapGroupsRemember: true } })
    const [a, b] = [addWindow(env), addWindow(env)]
    snapNow(env, a, 'left')
    call(env, 'placeInZone', b, 'right')
    assert.deepEqual(st(env, 'groupMemory'), [])
    const { env: on } = twoPairs()
    assert.ok(st(on, 'groupMemory').length > 0, 'setup')
    on.config.snapGroups = false
    on.rt.onSettingsChanged()
    assert.deepEqual(st(on, 'groupMemory'), [], 'forgotten when turned off')
})

test('reconfigure connects and disconnects', () => {
    const env = setup()
    const [A, B, C] = [addWindow(env), addWindow(env), addWindow(env)]
    keySnap(env, A, 'left')
    keySnap(env, B, 'right')
    env.config.snapGroups = true
    env.rt.onSettingsChanged()
    assert.deepEqual([A, B, C].map(hooks), [1, 1, 0], 'on: the tiled windows only')
    env.rt.onSettingsChanged()
    assert.deepEqual([A, B, C].map(hooks), [1, 1, 0], 'a reconfigure while on hooks nothing twice')
    env.placeInTile(B, null)
    assert.equal(hooks(B), 0, 'a window that floats is disconnected')
    keySnap(env, C, 'right')
    assert.equal(hooks(C), 1, 'one that tiles is connected')
    click(env, B)
    click(env, A)
    env.runLater()
    assert.deepEqual(env.raises, [C, A], 'and counts')
    env.config.snapGroups = false
    env.rt.onSettingsChanged()
    assert.deepEqual([A, B, C].map(hooks), [0, 0, 0], 'off: every hook goes')
    assert.deepEqual(Object.keys(st(env, 'groupHooks')), [])
    keySnap(env, B, 'right')
    assert.equal(hooks(B), 0, 'and none comes back while it is off')
})

// ---- Size-aware zones (sizeAwareZones) and auto swap's fit check
// (autoSwapFitCheck). On 1920x1080: quarters 960x540, columns 960x1080,
// rows 1920x540.

// The client's minimum (Window.minSize) and a server-side decoration of
// `deco` px in height: clientGeometry is the frame minus it.
function withMinSize(w, width, height, deco = 0) {
    w.minSize = { width, height }
    Object.defineProperty(w, 'clientGeometry', { configurable: true,
        get() { return { x: this.x, y: this.y + deco, width: this.width, height: this.height - deco } } })
    return w
}

test('size-aware zones: the popup never lights, overlays or snaps a zone the window can\'t fit', () => {
    const env = setup({ config: { sizeAwareZones: true } })
    const w = withMinSize(addWindow(env), 900, 600)
    env.Workspace._active = w
    w.move = true
    w.interactiveMoveResizeStarted.emit()
    w.x = 700
    assert.deepEqual(st(env, 'unfitZones'), ['top', 'bottom', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight'],
        'quarters and rows are too low for 600 px; the columns fit')
    hoverAt(env, overTopRight(env.rt))
    assert.equal(st(env, 'highlightedZone'), '', 'the quarter is not hit')
    assert.equal(st(env, 'overlayZone'), '', 'nor overlaid')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [], 'a drop there snaps nothing')
    assert.deepEqual(st(env, 'unfitZones'), [], 'forgotten with the drag')
    // A zone it fits snaps as always (moved away first: a drop where the
    // drag started is a cancel).
    w.x = 100
    dropOnCard(env, w, 0, 'left')
    assert.deepEqual(env.calls, [{ slot: 'Left', window: w }])
})

test('size-aware zones: the decoration counts, and with the setting off nothing changes', () => {
    {
        // 520 px of client plus a 30 px title bar: 550 px, taller than a quarter.
        const env = setup({ config: { sizeAwareZones: true } })
        const w = withMinSize(addWindow(env), 400, 520, 30)
        startDrag(env, w)
        assert.ok(st(env, 'unfitZones').includes('topRight'), 'the frame, not the client, is compared')
        const fits = withMinSize(addWindow(env), 400, 520, 0)
        finish(w)
        startDrag(env, fits)
        assert.deepEqual(st(env, 'unfitZones'), [], 'without a decoration it fits')
    }
    {
        const env = setup()
        const w = withMinSize(addWindow(env), 900, 600)
        dragOntoCard(env, w)
        finish(w)
        fireCommit(env)
        assert.deepEqual(env.calls, [{ slot: 'TopRight', window: w }], 'setting off: snapped as in 2.2.0')
    }
})

test('size-aware zones: a zone a resized split made big enough fits again', () => {
    const env = setup({ config: { sizeAwareZones: true } })
    const w = withMinSize(addWindow(env), 1100, 300)
    const tiles = env.tilesOf(env.Workspace.screens[0])
    // A tiled window there: the drag reads KWin's quick tiles, not the
    // default grid.
    keySnap(env, addWindow(env), 'right')
    startDrag(env, w)
    assert.ok(st(env, 'unfitZones').includes('left'), 'setup: 960 px is too narrow')
    finish(w)
    // The vertical split moved to 60 %: the left column is 1152 px wide.
    tiles.left.absoluteGeometry = { x: 0, y: 0, width: 1152, height: 1080 }
    startDrag(env, w)
    assert.ok(!st(env, 'unfitZones').includes('left'), 'the live tile geometry is used')
    assert.ok(st(env, 'unfitZones').includes('right'), 'the narrower right column does not fit')
})

test('size-aware zones: Snap Assist never places a window in a zone it can\'t fit, and keeps it offered', () => {
    const { env, b, c } = openOnRight({ config: { sizeAwareZones: true } })
    withMinSize(b, 1000, 300)
    call(env, 'refreshAssist')
    const unfitOf = (w) => st(env, 'assistUnfit')[st(env, 'assistWindows').indexOf(w)]
    assert.deepEqual(unfitOf(b), ['right'], 'b is too wide for the right half')
    assert.deepEqual(unfitOf(c), [], 'c fits')
    assert.equal(call(env, 'placeInZone', b, 'right'), false, 'refused')
    assert.equal(b.tile, null)
    assert.equal(st(env, 'assistActive'), true, 'the assist stays')
    assert.ok(st(env, 'assistWindows').includes(b), 'b is still offered (not excluded)')
    assert.equal(call(env, 'placeInZone', c, 'right'), true, 'a window that fits is placed')
})

test('size-aware zones off: Snap Assist works out no unfit zones', () => {
    const { env, b } = openOnRight()
    withMinSize(b, 1000, 300)
    call(env, 'refreshAssist')
    assert.ok(st(env, 'assistUnfit').every((u) => u.length === 0))
    assert.equal(call(env, 'placeInZone', b, 'right'), true, 'placed as in 2.2.0')
})

test('auto swap fit check: a window too big for the zone left is not swapped; off, it is', () => {
    {
        const { env, x, y, tiles } = swapPair({ autoSwap: true, autoSwapFitCheck: true, debugLog: true })
        withMinSize(y, 1000, 300)
        keySnap(env, x, 'right')
        settle(env)
        assert.equal(x.tile, tiles.right)
        assert.equal(y.tile, tiles.right, 'y stays where it is, under x')
        assert.deepEqual(env.manages, [])
        assert.deepEqual(swapLines(env), ['[kde-snap-overlay] auto swap left right too small for it'])
    }
    {
        const { env, x, y, tiles } = swapPair({ autoSwap: true, autoSwapFitCheck: true })
        withMinSize(y, 900, 300)
        keySnap(env, x, 'right')
        settle(env)
        assert.equal(y.tile, tiles.left, 'a window that fits is swapped')
    }
    {
        const { env, x, y, tiles } = swapPair({ autoSwap: true, sizeAwareZones: true })
        withMinSize(y, 1000, 300)
        keySnap(env, x, 'right')
        settle(env)
        assert.equal(y.tile, tiles.left, 'without the fit check it is swapped, size-aware zones or not')
    }
})

// ---- the Meta+T card ----

// KWin's Meta+T layout (Workspace.rootTile) on a screen: `fracs` as columns,
// or floating tiles in KWin's order (the last on top). Custom tiles know
// their layoutDirection, and manage() as quick tiles do.
function customRoot(env, fracs, { floating = false, padding = 0, area = env.Workspace.screens[0].geometry } = {}) {
    const root = { parent: null, layoutDirection: floating ? 0 : 1, tiles: [] }
    root.tiles = fracs.map(([x, y, width, height], i) => {
        const tile = { name: 'custom' + i, parent: root, tiles: [], layoutDirection: 1, padding, windows: [],
            relativeGeometry: { x, y, width, height },
            absoluteGeometry: { x: area.x + x * area.width, y: area.y + y * area.height,
                width: width * area.width, height: height * area.height },
            manage(w) {
                env.manages.push({ zone: tile.name, window: w })
                if (w.unmanageable) return false
                if (tile.windows.includes(w)) return true
                if (w.ruleKeepsMaximized) {
                    tile.windows = tile.windows.concat([w])
                    return true
                }
                env.placeInTile(w, tile)
                return true
            },
            unmanage(w) {
                tile.windows = tile.windows.filter((x) => x !== w)
                if (w.tile === tile) env.placeInTile(w, null)
                return true
            } }
        return tile
    })
    return root
}
const THIRDS = [[0, 0, 0.25, 1], [0.25, 0, 0.5, 1], [0.75, 0, 0.25, 1]]
// A runtime with the card on; `roots(screen, desktop)` answers rootTile.
function customSetup(roots, config = {}, opts = {}) {
    const env = setup({ ...opts, config: { customCard: true, ...config } })
    env.Workspace.rootTile = (screen, desktop) => roots(env, screen, desktop)
    return env
}
// The popup fully dropped, then the cursor at `pt` on it (a full-height
// tile's centre lies below showDistance, where only a popup already under
// the cursor stays down).
function hoverShown(env, pt) {
    hoverAt(env, { x: pt.x, y: 30 })
    hoverAt(env, pt)
}
// The zone id of KWin's `index`th tile on the shown Meta+T card.
const customZone = (env, root, index) => Object.entries(st(env, 'customLayout').tiles)
    .find(([, t]) => t === root.tiles[index])[0]

test('Meta+T card: last after the chosen cards, only with the setting on and at least two tiles', () => {
    const shown = (env) => {
        const w = addWindow(env)
        startDrag(env, w)
        const ids = st(env, 'layouts').map((l) => l.id)
        finish(w)
        return ids
    }
    const builtIn = ['columns', 'rows', 'quadrants']
    assert.deepEqual(shown(customSetup((env) => customRoot(env, THIRDS))), [...builtIn, 'custom'])
    assert.deepEqual(shown(customSetup((env) => customRoot(env, [[0, 0, 1, 1]]))), builtIn, 'one tile')
    assert.deepEqual(shown(customSetup(() => null)), builtIn, 'no layout there')
    assert.deepEqual(shown(customSetup(() => { throw new Error('gone') })), builtIn)
    assert.deepEqual(shown(setup({ config: { customCard: true } })), builtIn, 'before Plasma 6.4: no rootTile')
    let asked = 0
    assert.deepEqual(shown(customSetup(() => { asked++ }, { customCard: false })), builtIn)
    assert.equal(asked, 0, 'off: the layout is not even read')
})

test('Meta+T card: a drop puts the window in that tile with Tile.manage, activated, and starts nothing else', () => {
    let root
    const env = customSetup((e) => root || (root = customRoot(e, THIRDS, { padding: 8 })),
        { snapAssist: true, autoSwap: true, snapGroups: true, highlightDelay: 0 })
    const w = addWindow(env)
    addWindow(env)
    startDrag(env, w)
    w.x = 700
    hoverShown(env, overZone(env.rt, 3, customZone(env, root, 1)))
    assert.equal(st(env, 'highlightedLayout'), 3)
    assert.notEqual(st(env, 'overlayZone'), '')
    const r = env.rt.get('zoneRect')(st(env, 'highlightedZone'))
    assert.deepEqual([r.x, r.y, r.width, r.height], [484, 8, 952, 1064], 'the preview leaves the gap out')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.manages, [{ zone: 'custom1', window: w }])
    assert.deepEqual(env.calls, [], 'no quick-tile slot')
    assert.equal(w.tile, root.tiles[1])
    assert.equal(env.Workspace._active, w)
    assert.equal(st(env, 'snapWindow'), null, 'no snap for Snap Assist or auto swap')
    assert.equal(env.timers.assist.running, false)
    assert.equal(st(env, 'pendingCustomTile'), null)
})

test('Meta+T card: a tile deleted before the commit, a refused window or a stale listing', () => {
    const drop = (prepare) => {
        let root
        const env = customSetup((e) => root || (root = customRoot(e, THIRDS)))
        const w = addWindow(env)
        startDrag(env, w)
        w.x = 700
        hoverShown(env, overZone(env.rt, 3, customZone(env, root, 2)))
        finish(w)
        prepare(root.tiles[2], w)
        fireCommit(env)
        return { env, w, tile: root.tiles[2] }
    }
    const gone = drop((t) => { for (const k of Object.keys(t)) delete t[k] })
    assert.deepEqual([gone.env.manages, gone.env.calls, gone.w.tile], [[], [], null])
    const kept = drop((t, w) => { w.ruleKeepsMaximized = true })
    assert.deepEqual([kept.tile.windows, kept.w.tile], [[], null], 'no listing left behind')
    const stale = drop((t, w) => { t.windows = [w] })
    assert.equal(stale.w.tile, stale.tile, 'a listed but untiled window is tiled all the same')
})

test('Meta+T card: read for the monitor and the desktop dragged on', () => {
    const env = customSetup((e, screen, desktop) => (screen.name === 'A'
        ? customRoot(e, desktop === D1 ? THIRDS : THIRDS.slice(0, 2)) : null), {}, { screens: twoScreens() })
    const w = addWindow(env)
    startDrag(env, w)
    const tiles = () => (st(env, 'customLayout') ? st(env, 'customLayout').card.zones.length : 0)
    assert.equal(tiles(), 3)
    const wide = st(env, 'fittedW')
    env.Workspace.currentDesktop = D2
    env.Workspace.currentDesktopChanged.emit(D1, D2, null)
    assert.equal(tiles(), 2, 'another desktop')
    env.Workspace.cursorPos = { x: 2500, y: 600 }
    env.rt.onTick()
    assert.equal(tiles(), 0, 'another monitor, without a layout')
    assert.equal(wide - st(env, 'fittedW'), st(env, 'cardW') + 10 + 11, 'the popup is a card and the divider narrower')
})

test('Meta+T card: a floating tile over the lit one is picked at once, and left 2 px clear of it', () => {
    let root
    const env = customSetup((e) => root || (root = customRoot(e,
        [[0, 0, 1, 1], [0.3, 0.3, 0.2, 0.15]], { floating: true })))
    const w = addWindow(env)
    startDrag(env, w)
    const [below, above] = [customZone(env, root, 0), customZone(env, root, 1)]
    const on = overZone(env.rt, 3, above)
    const halfW = 0.1 * st(env, 'cardW')
    const at = (dx) => {
        env.Workspace.cursorPos = { x: on.x + dx, y: on.y }
        env.rt.onTick()
        return st(env, 'highlightedZone')
    }
    hoverShown(env, { x: on.x - halfW - 20, y: on.y })
    assert.equal(st(env, 'highlightedZone'), below)
    assert.equal(at(1 - halfW), above, 'the small tile on top')
    assert.equal(at(-halfW - 1.5), above, 'a trembling hand keeps it')
    assert.equal(at(-halfW - 2.5), below)
})

test('Meta+T card: size-aware zones measure its tiles as KWin fills them', () => {
    let root
    const env = customSetup((e) => root || (root = customRoot(e, THIRDS, { padding: 40 })), { sizeAwareZones: true })
    const w = withMinSize(addWindow(env), 900, 300)
    startDrag(env, w)
    assert.deepEqual(st(env, 'unfitZones').filter((z) => /^tile/.test(z)).map((z) => st(env, 'customLayout').tiles[z]),
        [root.tiles[0], root.tiles[2]], 'the 920 px middle one fits')
    finish(w)
    const wide = withMinSize(addWindow(env), 940, 300)
    startDrag(env, wide)
    assert.equal(st(env, 'unfitZones').filter((z) => /^tile/.test(z)).length, 3, '960 px less the gaps is too narrow')
    hoverShown(env, overZone(env.rt, 3, customZone(env, root, 1)))
    assert.equal(st(env, 'highlightedZone'), '')
})

// Four floating tiles, each 6% further right and down, the last in front, and
// a fifth apart from them.
const STACK = [0, 1, 2, 3].map((i) => [0.05 + i * 0.06, 0.05 + i * 0.06, 0.4, 0.4]).concat([[0.75, 0.75, 0.2, 0.2]])
// A window in each tile of STACK listed in `held`, then a drag of another.
function stackSetup(held, prepare = () => {}, config = {}) {
    let root
    const env = customSetup((e) => root || (root = customRoot(e, STACK, { floating: true })), { highlightDelay: 0, ...config })
    env.Workspace.rootTile()
    const inTile = {}
    for (const i of held) {
        inTile[i] = addWindow(env)
        env.placeInTile(inTile[i], root.tiles[i])
        Object.assign(inTile[i], { x: root.tiles[i].absoluteGeometry.x, y: root.tiles[i].absoluteGeometry.y,
            width: root.tiles[i].absoluteGeometry.width, height: root.tiles[i].absoluteGeometry.height })
    }
    const w = addWindow(env, { x: 100, y: 600 })
    prepare(env, inTile)
    env.raises.length = 0
    startDrag(env, w)
    w.x = 700
    // Over the top left corner of a tile: what shows of it, on the card.
    const cornerOf = (i) => {
        const c = overZone(env.rt, 3, customZone(env, root, i))
        const f = st(env, 'customLayout').card.zones.find((z) => z.id === customZone(env, root, i)).frac
        return { x: c.x - f.fw * st(env, 'cardW') / 2 + 5, y: c.y - f.fh * st(env, 'cardH') / 2 + 5 }
    }
    const lit = () => root.tiles.indexOf(st(env, 'customLayout').tiles[st(env, 'highlightedZone')])
    return { env, w, inTile, root, cornerOf, lit }
}

test('Meta+T card: in a stack of four every tile is picked from every other one', () => {
    const { env, cornerOf, lit } = stackSetup([])
    hoverShown(env, cornerOf(3))
    for (const from of [0, 1, 2, 3]) {
        for (const to of [0, 1, 2, 3]) {
            hoverAt(env, cornerOf(from))
            assert.equal(lit(), from)
            hoverAt(env, cornerOf(to))
            assert.equal(lit(), to, `from tile ${from} to tile ${to}`)
        }
    }
})

test('Meta+T card: a window dropped in a stack goes behind the windows in front, and so does its preview', () => {
    for (const to of [0, 1, 2, 3]) {
        const { env, w, inTile, root, cornerOf } = stackSetup([2, 0, 3, 1, 4])
        hoverShown(env, cornerOf(to))
        const front = [1, 2, 3].filter((i) => i > to).map((i) => inTile[i])
        assert.deepEqual(st(env, 'previewCovers'), front.map((f) => f.frameGeometry), 'the preview leaves them uncovered')
        finish(w)
        fireCommit(env)
        assert.equal(w.tile, root.tiles[to])
        assert.deepEqual(env.raises, front, 'lowest first, the tile apart from the stack untouched')
        assert.deepEqual(env.Workspace.stackingOrder.slice(-1 - front.length), [w, ...front])
        assert.equal(env.Workspace._active, w, 'the dropped window has the focus')
    }
})

test('Meta+T card: only windows in view come up in front, and never all over the dropped one', () => {
    const raised = (held, prepare, to = 0) => {
        const { env, w, inTile, cornerOf } = stackSetup(held, prepare)
        hoverShown(env, cornerOf(to))
        finish(w)
        fireCommit(env)
        assert.equal(env.Workspace._active, w)
        return env.raises.map((r) => Object.keys(inTile).find((i) => inTile[i] === r))
    }
    assert.deepEqual(raised([1, 2], (env, t) => { t[1].minimized = true }), ['2'], 'minimized')
    assert.deepEqual(raised([1, 2], (env, t) => { t[1].desktops = [D2] }), ['2'], 'on another desktop')
    assert.deepEqual(raised([1, 2], (env) => { addWindow(env, { x: 0, y: 0, width: 1920, height: 1080 }) }), [],
        'under a window filling the screen')
    assert.deepEqual(raised([1, 2], (env) => { addWindow(env, { x: 0, y: 0, width: 1920, height: 1080 }).pid = -1 }), ['1', '2'],
        'the preview, a window of the script itself, fills the screen too')
    assert.deepEqual(raised([1], (env, t) => { Object.assign(t[1], { x: 0, y: 0, width: 1900, height: 1000 }) }), [],
        'too big for its tile, it would hide the dropped window')
    assert.deepEqual(raised([1], (env) => { env.Workspace.raiseWindow = undefined }), [], 'no raiseWindow')
})

test('Meta+T card: a refused drop raises nothing', () => {
    const { env, w, cornerOf } = stackSetup([1, 2])
    w.unmanageable = true
    hoverShown(env, cornerOf(0))
    finish(w)
    fireCommit(env)
    assert.equal(w.tile, null)
    assert.deepEqual(env.raises, [])
})

// ---- The popup turned off (showPopup, issue #33) ----

const popupOff = () => ({ showPopup: false })
// Drag `w` over the middle of the left zone of the first card, wherever the
// popup is (or would be), as hoverCard does.
function dragOverCard(env, w) {
    env.Workspace._active = w
    startDrag(env, w)
    w.x = 700
    const target = overZone(env.rt, 0, 'left')
    env.Workspace.cursorPos = { x: target.x, y: env.rt.get('screenArea').y + 10 }
    env.rt.onTick()
    env.Workspace.cursorPos = target
    env.rt.onTick()
    env.rt.onTick()
}

test('popup off: a drag to the top maps no popup, lights no zone and snaps nothing', () => {
    const env = setup({ config: popupOff() })
    const w = addWindow(env)
    startDrag(env, w)
    assert.equal(st(env, 'visible'), false, 'not mapped at the grab')
    assert.equal(st(env, 'dragging'), true, 'the drag is still followed')
    dragOverCard(env, w)
    assert.equal(st(env, 'visible'), false, 'not mapped in the band')
    assert.equal(st(env, 'retracted'), true)
    assert.equal(st(env, 'highlightedZone'), '')
    assert.equal(env.timers.dwell.running, false, 'no overlay on its way')
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [])
    assert.equal(st(env, 'dragging'), false)
    assert.equal(st(env, 'visible'), false)
})

test('popup off: a drag starting while the popup still flies out hides it', () => {
    const env = setup()
    const w = addWindow(env)
    startDrag(env, w)
    w.x = 700
    finish(w)
    assert.equal(st(env, 'visible'), true, 'setup: still flying out')
    env.config.showPopup = false
    env.rt.onSettingsChanged()
    startDrag(env, w)
    assert.equal(st(env, 'visible'), false)
})

test('popup turned off mid-drag over a card: it leaves and the drop does not snap', () => {
    for (const dropBeforeTick of [true, false]) {
        const env = setup()
        const w = addWindow(env)
        dragOverCard(env, w)
        assert.equal(st(env, 'highlightedZone'), 'left', 'setup')
        env.config.showPopup = false
        env.rt.onSettingsChanged()
        if (!dropBeforeTick) {
            env.rt.onTick()
            assert.equal(st(env, 'retracted'), true, 'off the screen')
            assert.equal(st(env, 'highlightedZone'), '')
        }
        finish(w)
        fireCommit(env)
        assert.deepEqual(env.calls, [])
    }
})

test('popup turned on mid-drag: it appears in the band and snaps', () => {
    const env = setup({ config: popupOff() })
    const w = addWindow(env)
    dragOverCard(env, w)
    assert.equal(st(env, 'visible'), false, 'setup')
    env.config.showPopup = true
    env.rt.onSettingsChanged()
    env.Workspace.cursorPos = { x: env.Workspace.cursorPos.x, y: 10 }
    env.rt.onTick()
    hoverAt(env, overZone(env.rt, 0, 'left'))
    assert.equal(st(env, 'visible'), true)
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls, [{ slot: 'Left', window: w }])
})

test('popup off: Meta+arrow and KWin\'s edge tiling still open the assist', () => {
    for (const snap of [keySnap, edgeSnap]) {
        const env = assistSetup({ config: popupOff() })
        const [a, b] = [addWindow(env), addWindow(env)]
        snap(env, a, 'left')
        settle(env)
        assert.equal(st(env, 'assistActive'), true, snap.name)
        assert.deepEqual(emptyIds(env), ['right'], snap.name)
        assert.deepEqual(st(env, 'assistWindows'), [b], snap.name)
        assert.equal(st(env, 'visible'), false, snap.name)
    }
})

test('popup off: a drag closes an open assist, and its Escape cancel opens none', () => {
    const env = assistSetup({ config: popupOff() })
    const [a] = [addWindow(env), addWindow(env)]
    keySnap(env, a, 'left')
    settle(env)
    assert.equal(st(env, 'assistActive'), true, 'setup')
    const tile = a.tile
    startDrag(env, a)
    assert.equal(st(env, 'assistActive'), false, 'closed as the drag starts')
    env.placeInTile(a, null) // untiled on the first step, move still true
    a.x += 300
    env.Workspace.cursorPos = { x: 1200, y: 600 }
    env.rt.onTick()
    finish(a, () => env.placeInTile(a, tile))
    settle(env)
    assert.equal(st(env, 'assistActive'), false)
})
