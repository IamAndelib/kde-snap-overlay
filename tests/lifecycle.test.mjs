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
// that changes without a reconfigure (the drag screen), so they are
// re-evaluated on every read, which for these pure expressions is what a
// QML binding yields.
const SETTINGS = ['cardW', 'cardH', 'gap', 'pad', 'popupH', 'activationDistance', 'topGap', 'showDistance',
    'activationMargin', 'highlightDelay', 'overlayFadeIn', 'peekHeight', 'shadowClearance',
    'layouts']
const BINDINGS = ['grid']
function extractSettings(src) {
    const found = {}
    const lines = src.split('\n')
    for (let i = 0; i < lines.length; i++) {
        const m = /^    readonly property \w+ (\w+): (.*)$/.exec(lines[i])
        if (!m || !SETTINGS.concat(BINDINGS).includes(m[1])) continue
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
    return SETTINGS.concat(BINDINGS).map((n) => {
        assert.ok(found[n], 'harness drift: main.qml no longer declares ' + n)
        const define = BINDINGS.includes(n) ? 'defineBinding' : 'defineSetting'
        return `${define}(${JSON.stringify(n)}, function () { return ${found[n]}; });`
    }).join('\n')
}
const settingsSrc = extractSettings(qml)
// Every top-level function and var of main.js, as the QML import `Logic`.
const logicNames = [...logicSrc.matchAll(/^(?:function|var) (\w+)/gm)].map((m) => m[1])
for (const n of ['startup', 'connectSignal', 'screenAt', 'screenForCursor', 'refreshScreenArea', 'connectWindow',
    'onDragStarted', 'retarget', 'onDesktopChanged', 'pointInRect', 'clearSelection', 'clearZoneState', 'onTick', 'resetDrag',
    'onDrop', 'onWindowRemoved', 'onCommit', 'findQuickTiles', 'zoneRect', 'tileEdge', 'desktopFor',
    'moveToScreen']) {
    assert.ok(fns[n], 'harness drift: main.qml no longer defines ' + n)
}

const signal = () => {
    const hs = []
    return { connect: (f) => hs.push(f), emit: (...a) => hs.slice().forEach((f) => f(...a)), hs }
}
const mkOutput = (name, x, y, w, h) => ({ name, geometry: { x, y, width: w, height: h } })

const D1 = { id: 'd1' }
const D2 = { id: 'd2' }

// perOutputDesktops: { screenName: desktop } enables KWin 6.7's
// currentDesktopForScreen (absent before 6.7); Workspace.currentDesktop
// stays the active output's (D1).
function runtime({ screens = [mkOutput('A', 0, 0, 1920, 1080)], config = {}, perOutputDesktops = null } = {}) {
    const calls = []
    const logs = []
    const timer = () => ({ running: false, start() { this.running = true }, stop() { this.running = false },
        restart() { this.running = true } })
    const Workspace = {
        screens, stackingOrder: [], cursorPos: { x: 960, y: 500 }, currentDesktop: D1,
        windowAdded: signal(), windowRemoved: signal(), currentDesktopChanged: signal(),
        _active: null, refuseActivation: false, clientAreaDesktops: [],
        get activeWindow() { return this._active },
        set activeWindow(w) { if (!this.refuseActivation) this._active = w },
        clientArea(_area, screen, desktop) {
            this.clientAreaDesktops.push(desktop)
            return { ...screen.geometry }
        },
        // Window::sendToOutput: keeps the relative position (moveToArea),
        // then finishInteractiveOutputChange: with per-output desktops, a
        // window not on the new output's desktop swaps the old output's
        // desktop for it.
        sendClientToScreen(w, screen) {
            calls.push({ send: screen.name, window: w })
            const from = w.output
            const to = screen.geometry
            w.x = to.x + (w.x - from.geometry.x) * to.width / from.geometry.width
            w.y = to.y + (w.y - from.geometry.y) * to.height / from.geometry.height
            w.output = screen
            if (this.currentDesktopForScreen && w.desktops.length) {
                const now = this.currentDesktopForScreen(screen)
                const before = this.currentDesktopForScreen(from)
                if (!w.desktops.includes(now) && now !== before) {
                    w.desktops = w.desktops.filter((d) => d !== before).concat([now])
                }
            }
        },
    }
    if (perOutputDesktops) {
        Workspace.currentDesktopForScreen = (screen) => perOutputDesktops[screen.name] || D1
    }
    // KWin's slots tile the *active* window (Workspace::quickTileWindow).
    for (const z of ['Left', 'Right', 'Top', 'Bottom', 'TopLeft', 'TopRight', 'BottomLeft', 'BottomRight']) {
        Workspace['slotWindowQuickTile' + z] = () => calls.push({ slot: z, window: Workspace._active })
    }
    const env = new Function('Workspace', 'KWin', 'Qt', 'console', 'timers', `
        ${logicSrc}
        var Logic = { ${logicNames.map((n) => `${n}: ${n}`).join(', ')} };
        var compensateLeft = 0, compensateTop = 0, cardInsetTop = 0, frameWidth = 0;  // no dialog frame here
        var configRevision = 0, S = {};
        function defineSetting(name, evaluate) {
            var seen = -1, value;
            Object.defineProperty(S, name, { get: function () {
                if (seen !== configRevision) { value = evaluate(); seen = configRevision }
                return value } });
        }
        function defineBinding(name, evaluate) {
            Object.defineProperty(S, name, { get: evaluate });
        }
        with (S) {
        ${settingsSrc}
        var debugLog = true;
        var screenArea = { x: 0, y: 0, width: 1920, height: 1080 };
        var screenGeometry = { x: 0, y: 0, width: 1920, height: 1080 }, otherScreens = [], placeInstantly = false;
        // The popup dialog's own width: 0 until libplasma first maps it.
        var width = 0;
        var dragging = false, fullZone = false, retracted = true, visible = false;
        var highlightedZone = "", highlightedLayout = -1, overlayZone = "", dwellCandidate = "", pendingZone = "", pendingWindow = null;
        var pendingScreen = null;
        var dropHandled = false, dragStartPos = { x: 0, y: 0 }, dragWindow = null, dragScreen = null, quickTiles = null;
        var hSplit = 0.5, vSplit = 0.5;
        var pollTimer = timers.poll, commitTimer = timers.commit, dwellTimer = timers.dwell, hideTimer = timers.hide;
        // Selector.qml's size: the card grid (grid.cols x grid.rows cards,
        // placed with Logic.cardOrigin), its padding, and extraLeft. Its
        // global origin follows the reveal state the way main.qml's y
        // binding places the dialog (no frame here, so the Selector is the
        // dialog): retracted, the peek sliver, or resting topGap below the
        // work area. The slide is instant: each tick sees the popup where
        // the previous tick sent it.
        var zoneSelector = {
            get width() { return grid.cols * cardW + (grid.cols - 1) * gap + 2 * pad },
            get implicitWidth() { return this.width + compensateLeft },
            get height() { return grid.rows * cardH + (grid.rows - 1) * gap + 2 * pad },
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
    const timers = { poll: timer(), commit: timer(), dwell: timer(), hide: timer() }
    const readConfig = (k, d) => (k in config ? config[k] : d)
    const rt = env.call({}, Workspace, { MaximizeArea: 2, readConfig },
        { rect: (x, y, w, h) => ({ x, y, width: w, height: h }), point: (x, y) => ({ x, y }) },
        { info: (...a) => logs.push(a.join(' ')) }, timers)
    return { rt, Workspace, calls, logs, timers, config }
}

let windowIds = 0
function mkWindow(W, { x = 300, y = 300, width = 800, height = 500, output, desktops = null } = {}) {
    const w = { id: ++windowIds, normalWindow: true, resizeable: true, move: false, x, y, width, height,
        output: output || W.screens[0], tile: null,
        onAllDesktops: !desktops, desktops: desktops || [],
        get frameGeometry() { return { x: this.x, y: this.y, width: this.width, height: this.height } },
        interactiveMoveResizeStarted: signal(), interactiveMoveResizeFinished: signal(),
        requestedTileChanged: signal(), maximizedAboutToChange: signal() }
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
    const o = Logic.cardOrigin(layoutIndex, layouts.length, grid.cols, cardW, cardH, gap)
    const f = Logic.zoneRectFrac(zoneId, rt.get('hSplit'), rt.get('vSplit'))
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
const addWindow = (env, opts) => {
    const w = mkWindow(env.Workspace, opts)
    env.Workspace.windowAdded.emit(w)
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
    assert.equal(hi.get('peekHeight'), 78, 'popup height (98) - 20')
    assert.equal(hi.get('highlightDelay'), 0)
    // topGap keeps the card row inside the band: at most activationDistance - (pad + cardH).
    assert.equal(runtime({ config: { activationDistance: 100, topGap: 90 } }).rt.get('topGap'), 16)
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
        130, 70, 10, 14, 0.5, 0.5)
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
    const env = setup({ screens: [mkOutput('A', 0, 0, 1920, 1080), mkOutput('B', 1920, 0, 960, 1080)],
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
    const onB = setup({ screens: [mkOutput('B', 1920, 0, 960, 1080)], config: ALL_CARDS })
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
    hoverAt(env, overZone(env.rt, 3, 'left'))
    assert.equal(env.rt.get('highlightedLayout'), 3)
    finish(w)
    fireCommit(env)
    assert.deepEqual(env.calls.at(-1), { slot: 'Left', window: w })
})

test('a zone on the second row keeps the popup up and snaps', () => {
    const env = setup({ screens: [mkOutput('A', 0, 0, 960, 1080)], config: ALL_CARDS })
    const w = addWindow(env, { width: 200 })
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
    const env = setup({ screens: [mkOutput('A', 0, 0, 960, 1080)], config: ALL_CARDS })
    const w = addWindow(env, { width: 200 })   // its centre stays on the screen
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
