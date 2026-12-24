// Snap groups: which windows come up with a raised snapped window, and what the
// group stack counts. Pure functions of main.js; the wiring in main.qml is
// covered by tests/kwin.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

// KSO_ROOT=/path/to/copy: test another checkout (mutation checks).
const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const Logic = new Function(readFileSync(ROOT + '/contents/code/main.js', 'utf8')
    .replace(/^\s*\.pragma library.*$/m, '') +
    '\nreturn { groupStack, groupToRaise, groupsNow, addGroup, isGroupInPlace }')()

const OUT = { name: 'out' }
const OTHER_OUT = { name: 'other' }
const DESK = { name: 'desk' }
const OTHER_DESK = { name: 'other desk' }
const ctx = { output: OUT, desktop: DESK, isOwn: () => false }
const win = (name, extra = {}) => ({
    name, normalWindow: true, output: OUT, desktops: [DESK], onAllDesktops: false, ...extra })

test('groupToRaise: two halves', () => {
    const B = win('B')
    assert.deepEqual(Logic.groupToRaise('left', [{ window: B, zone: 'right' }]), [B])
})

test("groupToRaise: the owner's layered case", () => {
    const A = win('A'), C = win('C')
    assert.deepEqual(Logic.groupToRaise('topLeft', [
        { window: C, zone: 'right' }, { window: A, zone: 'left' }]), [C])
})

test('groupToRaise: a covered window brought up brings its own layer', () => {
    const Chat = win('Chat'), E = win('E')
    assert.deepEqual(Logic.groupToRaise('right', [
        { window: Chat, zone: 'right' }, { window: E, zone: 'left' }]), [E])
})

test('groupToRaise: quarters, lowest first', () => {
    const X = win('X'), Y = win('Y'), Z = win('Z')
    assert.deepEqual(Logic.groupToRaise('topLeft', [
        { window: X, zone: 'topRight' }, { window: Y, zone: 'bottomLeft' },
        { window: Z, zone: 'bottomRight' }]), [Z, Y, X])
})

test('groupToRaise: remembered windows, whatever covers them', () => {
    const [A, B, C, D, E] = ['A', 'B', 'C', 'D', 'E'].map((n) => win(n))
    // A left + B right snapped first (1), then C left + D right (2); E was
    // never snapped (tiled before a login).
    const tiled = [{ window: D, zone: 'right', group: 2 }, { window: C, zone: 'left', group: 2 },
        { window: E, zone: 'right', group: 0 }, { window: B, zone: 'right', group: 1 }]
    assert.deepEqual(Logic.groupToRaise('left', tiled, 1), [B], 'its own partner, not D on top')
    assert.deepEqual(Logic.groupToRaise('left', tiled, 3), [], 'a group of one comes up alone')
    assert.deepEqual(Logic.groupToRaise('left', tiled, 0), [E], 'none remembered: what it sees of such windows')
})

test('groupToRaise: nothing beside it', () => {
    assert.deepEqual(Logic.groupToRaise('left', []), [])
})

test('groupStack: drops minimized, keep-above, skip-switcher, non-normal and own windows', () => {
    const keep = win('keep')
    const own = win('own')
    const order = [keep, win('min', { minimized: true }), win('above', { keepAbove: true }),
        win('skip', { skipSwitcher: true }), win('dock', { normalWindow: false }), own]
    const stack = Logic.groupStack(order, { ...ctx, isOwn: w => w === own })
    assert.deepEqual(stack, [keep])
})

test('groupStack: drops other outputs and desktops, keeps all-desktops windows', () => {
    const here = win('here')
    const everywhere = win('everywhere', { onAllDesktops: true, desktops: [] })
    const order = [here, win('screen', { output: OTHER_OUT }),
        win('desk', { desktops: [OTHER_DESK] }), everywhere]
    assert.deepEqual(Logic.groupStack(order, ctx), [everywhere, here])
})

test('groupStack: a transient counts as its main window, once, at its highest position', () => {
    const main = win('main'), other = win('other')
    const dialog = win('dialog', { transient: true, transientFor: main })
    const nested = win('nested', { transient: true, transientFor: dialog })
    assert.deepEqual(Logic.groupStack([main, other, nested], ctx), [main, other])
    assert.deepEqual(Logic.groupStack([other, main, dialog], ctx), [main, other])
})

test('groupStack: a transient whose main window is excluded is dropped', () => {
    const other = win('other')
    const hidden = win('hidden', { minimized: true })
    const away = win('away', { desktops: [OTHER_DESK] })
    const onHidden = win('dialog of hidden', { transient: true, transientFor: hidden })
    const onAway = win('dialog of away', { transient: true, transientFor: away })
    assert.deepEqual(Logic.groupStack([hidden, away, other, onHidden, onAway], ctx), [other])
})

test('groupStack: a transient loop ends', () => {
    const a = win('a'), b = win('b')
    a.transientFor = b
    b.transientFor = a
    assert.doesNotThrow(() => Logic.groupStack([a, b], ctx))
})

test('groupStack: top first', () => {
    const [A, B, C] = [win('A'), win('B'), win('C')]
    assert.deepEqual(Logic.groupStack([A, B, C], ctx), [C, B, A])
})

test('isGroupInPlace: true: trigger first then exactly the members', () => {
    const [T, M1, M2, F] = [win('T'), win('M1'), win('M2'), win('F')]
    assert.equal(Logic.isGroupInPlace([T, M1, M2, F], T, [M1, M2]), true)
})

test('isGroupInPlace: false: a floating window between', () => {
    const [T, M1, F] = [win('T'), win('M1'), win('F')]
    assert.equal(Logic.isGroupInPlace([T, F, M1], T, [M1]), false)
})

test('isGroupInPlace: false: trigger not first', () => {
    const [T, M1] = [win('T'), win('M1')]
    assert.equal(Logic.isGroupInPlace([M1, T], T, [M1]), false)
})

test('isGroupInPlace: true: members in any order', () => {
    const [T, M1, M2] = [win('T'), win('M1'), win('M2')]
    assert.equal(Logic.isGroupInPlace([T, M2, M1], T, [M1, M2]), true)
})

test('isGroupInPlace: true: no members', () => {
    const [T, F] = [win('T'), win('F')]
    assert.equal(Logic.isGroupInPlace([T, F], T, []), true)
})

test('groupsNow: a group stands while its maker is in it, else its windows are in the one before', () => {
    // a + b, then d over a (seen beside b), then e over b.
    const AB = { id: 2, maker: 'b', tiles: { a: 'L', b: 'R' } }
    const DB = { id: 3, maker: 'd', tiles: { d: 'L', b: 'R' } }
    const ED = { id: 4, maker: 'e', tiles: { e: 'R', d: 'L' } }
    const now = { a: 'L', b: 'R', d: 'L', e: 'R' }
    const ids = (groups, tileOf) => ({ ...Logic.groupsNow(groups, tileOf) })
    assert.deepEqual(ids([DB, AB], now), { b: 3, d: 3 })
    assert.deepEqual(ids([ED, DB, AB], now), { e: 4, d: 4, b: 2, a: 2 })
    assert.deepEqual(ids([ED, DB, AB], { ...now, e: null }), { d: 3, b: 3 }, 'e floated: as before it came')
    assert.deepEqual(ids([ED, DB, AB], { ...now, a: null }), { e: 4, d: 4, b: 2 }, 'a left: b alone')
    assert.deepEqual(ids([AB], { a: 'L', b: null }), {}, 'its maker gone')
    assert.deepEqual(ids([AB], {}), {})
    // Its maker gone, the others stay together, if no older group has both.
    const PQT = { id: 5, maker: 't', tiles: { p: 'R', q: 'BL', t: 'TL' } }
    assert.deepEqual(ids([PQT, { id: 1, maker: 'p', tiles: { p: 'R' } }], { p: 'R', q: 'BL' }), { p: 5, q: 5 })
    assert.deepEqual(ids([PQT, { id: 1, maker: 'q', tiles: { p: 'R', q: 'BL' } }], { p: 'R', q: 'BL' }), { p: 1, q: 1 })
    // Covered by e, b is out of d's group for good: e gone, it is still a's.
    const all = Logic.addGroup([structuredClone(DB), structuredClone(AB)], ED, now)
    assert.deepEqual(ids(all, { ...now, e: null }), { d: 3, b: 2, a: 2 })
    assert.deepEqual(ids([], now), {})
})
