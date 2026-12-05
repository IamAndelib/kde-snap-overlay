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

// The pictures beside the card check boxes are drawn from the same zone
// fractions as the popup's cards, so a changed catalogue shows up here.
const Logic = new Function(logic.replace(/^\s*\.pragma library.*$/m, '') +
    '\nreturn { LAYOUTS, zoneRectFrac }')()

const unescapeXml = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

test('the settings page shows a picture of every card, matching its zones', () => {
    const order = [...ui.matchAll(/name="cardPicture_(\w+)"/g)].map((m) => m[1])
    assert.deepEqual(order, Logic.LAYOUTS.map((l) => l.id), 'one picture per card, in catalogue order')
    const W = 48, H = 27, INSET = 1.5
    for (const card of Logic.LAYOUTS) {
        const block = new RegExp(`class="QLabel"\\s+name="cardPicture_${card.id}"[\\s\\S]*?</widget>`).exec(ui)
        assert.ok(block, `picture for ${card.id}`)
        assert.ok(/<property name="toolTip">\s*<string>[^<]+<\/string>/.test(block[0]), `${card.id} picture tooltip`)
        const data = /data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/.exec(unescapeXml(block[0]))
        assert.ok(data, `${card.id} picture data URI`)
        const svg = Buffer.from(data[1], 'base64').toString('utf8')
        assert.match(svg, /width="48"/)
        assert.match(svg, /height="27"/)
        const rects = [...svg.matchAll(/<rect\b([^>]*)\/>/g)].map((m) => {
            const a = (n) => Number(new RegExp(`\\b${n}="(-?[\\d.]+)"`).exec(m[1])[1])
            return { x: a('x'), y: a('y'), w: a('width'), h: a('height') }
        })
        assert.equal(rects.length, card.zones.length, `${card.id} rect count`)
        card.zones.forEach((z, i) => {
            const f = Logic.zoneRectFrac(z.id, 0.5, 0.5)
            const want = { x: f.fx * W + INSET, y: f.fy * H + INSET, w: f.fw * W - 2 * INSET, h: f.fh * H - 2 * INSET }
            for (const k of ['x', 'y', 'w', 'h']) {
                assert.ok(Math.abs(rects[i][k] - want[k]) <= 0.2, `${card.id} zone ${z.id} ${k}: ${rects[i][k]} vs ${want[k]}`)
            }
        })
    }
})

test('every setting has a tooltip on its label and its widget, wrapped to a readable width', () => {
    const cardKeys = new Set(Logic.LAYOUTS.map((l) => 'layout' + l.id[0].toUpperCase() + l.id.slice(1)))
    // Qt word-wraps only rich text and ignores CSS width on paragraphs, but honours a table width.
    const inner = (block, what) => {
        const raw = /<property name="toolTip">\s*<string>([^<]+)<\/string>/.exec(block)?.[1]
        assert.ok(raw, `${what} tooltip`)
        const m = /^<table width="300"><tr><td>(.+)<\/td><\/tr><\/table>$/.exec(unescapeXml(raw.trim()))
        assert.ok(m, `${what} tooltip is wrapped in a 300 px table`)
        assert.ok(m[1].trim(), `${what} tooltip text`)
        // The spin boxes already show px, ms or %, so the text doesn't repeat the unit.
        assert.doesNotMatch(m[1], /\bin (pixels|milliseconds|percent)\b/, `${what} tooltip names no unit`)
        return m[1]
    }
    let checked = 0
    for (const k of Object.keys(entries)) {
        if (cardKeys.has(k)) continue
        const w = new RegExp(`name="kcfg_${k}"[\\s\\S]*?</widget>`).exec(ui)[0]
        const text = inner(w, `${k} widget`)
        const label = new RegExp(`name="label_${k}"[\\s\\S]*?</widget>`).exec(ui)
        // The log check box carries its own text, so it has no separate label.
        if (entries[k].type !== 'Bool') {
            assert.ok(label, `${k} label`)
            assert.equal(inner(label[0], `${k} label`), text, `${k} label and widget share the text`)
        }
        checked++
    }
    assert.equal(checked, 9)
})

test('each card picture sits on its own check box\'s row, picture left of the check box', () => {
    const items = [...ui.matchAll(/<item row="(\d+)" column="(\d+)">\s*<widget class="(\w+)" name="(cardPicture_|kcfg_layout)(\w+)"/g)]
    for (const card of Logic.LAYOUTS) {
        const Id = card.id[0].toUpperCase() + card.id.slice(1)
        const pic = items.find((m) => m[4] === 'cardPicture_' && m[5] === card.id)
        const box = items.find((m) => m[4] === 'kcfg_layout' && m[5] === Id)
        assert.ok(pic && box, `${card.id} picture and check box items`)
        assert.equal(pic[1], box[1], `${card.id} picture row`)
        assert.equal(pic[2], '0', `${card.id} picture column`)
        assert.equal(box[2], '1', `${card.id} check box column`)
    }
})

test('the description fits the KWin Scripts row', () => {
    // A long description squeezes the row's About and Configure buttons into the overflow menu.
    const d = JSON.parse(read('metadata.json')).KPlugin.Description
    assert.ok(d.length > 0 && d.length <= 60, `${d.length} characters`)
})
