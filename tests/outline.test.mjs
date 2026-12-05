// contents/outline/outline.qml replaces KWin's edge/corner tiling highlight.
// KWin loads it from ~/.local/share/kwin/outline/plasma/, so it cannot import
// main.js: these tests pin its look to main.js's constants and its behaviour
// to KWin's own default. Text checks only, no QML engine.
//
// KSO_ROOT=/path/to/copy runs the suite against another checkout.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const read = (p) => readFileSync(ROOT + '/' + p, 'utf8')

const qml = read('contents/outline/outline.qml')
const notice = read('NOTICE')
const logic = read('contents/code/main.js')

const constant = (name) => {
    const m = new RegExp('var ' + name + ' = ([0-9.]+);').exec(logic)
    assert.ok(m, name + ' not found in main.js')
    return Number(m[1])
}

test('the outline carries the marker on its first comment line', () => {
    const first = qml.split('\n').find((l) => l.trim() !== '')
    assert.match(first, /^\s*(\/\/|\/\*)/, 'the file starts with a comment')
    assert.ok(first.includes('kde-snap-overlay outline'), 'marker on the first comment line')
})

test("the outline imports only what KWin's own outline needs", () => {
    const imports = qml.split('\n').filter((l) => /^import\s/.test(l)).map((l) => l.trim())
    assert.deepEqual(imports, [
        'import QtQuick',
        'import QtQuick.Window as QuickWindow',
        'import org.kde.kwin',
        'import org.kde.kirigami as Kirigami',
    ])
})

test("the outline keeps KWin's behaviour", () => {
    for (const s of [
        'outline.unifiedGeometry', 'outline.visualParentGeometry', 'outline.geometry',
        'visible: outline.active',
        'onUnifiedGeometryChanged', 'Kirigami.Units.longDuration',
        'QuickWindow.Window', 'function setGeometry(geometry)',
    ]) assert.ok(qml.includes(s), 'missing ' + s)
    assert.equal(qml.split('Easing.InOutCubic').length - 1, 4, 'one InOutCubic per x/y/width/height')
    for (const p of ['x', 'y', 'width', 'height']) {
        assert.match(qml, new RegExp('Behavior on ' + p + ' \\{'), 'Behavior on ' + p)
    }
})

test('the outline window counts as a popup in KWin, without a popup grab', () => {
    // KWin's Dim Inactive skips popups only; the zone overlay is one
    // (Qt.Popup), so the highlight must be one too or it reads darker beside
    // it (s_edge_highlight_dim_inactive in tests/kwin is the real guard). Qt.ToolTip carries the popup bits
    // (InternalWindow::isPopupWindow) but no grab (hasPopupGrab) and stays out
    // of Qt's own popup list (type() is ToolTip, not Popup).
    const flags = qml.match(/^\s*flags:\s*(.+)$/m)
    assert.ok(flags, 'a flags line')
    const set = flags[1].split('|').map((f) => f.trim())
    assert.deepEqual(set.sort(), ['Qt.BypassWindowManagerHint', 'Qt.FramelessWindowHint', 'Qt.ToolTip'])
})

test('the outline draws our zone look', () => {
    assert.match(qml, /Rectangle \{/)
    assert.match(qml, /radius: 12\b/)
    assert.match(qml, /border\.width: 2\b/)
    assert.ok(!/FrameSvgItem|KSvg/.test(qml), 'no SVG frame')
    // Each alpha against its own main.js constant, so swapping them is caught.
    const alpha = (prop) => {
        const m = new RegExp('(?:^|\\s)' + prop.replace('.', '\\.') +
            ': Qt\\.alpha\\(Kirigami\\.Theme\\.highlightColor, ([0-9.]+)\\)', 'm').exec(qml)
        assert.ok(m, prop + ' is the highlight colour at an alpha')
        return Number(m[1])
    }
    assert.equal(alpha('color'), constant('OVERLAY_FILL_ALPHA'), 'fill alpha')
    assert.equal(alpha('border.color'), constant('OVERLAY_BORDER_ALPHA'), 'border alpha')
    assert.equal(constant('OVERLAY_FILL_ALPHA'), 0.5)
    assert.equal(constant('OVERLAY_BORDER_ALPHA'), 0.85)
})

test("ColorHelper's overlay defaults equal main.js's constants", () => {
    // main.qml sets them from main.js; the defaults match so a reused ColorHelper can't diverge.
    const helper = read('contents/ui/components/ColorHelper.qml')
    const prop = (name) => Number(new RegExp('property real ' + name + ': ([0-9.]+)').exec(helper)?.[1])
    assert.equal(prop('fillAlpha'), constant('OVERLAY_FILL_ALPHA'))
    assert.equal(prop('borderAlpha'), constant('OVERLAY_BORDER_ALPHA'))
})

test("the outline keeps KWin's licence", () => {
    assert.ok(qml.includes('SPDX-License-Identifier: GPL-2.0-only OR GPL-3.0-only OR LicenseRef-KDE-Accepted-GPL'))
    assert.ok(qml.includes('SPDX-FileCopyrightText: 2014 Martin Gräßlin <mgraesslin@kde.org>'))
    assert.ok(qml.includes('SPDX-FileCopyrightText: 2017 Kai Uwe Broulik <kde@privat.broulik.de>'))
    assert.ok(notice.includes('contents/outline/outline.qml'), 'NOTICE lists the file')
})

test('package.sh and install.sh ship the whole contents directory', () => {
    assert.match(read('package.sh'), /cp -r "\$SCRIPT_DIR\/contents" "\$STAGE_DIR\/"/)
    assert.match(read('package.sh'), /zip [^\n]*metadata\.json LICENSE NOTICE contents/)
    assert.match(read('install.sh'), /cp -r [^\n]*"\$SCRIPT_DIR\/contents" "\$STAGE_DIR\/"/)
})
