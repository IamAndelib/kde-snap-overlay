# Snap Assist 3a Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a window is snapped into a KWin quick tile, light every empty zone on that monitor and offer the other windows as live cards in the next empty zone; a click or a drag tiles a window there with KWin's own tiles (mouse only, opt in).

**Architecture:** Pure decisions (which zones, which are empty, reading order, which windows, card grid) go in `contents/code/main.js` with node unit tests. `contents/ui/main.qml` detects snaps from all three sources and owns the assist's lifecycle (state, placement via `Tile.manage`, ending), tested through the fake-KWin harness in `tests/lifecycle.test.mjs`. The windows (one per empty zone, the cards, a drag copy) live in new components under `contents/ui/components/`, created only while an assist is open. `tests/kwin` scenarios prove it in a real KWin, also under focus follows mouse.

**Tech Stack:** KWin 6 declarative script (QML, JS with JSDoc types, `.pragma library`), org.kde.kwin (`Tile`, `WindowThumbnail`), libplasma/Kirigami; node:test; Python test bed (`tests/kwin`).

**Spec:** `docs/superpowers/specs/2026-12-06-snap-assist-3a-design.md` (read it first). KWin facts: `.superpowers/stage3/research-3a.md`.

## Global Constraints

- Plasma/KWin 6.4+ (tested on 6.8); Wayland. Monitor's current desktop through main.qml's existing `desktopFor(screen)`.
- Setting `snapAssist`, Bool, **default false** (opt in). Settings page group title "Snap Assist", checkbox text "Suggest windows for the empty zones after a snap", a wrapped tooltip in the page's existing style (`<table width="300">…`, no unit phrases). Read via `readSetting` like the others, so it applies at load and on reconfigure.
- Placement only with `tile.manage(window)` on the zone's quick tile, then `Workspace.raiseWindow(window)`. Never `window.tile = …`, never `slotWindowQuickTile*` for assist placements, never geometry writes.
- Nothing is activated until the assist ends by completion; then `Workspace.activeWindow = <last window placed>`. Ended any other way: no activation.
- Mouse only: no keyboard handling, no close button, no `Qt.Popup` grab on any assist window.
- The empty-zone windows take the mouse over their zone; a click on one outside the cards ends the assist. Everything outside the empty zones gets clicks unchanged.
- Highlight look: accent fill `Qt.alpha(Kirigami.Theme.highlightColor, Logic.OVERLAY_FILL_ALPHA)`, 2 px border at `Logic.OVERLAY_BORDER_ALPHA`, radius 12.
- Every assist window has a non-empty title starting `kde-snap-overlay assist` (the test bed tells our caption-less popup and overlay apart by having no caption).
- Thumbnails exist only while an assist is open (components behind a `Loader`/`Instantiator` that is inactive otherwise).
- Existing behaviour (popup, overlay, edge highlight, drop/commit) unchanged; with `snapAssist` false the script behaves exactly as before.
- Style: main.qml functions at 4-space indent (the harness extracts them), `connectSignal` for every hookup, guarded handlers, `debugLog` lines prefixed `[kde-snap-overlay]`; main.js typed with JSDoc so `node tests/typecheck.mjs` stays clean.
- Run everything inside the distrobox `dev` (`distrobox enter dev -- bash -c 'cd ~/Projects/kde-snap-overlay && …'`). Never run `install.sh` or `dev/preview.sh` against the real home in tests.

## Review Focus

1. A window closing mid-assist: an offered window's card disappears; a placed window just leaves the bookkeeping; the snapped window closing ends the assist. (Task 3 test `closing windows mid-assist`.)
2. `tile.manage` refusing a window (became non-resizable, moved to another desktop): no activation, the card is dropped, the assist carries on or ends if nothing is left. (Task 3 test `a refused placement drops the card`.)
3. Quick successive snaps (Meta+Left then Meta+Up): one assist, for the last snap. (Task 3 test `successive snaps open one assist`.)
4. The popup's snap not taking (dropped window could not be activated, so no slot call): no assist. (Task 3 test `no assist when the popup snap did not happen`.)
5. The assist's own final activation and its own placements never open a new assist or end it early. (Task 3 test `own placements and final activation open nothing`.)

---

### Task 1: Assist decisions in main.js

**Files:**
- Modify: `contents/code/main.js` (append after `quickTilesOf`)
- Create: `tests/assist.test.mjs` (load main.js the way `tests/layouts.test.mjs` does)

**Interfaces:**
- Produces (all exported as globals of the `.pragma library` file, JSDoc-typed):
  - `OPPOSITE_HALF: Object<string,string>` = `{left:"right", right:"left", top:"bottom", bottom:"top"}`
  - `HALF_QUARTERS: Object<string,string[]>` = `{left:["topLeft","bottomLeft"], right:["topRight","bottomRight"], top:["topLeft","topRight"], bottom:["bottomLeft","bottomRight"]}`
  - `zonesOverlap(a: string, b: string) -> boolean` (zone ids; topology of KWin's quick tiles, independent of the split lines)
  - `readingOrder(ids: string[]) -> string[]` (top to bottom, then left to right, by `zoneRectFrac(id, 0.5, 0.5)`; stable)
  - `assistZones(source: "card"|"kwin", snapped: string, cardZones: string[], occupied: string[]) -> string[]` — the empty zones, reading order. `card`: `cardZones` minus `snapped`, minus any overlapping an occupied zone. `kwin` half: `[OPPOSITE_HALF[snapped]]` if it overlaps no occupied zone, else its `HALF_QUARTERS` that overlap none. `kwin` quarter: the other three quarters that overlap none. `occupied` includes `snapped`. Unknown zone ids → `[]`.
  - `isKeyboardSnap(prevZone: string, newZone: string) -> boolean` — `newZone !== "" && newZone !== prevZone`.
  - `isAssistCandidate(w: Window, ctx: {output: any, desktop: any, snapped: Window, occupied: Window[]}) -> boolean` — `normalWindow && resizeable && !fullScreen && !minimized && !skipTaskbar && !skipSwitcher`, `w.output === ctx.output`, `onAllDesktops` or `desktops` contains `ctx.desktop`, not `ctx.snapped`, not in `ctx.occupied`. Missing properties count as failing.
  - `ASSIST_PADDING = 24`, `ASSIST_GAP = 16`, `ASSIST_CARD_MAX_W = 320`, `ASSIST_CARD_MIN_W = 160`, `ASSIST_CAPTION_H = 40`, `ASSIST_THUMB_RATIO = 0.625`
  - `assistCardGrid(count: number, width: number, height: number) -> {cols: number, rows: number, cardW: number, cardH: number, scroll: boolean}` — inside `width × height` minus `ASSIST_PADDING` on each side: the largest `cardW` ≤ `ASSIST_CARD_MAX_W` (cards all the same size, `cardH = cardW * ASSIST_THUMB_RATIO + ASSIST_CAPTION_H`, `ASSIST_GAP` between) for which all `count` cards fit in some column count; if none fits at `ASSIST_CARD_MIN_W`, `cardW = ASSIST_CARD_MIN_W`, as many columns as fit (at least 1), `scroll: true`. `count` 0 → `{cols:0, rows:0, cardW:0, cardH:0, scroll:false}`. Floor pixel sizes.

- [ ] **Step 1: Write the failing tests** in `tests/assist.test.mjs`, one `test()` each:
  - `zonesOverlap`: `left`/`topLeft` true, `left`/`right` false, `top`/`left` true, `topLeft`/`bottomRight` false, a zone with itself true.
  - `readingOrder(["bottomRight","left","topRight"])` → `["left","topRight","bottomRight"]`; `["bottom","top"]` → `["top","bottom"]`.
  - `assistZones("kwin","left",[],["left"])` → `["right"]`; with occupied `["left","topRight"]` → `["bottomRight"]`; `("kwin","topLeft",[],["topLeft"])` → `["topRight","bottomLeft","bottomRight"]`; with occupied `["topLeft","right"]` → `["bottomLeft"]`; `("kwin","top",[],["top"])` → `["bottom"]`.
  - `assistZones("card","topRight",["left","topRight","bottomRight"],["topRight"])` → `["left","bottomRight"]`; same with `"left"` also occupied → `["bottomRight"]`; `("card","left",["left","right"],["left","topRight"])` → `[]` (the spec's card rule: a partly filled zone is not offered).
  - `isKeyboardSnap`: `("","left")` true, `("left","left")` false, `("left","")` false, `("left","topLeft")` true.
  - `isAssistCandidate`: a full valid window → true; then each exclusion alone → false (not normal, not resizeable, fullScreen, minimized, skipTaskbar, skipSwitcher, other output, other desktop, the snapped one, an occupied one); `onAllDesktops` on another desktop → true.
  - `assistCardGrid(0, 960, 1040)` → zeros; `(3, 960, 1040)` → `cardW` 320, all fit, `scroll` false; `(12, 960, 520)` → `cardW` between 160 and 320, `cols*rows ≥ 12`, fits the inner area; `(60, 960, 520)` → `cardW` 160, `scroll` true; every result's `cols*cardW + (cols-1)*16 ≤ width - 48`.
- [ ] **Step 2: Run** `node --test tests/assist.test.mjs` → fails (functions undefined).
- [ ] **Step 3: Implement** the interfaces above in `contents/code/main.js` with JSDoc types (add the window fields used to the existing `Window`-like typedef or a new `AssistWindow` typedef).
- [ ] **Step 4: Run** `node --test tests/*.test.mjs` and `node tests/typecheck.mjs` → all pass, no type errors.
- [ ] **Step 5: Commit** `feat: Snap Assist decisions (zones, order, candidates, card grid)`.

### Task 2: The `snapAssist` setting

**Files:**
- Modify: `contents/config/main.xml` (new entry before `debugLog`), `contents/ui/config.ui` (new "Snap Assist" QGroupBox between the "Zone overlay" and "Troubleshooting" groups, checkbox `kcfg_snapAssist`), `contents/ui/main.qml` (`readonly property bool snapAssist: readSetting("snapAssist", false)` next to the other settings), `README.md` (settings table row; a short "Snap Assist" paragraph placeholder is NOT added here, docs come in Task 6), `tests/settings.test.mjs` (only if its tables need the new key listed)
- Test: `tests/settings.test.mjs`, `tests/config_ui_load.py`

**Interfaces:**
- Produces: `snapAssist` (bool property on the Dialog, false by default) for Task 3.

- [ ] **Step 1:** Add the key to the README settings table (default `false`) only, run `node --test tests/settings.test.mjs` → fails (README lists a key `main.xml`/`config.ui`/`main.qml` lack).
- [ ] **Step 2:** Add the kcfg entry (`<entry name="snapAssist" type="Bool"><label>…</label><default>false</default></entry>`), the group and checkbox with tooltip, and the main.qml property.
- [ ] **Step 3: Run** `node --test tests/*.test.mjs` and `QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py` → pass.
- [ ] **Step 4: Commit** `feat: Snap Assist setting (off by default)`.

### Task 3: Snap detection and the assist lifecycle in main.qml

**Files:**
- Modify: `contents/ui/main.qml`
- Test: `tests/lifecycle.test.mjs` (extend the fake KWin: `Tile` objects with `manage(w)` returning true unless the window is marked unmanageable, recording calls and setting `w.tile`; `Workspace.raiseWindow`; `windowActivated`, `currentDesktopChanged`, `screensChanged` signals; per-window `requestedTileChanged`)

**Interfaces:**
- Consumes: Task 1 functions; Task 2 `snapAssist`; existing `quickTilesOf`, `quickZoneFor`, `desktopFor`, `connectSignal`, `zoneRect`/tile `absoluteGeometry`.
- Produces for Task 4 (Dialog-level, 4-space indent):
  - state: `assistActive: bool`, `assistScreen`, `assistDesktop`, `assistSnapped`, `assistTiles` (the quick tiles object), `assistEmpty: var` (array of `{id: string, rect: {x,y,width,height}}`, reading order, global px from each tile's `absoluteGeometry`), `assistWindows: var` (offered windows, stacking order top first), `assistPlaced: var` (windows placed this assist, in order).
  - `placeInZone(window, zoneId) -> bool` — `assistTiles[zoneId].manage(window)`; on true `Workspace.raiseWindow(window)`, push to `assistPlaced`, `refreshAssist()`; on false drop the window from `assistWindows`, `refreshAssist()`; returns the manage result.
  - `endAssist(reason: string)` — clears all assist state (`assistActive=false` frees the components); if `reason === "done"` and `assistPlaced` is non-empty, activates its last entry. `debugLog` line with the reason.
- Internal (names fixed so tests can drive them): `onSnap(window, source, cardZones)` (source `"card"`/`"kwin"`; starts/restarts `assistTimer`, interval 150 ms, remembering the latest snap only), `openAssist()` (on timer: requires `snapAssist`, no drag, window still in a quick tile; computes zones with `Logic.assistZones` from the tiles' windows on `desktopFor(screen)` that are not minimized; candidates with `Logic.isAssistCandidate` over `Workspace.stackingOrder` reversed; opens only with ≥1 zone and ≥1 window), `refreshAssist()` (recompute; `endAssist("done")` when no zone or no window is left after a placement, `endAssist("empty")` if nothing was placed), `assistOwnTileChange` guard flag set around `manage`.
- Snap sources: popup — `onDrop` keeps the card's zone ids in a new `pendingCardZones`; `onCommit` calls `onSnap(window, "card", pendingCardZones)` right after `Workspace[slot]()` only if `window.tile` is then a quick tile (the slot ran). KWin drag — `handledByKWin` records `kwinSnapWindow` when the window's requested tile is a quick tile; `onDrop` (after its existing handling) calls `onSnap(window, "kwin", [])` for it. Keyboard — every window's `requestedTileChanged` (new handler beside `handledByKWin`) compares the window's previous quick zone (a map keyed by `internalId`) with the new one; with no drag and `Logic.isKeyboardSnap(prev, now)` and not `assistOwnTileChange` → `onSnap(window, "kwin", [])`.
- End triggers: `Workspace.windowActivated(w)` with `w` not in `assistPlaced` → `endAssist("focus")`; `currentDesktopChanged` for `assistScreen` → `"desktop"`; `screensChanged` → `"screens"`; `onDragStarted` → `"drag"`; `assistSnapped`'s `requestedTileChanged` (not ours) or removal → `"snapped"`; reconfigure with `snapAssist` false → `"setting"`; a new snap → ends the open assist and starts the new one; a removed offered window leaves `assistWindows` (then `refreshAssist()`).

- [ ] **Step 1: Write failing lifecycle tests** (each a `test()`): `popup drop opens the assist on the other zones`, `KWin edge snap opens the assist`, `keyboard snap opens the assist, a move to another monitor in the same zone does not`, `setting off opens nothing`, `no other window opens nothing`, `clicking a card places it with Tile.manage and raises it without activating`, `filling the last zone activates the last window placed`, `a focus change to another window ends it with nothing activated`, `focus moving to a placed window does not end it`, `desktop switch, new drag and the snapped window leaving its tile end it`, plus the five Review Focus tests above. Assert on `manage` calls, `raiseWindow` calls, `Workspace.activeWindow`, `assistActive`, `assistEmpty` ids, `assistWindows`.
- [ ] **Step 2: Run** `node --test tests/lifecycle.test.mjs` → the new tests fail.
- [ ] **Step 3: Implement** in main.qml per the interfaces (no visible UI yet: `assistActive` only).
- [ ] **Step 4: Run** `node --test tests/*.test.mjs`, `node tests/typecheck.mjs`, `/opt/kso-tools/bin/pyside6-qmllint contents/ui/main.qml` (no new warning types vs. before) → pass.
- [ ] **Step 5:** Mutation check: in a `KSO_ROOT` copy, drop the `assistOwnTileChange` guard → a test fails; activate on every placement → a test fails. Note results in the report.
- [ ] **Step 6: Commit** `feat: Snap Assist lifecycle (snap detection, placement, ending)`.

### Task 4: The assist windows and cards

**Files:**
- Create: `contents/ui/components/SnapAssist.qml` (an `Item` hosting an `Instantiator` of zone windows and the drag-copy window), `contents/ui/components/AssistCard.qml` (one card)
- Modify: `contents/ui/main.qml` (a `Loader { active: assistActive; sourceComponent: SnapAssist {…} }` wired to Task 3's state and functions)
- Modify: `tests/kwin/scenarios.py` (helpers `assist_windows(sb)` → assist windows by title, and the core scenarios below)

**Interfaces:**
- Consumes: `assistEmpty`, `assistWindows`, `placeInZone(window, zoneId)`, `endAssist(reason)` from Task 3; `Logic.assistCardGrid` and the `ASSIST_*` constants from Task 1.
- `SnapAssist` properties: `zones` (= `assistEmpty`), `windows` (= `assistWindows`); signals `picked(var window, string zoneId)` → `placeInZone`, `dismissed()` → `endAssist("click")`.
- Zone windows: one per entry in `zones`, a QtQuick `Window` (flags `Qt.BypassWindowManagerHint | Qt.FramelessWindowHint`, no `Qt.Popup`/`Qt.ToolTip`, transparent colour), geometry = the zone rect, title `kde-snap-overlay assist <zoneId>`, drawing the highlight look (Global Constraints). A press-and-release on a zone window outside any card → `dismissed()`. The first zone window (`zones[0]`) hosts the card grid: `Logic.assistCardGrid(windows.length, width, height)`, centred, a `Flickable` when `scroll`.
- `AssistCard`: `KWin.WindowThumbnail { client: window }` over the window's icon (`window.icon`, shown large in the picture area, so a card without OpenGL still shows the icon) and its caption (elided, one line); hover lights it; click → `picked(window, zones[0].id)`; drag (after a small threshold) shows the drag copy and, on release over another zone window's rect (global cursor `Workspace.cursorPos` against `zones[i].rect`), `picked(window, zones[i].id)`; released elsewhere → nothing.
- Drag copy: one output-only window (title `kde-snap-overlay assist drag`, input-transparent: `PlasmaCore.Dialog` with `outputOnly: true` or a `Window` with `Qt.WindowTransparentForInput`) following the cursor while a card is dragged; the zone under the cursor draws its fill stronger (alpha `OVERLAY_BORDER_ALPHA`) while hovered during a drag.

- [ ] **Step 1: Write failing `tests/kwin` scenarios** (in `SCENARIOS`, each checking its setup): `s_assist_popup_columns` (snapAssist on; windows A, B, C on one monitor; drag A onto the popup's columns left zone → an assist window titled `… right` covers the right half; click the first card → that window is in KWin's right tile, no assist windows remain, it is the active window); `s_assist_quadrants_moves_on` (drop on quadrants top-left with three other windows → three zones; two clicks fill two; the cards are then in the remaining zone; the third click ends it and activates the last); `s_assist_drag_card_to_zone` (quadrants; drag the first card to the bottom-right zone → that window lands there); `s_assist_click_empty_zone_ends` (a click on an empty zone outside the cards ends it, nothing moves); `s_assist_off_by_default` (no `snapAssist` in config; popup snap → no assist window).
- [ ] **Step 2: Run** `python3 -I tests/kwin/scenarios.py -k assist` → fail.
- [ ] **Step 3: Implement** the components and the Loader.
- [ ] **Step 4: Run** the assist scenarios, then the full `python3 -I tests/kwin/scenarios.py` (all pass, existing ones unchanged), `node --test tests/*.test.mjs`, qmllint on the new files (only the known import/unqualified warning types).
- [ ] **Step 5:** Mutation check: give the zone windows `Qt.WindowTransparentForInput` in a `KSO_ROOT` copy → `s_assist_click_empty_zone_ends` fails; offer the card in zone 0 but place into the hovered zone wrongly (e.g. always zone 0) → `s_assist_drag_card_to_zone` fails.
- [ ] **Step 6: Commit** `feat: Snap Assist windows and cards`.

### Task 5: Real-KWin coverage for every snap source, focus follows mouse and monitors

**Files:**
- Modify: `tests/kwin/scenarios.py`, `tests/kwin/sandbox.py` (only if a helper is missing, e.g. `KEY_LEFTMETA`/`KEY_LEFT`/`KEY_UP` constants and a `shortcut(*keys)` helper pressing then releasing in reverse)
- Modify: `contents/ui/main.qml` or the components only to fix what these scenarios expose

**Interfaces:**
- Consumes: Task 4's `assist_windows(sb)` helper and titles.

- [ ] **Step 1: Write the scenarios:** `s_assist_kwin_edge_snap` (drag A to the left screen edge, KWin tiles it → assist on the right half); `s_assist_meta_arrow` (Meta+Left on the active window → assist; then Meta+Shift+Right moving it to the other monitor in the same zone → no new assist; skip with a clear message only if the sandbox cannot deliver the shortcut, and say so in the report); `s_assist_successive_snaps` (Meta+Left then Meta+Up quickly → one assist, zones of the top-left snap); `s_assist_other_monitor_windows_not_offered` (two monitors, windows on both → cards only for the snapped monitor's windows; assist windows only on that monitor); `s_assist_per_output_desktops` (per-output desktops like the owner's: an offered window must be on the snapped monitor's current desktop); `s_assist_ffm_cross_to_cards` (`windows_config={"FocusPolicy": "FocusFollowsMouse"}`; a window behind the empty half; move the pointer from the snapped window across the empty zone to a card → the assist stays and the window behind does not become active; click the card → placed; with quadrants, the placed window under the pointer does not end the assist); `s_assist_ffm_other_window_ends` (FFM; move onto another, non-empty-zone window → the assist ends, nothing placed); `s_assist_click_other_window_works` (click-to-focus; click a visible part of another window outside the empty zones → that window is active and the assist is gone); `s_assist_desktop_switch_ends`; `s_assist_thumbnails_freed` (after the assist ends no assist windows exist and the log shows no thumbnail warnings).
- [ ] **Step 2: Run** them → fix main.qml/components until they pass; full scenario run passes.
- [ ] **Step 3:** Mutation check: end the assist on every `windowActivated` (ignore `assistPlaced`) in a copy → the FFM quadrants check fails; let the keyboard path ignore `isKeyboardSnap` → the Meta+Shift+Right check fails.
- [ ] **Step 4: Commit** `test: Snap Assist in a real KWin (sources, focus follows mouse, monitors)`.

### Task 6: Docs

**Files:**
- Modify: `README.md` (a "Snap Assist" section: what it does, opt in via the settings page, mouse only, how it ends, the known limits: a click inside the window that has the focus doesn't end it, other tiling tools that quick-tile windows open it too, no picture without OpenGL compositing, this monitor and desktop only), `CHANGELOG.md` (`[Unreleased]`: the feature, opt in; test counts), `docs/architecture.md` (repo map rows for the new components and tests; a "Snap Assist" contract bullet set mirroring the spec's rules; Known limitations), `docs/kwin-notes.md` (the spec's "KWin facts" section, with source refs from `.superpowers/stage3/research-3a.md`, plus anything Tasks 3–5 observed), `CONTRIBUTING.md` (counts/commands if they changed), `tests/kwin/README.md` (assist helpers)

- [ ] **Step 1:** Write the docs; check every number (unit test count from `node --test`, scenario count from the runner) against a fresh run.
- [ ] **Step 2: Run** the full verification set from CONTRIBUTING (unit, typecheck, form load, qmllint, shellcheck if scripts changed, pyflakes, all scenarios) → pass.
- [ ] **Step 3: Commit** `docs: Snap Assist in the README, CHANGELOG, contract and KWin notes`.
