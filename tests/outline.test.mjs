// contents/outline/outline.qml replaces KWin's edge/corner tiling highlight.
// KWin loads it from ~/.local/share/kwin/outline/plasma/; it draws with
// Frame.qml from the installed package, or KWin's own frame when that is gone.
// Neither can import main.js: these tests pin the look to main.js's constants
// and the behaviour to KWin's own default. Text checks only, no QML engine.
//
// KSO_ROOT=/path/to/copy runs the suite against another checkout.
import { readFileSync, existsSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const read = (p) => readFileSync(ROOT + '/' + p, 'utf8')

const qml = read('contents/outline/outline.qml')
const frame = read('contents/outline/Frame.qml')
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
        'import org.kde.ksvg as KSvg',
        'import org.kde.kirigami as Kirigami',
    ])
})

test('Frame.qml imports only QtQuick and Kirigami', () => {
    const imports = frame.split('\n').filter((l) => /^import\s/.test(l)).map((l) => l.trim())
    assert.deepEqual(imports, ['import QtQuick', 'import org.kde.kirigami as Kirigami'])
})

test("the outline loads our look from the installed package, KWin's frame without it", () => {
    const src = /source: Qt\.resolvedUrl\("([^"]+)"\)/.exec(qml)
    assert.ok(src, 'a Loader source relative to the outline file')
    // install.sh and kpackagetool both put the package in the same data dir.
    const id = JSON.parse(read('metadata.json')).KPlugin.Id
    assert.equal(posix.resolve('/data/kwin/outline/plasma/', src[1]),
        '/data/kwin/scripts/' + id + '/contents/outline/Frame.qml')
    assert.ok(existsSync(ROOT + '/contents/outline/Frame.qml'), 'the package ships Frame.qml')
    assert.match(qml, /id: ourLook\b/)
    assert.match(qml, /active: ourLook\.status === Loader\.Error\b/, 'the fallback only when ours fails')
    assert.match(qml, /sourceComponent: KSvg\.FrameSvgItem \{/)
    assert.match(qml, /imagePath: "widgets\/translucentbackground"/, "KWin's own frame")
    assert.match(qml, /enabledBorders: \{/, "KWin's border logic")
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

test('with our look the outline window counts as a popup in KWin, without a popup grab', () => {
    // KWin's Dim Inactive skips popups only; the zone overlay is one
    // (Qt.Popup), so the highlight must be one too or it reads darker beside
    // it (s_edge_highlight_dim_inactive in tests/kwin is the real guard). Qt.ToolTip carries the popup bits
    // (InternalWindow::isPopupWindow) but no grab (hasPopupGrab) and stays out
    // of Qt's own popup list (type() is ToolTip, not Popup).
    // KWin's own look (the fallback) keeps KWin's flags, so it dims as KWin's does.
    const flags = qml.match(/^\s*flags:\s*([^\n]+\n[^\n]*)$/m)
    assert.ok(flags, 'a flags binding')
    assert.equal(flags[1].replace(/\s+/g, ' ').trim(),
        'Qt.BypassWindowManagerHint | Qt.FramelessWindowHint | (ourLook.status === Loader.Ready ? Qt.ToolTip : 0)')
})

test('Frame.qml draws our zone look', () => {
    assert.match(frame, /^Rectangle \{/m)
    assert.match(frame, /radius: 12\b/)
    assert.match(frame, /border\.width: 2\b/)
    // Each alpha against its own main.js constant, so swapping them is caught.
    const alpha = (prop) => {
        const m = new RegExp('(?:^|\\s)' + prop.replace('.', '\\.') +
            ': Qt\\.alpha\\(Kirigami\\.Theme\\.highlightColor, ([0-9.]+)\\)', 'm').exec(frame)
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
    assert.ok(notice.includes('contents/outline/Frame.qml'), 'NOTICE names Frame.qml as ours')
})

test('package.sh and install.sh ship the whole contents directory', () => {
    assert.match(read('package.sh'), /cp -r "\$SCRIPT_DIR\/contents" "\$STAGE_DIR\/"/)
    assert.match(read('package.sh'), /zip [^\n]*metadata\.json LICENSE NOTICE contents/)
    assert.match(read('install.sh'), /cp -r [^\n]*"\$SCRIPT_DIR\/contents" "\$STAGE_DIR\/"/)
})
