// Layout cards: the catalogue, which cards show and in what order, the card grid, hit
// testing per card, and the Selector's own card placement (its bindings,
// evaluated here). Real-KWin counterparts: tests/kwin/scenarios.py.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

// KSO_ROOT=/path/to/copy: test another checkout (mutation checks).
const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const Logic = new Function(readFileSync(ROOT + '/contents/code/main.js', 'utf8')
    .replace(/^\s*\.pragma library.*$/m, '') +
    '\nreturn { LAYOUTS, ZONE_IDS, zoneSlot, zoneRectFrac, SLOT_KEYS, SLOT_DEFAULTS, slotLayouts, cardSize, cardGrid, cardOrigin,' +
    ' zoneRectInPopup, hitTestZones }')()

const ids = (layouts) => layouts.map((l) => l.id)

test('catalogue: seven cards in order, every zone a quick zone with a slot in ZONE_SLOTS', () => {
    assert.deepEqual(ids(Logic.LAYOUTS), ['columns', 'rows', 'quadrants',
        'leftHalfRightQuarters', 'rightHalfLeftQuarters', 'topHalfBottomQuarters', 'bottomHalfTopQuarters'])
    assert.deepEqual(Logic.LAYOUTS.map((l) => l.zones.map((z) => z.id)), [
        ['left', 'right'], ['top', 'bottom'], ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'],
        ['left', 'topRight', 'bottomRight'], ['right', 'topLeft', 'bottomLeft'],
        ['top', 'bottomLeft', 'bottomRight'], ['bottom', 'topLeft', 'topRight']])
    for (const l of Logic.LAYOUTS) {
        for (const z of l.zones) {
            assert.ok(Logic.ZONE_IDS.includes(z.id), z.id)
            assert.deepEqual(Object.keys(z), ['id'], 'a zone is only its id')
            assert.match(Logic.zoneSlot(z.id), /^slotWindowQuickTile\w+$/, z.id + ' has a slot in ZONE_SLOTS')
        }
    }
    assert.equal(Logic.zoneSlot('topRight'), 'slotWindowQuickTileTopRight')
    assert.equal(Logic.zoneSlot('nope'), '')
})

test('catalogue: each card\'s zones are disjoint and cover the screen', () => {
    for (const [hs, vs] of [[0.5, 0.5], [0.3, 0.7], [0.7, 0.3]]) {
        for (const l of Logic.LAYOUTS) {
            const rs = l.zones.map((z) => Logic.zoneRectFrac(z.id, hs, vs))
            const area = rs.reduce((a, r) => a + r.fw * r.fh, 0)
            assert.ok(Math.abs(area - 1) < 1e-9, `${l.id} area ${area}`)
            for (let i = 0; i < rs.length; i++) {
                for (let j = i + 1; j < rs.length; j++) {
                    const a = rs[i], b = rs[j]
                    const ox = Math.min(a.fx + a.fw, b.fx + b.fw) - Math.max(a.fx, b.fx)
                    const oy = Math.min(a.fy + a.fh, b.fy + b.fh) - Math.max(a.fy, b.fy)
                    assert.ok(ox <= 1e-9 || oy <= 1e-9, `${l.id} ${l.zones[i].id}/${l.zones[j].id} overlap`)
                }
            }
        }
    }
})

test('slot keys and defaults: seven positions, the first three cards by default', () => {
    assert.deepEqual(Logic.SLOT_KEYS, ['layoutSlot1', 'layoutSlot2', 'layoutSlot3', 'layoutSlot4',
        'layoutSlot5', 'layoutSlot6', 'layoutSlot7'])
    assert.deepEqual(Logic.SLOT_DEFAULTS, [0, 1, 2, 7, 7, 7, 7])
})

test('slotLayouts: defaults are columns, rows, quadrants (the popup as it always was)', () => {
    assert.deepEqual(ids(Logic.slotLayouts([])), ['columns', 'rows', 'quadrants'])
    assert.deepEqual(ids(Logic.slotLayouts(Array(7).fill(undefined))), ['columns', 'rows', 'quadrants'])
    assert.deepEqual(ids(Logic.slotLayouts([0, 1, 2, 7, 7, 7, 7])), ['columns', 'rows', 'quadrants'])
})

test('slotLayouts: the cards show in slot order, not catalogue order', () => {
    assert.deepEqual(ids(Logic.slotLayouts([2, 0, 7, 7, 7, 7, 7])), ['quadrants', 'columns'])
    assert.deepEqual(ids(Logic.slotLayouts([6, 5, 4, 3, 2, 1, 0])), ['bottomHalfTopQuarters',
        'topHalfBottomQuarters', 'rightHalfLeftQuarters', 'leftHalfRightQuarters', 'quadrants', 'rows', 'columns'])
})

test('slotLayouts: None (7) slots are skipped and the cards close up', () => {
    assert.deepEqual(ids(Logic.slotLayouts([0, 7, 3, 7, 7, 7, 7])), ['columns', 'leftHalfRightQuarters'])
    assert.deepEqual(ids(Logic.slotLayouts([1, 7, 7, 7, 7, 7, 4])), ['rows', 'rightHalfLeftQuarters'])
    assert.deepEqual(ids(Logic.slotLayouts([5, 7, 7, 7, 7, 7, 7])), ['topHalfBottomQuarters'])
})

test('slotLayouts: a card chosen twice shows once, at its first slot', () => {
    assert.deepEqual(ids(Logic.slotLayouts([1, 0, 1, 7, 7, 7, 7])), ['rows', 'columns'])
    assert.deepEqual(ids(Logic.slotLayouts([5, 5, 5, 5, 5, 5, 5])), ['topHalfBottomQuarters'])
})

test('slotLayouts: no card at all (hand-edited) shows the first three', () => {
    assert.deepEqual(ids(Logic.slotLayouts([7, 7, 7, 7, 7, 7, 7])), ['columns', 'rows', 'quadrants'])
    assert.deepEqual(ids(Logic.slotLayouts(['x', 8, -1, 2.5, 7, 7, 7])), ['columns', 'rows', 'quadrants'])
})

test('slotLayouts: hand-edited values', () => {
    const one = (v) => ids(Logic.slotLayouts([v, 7, 7, 7, 7, 7, 7]))
    assert.deepEqual(one('2'), ['quadrants'], 'a numeric string is used')
    assert.deepEqual(one(3), ['leftHalfRightQuarters'])
    assert.deepEqual(one('6'), ['bottomHalfTopQuarters'])
    assert.deepEqual(one('1.0'), ['rows'], 'a numeric string with an integer value is used')
    assert.deepEqual(one(0), ['columns'], '0 is the first card, no longer None')
    // Anything else in a slot is None: slot 2 holds right half + left quarters
    // (no neighbour of 2.5, 7, 8 or -1), so a None slot 1 leaves it alone.
    for (const v of ['x', '', ' ', 2.5, '2.5', 0.5, 6.5, 7, '7', 8, '8', -1, '-1', null, true, NaN, Infinity, [3], {}]) {
        assert.deepEqual(ids(Logic.slotLayouts([v, 4, 7, 7, 7, 7, 7])), ['rightHalfLeftQuarters'], String(v) + ' is None')
    }
    // A missing key reads as that slot's default.
    assert.deepEqual(ids(Logic.slotLayouts([undefined, 7, 7, 7, 7, 7, 7])), ['columns'], 'slot 1 defaults to columns')
    assert.deepEqual(ids(Logic.slotLayouts([7, undefined, 7, 7, 7, 7, 7])), ['rows'], 'slot 2 defaults to rows')
    assert.deepEqual(ids(Logic.slotLayouts([7, 7, undefined, 7, 7, 7, 7])), ['quadrants'], 'slot 3 defaults to quadrants')
    assert.deepEqual(ids(Logic.slotLayouts([4, 7, 7, undefined, 7, 7, 7])), ['rightHalfLeftQuarters'], 'slot 4 defaults to None')
})

test('cardGrid: one row when it fits, balanced rows when not', () => {
    assert.deepEqual(Logic.cardGrid(7, 1920, 130, 10, 64), { cols: 7, rows: 1 })
    assert.deepEqual(Logic.cardGrid(7, 960, 130, 10, 64), { cols: 4, rows: 2 })
    assert.deepEqual(Logic.cardGrid(3, 960, 130, 10, 64), { cols: 3, rows: 1 })
})

test('cardGrid: never below one column', () => {
    assert.deepEqual(Logic.cardGrid(7, 100, 130, 10, 64), { cols: 1, rows: 7 })
    assert.deepEqual(Logic.cardGrid(0, 1920, 130, 10, 64), { cols: 1, rows: 1 })
})

test('cardOrigin: rows and a centred last row', () => {
    const o = (i) => Logic.cardOrigin(i, 7, 4, 130, 70, 10)
    assert.deepEqual(o(0), { x: 0, y: 0 })
    assert.deepEqual(o(3), { x: 420, y: 0 })
    assert.deepEqual(o(4), { x: 70, y: 80 })
    assert.deepEqual(o(6), { x: 350, y: 80 })
})

test('cardSize: a card has the shape of the work area, 130 px wide or 70 to 100 px high', () => {
    const size = (w, h, maxH = 107) => Logic.cardSize(w, h, maxH)
    // 1080p with a 44 px panel: the card as it always was.
    assert.deepEqual(size(1920, 1036), { width: 130, height: 70 })
    assert.deepEqual(size(1920, 1080), { width: 130, height: 73 })
    assert.deepEqual(size(1920, 1200), { width: 130, height: 81 })
    assert.deepEqual(size(3440, 1440), { width: 167, height: 70 })
    assert.deepEqual(size(5120, 1440), { width: 249, height: 70 })
    assert.deepEqual(size(1080, 1920), { width: 56, height: 100 })
    assert.deepEqual(size(1440, 2560), { width: 56, height: 100 })
    // Rotating a monitor is only its width and height swapped.
    for (const [w, h] of [[1920, 1080], [1920, 1036], [3440, 1440], [5120, 1440], [1080, 1920], [1600, 1200], [1000, 1000]]) {
        const c = size(w, h)
        assert.ok(c.height >= 70 && c.height <= 100, `${w}x${h}: height ${c.height}`)
        assert.ok(Math.abs(c.width - c.height * w / h) <= 0.5 * w / h + 0.5, `${w}x${h}: ${c.width}x${c.height} is the screen's shape`)
    }
})

test('cardSize: a low ceiling shortens the card and keeps its shape; never below 70 px', () => {
    assert.deepEqual(Logic.cardSize(1080, 1920, 84.6), { width: 47, height: 84 })
    assert.deepEqual(Logic.cardSize(1920, 1080, 70), { width: 124, height: 70 })
    assert.deepEqual(Logic.cardSize(1080, 1920, -50), { width: 40, height: 70 })
    assert.deepEqual(Logic.cardSize(1080, 1920, 400), { width: 56, height: 100 })
    assert.deepEqual(Logic.cardSize(0, 1080, 107), { width: 130, height: 70 }, 'no area yet')
})

test('cardSize: a work area that is hardly a screen still gives a card of a sane size', () => {
    assert.deepEqual(Logic.cardSize(1920, 50, 107), { width: 320, height: 70 })
    assert.deepEqual(Logic.cardSize(1920, 1, 107), { width: 320, height: 70 })
    assert.deepEqual(Logic.cardSize(5, 1920, 107), { width: 40, height: 100 })
    // The widest and the narrowest common monitors are within the limits.
    assert.deepEqual(Logic.cardSize(5120, 1396, 107), { width: 257, height: 70 })
    assert.deepEqual(Logic.cardSize(1080, 2560, 107), { width: 42, height: 100 })
})

// A popup with cards of 130 x 70, gap 10, padding 14 (as in main.qml).
const M = [130, 70, 10, 14]
// Centre of a zone on a card, the popup's card area starting at (px, py).
function zoneCentre(layouts, li, zoneId, cols, px, py, hs = 0.5, vs = 0.5) {
    const [cardW, cardH, gap, pad] = M
    const o = Logic.cardOrigin(li, layouts.length, cols, cardW, cardH, gap)
    const f = Logic.zoneRectFrac(zoneId, hs, vs)
    return [px + pad + o.x + (f.fx + f.fw / 2) * cardW, py + pad + o.y + (f.fy + f.fh / 2) * cardH]
}
const hit = (layouts, cols, [x, y], px = 0, py = 0) =>
    Logic.hitTestZones(layouts, cols, x, y, px, py, ...M, 0.5, 0.5)

test('hitTestZones finds the zone on the card under the cursor', () => {
    const layouts = Logic.slotLayouts([2, 3, 7, 7, 7, 7, 7])
    assert.deepEqual(ids(layouts), ['quadrants', 'leftHalfRightQuarters'])
    assert.deepEqual(hit(layouts, 2, zoneCentre(layouts, 1, 'topRight', 2, 300, 40), 300, 40),
        { layout: 1, zone: 'topRight' })
    assert.deepEqual(hit(layouts, 2, zoneCentre(layouts, 0, 'topRight', 2, 300, 40), 300, 40),
        { layout: 0, zone: 'topRight' })
    assert.deepEqual(hit(layouts, 2, zoneCentre(layouts, 1, 'left', 2, 300, 40), 300, 40),
        { layout: 1, zone: 'left' })
    // The padding and the gap between the cards are inert.
    assert.equal(hit(layouts, 2, [300 + 5, 40 + 30], 300, 40), null)
    assert.equal(hit(layouts, 2, [300 + 14 + 135, 40 + 30], 300, 40), null)
})

test('hitTestZones skips the zones it is told to (size-aware zones)', () => {
    const layouts = Logic.slotLayouts([2, 3, 7, 7, 7, 7, 7])
    const at = zoneCentre(layouts, 0, 'topRight', 2, 300, 40)
    assert.equal(Logic.hitTestZones(layouts, 2, at[0], at[1], 300, 40, ...M, 0.5, 0.5, ['topRight']), null,
        'never hit, and nothing else is hit in its place')
    assert.deepEqual(Logic.hitTestZones(layouts, 2, at[0], at[1], 300, 40, ...M, 0.5, 0.5, ['left']),
        { layout: 0, zone: 'topRight' }, 'other zones skipped change nothing here')
    assert.deepEqual(Logic.hitTestZones(layouts, 2, at[0], at[1], 300, 40, ...M, 0.5, 0.5, []),
        { layout: 0, zone: 'topRight' })
})

test('hitTestZones reaches the second row', () => {
    const layouts = Logic.LAYOUTS
    // Absolute: card 5 sits at (210, 80) in the grid (a centred 3-card row).
    assert.deepEqual(hit(layouts, 4, [14 + 210 + 32, 14 + 80 + 52]), { layout: 5, zone: 'bottomLeft' })
    assert.deepEqual(hit(layouts, 4, zoneCentre(layouts, 5, 'bottomLeft', 4, 0, 0)), { layout: 5, zone: 'bottomLeft' })
    assert.deepEqual(hit(layouts, 4, zoneCentre(layouts, 4, 'right', 4, 0, 0)), { layout: 4, zone: 'right' })
    assert.deepEqual(hit(layouts, 4, zoneCentre(layouts, 6, 'topRight', 4, 0, 0)), { layout: 6, zone: 'topRight' })
    // Left of the centred last row is empty: nothing is hit there.
    assert.equal(hit(layouts, 4, [14 + 30, 14 + 80 + 35]), null)
})

test('zoneRectInPopup matches cardOrigin', () => {
    const layouts = Logic.LAYOUTS
    const [cardW, cardH, gap, pad] = M
    const [hs, vs] = [0.3, 0.6]
    for (let li = 0; li < layouts.length; li++) {
        const o = Logic.cardOrigin(li, layouts.length, 4, cardW, cardH, gap)
        for (const z of layouts[li].zones) {
            const f = Logic.zoneRectFrac(z.id, hs, vs)
            assert.deepEqual(Logic.zoneRectInPopup(layouts, li, z.id, 4, 100, 50, cardW, cardH, gap, pad, hs, vs), {
                x: 100 + pad + o.x + f.fx * cardW, y: 50 + pad + o.y + f.fy * cardH,
                width: f.fw * cardW, height: f.fh * cardH }, `card ${li} ${z.id}`)
        }
    }
    // With the default three cards, one row, as the popup always drew them.
    const three = Logic.slotLayouts([])
    assert.deepEqual(Logic.zoneRectInPopup(three, 2, 'topRight', 3, 0, 0, cardW, cardH, gap, pad, 0.5, 0.5),
        { x: 14 + 280 + 65, y: 14, width: 65, height: 35 })
})

// Selector.qml's own bindings (the card delegate's origin, x, y and
// activeZone; the Selector's implicit size), taken verbatim and evaluated
// against a fake scope, so the drawing is checked against the hit test.
const selectorQml = readFileSync(ROOT + '/contents/ui/components/Selector.qml', 'utf8')
function binding(name) {
    const lines = selectorQml.split('\n')
    const re = new RegExp('^(\\s+)(?:readonly property \\w+ )?' + name + ': (.*)$')
    for (let i = 0; i < lines.length; i++) {
        const m = re.exec(lines[i])
        if (!m) continue
        let expr = m[2]
        while (i + 1 < lines.length && lines[i + 1].match(/^\s*/)[0].length > m[1].length &&
            !/^\s*\w+(\.\w+)*:\s/.test(lines[i + 1].trim())) expr += ' ' + lines[++i].trim()
        return expr
    }
    assert.fail('Selector.qml has no binding ' + name)
}
const evalIn = (scope, expr) => new Function('scope', 'Logic', `with (scope) { return (${expr}) }`)(scope, Logic)
function selectorScope(layouts, cols, { highlightedLayout = -1, highlightedZone = '', extraTop = 0, extraLeft = 0 } = {}) {
    const [cardW, cardH, gap, pad] = M
    const selector = { layouts, cols, cardW, cardH, gap, pad, extraTop, extraLeft, highlightedLayout, highlightedZone }
    selector.rows = evalIn({ selector }, binding('rows'))
    return { selector }
}
function delegate(scope, index) {
    const d = { ...scope, index, modelData: scope.selector.layouts[index] }
    d.origin = evalIn(d, binding('origin'))
    return { x: evalIn(d, binding('x')), y: evalIn(d, binding('y')), activeZone: evalIn(d, binding('activeZone')) }
}

test('Selector draws every card where the hit test finds it (cardOrigin, centred last row)', () => {
    const layouts = Logic.LAYOUTS
    const scope = selectorScope(layouts, 4, { extraTop: 3, extraLeft: 2 })
    for (let li = 0; li < layouts.length; li++) {
        const o = Logic.cardOrigin(li, layouts.length, 4, 130, 70, 10)
        const d = delegate(scope, li)
        assert.deepEqual([d.x, d.y], [14 + 2 + o.x, 14 + 3 + o.y], `card ${li}`)
        // The card's own zones are hit where the card is drawn.
        for (const z of layouts[li].zones) {
            const f = Logic.zoneRectFrac(z.id, 0.5, 0.5)
            const p = [d.x - 2 + (f.fx + f.fw / 2) * 130, d.y - 3 + (f.fy + f.fh / 2) * 70]
            assert.deepEqual(hit(layouts, 4, p), { layout: li, zone: z.id }, `card ${li} ${z.id}`)
        }
    }
    assert.deepEqual([delegate(scope, 4).x, delegate(scope, 4).y], [14 + 2 + 70, 14 + 3 + 80])
})

test('Selector size follows the grid: one row of three by default, rows when wrapped', () => {
    const size = (layouts, cols, extra = {}) => {
        const s = selectorScope(layouts, cols, extra)
        return [evalIn(s, binding('implicitWidth')), evalIn(s, binding('implicitHeight'))]
    }
    // The popup as it always was: 3 x 130 + 2 x 10 + 2 x 14 by 70 + 2 x 14.
    assert.deepEqual(size(Logic.slotLayouts([]), 3), [438, 98])
    assert.deepEqual(size(Logic.slotLayouts([]), 3, { extraTop: 3, extraLeft: 2 }), [440, 101])
    assert.deepEqual(size(Logic.LAYOUTS, 7), [7 * 130 + 6 * 10 + 28, 98])
    assert.deepEqual(size(Logic.LAYOUTS, 4), [4 * 130 + 3 * 10 + 28, 2 * 70 + 10 + 28])
})

test('Selector lights a zone only on the highlighted card', () => {
    const layouts = Logic.slotLayouts([2, 3, 7, 7, 7, 7, 7])
    const scope = selectorScope(layouts, 2, { highlightedLayout: 1, highlightedZone: 'topRight' })
    assert.equal(delegate(scope, 1).activeZone, 1, 'topRight is the second zone of the half + quarters card')
    assert.equal(delegate(scope, 0).activeZone, -1, 'the same zone on the quadrants card stays dark')
    const none = selectorScope(layouts, 2, { highlightedLayout: -1, highlightedZone: 'topRight' })
    assert.equal(delegate(none, 0).activeZone, -1)
    assert.equal(delegate(none, 1).activeZone, -1)
})
