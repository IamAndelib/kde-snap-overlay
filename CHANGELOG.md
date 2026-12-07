# Changelog

Notable changes to KDE Snap Overlay. Each release's GitHub notes are published from its section here.

## [Unreleased]

A settings page, four more layout cards in the order you choose, rows for screens too narrow for all of them, KWin's edge-tiling highlight in the zone overlay's look, an opt-in Snap Assist that fills the empty zones after a snap, and an opt-in way to bring up snapped windows together. Settings changes now really apply on a KWin reconfigure.

**Changes**
- **Snap Assist (opt in).** Off by default; tick *Suggest windows for the empty zones after a snap* in the *Snap Assist* group (`snapAssist`). After a window snaps into one of KWin's quick tiles (a drop on the popup, KWin's edge or corner drag, or Meta+arrow), the other empty zones of that layout light up in the zone overlay's look, 8 px apart and 8 px in from the edges of the screen's work area, and the next one shows a card for each other window on that screen and desktop: a live picture, its icon and title. Click a card, or drag it onto any lit zone, and KWin tiles the window there (`Tile.manage`, nothing is activated meanwhile); the cards move on to the next empty zone, and when everything is filled the last window placed gets the focus. With more windows than fit, the cards shrink to a minimum and the zone scrolls, with Plasma's scroll bar beside them (drag it, or use the mouse wheel).
  - **Which windows.** *Windows offered* (`snapAssistScope`) widens the choice to all desktops on this screen, this desktop on every screen (each screen's current desktop) or everything, and *Include minimized windows* (`snapAssistMinimized`) adds minimized ones. The windows here come first; the card of a window from elsewhere has small badges saying where it comes from (*Minimized*, the other monitor's make and model (e.g. *Dell U2720Q*; with the connector, *Dell U2720Q (DP-2)*, when two monitors are the same model), its desktop's name). Picking such a window brings it here before tiling it (restored, moved to this desktop and this screen, nothing activated); if it still can't be tiled (a window rule), it goes back exactly where it was and leaves the cards. A window a rule keeps maximized is not placed: it leaves the cards.
  - **Windows tiled over each other** count as they are seen: only the visible top layer takes its zone. With A on the left half, C on the right and D snapped top-left over A, the bottom-left quarter (A showing through) lights up and A, covered, is offered.
  - **How it ends**, without activating anything: a click on a lit zone, focus moving to another window, a desktop switch, a new drag, or the snapped window leaving its tile or being minimized or sent to another desktop (unless it is on all desktops); it opens none for a snapped window that did either within the short wait after the snap. A placed window that had the focus closing hands the focus back without ending it. With focus follows mouse or another hover focus policy only a click or KWin's autoraise raising that window ends it, so the pointer resting on other windows on its way to the cards keeps it open. Mouse only, and clicks elsewhere reach what is under them. Cancelling a drag with Escape, Meta+Shift+arrow and KWin re-tiling windows during a desktop switch open nothing.
  - **While it is open**, a window minimized or moved to another desktop or screen leaves the cards (unless those settings cover it; its badges then follow), and so does one on another screen's desktop when that screen switches desktops (with per-output desktops). A placed window that closes or is minimized frees its zone again (if it had the focus, minimizing it ends the assist with click to focus), and so does any other window leaving its zone (minimized, closed or maximized by its app); a window it had covered then counts as seen. A window that opens without taking the focus is offered, a changed *Windows offered* or *Include minimized windows* applies at once, and the lit zones follow a split you move by resizing a tiled window.
  - **With KWin's effects.** It works with focus follows mouse, and KWin's *Dim Inactive* effect leaves the lit zones and cards at full strength, like the zone overlay. With *Slide Back* on, a card drag starting leaves the lit zones in place (the dragged card's copy is keep-above, which Slide Back skips). Its lit zones and cards are on the desktop it opened on only, so Overview (Meta+W) shows them in that desktop's picture alone, as on screen.
  - **Known limits.** A click inside the window that already has the focus does not end it (KWin tells scripts nothing about it), and with focus follows mouse neither does a click on the window already on top of the others or, with *Click raises active window* off, on the focused window (nothing is raised). With several monitors and focus follows mouse, resting the pointer on a fullscreen window on another monitor can end it. Other tools that quick-tile windows open it too. Without OpenGL compositing the cards show icon and title only.
  - With the defaults it offers only the snapped window's screen and current desktop; with the setting off the script behaves as before.
- **Bring up snapped windows together (opt in).** Off by default; tick *Bring up snapped windows together* in the new *Snapped windows* group (`snapGroups`). With an editor snapped left and a browser right, and a floating window over the browser, bringing up the editor (a click on it, its taskbar entry or Alt+Tab) brings the browser up right behind it, over the floating window. Only the window you picked gets the focus; the others are only raised (KWin's `raiseWindow`). What comes up is the snapped windows you can see beside it on that screen and desktop (windows tiled over each other count as seen, as in Snap Assist); minimized, floating, maximized and custom-tiled windows never come up, and the other screens are left alone. Nothing comes up when a window covering the group closes, is minimized or moved away, when a new window opens, when you snap a window, while Snap Assist is open or during a drag, nor when the pointer merely rests on a window with focus follows mouse. With the setting off the script watches no window's stacking at all.
- **Settings page.** System Settings → Window Management → KWin Scripts → KDE Snap Overlay → Configure now opens a page for every setting, in six groups set out in two columns, so it opens as a normal-size dialog: layout cards, popup, zone overlay, Snap Assist, snapped windows and troubleshooting. Existing keys and defaults are unchanged (apart from `highlightOpacity`, removed below), so nothing changes until you open it. Every setting has a tooltip. The note at the top of the page just says changes take effect at your next login; the README has the command that applies them right away. The script's description in the KWin Scripts list is now short, so its About and Configure buttons stay visible. At the bottom, a ☕ link to the project's Ko-fi page opens in your browser (the README has it too).
- **Seven layout cards, in your order.** Besides columns, rows and quadrants (the defaults), you can show left half + right quarters, right half + left quarters, top half + bottom quarters and bottom half + top quarters, in any order: the page has seven drop-downs, *1st card* to *7th card*, whose top-to-bottom order is the popup's left-to-right order (the new `layoutSlot1` … `layoutSlot7` keys: 0–6 a card by catalogue index, 7 None). The 1st position always has a card (it offers no None; in the others None is the last choice), so the popup is never empty. A None position is skipped and the cards close up, with no gap, and a card chosen twice shows once. A zone is lit only on the card you are over.
- **Rows on narrow screens.** When the chosen cards don't fit one row, they wrap into balanced rows (seven that fit six become 4 + 3); the popup stays centred and a shorter last row is centred. The trigger band now includes the popup itself, so a second row stays reachable.
- **KWin's edge-tiling highlight has the zone overlay's look.** When you drag a window to a screen edge or corner, KWin's own tiling highlight is now drawn like the popup's zone overlay: the accent colour at a fixed 50 % fill, a thin border and rounded corners, with KWin's own grow animation kept. It also stays at full strength with KWin's *Dim Inactive* effect on, which dims KWin's own highlight but never the popup's overlay, so the two look the same. It is a separate file, `~/.local/share/kwin/outline/plasma/outline.qml` (in `$XDG_DATA_HOME` if set), that KWin loads; no `kwinrc` setting is written. `./install.sh` places it and `./install.sh --uninstall` removes it, but only ever our own copy: a file or link that is not ours is never overwritten or deleted. Installs from System Settings or the KDE Store don't place it; the README has a one-line command that does. It draws the new look from the script's own files, so removing the script, from System Settings or the KDE Store too, brings KWin's own highlight back even though the file stays; turning the script off keeps the new look. The README has the one-line command that removes the file. Either way, the change shows after your next login.
- **One fixed fill for the zone overlay.** The *Fill opacity* setting (`highlightOpacity`) is gone: the overlay is always a 50 % accent fill with a near-opaque border, so it matches the edge-tiling highlight. A `highlightOpacity` you set by hand (it was never on a page before this release) goes back to 50 %; the key left in `kwinrc` is ignored.

**Fixes**
- **Settings apply on a KWin reconfigure.** The README said `qdbus6 org.kde.KWin /KWin reconfigure` applied changed settings, but the script only read them once at load. It now re-reads every setting when KWin reconfigures (`Options.configChanged`). KWin's settings dialog never triggers that itself, so changes made on the page apply at the next login, or right after the reconfigure command (`qdbus-qt6` on Fedora).

**Under the hood**
- `contents/config/main.xml` and `contents/ui/config.ui` for KWin's generic scripted config module; `Logic.slotLayouts`, `cardGrid` and `cardOrigin` in `main.js` give one source of card positions for drawing and hit testing.
- Unit suites: 237 tests, including new `layouts`, `settings`, `install`, `outline`, `assist` and `groups` suites (`assist` holds Snap Assist's pure decisions and `groups` those of snap groups; the snap detection, the group raise and their lifecycles are in `lifecycle`) (the settings test keeps `main.xml`, `config.ui`, `main.qml` and the README table in agreement; `install` runs the real `install.sh` in a temporary home with stubbed KDE tools, foreign files and symlinks included; `outline` pins the highlight's look to the overlay's constants and its behaviour to KWin's default). `tests/config_ui_load.py` loads the form in the dev container and is linted in CI.
- `tests/kwin`: 107 scenarios (`python3 -I tests/kwin/scenarios.py --list` names them all).
  - 63 for Snap Assist: every kind of snap, layered tiling, a zone that scrolls (its scroll bar), windows from another desktop, another monitor and minimized, the card click and drag, how it ends, focus follows mouse, two monitors with per-output desktops, *Dim Inactive* and *Slide Back*, snaps and picks under timing pressure, and every break the pressure test found.
  - 8 for bringing up snapped windows together: the click, the layered case, a keep-above window, the other screen and desktops, hover with focus follows mouse, the setting unset, and the things that must bring nothing up.
  - New ones for every setting at the ends of its range, the half + quarters card, the band with seven cards, rows on a narrow screen, settings applying on reconfigure, the card order, a None between cards, and KWin's edge-tiling highlight drawn by our file (also with *Dim Inactive* on, and KWin's own again once the script is removed).
  - The sandbox can press key chords on KWin's fake keyboard (`shortcut()`), place `outline.qml` before KWin starts (`outline=True`), turn on KWin effects (`plugins=`), keep KWin's animations on (`animations=True`), log windows KWin adds and removes (`watch_windows()`) and every requested tile change (`watch_tiles()`), act inside KWin's reconfigure delay (`reconfigure(during=)`) and leave the script out (`script=False`).
- **Efficiency.** With Snap Assist off the script does no Snap Assist work: its tile-change handler returns at once and no window's zone is kept (turned on, it reads them all at once). Snap Assist's own windows get none of the per-window hooks (540 signal connections fewer over 30 assists), a refresh that changes nothing assigns nothing (no re-evaluation of the zone windows and cards, no blink of a dragged card's copy), and the popup's 16 ms poll and a dragged card build no throwaway rects, points or sizes. Measured with the new `tests/kwin/perf.py` (below): the script's own JavaScript is a small part of what it costs KWin, which is drawing the popup, the zone overlay and the assist's windows; KWin's CPU time is unchanged within its noise.
- `tests/kwin/perf.py`: a fixed performance workload (200 window moves and resizes, 50 popup drags hovering zones, 30 assists with placements) recording the nested KWin's CPU time and memory with the script not installed, Snap Assist off and on.
- **Snap Assist pressure test.** Seeded stress, endurance, timing and an adversarial pass found and fixed, before any release: a compositor crash when a window with a card closed while a placement waited for its window to arrive (an offered window, or a placed one offered again after its app maximized it; a card built for a window already destroyed crashes Qt's delegate model, so a closed window now leaves the cards at once, whatever else it was, and is never offered); the assist offering the old screen's windows when a slow app was sent on to a screen of another size (the screen now comes from KWin's tile tree); lit zones left behind by a moved split; a window a rule keeps maximized reported as placed; and a window whose title began like the assist's own windows' kept on the assist's desktop. The dev container has `gdb` for a crashing nested KWin.
- `tests/kwin/stress.py`: seeded random stress for Snap Assist. Each run takes 200 random steps from everything a person does around it (snaps of every kind, Escape-cancelled drags, card clicks and drags, clicks on lit zones and other windows, pointer sweeps, windows opening, closing, (un)minimizing and (un)maximizing, apps slow to take the tile they are picked into, desktop switches, reconfigures) and checks the assist's contract after every step; a failing run prints its seed and step log, and `--seed N` replays it. Run on one monitor, two with per-output desktops, and with focus follows mouse and *Dim Inactive*. `--endurance N` runs N assist cycles and N window open/close cycles instead, recording KWin's memory and the script's bookkeeping every 50 (from a new `sizes` line in the script's debug log): nothing the script keeps may outgrow the windows KWin has. Clicks on snapped windows are in the mix too; `--groups` turns snap groups on and checks that a group comes up only behind the window clicked, as its visible top layer, with nothing else activated, and never while an assist is open or during a drag.

## [1.9.0] - 2026-11-14

The popup only wakes up near itself, plus a quality pass over the whole project, now tested on Plasma 6.8.

**Changes**
- **The popup only wakes near itself.** Sideways, the trigger band now reaches 60 px beyond the popup on each side, instead of out to a quarter of the screen width (on a 1920 px screen that was 257 px beside the popup). The new `activationMargin` setting (px, 0–500) replaces `edgeGapRatio`, which is no longer read: if you had set it, set `activationMargin` instead. The band is measured from the popup, so it behaves the same on any screen width and always contains the whole popup (a large `edgeGapRatio` could leave the outer cards outside it).

**Hardening**
- The release workflow only ever publishes from `main`, and type-checks before it does.
- `package.sh --force` rebuilds the package from scratch; it used to keep files that had been deleted from `contents/`.

**Under the hood**
- `contents/code/main.js` is type-checked: JSDoc types, checked by TypeScript 6.0.3 in strict mode (`node tests/typecheck.mjs`, also in CI). KWin still runs the same plain JavaScript.
- Plasma 6.8: every KWin fact the script relies on was re-checked in KWin's 6.8 source, and the real-KWin suite passes on KWin 6.8.2. The development container moves to Fedora 45.
- `tests/kwin`: a scenario for the band's reach beside the popup (24 scenarios); three scenarios now check their own setup, so they can no longer pass without testing anything; screenshots have the right colours on KWin 6.8.
- Unit suites: 40 tests, checking the band on one and two screens, before and after the popup's first map; the quick-tile suite now honours `KSO_ROOT` for mutation checks.

**Requirements:** Plasma / KWin 6 (tested on 6.8.2), Wayland. Per-monitor virtual desktops need Plasma 6.7.

Install via System Settings → Window Management → KWin Scripts → *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [1.8.0] - 2026-10-30

Multi-monitor done right, plus a round of drag fixes, every one found and verified against a real KWin.

**Multi-monitor**
- **The snap lands where the preview showed.** KWin tiles on the monitor under a window's centre, so a wide window grabbed far from its centre could be previewed on one monitor and snapped onto the other. It is now moved to the popup's monitor first, onto the desktop that monitor shows.
- **Monitors stacked vertically:** the hidden popup of the lower monitor no longer shows along the bottom of the upper one during every drag. Where a monitor sits directly above, the popup stays out of sight and appears without the peek stage and the slide, which would be drawn on that monitor.
- **Per-monitor virtual desktops (Plasma 6.7):** each monitor's own desktop and tiles drive its preview, and switching the desktop on another monitor mid-drag no longer blinks the preview off.
- Moving to another monitor mid-drag, the popup jumps there instead of sliding across the others.

**Fixes**
- **First drag after login:** the popup no longer flashes onto the screen and slides away.
- **Escape:** a press held until KWin starts the move, then cancelled (or released) without moving, no longer snaps the window.
- **Fixed-size windows** (and fullscreen ones) no longer get a popup whose drop does nothing: KWin can't tile them, so they get no popup, as with KWin's own edge tiling.
- **Top panel:** the hidden popup no longer shows over a top panel during every drag; the peek sliver hangs off the screen's real top edge.
- **Shadow line:** the hidden popup's theme shadow no longer leaves a faint line at the top centre of the screen during every drag.
- **`topGap` at its maximum:** the bottom row of cards is inside the trigger band again, so it snaps.

**Hardening**
- The drag screen's desktop is asked for explicitly (`currentDesktopForScreen`) instead of KWin's "current" desktop, which follows the active window's monitor.
- One handler less on every window's geometry changes.

**Under the hood**
- `tests/kwin`: 23 scenarios run against a real, headless KWin with virtual monitors (stacked, offset, 150 % scale, three monitors, a top panel, per-monitor desktops, hotplug mid-drag, Escape, the first drag, pixel checks). On 1.7.1, the twelve bug scenarios fail.
- The unit harness (34 tests) reads `main.qml`'s own settings and `main.js`'s exports instead of copies.
- CI lints every script, the test bed and the workflows; a release fails if the committed package doesn't match the source.
- The package ships `LICENSE` and `NOTICE`.
- For contributors: `CONTRIBUTING.md`, `docs/architecture.md`, issue and PR templates, and `dev/setup-container.sh` for a reproducible development container.

**Requirements:** Plasma / KWin 6 (tested on 6.7.5), Wayland. Per-monitor virtual desktops need Plasma 6.7.

Install via System Settings → Window Management → KWin Scripts → *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [1.7.1] - 2026-09-28

Exact snap previews, multi-monitor support, and a hardened drop path.

**Snap preview — now exact**
- The fullscreen zone overlay and the card diagrams show KWin's own quick-tile geometry, read live from its tiles: the preview is exactly where the window will land, including resized splits and KWin re-balancing the grid mid-drag. Previously the tile tree was read through property names scripts cannot see, so any split not touched by a single tile fell back to 50/50.
- **Multi-monitor:** the popup, trigger band and preview follow the screen under the cursor during the drag, and the current virtual desktop if it switches mid-drag.

**Fixes**
- **Escape cancels:** cancelling the move while hovering a card no longer snaps the window. KWin's own edge tiling/maximize and Shift-drop tiling are never overridden either.
- **Meta+drag:** a window moved without being activated is now the one that snaps (KWin's tile slots act on the active window). If it can't be activated, nothing is tiled.
- Dropping off the cards no longer snaps to the last hovered zone — selection happens only over the cards.
- Hover areas line up with the drawn cards on themes with asymmetric dialog shadows.
- A second drop within 80 ms no longer commits early.
- `install.sh`: an upgrade is no longer misdetected as a fresh install, and the installer says when a re-login is needed.
- The package metadata now declares the correct licence (GPL-3.0-or-later).

**Hardening**
- A drag whose finish KWin never reports is ended by a watchdog instead of leaving the popup up.
- One misbehaving window at startup can no longer stop the script from following new windows; all signal hookups are guarded.
- Invalid config values fall back to their defaults instead of disabling the popup.

**Under the hood**
- Dead code removed (an unreachable native-geometry branch, unused helpers and properties); about 150 lines of tile-classifying heuristics replaced by two small, tested functions; the overlay rect is a plain binding instead of a 60 Hz recompute.
- `debugLog` also reports the grid source per drag/screen and any skipped snap.
- Plasma 6 only (the Plasma 5 install path could never load the script).

**Requirements:** Plasma / KWin 6 (tested on 6.7), Wayland.

Install via System Settings → Window Management → KWin Scripts → *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).
