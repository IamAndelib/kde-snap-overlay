// install.sh and the edge-tiling highlight file: placed on install, removed on uninstall,
// a foreign file never overwritten or deleted. Runs the real script in a temporary HOME
// with stubbed KDE tools; never touches the real home.
import {
    mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync,
    symlinkSync, lstatSync, readlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

// KSO_ROOT=/path/to/copy: test another checkout (mutation checks).
const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const SRC = readFileSync(ROOT + '/contents/outline/outline.qml')

// A temporary HOME with stubbed KDE tools, removed when the test ends (pass or fail).
// XDG_DATA_HOME is unset unless `xdg` is given, so the default exercises install.sh's
// $HOME/.local/share fallback.
function env(t, { xdg = false } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'kso-install-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bin = join(dir, 'bin')
    const home = join(dir, 'home')
    const data = xdg ? join(dir, 'xdg-data') : join(home, '.local', 'share')
    mkdirSync(bin)
    mkdirSync(home)
    const log = join(dir, 'kwrite.log')
    writeFileSync(join(bin, 'kpackagetool6'), '#!/bin/sh\nexit 0\n')
    writeFileSync(join(bin, 'qdbus6'), '#!/bin/sh\nexit 0\n')
    writeFileSync(join(bin, 'kwriteconfig6'), `#!/bin/sh\necho "$@" >> '${log}'\nexit 0\n`)
    for (const t of ['kpackagetool6', 'qdbus6', 'kwriteconfig6']) chmodSync(join(bin, t), 0o755)
    const target = join(data, 'kwin', 'outline', 'plasma', 'outline.qml')
    const vars = { PATH: bin + ':/usr/bin:/bin', HOME: home }
    if (xdg) vars.XDG_DATA_HOME = data
    const run = (cmd) => spawnSync('bash', [ROOT + '/install.sh', cmd], { encoding: 'utf8', env: vars })
    const seed = (content) => {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, content)
    }
    // A symlink at the target, pointing at `to` (which may not exist).
    const link = (to) => {
        mkdirSync(dirname(target), { recursive: true })
        symlinkSync(to, target)
    }
    const kwrite = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    return { dir, home, data, target, run, seed, link, log, kwrite }
}

const ENABLE = /--group Plugins --key kde-snap-overlayEnabled true/

test('install places our outline', (t) => {
    const e = env(t)
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(readFileSync(e.target).equals(SRC), 'byte-identical to contents/outline/outline.qml')
    assert.match(r.stdout, /next login/)
})

test('install creates the folder', (t) => {
    const e = env(t)
    assert.ok(!existsSync(join(e.target, '..')))
    assert.equal(e.run('install').status, 0)
    assert.ok(existsSync(e.target))
})

test('install honours XDG_DATA_HOME', (t) => {
    const e = env(t, { xdg: true })
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(readFileSync(e.target).equals(SRC), 'placed under $XDG_DATA_HOME')
    assert.ok(!existsSync(join(e.home, '.local', 'share', 'kwin')), 'nothing under ~/.local/share')
    assert.equal(e.run('uninstall').status, 0)
    assert.ok(!existsSync(e.target), 'uninstall removes it from $XDG_DATA_HOME')
})

test('install replaces an older copy of ours', (t) => {
    const e = env(t)
    e.seed('// kde-snap-overlay outline: old version\nimport QtQuick\n')
    assert.equal(e.run('install').status, 0)
    assert.ok(readFileSync(e.target).equals(SRC))
})

test('install leaves a foreign outline alone', (t) => {
    const e = env(t)
    const foreign = '// somebody else\nimport QtQuick\n'
    e.seed(foreign)
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(e.target, 'utf8'), foreign)
    assert.match(r.stdout, /outline\.qml/)
    assert.match(r.stdout, /not (ours|ours,|touching|touched|overwrit)/i)
})

// Our copy is only ever a regular file, so any symlink at the target is foreign, even
// one to a file carrying our marker (a dotfiles copy, the repo's own file).
test('install leaves a symlink to a marked file and its target alone', (t) => {
    const e = env(t)
    const elsewhere = join(e.dir, 'dotfiles-outline.qml')
    const content = '// kde-snap-overlay outline: a dotfiles copy\nimport QtQuick\n'
    writeFileSync(elsewhere, content)
    e.link(elsewhere)
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(lstatSync(e.target).isSymbolicLink(), 'still a symlink')
    assert.equal(readlinkSync(e.target), elsewhere)
    assert.equal(readFileSync(elsewhere, 'utf8'), content, 'nothing written through the link')
    assert.match(r.stdout, /not ours/)
    assert.match(e.kwrite(), ENABLE)
})

test('uninstall keeps a symlink to a marked file', (t) => {
    const e = env(t)
    const elsewhere = join(e.dir, 'dotfiles-outline.qml')
    writeFileSync(elsewhere, '// kde-snap-overlay outline: a dotfiles copy\n')
    e.link(elsewhere)
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(lstatSync(e.target).isSymbolicLink(), 'the symlink is kept')
    assert.ok(existsSync(elsewhere))
    assert.match(r.stdout, /not ours/)
})

test('install leaves a dangling symlink alone and still enables the script', (t) => {
    const e = env(t)
    const nowhere = join(e.dir, 'missing', 'outline.qml')
    e.link(nowhere)
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(lstatSync(e.target).isSymbolicLink(), 'still a symlink')
    assert.equal(readlinkSync(e.target), nowhere)
    assert.ok(!existsSync(nowhere), 'nothing written through the link')
    assert.match(r.stdout, /not ours/, 'reported as foreign, not attempted')
    assert.match(e.kwrite(), ENABLE)
})

test('a failing highlight step warns and the script is still enabled', (t) => {
    const e = env(t)
    // A file where the folder should be: mkdir -p fails.
    mkdirSync(join(e.data, 'kwin'), { recursive: true })
    writeFileSync(join(e.data, 'kwin', 'outline'), 'not a folder\n')
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /highlight/i)
    assert.match(e.kwrite(), ENABLE)
    assert.match(r.stdout, /Done!/)
})

test('uninstall removes ours', (t) => {
    const e = env(t)
    e.seed(SRC)
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!existsSync(e.target))
    assert.match(r.stdout, /next login/)
})

test('uninstall keeps a foreign outline', (t) => {
    const e = env(t)
    const foreign = '// somebody else\nimport QtQuick\n'
    e.seed(foreign)
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(e.target, 'utf8'), foreign)
})

test('uninstall without an outline succeeds', (t) => {
    const e = env(t)
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!existsSync(e.target))
})

test('install never writes the Outline key', (t) => {
    const e = env(t)
    e.run('install')
    e.run('uninstall')
    const log = e.kwrite()
    assert.ok(log.length > 0, 'the stub saw the Plugins key')
    assert.ok(!/Outline/i.test(log), log)
})
