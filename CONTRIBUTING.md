# Contributing

Thanks for helping. Start with [docs/architecture.md](docs/architecture.md) (how the script is put together and the behaviour it promises) and [docs/kwin-notes.md](docs/kwin-notes.md) (the KWin internals it depends on). Anything about KWin's behaviour should be checked in KWin's source, for the Plasma version you target, rather than assumed: `https://raw.githubusercontent.com/KDE/kwin/Plasma/6.8/src/...`.

## Set up

Development happens in a Fedora 45 distrobox (or toolbox), so your host only ever gets the script itself. Fedora 45 ships Plasma 6.8, which the real-KWin tests run against.

```sh
distrobox create --name dev --image registry.fedoraproject.org/fedora-toolbox:45
distrobox enter dev -- ./dev/setup-container.sh
```

`setup-container.sh` installs Node 22, the packaging, lint and type-check tools, and everything `tests/kwin` needs; lint and type-check tools go into `/opt/kso-tools`, inside the container. Run the commands below inside the container.

## Test

| What | Command | When |
| --- | --- | --- |
| Unit and lifecycle tests | `node --test tests/*.test.mjs` | Always |
| Settings page matches the script (`main.xml`, `config.ui`, `main.qml`) | in `node --test tests/*.test.mjs` (`tests/settings.test.mjs`) | Always |
| Settings form loads | `QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py` (container only: needs PySide6; CI only lints it; also fails if the form grows taller than 700 px) | Settings page changes |
| Type check of `main.js` | `node tests/typecheck.mjs` (TypeScript 6.0.3, strict, on the JSDoc types) | Always |
| Multi-monitor scenarios in a real KWin | `python3 -I tests/kwin/scenarios.py` (about 15 min; `--list`, `-k NAME`) | Anything touching screens, the reveal, the drop, KWin's tiles, Snap Assist or snap groups |
| Joint scenarios with Window Geometry Restore | `python3 -I tests/kwin/scenarios.py --with-wgr PATH` (its package folder; see [tests/kwin/README.md](tests/kwin/README.md)) | Changes to what counts as a snap, or to how a window opening, maximizing or restoring is handled |
| Seeded random stress of Snap Assist (and snap groups) in a real KWin | `python3 -I tests/kwin/stress.py --seeds 1-20 --steps 200` (about 4 min a run; `--outputs 2`, `--ffm --dim`, `--groups` for snap groups on, `--groups --remember` for remembered ones, `--seed N` to replay; `--endurance 300` for 300 assist and 300 window open/close cycles with KWin's memory and the script's bookkeeping recorded, about 7 min; see [tests/kwin/README.md](tests/kwin/README.md#stress)) | Snap Assist or snap groups changes (`--groups`) |
| Performance workload in a real KWin | `python3 -I tests/kwin/perf.py` (KWin's CPU time and memory for one fixed workload, script not installed, Snap Assist off and on, 3 runs each, about 30 min; `--config on --runs 1` for one; see [tests/kwin/README.md](tests/kwin/README.md#performance)) | Changes to the drag path, the per-window handlers or Snap Assist's windows |
| QML lint | `/usr/lib64/qt6/bin/qmllint contents/ui/main.qml contents/ui/components/*.qml` | QML changes |
| Shell | `bash -n` and `shellcheck` on `install.sh package.sh dev/*.sh` | Script changes |
| Test bed | `/opt/kso-tools/bin/pyflakes tests/kwin/*.py tests/config_ui_load.py` | Test bed changes |
| Workflows | `/opt/kso-tools/bin/actionlint .github/workflows/*.yml` | Workflow changes |

CI runs all of these except the KWin scenarios, stress and performance workload, qmllint and the form-load test. `tests/config_ui_load.py` is linted in CI (pyflakes) but only ever run in the container, because it needs PySide6.

The unit suites are `assist` (Snap Assist's pure decisions), `layouts` (the card catalogue, the row layout and hit testing), `groups` (which windows a snapped window brings up, and the group stack), `install` (install.sh and the highlight file, in a temporary HOME), `lifecycle`, `outline` (the edge-highlight QML), `quicktiles`, `reveal` and `settings`; run `node --test tests/*.test.mjs` for the current count.

- **The unit harness** (`tests/lifecycle.test.mjs`) takes the real functions (declared at 4-space indent) and the config settings out of `main.qml` and runs them against a fake KWin. It fails with "harness drift" when something it relies on disappears. New popup-level state must also be declared in its scope. Its fake Selector sits where `main.qml`'s `y` binding puts the dialog (retracted, peek or fully shown) and the slide is instant, so a hover needs a tick to reveal the popup and another to hit a card (`hoverAt`, `hoverCard`).
- **The type check** runs `tsc` over a copy of `contents/code/main.js` with the QML-only `.pragma library` line commented out; KWin still runs the plain JavaScript, so the types live in JSDoc comments. Give new functions in `main.js` `@param`/`@returns` types. `main.qml`'s own functions stay with qmllint.
- **qmllint** can't load KWin's or Plasma's modules outside KWin, so import and `[unqualified]` warnings are expected. Compare against `main`: no new warning types, no syntax errors.
- **Every behaviour fix gets a test that fails without the fix.** Prove it with a mutation check: copy `contents/`, `metadata.json`, `README.md`, `docs/guide.md`, `install.sh`, `dev/preview.sh`, `NOTICE`, `LICENSE` and `package.sh` somewhere (`tests/settings.test.mjs` reads the README and `docs/guide.md`, `tests/outline.test.mjs` reads `NOTICE` and `package.sh`, `tests/install.test.mjs` runs `install.sh`, which copies `LICENSE` and `NOTICE`, and `tests/preview.test.mjs` runs `dev/preview.sh --restore` with `KSO_ALLOW_CONTAINER=1`; without them those suites fail for the wrong reason), undo the fix there, then run `KSO_ROOT=/path/to/copy node --test tests/*.test.mjs` (or the KWin scenarios with the same `KSO_ROOT`). The guarding test must fail. See [tests/kwin/README.md](tests/kwin/README.md) for writing scenarios.

## Try it in a real session

`./install.sh` installs or upgrades the working tree and enables it. With a distrobox, `dev/preview.sh` (run on the host) runs the tests in the container first and installs a preview stamped `<version>-preview.<commit>`; `dev/preview.sh --restore` puts the release back, with the release's edge-tiling highlight file. Either way, **log out and back in**: KWin keeps running a loaded script's old code until the session ends.

To try the settings page, install a preview (log out and back in), then open **System Settings → Window Management → KWin Scripts**, find *KDE Snap Overlay* and press **Configure**. Pressing Apply only writes `kwinrc`; KWin picks the values up at the next login, or right away after `qdbus6 org.kde.KWin /KWin reconfigure` (`qdbus-qt6` on Fedora). Edit `contents/config/main.xml`, `contents/ui/config.ui` and `main.qml`'s `readSetting` calls (for the card positions, `SLOT_KEYS` and `SLOT_DEFAULTS` in `main.js`) together: `tests/settings.test.mjs` fails when they or the settings table in `docs/guide.md` disagree, and checks each card position drop-down's items against the card names.

To see what the script does, turn on its log:

```sh
kwriteconfig6 --file kwinrc --group Script-kde-snap-overlay --key debugLog true
qdbus6 org.kde.KWin /KWin reconfigure
journalctl --user -f | grep kde-snap-overlay
```

It reports the grid source per drag and screen (`grid h=… v=… source=quick-tiles|default screen=…`), the overlay engaging and switching, and any snap it skips.

## Style

- QML and JS: 4-space indent; `main.js` uses semicolons, the `.mjs` tests don't. Python: PEP 8. Match the code around you.
- Comments explain *why* (often a KWin fact, with the KWin function it comes from), not what the next line does.
- No new runtime dependencies: the script runs inside KWin with only what KWin's scripting offers.
- Keep `contents/code/main.js` free of QML and KWin access so it stays unit-testable; put geometry and decisions there and the wiring in `main.qml`.

## Commits and pull requests

- Work on a branch; open a pull request against `main`. PRs are merged with a **merge commit**, not squashed.
- Commit subjects are conventional-ish (`fix:`, `feat:`, `test:`, `docs:`, `chore:`) with a body explaining what changed and why.
- Behaviour changes need a real-session check on Plasma before release; say in the PR what you tested and on which Plasma version.
- User-visible changes go into the `## [Unreleased]` section of [CHANGELOG.md](CHANGELOG.md).

## Release

`main` is the release branch: a push that carries a `metadata.json` version without a GitHub release publishes one (`release.yml`).

1. Bump `KPlugin.Version` in `metadata.json` (1.8.0, then 1.8.1 or 1.9.0).
2. Rename `## [Unreleased]` in `CHANGELOG.md` to `## [x.y.z] - YYYY-MM-DD` (add an empty `## [Unreleased]` again after the release); its body becomes the release notes. Keep it short and clear: a headline, then **Highlights** (for a big release) or **Changes**, **Fixes**, **Hardening**, **Under the hood**, **Requirements**, and an install line.
3. Run `./package.sh --force`, commit the new `.kwinscript`, `git rm` the previous one, and update the file name in the README's install options.
4. After a real-session check, merge to `main`. The release workflow refuses to publish if the CHANGELOG section is missing or the committed package doesn't match the source.
5. Upload the package to the KDE Store by hand.
