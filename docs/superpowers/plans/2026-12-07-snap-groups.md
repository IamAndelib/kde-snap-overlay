# Snap groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the user brings a quick-tiled window up, raise (never activate) the other windows in the visible top layer of its screen and desktop right behind it, as an opt-in setting "Bring up snapped windows together".

**Architecture:**
- Pure rules in `contents/code/main.js`: which windows count in the stack, who joins the group (reusing `topLayer`), and whether the group is already in place.
- `main.qml` hooks `stackingOrderChanged` on quick-tiled windows, but only while the setting is on. It collects a burst with `Qt.callLater`, and on a real raise of a top-most tiled window calls `Workspace.raiseWindow` on each member and then on the trigger.
- Real-KWin scenarios in `tests/kwin` prove the behaviour, including that side effects bring nothing up.

**Tech Stack:** KWin 6 declarative script (QML + JS with JSDoc types, checked by `tests/typecheck.mjs`), node:test, the Python `tests/kwin` bed.

**Spec:** `docs/superpowers/specs/2026-12-07-snap-groups-design.md` (owner-approved; decisions 1–3 are the owner's, 4–9 approved with it).

**Branch:** `feat/snap-groups`, cut from `feat/snap-assist` after the pressure-test and performance plan (`docs/superpowers/plans/2026-12-07-snap-assist-pressure-and-performance.md`) has landed there. If that plan's Task 3 introduced a pattern for lazy per-window hookups, follow it instead of the map described in Task 2.

## Global Constraints

- **Setting:**
  - key `snapGroups`, Bool, default `false`;
  - label "Bring up snapped windows together";
  - in a new settings group "Snapped windows", placed after "Snap Assist" and before "Troubleshooting";
  - tooltip, verbatim: "When you bring up a snapped window (a click, its taskbar entry or Alt+Tab), the windows snapped beside it on that screen come up behind it. Only the window you picked gets the focus."
- **Never activate:** only `Workspace.raiseWindow`. The script sets no `activeWindow`.
- **Trigger:** a group raise happens only when a quick-tiled window's `stackingOrder` index went up since the script last saw it, and it is now the top-most window of the group stack on its output and desktop (spec decision 3).
  - Closing, minimizing or moving a window above it, a new window appearing, and fresh snaps trigger nothing.
- **Members:** the quick-tiled, non-minimized windows of `topLayer(triggerZone, tiled).windows`. Floating, maximized, minimized and custom-tiled (Meta+T) windows are never triggers or members.
- **Group stack (spec decision 9):** counts windows with `normalWindow` true, not keep-above, not skip-switcher, not ours, on the trigger's output and current desktop (all-desktops windows included), not minimized. A transient counts as its main window (`transientFor`, followed to the top). Docks, notifications, OSDs, launchers and the desktop are ignored.
- **Suspended:** while `assistActive`, while `assistOwnTileChange`, and while `dragging`.
- **Idle cost:** with `snapGroups` off, no `stackingOrderChanged` connection exists on any window.
- **Debug:** one line per group raise, `[kde-snap-overlay] group raise <trigger caption> + <n>`, with no string built when `debugLog` is off.
- **Process:**
  - KWin facts verified in `Plasma/6.8` source and recorded in `docs/kwin-notes.md`;
  - every behaviour test mutation-checked (CONTRIBUTING);
  - docs in step;
  - commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
  - commands run in the distrobox `dev`;
  - never run install.sh or dev/preview.sh against the real home;
  - nothing outward.

## Review Focus

1. **Many windows restacking at once:** KWin reindexes every window on one raise, so N signals arrive and the group pass must still run once (Task 2's `group pass runs once per burst`).
2. **A trigger or member closed between the signal and the deferred pass:** no throw, and no raise of a closed window (Task 2's `group pass survives a closed window`).
3. **The setting turned off with hooks live, or on with windows already tiled:** hooks dropped or added at once (Task 2's `reconfigure connects and disconnects`).
4. **A keep-above floating window over the group** stays above (Task 3's `s_group_keep_above_stays`).
5. **Two screens sharing one desktop:** a raise on one screen moves nothing on the other (Task 3's `s_group_other_screen_untouched`).

---

### Task 1: Pure group rules

**Files:**
- Modify: `contents/code/main.js` (next to `topLayer`)
- Create: `tests/groups.test.mjs` (same harness style as `tests/assist.test.mjs`)
- Modify: `CONTRIBUTING.md` (suite list and count)

**Interfaces:**
- Consumes: `topLayer(snappedZone, tiled)` → `{zones, windows}` (existing; `tiled` is `{window, zone}` from the top of the stack).
- Produces:
  - `groupStack(order: AssistWindow[], ctx: {output: any, desktop: any, isOwn: function(any): boolean}) -> AssistWindow[]`. `order` is `Workspace.stackingOrder` (bottom first). The result is the counting windows **top first**, transients replaced by their main window, each window once (at its highest position).
  - `groupToRaise(triggerZone: string, tiled: {window: AssistWindow, zone: string}[]) -> AssistWindow[]`. The members, **lowest first**. `tiled` comes from the top of the stack without the trigger.
  - `isGroupInPlace(stack: AssistWindow[], trigger: AssistWindow, members: AssistWindow[]) -> boolean`. True when `stack[0] === trigger` and `stack[1..members.length]` holds exactly the members, in any order.
  - Extend the `AssistWindow` typedef with `keepAbove?`, `transient?`, `transientFor?`.

- [ ] **Step 1: Write the failing tests in `tests/groups.test.mjs`:**
  - `groupToRaise: two halves`: `groupToRaise('left', [{window:B, zone:'right'}])` deep-equals `[B]`.
  - `groupToRaise: the owner's layered case`: trigger D at `topLeft`; tiled from the top is `[{C,'right'}, {A,'left'}]`. The result is `[C]` (A is covered by D).
  - `groupToRaise: a covered window brought up brings its own layer`: trigger B at `right`; tiled from the top is `[{Chat,'right'}, {E,'left'}]`. The result is `[E]` (Chat is covered by B).
  - `groupToRaise: quarters, lowest first`: trigger at `topLeft`; tiled from the top is `[{X,'topRight'}, {Y,'bottomLeft'}, {Z,'bottomRight'}]`. The result is `[Z, Y, X]`.
  - `groupToRaise: nothing beside it`: `groupToRaise('left', [])` is `[]`.
  - `groupStack` tests:
    - `drops minimized, keep-above, skip-switcher, non-normal and own windows`;
    - `drops other outputs and desktops, keeps all-desktops windows`;
    - `a transient counts as its main window, once, at its highest position`;
    - `top first` (input bottom-first `[A, B, C]` gives `[C, B, A]`).
  - `isGroupInPlace` tests:
    - `true: trigger first then exactly the members`;
    - `false: a floating window between`;
    - `false: trigger not first`;
    - `true: members in any order`;
    - `true: no members`.
- [ ] **Step 2:** Run `node --test tests/groups.test.mjs`. Expected: FAIL (`groupToRaise is not defined` or similar).
- [ ] **Step 3:** Implement the three functions with JSDoc types. `groupToRaise` is `topLayer(...).windows` reversed. Follow transients with a depth guard of 8.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs` and `node tests/typecheck.mjs`. Expected: all pass, type check clean.
- [ ] **Step 5:** Mutation check: make `groupToRaise` return every tiled window. The layered tests must fail.
- [ ] **Step 6:** Commit `feat: pure rules for snap groups` (main.js, tests/groups.test.mjs, CONTRIBUTING.md).

### Task 2: The setting and the raise

**Files:**
- Modify: `contents/config/main.xml`, `contents/ui/config.ui`, `contents/ui/main.qml`, `README.md` (settings table row and a short "Snap groups" paragraph), `tests/settings.test.mjs`, `tests/lifecycle.test.mjs`, `CHANGELOG.md` (`[Unreleased]`)

**Interfaces:**
- Consumes: Task 1's `groupStack`, `groupToRaise`, `isGroupInPlace`; existing `quickZoneOf(window)`, `windowKey(window)`, `connectSignal`, `readSetting`, `assistActive`, `assistOwnTileChange`, `dragging`, `debugLog`, and the `requestedTileChanged` hookup in `connectWindow`.
- Produces:
  - `readonly property bool snapGroups: readSetting("snapGroups", false)`;
  - `function syncGroupHook(window)`, which connects or disconnects one window's `stackingOrderChanged` handler to match `snapGroups && quickZoneOf(window) !== ""`;
  - `function groupPass()`, the deferred pass.
  - Task 3's stress action reads the debug line.

- [ ] **Step 1: Write the failing settings test** in `tests/settings.test.mjs`:
  - `snapGroups` is in main.xml with type `Bool` and default `false`;
  - `kcfg_snapGroups` has text "Bring up snapped windows together" and the verbatim tooltip;
  - it sits in a group box titled "Snapped windows" after the "Snap Assist" group;
  - main.qml reads `readSetting("snapGroups", false)`;
  - the README mentions "Bring up snapped windows together".
- [ ] **Step 2: Extend the lifecycle fake KWin** in `tests/lifecycle.test.mjs`:
  - windows get `stackingOrder`, a `stackingOrderChanged` signal with `connect` and `disconnect`, plus `keepAbove`, `transient` and `transientFor`;
  - `Workspace.stackingOrder` is kept by the fake;
  - `Workspace.raiseWindow(w)` moves w to the top, reindexes every window and emits `stackingOrderChanged` on each window whose index changed (as KWin's `updateStackingOrder` does);
  - it never touches `activeWindow`;
  - add `snapGroups` to the config key list at line ~49.
- [ ] **Step 3: Write the failing lifecycle tests**:
  - `snap groups: off by default, no stacking hookups`: no window has a `stackingOrderChanged` listener.
  - `snap groups: clicking A raises B behind it`:
    - setup: A left, B right, floating C above B, `snapGroups` on;
    - the fake raises and activates A (as a click does);
    - after the deferred pass, the stack top-down starts `A, B` with C below, `activeWindow` is A, and `raiseWindow` was called with B and then A.
  - `snap groups: activation alone raises nothing`: setting `activeWindow = A` without a restack makes no `raiseWindow` calls.
  - `snap groups: a window leaving from above raises nothing`: C closes or is minimized while above B, and B becomes top-most; no `raiseWindow` calls.
  - `snap groups: no loop`: after the first group raise, the signals it caused lead to no further `raiseWindow` calls.
  - `group pass runs once per burst`: one raise in a 10-window stack calls `groupPass` once.
  - `group pass survives a closed window`: the trigger closes before the deferred pass; no throw, no `raiseWindow`.
  - `snap groups: suspended during an assist and a drag`: a raise with `assistActive` true, and one with `dragging` true, call nothing.
  - `snap groups: a floating or maximized window raised does nothing`.
  - `snap groups: the other screen is untouched`: the stack and members are filtered by output.
  - `reconfigure connects and disconnects`: turning the setting on connects the tiled windows only; off disconnects all; a window that floats is disconnected; one that tiles is connected.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: the new tests FAIL.
- [ ] **Step 5: Implement.**
  - **Settings:** main.xml entry; config.ui group box "Snapped windows" with `kcfg_snapGroups` and the tooltip; the README row.
  - **`snapGroups` property** in main.qml.
  - **Hooks:**
    - a map `groupHooks` keyed by `windowKey(window)` holding `{window, handler, lastIndex}`;
    - `syncGroupHook(window)` is called from the existing `requestedTileChanged` handler, from `connectWindow`, and for every window in `Workspace.stackingOrder` from `onSettingsChanged`;
    - the entry is removed in `onWindowRemoved`.
  - **Handler:** if `window.stackingOrder > entry.lastIndex`, mark the window as raised. Always update `lastIndex`, then `Qt.callLater(groupPass)`.
  - **`groupPass`:**
    1. Return if suspended (`assistActive || assistOwnTileChange || dragging`) or a raise is in progress (`groupRaising`).
    2. Take the raised windows; for each that is still quick-tiled, build `groupStack` for its output and desktop.
    3. If `stack[0]` is that window, build `tiled` from the stack (quick-tiled entries, with zones from `quickZoneOf`, without the trigger), then `members = groupToRaise(zone, tiled)`.
    4. Unless `isGroupInPlace(stack, trigger, members)`, set `groupRaising = true`, `raiseWindow` each member then the trigger, clear `groupRaising`, and update every hooked `lastIndex` so our own raises don't count as user raises.
    5. Log the debug line.
- [ ] **Step 6:** Run `node --test tests/*.test.mjs`, `node tests/typecheck.mjs` and qmllint as in CONTRIBUTING. Expected: all pass, with no new lint findings.
- [ ] **Step 7: Mutation checks.** Each must fail a test:
  - trigger on `windowActivated` instead of the index rise;
  - drop the `isGroupInPlace` check;
  - connect hooks regardless of `snapGroups`.
- [ ] **Step 8:** Commit `feat: bring up snapped windows together (opt-in)` with CHANGELOG `[Unreleased]`.

### Task 3: Real-KWin scenarios, stress coverage, docs

**Files:**
- Modify: `tests/kwin/scenarios.py`, `tests/kwin/stress.py`, `tests/kwin/README.md`, `docs/kwin-notes.md`, `docs/architecture.md` (contract: snap groups), `CONTRIBUTING.md` (counts), `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 2's setting `snapGroups`, the debug line `[kde-snap-overlay] group raise …`, and the sandbox and scenario helpers.
- Produces: the scenarios below. The stress action is named `raise_tiled`.

- [ ] **Step 1: Verify first:** does a keyboard quick-tile (Meta+Left) or a popup drop raise the window? Use a script-off check in the bed with a tiled window that is not top-most, and read `Plasma/6.8` `window.cpp` (`setQuickTileMode` / `handleQuickTileShortcut`) and `useractions.cpp`. Record the answer in `docs/kwin-notes.md`.
  - **If it does raise:** apply the spec's fallback. The first stacking pass after a window's tile change is ignored, with a lifecycle test `snap groups: a fresh snap brings nothing up`. Commit it as `fix:`.
- [ ] **Step 2: Write the scenarios** (each with `snapGroups=true` unless noted):
  - `s_group_raise_on_click`: A left, B right, floating C over B. Click A: B is above C, A is active, and B was never active (log).
  - `s_group_ffm_hover_no_raise`: focus follows mouse; hovering A leaves the stacking unchanged.
  - `s_group_covered_layer`: the owner's case. A left, C right, D top-left over A, and a floating F over C. Click D: C above F, A stays below D.
  - `s_group_other_desktop_untouched`: two outputs, per-output desktops.
  - `s_group_other_screen_untouched`: two outputs sharing one desktop.
  - `s_group_keep_above_stays`: a keep-above floating K over B stays above B after clicking A.
  - `s_group_off_by_default`: the setting unset; clicking A leaves C above B.
  - `s_group_no_raise_on_side_effects`: closing C, Meta+Right on another window, a popup drop, and a Snap Assist finish each leave B below C where it was.
- [ ] **Step 3:** Run the new scenarios, then the full scenario suite. Expected: all pass. Mutation check: with `groupToRaise` returning every tiled window, `s_group_covered_layer` fails.
- [ ] **Step 4: Stress coverage:**
  - add the `raise_tiled` action (click a random tiled window's visible part) to the weighted table;
  - add a `--groups` flag that turns `snapGroups` on;
  - add the invariants: after a `group raise` line, the members sit directly below the trigger and nothing else was activated; no group raise during an assist or a drag.
  - Run 6 × 200 steps on one output and 4 × 200 on two outputs with `--groups`. Expected: all pass.
- [ ] **Step 5: Docs:**
  - kwin-notes: `Window.stackingOrder` NOTIFY `stackingOrderChanged`, emitted only on an index change (window.cpp:326); `Workspace.stackingOrder` has no NOTIFY (workspace_wrapper.h:146); the step 1 answer.
  - architecture: the snap-groups contract (trigger, members, never activates, suspended cases).
  - tests/kwin README: the scenarios and `--groups`.
  - CONTRIBUTING and CHANGELOG counts.
- [ ] **Step 6:** Commit `test: real-KWin scenarios and stress coverage for snap groups` (plus any `fix:` from step 1).
