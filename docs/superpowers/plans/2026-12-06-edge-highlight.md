# Edge-Tiling Highlight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** KWin's edge/corner quick-tiling highlight looks like our zone overlay, delivered as one file that can never leave the user without a highlight, and the popup overlay's fill opacity becomes fixed so both highlights always match.

**Architecture:** A self-contained `contents/outline/outline.qml` (KWin's own outline structure and animation, our drawing) shipped in the package. `install.sh` copies it to `~/.local/share/kwin/outline/plasma/outline.qml`, which KWin's `QStandardPaths::locate` finds before the system default; a marker comment lets the installer recognise our copy. No kwinrc key is written. The `highlightOpacity` setting is removed; the fill alpha is a fixed constant shared (by value, checked by tests) between the popup overlay and the outline.

**Tech Stack:** QML (KWin 6.8 QML engine), bash (install.sh, dev/preview.sh), Node test runner, Python tests/kwin sandbox (real headless KWin).

**Spec:** `docs/superpowers/specs/2026-12-06-native-edge-highlight-design.md`

## Global Constraints

- KWin facts are from `Plasma/6.8` (src/outline.cpp, src/qml/outline/plasma/outline.qml); record any new one in `docs/kwin-notes.md`.
- Target path exactly `~/.local/share/kwin/outline/plasma/outline.qml` (`${XDG_DATA_HOME:-$HOME/.local/share}/kwin/outline/plasma/outline.qml`). No kwinrc `[Outline]` key is ever written.
- Marker: the file's first comment line contains exactly `kde-snap-overlay outline`. Ours = the installed file contains the marker.
- Look: a `Rectangle`, `radius: 12`, fill `Kirigami.Theme.highlightColor` at alpha `0.5`, border `2` px of `Kirigami.Theme.highlightColor` at alpha `0.85`.
- Behaviour kept from KWin's default verbatim in effect: `QuickWindow.Window` with `flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint`, transparent, geometry = `outline.unifiedGeometry`, `visible: outline.active`, grow from `outline.visualParentGeometry` to `outline.geometry`, the `onUnifiedGeometryChanged` animation skip, `Kirigami.Units.longDuration`, `Easing.InOutCubic` on x/y/width/height.
- Imports exactly: `QtQuick`, `QtQuick.Window as QuickWindow`, `org.kde.kwin`, `org.kde.kirigami as Kirigami`.
- Licence header: KWin's SPDX line `GPL-2.0-only OR GPL-3.0-only OR LicenseRef-KDE-Accepted-GPL` and its two copyright lines kept, our copyright added; `NOTICE` lists the file.
- User-facing messages: the highlight change shows after the next login.
- Default popup behaviour unchanged except the fill: a user who never set `highlightOpacity` sees no difference (default was 50).
- Dev in the `dev` container; mutation checks in scratch copies (contents/, metadata.json, README.md, plus install.sh where relevant); feature-branch commits with explanatory bodies ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; never push.

## Review Focus

- A foreign `outline.qml` already at the target (another tool's) → install leaves it untouched and says so; uninstall never deletes it. (Task 3)
- Target directory doesn't exist yet → install creates it. (Task 3)
- Installing over an older copy of ours (upgrade, preview after preview) → replaced with the new one. (Task 3)
- Uninstall when the file is absent → succeeds quietly. (Task 3)
- Highlight on a second monitor whose origin isn't 0,0 → drawn in the right place (the `unifiedGeometry` offset logic). (Task 4)

---

### Task 1: One fixed fill for the zone overlay (remove `highlightOpacity`)

**Files:**
- Modify: `contents/code/main.js` (add constants), `contents/ui/main.qml:91-94,897-898`, `contents/ui/components/ColorHelper.qml:29-35`, `contents/config/main.xml:90-…`, `contents/ui/config.ui:409-…` (the Fill opacity row), `README.md` (settings table row, the overlay paragraph), `docs/architecture.md`, `CHANGELOG.md`
- Test: `tests/lifecycle.test.mjs:48,627-641,682`, `tests/settings.test.mjs`, `tests/config_ui_load.py`

**Interfaces:**
- Produces: `OVERLAY_FILL_ALPHA = 0.5`, `OVERLAY_BORDER_ALPHA = 0.85` in main.js (JSDoc-typed); `ColorHelper.fillAlpha` default and `overlayBorder` use them (via main.qml passing `Logic.OVERLAY_FILL_ALPHA`, or ColorHelper importing main.js — implementer's choice, one source of truth). Task 2's test compares outline.qml's literals with these.

- [ ] **Step 1: Failing tests.** settings.test: `highlightOpacity` appears nowhere in main.xml, config.ui, main.qml or the README table; the tooltip test's expected count drops by one. lifecycle: remove `highlightOpacity` from the harness setting lists; replace the clamp assertions with `the zone overlay fill is the fixed OVERLAY_FILL_ALPHA` (main.qml passes `Logic.OVERLAY_FILL_ALPHA` to the overlay's ColorHelper, no `readSetting("highlightOpacity"`). config_ui_load: no `kcfg_highlightOpacity`.
- [ ] **Step 2: Run, see them fail.** `distrobox enter dev -- bash -c 'cd ~/Projects/kde-snap-overlay && node --test tests/*.test.mjs'`
- [ ] **Step 3: Implement** the removal and constants; README gets a sentence that the fill is fixed at 50 % so the popup overlay and the edge highlight match; CHANGELOG `[Unreleased]`: removed `highlightOpacity` (a hand-set value goes back to 50 %); contract updated.
- [ ] **Step 4: Run all** (node suite, typecheck, config_ui_load, qmllint on main.qml: no new warning types). Mutation: main.qml reading the old setting again → the lifecycle test fails.
- [ ] **Step 5: Commit** `feat: one fixed fill for the zone overlay`.

### Task 2: Our `outline.qml`

**Files:**
- Create: `contents/outline/outline.qml`, `tests/outline.test.mjs`
- Modify: `NOTICE`, `docs/kwin-notes.md` (the outline facts from the spec), `CONTRIBUTING.md` (new test file in the commands/counts)

**Interfaces:**
- Consumes: `OVERLAY_FILL_ALPHA`, `OVERLAY_BORDER_ALPHA` (Task 1).
- Produces: the file at `contents/outline/outline.qml` with the marker (Tasks 3 and 4 install it).

- [ ] **Step 1: Failing tests** in `tests/outline.test.mjs` (read the file as text; KSO_ROOT-aware like the other tests):
  - `the outline carries the marker on its first comment line` (first `/* … */` or `//` block contains `kde-snap-overlay outline`)
  - `the outline imports only what KWin's own outline needs` (the import lines are exactly the four in Global Constraints)
  - `the outline keeps KWin's behaviour` (contains `outline.unifiedGeometry`, `outline.visualParentGeometry`, `outline.geometry`, `visible: outline.active`, `Qt.BypassWindowManagerHint | Qt.FramelessWindowHint`, `onUnifiedGeometryChanged`, `Kirigami.Units.longDuration`, four `Easing.InOutCubic`)
  - `the outline draws our zone look` (`radius: 12`, `border.width: 2`, alpha literals equal `OVERLAY_FILL_ALPHA` and `OVERLAY_BORDER_ALPHA` from main.js, no `FrameSvgItem`/`KSvg`)
  - `the outline keeps KWin's licence` (SPDX line verbatim, NOTICE mentions `contents/outline/outline.qml`)
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Write the file**: KWin's default structure (spec "How KWin draws it"), the `FrameSvgItem` replaced by a `Rectangle` keeping the `setGeometry(geometry)` helper and the four Behaviors; `enabledBorders` logic dropped (SVG-only).
- [ ] **Step 4: Run all**; `pyside6-qmllint contents/outline/outline.qml` (only unresolved `outline` context property / KWin-module warnings acceptable, listed in the report). Mutations: marker removed; a KSvg import added; fill alpha 0.4 → each fails its test.
- [ ] **Step 5: Commit** `feat: our look for KWin's edge-tiling highlight`.

### Task 3: Install, uninstall, preview restore, README

**Files:**
- Modify: `install.sh`, `dev/preview.sh` (`do_restore`), `README.md` (new section "Edge-tiling highlight"; install/uninstall sections), `CONTRIBUTING.md`
- Create: `tests/install.test.mjs`

**Interfaces:**
- Consumes: `contents/outline/outline.qml` with the marker (Task 2).
- Produces: `install.sh install` places the outline; `install.sh uninstall` removes ours; both print one line saying the highlight change shows after the next login.

- [ ] **Step 1: Failing tests** in `tests/install.test.mjs`: run `install.sh` with a temporary `HOME` and `XDG_DATA_HOME`, and a temporary `PATH` dir holding stub `kpackagetool6`, `kwriteconfig6` and `qdbus6` scripts (exit 0; `kpackagetool6 --list` prints nothing) ahead of `/usr/bin:/bin`:
  - `install places our outline` (target exists, byte-identical to `contents/outline/outline.qml`)
  - `install creates the folder` (fresh data dir)
  - `install replaces an older copy of ours` (pre-seed a marker-bearing stale file → replaced)
  - `install leaves a foreign outline alone` (pre-seed a file without the marker → unchanged; stdout mentions it)
  - `uninstall removes ours` / `uninstall keeps a foreign outline` / `uninstall without an outline succeeds` (exit 0)
  - `install never writes the Outline key` (the `kwriteconfig6` stub logs its arguments; no `--group Outline`)
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement** in install.sh (`OUTLINE_SRC="$SCRIPT_DIR/contents/outline/outline.qml"`, `OUTLINE_DST="${XDG_DATA_HOME:-$HOME/.local/share}/kwin/outline/plasma/outline.qml"`, marker test with `grep -q 'kde-snap-overlay outline'`); `dev/preview.sh --restore` removes the outline when it carries the marker. README section: what it changes; that it's a separate file KWin loads, so uninstalling the script from System Settings or the KDE Store leaves it in place; restore command `rm ~/.local/share/kwin/outline/plasma/outline.qml` then log out and in; `install.sh uninstall` does it; KDE Store one-liner `install -Dm644 ~/.local/share/kwin/scripts/kde-snap-overlay/contents/outline/outline.qml ~/.local/share/kwin/outline/plasma/outline.qml`; a foreign file is never touched.
- [ ] **Step 4: Run all** + `shellcheck install.sh package.sh dev/*.sh`. Mutations: install overwrites foreign; uninstall deletes foreign; missing `mkdir -p` → each fails its test.
- [ ] **Step 5: Commit** `feat: install and remove the edge-tiling highlight with the script`.

### Task 4: Real-KWin scenarios

**Files:**
- Modify: `tests/kwin/sandbox.py` (a way to place `contents/outline/outline.qml` at `<root>/data/kwin/outline/plasma/outline.qml` before KWin starts), `tests/kwin/scenarios.py`, `tests/kwin/README.md`

**Interfaces:**
- Consumes: the outline file (Task 2).

- [ ] **Step 1: Write the scenarios** (they fail before the sandbox helper/our file is in place):
  - `s_edge_highlight_ours`: with our outline placed, drag a window to the left edge and hold (no release); a screenshot pixel well inside the left half (away from the window) is accent-tinted (differs from the desktop background by the accent at ~50 %); release.
  - `s_edge_highlight_default`: same without our file: the highlight still appears (KWin's default), and the same pixel does not match our tint (proves the override changed it).
  - `s_edge_highlight_second_monitor`: two monitors side by side; drag to the left edge of the right monitor's quick-tile… (corner or right edge of the right monitor, whichever KWin quick-tiles on in the sandbox) → the tinted area lies on the right monitor only.
- [ ] **Step 2: Run** `python3 -I tests/kwin/scenarios.py -k edge_highlight` → pass; then the full suite once (~5 min) → all pass.
- [ ] **Step 3:** If headless KWin doesn't show the outline at all (no electric-border quick tile in the virtual backend), stop and report with evidence instead of weakening the scenario.
- [ ] **Step 4: Commit** `test: the edge-tiling highlight in a real KWin`.

### Task 5: Verification, final review, preview (controller)

- [ ] Full suites (node, typecheck, config_ui_load, linters, full tests/kwin), every mutation re-run, qmllint vs main.
- [ ] Whole-branch review on the most capable model; one fix wave; scoped re-review.
- [ ] `dev/preview.sh` on the host (standing approval) and `--status`; hand the owner a checklist (edge drag left/right/corner looks like the popup overlay; the Fill opacity row is gone; `ls ~/.local/share/kwin/outline/plasma/outline.qml`; restore command works after a re-login). No merge, push or release.
