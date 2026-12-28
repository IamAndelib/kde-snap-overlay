# Changelog

Notable changes to KDE Snap Overlay. Each release's GitHub notes are published from its section here.

## [2.6.0] - 2026-12-28

You can now turn the popup off and use Snap Assist on its own, with Meta+arrow or the screen edges.

**Changes**
- **You can turn the popup off:** untick *Show the popup when you drag a window to the top of the screen*, at the top of the settings page (on by default). Dragging a window then shows no popup and no zone preview, while Meta+arrow, KWin's edge snaps, Snap Assist, snap groups and auto swap work as before. Made for anyone who only wants Snap Assist's window suggestions (issue #33).
- **A clearer name:** *Dim the zones a window is too big for* is now *Mark zones too small for a window*, since it marks Snap Assist's cards as well as the popup's zones. It works as before and keeps your choice.

**Under the hood**
- New unit and real-KWin tests with the popup off.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland; the Meta+T card needs Plasma 6.4 or later. Works with Window Geometry Restore 1.5.0.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.5.0] - 2026-12-24

Snap groups can now remember which windows you snapped together, if you turn it on, and Snap Assist opens over a maximized window.

**Changes**
- **Snap groups can remember what you snapped together:** a new option, *Remember snapped groups* (off by default, under *Bring up snapped windows together*), lets you keep several groups on one desktop. With two terminals side by side and, over them, an editor beside a browser, clicking the editor brings up the browser and clicking a terminal brings up the other terminal, however often you switch. A new snap makes a new group; a window you move away, maximize or close leaves its group, and an app that Window Geometry Restore reopens into its place joins it again. Works with all the built-in layouts, and groups are forgotten when you log out. With it off, snap groups work as before: a window brings up the snapped windows you can see beside it.

**Fixes**
- **Snap Assist over a maximized window:** windows tiled underneath a maximized (or fullscreen) window no longer keep Snap Assist from opening. With two terminals side by side and a browser maximized over them, snapping your editor to the right half now lights the left half, with the browser as the first card. Before, the hidden terminals counted as filling both halves and nothing was offered. It works the same with every built-in layout, screen edges and Meta+arrow.

**Under the hood**
- New unit and real-KWin tests for both, and the random stress test now covers remembered groups.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland; the Meta+T card needs Plasma 6.4 or later. Works with Window Geometry Restore 1.5.0.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.4.1] - 2026-12-24

Snap Assist now offers the layout you picked, even when other windows are already tiled there.

**Fixes**
- **Snap Assist follows the card you drop on:** the layout you pick is now the one you are offered, whatever is tiled in its place. With a window on the right half, dropping another on the left of the *left half + right quarters* card lights both right quarters; with a window in the top-right quarter, dropping one on the left of the columns card lights the whole right half, with that window as the first card. The window already there is always among those offered, and nothing moves unless you pick a card. Before, such zones counted as taken and were not offered. A window that exactly fills one of the card's zones still keeps it, and edge snaps and Meta+arrow work as before.

**Under the hood**
- New unit and real-KWin tests for it, swaps and auto swap included.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland; the Meta+T card needs Plasma 6.4 or later. Works with Window Geometry Restore 1.5.0.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.4.0] - 2026-12-18

The tiling layout you made with Meta+T is now in the popup, if you turn it on, and the popup's cards have the shape of your monitor.

**Changes**
- **Your Meta+T layout in the popup:** a new option, *Show your Meta+T layout* (off by default, under *7th card*), adds the tiling layout you made with KDE's own editor as the last card, after a thin line. It shows the layout of the monitor and virtual desktop you are dragging on, with any columns, rows and floating tiles, and the window lands with the gaps you set there. Floating tiles that overlap are drawn further apart on the card, so each is easy to hit, and a window dropped in a tile at the back goes behind the windows in front. Press Meta+T to edit it. Snap Assist, auto swap and snap groups only work with the other cards. Needs Plasma 6.4 or later.
- **Cards shaped like your monitor:** the popup's cards now have the shape of the monitor you are dragging on, so their zones look like the places they stand for: wide on an ultrawide monitor, tall on one turned on its side. On a 16:9 monitor they look almost the same as before.

**Fixes**
- With many cards and two monitors of different widths, dragging from one monitor to the other could leave the popup the wrong size: too wide for the smaller monitor, with the second row of cards cut off. It now takes the right size on each monitor.

**Under the hood**
- A little less work in the background: the script no longer listens to every step of every window's move or resize, and the hidden popup no longer follows KWin's tiles between drags.
- Simpler code in places, with no change in what it does.
- The real-KWin test bed can rotate monitors. New tests for portrait, rotated and ultrawide monitors, for cards that wrap differently on two monitors, and for the Meta+T card (nested, floating, stacked, deleted and per-desktop layouts).

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland; the Meta+T card needs Plasma 6.4 or later. Works with Window Geometry Restore 1.5.0.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.3.1] - 2026-12-14

Maximized windows now snap from the popup wherever you grab them.

**Fixes**
- Dragging a maximized window by the middle of its title bar and dropping it on one of the popup's nearest zones did nothing, although the preview showed. KWin keeps a maximized window in place for the first part of a drag (about 1/16 of the screen), and the drop was taken for a cancelled one. The window now comes off maximized as soon as you reach a zone, and snaps there. **Escape** still puts it back maximized, and a long press on the title bar still does nothing.

**Under the hood**
- A new real-KWin test for it. KWin's *Snap windows: Only when overlapping* setting was checked too: it makes no difference to the popup or Snap Assist.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland. Works with Window Geometry Restore 1.5.0.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.3.0] - 2026-12-09

Windows that can't shrink small enough no longer get snapped into zones too small for them, if you turn it on.

**Changes**
- **Size-aware zones:** a new option, *Dim the zones a window is too big for* (off by default). Some apps can't be made smaller than a certain size, and KWin tiles them anyway, so they spill over their neighbour. With this on, the popup's zones a dragged window can't fit are dimmed and can't be picked, and in Snap Assist a card whose window doesn't fit the zone holding the cards is dimmed and marked *Oversized* (it can still be dragged onto a lit zone it fits). KWin's own edge tiling and Meta+arrow are not affected.
- **Auto swap:** a new option under it, *Don't swap a window into a zone too small for it* (off by default, greyed out while auto swap is off): auto swap then leaves a window that can't fit the place you left where it is.
- **Settings:** the *Snapped windows* group is now *Snapping*, and holds the new size-aware option.

**Under the hood**
- New real-KWin tests for size-aware zones and auto swap's new option, with a test window that has a minimum size.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland. Works with Window Geometry Restore 1.5.0.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.2.0] - 2026-12-08

Snapped windows can swap places by themselves, and the swap offer is now simply part of Snap Assist.

**Changes**
- **Auto swap:** a new option, *Auto swap windows snapped into the same zone* (off by default, in the *Snapped windows* group). Move a snapped window onto another one of the same size and the two trade places at once, by the popup, KWin's edge tiling or Meta+arrow, with Snap Assist on or off. While it is on you can't stack snapped windows of the same size.
- **Snap Assist:** the swap offer is now part of Snap Assist rather than an option. With Snap Assist on, moving a snapped window onto another one of the same size always offers that window first for the place you left, marked with two arrows. The *Offer to swap when you drop a snapped window onto another* check box is gone (a `swapOffer` value left in your settings is ignored).

**Under the hood**
- The stress test's `--swap` mode is gone: every Snap Assist run now includes the swap offer.
- New real-KWin tests for auto swap.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland. Works with Window Geometry Restore 1.5.0 (back into the tile after a maximize, reopen into a tile).

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.1.1] - 2026-12-08

Snap Assist can offer to swap two snapped windows.

**Changes**
- **Snap Assist:** a new option, *Offer to swap when you drop a snapped window onto another* (off by default). Move a snapped window onto another one of the same size (half onto half, quarter onto quarter) and Snap Assist offers that window first for the place you left, marked with two arrows: pick it and the two trade places, or ignore it and they stay stacked.

**Under the hood**
- New real-KWin tests for the swap offer (the popup, KWin's edge tiling, Meta+arrow, quarters, several monitors, snap groups) and a `--swap` mode for the stress test.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland. Works with Window Geometry Restore 1.5.0 (back into the tile after a maximize, reopen into a tile).

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.1.0] - 2026-12-08

Escape closes Snap Assist, and Snap Assist works hand in hand with Window Geometry Restore: putting a window back where it was is no longer taken for a new snap.

**Changes**
- **Settings page:** while Snap Assist is off, its own options (*Windows offered*, *Include minimized windows*) are greyed out.
- **Snap Assist:** Escape closes it. The key is Snap Assist's only while it is open, so it reaches your apps the rest of the time; you can rebind it in System Settings → Keyboard → Shortcuts → KWin.

**Fixes**
- **Snap Assist:** a window put back into the zone it was maximized from as you restore it (for example by Window Geometry Restore) no longer opens Snap Assist. Snapping it anywhere else still does.
- **Snap Assist:** a window another script puts into a tile as it opens (for example Window Geometry Restore reopening an app where you closed it) no longer opens Snap Assist. Before, that depended on which script KWin happened to load first.

**Under the hood**
- New real-KWin tests: snap groups across 30 rounds of clicks and activations, unloading the script in any state (KWin keeps running), Escape after one Snap Assist replaces another, and joint scenarios with Window Geometry Restore (`scenarios.py --with-wgr`).

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland. Works with Window Geometry Restore 1.5.0 (back into the tile after a maximize, reopen into a tile).

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

## [2.0.0] - 2026-12-07

The biggest release yet: Snap Assist fills the rest of your layout after a snap, snapped windows come up together, seven layout cards in the order you choose, and a settings page for all of it.

**Highlights**
- **Snap Assist** (opt in). Snap a window, and the empty zones of its layout light up with cards of your other windows. Click a card, or drag it onto a zone, to fill it. It can also offer windows from other desktops, other monitors and minimized ones, with an accent pill on each card saying where it comes from (*Minimized*, the monitor's make and model, the desktop's name). Many windows? The cards shrink, and the zone scrolls with Plasma's scroll bar.
- **Snap groups** (opt in). Bring up one snapped window (a click, its taskbar entry, Alt+Tab) and the windows snapped beside it come up too, over whatever floated on top of them.
- **Seven layout cards, in your order.** Columns, rows and quadrants, plus four layouts of one half and two quarters. Pick up to seven in any order; on a narrow screen they wrap into balanced rows.
- **A settings page.** Every option in System Settings → Window Management → KWin Scripts → Configure, in two columns, with a sensible range on every value.
- **A matching edge highlight.** KWin's own edge-tiling highlight now looks like the zone overlay. `install.sh` sets it up; removing the script brings KWin's back.

**Changes**
- Settings apply right away after `qdbus6 org.kde.KWin /KWin reconfigure` (before, only at login).
- Values set by hand in `kwinrc` are kept within their sensible ranges, so a typo can't break the popup.
- The *Fill opacity* setting (`highlightOpacity`) is gone: the zone overlay is always a 50 % accent fill, matching the edge highlight.

**Under the hood**
- With Snap Assist and snap groups off, the script does none of their work.
- 237 unit tests and 107 scenarios in a real, headless KWin (multi-monitor, per-output desktops, focus follows mouse, KWin's effects), plus seeded stress, endurance and performance runs. They found and fixed a compositor crash before any release.

**Requirements:** Plasma / KWin 6 (tested on 6.8), Wayland.

Install via System Settings → Window Management → KWin Scripts → *Get New Scripts…* or *Install from File…*, or clone and run `./install.sh` (log out and back in after an upgrade).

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
