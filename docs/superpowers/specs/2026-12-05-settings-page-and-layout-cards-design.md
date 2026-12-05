# Design: settings page and layout cards (stage 1 of 3)

Status: draft for the owner's approval. Date: 2026-12-05. Target release: 1.10.0.

This is the first of three stages agreed with the owner. Stage 2 (our look for KWin's edge-tiling highlight) and stage 3 (Snap Assist) get their own designs; the decisions already made for them are recorded at the end so they are not lost.

## Intent

KDE Snap Overlay should stay as native as possible: it uses what KWin provides and only builds what KWin lacks. Two things are missing today:

1. **A settings page.** All nine settings are only reachable with `kwriteconfig6`. KWin has a standard settings dialog for scripts (the Configure button under System Settings › Window Management › KWin Scripts); the script should use it.
2. **More layout cards.** This reverses the 1.9.0 decision recorded in CLAUDE.md ("user-selectable/custom layouts: rejected") at the owner's request on 2026-12-05, limited to native quick-tile combinations; CLAUDE.md's history is updated with the release. The popup offers columns, rows and quadrants. KWin's quick tiling has exactly eight shapes (left, right, top, bottom and the four quarters), so four more combinations are fully native: a half plus the two quarters beside it, in each direction. Users pick which cards the popup shows.

Stage 3 (Snap Assist) needs the settings page for its options, which is why it comes first.

## Goals

- A settings page in KWin's own dialog, covering every existing setting plus the new card choices, storing values exactly where the script already reads them, so settings people set with `kwriteconfig6` keep working and show up in the page.
- Settings that take effect without a re-login whenever KWin reconfigures (and at the next login otherwise), with the page saying so.
- Seven layout cards available: columns, rows, quadrants, and left half + right quarters, right half + left quarters, top half + bottom quarters, bottom half + top quarters. Users choose which appear; the default is today's three, so nobody's popup changes unless they ask.
- Every card snaps with KWin's native quick tiling, exactly as today.
- On a screen too narrow for all chosen cards in one row, the cards wrap into balanced rows, the popup stays centred, and every card stays reachable.

## Non-goals

- No thirds, 2/3 splits or user-drawn layouts: KWin's quick tiling cannot express them, and writing into the user's Meta+T custom layout would be reinventing and intruding. (A card showing the user's own Meta+T layout was considered and left out for now.)
- No card reordering; cards appear in one fixed order.
- No per-monitor or per-desktop card sets.
- No change to how dragging, the reveal, selection, the overlay or the drop work, beyond what more cards imply.

## Anti-goals (would be a failure even if it works)

- A popup that changes for users who never open the settings page.
- Settings stored somewhere new, so existing `kwriteconfig6` values are silently ignored.
- Claiming settings apply live when they do not (the README already does this today; see "Live apply").
- Any new runtime dependency, or a settings mechanism outside KWin's own.

## Constraints and verified facts

All verified in KWin's `Plasma/6.8` source (to be recorded in `docs/kwin-notes.md`):

- **Settings dialog.** With `"X-KDE-ConfigModule": "kwin/effects/configs/kcm_kwin4_genericscripted"` in `metadata.json`, the KWin Scripts page shows a Configure button that loads `contents/config/main.xml` (KConfigXT) and `contents/ui/config.ui` (a Qt Designer form; widgets named `kcfg_<key>` bind to entries) from the installed package (`GenericScriptedConfig::createUi`). The form is plain Qt widgets: no QML, no custom painting.
- **Storage.** The dialog writes to kwinrc group `[Script-<pluginId>]` (`ScriptingConfig::configGroup`), the group `KWin.readConfig` reads (`Script::config`). With `<group name="">` in `main.xml` (the convention Krohnkite and Polonium use), entries land directly in that group. So `[Script-kde-snap-overlay]` keys are shared between the page, `kwriteconfig6` and the script.
- **No reload after the dialog.** For scripts, `ScriptingConfig::reload()` is an empty `// TODO: what to call`; the dialog never tells KWin. A running declarative script is never reloaded by `Scripting::start` (`loadDeclarativeScript` returns early when already loaded).
- **Reconfigure.** `Workspace::slotReconfigure` reparses kwinrc, then `Options::updateSettings` emits `configChanged`. `Options` is a QML singleton of `org.kde.kwin` (`QML_ELEMENT` + `QML_SINGLETON`), so a declarative script can listen to `Options.configChanged`.
- **Quick tiling.** `QuickTileFlag` is Left, Right, Top, Bottom (plus Custom). Every zone of the seven cards is one of the eight quick tiles, and the drop path (activate, then `Workspace.slotWindowQuickTile*`) is unchanged.
- The behaviour contract in `docs/architecture.md` still applies; the changes it needs are listed below.

## Approaches considered

**Settings page**
- **KWin's generic script settings dialog (chosen).** Native, used by other Plasma 6 scripts, needs only two files and a metadata key, works for KDE Store installs.
- A custom C++ settings module: reinventing KWin's dialog and adding a compiled dependency to a pure script. Rejected.
- A separate settings application or QML window: more code, not where users look. Rejected.

**When changed settings apply**
- **Re-read every setting when KWin reconfigures (chosen).** Native: `Options.configChanged`. Changes apply at the next login, or immediately after a reconfigure (`qdbus-qt6 org.kde.KWin /KWin reconfigure`, or anything else that reconfigures KWin). The page states this.
- Read only at startup (today): settings would need a re-login; and the README's reconfigure claim stays false. Rejected.
- Watching the file ourselves: scripts cannot. Not possible.

**Layout cards**
- **A card table in `main.js`, and selection tracked as (card, zone) (chosen).** The four new cards reuse zones (for example `topRight` is in quadrants and in "left half + right quarters"), and today each zone belongs to exactly one card (`ZONES[id].layout`). Selection, highlighting and hit-testing must therefore know which card is hovered, not only which zone. The overlay rectangle and the drop still depend on the zone alone.
- Give each card its own zone ids (for example `lhrq-topRight`) and map them back to quick tiles: keeps the old shape of the code but duplicates zone logic and makes the tile lookup, overlay and slots indirect. Rejected.

## Design

### A. Settings page

**Files**
- `metadata.json`: add `"X-KDE-ConfigModule": "kwin/effects/configs/kcm_kwin4_genericscripted"`.
- `contents/config/main.xml`: one `<group name="">` with every entry below.
- `contents/ui/config.ui`: the form.
- Both are shipped by `package.sh` (it zips all of `contents/`) and installed by `install.sh` and the KDE Store.

**Entries** (the seven card positions replace the seven `layout<Card>` switches first planned here: see *Revision (2026-12-06): card order*; the other keys and defaults are today's; ranges in `main.xml` are the outer bounds from the README; the script keeps its own clamps, including the dynamic ones, so a hand-edited value can never break it)

| Key | Type | Default | Range | Section | Label |
| --- | --- | --- | --- | --- | --- |
| `layoutSlot1` | Int | 0 | 0–6 | Layout cards | 1st card |
| `layoutSlot2` | Int | 1 | 0–7 | Layout cards | 2nd card |
| `layoutSlot3` | Int | 2 | 0–7 | Layout cards | 3rd card |
| `layoutSlot4` | Int | 7 | 0–7 | Layout cards | 4th card |
| `layoutSlot5` | Int | 7 | 0–7 | Layout cards | 5th card |
| `layoutSlot6` | Int | 7 | 0–7 | Layout cards | 6th card |
| `layoutSlot7` | Int | 7 | 0–7 | Layout cards | 7th card |
| `activationDistance` | Int | 150 | 100–400 | Popup | Reveal band height (px) |
| `activationMargin` | Int | 60 | 0–500 | Popup | Band reach beside the popup (px) |
| `showDistance` | Int | 75 | 10–390 | Popup | Full reveal within (px of the top) |
| `topGap` | Int | 25 | 0–316 | Popup | Gap above the popup (px) |
| `peekHeight` | Int | 15 | 10–78 | Popup | Peek height (px) |
| `highlightDelay` | Int | 150 | 0–500 | Zone overlay | Delay before the overlay (ms) |
| `overlayFadeIn` | Int | 200 | 0–1000 | Zone overlay | Fade-in (ms) |
| `highlightOpacity` | Int | 50 | 5–100 | Zone overlay | Fill opacity (%) |
| `debugLog` | Bool | false | | Troubleshooting | Log diagnostics to the journal |

The `showDistance` and `topGap` outer bounds follow from the other ranges (`topGap` at most `activationDistance` − 84; `showDistance` from `topGap` + 10 to `activationDistance` − 10); the exact limits stay with the script's clamps, and each spin box's tooltip says the value is limited by the others.

**Form layout** (Qt widgets, `kcfg_` names = keys)
- **Layout cards** group: the seven check boxes in catalogue order, with a line: "The popup shows the checked cards, in this order. If none is checked, it shows the first three." (Superseded by the card-order revision: a legend and seven position drop-downs.)
- **Popup** group: spin boxes with " px" suffixes.
- **Zone overlay** group: spin boxes with " ms" / " %" suffixes.
- **Troubleshooting** group: the debug check box, with the `journalctl` command in its tooltip.
- A note at the top: "Changes take effect at your next login, or right away after running `qdbus6 org.kde.KWin /KWin reconfigure` (`qdbus-qt6` on Fedora)." (Shortened by the card-order revision to "Changes take effect at your next login."; the command lives in the README.)

**Live apply.** `main.qml` keeps every setting as a `readonly property` built from `KWin.readConfig` and `Logic.clampNumber`, but reads through one helper that depends on a revision counter:

- `property int configRevision: 0`
- `function readSetting(key, fallback)` reads `configRevision` and returns `KWin.readConfig(key, fallback)`; because the binding reads `configRevision`, QML re-evaluates every setting when it changes.
- `Connections { target: Options; function onConfigChanged() { configRevision++ } }`
- A change while a drag is in progress applies immediately (the bindings update); this is acceptable because a reconfigure mid-drag is rare, and the band and the popup simply follow the new values.

The unit harness (`tests/lifecycle.test.mjs`) currently rewrites `KWin.readConfig` to its fake `readConfig`; it must handle `readSetting` instead, and gain a test that a config change plus `configChanged` re-evaluates a setting.

### B. Layout cards

**Catalogue** (`main.js`), in this fixed order; zones in hit-test order:

| id | Zones | Native slots |
| --- | --- | --- |
| `columns` | left, right | Left, Right |
| `rows` | top, bottom | Top, Bottom |
| `quadrants` | topLeft, topRight, bottomLeft, bottomRight | the four corners |
| `leftHalfRightQuarters` | left, topRight, bottomRight | Left, TopRight, BottomRight |
| `rightHalfLeftQuarters` | right, topLeft, bottomLeft | Right, TopLeft, BottomLeft |
| `topHalfBottomQuarters` | top, bottomLeft, bottomRight | Top, BottomLeft, BottomRight |
| `bottomHalfTopQuarters` | bottom, topLeft, topRight | Bottom, TopLeft, TopRight |

Each card's zones never overlap and together cover the screen, and every zone is one of the eight quick tiles, drawn with the live splits (`zoneRectFrac`) as today.

**Choosing cards.** (Replaced by `Logic.slotLayouts` in the card-order revision.) A pure function `Logic.enabledLayouts(flags)` takes the seven booleans (in catalogue order) and returns the enabled cards; if none is enabled it returns the first three. `main.qml` exposes the result as `readonly property var layouts` (re-evaluated on config changes) and hands it to the Selector instead of `Logic.LAYOUTS`.

**Selection becomes (card, zone).**
- `main.js`: zone geometry and slots stay keyed by zone id (`zoneRectFrac`, `zoneSlot`, the quick-tile functions). The card-dependent functions take the card list and a card index: `zoneRectInPopup(layouts, layoutIndex, zoneId, …)` and `hitTestZones(layouts, …)` returning `{ layout: index, zone: id }` or null. `ZONES`' `layout`/`index` fields and `zoneIndexInLayout` go, or become card-relative helpers.
- `main.qml`: `highlightedZone` stays the zone id (the overlay rectangle, the dwell and the drop use only the zone); a new `highlightedLayout` (card index, -1 when none) says which card is lit. The 6 px leave hysteresis uses the rectangle of the highlighted (card, zone). `clearZoneState` resets both.
- `Selector.qml` / `Indicator.qml`: a zone is lit when its card index equals `highlightedLayout` and its id equals `highlightedZone`, so the same zone in another card stays dark.

**Popup layout: one row, or balanced rows when the screen is too narrow.** (Owner's decision 2026-12-05, after a look at PlasmaZones, which uses a fixed column count with scrolling and left-aligned last rows.)
- Cards keep their fixed size (130 × 70). `maxCols` = how many cards fit the drag screen's MaximizeArea width minus the frame, the padding and a small side margin; `rows = ceil(n / maxCols)`; `cols = ceil(n / rows)`, so the rows are balanced (7 cards that fit 6 per row become 4 + 3, not 6 + 1). With the default three cards, or all seven on a normal screen, there is one row and nothing changes.
- The popup stays centred on the screen; a shorter last row is centred within it.
- **One source of card positions.** A pure function `Logic.cardOrigin(index, count, cols, cardW, cardH, gap)` returns each card's offset in the card grid. The Selector positions its cards with it (instead of a `Row`), and `zoneRectInPopup` / `hitTestZones` use the same function, so what is drawn and what is hit can never disagree (PlasmaZones reads drawn positions back because its computed ones drifted from the drawing).
- The popup height follows the rows (`rows × 70 + (rows − 1) × 10 + 2 × 14` plus the frame). The hidden, peek and resting positions already derive from the popup's height (`Logic.revealPositions`), so they follow.
- **The band includes the popup.** A second row would reach below the default 150 px band (two rows end about 193 px down), and leaving the band retracts the popup. So the cursor counts as in the band whenever it is over the popup (with the existing 6 px leave margin), as well as inside the band itself. A single row is already inside the band, so this changes nothing today. (PlasmaZones does the same: its keep-visible area is the popup's rectangle, enlarged.)
- `topGap`'s clamp keeps the *first* row inside the band, as today; later rows rely on the band including the popup. The trigger band's sideways reach still measures from the popup's width (`bandSpan`).
- No scrolling: seven cards in balanced rows never exceed a screen's height.

**Behaviour contract** (`docs/architecture.md`) gains: "The popup shows the layout cards chosen in the settings (default: columns, rows, quadrants), in one row, or in balanced, centred rows when the screen is too narrow; each zone of every card is a KWin quick tile." The Reveal clause gains "the band also includes the popup itself". The Selection clause gets "a zone is selected on the card it is drawn on". Nothing else changes.

### C. Documentation

- README: a "Settings" section leading with the settings page (where it is, what applies when), the key table updated with the seven card keys, the `kwriteconfig6` example kept for scripting, the false reconfigure claim replaced by the true one, and a short "Layout cards" note with a pictogram row of the seven cards.
- `docs/architecture.md`: repo map gains `contents/config/main.xml` and `contents/ui/config.ui`; the contract changes above; "settings re-read on KWin reconfigure".
- `docs/kwin-notes.md`: the settings-dialog, storage, no-reload, reconfigure and `Options` facts above.
- `CONTRIBUTING.md`: the new tests and how to try the settings page.
- `CHANGELOG.md` `[Unreleased]`.

## Testing

- **Unit (Node):** the catalogue (zones valid, non-overlapping, covering; slots exist); `enabledLayouts` (defaults, any subset, none → first three; now `slotLayouts`, see the card-order revision); the row layout (`maxCols` from the screen width, balanced rows, a centred last row, `cardOrigin` for every index); hit-testing with the same zone on several cards and on a second row (returns the card under the cursor); `zoneRectInPopup` per card index; the popup size for n cards and r rows; the band including the popup.
- **Lifecycle harness:** drag and drop on each new card snaps with the right slot; the highlight lights only the hovered card; settings re-evaluate after `configChanged`; config defaults and fallbacks for the seven new keys.
- **Consistency test (Node, new):** the keys, types and defaults in `main.xml`, the `kcfg_` widgets in `config.ui`, the `readSetting` calls in `main.qml` and the README table all agree; every `main.xml` entry has a widget and vice versa.
- **Form load test (container, PySide6 from `/opt/kso-tools`):** `QUiLoader` loads `config.ui` without errors and finds every `kcfg_` widget. Runs in the container (CI does not install PySide6).
- **tests/kwin scenarios (real KWin):** snapping through a "half + quarters" card on one and two monitors lands in the right quick tile; with all seven cards enabled the popup is wider and the band follows it; on a narrow scaled output (1920 × 1080 at 200 %, 960 px logical) the seven cards wrap to 4 + 3, the popup stays on that output, and a zone on the second row keeps the popup up and snaps; changing a setting in kwinrc and calling `reconfigure` changes the script's behaviour without a reload (this also proves the README's corrected claim).
- **Mutation checks:** the per-card highlight (light the zone on every card), the fallback to three cards, the reconfigure re-read (drop the `Options` connection), the band including the popup (second row unreachable) and the balanced rows (6 + 1) must each fail a test.
- **Real session (the owner, on Plasma 6.8.2, via `dev/preview.sh`):** open the settings page from System Settings, check the form, change values and apply them (reconfigure or re-login), enable the new cards and snap with each.

## Release

1.10.0, through the usual flow: feature branch, pull request, merge commit, the release workflow. KDE Store upload stays with the owner.

## Left to the builder

- The exact wording of form labels, tooltips and the README text (plain, matching the existing docs).
- Card pictograms in the README (text art or a small image).
- How the consistency test parses the XML and UI files (no new dependencies).
- Splitting the work into commits.

## Calls made (for the owner to check)

- The settings page applies changes at the next login or after a KWin reconfigure, and says so; making the dialog itself trigger a reconfigure is not possible without a custom C++ module.
- New card keys are named `layout<CardName>`; card order is fixed (superseded: see "Revision (2026-12-06): card order"); with no card checked the popup falls back to the first three.
- A setting changed during a drag applies at once.
- Rows are balanced (4 + 3, not 6 + 1) and the last row is centred; there is no "cards per row" setting.
- The band includes the popup (needed for a second row; no effect on one row).
- The Meta+T layout card is left out of this stage.

## Revision (2026-12-06): card order

**Decision (owner).** The owner chooses the order of the cards in the popup, left to right, as well as which cards show. The settings page's top-to-bottom order is the popup's left-to-right order, and the page says so. The seven `layout<Card>` switches never shipped (they existed only on this branch), so they are replaced outright, with no migration.

**Why not drag and drop.** KWin 6.8's generic settings dialog runs no script code: `GenericScriptedConfig::createUi` (`src/kcms/common/genericscriptedconfig.cpp`) only loads `contents/ui/config.ui` with `QUiLoader`, builds a `KConfigLoader` from `main.xml` and binds the `kcfg_` widgets with `addConfig` (KConfigDialogManager). No stock Qt widget exposes a list's order as a property KConfigDialogManager could store, so a reorderable list is impossible without a C++ module. The owner chose position pickers: seven drop-downs. A non-editable `QComboBox` is stored by `currentIndex` (KConfigDialogManager's built-in QComboBox handling; an editable one would store its text).

**Rules.**
- Seven Int settings `layoutSlot1` … `layoutSlot7`: 0–6 is the card at that catalogue index (0 columns, 1 rows, 2 quadrants, 3 left half + right quarters, 4 right half + left quarters, 5 top half + bottom quarters, 6 bottom half + top quarters), 7 is None (range 0–7; position 1 has no None, so 0–6). Defaults 0, 1, 2, 7, 7, 7, 7: a user who never opens the page sees today's three cards in today's order.
- The popup shows the chosen cards left to right in slot order (with rows on a narrow screen, the balanced rows fill row by row in that order). None slots are skipped and the cards close up; a card chosen in more than one slot shows once, at its first slot; if no slot holds a card, the popup shows columns, rows and quadrants.
- A hand-edited value: a missing key is the slot's default; an integer 0–6, as a number or a numeric string, is a card; anything else (7 included) is None. (KWin reads the key with an Int default, and KConfig turns a value it cannot convert into that default before the script sees it, so in a real session non-numeric text gives the slot's default: see `docs/kwin-notes.md`.)
- `Logic.slotLayouts(values)` implements this, with `SLOT_KEYS` and `SLOT_DEFAULTS`; `main.qml`'s `layouts` reads the seven slots through `readSetting`.

**Page.** In the Layout cards group: the explanation ("The popup shows these cards from left to right, in this order (top to bottom). Choose None to leave a position empty; the cards close up. A card chosen twice is shown once."), and a form of seven rows *1st card* … *7th card*, each a drop-down of the seven card names (position 2 to 7 then end with None; see the revision below). The note at the top is shortened to "Changes take effect at your next login."; the reconfigure command is in the README only. (A picture legend of the cards was tried in the preview and removed at the owner's request as clutter; the drop-downs name the cards.)

## Later stages: decisions already made

**Stage 2: our look for KWin's edge-tiling highlight.** KWin draws its tiling highlight from `outline.qml`, found through `kwinrc [Outline] QmlPath` (relative to the data directories). We ship our own `outline.qml` (our zone highlight look, KWin's own grow animation and timing kept; accent colour; fixed default strength, because KWin loads it outside the script and it cannot read our settings). `install.sh` (and a README one-liner for KDE Store users) copies it to a fixed folder, `~/.local/share/kwin/outline/kde-snap-overlay/outline.qml`, and sets the key; uninstall removes both. Removing the script any other way leaves our look in place instead of no highlight. Changes take effect at the next login. The README must state all of this clearly.

**Stage 3: Snap Assist.** After any snap (our popup's, and KWin's own edge, corner and Meta+arrow snaps; a settings toggle), every empty zone shows our zone highlight; only the next one, in reading order, holds the suggestions; a click fills it; dragging a suggestion onto any highlighted zone tiles it there while the others stay highlighted; the suggestions move to the next empty zone; when none is left the assist ends and the last window placed gets the focus. "Empty" is judged from KWin's own tiles; after KWin's own snaps the empty zones are the opposite half or the quarters truly left. Windows shown: this desktop on this monitor by default, with three wider choices (all desktops on this monitor, this desktop on every monitor, everything), an "include minimized" toggle and badges on cards from elsewhere. Thumbnail grid: padding round the zone, wrap into rows, shrink together, a readable minimum, then scroll. Placement is native (`Tile.manage`, `raiseWindow`, un-minimize, moving desktops or monitors with KWin's own calls) and activates nothing until the end; keyboard (arrows, Enter, Esc) and × close. Implementation notes from the research: a `Qt.Popup` window for keyboard and click-outside, `KWin.WindowThumbnail`, thumbnails freed on close.

**Revision (2026-12-06): position 1 always has a card.** The 1st position offers no None, so the popup always has at least one card. KConfigDialogManager stores a non-editable combo's `currentIndex`, so dropping None from position 1 alone would shift its indices against the others; None therefore moves to the end of the lists of positions 2 to 7 and every position stores the card's catalogue index (0–6), with 7 meaning None (position 1: range 0–6, the others 0–7). Defaults 0, 1, 2, 7, 7, 7, 7 give the same popup as before. A None between two cards still leaves no gap. The "no card at all" fallback (first three cards) remains for hand-edited files.
