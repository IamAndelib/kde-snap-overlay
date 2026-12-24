// Snap Assist decisions: which zones are empty, in what order, which windows
// qualify, and the card grid. Pure functions of main.js; the wiring in main.qml
// is covered by tests/kwin.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

// KSO_ROOT=/path/to/copy: test another checkout (mutation checks).
const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const Logic = new Function(readFileSync(ROOT + '/contents/code/main.js', 'utf8')
    .replace(/^\s*\.pragma library.*$/m, '') +
    '\nreturn { OPPOSITE_HALF, HALF_QUARTERS, zonesOverlap, readingOrder, assistZones, uncoveredTiled, topLayer, sittersFirst, swapPartner, swapFirst, isKeyboardSnap,' +
    ' isAssistCandidate, isTileable, assistOrder, assistBadges, screenLabel, ASSIST_PADDING, ASSIST_GAP, ASSIST_CARD_MAX_W, ASSIST_CARD_MIN_W,' +
    ' ASSIST_CAPTION_H, ASSIST_THUMB_RATIO, assistCardGrid, ASSIST_ZONE_GAP, insetZoneRect, sameList, sameZone,' +
    ' minFrameSize, FIT_TOLERANCE, fitsZone, unfitZones, UNFIT_CHIP }')()

test('zonesOverlap: topology of the quick tiles', () => {
    assert.equal(Logic.zonesOverlap('left', 'topLeft'), true)
    assert.equal(Logic.zonesOverlap('left', 'right'), false)
    assert.equal(Logic.zonesOverlap('top', 'left'), true)
    assert.equal(Logic.zonesOverlap('topLeft', 'bottomRight'), false)
    assert.equal(Logic.zonesOverlap('topRight', 'topRight'), true)
})

test('readingOrder: top to bottom, then left to right', () => {
    assert.deepEqual(Logic.readingOrder(['bottomRight', 'left', 'topRight']), ['left', 'topRight', 'bottomRight'])
    assert.deepEqual(Logic.readingOrder(['bottom', 'top']), ['top', 'bottom'])
})

test('assistZones: KWin half and quarter snaps', () => {
    assert.deepEqual(Logic.assistZones('kwin', 'left', [], ['left']), ['right'])
    assert.deepEqual(Logic.assistZones('kwin', 'left', [], ['left', 'topRight']), ['bottomRight'])
    assert.deepEqual(Logic.assistZones('kwin', 'topLeft', [], ['topLeft']), ['topRight', 'bottomLeft', 'bottomRight'])
    assert.deepEqual(Logic.assistZones('kwin', 'topLeft', [], ['topLeft', 'right']), ['bottomLeft'])
    assert.deepEqual(Logic.assistZones('kwin', 'top', [], ['top']), ['bottom'])
    assert.deepEqual(Logic.assistZones('kwin', 'nope', [], ['nope']), [])
})

test('assistZones: card snaps offer only wholly empty zones', () => {
    const card = ['left', 'topRight', 'bottomRight']
    assert.deepEqual(Logic.assistZones('card', 'topRight', card, ['topRight']), ['left', 'bottomRight'])
    assert.deepEqual(Logic.assistZones('card', 'topRight', card, ['topRight', 'left']), ['bottomRight'])
    assert.deepEqual(Logic.assistZones('card', 'left', ['left', 'right'], ['left', 'topRight']), [])
    assert.deepEqual(Logic.assistZones('card', 'nope', ['nope', 'left'], ['nope']), [])
})

// Layered tiling: only the visible top layer occupies its zone. `tiled` is
// the other quick-tiled windows in stacking order, top first.
test('topLayer: the owner\'s case, a quarter snapped over a half', () => {
    const A = { name: 'A' }, C = { name: 'C' }
    const layer = Logic.topLayer('topLeft', [{ window: C, zone: 'right' }, { window: A, zone: 'left' }])
    assert.deepEqual(layer.zones, ['topLeft', 'right'])
    assert.deepEqual(layer.windows, [C])
    assert.deepEqual(Logic.assistZones('kwin', 'topLeft', [], layer.zones), ['bottomLeft'])
})

test('topLayer: a quarter over a half with the other side empty', () => {
    const A = { name: 'A' }
    const layer = Logic.topLayer('topLeft', [{ window: A, zone: 'left' }])
    assert.deepEqual(layer.zones, ['topLeft'])
    assert.deepEqual(layer.windows, [])
    assert.deepEqual(Logic.assistZones('kwin', 'topLeft', [], layer.zones), ['topRight', 'bottomLeft', 'bottomRight'])
})

test('topLayer: two windows in the same half, the upper one occupies it', () => {
    const X = { name: 'X' }, Y = { name: 'Y' }
    const layer = Logic.topLayer('right', [{ window: X, zone: 'left' }, { window: Y, zone: 'left' }])
    assert.deepEqual(layer.zones, ['right', 'left'])
    assert.deepEqual(layer.windows, [X])
})

test('topLayer: three layers, a covered window still covers what lies below it', () => {
    const A = { name: 'A' }, B = { name: 'B' }
    const layer = Logic.topLayer('right', [{ window: B, zone: 'topLeft' }, { window: A, zone: 'left' }])
    assert.deepEqual(layer.zones, ['right', 'topLeft'])
    assert.deepEqual(layer.windows, [B])
    assert.deepEqual(Logic.assistZones('kwin', 'right', [], layer.zones), ['bottomLeft'])
    // W lies under A, which the snapped quarter covers: W stays covered.
    const W = { name: 'W' }
    const deep = Logic.topLayer('topLeft', [{ window: A, zone: 'left' }, { window: W, zone: 'bottomLeft' }])
    assert.deepEqual(deep.zones, ['topLeft'])
    assert.deepEqual(deep.windows, [])
})

test('topLayer: the snapped window is the top layer whatever the stacking order', () => {
    const X = { name: 'X' }, Y = { name: 'Y' }
    const layer = Logic.topLayer('topLeft', [{ window: X, zone: 'left' }, { window: Y, zone: 'topRight' }])
    assert.deepEqual(layer.zones, ['topLeft', 'topRight'])
    assert.deepEqual(layer.windows, [Y])
    const same = Logic.topLayer('right', [{ window: X, zone: 'right' }])
    assert.deepEqual(same.zones, ['right'])
    assert.deepEqual(same.windows, [])
})

test('topLayer: without overlaps every tiled window is kept (3a unchanged)', () => {
    const A = { name: 'A' }, B = { name: 'B' }, C = { name: 'C' }
    const cases = [
        ['left', [], ['left'], []],
        ['left', [{ window: A, zone: 'topRight' }], ['left', 'topRight'], [A]],
        ['topLeft', [{ window: A, zone: 'right' }], ['topLeft', 'right'], [A]],
        ['topLeft', [{ window: A, zone: 'bottomLeft' }, { window: B, zone: 'topRight' }],
            ['topLeft', 'bottomLeft', 'topRight'], [A, B]],
        ['top', [{ window: A, zone: 'bottom' }], ['top', 'bottom'], [A]],
        ['bottomRight', [{ window: A, zone: 'topLeft' }, { window: B, zone: 'topRight' }, { window: C, zone: 'bottomLeft' }],
            ['bottomRight', 'topLeft', 'topRight', 'bottomLeft'], [A, B, C]]
    ]
    for (const [snapped, tiled, zones, windows] of cases) {
        const layer = Logic.topLayer(snapped, tiled)
        assert.deepEqual(layer.zones, zones, snapped)
        assert.deepEqual(layer.windows, windows, snapped)
    }
})

// A drop on a card asks for that card's zones: a window in a tile that is none
// of them doesn't hold any.
test('uncoveredTiled: a maximized window under the snapped one hides the tiles below it', () => {
    const OUT = { name: 'out' }, DESK = { name: 'desk' }
    const w = (name, extra = {}) => ({ name, normalWindow: true, output: OUT, desktops: [DESK], tile: null, ...extra })
    const [T1, T2, X] = [w('T1'), w('T2'), w('X')]
    const tiled = [{ window: T2, zone: 'right' }, { window: T1, zone: 'left' }]
    const seen = (order, placed = []) => Logic.uncoveredTiled(tiled, order,
        { snapped: X, output: OUT, desktop: DESK, placed }).map((t) => t.window)
    const max = (extra) => w('M', { maximizeMode: 3, ...extra })
    assert.deepEqual(seen([T1, T2, max(), X]), [], 'both hidden')
    assert.deepEqual(seen([T1, T2, w('F', { fullScreen: true }), X]), [], 'fullscreen hides too')
    assert.deepEqual(seen([T1, w('F', { fullScreen: true, tile: {} }), T2, X]), [T2], 'also one that keeps its tile, as KWin has it')
    assert.deepEqual(seen([T1, max(), T2, X]), [T2], 'only what is below it')
    assert.deepEqual(seen([T1, T2, max({ desktops: [], onAllDesktops: true }), X]), [], 'on all desktops')
    assert.deepEqual(seen([T1, T2, max(), X], [T1]), [T1], 'a window the assist placed always counts')
    const no = { floating: w('F'), 'maximized one way': max({ maximizeMode: 1 }), minimized: max({ minimized: true }),
        'another screen': max({ output: {} }), 'another desktop': max({ desktops: [{}] }), closed: max({ deleted: true }),
        'no normal window': max({ normalWindow: false }), 'just tiled, not acked': max({ tile: {} }) }
    for (const [what, m] of Object.entries(no)) assert.deepEqual(seen([T1, T2, m, X]), [T2, T1], what)
    assert.deepEqual(seen([T1, T2, X, max()]), [T2, T1], 'above the snapped window: as before')
    assert.deepEqual(seen([T1, T2, X]), [T2, T1], 'nothing maximized')
})

test('topLayer: a tile that is no zone of the card does not occupy its zones', () => {
    const R = { name: 'R' }, Q = { name: 'Q' }
    const offer = (snapped, card, tiled) => {
        const layer = Logic.topLayer(snapped, tiled, card)
        return [Logic.assistZones('card', snapped, card, layer.zones), layer.windows]
    }
    const quadrants = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight']
    // Each half + quarters card, dropped on its half, the facing half taken.
    for (const [half, facing] of Object.entries(Logic.OPPOSITE_HALF)) {
        const quarters = Logic.HALF_QUARTERS[facing]
        assert.deepEqual(offer(half, [half, ...quarters], [{ window: R, zone: facing }]), [quarters, []], half)
    }
    assert.deepEqual(offer('topLeft', quadrants, [{ window: R, zone: 'right' }]),
        [['topRight', 'bottomLeft', 'bottomRight'], []])
    // A half across the card's zones, not just one it splits.
    assert.deepEqual(offer('topRight', ['left', 'topRight', 'bottomRight'], [{ window: R, zone: 'bottom' }]),
        [['left', 'bottomRight'], []])
    assert.deepEqual(offer('bottomLeft', ['top', 'bottomLeft', 'bottomRight'], [{ window: R, zone: 'right' }]),
        [['top', 'bottomRight'], []])
    // A quarter in a zone the card keeps whole: the zone is offered.
    assert.deepEqual(offer('left', ['left', 'right'], [{ window: Q, zone: 'topRight' }]), [['right'], []])
    assert.deepEqual(offer('topRight', ['left', 'topRight', 'bottomRight'], [{ window: Q, zone: 'bottomLeft' }]),
        [['left', 'bottomRight'], []])
    // A quarter on top still holds its zone; the split half under it doesn't.
    assert.deepEqual(offer('left', ['left', 'topRight', 'bottomRight'],
        [{ window: Q, zone: 'topRight' }, { window: R, zone: 'right' }]), [['bottomRight'], [Q]])
    // A window hidden under the split half stays hidden: it holds nothing.
    assert.deepEqual(offer('left', ['left', 'topRight', 'bottomRight'],
        [{ window: R, zone: 'right' }, { window: Q, zone: 'topRight' }]), [['topRight', 'bottomRight'], []])
    // Cards that keep the half whole, and snaps without a card: as before.
    assert.deepEqual(offer('left', ['left', 'right'], [{ window: R, zone: 'right' }]), [[], [R]])
    assert.deepEqual(offer('topRight', ['left', 'topRight', 'bottomRight'], [{ window: R, zone: 'left' }]),
        [['bottomRight'], [R]])
    assert.deepEqual(Logic.topLayer('left', [{ window: R, zone: 'right' }], []), { zones: ['left', 'right'], windows: [R] })
})

test('topLayer: a window the assist placed always holds its zone', () => {
    const R = { name: 'R' }, C = { name: 'C' }
    const card = ['left', 'topRight', 'bottomRight']
    // Swapped into the half the card splits: the half is filled.
    assert.deepEqual(Logic.topLayer('left', [{ window: R, zone: 'right' }], card, [R]), { zones: ['left', 'right'], windows: [R] })
    // Placed in a quarter under a keep-above R in that half (a raise leaves
    // it below R): its quarter is filled, the other one still offered.
    const layer = Logic.topLayer('left', [{ window: R, zone: 'right' }, { window: C, zone: 'topRight' }], card, [C])
    assert.deepEqual(layer, { zones: ['left', 'topRight'], windows: [C] })
    assert.deepEqual(Logic.assistZones('card', 'left', card, layer.zones), ['bottomRight'])
    // The same under a keep-above half the snapped quarter covers.
    assert.deepEqual(Logic.topLayer('topLeft', [{ window: R, zone: 'left' }, { window: C, zone: 'bottomLeft' }], [], [C]),
        { zones: ['topLeft', 'bottomLeft'], windows: [C] })
})

test('sittersFirst: the windows seen in quarters of the zone holding the cards come first', () => {
    const A = { name: 'A' }, Q = { name: 'Q' }, P = { name: 'P' }, L = { name: 'L' }
    const tiled = [{ window: L, zone: 'bottomLeft' }, { window: Q, zone: 'topRight' }, { window: P, zone: 'bottomRight' }]
    const seen = [L, Q, P]
    assert.deepEqual(Logic.sittersFirst([A, L, Q, P], 'right', tiled, seen), [Q, P, A, L])
    assert.deepEqual(Logic.sittersFirst([A, L, Q, P], 'right', tiled, [L, P]), [P, A, L, Q], 'a covered one keeps its place')
    assert.deepEqual(Logic.sittersFirst([A, L, Q, P], 'topRight', tiled, seen), [A, L, Q, P], 'a quarter has no quarters')
    assert.deepEqual(Logic.sittersFirst([A], 'right', tiled, seen), [A], 'only windows offered')
    assert.deepEqual(Logic.sittersFirst([A, Q], undefined, tiled, seen), [A, Q], 'no zone')
})

// The swap offer: X left `from` and snapped into `to`; `tiled` are the other
// quick-tiled windows from the top of the stack, `occupied` the zones of the
// top layer (topLayer(to, tiled).zones).
const partner = (from, to, tiled) => Logic.swapPartner(from, to, tiled, Logic.topLayer(to, tiled).zones)

test('swapPartner: the window under X in exactly its zone, for two halves split the same way', () => {
    const Y = { name: 'Y' }
    for (const [from, to] of [['left', 'right'], ['right', 'left'], ['top', 'bottom'], ['bottom', 'top']]) {
        assert.equal(partner(from, to, [{ window: Y, zone: to }]), Y, from + ' -> ' + to)
    }
})

test('swapPartner: every pair of quarters', () => {
    const Y = { name: 'Y' }
    const quarters = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight']
    for (const from of quarters) {
        for (const to of quarters) {
            if (from !== to) assert.equal(partner(from, to, [{ window: Y, zone: to }]), Y, from + ' -> ' + to)
        }
    }
})

test('swapPartner: none between shapes that differ, nor into the same zone', () => {
    const Y = { name: 'Y' }
    const cases = [['left', 'top'], ['top', 'right'], ['left', 'topRight'], ['topLeft', 'right'],
        ['right', 'right'], ['topLeft', 'topLeft'], ['', 'right'], ['nope', 'right']]
    for (const [from, to] of cases) {
        assert.equal(partner(from, to, [{ window: Y, zone: to }]), null, from + ' -> ' + to)
    }
})

test('swapPartner: none for an empty zone', () => {
    assert.equal(partner('left', 'right', []), null)
    assert.equal(partner('topLeft', 'bottomRight', [{ window: { name: 'B' }, zone: 'bottomLeft' }]), null)
})

test('swapPartner: of two windows under X, the higher one', () => {
    const Y = { name: 'Y' }, Z = { name: 'Z' }
    assert.equal(partner('left', 'right', [{ window: Y, zone: 'right' }, { window: Z, zone: 'right' }]), Y)
    assert.equal(partner('left', 'right', [{ window: Z, zone: 'right' }, { window: Y, zone: 'right' }]), Z)
})

test('swapPartner: none when the window right under X sits in a part of its zone', () => {
    const Q = { name: 'Q' }, Y = { name: 'Y' }
    assert.equal(partner('left', 'right', [{ window: Q, zone: 'topRight' }]), null)
    assert.equal(partner('left', 'right', [{ window: Q, zone: 'topRight' }, { window: Y, zone: 'right' }]), null)
    // A window in the zone, with a quarter's window lower down: still it.
    assert.equal(partner('left', 'right', [{ window: Y, zone: 'right' }, { window: Q, zone: 'topRight' }]), Y)
})

test('swapPartner: none for a keep-above window (it stays above X)', () => {
    const Y = { name: 'Y', keepAbove: true }, Z = { name: 'Z' }
    assert.equal(partner('left', 'right', [{ window: Y, zone: 'right' }]), null)
    assert.equal(partner('left', 'right', [{ window: Y, zone: 'right' }, { window: Z, zone: 'right' }]), null)
})

test('swapPartner: none when the zone X left is not empty', () => {
    const Y = { name: 'Y' }, W = { name: 'W' }, Q = { name: 'Q' }
    // W was under X in the left half and shows there now.
    assert.equal(partner('left', 'right', [{ window: Y, zone: 'right' }, { window: W, zone: 'left' }]), null)
    assert.equal(partner('left', 'right', [{ window: Y, zone: 'right' }, { window: Q, zone: 'bottomLeft' }]), null)
    // Windows elsewhere are no matter.
    assert.equal(partner('topLeft', 'topRight', [{ window: Y, zone: 'topRight' }, { window: W, zone: 'bottom' }]), Y)
})

test('swapFirst: the zone X left first, the zones overlapping it out, the partner first', () => {
    const A = { name: 'A' }, Y = { name: 'Y' }, B = { name: 'B' }
    // Dropped on the right half of a card whose other zones are the left quarters.
    assert.deepEqual(Logic.swapFirst(['topLeft', 'bottomLeft'], [A, Y, B], 'left', Y),
        { zones: ['left'], windows: [Y, A, B], partner: Y })
    // KWin's quarters: the zone X left comes first, the others in reading order after it.
    assert.deepEqual(Logic.swapFirst(['topLeft', 'topRight', 'bottomLeft'], [A, B, Y], 'bottomLeft', Y),
        { zones: ['bottomLeft', 'topLeft', 'topRight'], windows: [Y, A, B], partner: Y })
    assert.deepEqual(Logic.swapFirst(['right'], [Y], 'right', Y), { zones: ['right'], windows: [Y], partner: Y })
})

test('swapFirst: without a partner, or one not offered, all stays as it was', () => {
    const A = { name: 'A' }, Y = { name: 'Y' }
    assert.deepEqual(Logic.swapFirst(['topRight', 'bottomLeft'], [A, Y], 'bottomLeft', null),
        { zones: ['topRight', 'bottomLeft'], windows: [A, Y], partner: null })
    assert.deepEqual(Logic.swapFirst(['topRight', 'bottomLeft'], [A], 'bottomLeft', Y),
        { zones: ['topRight', 'bottomLeft'], windows: [A], partner: null })
})

test('isKeyboardSnap: a zone change to a real zone', () => {
    assert.equal(Logic.isKeyboardSnap('', 'left'), true)
    assert.equal(Logic.isKeyboardSnap('left', 'left'), false)
    assert.equal(Logic.isKeyboardSnap('left', ''), false)
    assert.equal(Logic.isKeyboardSnap('left', 'topLeft'), true)
    // Back in the zone it was maximized from: a restore, not a snap.
    assert.equal(Logic.isKeyboardSnap('', 'left', 'left'), false)
    assert.equal(Logic.isKeyboardSnap('', 'right', 'left'), true)
    assert.equal(Logic.isKeyboardSnap('', 'left', ''), true)
})

test('isAssistCandidate: a plain window on this output and desktop, nothing else', () => {
    const output = {}, desktop = {}, snapped = {}, other = {}
    const mk = (o) => Object.assign({ normalWindow: true, resizeable: true, fullScreen: false, minimized: false,
        skipTaskbar: false, skipSwitcher: false, output, onAllDesktops: false, desktops: [desktop] }, o)
    const ctx = { output, desktop, snapped, occupied: [other] }
    assert.equal(Logic.isAssistCandidate(mk({}), ctx), true)
    assert.equal(Logic.isAssistCandidate(mk({ normalWindow: false }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ resizeable: false }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ fullScreen: true }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ minimized: true }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ skipTaskbar: true }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ skipSwitcher: true }), ctx), false)
    // Closed: KWin keeps it in the stacking order until its close animation ends.
    assert.equal(Logic.isAssistCandidate(mk({ deleted: true }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ output: {} }), ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ desktops: [{}] }), ctx), false)
    assert.equal(Logic.isAssistCandidate(snapped, ctx), false)
    assert.equal(Logic.isAssistCandidate(other, ctx), false)
    assert.equal(Logic.isAssistCandidate(mk({ onAllDesktops: true, desktops: [{}] }), ctx), true)
    const snappedFull = mk({}), otherFull = mk({})
    assert.equal(Logic.isAssistCandidate(snappedFull, { output, desktop, snapped: snappedFull, occupied: [] }), false)
    assert.equal(Logic.isAssistCandidate(otherFull, { output, desktop, snapped, occupied: [otherFull] }), false)
    const missing = mk({}); delete missing.resizeable
    assert.equal(Logic.isAssistCandidate(missing, ctx), false)
})

test('isTileable: a live normal resizable window, not fullscreen, in the taskbar and the switcher', () => {
    const mk = (o) => Object.assign({ normalWindow: true, resizeable: true, fullScreen: false,
        skipTaskbar: false, skipSwitcher: false }, o)
    assert.equal(Logic.isTileable(mk({})), true)
    // Minimized or elsewhere is not its question.
    assert.equal(Logic.isTileable(mk({ minimized: true })), true)
    for (const o of [{ normalWindow: false }, { resizeable: false }, { fullScreen: true }, { skipTaskbar: true },
        { skipSwitcher: true }, { deleted: true }]) {
        assert.equal(Logic.isTileable(mk(o)), false, JSON.stringify(o))
    }
    const missing = mk({}); delete missing.normalWindow
    assert.equal(Logic.isTileable(missing), false)
    assert.equal(Logic.isTileable(null), false)
})

// Windows for the wider scopes: two outputs, each with its own current desktop.
const wide = () => {
    const outA = { n: 'A', name: 'DP-1' }, outB = { n: 'B', name: 'DP-2', manufacturer: 'Dell Inc.', model: 'DELL U2720Q' }
    const d1 = { name: 'One' }, d2 = { name: 'Two' }, d3 = { name: 'Three' }
    const cur = new Map([[outA, d1], [outB, d3]])
    const snapped = {}
    const ctx = (o) => Object.assign({ output: outA, desktop: d1, snapped, occupied: [], desktopOf: (out) => cur.get(out) }, o)
    const mk = (o) => Object.assign({ normalWindow: true, resizeable: true, fullScreen: false, minimized: false,
        skipTaskbar: false, skipSwitcher: false, output: outA, onAllDesktops: false, desktops: [d1] }, o)
    return { outA, outB, d1, d2, d3, ctx, mk }
}

test('isAssistCandidate: scope 0 is this desktop on this screen, also when scope is absent', () => {
    const { outB, d2, ctx, mk } = wide()
    for (const c of [ctx(), ctx({ scope: 0 })]) {
        assert.equal(Logic.isAssistCandidate(mk({}), c), true)
        assert.equal(Logic.isAssistCandidate(mk({ desktops: [d2] }), c), false)
        assert.equal(Logic.isAssistCandidate(mk({ output: outB }), c), false)
    }
})

test('isAssistCandidate: scope 1 is this screen, any desktop', () => {
    const { outB, d2, ctx, mk } = wide()
    const c = ctx({ scope: 1 })
    assert.equal(Logic.isAssistCandidate(mk({ desktops: [d2] }), c), true)
    assert.equal(Logic.isAssistCandidate(mk({ onAllDesktops: true, desktops: [] }), c), true)
    assert.equal(Logic.isAssistCandidate(mk({ output: outB }), c), false)
})

test('isAssistCandidate: scope 2 is every screen, on that screen\'s own current desktop', () => {
    const { outB, d1, d2, d3, ctx, mk } = wide()
    const c = ctx({ scope: 2 })
    assert.equal(Logic.isAssistCandidate(mk({}), c), true)
    assert.equal(Logic.isAssistCandidate(mk({ desktops: [d2] }), c), false)
    assert.equal(Logic.isAssistCandidate(mk({ output: outB, desktops: [d3] }), c), true, 'screen B shows desktop 3')
    assert.equal(Logic.isAssistCandidate(mk({ output: outB, desktops: [d1] }), c), false, 'not the snapped screen desktop')
    assert.equal(Logic.isAssistCandidate(mk({ output: outB, onAllDesktops: true, desktops: [] }), c), true)
})

test('isAssistCandidate: scope 3 is everything', () => {
    const { outB, d2, ctx, mk } = wide()
    const c = ctx({ scope: 3 })
    assert.equal(Logic.isAssistCandidate(mk({ output: outB, desktops: [d2] }), c), true)
    assert.equal(Logic.isAssistCandidate(mk({ normalWindow: false, output: outB }), c), false)
    assert.equal(Logic.isAssistCandidate(mk({ resizeable: false }), c), false)
})

test('isAssistCandidate: minimized windows only when asked, in any scope', () => {
    const { outB, d2, ctx, mk } = wide()
    for (const scope of [0, 1, 2, 3]) {
        assert.equal(Logic.isAssistCandidate(mk({ minimized: true }), ctx({ scope })), false)
        assert.equal(Logic.isAssistCandidate(mk({ minimized: true }), ctx({ scope, includeMinimized: false })), false)
        assert.equal(Logic.isAssistCandidate(mk({ minimized: true }), ctx({ scope, includeMinimized: true })), true)
    }
    assert.equal(Logic.isAssistCandidate(mk({ minimized: true, desktops: [d2] }), ctx({ includeMinimized: true })), false)
    assert.equal(Logic.isAssistCandidate(mk({ minimized: true, output: outB }), ctx({ scope: 3, includeMinimized: true })), true)
})

test('assistOrder: windows here first, the rest after, MRU order kept in each group', () => {
    const { outB, d2, ctx, mk } = wide()
    const a = mk({ id: 'a', output: outB }), b = mk({ id: 'b' }), c = mk({ id: 'c', desktops: [d2] })
    const d = mk({ id: 'd', minimized: true }), e = mk({ id: 'e' })
    assert.deepEqual(Logic.assistOrder([a, b, c, d, e], ctx()).map((w) => w.id), ['b', 'e', 'a', 'c', 'd'])
    assert.deepEqual(Logic.assistOrder([], ctx()), [])
    const all = [b, e]
    assert.deepEqual(Logic.assistOrder(all, ctx()), all)
    assert.notEqual(Logic.assistOrder(all, ctx()), all, 'a new array')
    const f = mk({ id: 'f', onAllDesktops: true, desktops: [] })
    assert.deepEqual(Logic.assistOrder([c, f], ctx()).map((w) => w.id), ['f', 'c'])
})

test('assistBadges: Minimized, the other screen\'s name, then the desktop name', () => {
    const { outB, d1, d2, d3, ctx, mk } = wide()
    const c = ctx()
    assert.deepEqual(Logic.assistBadges(mk({}), c), [])
    assert.deepEqual(Logic.assistBadges(mk({ minimized: true }), c), ['Minimized'])
    assert.deepEqual(Logic.assistBadges(mk({ desktops: [d2] }), c), ['Two'])
    assert.deepEqual(Logic.assistBadges(mk({ onAllDesktops: true, desktops: [] }), c), [])
    assert.deepEqual(Logic.assistBadges(mk({ output: outB, desktops: [d3] }), c), ['DELL U2720Q'], 'on its screen\'s current desktop')
    assert.deepEqual(Logic.assistBadges(mk({ output: outB, desktops: [d1] }), c), ['DELL U2720Q', 'One'])
    assert.deepEqual(Logic.assistBadges(mk({ minimized: true, output: outB, desktops: [d2] }), c),
        ['Minimized', 'DELL U2720Q', 'Two'])
    assert.deepEqual(Logic.assistBadges(mk({ output: outB, onAllDesktops: true, desktops: [] }), c), ['DELL U2720Q'])
})

test('screenLabel: make and model, the connector added for twins, the connector alone without either', () => {
    const dell = (name) => ({ name, manufacturer: 'Dell Inc.', model: 'DELL U2720Q' })
    const lg = { name: 'HDMI-A-1', manufacturer: 'LG Electronics', model: '27GL850' }
    const bare = { name: 'Virtual-1', manufacturer: '', model: '' }
    const a = dell('DP-1'), b = dell('DP-2')
    assert.equal(Logic.screenLabel(lg, [a, lg]), 'LG Electronics 27GL850', 'make + model')
    assert.equal(Logic.screenLabel(a, [lg, a]), 'DELL U2720Q', 'the brand once when the model starts with it')
    assert.equal(Logic.screenLabel(b, [a, b, lg]), 'DELL U2720Q (DP-2)', 'two of the same model: the connector added')
    assert.equal(Logic.screenLabel(bare, [a, bare]), 'Virtual-1', 'no make or model: the connector')
    assert.equal(Logic.screenLabel({}, []), 'Other screen', 'nothing at all')
    assert.equal(Logic.screenLabel(lg), 'LG Electronics 27GL850', 'no screen list')
})

test('a card\'s pills use the accent colour with its paired text colour (legible on any thumbnail)', () => {
    const card = readFileSync(ROOT + '/contents/ui/components/AssistCard.qml', 'utf8')
    const chip = card.slice(card.indexOf('component Chip:'), card.indexOf('// The picture area'))
    assert.match(chip, /^\s*color: Kirigami\.Theme\.highlightColor$/m, 'pill fill')
    assert.match(chip, /^\s*color: Kirigami\.Theme\.highlightedTextColor$/m, 'pill text')
})

test('the swap badge: drawn arrows in the pills\' colours, on the partner\'s card only', () => {
    const card = readFileSync(ROOT + '/contents/ui/components/AssistCard.qml', 'utf8')
    const badge = card.slice(card.indexOf('id: swapBadge'), card.indexOf('id: chips'))
    assert.match(card, /^import QtQuick\.Shapes$/m)
    assert.match(badge, /^\s*visible: card\.swap$/m)
    assert.match(badge, /^\s*color: Kirigami\.Theme\.highlightColor$/m, 'badge fill')
    assert.match(badge, /^\s*border\.color: colorHelper\.getBorderColor\(color\)$/m, 'the pills\' border')
    const strokes = [...badge.matchAll(/^\s*strokeColor: (.*)$/gm)].map((m) => m[1])
    assert.deepEqual(strokes, ['Kirigami.Theme.highlightedTextColor'], 'the arrows\' stroke')
    const assist = readFileSync(ROOT + '/contents/ui/components/SnapAssist.qml', 'utf8')
    assert.match(assist, /^\s*swap: modelData === assist\.partner$/m, 'the partner\'s card')
    assert.match(assist, /^\s*swap: assist\.dragWindow !== null && assist\.dragWindow === assist\.partner$/m, 'its dragged copy')
    const main = readFileSync(ROOT + '/contents/ui/main.qml', 'utf8')
    assert.match(main, /^\s*partner: popup\.assistPartner$/m)
})

test('assistCardGrid: largest uniform cards that fit, else scroll at the minimum', () => {
    assert.deepEqual(Logic.assistCardGrid(0, 960, 1040), { cols: 0, rows: 0, cardW: 0, cardH: 0, scroll: false })
    const check = (count, w, h) => {
        const g = Logic.assistCardGrid(count, w, h)
        assert.ok(g.cols * g.cardW + (g.cols - 1) * Logic.ASSIST_GAP <= w - 2 * Logic.ASSIST_PADDING, 'columns fit')
        assert.equal(g.cardH, Math.floor(g.cardW * Logic.ASSIST_THUMB_RATIO + Logic.ASSIST_CAPTION_H))
        return g
    }
    const few = check(3, 960, 1040)
    assert.equal(few.cardW, 320)
    assert.equal(few.scroll, false)
    assert.ok(few.cols * few.rows >= 3)
    const mid = check(12, 960, 520)
    assert.ok(mid.cardW >= 160 && mid.cardW <= 320)
    assert.ok(mid.cols * mid.rows >= 12)
    assert.equal(mid.scroll, false)
    assert.ok(mid.rows * mid.cardH + (mid.rows - 1) * Logic.ASSIST_GAP <= 520 - 2 * Logic.ASSIST_PADDING, 'rows fit')
    const many = check(60, 960, 520)
    assert.equal(many.cardW, 160)
    assert.equal(many.scroll, true)
    assert.ok(many.cols >= 1)
})

test('insetZoneRect: gap from the area edges, half a gap on the inner sides', () => {
    const area = { x: 0, y: 0, width: 1920, height: 1036 }
    const g = 8
    // A half: three sides on the edges, one inside.
    assert.deepEqual(Logic.insetZoneRect({ x: 960, y: 0, width: 960, height: 1036 }, area, g),
        { x: 964, y: 8, width: 948, height: 1020 })
    assert.deepEqual(Logic.insetZoneRect({ x: 0, y: 0, width: 960, height: 1036 }, area, g),
        { x: 8, y: 8, width: 948, height: 1020 })
    // A quarter touching two edges (top and right), two sides inside.
    assert.deepEqual(Logic.insetZoneRect({ x: 960, y: 0, width: 960, height: 518 }, area, g),
        { x: 964, y: 8, width: 948, height: 506 })
    assert.deepEqual(Logic.insetZoneRect({ x: 0, y: 518, width: 960, height: 518 }, area, g),
        { x: 8, y: 522, width: 948, height: 506 })
    // A zone filling the area: the full gap on every side.
    assert.deepEqual(Logic.insetZoneRect(area, area, g), { x: 8, y: 8, width: 1904, height: 1020 })
    // gap 0 leaves the rect alone.
    assert.deepEqual(Logic.insetZoneRect({ x: 960, y: 0, width: 960, height: 518 }, area, 0),
        { x: 960, y: 0, width: 960, height: 518 })
    assert.equal(Logic.ASSIST_ZONE_GAP, 8)
})

test('insetZoneRect: neighbours end up exactly gap apart, odd gaps and offset areas too', () => {
    // A second monitor right of the first, a 44 px panel at its top, an
    // uneven vertical split.
    const area = { x: 1920, y: 44, width: 1366, height: 724 }
    const split = 1920 + 547
    const mid = 44 + 301
    const zones = {
        topLeft: { x: 1920, y: 44, width: split - 1920, height: mid - 44 },
        topRight: { x: split, y: 44, width: 1920 + 1366 - split, height: mid - 44 },
        bottomLeft: { x: 1920, y: mid, width: split - 1920, height: 44 + 724 - mid },
        bottomRight: { x: split, y: mid, width: 1920 + 1366 - split, height: 44 + 724 - mid },
    }
    for (const gap of [8, 7, 1, 0]) {
        const r = Object.fromEntries(Object.entries(zones).map(([k, z]) => [k, Logic.insetZoneRect(z, area, gap)]))
        assert.equal(r.topRight.x - (r.topLeft.x + r.topLeft.width), gap, 'gap ' + gap + ' between left and right')
        assert.equal(r.bottomLeft.y - (r.topLeft.y + r.topLeft.height), gap, 'gap ' + gap + ' between top and bottom')
        assert.equal(r.topLeft.x - area.x, gap, 'gap ' + gap + ' from the left edge')
        assert.equal(r.topLeft.y - area.y, gap, 'gap ' + gap + ' from the top edge')
        assert.equal(area.x + area.width - (r.bottomRight.x + r.bottomRight.width), gap, 'from the right edge')
        assert.equal(area.y + area.height - (r.bottomRight.y + r.bottomRight.height), gap, 'from the bottom edge')
        for (const z of Object.values(r)) {
            for (const v of [z.x, z.y, z.width, z.height]) assert.ok(Number.isInteger(v), 'whole pixels')
        }
    }
    // A fractional split (KWin's RectF): still whole pixels, still gap apart.
    const left = Logic.insetZoneRect({ x: 0, y: 0, width: 683.5, height: 768 }, { x: 0, y: 0, width: 1367, height: 768 }, 8)
    const right = Logic.insetZoneRect({ x: 683.5, y: 0, width: 683.5, height: 768 }, { x: 0, y: 0, width: 1367, height: 768 }, 8)
    assert.equal(right.x - (left.x + left.width), 8)
    assert.ok(Number.isInteger(left.width) && Number.isInteger(right.x))
})

test('sameList and sameZone: an unchanged offer is told from a new one', () => {
    const [w1, w2] = [{ caption: 'A' }, { caption: 'A' }]
    // Windows by identity: a look-alike is another window.
    assert.equal(Logic.sameList([w1, w2], [w1, w2]), true)
    assert.equal(Logic.sameList([w1], [w2]), false)
    assert.equal(Logic.sameList([w1, w2], [w2, w1]), false, 'the order counts')
    assert.equal(Logic.sameList([w1], [w1, w2]), false)
    assert.equal(Logic.sameList([], []), true)
    // Badges: one list of strings per card.
    assert.equal(Logic.sameList([[], ['Minimized']], [[], ['Minimized']], Logic.sameList), true)
    assert.equal(Logic.sameList([[], ['Minimized']], [[], ['DELL U2720Q']], Logic.sameList), false)
    assert.equal(Logic.sameList([['Minimized']], [['Minimized', 'Desktop 2']], Logic.sameList), false)
    // Zones by value: id, the tile's rect and the lit rect.
    const zone = (id, x, litX) => ({ id, rect: { x, y: 0, width: 960, height: 1080 },
        lit: { x: litX, y: 8, width: 948, height: 1064 } })
    assert.equal(Logic.sameList([zone('right', 960, 964)], [zone('right', 960, 964)], Logic.sameZone), true)
    assert.equal(Logic.sameZone(zone('right', 960, 964), zone('left', 960, 964)), false)
    assert.equal(Logic.sameZone(zone('right', 960, 964), zone('right', 900, 964)), false, 'the tile moved')
    assert.equal(Logic.sameZone(zone('right', 960, 964), zone('right', 960, 970)), false, 'the lit rect moved')
})

// ---- Size-aware zones

test('minFrameSize: the client minimum plus the decoration; nothing reported fits anything', () => {
    const w = (min, frame, client) => ({ minSize: min, frameGeometry: frame, clientGeometry: client })
    const frame = { x: 0, y: 0, width: 802, height: 532 }
    const client = { x: 1, y: 31, width: 800, height: 500 }
    assert.deepEqual(Logic.minFrameSize(w({ width: 700, height: 400 }, frame, client)), { width: 702, height: 432 },
        'server-side decoration: 2 px of borders, 32 px of title bar and border')
    assert.deepEqual(Logic.minFrameSize(w({ width: 700, height: 400 }, frame, frame)), { width: 700, height: 400 },
        'a window drawing its own decoration (frame = client)')
    assert.deepEqual(Logic.minFrameSize(w({ width: 0, height: 0 }, frame, client)), { width: 0, height: 0 })
    assert.deepEqual(Logic.minFrameSize(w(null, frame, client)), { width: 0, height: 0 })
    assert.deepEqual(Logic.minFrameSize(w({ width: 700, height: 400 }, null, null)), { width: 700, height: 400 },
        'no geometry: the client minimum alone')
    assert.deepEqual(Logic.minFrameSize(w({ width: NaN, height: -5 }, frame, client)), { width: 0, height: 0 })
    assert.deepEqual(Logic.minFrameSize(null), { width: 0, height: 0 })
    // A frame smaller than its client (mid-change) never subtracts.
    assert.deepEqual(Logic.minFrameSize(w({ width: 10, height: 10 }, { width: 5, height: 5 }, client)),
        { width: 10, height: 10 })
})

test('fitsZone: at least the minimum, within FIT_TOLERANCE', () => {
    const quarter = { x: 0, y: 0, width: 960, height: 540 }
    assert.equal(Logic.FIT_TOLERANCE, 1)
    assert.equal(Logic.fitsZone({ width: 960, height: 540 }, quarter), true, 'exactly')
    assert.equal(Logic.fitsZone({ width: 961, height: 541 }, quarter), true, 'one px over: rounding')
    assert.equal(Logic.fitsZone({ width: 962, height: 300 }, quarter), false, 'too wide')
    assert.equal(Logic.fitsZone({ width: 300, height: 542 }, quarter), false, 'too tall')
    assert.equal(Logic.fitsZone({ width: 0, height: 0 }, quarter), true)
    assert.equal(Logic.fitsZone({ width: 960, height: 540 }, { x: 0, y: 0, width: 959.5, height: 539.5 }), true,
        'a fractional split')
    // On 1080p: minSize 0, 20 and 150 (KWin's floors) fit every zone.
    for (const m of [0, 20, 150]) assert.equal(Logic.fitsZone({ width: m, height: m }, quarter), true, String(m))
})

test('unfitZones: the zones too small, in the given order', () => {
    const zones = [
        { id: 'left', rect: { x: 0, y: 0, width: 960, height: 1080 } },
        { id: 'topRight', rect: { x: 960, y: 0, width: 960, height: 540 } },
        { id: 'top', rect: { x: 0, y: 0, width: 1920, height: 540 } },
    ]
    assert.deepEqual(Logic.unfitZones({ width: 900, height: 600 }, zones), ['topRight', 'top'])
    assert.deepEqual(Logic.unfitZones({ width: 1000, height: 300 }, zones), ['left', 'topRight'])
    assert.deepEqual(Logic.unfitZones({ width: 0, height: 0 }, zones), [])
    assert.deepEqual(Logic.unfitZones({ width: 5000, height: 5000 }, []), [])
})

test('the unfit card chip is one word', () => {
    assert.equal(Logic.UNFIT_CHIP, 'Oversized')
})
