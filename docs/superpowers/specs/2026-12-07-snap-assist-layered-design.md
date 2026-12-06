# Snap Assist for layered tiling (design)

Status: written overnight 2026-12-06/07 under the owner's standing delegation (the owner asked for this behaviour and research on it, then delegated finishing the planned work before morning). Research with sources: `.superpowers/sdd/2026-12-06-snap-assist-3a/research-layered.md` (git-ignored). Choices are marked *my call* where the owner did not decide.

## Intent

The owner's case: two windows tiled side by side (A left half, C right half), then a third (D) snapped to the top-left quarter over A. Snap Assist stays silent today, because bottom-left overlaps A's left-half tile and the right quarters overlap C, so every zone counts as taken. The owner wants the assist to read how the windows actually sit on screen and offer the best grid: here, bottom-left is only A showing through, so it should light up and offer windows, and picking A gives D top-left, A bottom-left, C right.

## Prior art (from the research)

- PowerToys FancyZones has no Snap Assist (request PowerToys#11203 open since 2021); windows join zones without any occupancy check. Nothing to copy.
- Windows 11 fills the opposite half or a layout's empty zones; its behaviour in this exact layered case is undocumented.
- The GNOME extension Tiling Assistant solves exactly this: walking the stacking order from the top, a tiled window counts only when no window above it overlaps its tile; covered windows are skipped as "occupiers" but still offered as candidates.

## Goal

A quick-tiled window occupies its zone only if it is in the **visible top layer**: no quick-tiled window above it (the snapped window first, then the stacking order from the top) overlaps its zone. Zones are then judged empty exactly as in 3a (`assistZones` unchanged) against that top layer only. Windows not in the top layer (covered ones, like A) are offered like any other window.

## Decisions (*my calls*, for the owner to check)

1. Covered windows are offered (A, or a window hidden behind another in the same tile): yes — it is the window the user most likely wants back.
2. With A left and D top-left and nothing on the right, bottom-left joins the empty right quarters: yes, it follows from the same rule.
3. Floating or maximized windows never change what counts (only quick-tiled windows take part in the layering): keeps the rule predictable and close to 3a.
4. Order stays most recently used first (no special place for the covered window): consistent with 3a; the covered window is usually recent anyway.

## Non-goals

Custom (Meta+T) tiles, a scored "best grid", floating windows hiding tiles, changing what happens after a placement (each placement re-reads the tiles and the stacking order as today).

## Design

A pure function in `contents/code/main.js`, e.g. `topLayerOccupied(snappedZone, tiled)` where `tiled` is the list of quick-tiled windows on that monitor and desktop (not minimized) as `{window, zone}` in stacking order from the top: walk it from the top, starting with the snapped zone as the first kept zone; a window is kept when its zone overlaps no zone of a window *above it* (kept or not: a covered window still covers what lies below it — *my call*, it matches what is visible); the result is the kept zones and windows. `assistOffer` in main.qml builds `tiled` from the quick tiles' windows and `Workspace.stackingOrder`, and passes the kept zones to `assistZones` and the kept windows as `occupied` to `isAssistCandidate`. Everything else (placement, ending, refresh after each placement) is unchanged; a refresh after a placement recomputes the top layer, so placing A bottom-left makes A part of the top layer.

## Testing

Unit: the owner's case (A left, C right, D top-left → kept D, C; empty: bottom-left; A offered), A left + D top-left only, quarters all filled then one re-snapped over another, two windows stacked in the same half (the lower one offered, the half occupied), three layers, and 3a's cases unchanged (a regression table). `tests/kwin`: the owner's case end to end (assist opens on bottom-left with A offered; picking A tiles it bottom-left; the assist ends and A is active), and a three-layer stack. Mutation: count every tiled window as occupying (3a's rule) → the owner's-case tests fail.
