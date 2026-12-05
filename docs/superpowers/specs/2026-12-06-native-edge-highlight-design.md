# Stage 2: our look for KWin's edge-tiling highlight (design)

Status: approved by the owner (2026-12-06). Stage 2 of the three agreed stages (stage 1: settings page and layout cards; stage 3: Snap Assist).

## Intent

When a window is dragged to a screen edge or corner, KWin previews the quick tile with a plain translucent panel. The owner wants that preview to look like our zone overlay, so dragging to an edge and dropping on a popup zone feel like one product. Ground rules: as native as possible (KWin keeps deciding when, where and how it animates; we only change how the box is drawn), nothing that could leave the user with no highlight, and uninstall/restore explained clearly.

## How KWin draws it (KWin `Plasma/6.8`, verified)

- `OutlineVisual::show()` (src/outline.cpp) loads one QML file, located with `QStandardPaths::locate(GenericDataLocation, kwinrc [Outline] QmlPath)`, default `kwin/outline/plasma/outline.qml`. The user data directory (`~/.local/share`) is searched before the system ones.
- The component is created once, on the first highlight of the session, so a new or removed file applies at the next login.
- The QML gets a context property `outline` with `geometry`, `visualParentGeometry` (where to grow from), `unifiedGeometry` (the window to cover) and `active`. The default (src/qml/outline/plasma/outline.qml, ~120 lines) is a `Window` with a `KSvg.FrameSvgItem` (`widgets/translucentbackground`) animated from `visualParentGeometry` to `geometry` over `Kirigami.Units.longDuration`, `Easing.InOutCubic`.
- It runs in KWin's QML engine, outside our script: it cannot read our settings.

## Approaches

1. **Own folder + setting** (agreed earlier): our file in `~/.local/share/kwin/outline/kde-snap-overlay/outline.qml`, `kwinrc [Outline] QmlPath` pointing at it. If the file disappears while the setting stays, KWin finds nothing and shows no highlight at all; restoring takes two steps.
2. **Same name, personal folder** (chosen, 2026-12-06): our file at `~/.local/share/kwin/outline/plasma/outline.qml`, no setting. KWin finds ours before its own; deleting the one file brings the default back by itself. Cost: it shares KWin's file name, so another tool doing the same would clash (rare; handled below).
3. Rejected: putting `QmlPath` at the file inside the script package (uninstalling the script would leave a dangling setting → no highlight), or a KWin effect (reinventing what KWin already does).

## Design

**The file.** `contents/outline/outline.qml` in the package (so KDE Store installs carry it too). It keeps KWin's structure and behaviour exactly: the `Window`, the `outline` bindings, the grow animation from `visualParentGeometry`, the `unifiedGeometry` skip, the timing and easing. Only the drawn item changes: a `Rectangle` matching our zone overlay at its default strength, radius 12, fill `Kirigami.Theme.highlightColor` at alpha 0.5, border 2 px of `highlightColor` at alpha 0.85 (the values `ColorHelper` produces with the default fill opacity 50 %). Imports only what KWin's default uses minus KSvg (`QtQuick`, `QtQuick.Window`, `org.kde.kwin`, `org.kde.kirigami`). Its first comment line carries a marker, `kde-snap-overlay outline`, used to recognise our copy. Licence: derived from KWin's file, so it keeps KWin's SPDX line and copyright and adds ours; `NOTICE` lists it.

**Installing.** `install.sh install` copies it to `~/.local/share/kwin/outline/plasma/outline.qml`, unless a file without our marker is already there (another tool's): then it leaves it alone and says so. `install.sh uninstall` deletes it only if it carries our marker. Both print that the change shows after the next login. KDE Store users get a README one-liner (copy from `~/.local/share/kwin/scripts/kde-snap-overlay/contents/outline/outline.qml`). `dev/preview.sh` installs it with the preview; `--restore` removes it (the 1.9.0 release has none).

**README section "Edge-tiling highlight".** What it changes; that it is a separate file KWin loads, so uninstalling the script from System Settings or the KDE Store does not remove it; the one command that restores KWin's default (`rm ~/.local/share/kwin/outline/plasma/outline.qml`, then log out and in); that `install.sh uninstall` does it for you.

**One look for both highlights.** The `highlightOpacity` setting (fill opacity, 5–100 %, default 50, settable by hand since before 1.9.0 and on the stage 1 settings page) is removed: the popup's zone overlay and the edge highlight both draw the fixed 50 % fill, so they always look the same. The edge highlight cannot follow a setting (KWin loads it outside the script, and reading kwinrc from there would need a tool that can rewrite it). Users who changed it go back to 50 %; the CHANGELOG says so. Owner's call, 2026-12-06.

**Non-goals.** No setting for it (KWin loads it outside the script); no change to when KWin shows the highlight; no change to our popup's own overlay.

## Testing

- Unit (node): the file exists and is shipped by `package.sh`/`install.sh`; it has the marker; it binds `outline.geometry`, `outline.visualParentGeometry`, `outline.unifiedGeometry`, `outline.active`; it imports nothing beyond the four modules; its colours/radius match `ColorHelper`'s fixed values; the popup overlay uses the same fixed fill (no `highlightOpacity` read anywhere, not in main.xml, config.ui or the README table).
- `pyside6-qmllint` on it (no new warning types beyond the KWin context property).
- `tests/kwin`: a scenario with our file in the sandbox's data directory: drag a window to the left edge → the highlight window appears over the left half and a screenshot pixel inside it is accent-tinted; a sibling without the file shows KWin's default (so the override is what changed it).
- `install.sh`: a container test with a throwaway `HOME`: install copies; a foreign file is not overwritten; uninstall removes ours, never a foreign one.
- Mutation checks for each.

## Left to the builder

Exact test mechanics in the sandbox (data directory override, which pixel), the README wording, how the marker is matched in shell.
