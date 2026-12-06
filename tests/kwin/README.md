# Real-KWin test bed

Multi-monitor behaviour can't be unit-tested against a fake: which monitor a snap lands on, what KWin draws on which output, how outputs announce themselves. These scenarios run the working tree's script inside a real, headless KWin with one to three virtual monitors and check what KWin actually did; a few single-monitor scenarios cover what only a real KWin shows (the first map, Escape, pixels, KWin's edge-tiling highlight).

## Run

Inside the dev container (`dev/setup-container.sh` installs everything; KWin there matches Plasma 6.8):

```sh
python3 -I tests/kwin/scenarios.py              # all scenarios, about 8 minutes
python3 -I tests/kwin/scenarios.py --list       # what each scenario checks
python3 -I tests/kwin/scenarios.py -k stacked   # only names containing "stacked"
python3 -I tests/kwin/scenarios.py --shots DIR  # also save screenshots of key moments
```

`--keep` keeps each sandbox folder (`kwin.log` with the script's `debugLog` output, probe scripts). From the host: `distrobox enter dev -- bash -c 'cd ~/Projects/kde-snap-overlay && python3 -I tests/kwin/scenarios.py'`.

## Stress

`stress.py` drives Snap Assist at random and checks its contract after every step, in one sandbox per seed:

```sh
python3 -I tests/kwin/stress.py --seeds 1-20 --steps 200                  # one monitor, two desktops
python3 -I tests/kwin/stress.py --seeds 1-10 --steps 200 --outputs 2      # two monitors, per-output desktops
python3 -I tests/kwin/stress.py --seeds 1-10 --steps 200 --ffm --dim      # focus follows mouse, Dim Inactive
python3 -I tests/kwin/stress.py --seed 7 --steps 57 -v                    # replay seed 7 up to step 57
```

Each step is drawn from a weighted mix (`ACTIONS`): popup, edge and keyboard snaps, Meta+Shift+arrow, Escape-cancelled drags of tiled windows, card clicks and drags (onto a lit zone or nowhere), slow picks (a card clicked with its window's client frozen for up to 400 ms, so the arrival wait runs to its bound and the next steps can land inside it; a frozen window's arrival is judged once it is thawed, and no step drags or clicks a frozen window), clicks on empty lit zones and on other windows, pointer sweeps, windows opening, closing, (un)minimizing and (un)maximizing (`setMaximize`, as their apps do; mostly a window the assist placed, which then leaves its zone and is offered again), desktop switches (per output with more than one monitor), reconfigures with a random scope, minimized setting and now and then Snap Assist off, and waits of 0 to 400 ms. After each step `Run.problems` must hold within 3 s (the settle and arrival waits; the 3 s start afresh whenever the problems change, up to 6 s in all, so a slow probe under load does not eat the next wait's time, and a real lag of 3 to 6 s passes here: the scenarios hold the real timing): assist windows only while an assist is open (per the `assist open`/`assist end` debugLog lines), on its screen and on its desktop only (not on all desktops), one per lit zone at its `lit_rect`, none over the snapped zone, plus the idle 1x1 copy; nothing activated before completion (the focus may move only to a window the assist placed: clicked, or, in the step that minimizes or closes the focused window, picked by KWin's focus chain, which after a close may also hand it back to the snapped window; with `--ffm` to any window, which the pointer focuses without ending the assist), and completion activating the last window placed (click to focus); with `--ffm`, a click on a window the assist did not place that is not on top of the others ending it (the click raises it), and a card dropped outside the lit zones never ending it; a popup drop landing in its zone; a placed window in KWin's tile for its zone and its zone dark, and the window of the card clicked (another only if the cards changed between reading and clicking: `swap` in the run's counts); every card a live window its offer's scope and minimized setting cover, with the right badges, the windows here first; the assist ending when its snapped window leaves its tile or its screen switches desktop, and never open with the setting off; every opened assist matching the zone and screen of the latest snap the driver made, one assist per snap, none after Meta+Shift+arrow (a move) or an Escape cancel; no script warnings, JS exceptions or thumbnail complaints in `kwin.log` (KWin's own scripted effects' errors, logged as `<Unknown File>`, excepted: the maximize effect throws at some maximizes, see docs/kwin-notes.md); every `sizes` line of the script within the windows KWin has, with no assist state outside an assist. One KWin bug is noted, not failed: a window whose desktops changed while it was tiled stays listed in its tile of the desktop it left, and KWin's own quick tiling there then does nothing (`kwin stale tile` in the run's counts; see docs/kwin-notes.md). A failing run prints its seed, the step, the problems and the step log, and keeps its sandbox (`steps.txt`, `kwin.log`); `--seed N` replays it (the same steps as long as KWin answers the same). A run of 200 steps takes about 4 minutes; seeds run one after the other, so run setups in parallel shells for speed.

`--endurance N` replaces the random steps with fixed cycles under the same checks: N assist cycles (Meta+Left on the active window, the assist opens on the right half, the first card is clicked, the assist is done) and then N window cycles (a window opens and closes). Every 50 cycles it prints KWin's resident memory (`VmRSS`), the assist windows KWin has (none may be left) and the script's bookkeeping sizes from its `sizes` debugLog line (logged at each assist end and window removal). Every `sizes` line must stay within the windows KWin has at that moment, with no assist state outside an assist; the memory fails the run only when it grows at every record after the first 50 cycles and by more than 16 MB from there (`RSS_GROWTH_KB`; two runs of 300 grew about 4 MB from there, the first 50 cycles about 9 MB). `python3 -I tests/kwin/stress.py --endurance 300` takes about 7 minutes.

## Performance

`perf.py` runs one fixed workload in a sandbox and records the nested KWin's CPU time (`utime` + `stime` from `/proc/<pid>/stat`, 10 ms resolution) and resident memory (`VmRSS`) after each phase:

```sh
python3 -I tests/kwin/perf.py                          # none, off, on; 3 runs each, interleaved (about 30 min)
python3 -I tests/kwin/perf.py --config on --runs 1     # one run with Snap Assist on (about 3 min)
```

On one 1920x1080 monitor with 8 windows open: 200 scripted window moves and resizes away from the top edge (`idle`: only the per-window handlers run), 50 titlebar drags into the trigger band hovering a zone on each default card, then back down and released outside it (`drags`: the popup and the zone overlay, no snap), and 30 rounds of Meta+Left then a click on the first card of the assist in the right half (`assists`; with Snap Assist on, each must place a window, or the run fails). The input and the waits are the same in every configuration: `none` (the script not installed), `off` (Snap Assist off) and `on`, with `debugLog` off as for a user (`--debug-log` turns it on). Each run prints a JSON line (`--json FILE` appends them to a file), then a summary gives each phase's median and spread. KWin's CPU time follows the machine's load (other processes, frequency scaling), so compare two versions in runs made side by side: one checkout through `KSO_ROOT`, the other the working tree.

## Environment

| Variable | Effect |
| --- | --- |
| `KSO_ROOT` | Test another checkout's `contents/` and `metadata.json` (mutation checks: break a fix in a copy, the guarding scenario must fail). Copy `README.md` too, so the same copy also works for the unit tests (`tests/settings.test.mjs` reads it). |
| `KSO_SANDBOX_DIR` | Where sandbox folders go (default `/var/tmp`, which distrobox does not share with the host). |

## How it works

| File | Role |
| --- | --- |
| `sandbox.py` | `Sandbox`: one `kwin_wayland --virtual --output-count N` with its own D-Bus bus and HOME/XDG dirs, the script installed and enabled with `debugLog`. Drives the pointer through `org_kde_kwin_fake_input` (pywayland), reads KWin's state by loading small JS probe scripts over D-Bus, and captures screenshots through ScreenShot2. |
| `outputctl.c` | Moves, rescales and disables outputs through `kde_output_management_v2`. It is C because KWin (6.7 and later) announces output devices with a server-created object, which pywayland can't receive. Built on the fly. |
| `window.qml` | A plain test window (Breeze-decorated by KWin, so drags start on a real titlebar); `open_window(..., dialog=True)` also opens a non-modal dialog transient for it, `<caption> dialog`. |
| `panel.qml` | A layer-shell top panel with an exclusive zone, standing in for a Plasma panel. |
| `scenarios.py` | The scenarios and the runner. |
| `stress.py` | The seeded random stress for Snap Assist (see Stress); imports the sandbox and the scenarios' helpers. |
| `perf.py` | The performance workload (see Performance). |

## Writing a scenario

- Add an `s_name(sb_factory)` function with a docstring (its first sentence is what `--list` shows) and list it in `SCENARIOS`.
- Assert the scenario's own preconditions with `check(...)` ("setup: ..." / "precondition: ..."), so it can't pass without creating the situation it is about.
- Prove it guards something: it must fail on the code before the fix (`KSO_ROOT`).
- KWin's edge-tiling highlight: `outline=True` puts `contents/outline/outline.qml` in the sandbox's `XDG_DATA_HOME/kwin/outline/plasma/` before KWin starts, as `install.sh` does; without it KWin draws its default. `plugins={"diminactiveEnabled": "true"}` adds kwinrc `[Plugins]` keys (a KWin effect a real desktop may have on); `script=False` leaves the package out, as after removing the script in System Settings. `rgba_at()` reads a pixel off `sb.capture()` (premultiplied; the empty desktop is `(0, 0, 0, 0)`) and `zone_fill()` the zone overlay's fill, the colour our highlight must match. While shown, the highlight is a caption-less internal window as tall as the screen, so `overlay()` would mistake it for the zone overlay.
- Snap Assist: start the sandbox with `script_config=ASSIST_ON` (`{"snapAssist": "true"}`; it is off by default, and `s_assist_off_by_default` checks that). Its windows are titled `kde-snap-overlay assist <zone id>` (`drag` for the copy following a dragged card, mapped for the whole assist and 1x1 while no card is dragged), so `assist_windows(sb)` finds them by caption (the copy only while it shows a card), `assist_on(sb, zones)` waits for exactly those zones' windows, `assist_left(sb)` lists every one KWin still knows (to prove they are gone), `assist_desktops(sb)` gives each one's desktops and output and `assist_opens(sb)` counts the `assist open` debugLog lines (to prove none opened). `open_assist(...)` opens windows, snaps one through the popup and waits for the assist. The zone windows sit on `lit_rect(area, zone)`, the quick tile inset by `ASSIST_ZONE_GAP` (mirrors `Logic.insetZoneRect`), not on `zone_rect`, which stays where a placed window goes. `sb.shortcut(KEY_LEFTMETA, KEY_LEFT)` presses a chord on the fake keyboard, so Meta+arrow and other global shortcuts work. Card sizes in the helpers mirror `Logic.assistCardGrid`; a scenario drives the cards by their computed centres. Run the focus-follows-mouse scenarios (`ffm` in their names) after any change to what the zone windows take; `script_warnings(sb)` reports Qt warnings from the script's own files and thumbnail complaints. `assist_offers(sb)` reads the `assist offer` debugLog lines (one per open and refresh: the cards in order, each `(caption, [badges])`), `offer_is(sb, want, what)` waits until the latest offer is exactly `want`, and `pick_offered(sb, host, caption)` clicks the card of `caption` by that order (with `snapAssistScope` or `snapAssistMinimized` set, the windows here come first, so the stacking order alone no longer gives the card order). Set those two in `script_config` like `snapAssist`; `sb.probe("win('B').desktops = [workspace.desktops[1]]; return 1")` or `win('B').minimized = true` puts a window elsewhere first.
- Animations and window events: the sandbox runs with KWin's animations off (so positions settle at once); `animations=True` keeps them at a real desktop's speed, for what an effect's animation shows (Fading Popups' 600 ms fade-out of a closed popup). `sb.watch_windows(prefix)` loads a script that stays loaded and logs every window KWin adds or removes whose caption starts with `prefix`; `sb.watched()` returns them as `(event, caption)` pairs, so a scenario can count how often a window was mapped. `sb.capture()` renders the scene afresh with full damage, so it never shows a region the compositor failed to repaint; a fading copy of a closed window does show.
- Timing: `chain_snaps(sb, keys, gap_ms)` taps Meta+arrows a fixed time apart and `sleep_until()` waits to about a millisecond; `assist_lines(sb, since)` lists the script's `assist open/end/place` lines after a log offset. To keep a placed window from ever filling its tile (so only the 300 ms bound ends the arrival wait), freeze its client: `os.kill(sb.clients[i].pid, signal.SIGSTOP)` (clients are in opening order), and `SIGCONT` it in a `finally`. `sb.watch_tiles()` logs `KSOTILE <caption>` at every requested tile change, to order a snap against other log lines, and `sb.reconfigure(during=f)` calls `f` inside KWin's 200 ms reconfigure timer. QML timers fire on a 16 ms animation tick, a few ms past their interval (docs/kwin-notes.md): keep 10 ms or more between a scenario's timing and a wait's bound. A scenario that must land just past a timer (in the frame after it fires, as `s_assist_click_on_rebuilt_cards` does) still keeps 10 ms from the bound the contract states and asserts an outcome that holds on either side of the timer.
- Settings: start the sandbox with `script_config={...}`, or change them mid-scenario with `sb.set_script_config(key=value)` (written to the sandbox kwinrc, as the KWin Scripts dialog does) followed by `sb.reconfigure()`, which returns once KWin has emitted `configChanged` (the D-Bus call only starts KWin's 200 ms reconfigure timer).
- Prefer KWin's state (`sb.state()`, `sb.window()`, `popup()`, `overlay()`) over timing. Where timing matters, widen the margin through the script's config (`script_config={"highlightDelay": "500"}`) rather than sleeping less.
