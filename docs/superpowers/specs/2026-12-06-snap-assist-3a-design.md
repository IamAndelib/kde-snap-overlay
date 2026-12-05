# Stage 3a: Snap Assist, mouse only (design)

Status: approved by the owner (2026-12-06), with the setting off by default (opt in). Stage 3 of the three agreed stages, split by the owner into 3a (this) and 3b (wider window choices, minimized windows, badges; later, only if wanted). Stage 3's roadmap paragraph is in `2026-12-05-settings-page-and-layout-cards-design.md`; KWin facts behind this design are recorded at the end and go into `docs/kwin-notes.md`.

## Intent

After a window is snapped into a zone, the owner wants the rest of the screen to fill up quickly, the way Windows 11's Snap Assist does: the empty zones light up, the next one offers the other windows as pictures, and a click puts one there. It must feel like part of the same product as the popup (same highlight look), stay native (KWin's own tiles do the placing), and never get in the way: clicks outside the assist work first time and simply close it. It must work with the owner's own focus policy, focus follows mouse, as well as click to focus.

## Goals

- After any snap into a KWin quick tile — dropping on our popup, KWin's own edge or corner drag, Meta+arrow — the assist opens on that monitor if there is an empty zone and at least one window to offer.
- Every empty zone shows our zone highlight (accent fill at `OVERLAY_FILL_ALPHA`, 2 px border at `OVERLAY_BORDER_ALPHA`, radius 12, the zone overlay's look).
- The next empty zone, in reading order (top to bottom, then left to right), holds the suggestions: one card per window offered, each a live picture of the window with its icon and title.
- A click on a card tiles that window into that zone. A card can also be dragged and dropped onto any highlighted zone; it is tiled there.
- After each placement the suggestions move to the next empty zone. When no empty zone or no window to offer is left, the assist ends and the last window placed gets the focus.
- Mouse only. No keyboard handling and no close button.
- One setting on the settings page: Snap Assist on or off, off by default (opt in; owner's decision).

## Non-goals (3a)

Keyboard navigation (owner's decision, 2026-12-06: a script cannot see a click inside the window that already has focus, so an assist that borrowed keys could linger holding Esc/arrows/Enter); a × button; windows from other desktops or monitors; minimized windows; badges; closing windows from a card; KWin custom tiles (Meta+T, Shift-drop); layouts quick tiles cannot express (thirds); X11.

## Anti-goals (a failure even if it works)

- Activating a window before the assist ends, or ever stealing focus from what the user clicked.
- Placing windows by writing their geometry instead of KWin's tiles.
- Eating a click meant for something else: outside the assist (its cards and its highlighted empty zones), clicks go to whatever is under them.
- Thumbnails left alive after the assist ends (each keeps its window rendering).
- Changing anything about the popup, the zone overlay or the edge highlight.

## Constraints

Plasma/KWin 6.4 and later like the rest of the script (tested on 6.8): `Tile.manage` is invokable from 6.4; a monitor's current desktop comes from the script's existing `desktopFor` (per-output desktops from 6.7, the global desktop before; my call); Wayland; declarative script only, no build step; KWin's own calls for placement (`Tile.manage`); multi-monitor and per-output virtual desktops correct; settings follow the existing page conventions (kcfg entry, `config.ui` widget with a wrapped tooltip, README table, settings test); development and tests as in CONTRIBUTING (unit tests, `tests/kwin` scenarios, mutation checks).

## Approaches

1. **One interactive window with KWin's popup grab** (keys and click-outside): rejected by the owner. An outside click closes it but never reaches what was clicked.
2. **Clicks outside the assist pass through, mouse only** (chosen, 2026-12-06): the cards and the highlighted empty zones take the mouse; everything else is untouched. Clicks elsewhere work first time and end the assist through the focus change they cause. The highlighted zones take the mouse so that, under focus follows mouse, crossing them hands focus to no window underneath (an earlier draft let them pass input through; the builder check showed that would end the assist on the way to the cards for the owner, who uses focus follows mouse).
3. **Clicks pass through plus borrowed keys** (temporary global shortcuts for Esc/arrows/Enter): rejected. Possible in principle, but the assist cannot close on a click inside the already-focused window, so it could linger while holding those keys, and the keys would show up in System Settings › Shortcuts.
4. **KWin's Window View as the picker** (D-Bus `activate(handles)`): rejected. Picking activates the window, it covers every monitor, shows no zones, allows no drag to a zone, and a cancel cannot be detected.

## Design

**When it opens.** On the snapped window's `requestedTileChanged` with a quick tile (not a custom tile) that is a real snap: our popup's drop (the script knows), KWin's drag snap (the drag the script already follows ended with KWin tiling the window), or Meta+arrow (no drag in progress). Not for: a tile restored by an Escape cancel, an untile, a maximize, a window closing, a window the assist itself is placing, or neighbours KWin re-tiles. A tile change with no drag running counts as a snap only when it changes the window's quick zone (none to a zone, or one zone to another, on any monitor): Meta+arrow, including a repeat that sends the window to the next monitor's other side. A change that keeps the zone (Meta+Shift+arrow, `sendClientToScreen`, KWin re-homing windows from an unplugged monitor) is a move, not a snap (builder's question, my call). Another script or window rule that quick-tiles windows looks like Meta+arrow and opens the assist too; the setting turns it off (known limitation). Quick successive snaps (Meta+Left then Meta+Up) restart the settle wait, so only the last opens an assist. It opens once KWin has applied the tile (the window's geometry matches its tile, or a short timeout), only if `snapAssist` is on, no drag is running, and the result below has at least one empty zone and one window to offer. A new snap while an assist is open ends it and starts a fresh one for the new snap.

**Which zones are empty.** Read from KWin's quick tiles of the snapped window's monitor and that monitor's current desktop (reached through the snapped window's `tile.parent`). A tile is occupied when it holds a window that is on that desktop and not minimized. A zone is empty when no occupied tile overlaps it. The zones considered:
- after a drop on our popup: the other zones of the card it was dropped on;
- after a KWin half snap (or Meta+arrow to a half): the opposite half if it is wholly empty, otherwise its empty quarters;
- after a quarter snap: the empty quarters.
Order: reading order of the zones' geometry.

**Which windows are offered.** Normal, resizable, not fullscreen, not minimized, shown in the taskbar/switcher, on the same monitor, on that monitor's current desktop (or on all desktops), and not already in an occupied zone there; never the snapped window or our own windows. Most recently used first (stacking order, top first). The list updates live: a window that closes disappears; a placed window leaves it.

**What it shows.** A highlight on every empty zone, in windows that take the mouse over the zone (so the pointer over an empty zone is over the assist, not over a window underneath; internal windows never take focus, so this hands focus to nothing). A click on a highlighted empty zone, outside the cards, ends the assist; that click is the assist's. In the next empty zone, a panel of cards: padding round the zone, cards in a grid that wraps into rows, all shrinking together to fit, never below a readable minimum (then the panel scrolls). Each card: the window's live picture (KWin's `WindowThumbnail`), its icon and title; hover lights the card. Without OpenGL compositing, where KWin draws no picture, a card shows the icon and title only. While a card is dragged, a small copy follows the cursor and the empty zone under it is lit more strongly; a drop on an empty zone tiles the window there, a drop anywhere else puts the card back and the assist stays.

**Placing.** `tile.manage(window)` on the zone's quick tile (KWin's own tiling, no activation), then `Workspace.raiseWindow(window)` so it shows above other windows. The assist's own placements never start a new assist. After each placement the empty zones and the offered windows are worked out again from KWin's tiles. When the assist ends because everything is filled (or nothing is left to offer after at least one placement), `Workspace.activeWindow` is set to the last window placed. Ended any other way, the assist activates nothing.

**When it ends early.** A click on a highlighted empty zone outside the cards; any change of the active window to a window the assist did not place (the user clicked, or under focus follows mouse moved onto, another window, the desktop or a taskbar entry, used Alt+Tab, or a new window opened; a window the assist just placed may take the focus, e.g. by appearing under the pointer, without ending it), a desktop switch on that monitor, a monitor change, a new window drag starting, the snapped window leaving its tile (untiled, maximized, moved, closed), the setting turned off by a reconfigure. A click inside the window that already has the focus does not end it (KWin tells scripts nothing about such a click); the panel then simply stays in the empty zone until one of the above. On ending, every thumbnail is destroyed.

**Setting.** `snapAssist` (Bool, default off: users opt in; owner's decision, 2026-12-06), on the settings page in a "Snap Assist" group: "Suggest windows for the empty zones after a snap", with a wrapped tooltip in the page's style. Read like the other settings (load and reconfigure).

**Code shape.** Pure decisions in `contents/code/main.js` with unit tests: the zones considered for a snap, which are empty given occupied rectangles, reading order, whether a window is offered. The assist's windows in their own QML component(s) under `contents/ui/components/`; `main.qml` wires the snap detection and lifecycle in its existing style (`connectSignal`, guarded handlers, `debugLog` lines).

## Testing

- Unit (`node --test`): zones considered per snap kind and card; empty zones with overlapping halves and quarters; reading order; the window filter (each exclusion); the settings test covers the new key in `main.xml`, `config.ui`, `main.qml` and the README table.
- `tests/kwin` scenarios (each failing without the feature, mutation-checked), also under focus follows mouse (kwinrc `[Windows] FocusPolicy=FocusFollowsMouse`): the pointer crossing an empty zone to the cards keeps the assist open; a pick that lands under the pointer keeps it open for the next zone; moving onto another window ends it; a click on a highlighted empty zone ends it; popup drop on columns → right half lit, cards for the other windows on that monitor only, click → tiled right in KWin's tile, assist gone, that window active; KWin left-edge snap opens it; Meta+Left opens it (if the sandbox can send the shortcut); quadrants → three placements, the panel moving each time; drag a card to a zone that is not the next one; a click on another window works and ends it with nothing placed; desktop switch ends it; setting off → nothing; no other window → nothing; two monitors → the assist and its cards stay on the snapped window's monitor; per-output desktops; the assist's own placements open no new assist; thumbnails freed after it ends (no thumbnail items left).

## KWin facts this relies on (Plasma/6.8 source, to record in kwin-notes)

All three snap kinds end in `Tile::manage` → `Window::requestTile` → `requestedTileChanged` (synchronous; `tileChanged` follows on the client's acknowledgement). `Tile.manage(window)` / `unmanage` are invokable from scripts and neither activate nor raise. Quick tiles are eight overlapping tiles under a root reached through a tiled window's `tile.parent`; a tile can hold several windows and can list a window of another desktop without placing it. Internal (script) windows never take focus, so showing the assist activates nothing; pointer focus stays on the card while a button is held, so a drag can cross zones. A click inside the active, top-most window reaches it with no activation, raise or signal. `WindowThumbnail` needs OpenGL compositing and keeps its window rendering while it exists.

## Left to the builder

Window types and flags for the highlight and panel windows (the highlights take the mouse, as the design says, and never take focus; the panel must not take a popup grab), the exact settle condition before opening, card sizes and spacing within the stated rules, the drag proxy, how the sandbox sends Meta+arrow, and the debug log lines.
