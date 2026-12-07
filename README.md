# KDE Snap Overlay

<p align="center">
  <img src="assets/icon.svg" width="120" alt="KDE Snap Overlay logo">
</p>

<p align="center">
  <a href="https://ko-fi.com/iamandelib"><img src="https://storage.ko-fi.com/cdn/kofi2.png?v=6" alt="Buy Me a Coffee at ko-fi.com" height="40"></a>
</p>

A small [KWin script](https://develop.kde.org/docs/plasma/kwin/) for KDE Plasma 6 (Wayland) that shows Plasma's built-in tiling layouts — like Windows' Snap Layouts — in a popup at the top of the screen while you drag a window.

When you drag a window into the top edge of the screen, a translucent panel appears near the top-center with layout cards (by default columns, rows and quadrants; four more are optional, and you choose the order) covering the 8 native quick-tile zones (left, right, top, bottom, and the four corners). Drop on a layout and KWin's **native quick-tiling** is applied via `Workspace.slotWindowQuickTile*()`, so window sticking and adjacent-resize-on-edge behavior work exactly as with KWin's own edge tiling.

## Demo

![Demo of KDE Snap Overlay](https://raw.githubusercontent.com/IamAndelib/kde-snap-overlay/main/screenshots/demo.gif)

All native behaviors are left intact:

- Dragging to the very top edge (≤ 5px) still **maximizes** the window.
- Dropping on the screen corners still **quarter-tiles** the window.
- Left, right and bottom edge tiling still works normally.

## Requirements

- Plasma / KWin 6 (tested on 6.8) — Plasma 5 is not supported
- Wayland session (X11 is untested and edge behavior differs)
- `kpackagetool6`, `kwriteconfig6` and `qdbus6` (named `qdbus-qt6` on Fedora and its derivatives: use that in the commands below)

## Install

### Option A: from the `.kwinscript` file

Grab `kde-snap-overlay-1.9.0.kwinscript` from the repo root or the releases page (also published on the [KDE Store](https://store.kde.org)); see the [changelog](CHANGELOG.md) for what's new:

1. Open **System Settings → Window Management → KWin Scripts**.
2. Press **Install from File…** and select the `.kwinscript` file.
3. Tick *KDE Snap Overlay* and press **Apply**.

### Option B: one-command installer

```sh
git clone https://github.com/IamAndelib/kde-snap-overlay.git
cd kde-snap-overlay
./install.sh
```

This also installs the [edge-tiling highlight](#edge-tiling-highlight). When upgrading, log out and back in afterwards — KWin can keep running the old version of a loaded script until the session ends.

### Option C: manual

```sh
git clone https://github.com/IamAndelib/kde-snap-overlay.git
cd kde-snap-overlay

# install the package (use --upgrade instead of --install to update an existing install)
kpackagetool6 --type KWin/Script --install kde-snap-overlay-1.9.0.kwinscript

# enable it
kwriteconfig6 --file kwinrc --group Plugins --key kde-snap-overlayEnabled true

# reload KWin's scripts
qdbus6 org.kde.KWin /KWin reconfigure
```

### Option D: get new scripts

You can also install it from the **KDE Store** via **System Settings → Window Management → KWin Scripts → Get New Scripts…**, and enable/disable it any time by ticking *KDE Snap Overlay* and pressing *Apply*.

## Settings

Open **System Settings → Window Management → KWin Scripts**, find *KDE Snap Overlay* and press its **Configure** button (the gear). The page has six groups in two columns, so it fits a normal-size dialog: the layout cards, the popup, the zone overlay, Snap Assist, snapped windows and troubleshooting.

Changes take effect at your next login, or right away after reloading KWin's configuration:

```sh
qdbus6 org.kde.KWin /KWin reconfigure   # qdbus-qt6 on Fedora and its derivatives such as Bazzite
```

(KWin's own settings dialog doesn't tell KWin to reload, so Apply alone changes nothing until one of those happens. The page itself only says "Changes take effect at your next login.")

For scripting, or without the page, set the same keys in `kwinrc`:

```sh
kwriteconfig6 --file kwinrc --group Script-kde-snap-overlay --key activationDistance 150
kwriteconfig6 --file kwinrc --group Script-kde-snap-overlay --key topGap 25
kwriteconfig6 --file kwinrc --group Script-kde-snap-overlay --key layoutSlot3 7
qdbus6 org.kde.KWin /KWin reconfigure
```

| Key                  | Default | Range | Meaning                                              |
| -------------------- | ------- | ----- | ---------------------------------------------------- |
| `layoutSlot1`        | 0       | 0–6 | The leftmost card: 0 columns, 1 rows, 2 quadrants, 3 left half + right quarters, 4 right half + left quarters, 5 top half + bottom quarters, 6 bottom half + top quarters (see Layout cards). Always a card: it has no None |
| `layoutSlot2`        | 1       | 0–7 | The 2nd card from the left (same numbers, and 7 is None) |
| `layoutSlot3`        | 2       | 0–7 | The 3rd card |
| `layoutSlot4`        | 7       | 0–7 | The 4th card |
| `layoutSlot5`        | 7       | 0–7 | The 5th card |
| `layoutSlot6`        | 7       | 0–7 | The 6th card |
| `layoutSlot7`        | 7       | 0–7 | The 7th card |
| `activationDistance` | 150     | 100–400 | Band below the top edge (px) in which the popup appears |
| `topGap`             | 25      | 0–(activationDistance−84−frame) | Resting offset between the top edge and the popup panel. The maximum keeps the whole card row inside the trigger band: 84 px of cards and padding plus the theme's dialog frame (4 px with Breeze, so 62 by default) |
| `showDistance`       | 75      | topGap+10–activationDistance−10 | Cursor distance from the top edge below which the popup fully drops (beyond it, only the peek sliver shows). Default matches KZones' trigger distance |
| `peekHeight`         | 15      | 10–78 | Height of the popup sliver that peeks over the top edge while peeking |
| `activationMargin`   | 60      | 0–500 | How far (px) the trigger band reaches beyond the popup on each side, so the popup only wakes near itself and drags toward the top corners are left to KWin's corner tiling (a margin large enough to reach the screen edges gives that up). `0` limits the band to the popup itself |
| `highlightDelay`     | 150     | 0–500 | Rest (ms) the cursor must hold on one layout before the fullscreen zone overlay engages. The popup cards highlight instantly either way; `0` engages the overlay instantly (FancyZones' own behavior) |
| `overlayFadeIn`      | 200     | 0–1000 | Fade-in duration (ms) of the zone overlay — FancyZones' 200ms linear alpha ramp, the overlay's only animation |
| `snapAssist`         | false   | — | After a snap, light the other empty zones and offer your other windows for the next one (click a card, or drag it onto a lit zone); which ones: `snapAssistScope`, `snapAssistMinimized` |
| `snapAssistScope`    | 0       | 0–3 | Which windows Snap Assist suggests: `0` this desktop on this screen, `1` all desktops on this screen, `2` this desktop on every screen, `3` everything. Windows from elsewhere are brought here when picked and their cards say where they come from |
| `snapAssistMinimized` | false  | — | Also suggest minimized windows; picking one restores it into the zone |
| `snapGroups`         | false   | — | Bring up snapped windows together: when you bring up a snapped window, the windows snapped beside it on that screen come up behind it (see Snap groups) |
| `debugLog`           | false   | — | Log diagnostics (grid source per drag/screen, overlay engage/switch/map, skipped snaps, and what Snap Assist offers, with window titles) to the journal: `journalctl --user -b \| grep kde-snap-overlay` |

### Layout cards

The popup shows up to seven cards, left to right in the order you choose: on the settings page, the drop-downs *1st card* to *7th card*, top to bottom, are the popup's cards from left to right (the `layoutSlot1`…`layoutSlot7` keys). By default they are columns, rows and quadrants, then None. The 1st position always has a card (it offers no None); in the others None is the last choice. A None position is skipped and the cards close up; a card chosen twice is shown once, at its first position. Every zone on every card is one of KWin's eight quick tiles, so a drop snaps exactly as KWin's own tiling does.

```
columns    rows       quadrants  left half
┌───┬───┐  ┌───────┐  ┌───┬───┐  ┌───┬───┐
│   │   │  │       │  │   │   │  │   │   │
│   │   │  ├───────┤  ├───┼───┤  │   ├───┤
│   │   │  │       │  │   │   │  │   │   │
└───┴───┘  └───────┘  └───┴───┘  └───┴───┘

right half top half   bottom half
┌───┬───┐  ┌───────┐  ┌───┬───┐
│   │   │  │       │  │   │   │
├───┤   │  ├───┬───┤  ├───┴───┤
│   │   │  │   │   │  │       │
└───┴───┘  └───┴───┘  └───────┘
```

Seven cards on a wide screen sit in one row. On a screen too narrow for that, the cards wrap into balanced rows (seven cards that fit six per row become 4 + 3), the popup stays centred, and a shorter last row is centred too. While you drag, the trigger band includes the popup itself, so the second row stays reachable.

If `topGap` is raised too high it is clamped so the popup's card row always lands inside the trigger band. Sideways, the band always contains the whole popup, whatever `activationMargin` is.

## Snap Assist

Off by default. Tick *Suggest windows for the empty zones after a snap* in the *Snap Assist* group of the settings page (or set `snapAssist` to `true`), then reload KWin's configuration or log in again (see Settings).

After a window snaps into one of KWin's quick tiles, the other empty zones of that layout light up in the zone overlay's look, with a small gap (8 px) between neighbouring zones and from the edges of the screen's work area, and the next empty zone, in reading order (top to bottom, then left to right), shows a card for each other window you could put there: a live picture of the window with its icon and title. Click a card and the window is tiled into that zone; the cards then move on to the next empty zone. You can also drag a card onto any lit zone (a drop in the gap between two zones places nothing).

- **When it opens.** After a drop on the popup, a KWin edge or corner snap, or Meta+arrow, if there is an empty zone and a window to offer. Windows tiled over each other count as you see them: with one window on the left half, another on the right and a third snapped to the top-left quarter over the first, the bottom-left quarter (where the first shows through) lights up and that covered window is offered. Meta+Shift+arrow, which only moves a snapped window to another screen, does not open it, and neither does cancelling a drag with Escape. By default the cards offer your other normal windows on the same screen and virtual desktop, most recently used first; fixed-size, fullscreen and skip-taskbar windows are left out, and minimized ones too unless you include them (below). The cards follow your windows while the assist is open: one you close, or minimize or move to another desktop or screen that the cards don't cover, leaves them (one still within the scope keeps its card, with its badges updated), and a window you placed that you close frees its zone again, as does one you minimize if it didn't have the focus (if it had the focus, minimizing it ends the assist with click to focus). Any other window leaving its zone meanwhile (closed, minimized or maximized by its app) frees it too, and a window it covered then counts as seen; a window that opens meanwhile without taking the focus gets a card; changing *Windows offered* or *Include minimized windows* applies at once; and the lit zones follow a split you move by resizing a tiled window. With KWin's *Dim Inactive* effect on, the lit zones and cards stay at full strength, like the zone overlay. With KWin's *Slide Back* effect on, they stay in place when you start dragging a card.
- **Windows from elsewhere.** *Windows offered* (`snapAssistScope`) widens the choice: *All desktops on this screen*, *This desktop on every screen* (each other screen's current desktop: the windows you can see there) or *Everything*. *Include minimized windows* (`snapAssistMinimized`) adds minimized ones. The windows here come first, then the others, each most recently used first. A card for a window from elsewhere has small badges over its picture's top-left corner saying where it comes from: *Minimized*, the other monitor's make and model (e.g. *Dell U2720Q*, with its connector, *Dell U2720Q (DP-2)*, when two monitors are the same model, or just the connector, *HDMI-A-1*, for a monitor that reports neither) and the name of its desktop. Picking it brings it here before it is tiled: it is restored if minimized, moved to this desktop and moved to this screen, and nothing is activated until the assist ends, as for any other window. If it can't be tiled here (a window rule keeps it on its desktop, minimized or maximized), it goes back exactly where it was and leaves the cards.
- **Mouse only.** There is no keyboard handling and no close button.
- **How it ends.** When every zone is filled or no window is left to offer, the last window you placed gets the focus (unless you have minimized it or sent it elsewhere since; then the one placed before it). It ends without activating anything when you click a lit zone outside the cards, focus moves to another window (a click, Alt+Tab, a new window; but not when a window you placed and clicked into closes and KWin hands the focus back to the snapped one), you switch the virtual desktop on that screen, start dragging a window, or the snapped window leaves its tile, is minimized or is sent to another virtual desktop. A click anywhere else works as usual and ends it through the focus change it causes. With focus follows mouse (or focus under mouse), resting the pointer on another window gives it the focus but keeps the assist open: only a click on it ends the assist (or KWin's *Raise on hover*, which raises it), since that raises the window. The lit zones take the mouse (they are windows that never take focus), so a click on one ends the assist and goes no further.
- **Limits.**
  - A click inside the window that already has the focus doesn't end the assist: KWin tells scripts nothing about it. The cards then stay in the empty zone until something above happens. With focus follows mouse the same goes for a click on the window already on top of the others, and for a click on the focused window with *Click raises active window* off: nothing is raised. With several monitors, resting the pointer on a fullscreen window on another monitor can end it (KWin stacks that window as if raised).
  - Another script, window rule or tiling tool that quick-tiles windows looks like Meta+arrow, so it opens the assist too. Turn the setting off if that gets in the way.
  - Without OpenGL compositing KWin draws no window pictures, so a card shows the icon and title only.
  - KWin's custom tiles (Meta+T, Shift-drop) and layouts quick tiles can't express are not covered.
  - With a great many windows the cards shrink to a minimum and the panel scrolls, with Plasma's scroll bar beside the cards (drag it, or use the mouse wheel); a click in a gap between cards doesn't end the assist, a click on the zone's padding does.
  - Overview (Meta+W) shows the lit zones and cards in the small picture of the desktop the assist is on, in its row of desktops at the top, just as they are on screen. They don't show on the other desktops' pictures, nor as windows of their own.

## Snap groups

Off by default. Tick *Bring up snapped windows together* in the *Snapped windows* group of the settings page (or set `snapGroups` to `true`), then reload KWin's configuration or log in again (see Settings).

Say an editor is snapped to the left half and a browser to the right, and a floating window has ended up over the browser. When you bring up the editor (a click on it, its taskbar entry or Alt+Tab), the browser comes up right behind it, over the floating window, so the arrangement you built is back in one go. Only the editor gets the focus; the others are only raised. The windows that come up are the snapped windows you can see beside it on that screen and desktop (windows tiled over each other count as you see them, as in Snap Assist); minimized, floating, maximized and custom-tiled (Meta+T) windows never come up, and windows that stay above others (keep above) stay above. Nothing comes up when a window covering the group closes, is minimized or moved away, when a new window opens (also one that KWin opens behind the window you are using), when you snap a window, while Snap Assist is open or during a drag, nor when the pointer merely rests on a window with focus follows mouse (only a raise counts).

## Edge-tiling highlight

When you drag a window to a screen edge, KWin shows its own tiling highlight. This script ships a replacement that is drawn like the zone overlay (the same accent colour at 50 % fill, rounded corners and a border), so the popup's preview and the edge preview look alike.

- **What it changes.** Only that highlight. KWin loads it from a separate file, `~/.local/share/kwin/outline/plasma/outline.qml`, which the installer places for you (no setting is written to `kwinrc`). The change shows after your next login. The paths here assume the usual data folder, `~/.local/share`; if you have set `$XDG_DATA_HOME`, the file lives in that folder instead (`install.sh` follows it), so use that folder in the commands below.
- **Removing the script brings KWin's own highlight back.** The file draws the new look from the script's own files, so once the script is removed (from System Settings, the KDE Store or `./install.sh --uninstall`), KWin's default returns at your next login, even though System Settings and the Store leave the file itself in place. Only turning the script off (unticking it) keeps the new look. The new look also needs the script installed for your user (in your data folder's `kwin/scripts`, where all three install it); with a system-wide copy you get KWin's default. To remove the file itself, run this, then log out and back in:

  ```sh
  f=~/.local/share/kwin/outline/plasma/outline.qml; [ ! -L "$f" ] && grep -qs 'kde-snap-overlay outline' "$f" && rm "$f"
  ```

  It removes the file only if it is ours (its first line says `kde-snap-overlay outline`). `./install.sh --uninstall` does the same for you.
- **Installed from the KDE Store or a `.kwinscript` file?** Those do not place the file. To get the highlight, run this once, then log out and back in:

  ```sh
  dst=~/.local/share/kwin/outline/plasma/outline.qml; [ ! -L "$dst" ] && { [ ! -e "$dst" ] || grep -qs 'kde-snap-overlay outline' "$dst"; } && install -Dm644 ~/.local/share/kwin/scripts/kde-snap-overlay/contents/outline/outline.qml "$dst"
  ```

  It copies the file only if nothing is there yet or the file there is ours; otherwise it does nothing.
- **Your own file is safe.** If a different `outline.qml` is already there (one that is not ours, or a link to a file somewhere else), the installer, the uninstaller and the commands above never overwrite or delete it.

## Uninstall

```sh
./install.sh --uninstall
```

This also removes the edge-tiling highlight file (when it is ours). If you uninstall from System Settings or the KDE Store instead, the file stays but KWin's own highlight comes back at your next login (see [Edge-tiling highlight](#edge-tiling-highlight)).

or manually:

```sh
kwriteconfig6 --file kwinrc --group Plugins --key kde-snap-overlayEnabled false
kpackagetool6 --type KWin/Script --remove kde-snap-overlay
f=~/.local/share/kwin/outline/plasma/outline.qml; [ ! -L "$f" ] && grep -qs 'kde-snap-overlay outline' "$f" && rm "$f"
qdbus6 org.kde.KWin /KWin reconfigure
```

The third line removes the highlight file only if it is ours. KWin loads the highlight once per session, so its default highlight comes back after your next login, not with the reconfigure.

## How it works

- Written as a declarative KWin script (`X-Plasma-API: declarativescript`), with the popup skins and two-stage reveal forked from [KZones](NOTICE).
- Window drag start/finish is detected via the `interactiveMoveResizeStarted/Finished` signals on each window; the popup dialog maps at grab time (KZones' activation), so the reveal is an animation of the already-mapped window's position.
- While dragging, a 16 ms poll of `Workspace.cursorPos` drives the two-stage reveal (peek sliver → full drop) based on cursor distance and selector hover; hovering the panel keeps it fully shown. Layout selection happens only over the popup's cards: leaving the panel clears the selection, so dropping anywhere else never snaps.
- The popup is a native Plasma dialog: theme translucency, KWin blur-behind and the theme's border/shadow — it follows the system look (no custom panel painting).
- The snap preview is **our own static overlay window** (v1.2.1's pattern): a fullscreen click-through OSD dialog hosting an accent highlight positioned by zone geometry. KWin's shared Outline is hidden by the interactive-move code on every pointer motion event during a drag — and every hide tears its visual's platform window down — so driving that shared outline can only flicker (settle-based re-show) or ghost (per-movement re-show). Our own window stays perfectly static while the cursor moves.
- The overlay follows **FancyZones' (MIT) animation model, forked exactly**: the popup cards highlight instantly, but the fullscreen zone overlay only engages after the cursor rests `highlightDelay` on one layout — sweeping across the cards never pops the overlay window. Its show is a 200ms linear fade (FancyZones' `FadeInDurationMillis`) — the overlay's only animation: zone switches redraw instantly and hiding is instant, exactly like upstream's `ZonesOverlay` (which never animates zone transitions or hide). The fill is a fixed 50 % accent colour (FancyZones' default), so the popup's overlay and KWin's edge-tiling highlight look the same. Drop semantics are untouched: a quick flick-and-drop still snaps from the *instant* hover zone, the dwell gates only the visuals.
- The preview geometry is **KWin's own quick tile**: through any quick-tiled window on the screen (its `tile`, whose `parent` is the quick-tile root holding all eight `tiles`), the overlay shows the target tile's exact `absoluteGeometry` and the card diagrams use its live split lines — resized splits, and KWin re-balancing the grid mid-drag, are reflected immediately. With nothing quick-tiled, KWin's grid is back at its default 50/50, which is what the preview shows. The overlay shows **where KWin will put the window** — the tile — even if a floating window overlaps that space. (`Window.quickTileGeometry()` and the quick-tile root are not exposed to scripts directly.)
- On release, the highlighted zone's `slotWindowQuickTile*` is called — KWin's **native quick-tiling**, so window sticking and adjacent-resize-on-edge behave exactly like KWin's own edge tiling. A short delay lets KWin commit the drop first. Those slots act on the active window, so a window moved without being activated (Meta+drag) is activated first — and if it can't be, nothing is tiled rather than the wrong window.
- Drops KWin handles itself are left alone: cancelling the move with **Escape** puts the window back as usual, and KWin's own edge tiling/maximize or Shift-drop custom tiling is never overridden.
- **Multi-monitor**: the popup, trigger band and preview follow the screen under the cursor during the drag, and that screen's virtual desktop (per-monitor desktops included). The window always snaps on the monitor the popup was on, even a wide window whose centre is still on another monitor. Where a monitor sits directly above another, the lower one's popup appears without the peek stage and the slide, which would otherwise be drawn on the upper monitor.
- An effect (KWin *SceneEffect*) was deliberately **not** used: effects render opaquely and would require duplicating KWin's tiling machinery, breaking sticking/adjacent-resize.

## Color scheme

The popup's panel is the Plasma dialog's default theme background (theme translucency + KWin blur-behind), and the layout cards are painted with Kirigami theme tokens per `contents/ui/components/ColorHelper.qml` — everything follows the active Plasma color scheme live, with no hardcoded colors. (KWin's trimmed `org.kde.plasma.core` module does not export `FrameSvgItem` to scripts, so the cards are Qt Quick painted with the system palette.)

## Troubleshooting

- **Popup doesn't appear**: confirm it's enabled — `kreadconfig6 --file kwinrc --group Plugins --key kde-snap-overlayEnabled` should print `true` — then reconfigure. Check KWin's log: `journalctl --user -b | grep kwin_wayland`.
- **Loaded?**: `qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded kde-snap-overlay` should print `true`.
- **Config not applying**: settings changed on the page or with `kwriteconfig6` apply at the next login, or right after `qdbus6 org.kde.KWin /KWin reconfigure` (`qdbus-qt6` on Fedora and its derivatives such as Bazzite). If you edit `kwinrc` by hand, use the `Script-kde-snap-overlay` group (that's where KWin scripts read their config).

## Limitations

- Mouse drags only (no keyboard shortcuts), and Snap Assist is mouse only too. X11 is untested.
- Windows KWin can't tile (fixed-size dialogs, fullscreen windows) get no popup.
- With no quick-tiled window on a screen, the preview assumes KWin's default 50/50 grid (KWin doesn't expose its quick-tile layout to scripts any other way); that is also KWin's own state then.
- A Meta+drag snap activates the dropped window (KWin's tile actions act on the active window).
- Where a monitor sits directly above another, the lower one's popup has no peek stage and no slide.

## Development

```sh
node --test tests/*.test.mjs        # unit + drag/drop lifecycle tests (Node 22)
python3 -I tests/kwin/scenarios.py  # multi-monitor scenarios in a real, headless KWin
./install.sh                        # install/upgrade the working tree, then log out and back in
```

With `debugLog` on (see Settings), `journalctl --user -f | grep kde-snap-overlay` shows the grid source per drag, overlay engage/switch, any skipped snap and, with Snap Assist, its offers (window titles included). Setup, testing, conventions and the release process are in [CONTRIBUTING.md](CONTRIBUTING.md); the architecture and behaviour contract in [docs/architecture.md](docs/architecture.md); the KWin internals the script relies on in [docs/kwin-notes.md](docs/kwin-notes.md). Releases publish automatically when `main` carries a new `metadata.json` version with a matching [CHANGELOG](CHANGELOG.md) section.

## Support

KDE Snap Overlay is free and stays that way. If it makes your windows easier to arrange, you can buy me a coffee on [Ko-fi](https://ko-fi.com/iamandelib); the settings page has the same link at the bottom.

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).

Part of this project (the KZones-inspired components and popup/overlay design)
is derived from [KZones](https://github.com/gerritdevriese/kzones)
(GPL-3.0-or-later, copyright Gerrit de Vries and contributors); see
[NOTICE](NOTICE).
