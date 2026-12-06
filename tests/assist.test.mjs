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
    '\nreturn { OPPOSITE_HALF, HALF_QUARTERS, zonesOverlap, readingOrder, assistZones, topLayer, isKeyboardSnap,' +
    ' isAssistCandidate, ASSIST_PADDING, ASSIST_GAP, ASSIST_CARD_MAX_W, ASSIST_CARD_MIN_W,' +
    ' ASSIST_CAPTION_H, ASSIST_THUMB_RATIO, assistCardGrid, ASSIST_ZONE_GAP, insetZoneRect }')()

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

test('isKeyboardSnap: a zone change to a real zone', () => {
    assert.equal(Logic.isKeyboardSnap('', 'left'), true)
    assert.equal(Logic.isKeyboardSnap('left', 'left'), false)
    assert.equal(Logic.isKeyboardSnap('left', ''), false)
    assert.equal(Logic.isKeyboardSnap('left', 'topLeft'), true)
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
