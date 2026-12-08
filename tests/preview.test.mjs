// dev/preview.sh --restore and the edge-tiling highlight file: the release ships it, so
// restoring the release places the release's copy, and a foreign file is never
// overwritten. Runs the real script in a temporary HOME with stubbed KDE tools; never
// touches the real home.
import {
    mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync,
    copyFileSync, symlinkSync, lstatSync, readlinkSync,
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

// A temporary repo holding preview.sh and a release artifact, a stubbed kpackagetool6
// whose --show points at a package folder, and a temporary HOME.
function env(t, { withOutline = true } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'kso-preview-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bin = join(dir, 'bin')
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const pkg = join(home, '.local', 'share', 'kwin', 'scripts', 'kde-snap-overlay')
    mkdirSync(bin)
    mkdirSync(join(repo, 'dev'), { recursive: true })
    copyFileSync(ROOT + '/dev/preview.sh', join(repo, 'dev', 'preview.sh'))
    writeFileSync(join(repo, 'kde-snap-overlay-9.9.9.kwinscript'), 'stub artifact\n')
    // The package as kpackagetool6 would leave it after installing the artifact.
    mkdirSync(join(pkg, 'contents', 'outline'), { recursive: true })
    writeFileSync(join(pkg, 'metadata.json'), '{ "KPlugin": {\n    "Version": "9.9.9"\n} }\n')
    if (withOutline) writeFileSync(join(pkg, 'contents', 'outline', 'outline.qml'), SRC)
    writeFileSync(join(bin, 'kpackagetool6'), `#!/bin/sh
case "$*" in
    *--show*) echo "  Path       : ${pkg}/" ;;
esac
exit 0
`)
    writeFileSync(join(bin, 'qdbus6'), '#!/bin/sh\nexit 0\n')
    writeFileSync(join(bin, 'kwriteconfig6'), '#!/bin/sh\nexit 0\n')
    for (const t of ['kpackagetool6', 'qdbus6', 'kwriteconfig6']) chmodSync(join(bin, t), 0o755)
    const target = join(home, '.local', 'share', 'kwin', 'outline', 'plasma', 'outline.qml')
    const vars = { PATH: bin + ':/usr/bin:/bin', HOME: home, KSO_ALLOW_CONTAINER: '1' }
    const run = () => spawnSync('bash', [join(repo, 'dev', 'preview.sh'), '--restore'],
        { encoding: 'utf8', env: vars })
    const seed = (content) => {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, content)
    }
    return { dir, target, run, seed }
}

test('restore places the release highlight', (t) => {
    const e = env(t)
    const r = e.run()
    assert.equal(r.status, 0, r.stderr)
    assert.ok(readFileSync(e.target).equals(SRC), "byte-identical to the package's outline.qml")
    assert.match(r.stdout, /Installed: 9\.9\.9/)
})

test('restore replaces an older copy of ours', (t) => {
    const e = env(t)
    e.seed('// kde-snap-overlay outline: old version\nimport QtQuick\n')
    const r = e.run()
    assert.equal(r.status, 0, r.stderr)
    assert.ok(readFileSync(e.target).equals(SRC))
})

test('restore leaves a foreign outline alone', (t) => {
    const e = env(t)
    const foreign = '// somebody else\nimport QtQuick\n'
    e.seed(foreign)
    const r = e.run()
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(e.target, 'utf8'), foreign)
    assert.match(r.stdout, /not ours/)
})

test('restore leaves a symlink to a marked file and its target alone', (t) => {
    const e = env(t)
    const elsewhere = join(e.dir, 'dotfiles-outline.qml')
    const content = '// kde-snap-overlay outline: a dotfiles copy\nimport QtQuick\n'
    writeFileSync(elsewhere, content)
    mkdirSync(dirname(e.target), { recursive: true })
    symlinkSync(elsewhere, e.target)
    const r = e.run()
    assert.equal(r.status, 0, r.stderr)
    assert.ok(lstatSync(e.target).isSymbolicLink(), 'still a symlink')
    assert.equal(readlinkSync(e.target), elsewhere)
    assert.equal(readFileSync(elsewhere, 'utf8'), content, 'nothing written through the link')
    assert.match(r.stdout, /not ours/)
})

test('restore warns and completes when the package has no highlight', (t) => {
    const e = env(t, { withOutline: false })
    const r = e.run()
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!existsSync(e.target))
    assert.match(r.stderr, /highlight/i)
    assert.match(r.stdout, /Installed: 9\.9\.9/)
})
