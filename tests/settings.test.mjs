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

// The card position drop-downs (kcfg_layoutSlotN, a QComboBox each) and the
// Snap Assist scope drop-down.
const SLOT_KEY = /^(layoutSlot\d|snapAssistScope)$/

const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const read = (p) => readFileSync(ROOT + '/' + p, 'utf8')

const xml = read('contents/config/main.xml')
const ui = read('contents/ui/config.ui')
const qml = read('contents/ui/main.qml')
const logic = read('contents/code/main.js')
// The settings reference lives in the user guide (the README links to it).
const guide = read('docs/guide.md')

// <entry name="x" type="Bool"><default>true</default>
const entries = {}
for (const m of xml.matchAll(/<entry\s+name="(\w+)"\s+type="(\w+)">([\s\S]*?)<\/entry>/g)) {
    const d = /<default>([^<]*)<\/default>/.exec(m[3])
    entries[m[1]] = { type: m[2], def: d ? d[1].trim() : null }
}

// Defaults main.qml passes to readSetting("<key>", <default>), plus the card
// slots, whose keys and defaults come from SLOT_KEYS / SLOT_DEFAULTS.
function qmlDefaults() {
    const out = {}
    for (const m of qml.matchAll(/readSetting\("(\w+)",\s*([^)]+)\)/g)) out[m[1]] = m[2].trim()
    const keys = [...logic.match(/var SLOT_KEYS = \[([^\]]*)\]/)[1].matchAll(/"(\w+)"/g)].map((m) => m[1])
    const defs = logic.match(/var SLOT_DEFAULTS = \[([^\]]*)\]/)[1].split(',').map((s) => s.trim())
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
        const want = e.type === 'Bool' ? 'QCheckBox' : SLOT_KEY.test(k) ? 'QComboBox' : 'QSpinBox'
        assert.equal(cls[1], want, `${k} widget class`)
    }
})

test('main.xml defaults equal the readSetting defaults in main.qml', () => {
    const q = qmlDefaults()
    assert.equal(Object.keys(q).length, 25)
    for (let n = 1; n <= 7; n++) assert.ok(`layoutSlot${n}` in q, `layoutSlot${n} read`)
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
        if (e.type !== 'Int' || SLOT_KEY.test(k)) continue   // the slot combos: tested below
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

test('the user guide settings table lists every key with its default', () => {
    for (const [k, e] of Object.entries(entries)) {
        const row = new RegExp('^\\|\\s*`' + k + '`\\s*\\|\\s*([^|]*?)\\s*\\|', 'm').exec(guide)
        assert.ok(row, `${k} not in the guide's table`)
        assert.equal(row[1], e.def, `${k} guide default`)
    }
})

test('the removed highlightOpacity setting appears nowhere', () => {
    for (const [name, text] of Object.entries({ 'main.xml': xml, 'config.ui': ui, 'main.qml': qml })) {
        assert.doesNotMatch(text, /highlightOpacity/, name)
    }
    assert.doesNotMatch(guide.match(/\| `\w+`[^\n]*\n/g).join(''), /highlightOpacity/, 'guide settings table')
})

// The card catalogue, so the drop-downs can be checked against it.
const Logic = new Function(logic.replace(/^\s*\.pragma library.*$/m, '') +
    '\nreturn { LAYOUTS }')()

const unescapeXml = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

test('every setting has a tooltip on its label and its widget, wrapped to a readable width', () => {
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
        const w = new RegExp(`name="kcfg_${k}"[\\s\\S]*?</widget>`).exec(ui)[0]
        const text = inner(w, `${k} widget`)
        const label = new RegExp(`name="label_${k}"[\\s\\S]*?</widget>`).exec(ui)
        // The log check box carries its own text, so it has no separate label.
        if (entries[k].type !== 'Bool') {
            assert.ok(label, `${k} label`)
            assert.equal(inner(label[0], `${k} label`), text, `${k} label and widget share the text`)
        }
        const slot = /^layoutSlot(\d)$/.exec(k)
        if (slot) {
            assert.equal(text, slot[1] === '1'
                ? 'The card shown in position 1, at the left of the popup. This position always has a card.'
                : `The card shown in position ${slot[1]} from the left in the popup. None leaves this position empty.`,
            `${k} tooltip text`)
        }
        checked++
    }
    assert.equal(checked, 25)
})

// The text of a widget's string property, XML-unescaped.
const prop = (block, name) => {
    const raw = new RegExp(`<property name="${name}">\\s*<string>([^<]*)</string>`).exec(block)?.[1]
    return raw === undefined ? undefined : unescapeXml(raw)
}
const widgetBlock = (name) => new RegExp(`<widget class="\\w+"\\s+name="${name}"[\\s\\S]*?</widget>`).exec(ui)?.[0]

test('each card position is a drop-down: the seven cards in catalogue order, then None (not in position 1)', () => {
    // Hard-coded, in catalogue order: the names the drop-downs show.
    const cardNames = ['Columns (left / right)', 'Rows (top / bottom)', 'Quadrants',
        'Left half + right quarters', 'Right half + left quarters', 'Top half + bottom quarters',
        'Bottom half + top quarters']
    assert.equal(cardNames.length, Logic.LAYOUTS.length, 'one name per card in the catalogue')
    const ordinals = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th']
    for (let n = 1; n <= 7; n++) {
        const k = `layoutSlot${n}`
        // A combo's items hold no widgets, so its block ends at the first </widget>.
        const block = new RegExp(`<widget class="QComboBox"\\s+name="kcfg_${k}"[\\s\\S]*?</widget>`).exec(ui)?.[0]
        assert.ok(block, `kcfg_${k} combo`)
        const itemsText = [...block.matchAll(/<item>\s*<property name="text">\s*<string>([^<]*)<\/string>/g)]
            .map((m) => unescapeXml(m[1]))
        assert.deepEqual(itemsText, n === 1 ? cardNames : [...cardNames, 'None'], `kcfg_${k} items`)
        // Not editable, so KConfigDialogManager stores the index (an editable combo would store its text).
        assert.doesNotMatch(block, /<property name="editable">\s*<bool>true/, `kcfg_${k} is not editable`)
        const idx = Number(/<property name="currentIndex">\s*<number>(\d+)<\/number>/.exec(block)?.[1])
        assert.equal(idx, Number(entries[k].def), `kcfg_${k} currentIndex is the main.xml default`)
        const body = new RegExp(`name="${k}"[\\s\\S]*?</entry>`).exec(xml)[0]
        assert.equal(entries[k].type, 'Int', `${k} type`)
        assert.equal(Number(/<min>(-?\d+)<\/min>/.exec(body)?.[1]), 0, `${k} min`)
        assert.equal(Number(/<max>(-?\d+)<\/max>/.exec(body)?.[1]), itemsText.length - 1, `${k} max is the last item`)
        assert.equal(prop(widgetBlock(`label_${k}`), 'text'), `${ordinals[n - 1]} card`, `label_${k} text`)
    }
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((n) => entries[`layoutSlot${n}`].def), ['0', '1', '2', '7', '7', '7', '7'])
})

test('the Snap Assist scope is a drop-down of the four scopes, the minimized option a check box', () => {
    const block = new RegExp('<widget class="QComboBox"\\s+name="kcfg_snapAssistScope"[\\s\\S]*?</widget>').exec(ui)?.[0]
    assert.ok(block, 'kcfg_snapAssistScope combo')
    const items = [...block.matchAll(/<item>\s*<property name="text">\s*<string>([^<]*)<\/string>/g)].map((m) => unescapeXml(m[1]))
    assert.deepEqual(items, ['This desktop on this screen', 'All desktops on this screen',
        'This desktop on every screen', 'Everything'])
    assert.doesNotMatch(block, /<property name="editable">\s*<bool>true/, 'not editable')
    assert.equal(Number(/<property name="currentIndex">\s*<number>(\d+)<\/number>/.exec(block)?.[1]), 0)
    assert.equal(entries.snapAssistScope.type, 'Int')
    assert.equal(entries.snapAssistScope.def, '0')
    const body = /name="snapAssistScope"[\s\S]*?<\/entry>/.exec(xml)[0]
    assert.equal(Number(/<min>(-?\d+)<\/min>/.exec(body)?.[1]), 0)
    assert.equal(Number(/<max>(-?\d+)<\/max>/.exec(body)?.[1]), 3)
    assert.equal(prop(widgetBlock('label_snapAssistScope'), 'text'), 'Windows offered:')
    assert.equal(entries.snapAssistMinimized.type, 'Bool')
    assert.equal(entries.snapAssistMinimized.def, 'false')
    assert.equal(prop(widgetBlock('kcfg_snapAssistMinimized'), 'text'), 'Include minimized windows')
    const at = (n) => ui.indexOf(`name="${n}"`)
    assert.ok(at('kcfg_snapAssist') < at('kcfg_snapAssistScope') && at('kcfg_snapAssistScope') < at('kcfg_snapAssistMinimized')
        && at('kcfg_snapAssistMinimized') < at('debugGroup'), 'both sit in the Snap Assist group, after its check box')
})

test('the swap offer is part of Snap Assist, with no setting of its own', () => {
    assert.equal(entries.swapOffer, undefined, 'no swapOffer entry')
    assert.doesNotMatch(ui, /swapOffer/, 'no check box')
    assert.doesNotMatch(qml, /swapOffer/, 'not read by the script')
})

test('snap groups: a check box in the Snapping group, after Snap Assist', () => {
    assert.equal(entries.snapGroups?.type, 'Bool')
    assert.equal(entries.snapGroups.def, 'false')
    const box = widgetBlock('kcfg_snapGroups')
    assert.ok(box, 'kcfg_snapGroups')
    assert.match(box, /^<widget class="QCheckBox"/)
    assert.equal(prop(box, 'text'), 'Bring up snapped windows together')
    assert.equal(prop(box, 'toolTip'), '<table width="300"><tr><td>When you bring up a snapped window (a click, ' +
        'its taskbar entry or Alt+Tab), the windows snapped beside it on that screen come up behind it. ' +
        'Only the window you picked gets the focus.</td></tr></table>')
    assert.equal(prop(widgetBlock('snapGroupsGroup'), 'title'), 'Snapping')
    const at = (n) => ui.indexOf(`name="${n}"`)
    assert.ok(at('kcfg_snapAssistMinimized') < at('snapGroupsGroup') && at('snapGroupsGroup') < at('kcfg_snapGroups')
        && at('kcfg_snapGroups') < at('debugGroup'), 'after the Snap Assist group, before Troubleshooting')
    assert.match(qml, /readonly property bool snapGroups: readSetting\("snapGroups", false\)/)
    assert.match(guide, /Bring up snapped windows together/)
})

test('auto swap: a check box in the Snapping group, after snap groups, off by default, never greyed out', () => {
    assert.equal(entries.autoSwap?.type, 'Bool')
    assert.equal(entries.autoSwap.def, 'false')
    const box = widgetBlock('kcfg_autoSwap')
    assert.ok(box, 'kcfg_autoSwap')
    assert.match(box, /^<widget class="QCheckBox"/)
    assert.equal(prop(box, 'text'), 'Auto swap windows snapped into the same zone')
    assert.doesNotMatch(box, /name="enabled"/, 'works with Snap Assist off')
    assert.doesNotMatch(ui, /<receiver>kcfg_autoSwap<\/receiver>/, 'not tied to Snap Assist')
    const at = (n) => ui.indexOf(`name="${n}"`)
    assert.ok(at('snapGroupsGroup') < at('kcfg_snapGroups') && at('kcfg_snapGroups') < at('kcfg_autoSwap')
        && at('kcfg_autoSwap') < at('debugGroup'), 'in the Snapping group, under snap groups')
    assert.match(qml, /readonly property bool autoSwap: readSetting\("autoSwap", false\)/)
    assert.match(guide, /Auto swap windows snapped into the same zone/)
})

test('remembering snap groups is a sub-option, off by default, greyed out while snap groups is off', () => {
    assert.equal(entries.snapGroupsRemember?.type, 'Bool')
    assert.equal(entries.snapGroupsRemember.def, 'false')
    assert.match(widgetBlock('kcfg_snapGroupsRemember'), /<property name="enabled"><bool>false<\/bool>/)
    assert.match(ui, /<sender>kcfg_snapGroups<\/sender>\s*<signal>toggled\(bool\)<\/signal>\s*<receiver>kcfg_snapGroupsRemember<\/receiver>\s*<slot>setEnabled\(bool\)<\/slot>/)
    assert.match(qml, /readonly property bool snapGroupsRemember: readSetting\("snapGroupsRemember", false\)/)
})

test('auto swap fit check: under auto swap, off by default, greyed out while auto swap is off', () => {
    assert.equal(entries.autoSwapFitCheck?.type, 'Bool')
    assert.equal(entries.autoSwapFitCheck.def, 'false')
    const box = widgetBlock('kcfg_autoSwapFitCheck')
    assert.ok(box, 'kcfg_autoSwapFitCheck')
    assert.match(box, /^<widget class="QCheckBox"/)
    assert.equal(prop(box, 'text'), "Don't swap a window into a zone too small for it")
    assert.match(box, /<property name="enabled"><bool>false<\/bool><\/property>/, 'saved disabled, like its default')
    assert.match(ui, /<sender>kcfg_autoSwap<\/sender>\s*<signal>toggled\(bool\)<\/signal>\s*<receiver>kcfg_autoSwapFitCheck<\/receiver>\s*<slot>setEnabled\(bool\)<\/slot>/,
        'follows auto swap')
    assert.doesNotMatch(ui, /<sender>kcfg_sizeAwareZones<\/sender>/, 'size-aware zones greys nothing out')
    const at = (n) => ui.indexOf(`name="${n}"`)
    assert.ok(at('kcfg_autoSwap') < at('autoSwapFitLayout') && at('autoSwapFitLayout') < at('kcfg_autoSwapFitCheck')
        && at('kcfg_autoSwapFitCheck') < at('debugGroup'), 'indented right under auto swap')
    assert.match(qml, /readonly property bool autoSwapFitCheck: readSetting\("autoSwapFitCheck", false\)/)
    assert.match(guide, /Don't swap a window into a zone too small for it/)
})

test('size-aware zones: the first check box of the Snapping group, off by default, never greyed out', () => {
    assert.equal(entries.sizeAwareZones?.type, 'Bool')
    assert.equal(entries.sizeAwareZones.def, 'false')
    const box = widgetBlock('kcfg_sizeAwareZones')
    assert.ok(box, 'kcfg_sizeAwareZones')
    assert.match(box, /^<widget class="QCheckBox"/)
    assert.equal(prop(box, 'text'), 'Dim the zones a window is too big for')
    assert.doesNotMatch(box, /name="enabled"/, 'on its own')
    assert.doesNotMatch(ui, /<receiver>kcfg_sizeAwareZones<\/receiver>/, 'tied to nothing')
    const at = (n) => ui.indexOf(`name="${n}"`)
    assert.ok(at('snapGroupsGroup') < at('kcfg_sizeAwareZones') && at('kcfg_sizeAwareZones') < at('kcfg_snapGroups'),
        'first in the Snapping group')
    assert.match(qml, /readonly property bool sizeAwareZones: readSetting\("sizeAwareZones", false\)/)
    assert.match(guide, /Dim the zones a window is too big for/)
})

test('the Meta+T card: a check box under the 7th card, off by default', () => {
    assert.equal(entries.customCard?.type, 'Bool')
    assert.equal(entries.customCard.def, 'false')
    const box = widgetBlock('kcfg_customCard')
    assert.match(box, /^<widget class="QCheckBox"/)
    assert.equal(prop(box, 'text'), 'Show your Meta+T layout (no Snap Assist on this card)')
    assert.match(prop(box, 'toolTip'), />Adds your KDE tiling layout to the popup\. Press Meta\+T to edit it\. Snap Assist, auto swap and snap groups only work with the other cards\.</)
    const at = (n) => ui.indexOf(`name="${n}"`)
    assert.ok(at('kcfg_layoutSlot7') < at('kcfg_customCard') && at('kcfg_customCard') < at('popupGroup'))
    assert.match(guide, /Show your Meta\+T layout/)
})

test('the card position rows come in order, after the explanation, and the card check boxes are gone', () => {
    const at = (name) => ui.indexOf(`name="${name}"`)
    const slots = [1, 2, 3, 4, 5, 6, 7].map((n) => at(`kcfg_layoutSlot${n}`))
    slots.forEach((p, i) => assert.ok(p > 0 && (i === 0 || p > slots[i - 1]), `kcfg_layoutSlot${i + 1} in order`))
    assert.ok(at('cardsNote') < slots[0], 'the explanation comes before the drop-downs')
    assert.doesNotMatch(ui, /kcfg_layout(?!Slot)\w+/, 'no card check box left')
    assert.equal(prop(widgetBlock('cardsNote'), 'text'), 'The popup shows these cards from left to right, in this ' +
        'order (top to bottom). Choose None to leave a position empty; the cards close up. A card chosen twice is shown once.')
})

test('the popup\'s own check box: first on the page, on by default, greying out its three groups while off', () => {
    assert.equal(entries.showPopup?.type, 'Bool')
    assert.equal(entries.showPopup.def, 'true')
    const box = widgetBlock('kcfg_showPopup')
    assert.ok(box, 'kcfg_showPopup')
    assert.match(box, /^<widget class="QCheckBox"/)
    assert.equal(prop(box, 'text'), 'Show the popup when you drag a window to the top of the screen')
    // Saved ticked with the groups enabled, like its default: the form's
    // connections only fire when the stored value differs.
    assert.match(box, /<property name="checked"><bool>true<\/bool><\/property>/)
    for (const group of ['cardsGroup', 'popupGroup', 'overlayGroup']) {
        assert.match(ui, new RegExp('<sender>kcfg_showPopup</sender>\\s*<signal>toggled\\(bool\\)</signal>\\s*' +
            `<receiver>${group}</receiver>\\s*<slot>setEnabled\\(bool\\)</slot>`), `${group} follows it`)
    }
    assert.equal([...ui.matchAll(/<sender>kcfg_showPopup<\/sender>/g)].length, 3, 'and nothing else does')
    const at = (n) => ui.indexOf(`name="${n}"`)
    // One row with the note, or the form grows too tall (config_ui_load.py).
    assert.ok(at('topRow') < at('kcfg_showPopup') && at('kcfg_showPopup') < at('noteLabel')
        && at('noteLabel') < at('cardsGroup'), 'above the groups')
    assert.match(qml, /readonly property bool showPopup: readSetting\("showPopup", true\)/)
    assert.match(guide, /Show the popup when you drag a window to the top of the screen/)
})

test('the note at the top of the page says when changes apply, in plain words', () => {
    const block = widgetBlock('noteLabel')
    assert.ok(block, 'noteLabel')
    assert.equal(prop(block, 'text'), 'Changes take effect at your next login.')
    assert.doesNotMatch(block, /Qt::RichText/, 'plain text')
})

test('the user guide gives the reconfigure command for applying changes right away', () => {
    const settings = guide.slice(guide.indexOf('## Settings'), guide.indexOf('### Layout cards'))
    assert.match(settings, /next login/)
    assert.match(settings, /qdbus6 org\.kde\.KWin \/KWin reconfigure/)
    assert.match(settings, /qdbus-qt6/)
})

test('the description fits the KWin Scripts row', () => {
    // A long description squeezes the row's About and Configure buttons into the overflow menu.
    const d = JSON.parse(read('metadata.json')).KPlugin.Description
    assert.ok(d.length > 0 && d.length <= 60, `${d.length} characters`)
})

test('the card legend is gone: no picture or name labels, no inline images', () => {
    assert.doesNotMatch(ui, /cardPicture_|cardName_/, 'no legend widgets')
    assert.doesNotMatch(ui, /data:image/, 'no inline images')
})
