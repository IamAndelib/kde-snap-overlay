# Snap groups: bring up snapped windows together (design)

Status: draft for the owner's approval. This is idea 2 of the 2026-12-07 ideas list (`.superpowers/ideas/ideas-2026-12-07.md`, git-ignored). The owner picked it first: "that sounds promising and will allow us to get the windows workflow better on kde". The owner decided "Way A" (the group is whatever is snapped side by side on screen, nothing remembered) as "less complex, predictable and intuitive, hassle free". The setting's name is the owner's. Choices marked *my call* are mine, for the owner to check.

## Intent

The editor is snapped left and the browser right. A floating file manager or a settings window ends up over the browser. Later you click the editor (its taskbar entry, Alt+Tab, or a visible part of it). Today only the editor comes up and the browser stays buried. With this feature, the windows snapped beside it come up with it, so the arrangement you built comes back in one click. Windows 11 (Snap Groups) and the GNOME Tiling Assistant extension do the same. KWin has nothing like it: nothing in `activation.cpp` or `layers.cpp` looks at tiles (verified, Plasma/6.8).

## Goals

- When a quick-tiled window comes to the top of the stack, however that happened (click, taskbar, Alt+Tab, a window activating itself), the other windows in the **visible top layer** of quick tiles on its screen and desktop are raised right behind it.
- The window that came up stays on top and keeps the focus. The others are raised only, **never activated**.
- An opt-in setting: **"Bring up snapped windows together"** (the owner's wording), off by default.
- Cheap when idle: with the setting off, no per-window stacking hookups at all.

## Non-goals

- **Grouping in the taskbar or Alt+Tab** (a single entry or hover preview for the whole group, as in Windows 11). KDE's taskbar is a Plasma widget that groups by application only, and a KWin script can't add or change its entries. Doing this would mean a taskbar of our own, which the owner has ruled out ("no need to reinvent the wheel").
- Remembered groups (owner: Way A).
- Un-minimizing anything.
- Custom (Meta+T) tiles.
- Other screens or desktops.
- X11.

## Anti-goals

- Activating any window other than the one the user brought up, or stealing the focus.
- Anything happening on mouse hover under focus follows mouse. Hover activates but doesn't raise, so nothing happens. (If the user turned on KWin's own autoraise, which is off by default, then hover raises and the group follows. That is what they asked KWin to do.)
- A raise loop, flicker, or visible restacking churn.
- Interfering with Snap Assist, the popup or the zone overlay.

## Decisions

**Owner:**
1. The group is what is snapped side by side on that screen right now (Way A). The rule is the existing `topLayer` from the layered-tiling design: walk the stacking order from the top, seeded with the raised window's zone; a quick-tiled window joins when no tiled window above it overlaps its zone.
2. The setting is named "Bring up snapped windows together".
3. The group comes up **only when the user brings a snapped window up** (a click on it, its taskbar entry, Alt+Tab, or a window raising itself), never as a side effect: closing, minimizing or moving a floating window that covered part of the group, a new window appearing, and a fresh snap (popup drop, Meta+arrow, KWin edge tiling, Snap Assist finishing) bring nothing up by themselves.

**My calls, for the owner to check:**

4. Minimized windows are not part of the group, since they aren't on screen.
5. Floating and maximized windows never trigger a group raise and are never raised. A floating window parked over the group ends up behind it when the group comes up; that is the feature.
6. A covered window brought up (for example Alt+Tab to the browser hidden behind the chat in the same half) seeds its own top layer. The editor beside it comes up; the chat stays behind.
7. Suspended while Snap Assist is open, while our own placement is in progress, and during a drag (popup or KWin move). Snap Assist already raises the windows it places, and its own rules decide what shows.
8. The check box sits in a new settings group "Snapped windows" under "Snap Assist". Its tooltip says what it does and that nothing is activated.
9. What counts as a window here: a normal window (`normalWindow`) that is not ours, not keep-above, not skip-switcher, and on that output and desktop (all-desktops windows included). A dialog or other transient stands in for its main window, so clicking A's dialog counts as bringing A up. Notifications, OSDs, launchers, docks and the desktop are ignored, both as triggers and as "windows in between".

## Approaches considered

- **A. Watch stacking (chosen).** Hook `Window.stackingOrderChanged` (Q_PROPERTY `stackingOrder`, NOTIFY `stackingOrderChanged`, window.h:403; emitted by `Window::setStackingOrder` only when the index changes, window.cpp:326) on quick-tiled windows. This catches every way a window comes up, including the taskbar and Alt+Tab, and stays silent on hover under focus follows mouse.
- **B. Watch activation (`Workspace.windowActivated`).** Rejected: under focus follows mouse, hover activates without a raise, so the group would come up on hover (anti-goal). It would also miss a raise without activation.
- **C. Hook the taskbar or Alt+Tab.** Impossible from a KWin script.

Scripting has no workspace-wide stacking signal. `Workspace.stackingOrder` is a property without NOTIFY (workspace_wrapper.h:146), so the hookup has to be per window.

## Design

- **Pure rule** in `contents/code/main.js`:
  - `groupToRaise(trigger, triggerZone, tiled)`: `tiled` is the quick-tiled, non-minimized windows on the trigger's output and current desktop, as `{window, zone}` from the top of the stack, without the trigger.
  - It returns the members to raise: `topLayer(triggerZone, tiled).windows`, in their current stacking order (lowest first, so their relative order is kept).
- **When.** A stacking change on a quick-tiled window, collected with one `Qt.callLater` per burst, since KWin reindexes every window on each restack. A group raise needs a real raise (decision 3): the window's `stackingOrder` index went **up** since the last pass (the script keeps the last seen index per hooked window), not merely stayed while windows above it left. KWin counts the index from the bottom, so a window closing or minimizing above it leaves its index unchanged, and one leaving below lowers it; neither is a raise. A newly mapped window goes on top and raises no tiled window. A fresh snap starts no group raise: our own drags and Snap Assist are suspended (decision 7), and a keyboard snap should restack nothing. That last point is not yet verified: check it in `tests/kwin`. If a keyboard snap does raise the window, the pass right after a window's tile change is ignored. Then:
  - the trigger is the top-most normal window (not ours, not a dock or desktop, not keep-above) of that output and desktop in `Workspace.stackingOrder`;
  - it must be quick-tiled;
  - the feature must not be suspended (decision 7).
  Nothing happens if the members already sit directly below the trigger, with no other normal window between them. That check makes the feature idempotent and loop-free: our own raises re-fire the signal, find the group in place, and stop. A re-entrancy guard covers the raises themselves.
- **How.**
  - `Workspace.raiseWindow(member)` for each member, lowest first, then `Workspace.raiseWindow(trigger)` so it stays on top.
  - `raiseWindow` keeps KWin's layer rules (keep-above windows and transient dialogs stay right) and never activates (kwin-notes).
- **Hookups.**
  - Only while the setting is on, and only for windows that are quick-tiled (tracked through `requestedTileChanged`), connected and disconnected as they tile or float.
  - Turning the setting off (reconfigure) disconnects everything.
  - Closed windows drop out through the existing `windowRemoved` path.
- **Logging.** One debug line per group raise (`[kde-snap-overlay] group raise …`), built only when debugLog is on.

## Testing

- **Unit** (`groupToRaise`):
  - two halves;
  - quarters;
  - the layered cases from the layered spec's table (a covered window brought up brings its own layer; the window covering it is not raised);
  - floating and minimized windows ignored;
  - nothing to do when the group is already in place.
- **Lifecycle** (fake KWin):
  - no raise on activation alone;
  - a raise on a stacking change of a top-most tiled window;
  - the trigger raised last;
  - nothing activated;
  - no loop (a second pass does nothing);
  - suspended during an assist and a drag;
  - no hookups with the setting off, and all dropped on reconfigure.
- **`tests/kwin`:**
  - `s_group_raise_on_click`: A left, B right, floating C over B; clicking A puts B above C, with A active and B not activated.
  - `s_group_ffm_hover_no_raise`: under focus follows mouse, hovering A leaves the stacking unchanged.
  - `s_group_covered_layer`: the owner's layered case.
  - `s_group_other_desktop_untouched`: per-output desktops on two screens.
  - `s_group_off_by_default`.
  - `s_group_no_raise_on_side_effects`: closing the floating window over the group, Meta+arrow, a popup drop and a Snap Assist finish each leave the other members where they were.
  - A stress-driver action that clicks or raises tiled windows with the setting on, so the invariants run with it.
- **Mutation checks:**
  - trigger on `windowActivated` instead (the hover test fails);
  - raise every tiled window (the layered test fails);
  - drop the idempotence check (the no-loop test fails).
- **Settings test:** the key in main.xml, config.ui, main.qml and the README.

## Left to the builder

The exact names, where the hookup code sits in `main.qml`, and how the stress driver's new action is weighted.

## Sequencing

This is built on its own branch, `feat/snap-groups`, cut from `feat/snap-assist` once the pressure-test and performance plan's commits have landed there (no merge to `main` needed first). That plan's efficiency pass edits the same `main.qml` handlers, and this feature reuses its `topLayer` and the cheap-when-idle rules.
