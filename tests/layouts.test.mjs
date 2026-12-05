// Layout cards (pure logic): the catalogue, which cards are enabled, and the
// card grid. Real-KWin counterparts arrive with the popup wiring.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

// KSO_ROOT=/path/to/copy: test another checkout (mutation checks).
const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const Logic = new Function(readFileSync(ROOT + '/contents/code/main.js', 'utf8')
    .replace(/^\s*\.pragma library.*$/m, '') +
    '\nreturn { LAYOUTS, ZONE_IDS, zoneSlot, zoneRectFrac, settingFlag, enabledLayouts, cardGrid, cardOrigin }')()

const ids = (layouts) => layouts.map((l) => l.id)

test('catalogue: seven cards in order, every zone a quick zone with its slot', () => {
    assert.deepEqual(ids(Logic.LAYOUTS), ['columns', 'rows', 'quadrants',
        'leftHalfRightQuarters', 'rightHalfLeftQuarters', 'topHalfBottomQuarters', 'bottomHalfTopQuarters'])
    assert.deepEqual(Logic.LAYOUTS.map((l) => l.zones.map((z) => z.id)), [
        ['left', 'right'], ['top', 'bottom'], ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'],
        ['left', 'topRight', 'bottomRight'], ['right', 'topLeft', 'bottomLeft'],
        ['top', 'bottomLeft', 'bottomRight'], ['bottom', 'topLeft', 'topRight']])
    for (const l of Logic.LAYOUTS) {
        for (const z of l.zones) {
            assert.ok(Logic.ZONE_IDS.includes(z.id), z.id)
            assert.equal(z.slot, Logic.zoneSlot(z.id))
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

test('settingFlag parses hand-edited values', () => {
    for (const v of [true, 'true', 1, '1']) assert.equal(Logic.settingFlag(v, false), true, String(v))
    for (const v of [false, 'false', 0, '0']) assert.equal(Logic.settingFlag(v, true), false, String(v))
    for (const v of ['yes', '', 'TRUE', undefined, null]) {
        assert.equal(Logic.settingFlag(v, true), true, String(v))
        assert.equal(Logic.settingFlag(v, false), false, String(v))
    }
})

test('enabledLayouts: defaults, any subset, none → first three', () => {
    assert.deepEqual(ids(Logic.enabledLayouts([undefined, undefined, undefined, undefined, undefined, undefined, undefined])),
        ['columns', 'rows', 'quadrants'])
    assert.deepEqual(ids(Logic.enabledLayouts([true, true, true, false, false, false, false])),
        ['columns', 'rows', 'quadrants'])
    assert.deepEqual(ids(Logic.enabledLayouts([false, false, false, true, false, false, true])),
        ['leftHalfRightQuarters', 'bottomHalfTopQuarters'])
    assert.deepEqual(ids(Logic.enabledLayouts([false, false, false, false, false, false, false])),
        ['columns', 'rows', 'quadrants'])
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
