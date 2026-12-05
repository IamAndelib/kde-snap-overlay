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
    '\nreturn { OPPOSITE_HALF, HALF_QUARTERS, zonesOverlap, readingOrder, assistZones, isKeyboardSnap,' +
    ' isAssistCandidate, ASSIST_PADDING, ASSIST_GAP, ASSIST_CARD_MAX_W, ASSIST_CARD_MIN_W,' +
    ' ASSIST_CAPTION_H, ASSIST_THUMB_RATIO, assistCardGrid }')()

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
