# Stage 3b: Snap Assist, wider window choices (design)

Status: written overnight 2026-12-06/07 under the owner's standing delegation ("once you're done fixing all these, finish 3b too … see you in the morning"). The scope is the one the owner agreed in the stage 3 roadmap (`2026-12-05-settings-page-and-layout-cards-design.md`, "Stage 3: Snap Assist"), minus what the owner since ruled out: keyboard and the × button (3a decision, re-confirmed 2026-12-06: mouse only). Choices not settled by the roadmap are marked *my call* so the owner can check them.

## Intent

3a offers only the windows on the snapped window's monitor and that monitor's current desktop, never minimized ones. People who keep work spread over desktops or minimized want those windows offered too. 3b adds the roadmap's three wider choices, an "include minimized" toggle, and small badges on cards for windows that come from elsewhere, so it is clear what picking them will do. Everything else about the assist stays exactly as in 3a.

## Goals

- A "Windows offered" choice in the Snap Assist group: **this desktop on this monitor** (default, today's behaviour), **all desktops on this monitor**, **this desktop on every monitor**, **everything**.
- An "Include minimized windows" check box (default off).
- Cards for windows from elsewhere carry a badge: the other desktop's name, "Other screen" (*my call*: output names like `DP-2` are cryptic), and/or "Minimized".
- Picking such a window brings it here first with KWin's own calls, then tiles it as today: un-minimize, move it to this desktop, move it to this monitor, then `Tile.manage` and `raiseWindow`. Nothing is activated until the assist completes (unchanged rule).
- Defaults keep today's behaviour exactly.

## Non-goals

Keyboard, ×, windows of other activities, closing windows from cards, changing which zones are empty (that is the separate "layered tiling" design), X11.

## Anti-goals

- Activating or raising a window from elsewhere before it is picked.
- Moving a window to this desktop/monitor that the user did not pick.
- A window left half-moved when its tiling is refused (e.g. moved to this desktop but not tiled): if `Tile.manage` refuses, the window goes back where it came from (desktops, output, minimized state restored) and drops out of the offer.
- Any change with the defaults.

## Design

**Settings.** `snapAssistScope` (Int, default 0: 0 this desktop on this monitor, 1 all desktops on this monitor, 2 this desktop on every monitor, 3 everything) as a drop-down; `snapAssistMinimized` (Bool, default false) as a check box; both in the "Snap Assist" group under the existing check box. They stay enabled even while Snap Assist is off (*my call*: a .ui form cannot tie one widget's enabled state to another without code); their tooltips say they apply when Snap Assist is on. Read with `readSetting` like the others.

**Which windows are offered.** As in 3a (normal, resizable, not fullscreen, shown in the taskbar/switcher, not the snapped window, not in an occupied zone, never our own), with the place rule widened by scope: "this desktop" means the snapped monitor's current desktop for windows on this monitor, and for windows on another monitor that monitor's current desktop (per-output desktops) — i.e. "the windows you can currently see there"; "all desktops" drops the desktop condition; "every monitor" drops the monitor condition. Minimized windows only with the toggle. Order: windows here (this monitor and its current desktop) first, then the rest, each most recently used first (*my call*: the likeliest picks stay first).

**Badges.** A small rounded chip over the card's picture, top-left, in the theme's text-on-background colours: the desktop's name (when the window is not on the snapped monitor's current desktop), "Other screen" (when on another monitor), "Minimized". Several can show. A minimized window has no live picture on some setups; its card falls back to the icon like a card without OpenGL.

**Placing a window from elsewhere.** Inside the existing own-placement guard: remember its desktops, output and minimized state; un-minimize (`window.minimized = false`); if not on the target desktop, `window.desktops = [target]` (or leave it on all desktops); if on another output, `Workspace.sendClientToScreen(window, output)`; then `tile.manage(window)` and `raiseWindow`. If `manage` refuses, restore what was changed and exclude the window. These KWin calls must be verified in Plasma/6.8 source not to activate the window (to record in kwin-notes); if one does, that source of windows is dropped from the scope rather than breaking the no-activation rule.

**Live updates.** The offer refreshes when an offered window changes desktop, monitor or minimized state (3a's final fix already connects those signals), so the badges stay right.

## Testing

Unit: the candidate filter per scope and toggle (each exclusion and inclusion), the order, the badge text. Lifecycle (fake KWin): placing a minimized / other-desktop / other-monitor window un-minimizes / moves it before `manage`, activates nothing, restores everything when `manage` refuses. Settings test: both keys in main.xml, config.ui, main.qml and the README. `tests/kwin`: scope 1 offers a window from desktop 2 with its badge and placing it brings it here tiled; scope 2 with two monitors; the minimized toggle (a minimized window is offered, placed un-minimized and tiled, nothing activated before the end); defaults offer exactly what 3a offered (regression).
