// The settings page (contents/config/main.xml + contents/ui/config.ui) must
// agree with what main.qml reads, or a setting silently stops working: a key
// missing from main.xml has no widget default, a renamed widget is never
// saved. Regex parsing only, no dependencies.
//
// KSO_ROOT=/path/to/copy runs the suite against another checkout.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const read = (p) => readFileSync(ROOT + '/' + p, 'utf8')

const xml = read('contents/config/main.xml')
const ui = read('contents/ui/config.ui')
const qml = read('contents/ui/main.qml')
const logic = read('contents/code/main.js')
const readme = read('README.md')

// <entry name="x" type="Bool"><default>true</default>
const entries = {}
for (const m of xml.matchAll(/<entry\s+name="(\w+)"\s+type="(\w+)">([\s\S]*?)<\/entry>/g)) {
    const d = /<default>([^<]*)<\/default>/.exec(m[3])
    entries[m[1]] = { type: m[2], def: d ? d[1].trim() : null }
}

// Defaults main.qml passes to readSetting("<key>", <default>), plus the card
// flags, whose keys and defaults come from LAYOUT_KEYS / LAYOUT_DEFAULTS.
function qmlDefaults() {
    const out = {}
    for (const m of qml.matchAll(/readSetting\("(\w+)",\s*([^)]+)\)/g)) out[m[1]] = m[2].trim()
    const keys = [...logic.match(/var LAYOUT_KEYS = \[([^\]]*)\]/)[1].matchAll(/"(\w+)"/g)].map((m) => m[1])
    const defs = logic.match(/var LAYOUT_DEFAULTS = \[([^\]]*)\]/)[1].split(',').map((s) => s.trim())
    assert.equal(keys.length, defs.length)
    keys.forEach((k, i) => { out[k] = defs[i] })
    return out
}

test('main.xml uses one empty group', () => {
    const groups = [...xml.matchAll(/<group\s+name="([^"]*)"/g)].map((m) => m[1])
    assert.deepEqual(groups, [''])
})

test('every main.xml entry has a kcfg_ widget and vice versa', () => {
    const widgets = [...ui.matchAll(/name="kcfg_(\w+)"/g)].map((m) => m[1]).sort()
    assert.deepEqual(widgets, Object.keys(entries).sort())
    for (const [k, e] of Object.entries(entries)) {
        const cls = new RegExp(`class="(\\w+)"\\s+name="kcfg_${k}"`).exec(ui)
        assert.ok(cls, `widget for ${k}`)
        assert.equal(cls[1], e.type === 'Bool' ? 'QCheckBox' : 'QSpinBox', `${k} widget class`)
    }
})

test('main.xml defaults equal the readSetting defaults in main.qml', () => {
    const q = qmlDefaults()
    assert.equal(Object.keys(q).length, 16)
    for (const [k, def] of Object.entries(q)) {
        assert.ok(entries[k], `${k} missing from main.xml`)
        assert.equal(entries[k].def, def, `${k} default`)
    }
})

test('every key main.qml reads is in main.xml', () => {
    for (const k of Object.keys(qmlDefaults())) assert.ok(entries[k], `${k} missing from main.xml`)
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(qmlDefaults()).sort())
})

test('Int entries have ranges that contain their default and match the widget\'s range and value', () => {
    for (const [k, e] of Object.entries(entries)) {
        if (e.type !== 'Int') continue
        const body = new RegExp(`name="${k}"[\\s\\S]*?</entry>`).exec(xml)[0]
        const min = Number(/<min>(-?\d+)<\/min>/.exec(body)?.[1])
        const max = Number(/<max>(-?\d+)<\/max>/.exec(body)?.[1])
        assert.ok(Number.isFinite(min) && Number.isFinite(max), `${k} min/max`)
        assert.ok(min <= Number(e.def) && Number(e.def) <= max, `${k} default in range`)
        const w = new RegExp(`name="kcfg_${k}"[\\s\\S]*?</widget>`).exec(ui)[0]
        assert.equal(Number(/<number>(-?\d+)<\/number>/.exec(w.match(/<property name="minimum">[\s\S]*?<\/property>/)?.[0] ?? '')?.[1]), min, `${k} widget minimum`)
        assert.equal(Number(/<number>(-?\d+)<\/number>/.exec(w.match(/<property name="maximum">[\s\S]*?<\/property>/)?.[0] ?? '')?.[1]), max, `${k} widget maximum`)
        assert.equal(Number(/<number>(-?\d+)<\/number>/.exec(w.match(/<property name="value">[\s\S]*?<\/property>/)?.[0] ?? '')?.[1]), Number(e.def), `${k} widget value`)
    }
})

test('metadata.json declares the generic scripted config module', () => {
    const meta = JSON.parse(read('metadata.json'))
    assert.equal(meta['X-KDE-ConfigModule'], 'kwin/effects/configs/kcm_kwin4_genericscripted')
})

test('the README settings table lists every key with its default', () => {
    for (const [k, e] of Object.entries(entries)) {
        const row = new RegExp('^\\|\\s*`' + k + '`\\s*\\|\\s*([^|]*?)\\s*\\|', 'm').exec(readme)
        assert.ok(row, `${k} not in the README table`)
        assert.equal(row[1], e.def, `${k} README default`)
    }
})
