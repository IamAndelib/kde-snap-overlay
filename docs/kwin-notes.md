# KWin behaviour this script depends on

Verified against KWin's source, branches `Plasma/6.4`, `Plasma/6.5`, `Plasma/6.6` and `master` (September 2026); every fact the script relies on was re-checked in `Plasma/6.8` (November 2026), where the `tests/kwin` suite also passes (KWin 6.8.2). Read files via the GitHub mirror: `https://raw.githubusercontent.com/KDE/kwin/<branch>/<path>`. References use function names, not line numbers, because lines drift. Re-check this page when the user moves to a new Plasma version.

## Tiles

**`Window::quickTileGeometry(mode, pos)`** (`src/window.h`) is `protected` and not `Q_INVOKABLE`. From QML, `window.quickTileGeometry` is `undefined`, so don't try to use it.

**Tile scripting surface** (`src/tiles/tile.h`): scripts see only the Q_PROPERTYs:
- `parent` (Tile, the C++ getter is `parentTile()`)
- `tiles` (list, C++ `childTiles()`)
- `relativeGeometry` (0..1 fractions of the output's MaximizeArea)
- `absoluteGeometry` (global px)
- `padding`, `minimumSize`, `windows`, `isLayout`

`tile.parentTile` and `tile.childTiles` are `undefined` in QML. Before 1.7.1 this made the preview fall back to 50/50 for any split that a single tile didn't touch. `KWin::RectF` (6.6+) is a `Q_GADGET`, so `.x/.y/.width/.height` are readable.

**QuickRootTile** (`src/tiles/quicktile.cpp`):
- It has no parent and exactly 8 child tiles, created in the order Left, Right, Top, Bottom, TopLeft, TopRight, BottomLeft, BottomRight. We identify them by geometry (`Logic.quickZoneFor`), not by order.
- They share **one horizontal split** (`setHorizontalSplit`) and **one vertical split** (`setVerticalSplit`), each clamped to [minimumSize, 1 − minimumSize]. The default minimumSize is 0.15 (`Tile::m_minimumSize`).
- `relayoutToFit` moves the shared split when a tile is resized.
- `tryReset` (on a window leaving a tile) resets the horizontal split to 0.5 when Left, Right and all corners are empty, and the vertical split to 0.5 when Top, Bottom and all corners are empty.
- Quick tiles have padding 0. A tiled window gets `Tile::windowGeometry()` = `absoluteGeometry` ∩ the output geometry (MaximizeArea-based and rounded, `Tile::absoluteGeometry`).

**Reaching the quick-tile root:** `TileManager::quickRootTile()` isn't invokable, and `Workspace.rootTile(output, desktop)` returns the *custom* (Meta+T) layout root. The only way in from a script is a quick-tiled window's `window.tile.parent`. `CustomTile` is the only tile type exposing `layoutDirection`, which is how custom tiles are rejected.

**`window.tile`** (`src/window.h`) is `Q_PROPERTY(Tile *tile READ requestedTile … NOTIFY tileChanged)`:
- `Window::requestTile` updates `m_requestedTile` synchronously and emits **`requestedTileChanged`** synchronously.
- `tileChanged` is emitted later (`Window::setTile`), once the client acknowledges.

## The drag/drop lifecycle

**Which windows tile:** `Tile::manage` refuses a window that isn't resizable (`isResizable()`: false when its minimum and maximum sizes match, under a size rule, or fullscreen), so `slotWindowQuickTile*` does nothing for it. KWin's own edge tiling skips such windows too.

**Start without motion:** a titlebar press held still for `startDragTime` starts the move anyway (`Window::startDelayedInteractiveMoveResize`). Cancelling or releasing then leaves the window where it was, so a cancel's `moveResize(initialGeometry)` emits no geometry change.

**Start:** `Window::startInteractiveMoveResize` records the initial geometry, maximize mode and quick-tile mode, then emits `interactiveMoveResizeStarted`. At that point `window.move` is true.

**During the drag** (`Window::updateInteractiveMoveResize`): on the first real step, a maximized window is unmaximized and a quick-tiled window is untiled (`setQuickTileModeAtCurrentPosition(None)`), while `move` is still true. By drop time the window is never tiled or maximized.

**Finish** (`Window::finishInteractiveMoveResize(bool cancel)`), in this order:
1. `leaveInteractiveMoveResize()`, after which `window.move` is **false**;
2. `doFinishInteractiveMoveResize()`;
3. if **cancel** (Escape): `moveResize(initialGeometry)`, then restore the maximize state (`setMaximize`, which emits `maximizedAboutToChange`) or the quick-tile mode (`setQuickTileMode`, which leads to `requestTile` and `requestedTileChanged`);
4. otherwise, if the output changed: `sendToOutput(moveResizeOutput())`. That returns early, because the window is already on that output, so the geometry isn't changed;
5. if electric-border maximizing: KWin applies its own quick tile or maximize. Shift-drop gives a custom tile;
6. `Q_EMIT interactiveMoveResizeFinished()`. **This is emitted for cancels too.**

So `requestedTileChanged` or `maximizedAboutToChange` for the dragged window between steps 1 and 6 means KWin handled the drop (the `dropHandled` logic in `connectWindow`). A window back at, or never moved from, its start position (a plain cancel, or a move that started without motion, see above) is caught in `onDrop` by comparing it with `dragStartPos`.

**Geometry timing** (`XdgSurfaceWindow::moveResizeInternal` in `src/xdgshellwindow.cpp`):
- a pure move (same size) updates `frameGeometry` **synchronously**;
- a size change waits for the client to acknowledge (asynchronous).

X11 moves are synchronous too.

## Tiling and activation

**`Workspace.slotWindowQuickTile*`** (`src/scripting/workspace_wrapper.cpp`) calls `Workspace::quickTileWindow` (`src/placement.cpp`), which runs `m_activeWindow->handleQuickTileShortcut(mode)`. It acts on the **active** window, with shortcut semantics: modes can combine, and tiling to the same side again moves the window to the next screen. That's safe here because the window is untiled by drop time.

**Meta+LMB** defaults to `Options::defaultCommandAll1()` = `MouseUnrestrictedMove` (`src/options.h`). In `Window::performMousePressCommand`, only the `MouseActivateRaiseAnd…` commands activate. So a Meta+drag moves the window **without activating it**.

**`Workspace.activeWindow`** is writable: `WorkspaceWrapper::setActiveWindow` calls `Workspace::activateWindow`. Activation is synchronous on Wayland; on X11 it may not be, in which case `onCommit` skips rather than tiling the wrong window.

## Multiple outputs

Verified in `Plasma/6.7` and `Plasma/6.8` and in the real-KWin test bed (`tests/kwin`).

**Which output a snap lands on:** `Window::handleQuickTileShortcut` tiles at `moveResizeGeometry().center()`, and `Window::setMoveResizeGeometry` sets the move output to `outputAt(geometry centre)`. So a quick-tile slot tiles on the output under the **window's centre**, not the cursor's. A wide window grabbed far off-centre can have its centre on another monitor than the cursor (and our popup). `onCommit` therefore calls `Workspace.sendClientToScreen` first (`Window::sendToOutput`: `moveToArea` keeps the relative position, so the centre lands on the new output, and `moveResizeGeometry` updates synchronously).

**Per-output virtual desktops** (new in 6.7, `[Windows] PerOutputVirtualDesktops`):
- `Workspace.currentDesktop` is the *active output's* desktop. Pointer motion makes the output under the cursor active (`PointerInputRedirection::updatePosition`), but activating a window makes *its* output active (`Workspace::setActiveWindow`). Use `Workspace.currentDesktopForScreen(output)` (6.7+, absent in 6.6).
- Moving a window to another output swaps the old output's desktop for the new output's (`Window::finishInteractiveOutputChange`; skipped if the window is already on the new one). It runs after interactive moves *and* at the end of `Window::sendToOutput`, so `Workspace.sendClientToScreen` needs no desktop handling from the script.
- `currentDesktopChanged(previous, current, output)` is emitted once per output whose desktop changed; without per-output desktops, once for every output.

**Painting:** KWin draws a window, internal windows included, on every output its geometry overlaps (its bounding rect, so the theme shadow outside the frame counts: about 10 px below a Breeze dialog). "Above the top edge" only hides the popup when no output is there: monitors stacked vertically, or a top panel (MaximizeArea starts below it), would show it. See `Logic.revealPositions`.

**Placement in the test bed:** `--virtual --output-count N` lays outputs out left to right at the given size; `kde_output_management_v2` moves, rescales and disables them at runtime. KWin 6.7 announces output devices through `kde_output_device_registry_v2.output` (a server-created `new_id`), which pywayland cannot receive, hence `tests/kwin/outputctl.c`.

## The popup dialog (libplasma)

`PlasmaCore.Dialog` sizes itself from its mainItem only while shown (`DialogPrivate::syncToMainItemSize` returns early for a hidden dialog). Before its first show its `height` is 0, so any position computed from it changes when it maps; the script places that first map without the slide (`placeInstantly`).

## Script settings and reconfigure

Verified in `Plasma/6.8`.
- The KWin Scripts settings dialog (`kcm_kwin4_genericscripted`, `GenericScriptedConfig::createUi`) stores into kwinrc `[Script-<pluginId>]` (`ScriptingConfig::configGroup`), the same group `KWin.readConfig` reads (`Script::config`).
- The dialog runs no script code: `GenericScriptedConfig::createUi` (`src/kcms/common/genericscriptedconfig.cpp`) only loads `contents/ui/config.ui` with `QUiLoader`, builds a `KConfigLoader` from `contents/config/main.xml` and binds the form's `kcfg_<key>` widgets with `addConfig` (KConfigDialogManager). So the page can only use what stock Qt widgets expose as a property; no widget exposes a list's order, hence the card position drop-downs instead of a draggable list. KConfigDialogManager (KF6 `kconfigdialogmanager.cpp`) stores a non-editable `QComboBox` by `currentIndex` and an editable one by its text, so the drop-downs are not editable and their item index is the stored Int.
- `KWin.readConfig(key, default)` (`JSEngineGlobalMethodsWrapper::readConfig`) is `KConfigGroup::readEntry(key, default)`. With a numeric default, KConfig (`KConfigGroup::convertToQVariant`) converts the stored text to the default's type and returns the default when that fails, so a hand-edited non-numeric value reaches the script as the key's default, never as text; the script's own checks (`clampNumber`, `slotLayouts`) still guard against what does arrive. The settings page, by contrast, clamps a stored value to the entry's `<min>`/`<max>` (KConfigLoader), so a hand-edited `layoutSlotN=8` shows as None on positions 2-7 (the clamp to 7 agrees with the script, which treats 8 as None), but `layoutSlot1=7` shows as the 7th card on position 1 (clamped to 6) while the script treats it as None; pressing Apply then writes the clamped value.
- `ScriptingConfig::reload()` is an empty "TODO: what to call", so the dialog never tells KWin. A running declarative script is not reloaded either: `Scripting::start` goes through `loadDeclarativeScript`, which returns early if the script is already loaded.
- What does reach the script is a reconfigure: `Workspace::slotReconfigure` reparses kwinrc and `Options::updateSettings` emits `configChanged`. `Options` is a QML singleton of `org.kde.kwin` (`QML_ELEMENT` + `QML_SINGLETON` in `options.h`), so `Connections { target: Options }` receives it. The test bed triggers the same with `org.kde.KWin /KWin reconfigure`. That D-Bus call (`DBusInterface::reconfigure` → `Workspace::reconfigure`) only starts a 200 ms single-shot timer; `slotReconfigure` runs when it fires, so the change lands shortly after the call returns (`Sandbox.reconfigure()` waits for `configChanged`). JS scripts see the same signal as `options.configChanged` (`Scripting` exposes `options` as a global).

## Other scripting facts
- `Workspace.cursorPos` notifies (`cursorPosChanged`), but the script polls every 16 ms by design.
- These signals exist in 6.4 and master: `windowAdded`, `windowRemoved`, `currentDesktopChanged` and `screensChanged` on Workspace; `frameGeometryChanged`, `requestedTileChanged`, `tileChanged`, `maximizedAboutToChange`, `quickTileModeChanged` and `interactiveMoveResize{Started,Stepped,Finished}` on Window.
- `Window.move` and `Window.resize` are Q_PROPERTYs (`isInteractiveMove`/`isInteractiveResize`).
- KWin's trimmed `org.kde.plasma.core` module for scripts lacks `FrameSvgItem` and `PlasmaCore.Types.NormalBackground`, so the cards are painted with Kirigami colours.

## Snap Assist

Verified in `Plasma/6.8` (and, for `Tile.manage`, available from 6.4) and in the real-KWin test bed (`tests/kwin`).

**Snaps and tiles**
- Every kind of snap ends in `Tile::manage` → `Window::requestTile` → `requestedTileChanged`, synchronously; `tileChanged` follows when the client acknowledges. This holds for a drop on our popup (`slotWindowQuickTile*`), KWin's own edge or corner drag, and Meta+arrow. The script therefore watches `requestedTileChanged` and judges the new `window.tile`.
- `Tile.manage(window)` and `unmanage` are invokable from scripts and neither activate nor raise the window, so the assist raises it itself (`Workspace.raiseWindow`, which exists and works).
- The quick tiles are eight overlapping tiles under one root, reached through a tiled window's `tile.parent`; a tile can list several windows, and can list a window of another desktop without that window being placed there. So occupancy is judged by desktop and minimized state, not by what the tile lists.
- On Wayland, `XdgSurfaceWindow::moveResizeInternal` (`src/xdgshellwindow.cpp`), when the size changes, only schedules a configure (an equal size updates the geometry at once); the frame position catches up after the client acknowledges. Geometry right after a tile change or a cancel is therefore not final: `Tile.manage` leaves `frameGeometry` at the old value until the configure is acked (then `frameGeometryChanged`). This is why a cancel is told from a snap by tile identity, and why the assist keeps a placed window's zone lit until the window fills its tile.
- At `interactiveMoveResizeStarted` the window still has its original tile (`Window::startInteractiveMoveResize` records `initialQuickTileMode` and emits the signal); KWin untiles it on the first drag step (`Window::updateInteractiveMoveResize` (`src/window.cpp`), `setQuickTileModeAtCurrentPosition(None)`). Recording `window.tile` at the start, and comparing it with the tile at the drop, tells a snap from an Escape cancel (which restores the old tile) and from a drag ending in the tile it began in. The same zone on another monitor is a different Tile object.
- A closing window is out of every tile before the script hears of it: each `Tile` connects `Workspace::windowRemoved` to `Tile::unmanage` in its constructor (`src/tiles/tile.cpp`), which also requests no tile for the window (`requestedTileChanged`), and the scripting `WorkspaceWrapper` forwards `windowRemoved` from a connection made later, at script load. So when a placed window closes, working the assist out again in `windowRemoved` sees its zone empty (observed in `tests/kwin`, `s_assist_placed_window_closes`). The closing window is still in `Workspace.stackingOrder` then: `Workspace::removeWindow` (`src/workspace.cpp`) emits `windowRemoved` before `updateStackingOrder`, and the closed window stays in the stack until its close animation ends (`removeDeleted`, `removeFromStack`), so the script excludes it from the windows offered, offered or placed alike (otherwise a blank card offers it). Tiles created after the script loaded (an output plugged in, a desktop added; `TileManager`, `src/tiles/tilemanager.cpp`) connect after it and would still list the window then; a screens change ends the assist anyway.
- `Tile::manage` does not refuse a minimized window: it is tiled while hidden, and activating it afterwards unminimizes it. The script therefore follows `minimizedChanged`, `desktopsChanged` and `outputChanged` (all `Window` NOTIFY signals, `src/window.h`) of the windows an assist offers or placed, and works the assist out again.
- Maximizing (Meta+PgUp) a quick-tiled window goes `exitQuickTileMode` → `TileManager::forgetWindow` → `Tile::forget` → `Window::forgetTile`, which emits `requestedTileChanged` with no tile: the script sees the window leave its tile. Setting `onAllDesktops` on a quick-tiled window untiles it at once (observed in `tests/kwin`; `setOnAllDesktops`, `setDesktops` and `doSetDesktop` have no tile code).

**Desktop switches**
- During a desktop switch `Workspace::updateWindowVisibilityAndActivateOnDesktopChange` re-tiles every window shown on the new desktop of that output (`requestTile(tileForWindow(window, newDesktop))`, which is none for a window on all desktops that is tiled only on another desktop) and activates a window only if that output is the active one. The script's `currentDesktopChanged` is `VirtualDesktopManager::currentChanged` forwarded by `WorkspaceWrapper` (`src/scripting/workspace_wrapper.cpp`), connected after `Workspace::slotCurrentDesktopChanged` (`src/workspace.cpp`) runs: by connection order, the re-tiling (`requestedTileChanged`) and any focus change reach the script before the desktop signal, and on the pointer's monitor a switch usually ends an open assist through the focus change first. A snap waiting out its settle wait must be cancelled by the desktop signal, and an assist on another monitor must not be ended by that monitor's re-tiling.

**Focus and input**
- Internal (script) windows never take focus, so showing the assist activates nothing. Under focus follows mouse they also never take or clear focus when the pointer crosses them or when they map under a resting pointer: no `windowActivated` is emitted, `windowActivated(null)` included (observed in `tests/kwin`).
- That is why the highlighted zones take the mouse: with focus follows mouse a click-through zone would hand focus to the window underneath on the way to the cards.
- Pointer focus stays on the item under a pressed button, so a dragged card keeps receiving the pointer while it crosses other zones.
- A click inside the active, top-most window reaches it with no activation, raise or signal, so the script cannot see it; an assist cannot end on such a click.

**Drawing**
- **The assist's windows carry `Qt.ToolTip`, as the edge highlight does, so Dim Inactive leaves them undimmed.** Internal windows are always `WindowType::Normal` (`InternalWindow::windowType`) and Dim Inactive skips only popups (`canDimWindow`, see the edge-tiling highlight section below): without the `Qt::Popup` bits the lit zones and cards draw dimmed whenever the active window is another one, which during an assist is always (measured in `tests/kwin`: `(44, 75, 96)` against the zone overlay's `(31, 87, 117)`, alpha 128). `Qt.ToolTip` carries those bits but gives no popup grab: `InternalWindow::hasPopupGrab` (`src/internalwindow.cpp`) is `!TransparentForInput && Popup && !ToolTip`, so a click outside still reaches what is under it, and the zone windows still take the mouse and never take focus (`s_assist_click_empty_zone_ends`, `s_assist_ffm_cross_to_cards`). Their layer does not change: `Window::belongsToLayer` puts every internal window in the overlay layer before it looks at popups. What does change is the open and close animation: the Scale effect skips popup windows (`isScaleWindow`, `window.popupWindow`) and Fading Popups fades them instead (150 ms in, 600 ms out, both on by default), as it does the zone overlay. Checked in `tests/kwin` (`s_assist_dim_inactive`).
- `WindowThumbnail` (`org.kde.kwin`) needs OpenGL compositing and keeps its window rendering for as long as it exists, so thumbnails are created only while an assist is open (a `Loader`). Without OpenGL KWin draws no picture.
- **A script window hidden and shown again is a new KWin window.** KWin's QPA (`src/plugins/qpa/window.cpp`): `Window::setVisible(true)` maps, creating an `InternalWindow`, and `setVisible(false)` unmaps, `InternalWindow::destroyWindow` (`closed`, then `Workspace::removeInternalWindow`); a geometry change of a mapped window is only `InternalWindow::moveResize`, committed at once when the size is unchanged (`moveResizeInternal`). With `Qt.ToolTip` every unmap is a popup closing, which Fading Popups fades out where it was over 600 ms: the copy following a dragged card therefore stays mapped for the whole assist (empty and 1x1 while no card is dragged) and a drag only resizes, moves and fills it; unmapped and mapped again during a drag, it leaves a trail of fading copies (`s_assist_drag_no_trail` counts one add when the assist opens and one remove when it ends, with the animations on). Its close at the assist's end is the one fade, of an empty window. KWin stacks a newly mapped internal window above those mapped before it, and QML completes a component's windows in reverse order of declaration, so the copy (declared last) maps first and a zone lit again later maps after it: both would draw over the copy. A drag starting therefore raises it with `Workspace.raiseWindow`, which restacks our own internal window without activating anything (checked in `tests/kwin`: the active window stays the snapped one). Test-bed caveat: ScreenShot2 (`src/plugins/screenshot/screenshot.cpp`) renders the scene afresh into an offscreen target with full damage, so a capture never shows a region the compositor failed to repaint; a nested KWin (Wayland backend) inside the sandbox, captured from the outer one, does show the inner one's own damage-tracked frames.

**Test bed**
- The sandbox's fake-input keyboard triggers KWin's global shortcuts: Meta+arrow, Meta+Shift+arrow and Meta+PgUp work (`Sandbox.shortcut`).

## The edge-tiling highlight (outline.qml)

Verified in `Plasma/6.8` (`src/outline.cpp`, `src/qml/outline/plasma/outline.qml`).
- `OutlineVisual::show()` loads one QML file, located with `QStandardPaths::locate(GenericDataLocation, kwinrc [Outline] QmlPath)`, default `kwin/outline/plasma/outline.qml`. The user data directory (`~/.local/share`) is searched before the system ones, so a personal file at that path wins and deleting it restores KWin's default.
- The component is created once, on the first highlight of the session: a new or removed file applies at the next login.
- The QML gets a context property `outline` with `geometry`, `visualParentGeometry` (where to grow from), `unifiedGeometry` (the window to cover) and `active`. The default is a `Window` with a `KSvg.FrameSvgItem` (`widgets/translucentbackground`) animated from `visualParentGeometry` to `geometry` over `Kirigami.Units.longDuration`, `Easing.InOutCubic`.
- It runs in KWin's QML engine, outside our script: it cannot read our settings or import `main.js`. `contents/outline/Frame.qml` (which `outline.qml` loads from the package) therefore repeats the overlay's alphas, and `tests/outline.test.mjs` compares them with `main.js`.
- Observed in `tests/kwin` (KWin 6.8.2, virtual backend): a drag held at a screen's left edge, or at the outer right edge of the right monitor of a side-by-side pair, shows the highlight over that half and quick-tiles the window there on release. The highlight is an internal window without a caption, stacked above the dragged window; its geometry is `unifiedGeometry`, which includes the dragged window's frame, not just the target half. KWin's default (Plasma theme `default`, Breeze light colours) captures as a light grey, `(215, 216, 217)` at alpha 229; ours as the Breeze highlight at half alpha, `(31, 87, 117)` premultiplied at alpha 128, the same pixel as the zone overlay's fill.
- **Dim Inactive dims KWin's own highlight** (`src/plugins/diminactive/diminactive.cpp`, `canDimWindow`, checked on every paint): it dims every window that is not the active one and is a normal window, dialog, utility, dock or desktop, and skips popups (`isPopupWindow()`). Internal windows are always `WindowType::Normal` (`InternalWindow::windowType`), and `InternalWindow::isPopupWindow()` is true only with the `Qt::Popup` bits in the window flags. KWin's default outline window has none, so with the effect on (the owner's desktop) it draws dimmed, while the zone overlay (`Qt.Popup`) does not: measured in `tests/kwin` as `(44, 75, 96)` against `(31, 87, 117)`. (Translucency's inactive rule means to skip popups too, but tests `window.popup`, a property effect windows don't have (`popupWindow` is), so it treats both windows alike.) Our `outline.qml` adds `Qt.ToolTip`, which carries the `Qt::Popup` bits but no popup grab (`InternalWindow::hasPopupGrab` excludes `Qt::ToolTip`) and stays out of Qt's own popup list (`QWindow::type()` is `ToolTip`, and only `Qt::Popup` windows join it, `qwindow.cpp`). Nothing else changes for the outline: its layer is decided by `isOutline()` before the popup check (`Window::belongsToLayer`), `Workspace::addInternalWindow` never looks at it, and the effects that check popups (glide, fall apart, fade, scale, fading popups) treat the outline the same way already. The translucency effect's `Dialogs` rule never applies to internal windows (they are never dialogs).
- **The highlight file can depend on the script's package.** KWin creates the outline component from a file URL (`QQmlComponent` on the located path, `src/outline.cpp`), so `Qt.resolvedUrl` in it resolves relative to `<data>/kwin/outline/plasma/`, and a `Loader` can load `../../scripts/kde-snap-overlay/contents/outline/Frame.qml` from the installed package. A missing file sets `Loader.Error` synchronously (local files load synchronously), before the window is first shown, so a `flags` binding on that status is in place when KWin creates the internal window (which reads the flags once, in its constructor). Observed in `tests/kwin`: without the package, our file draws exactly KWin's default pixel, dimmed by Dim Inactive like KWin's, `(189, 189, 190)` at alpha 229.
