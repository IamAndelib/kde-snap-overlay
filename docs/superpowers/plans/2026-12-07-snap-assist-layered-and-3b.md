# Snap Assist: layered tiling and stage 3b Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Snap Assist offers the right zones when windows are tiled over each other, and can offer windows from other desktops, other monitors and minimized windows, with badges.

**Architecture:** Two pure additions in `contents/code/main.js` (the visible-top-layer rule; the widened candidate filter, order and badges), wired into `assistOffer`/`placeInZone` in `contents/ui/main.qml`; two settings; badges drawn in `AssistCard.qml`. Placement stays `Tile.manage` + `raiseWindow`, preceded for windows from elsewhere by KWin's own un-minimize / desktop / monitor calls.

**Tech Stack:** KWin 6 declarative script (QML + JS `.pragma library` typed with JSDoc), node:test unit tests with the fake-KWin lifecycle harness, the `tests/kwin` nested-KWin bed.

**Spec:** `docs/superpowers/specs/2026-12-07-snap-assist-layered-design.md` and `docs/superpowers/specs/2026-12-07-snap-assist-3b-design.md` (3a rules: `docs/superpowers/specs/2026-12-06-snap-assist-3a-design.md`).

## Global Constraints

- Defaults change nothing: with `snapAssistScope` 0 and `snapAssistMinimized` false the assist offers exactly what 3a offers (except the layered rule, which applies to every scope); with `snapAssist` false the script behaves exactly as before.
- Placement: `tile.manage(window)` then `Workspace.raiseWindow(window)`; for a window from elsewhere first `window.minimized = false`, `window.desktops = [target]`, `Workspace.sendClientToScreen(window, output)` as needed — all inside the own-placement guard. Never geometry writes. If `manage` refuses, restore desktops, output and minimized state and exclude the window.
- Nothing activated until the assist completes; then the last placed window still shown (unchanged 3a rule).
- Settings: `snapAssistScope` Int default 0 (0 "This desktop on this screen", 1 "All desktops on this screen", 2 "This desktop on every screen", 3 "Everything") as a drop-down labelled "Windows offered:"; `snapAssistMinimized` Bool default false, check box "Include minimized windows"; both in the "Snap Assist" group with wrapped tooltips in the page's style; README table rows; read via `readSetting`.
- Badges: "Minimized", "Other screen", and the desktop's name; a chip top-left over the card's picture.
- Mouse only; no keyboard, no ×.
- Style: main.qml functions at 4-space indent (harness extracts them), `connectSignal`, guarded handlers, `debugLog` lines prefixed `[kde-snap-overlay]`; main.js JSDoc-typed (`node tests/typecheck.mjs` clean).
- Every behaviour change has a test that fails on the broken variant (mutation check); KWin behaviour verified in Plasma/6.8 source and recorded in `docs/kwin-notes.md`; docs (README, CHANGELOG `[Unreleased]`, architecture contract, CONTRIBUTING counts) in step, counts from fresh runs.

## Review Focus

1. The snapped window itself is below another tiled window in the stacking order at the moment of the snap (it is raised by KWin, but the script reads `stackingOrder` before the raise lands): the snapped zone must still count as the top of the layer — Task 1 test `snapped window is the top layer whatever the stacking order`.
2. A window from another desktop is offered and the user switches desktop before picking: the assist ends (3a rule) and nothing is moved — Task 3 lifecycle test `desktop switch before a pick moves nothing`.
3. A minimized window is placed and is the last placement: "done" activates it (it is now shown) — Task 3 test `a placed minimized window counts as shown after placement`.
4. "This desktop on every screen" with per-output desktops: a window on another monitor counts as "this desktop" when it is on that monitor's current desktop — Task 2 test `scope 2 uses each monitor's own current desktop`.
5. `manage` refuses after the window was already moved (e.g. not resizable after un-minimize, or a rule): it goes back exactly where it was — Task 3 test `refused placement restores desktops, output and minimized`.

---

### Task 1: The visible-top-layer rule (layered tiling)

**Files:**
- Modify: `contents/code/main.js` (new function near `assistZones`), `contents/ui/main.qml` (`assistOffer`)
- Test: `tests/assist.test.mjs`, `tests/lifecycle.test.mjs`, `tests/kwin/scenarios.py`

**Interfaces:**
- Produces: `topLayer(snappedZone: string, tiled: {window: any, zone: string}[]) -> {zones: string[], windows: any[]}` — `tiled` lists the other quick-tiled windows on that monitor and desktop, not minimized, in stacking order from the top (the snapped window excluded); the snapped zone is the first kept zone; a window is kept when its zone overlaps (`zonesOverlap`) no zone of any window above it (kept or not); `zones` = snapped zone plus kept windows' zones (deduplicated), `windows` = kept windows.
- `assistOffer` passes `topLayer(...).zones` to `assistZones` and `[snapped].concat(topLayer(...).windows)` as `occupied` to the candidate filter.

- [ ] **Step 1: Failing unit tests** in `tests/assist.test.mjs`: owner's case `topLayer("top-left", [{C,"right"},{A,"left"}])` → zones `["top-left","right"]`, windows `[C]`, and `assistZones("kwin","top-left",[],["top-left","right"])` → `["bottom-left"]`; `A left + D top-left only` → zones `["top-left"]` → empty quarters `bottom-left, top-right, bottom-right`; two windows in the same half (`[{X,"left"},{Y,"left"}]` under snapped "right") → windows `[X]`; three layers (`topLayer("right", [{B,"top-left"},{A,"left"}])` → zones `["right","top-left"]`, windows `[B]`: A is covered by B); "snapped window is the top layer whatever the stacking order" (snapped zone kept even if `tiled` has a window of the same zone first); 3a regression table (no overlaps → every tiled window kept).
- [ ] **Step 2: Run** `node --test tests/assist.test.mjs` → FAIL (`topLayer` not defined).
- [ ] **Step 3: Implement** `topLayer` in main.js and use it in `assistOffer` (build `tiled` from the quick tiles' `windows` on `desktop` and not minimized, ordered by `Workspace.stackingOrder` from the top, excluding the snapped window; a window in several quick tiles takes the zone of its own `window.tile`).
- [ ] **Step 4: Lifecycle test** "a window covered by a newer snap is offered and its visible quarter lights" (fake KWin: A left, C right, D snapped top-left → `assistEmpty` = bottom-left, A in `assistWindows`; pick A → A managed into bottom-left; done activates A). Run → pass.
- [ ] **Step 5: Scenario** `s_assist_layered_quarter_over_half` (A left, C right via KWin; D snapped top-left with Meta+Left then Meta+Up or the popup → assist on bottom-left with A's card; click it → A in KWin's bottom-left tile, assist gone, A active). Mutation: make `topLayer` keep every window → the unit tests and the scenario fail.
- [ ] **Step 6: Docs**: architecture contract ("Which zones are empty": visible top layer), README Snap Assist section (one sentence), CHANGELOG `[Unreleased]`.
- [ ] **Step 7: Commit** `feat: Snap Assist reads layered tiling (visible top layer)`.

### Task 2: Wider window choices: filter, order, badges and settings

**Files:**
- Modify: `contents/code/main.js` (`isAssistCandidate`, new `assistOrder`, `assistBadges`), `contents/config/main.xml`, `contents/ui/config.ui`, `contents/ui/main.qml` (two `readSetting` properties; `assistOffer` passes the new ctx fields and uses `assistOrder`), `README.md` (settings rows)
- Test: `tests/assist.test.mjs`, `tests/settings.test.mjs` (key counts), `tests/config_ui_load.py` (runs as is)

**Interfaces:**
- `isAssistCandidate(w, ctx)` gains `ctx.scope` (0–3, default 0 when absent), `ctx.includeMinimized` (bool), `ctx.desktopOf(output) -> desktop` (each monitor's current desktop). Place rule: scope 0 → `w.output === ctx.output` and on `ctx.desktop`; 1 → same output, any desktop; 2 → any output, on `ctx.desktopOf(w.output)`; 3 → anything. Minimized windows only when `includeMinimized`.
- Produces `assistOrder(windows: any[], ctx) -> any[]`: stable; windows "here" (`w.output === ctx.output`, on `ctx.desktop`, not minimized) first, then the rest, input order (MRU) kept inside each group.
- Produces `assistBadges(w, ctx) -> string[]`: in this order, `"Minimized"` if `w.minimized`; `"Other screen"` if `w.output !== ctx.output`; the desktop's `name` (`w.desktops[0].name`) if not on all desktops and not on `ctx.desktop` (for other screens: not on `ctx.desktopOf(w.output)`).
- main.qml: `readonly property int snapAssistScope: readSetting("snapAssistScope", 0)`, `readonly property bool snapAssistMinimized: readSetting("snapAssistMinimized", false)`.

- [ ] **Step 1: Failing tests**: per scope (each inclusion and exclusion, incl. "scope 2 uses each monitor's own current desktop"), the minimized toggle, default ctx without `scope` behaves as 3a (regression), `assistOrder` grouping and stability, `assistBadges` for each combination; README rows first so `tests/settings.test.mjs` sees missing keys.
- [ ] **Step 2: Run** `node --test tests/assist.test.mjs tests/settings.test.mjs` → FAIL.
- [ ] **Step 3: Implement** the functions, the two kcfg entries (`<entry name="snapAssistScope" type="Int"><default>0</default><min>0</min><max>3</max>`, `<entry name="snapAssistMinimized" type="Bool"><default>false</default>`), the config.ui widgets (`kcfg_snapAssistScope` QComboBox with the four items in order, a "Windows offered:" label, `kcfg_snapAssistMinimized` QCheckBox; tooltips wrapped `<table width="300">…`), the main.qml properties and `assistOffer` wiring; reconfigure applies at the next assist.
- [ ] **Step 4: Run** the unit suite, `node tests/typecheck.mjs`, `QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py` → pass.
- [ ] **Step 5: Commit** `feat: Snap Assist can offer windows from other desktops, screens and minimized`.

### Task 3: Bringing a window from elsewhere

**Files:**
- Modify: `contents/ui/main.qml` (`placeInZone`), `docs/kwin-notes.md`
- Test: `tests/lifecycle.test.mjs` (fakes: `minimized` setter, `desktops` setter, `Workspace.sendClientToScreen`)

**Interfaces:**
- Consumes Task 2's ctx (target desktop = `desktopFor(assistScreen)`, target output = `assistScreen`).
- Produces in main.qml `bringHere(window) -> {minimized: bool, desktops: any[], output: any}` (what to restore) and `sendBack(window, saved)`; both run inside the own-placement guard.

- [ ] **Step 1: Verify in Plasma/6.8 source** (record each in kwin-notes with file + function): that `Window::setMinimized(false)` does not activate or raise; that writing `desktops` does not activate; that `Workspace::sendClientToScreen` does not activate and what it does to a window's tile/quick-tile mode (it may re-home a tiled window: the own-placement guard must cover it). If any call activates, stop and report NEEDS_CONTEXT (the spec says that source of windows is then dropped).
- [ ] **Step 2: Failing lifecycle tests**: placing a minimized / other-desktop / other-screen window brings it here before `manage` (order of fake calls), activates nothing before done; "refused placement restores desktops, output and minimized"; "a placed minimized window counts as shown after placement" (done activates it); "desktop switch before a pick moves nothing"; our own moves don't trigger `assistChanged` refreshes or new snaps (guard).
- [ ] **Step 3: Run** `node --test tests/lifecycle.test.mjs` → FAIL.
- [ ] **Step 4: Implement** `bringHere`/`sendBack` and use them in `placeInZone` (only for windows not already here).
- [ ] **Step 5: Run** the lifecycle and full unit suites, typecheck → pass; mutation: skip `sendBack` → the restore test fails; activate in `bringHere` → the no-activation test fails.
- [ ] **Step 6: Commit** `feat: Snap Assist brings a picked window from elsewhere before tiling it`.

### Task 4: Badges on cards, real-KWin coverage and docs

**Files:**
- Modify: `contents/ui/components/AssistCard.qml` (a `badges` property, chips), `contents/ui/components/SnapAssist.qml` (pass `assistBadges` per card; the drag copy shows them too), `contents/ui/main.qml` (expose the ctx or badge lists), `tests/kwin/scenarios.py`, `tests/kwin/sandbox.py` (only if a helper is missing), `README.md`, `CHANGELOG.md`, `docs/architecture.md`, `CONTRIBUTING.md`, `tests/kwin/README.md`
- Test: `tests/kwin/scenarios.py`

**Interfaces:**
- `AssistCard.badges: list<string>`; chips: theme text/background colours, rounded, small font, top-left over the picture with a margin, wrapping left to right.

- [ ] **Step 1: Failing scenarios**: `s_assist_scope_all_desktops` (scope 1: a window on desktop 2 is offered with a badge naming that desktop; picking it brings it to the current desktop tiled; nothing activated before the end); `s_assist_scope_every_screen` (scope 2, two monitors: a window on the other monitor offered with "Other screen"; placed here); `s_assist_include_minimized` (a minimized window offered with "Minimized"; placed un-minimized and tiled); `s_assist_defaults_unchanged` (defaults offer exactly the 3a set; no badges). Badge presence can be checked through the debug log line listing offered windows with badges (add one `debugLog` line in `openAssist`/`refreshAssist`) rather than pixels.
- [ ] **Step 2: Run** `python3 -I tests/kwin/scenarios.py -k assist` → the new ones fail.
- [ ] **Step 3: Implement** the chips and wiring; run the assist scenarios, then the full suite → pass.
- [ ] **Step 4: Docs**: README Snap Assist section (scopes, minimized, badges) and settings table, CHANGELOG `[Unreleased]`, architecture contract and repo map, CONTRIBUTING counts, tests/kwin README helpers; counts from fresh runs.
- [ ] **Step 5: Commit** `feat: badges on Snap Assist cards from elsewhere; docs`.
