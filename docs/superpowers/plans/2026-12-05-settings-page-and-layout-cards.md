# Settings Page and Layout Cards Implementation Plan (stage 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A settings page in KWin's own script settings dialog, settings that re-apply when KWin reconfigures, and seven native layout cards that wrap into balanced rows on narrow screens, delivered to the owner as a preview build (the 1.10.0 release waits until the owner asks; owner's instruction 2026-12-05).

**Architecture:** Pure logic stays in `contents/code/main.js` (card catalogue, flag parsing, card grid, card origins, per-card hit testing), JSDoc-typed and type-checked; `contents/ui/main.qml` wires it (settings read through one revision-aware helper, selection tracked as card + zone, the band including the popup); `Selector.qml` places cards with the same origin function the hit test uses. The settings page is KWin's generic scripted config: `metadata.json` key, `contents/config/main.xml`, `contents/ui/config.ui`.

**Tech Stack:** KWin 6 declarative script (QML + JavaScript), Qt Designer `.ui` (Qt widgets), KConfigXT XML; tests: Node 22 `node:test`, TypeScript 6.0.3 `tsc` (checkJs), Python 3 + PySide6 (container only), the `tests/kwin` headless KWin bed.

**Spec:** `docs/superpowers/specs/2026-12-05-settings-page-and-layout-cards-design.md` (approved 2026-12-05). Read it before any task.

## Global Constraints

- Native first: only KWin's own mechanisms (generic scripted config, `Options.configChanged`, quick tiling slots). No new runtime dependency.
- All development and test commands run in the `dev` distrobox: `distrobox enter dev -- bash -c 'cd ~/Projects/kde-snap-overlay && <command>'`. Nothing is installed on the host; `dev/preview.sh` is the only host step and needs the owner's go-ahead.
- Settings live in kwinrc `[Script-kde-snap-overlay]`; `main.xml` uses `<group name="">`; existing keys and defaults are unchanged: `activationDistance` 150 (100–400), `activationMargin` 60 (0–500), `showDistance` 75, `topGap` 25, `peekHeight` 15 (10–78), `highlightDelay` 150 (0–500), `overlayFadeIn` 200 (0–1000), `highlightOpacity` 50 (5–100), `debugLog` false.
- New keys, catalogue order and defaults: `layoutColumns` true, `layoutRows` true, `layoutQuadrants` true, `layoutLeftHalfRightQuarters` false, `layoutRightHalfLeftQuarters` false, `layoutTopHalfBottomQuarters` false, `layoutBottomHalfTopQuarters` false. None enabled → the first three.
- Cards stay 130 × 70, gap 10, padding 14. Rows only when the screen is too narrow; balanced (`rows = ceil(n / maxCols)`, `cols = ceil(n / rows)`); a shorter last row centred; popup centred; no scrolling; no "cards per row" setting.
- Behaviour for users who never open the settings page must not change.
- Every behaviour change gets a test that fails on the broken variant (mutation check, `KSO_ROOT=<copy>`); reveal and multi-monitor changes also get a `tests/kwin` scenario.
- `main.qml` functions the harness extracts stay at 4-space indent; `Connections` and other non-Item children go in the inner `Item`, never directly in a `PlasmaCore.Dialog` (its default property takes only its content).
- Git: work on `feat/settings-and-layouts`; conventional subjects with an explanatory body; end messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; push, PR and merge only with the owner's go-ahead; PRs merge with a merge commit.

## Review Focus

1. **Cards change while a drag is in progress** (a reconfigure mid-drag): a stale `highlightedLayout` must never light or snap a zone of a card that moved; expected: selection cleared when the card list or grid shape changes. Test in Task 3.
2. **Hand-edited card flags** (`yes`, `1`, `0`, empty, `TRUE`): expected: `true`/`"true"`/`1`/`"1"` enable, `false`/`"false"`/`0`/`"0"` disable, anything else falls back to that card's default. Test in Task 2.
3. **A screen narrower than a single card** (very high scaling): expected: one column, every card reachable, no division by zero. Test in Task 2.
4. **Screen change mid-drag that changes the grid** (hotplug, moving to a narrower monitor): expected: the popup re-wraps for the new screen and the selection is cleared. Test in Task 3 (unit) and Task 4 (scenario).
5. **A two-row popup under a monitor stacked above** (shared top edge): expected: still fully hidden above every monitor while retracted. Test in Task 4.

---

## Milestone 1: settings that re-apply on reconfigure

### Task 1: Re-read settings when KWin reconfigures

Skills: superpowers:test-driven-development, qt-development-skills:qt-qml (QML practices), superpowers:verification-before-completion.

**Files:**
- Modify: `contents/ui/main.qml` (settings block, lines 41-87; the inner `Item` for the `Connections`)
- Modify: `tests/lifecycle.test.mjs` (settings extraction, harness scope, new tests)
- Modify: `tests/kwin/scenarios.py`, `tests/kwin/sandbox.py` (new scenario and a config helper)

**Interfaces:**
- Produces (main.qml): `property int configRevision: 0`; `function readSetting(key, fallback)` (reads `configRevision`, returns `KWin.readConfig(key, fallback)`); `function onSettingsChanged()` (increments `configRevision`); `Connections { target: Options; function onConfigChanged() { popup.onSettingsChanged() } }` in the inner `Item`. Every `KWin.readConfig(` in the settings block becomes `readSetting(`.
- Produces (sandbox.py): `Sandbox.set_script_config(**values)` (writes keys into the sandbox kwinrc `[Script-kde-snap-overlay]` with `kwriteconfig6` under the sandbox env) and `Sandbox.reconfigure()` (calls `org.kde.KWin /KWin org.kde.KWin.reconfigure`).

- [ ] **Step 1: Prove today's behaviour in a real KWin (failing scenario).** Add `s_settings_apply_on_reconfigure`: start with defaults, set `activationMargin=0` with `set_script_config`, call `reconfigure()`, then drag to the band 30 px left of the popup (inside the old 60 px margin, outside a 0 px one) and `check()` the popup stays hidden. Precondition `check()`: before the change, the same point reveals the popup.
- [ ] **Step 2: Run it; expected FAIL** ("popup peeks, expected hidden") on today's code: `python3 -I tests/kwin/scenarios.py -k settings_apply`.
- [ ] **Step 3: Harness tests (failing).** In `tests/lifecycle.test.mjs`, model bindings as cached on `configRevision` (a setting re-evaluates only when `configRevision` changed since its last read), give the fake scope `readSetting`, and add:
  - `settings re-evaluate after onSettingsChanged`: change the fake config's `activationMargin` to 100, call `rt.onSettingsChanged()`, expect `rt.get('activationMargin') === 100`; before the call it is still 60.
  - `main.qml connects Options.configChanged to onSettingsChanged`: a static check on the QML text (`target: Options` and `onSettingsChanged()` inside the same `Connections`).
- [ ] **Step 4: Run; expected FAIL** (harness drift: `readSetting` / `onSettingsChanged` missing): `node --test tests/*.test.mjs`.
- [ ] **Step 5: Implement the Interfaces in `main.qml`.**
- [ ] **Step 6: Run unit tests, type check and the scenario; expected PASS:** `node --test tests/*.test.mjs && node tests/typecheck.mjs && python3 -I tests/kwin/scenarios.py -k settings_apply`.
- [ ] **Step 7: Mutation check.** In a `KSO_ROOT` copy, delete the `Connections` block: the static harness test and `s_settings_apply_on_reconfigure` must fail.
- [ ] **Step 8: Record the KWin facts** (settings dialog storage, no reload after the dialog, `Options` singleton, `configChanged` on reconfigure) in `docs/kwin-notes.md`, citing the functions named in the spec.
- [ ] **Step 9: Commit** (`fix: re-read settings when KWin reconfigures`; body: the README's reconfigure claim was false until now).

---

## Milestone 2: the card catalogue and grid (pure logic)

### Task 2: Catalogue, flags, enabled cards, grid shape, card origins

Skills: superpowers:test-driven-development; type check with `node tests/typecheck.mjs`.

**Files:**
- Modify: `contents/code/main.js`
- Create: `tests/layouts.test.mjs`
- Modify: `tests/quicktiles.test.mjs` (only if `ZONE_IDS` moves)

**Interfaces:**
- Produces (main.js, all JSDoc-typed):
  - `var LAYOUTS` — seven `LayoutDef` (`{id, zones: [{id, slot}]}`) in the spec's catalogue order and zone order, slots `slotWindowQuickTile<Zone>`.
  - `var ZONE_IDS` — the eight quick zone ids, fixed: `left, right, top, bottom, topLeft, topRight, bottomLeft, bottomRight` (`quickTilesOf` keeps using its length).
  - `var ZONE_SLOTS` — `Object<string, string>` zone id → slot; `zoneSlot(zoneId)` reads it. `ZONES`, `ZoneInfo` and `zoneIndexInLayout` are removed.
  - `var LAYOUT_KEYS` — the seven config keys in catalogue order; `var LAYOUT_DEFAULTS` — `[true, true, true, false, false, false, false]`; `var DEFAULT_LAYOUT_COUNT = 3`.
  - `function settingFlag(value: *, fallback: boolean): boolean`.
  - `function enabledLayouts(flags: Array<*>): LayoutDef[]` — `flags[i]` is the raw config value for `LAYOUTS[i]`, parsed with `settingFlag(flags[i], LAYOUT_DEFAULTS[i])`; none → `LAYOUTS.slice(0, DEFAULT_LAYOUT_COUNT)`.
  - `function cardGrid(count: number, areaWidth: number, cardW: number, gap: number, chrome: number): {cols: number, rows: number}` — `maxCols = max(1, floor((areaWidth - chrome + gap) / (cardW + gap)))`, `rows = ceil(count / maxCols)`, `cols = ceil(count / rows)`; `count < 1` is treated as 1.
  - `function cardOrigin(index: number, count: number, cols: number, cardW: number, cardH: number, gap: number): {x: number, y: number}` — row `floor(index / cols)`, column `index % cols`, `x` shifted right by `(cols - inRow) * (cardW + gap) / 2` for a shorter last row.

- [ ] **Step 1: Write the failing tests** in `tests/layouts.test.mjs` (load `main.js` like `reveal.test.mjs`, honouring `KSO_ROOT`):
  - `catalogue: seven cards in order, every zone a quick zone with its slot` — ids in spec order; each zone id in `ZONE_IDS`; `zoneSlot('topRight') === 'slotWindowQuickTileTopRight'`.
  - `catalogue: each card's zones are disjoint and cover the screen` — via `zoneRectFrac(id, 0.5, 0.5)` areas summing to 1 with no overlap, and again at splits 0.3/0.7.
  - `settingFlag parses hand-edited values` — `true, 'true', 1, '1'` → true; `false, 'false', 0, '0'` → false; `'yes', '', 'TRUE', undefined, null` → the fallback.
  - `enabledLayouts: defaults, any subset, none → first three` — defaults give `columns, rows, quadrants`; `[false, false, false, true, false, false, true]` gives `leftHalfRightQuarters, bottomHalfTopQuarters`; all false gives the first three.
  - `cardGrid: one row when it fits, balanced rows when not` — `(7, 1920, 130, 10, 64)` → `{cols: 7, rows: 1}`; `(7, 960, 130, 10, 64)` → `{cols: 4, rows: 2}`; `(3, 960, …)` → `{cols: 3, rows: 1}`.
  - `cardGrid: never below one column` — `(7, 100, 130, 10, 64)` → `{cols: 1, rows: 7}`; `(0, 1920, …)` → `{cols: 1, rows: 1}`.
  - `cardOrigin: rows and a centred last row` — 7 cards, 4 cols: index 3 → `{x: 420, y: 0}`; index 4 → `{x: 70, y: 80}` (one half-step in); index 6 → `{x: 350, y: 80}`.
- [ ] **Step 2: Run; expected FAIL** (`LAYOUTS` has three entries; functions undefined): `node --test tests/layouts.test.mjs`.
- [ ] **Step 3: Implement the Interfaces in `main.js`**, keeping `.pragma library`, semicolons and JSDoc on every new function and var.
- [ ] **Step 4: Run all unit tests and the type check; expected PASS** (the lifecycle harness still passes: `main.qml` is untouched in this task, and `zoneIndexInLayout` is still referenced by `Selector.qml` until Task 3, so keep a temporary `zoneIndexInLayout` shim if the harness or QML needs it, removed in Task 3).
- [ ] **Step 5: Mutation check:** in a `KSO_ROOT` copy, make `enabledLayouts` return `[]` when none is enabled → `enabledLayouts: defaults, any subset, none → first three` fails; make `cardGrid` use `cols = maxCols` → the balanced-rows test fails.
- [ ] **Step 6: Commit** (`feat: layout card catalogue, flags and the card grid (logic)`).

---

## Milestone 3: the popup shows the chosen cards, in rows

### Task 3: Per-card selection, card placement and the chosen cards

Skills: superpowers:test-driven-development, qt-development-skills:qt-qml; after the task, qt-development-skills:qt-qml-review on the diff (`--diff=HEAD~1..HEAD`).

**Files:**
- Modify: `contents/code/main.js` (`zoneRectInPopup`, `hitTestZones`)
- Modify: `contents/ui/main.qml` (state, `onTick` selection, `clearZoneState`, Selector wiring, the `layouts`/`grid` properties)
- Modify: `contents/ui/components/Selector.qml`, `contents/ui/components/Indicator.qml`
- Modify: `tests/lifecycle.test.mjs` (fake Selector, helpers, tests), `tests/quicktiles.test.mjs` if needed
- Modify: `tests/kwin/scenarios.py` (`zone_point` for any card and row)

**Interfaces:**
- Consumes: Task 2's `LAYOUTS`, `LAYOUT_KEYS`, `LAYOUT_DEFAULTS`, `enabledLayouts`, `cardGrid`, `cardOrigin`; Task 1's `readSetting`.
- Produces (main.js):
  - `function zoneRectInPopup(layouts: LayoutDef[], layoutIndex: number, zoneId: string, cols: number, popupX: number, popupY: number, cardW: number, cardH: number, gap: number, pad: number, hs: number, vs: number): Rect` — card position from `cardOrigin(layoutIndex, layouts.length, cols, …)`.
  - `function hitTestZones(layouts: LayoutDef[], cols: number, posX: number, posY: number, popupX: number, popupY: number, cardW: number, cardH: number, gap: number, pad: number, hs: number, vs: number): {layout: number, zone: string} | null` — cards in index order, zones in each card's order.
- Produces (main.qml): `readonly property var layouts` (from `enabledLayouts` over `readSetting(LAYOUT_KEYS[i], LAYOUT_DEFAULTS[i])`); `readonly property var grid` (`cardGrid(layouts.length, screenArea.width, cardW, gap, 2 * pad + frameWidth + 20)`, side margin 10 each side); `property int highlightedLayout: -1` (reset with `highlightedZone` in `clearZoneState`; also cleared when `layouts` or `grid` change, via `onLayoutsChanged` / `onGridChanged` calling `clearZoneState()`). `highlightedZone`, `overlayZone`, `dwellCandidate` stay zone ids.
- Produces (Selector.qml): properties `layouts`, `cols`, `highlightedLayout`, `highlightedZone`; cards positioned with `Logic.cardOrigin`; `implicitWidth = cols × cardW + (cols − 1) × gap + 2 × pad + extraLeft`, `implicitHeight = rows × cardH + (rows − 1) × gap + 2 × pad + extraTop` with `rows = ceil(layouts.length / cols)`. A card's `activeZone` is the zone's index in that card when the card's index equals `highlightedLayout`, else −1.

- [ ] **Step 1: Write the failing tests.**
  - `tests/layouts.test.mjs`: `hitTestZones finds the zone on the card under the cursor` (enable quadrants and left-half-right-quarters; a point on the second card's `topRight` returns `{layout: 1, zone: 'topRight'}`, the same zone on card 0 returns `{layout: 0, …}`); `hitTestZones reaches the second row` (7 cards, 4 cols: a point in card 5's `bottomLeft` returns `{layout: 5, zone: 'bottomLeft'}`); `zoneRectInPopup matches cardOrigin` for every card of a 7-card, 4-column grid.
  - `tests/lifecycle.test.mjs` (fake Selector built from the same `cardOrigin`; a helper `overZone(rt, layoutIndex, zoneId)` replaces `overTopRight`):
    - `drop on a half + quarters card snaps with the zone's slot` — enable `layoutLeftHalfRightQuarters`, hover its `left`, drop: `slotWindowQuickTileLeft`; hover its `topRight`: `TopRight`.
    - `only the hovered card is highlighted` — `highlightedLayout` equals the hovered card; the same zone id on another card is not it.
    - `defaults: the three cards, one row` — no new keys set: `layouts.map(l => l.id)` is `columns, rows, quadrants`, `grid` is `{cols: 3, rows: 1}`.
    - `a reconfigure that changes the cards clears the selection` (Review Focus 1) — hover a zone, set a card flag, `onSettingsChanged()`: `highlightedZone === ''`, `highlightedLayout === -1`, no snap on drop.
    - `moving to a narrower screen re-wraps and clears the selection` (Review Focus 4) — two screens, 1920 and 960 wide, 7 cards: `grid` changes from 7×1 to 4×2 on crossing, selection cleared.
- [ ] **Step 2: Run; expected FAIL**: `node --test tests/*.test.mjs`.
- [ ] **Step 3: Implement the main.js functions; remove the `zoneIndexInLayout` shim.**
- [ ] **Step 4: Implement main.qml, Selector.qml and Indicator.qml per the Interfaces** (the 6 px hysteresis uses `zoneRectInPopup` of the highlighted card and zone; a hit commits both `highlightedLayout` and `highlightedZone`).
- [ ] **Step 5: Update `tests/kwin/scenarios.py`**: `zone_point(p, zone, layout_index=…, cards=…, h, v)` computes the card origin with a Python port of `cardOrigin` and the popup's measured geometry; existing calls keep working with the default three cards.
- [ ] **Step 6: Run everything; expected PASS:** `node --test tests/*.test.mjs && node tests/typecheck.mjs && /opt/kso-tools/bin/pyside6-qmllint contents/ui/main.qml contents/ui/components/Selector.qml` (no new warning types against `main`) `&& python3 -I tests/kwin/scenarios.py`.
- [ ] **Step 7: Mutation checks.** (a) Light the zone on every card (ignore `highlightedLayout` in Selector/hit commit) → `only the hovered card is highlighted` fails; (b) drop the selection reset on `layouts`/`grid` change → the Review Focus 1 test fails; (c) lopsided rows in the Selector (positions not from `cardOrigin`) → `zoneRectInPopup matches cardOrigin` or the second-row hit test fails.
- [ ] **Step 8: Run qt-development-skills:qt-qml-review on the task's diff;** fix findings at confidence ≥ 80 or note why not.
- [ ] **Step 9: Commit** (`feat: popup shows the chosen layout cards, selection per card`).

### Task 4: The band includes the popup; scenarios for cards and rows

Skills: superpowers:test-driven-development; `tests/kwin` (CLAUDE.md: reveal and multi-monitor changes get a scenario).

**Files:**
- Modify: `contents/ui/main.qml` (`onTick`: in-band test)
- Modify: `tests/lifecycle.test.mjs`, `tests/reveal.test.mjs`, `tests/kwin/scenarios.py`

**Interfaces:**
- Consumes: Task 3's `grid`, Selector geometry (`zoneSelector.mapToGlobal`, `width`, `height`).
- Produces: in `onTick`, `inBand` is the existing band test **or** the cursor inside the Selector's global rect enlarged by the 6 px leave margin; `hovering` is computed before `inBand` from the same rect.

- [ ] **Step 1: Write the failing tests.**
  - `tests/lifecycle.test.mjs`: `a zone on the second row keeps the popup up and snaps` — screen 960 wide, 7 cards, `activationDistance` 150: hover card 5's `bottomLeft` (below 150 px): `retracted === false`, highlighted, drop snaps `BottomLeft`.
  - `tests/reveal.test.mjs`: `a two-row popup under a stacked monitor stays hidden above every monitor` (Review Focus 5) — `revealPositions` with `popupH` 186 and a monitor directly above: `shared`, `retracted ≤ top - 186 - clearance`.
  - `tests/kwin/scenarios.py`:
    - `s_half_quarters_card` — enable `layoutLeftHalfRightQuarters` (`script_config`), on one and on two monitors: drop on its `topRight` lands in that monitor's top-right quick tile; drop on its `left` in the left half.
    - `s_seven_cards_band` — all seven cards on 1920 px: the popup is about 1006 px wide (±4), 30 px beside it reveals, 100 px beside it does not.
    - `s_rows_on_narrow_screen` — one output rescaled to 200 % (`sb.layout(**{"Virtual-0": {"scale": 2}})`, 960 px logical), seven cards: the popup's height shows two rows, it stays within the output, hovering card 5's `bottomLeft` keeps it up and the drop tiles bottom-left.
- [ ] **Step 2: Run; expected FAIL** (the second-row tests: popup retracts below 150 px).
- [ ] **Step 3: Implement the Interfaces in `onTick`.**
- [ ] **Step 4: Run everything; expected PASS:** `node --test tests/*.test.mjs && python3 -I tests/kwin/scenarios.py`.
- [ ] **Step 5: Mutation check:** remove the popup term from `inBand` → the second-row lifecycle test and `s_rows_on_narrow_screen` fail.
- [ ] **Step 6: Commit** (`feat: the trigger band includes the popup, so a second row stays reachable`).

---

## Milestone 4: the settings page

### Task 5: Settings page files and their consistency tests

Skills: superpowers:test-driven-development; zizi-skills:plain-language for the labels, tooltips and the note.

**Files:**
- Modify: `metadata.json` (add `"X-KDE-ConfigModule": "kwin/effects/configs/kcm_kwin4_genericscripted"`)
- Create: `contents/config/main.xml`, `contents/ui/config.ui`
- Create: `tests/settings.test.mjs`, `tests/config_ui_load.py`
- Modify: `.github/pull_request_template.md` (settings checks), `CONTRIBUTING.md` (test table)

**Interfaces:**
- Consumes: the key list in Global Constraints; `LAYOUT_KEYS` / `LAYOUT_DEFAULTS` (Task 2); every `readSetting("<key>", <default>)` in `main.qml` (Task 1).
- Produces: `main.xml` with one `<group name="">` holding all 16 entries (type, default, `<min>`/`<max>` per the spec's table); `config.ui` with a `kcfg_<key>` widget per entry (QCheckBox for Bool, QSpinBox for Int, suffixes `px`/`ms`/`%`), the four groups in the spec's order, the apply note at the top, and tooltips for the clamped values and the `journalctl` command.

- [ ] **Step 1: Write the failing tests.**
  - `tests/settings.test.mjs` (regex parsing, no dependencies): `every main.xml entry has a kcfg_ widget and vice versa`; `main.xml defaults equal the readSetting defaults in main.qml` (parse `readSetting\("(\w+)",\s*([^)]+)\)` and the card defaults from `LAYOUT_DEFAULTS`); `every key main.qml reads is in main.xml`; `main.xml uses one empty group`; `metadata.json declares the generic scripted config module`; `the README settings table lists every key with its default`.
  - `tests/config_ui_load.py` (run with `/opt/kso-tools/bin/python3 -I`, `QT_QPA_PLATFORM=offscreen`): `QUiLoader().load(config.ui)` returns a widget, `errorString()` is empty, and `findChild` finds every `kcfg_` name listed in `main.xml`. Exits non-zero on failure.
- [ ] **Step 2: Run; expected FAIL** (files missing): `node --test tests/settings.test.mjs; QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py`.
- [ ] **Step 3: Create `main.xml`, `config.ui` and the metadata key.**
- [ ] **Step 4: Run; expected PASS** (the README test still fails until Task 6 updates the table: mark it `todo` here and turn it on in Task 6).
- [ ] **Step 5: Check the packaged result:** `./package.sh --force` into a temp copy lists `contents/config/main.xml` and `contents/ui/config.ui`; delete the temp package.
- [ ] **Step 6: Add the two new checks to CONTRIBUTING's test table and the PR template;** CI runs `tests/settings.test.mjs` already via `tests/*.test.mjs`; the form load test is container-only (say so).
- [ ] **Step 7: Commit** (`feat: settings page in KWin's script settings dialog`).

---

## Milestone 5: documentation, review, preview

### Task 6: Documentation

Skills: zizi-skills:plain-language (README), zizi-skills:information-architecture (where the settings section sits in the README).

**Files:**
- Modify: `README.md`, `docs/architecture.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `tests/settings.test.mjs` (enable the README test)

- [ ] **Step 1: README:** a "Settings" section leading with the settings page (where it is; changes apply at the next login or after `qdbus-qt6 org.kde.KWin /KWin reconfigure`; Fedora's `qdbus-qt6`), the key table with the seven card keys, the `kwriteconfig6` example kept, the old false reconfigure claim replaced, and a "Layout cards" note with a pictogram row of the seven cards and the wrapping rule.
- [ ] **Step 2: `docs/architecture.md`:** repo map (`contents/config/main.xml`, `contents/ui/config.ui`, `tests/layouts.test.mjs`, `tests/settings.test.mjs`, `tests/config_ui_load.py`); the `main.qml` organisation list (configRevision/readSetting, highlightedLayout, layouts, grid); the contract clauses from the spec (cards and rows, the band including the popup, selection per card, settings re-read on reconfigure).
- [ ] **Step 3: `CONTRIBUTING.md`:** how to try the settings page (preview, System Settings path, reconfigure), new tests.
- [ ] **Step 4: `CHANGELOG.md` `[Unreleased]`:** settings page, layout cards, rows on narrow screens, settings apply on reconfigure (fixing the old claim), test counts.
- [ ] **Step 5: Enable the README consistency test; run `node --test tests/*.test.mjs`; expected PASS.**
- [ ] **Step 6: Commit** (`docs: settings page, layout cards and rows`).

### Task 7: Whole-branch verification and review

Skills: superpowers:verification-before-completion, superpowers:requesting-code-review, the `code-review` skill (`high`, the branch against `main`), qt-development-skills:qt-qml-review (diff against `main`).

- [ ] **Step 1: Full suite in the container; all must pass:** `node --test tests/*.test.mjs && node tests/typecheck.mjs && QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py && bash -n install.sh package.sh dev/*.sh && shellcheck install.sh package.sh dev/*.sh && /opt/kso-tools/bin/pyflakes tests/kwin/*.py tests/config_ui_load.py && /opt/kso-tools/bin/actionlint .github/workflows/*.yml && python3 -I tests/kwin/scenarios.py`.
- [ ] **Step 2: qmllint against `main`:** no new warning types in `main.qml`, `Selector.qml`, `Indicator.qml`.
- [ ] **Step 3: Rerun every mutation check from Tasks 1, 3 and 4 on the final tree;** each must still fail its test.
- [ ] **Step 4: Run the `code-review` skill at `high` on the branch and qt-qml-review on the diff;** verify each finding against the code; fix confirmed ones (each fix with a test if it changes behaviour); record rejected ones with the reason.
- [ ] **Step 5: Commit fixes** (`fix: …` per finding group).

### Task 8: Preview and the owner's real-session check

Skills: superpowers:verification-before-completion.

- [ ] **Step 1: Run `dev/preview.sh` on the host** (standing approval: the owner asked for a preview install at the end of every stage) (tests in the container, then installs `1.9.0-preview.<commit>`); confirm with `dev/preview.sh --status`.
- [ ] **Step 2: Hand the owner this checklist** (after logging out and back in):
  1. System Settings › Window Management › KWin Scripts › KDE Snap Overlay › Configure opens the page with four groups and the note; values match current settings.
  2. Change `activationMargin`, press OK, run `qdbus-qt6 org.kde.KWin /KWin reconfigure`: the new reach applies without logging out.
  3. Enable all seven cards (OK + reconfigure): one row of seven; each new card snaps into the zone it shows; the same zone on another card does not light up.
  4. Disable every card: the popup shows the first three.
  5. The default three cards behave exactly as in 1.9.0.
- [ ] **Step 3: Fix anything the owner reports** (back to the owning task's tests), then re-preview.

---

## Milestone 6: release 1.10.0 (deferred: only when the owner explicitly asks)

Owner's instruction (2026-12-05): stages end with a preview installed on the owner's system, not a public release. This task runs only when the owner asks for the release.

### Task 9: Release

Skills: superpowers:finishing-a-development-branch; `gh` for GitHub (push with `git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push`, since `git push` alone prompts through ksshaskpass).

- [ ] **Step 1: Bump `metadata.json` to 1.10.0; rename `[Unreleased]` to `[1.10.0] - <date>` with the headline, sections, Requirements and install line; update CLAUDE.md (status, history line, and the 1.9.0 "layouts rejected" note now reversed).**
- [ ] **Step 2: `./package.sh --force`, `git rm` the 1.9.0 package, update the README install file names.**
- [ ] **Step 3: Simulate the release gates locally:** the package matches the source; the notes extract from the 1.10.0 section.
- [ ] **Step 4: Commit `chore: release 1.10.0`, push, open the PR (`gh pr create`), wait for CI (`gh pr checks --watch`), merge with a merge commit, watch `release.yml`, verify the release asset matches the committed package's contents.**
- [ ] **Step 5: Install the release on the host only if the owner asks** (`dev/preview.sh --restore`); KDE Store upload stays with the owner.
