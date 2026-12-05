// install.sh and the edge-tiling highlight file: placed on install, removed on uninstall,
// a foreign file never overwritten or deleted. Runs the real script in a temporary HOME
// with stubbed KDE tools; never touches the real home.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

// KSO_ROOT=/path/to/copy: test another checkout (mutation checks).
const ROOT = process.env.KSO_ROOT || fileURLToPath(new URL('..', import.meta.url))
const SRC = readFileSync(ROOT + '/contents/outline/outline.qml')

function env() {
    const dir = mkdtempSync(join(tmpdir(), 'kso-install-'))
    const bin = join(dir, 'bin')
    const home = join(dir, 'home')
    const data = join(home, '.local', 'share')
    mkdirSync(bin)
    mkdirSync(home)
    const log = join(dir, 'kwrite.log')
    writeFileSync(join(bin, 'kpackagetool6'), '#!/bin/sh\nexit 0\n')
    writeFileSync(join(bin, 'qdbus6'), '#!/bin/sh\nexit 0\n')
    writeFileSync(join(bin, 'kwriteconfig6'), `#!/bin/sh\necho "$@" >> '${log}'\nexit 0\n`)
    for (const t of ['kpackagetool6', 'qdbus6', 'kwriteconfig6']) chmodSync(join(bin, t), 0o755)
    const target = join(data, 'kwin', 'outline', 'plasma', 'outline.qml')
    const run = (cmd) => spawnSync('bash', [ROOT + '/install.sh', cmd], {
        encoding: 'utf8',
        env: { PATH: bin + ':/usr/bin:/bin', HOME: home, XDG_DATA_HOME: data },
    })
    const seed = (content) => {
        mkdirSync(join(data, 'kwin', 'outline', 'plasma'), { recursive: true })
        writeFileSync(target, content)
    }
    return { dir, target, run, seed, log, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('install places our outline', () => {
    const e = env()
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(readFileSync(e.target).equals(SRC), 'byte-identical to contents/outline/outline.qml')
    assert.match(r.stdout, /next login/)
    e.done()
})

test('install creates the folder', () => {
    const e = env()
    assert.ok(!existsSync(join(e.target, '..')))
    assert.equal(e.run('install').status, 0)
    assert.ok(existsSync(e.target))
    e.done()
})

test('install replaces an older copy of ours', () => {
    const e = env()
    e.seed('// kde-snap-overlay outline: old version\nimport QtQuick\n')
    assert.equal(e.run('install').status, 0)
    assert.ok(readFileSync(e.target).equals(SRC))
    e.done()
})

test('install leaves a foreign outline alone', () => {
    const e = env()
    const foreign = '// somebody else\nimport QtQuick\n'
    e.seed(foreign)
    const r = e.run('install')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(e.target, 'utf8'), foreign)
    assert.match(r.stdout, /outline\.qml/)
    assert.match(r.stdout, /not (ours|ours,|touching|touched|overwrit)/i)
    e.done()
})

test('uninstall removes ours', () => {
    const e = env()
    e.seed(SRC)
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!existsSync(e.target))
    assert.match(r.stdout, /next login/)
    e.done()
})

test('uninstall keeps a foreign outline', () => {
    const e = env()
    const foreign = '// somebody else\nimport QtQuick\n'
    e.seed(foreign)
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(e.target, 'utf8'), foreign)
    e.done()
})

test('uninstall without an outline succeeds', () => {
    const e = env()
    const r = e.run('uninstall')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!existsSync(e.target))
    e.done()
})

test('install never writes the Outline key', () => {
    const e = env()
    e.run('install')
    e.run('uninstall')
    const log = existsSync(e.log) ? readFileSync(e.log, 'utf8') : ''
    assert.ok(log.length > 0, 'the stub saw the Plugins key')
    assert.ok(!/Outline/i.test(log), log)
    e.done()
})
