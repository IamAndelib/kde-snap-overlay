# Snap Assist pressure test and performance review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove Snap Assist predictable under long random use, timing pressure and the owner's setup, and make the script measurably cheap when idle — fixing every bug and waste found, with behaviour otherwise unchanged.

**Architecture:** A seeded random stress driver in `tests/kwin` that mixes every user action and checks invariants after each step; a measured workload comparing KWin's CPU time and memory with the script off / on / assisting; a code-level efficiency pass on `main.qml` and the assist components (lazy hookups, no work while idle, no wasted rebuilds); then a fresh adversarial review. Owner request (2026-12-06): "pressure test the script rigorously … predictable, flawless snap assist without hiccups or bugs" and "ensure the script is very efficient … review performance and under the hood improvements".

**Tech Stack:** Python test bed (`tests/kwin/sandbox.py`, `scenarios.py`), node:test, qmllint, the qt-qml-review skill's linter.

**Spec:** the Snap Assist specs (`docs/superpowers/specs/2026-12-06-snap-assist-3a-design.md`, `2026-12-07-snap-assist-layered-design.md`, `2026-12-07-snap-assist-3b-design.md`) and the contract in `docs/architecture.md`; this plan adds no behaviour.

## Global Constraints

- No behaviour change except fixes for bugs the pressure test finds (each with a test that fails without the fix) and efficiency changes that keep every existing test green.
- Stress runs are seeded and reproducible: a failing run prints its seed and the step log, and `--seed N` replays it.
- Invariants checked after every step (the assist's contract): assist windows exist only while an assist is open, only on the snapped window's output, and never more than one per empty zone plus one drag copy; no window activated by the script before completion; a placed window sits in the zone it was placed in (KWin's tile geometry); no assist thumbnails or windows after the assist ends; no `[kde-snap-overlay]` errors and no QML/Qt warnings in KWin's log; the script never throws (KWin log free of TypeError/ReferenceError).
- Efficiency targets: with Snap Assist off, the per-window handlers do no work beyond one cheap check; handlers needed only during an assist or a pending snap are connected only then (or return at once); no `debugLog` string is built when logging is off; no per-mouse-move allocation in the drag path beyond what the hit test needs.
- Measurements reported as numbers (before/after) in `docs/` only if stable; otherwise in the task report.
- Commands, style and commit conventions as in CONTRIBUTING.md; nothing outward.

## Review Focus

1. Snaps fired faster than the 150 ms settle wait, picks during the ≤300 ms arrival wait, and a window closing mid-drag — the timing stress task drives each.
2. Long runs leaking: windows, thumbnails, connections to closed windows (handlers on destroyed windows), growing arrays (`lastQuickZones` keyed by closed windows) — the endurance task checks sizes after N cycles.
3. Two monitors with per-output desktops while desktops switch during an assist — the stress mix includes it.
4. Settings changed (reconfigure) while an assist is open or a snap is pending — the stress mix includes reconfigure.
5. The popup's drag path under load (many windows, many cards) — measured in the performance task.

---

### Task 1: Seeded random stress driver

**Files:** Create `tests/kwin/stress.py` (driver + invariants, reusing sandbox/scenario helpers; `--seed`, `--steps`, `--outputs`, `--ffm`, `--dim`); modify `tests/kwin/README.md`, `CONTRIBUTING.md` (how to run).

- [ ] **Step 1:** Implement the action mix (weights in one table): popup snap to a random card zone; KWin edge/corner drag snap; Meta+arrow; Meta+Shift+arrow; Escape-cancelled drag of a tiled window; click a card; drag a card to a random lit zone or to nowhere; click an empty lit zone; click another window; move the pointer across zones (FFM); open a window; close a random window; minimize/unminimize; switch desktop (per output); reconfigure with a random scope/minimized setting; wait random 0–400 ms.
- [ ] **Step 2:** Implement the invariant checks (Global Constraints) after every step, using KWin's window list/stacking, the script's debug log and a log scan; on failure print seed, step number, action log and the failing invariant, and keep the sandbox (`keep=True`).
- [ ] **Step 3:** Run 20 seeds × 200 steps on one output, 10 × 200 on two outputs with per-output desktops, 10 × 200 under FFM + Dim Inactive. Every failure: reduce to a deterministic scenario in `scenarios.py` (red), fix, green; record seed → scenario in the report.
- [ ] **Step 4:** Commit `test: seeded random stress for Snap Assist` plus one `fix:` commit per bug.

### Task 2: Timing pressure and endurance

**Files:** Modify `tests/kwin/scenarios.py` (deterministic timing scenarios), `tests/kwin/stress.py` (an `--endurance N` mode).

- [ ] **Step 1:** Scenarios: snap chains at 20/80/140/160 ms apart (only the last opens); a pick at 0/100/290/310 ms after a previous pick (ignored during arrival, accepted after); a window closed during a card drag; the snapped window closed during the settle wait; reconfigure (Snap Assist off) during the settle wait and during an open assist.
- [ ] **Step 2:** Endurance: 300 open-assist / place / end cycles and 300 window open/close cycles; after each 50, record KWin RSS, the number of assist windows, and the sizes of the script's bookkeeping (`lastQuickZones` and similar, via a debug log line on demand); assert no growth trend beyond noise (bookkeeping sizes bounded by live windows).
- [ ] **Step 3:** Fix any leak (e.g. prune per-window maps on `windowRemoved`), each with its failing check. Commit.

### Task 3: Performance measurement and efficiency pass

**Files:** Modify `contents/ui/main.qml`, `contents/ui/components/*.qml`, `contents/code/main.js` only for measured or reviewed waste; create `tests/kwin/perf.py` (the workload) and document it in CONTRIBUTING.

- [ ] **Step 1:** Workload: 8 windows; 200 scripted window moves/resizes with no drag to the edge (idle path), 50 popup drags with zone hovering, 30 assists with placements. Measure the nested KWin's CPU time (`/proc/<pid>/stat` utime+stime) and RSS for: script not loaded, loaded with Snap Assist off, on. Count handler invocations with a temporary instrumentation flag (not committed) or the debug log.
- [ ] **Step 2:** Code review for waste: run the qt-qml-review linter (`qt_qml_lint.py --summary --qmllint` on contents/) and act on real findings; make assist-only hookups lazy (connect per-window assist signals only while an assist is open or a snap pending, or early-return before any work); guard every `debugLog` string build; avoid rebuilding cards when the window list is unchanged (assistEmpty/assistWindows assigned together, compare before assigning); check bindings that re-evaluate on every geometry change.
- [ ] **Step 3:** Re-measure; report before/after numbers; all unit tests and scenarios still pass. Commit `perf: …` per change with the numbers in the body.

### Task 4: Adversarial review and docs

- [ ] **Step 1:** A fresh reviewer (most capable model) whose only job is to break Snap Assist and the popup: reads the code and the stress driver, proposes concrete failing sequences, runs them in the bed; every confirmed bug gets a scenario and a fix (one fix wave).
- [ ] **Step 2:** Docs: CONTRIBUTING (stress/perf commands, counts), CHANGELOG `[Unreleased]` (fixes found, efficiency), architecture (any contract clarification), kwin-notes (new KWin facts). Commit.
