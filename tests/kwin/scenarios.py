"""Multi-monitor scenarios for kde-snap-overlay, run against a real KWin.

Each scenario builds its own sandbox (tests/kwin/sandbox.py), drives real
pointer drags and checks what KWin actually did: where the popup and the
zone overlay were shown, and where the dropped window was tiled.

Usage: see tests/kwin/README.md (python3 -I tests/kwin/scenarios.py --help).
"""

import argparse
import json
import os
import random
import re
import signal
import subprocess
import sys
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sandbox import (HERE, PKG_ID, KEY_DOWN, KEY_ESC, KEY_LEFT, KEY_LEFTMETA, KEY_LEFTSHIFT, KEY_PAGEUP, KEY_RIGHT,  # noqa: E402
                     KEY_UP, QML, RGBA_BYTE_ORDER, Sandbox, missing_requirements)

# The popup's geometry and default settings, as in contents/ui/main.qml.
# A card has the shape of its screen's work area (main.js cardSize): CARD on
# the default 1920x1080 screens (a panel's few px stay within zone_point's
# tolerance), other sizes where a scenario passes card=.
CARD = CARD_W, CARD_H = 130, 73
GAP, PAD = 10, 14
ROW_W = 3 * CARD_W + 2 * GAP
TOP_GAP, PEEK = 25, 15
# The trigger band reaches MARGIN (activationMargin) beyond the popup on each
# side; the popup is POPUP_W wide (cards, padding and the Breeze dialog frame).
MARGIN = 60
POPUP_W = ROW_W + 2 * PAD + 8
# Each zone's card among the default three (main.js LAYOUTS) and its
# fractions of the card / screen as (x0, x1, y0, y1), given the grid splits h
# and v (main.js zoneRectFrac).
LAYOUT_OF = {"left": 0, "right": 0, "top": 1, "bottom": 1,
             "topLeft": 2, "topRight": 2, "bottomLeft": 2, "bottomRight": 2}


def zone_frac(zone, h=0.5, v=0.5):
    return {"left": (0, h, 0, 1), "right": (h, 1, 0, 1), "top": (0, 1, 0, v), "bottom": (0, 1, v, 1),
            "topLeft": (0, h, 0, v), "topRight": (h, 1, 0, v),
            "bottomLeft": (0, h, v, 1), "bottomRight": (h, 1, v, 1)}[zone]


SHOTS = None
# All seven cards in catalogue order: slots 4-7 get the four optional cards,
# catalogue indexes 3-6 (slots 1-3 keep their defaults: columns, rows, quadrants).
ALL_CARDS = {"layoutSlot%d" % n: str(n - 1) for n in range(4, 8)}


class Fail(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise Fail(msg)


def rect(d):
    return (d["x"], d["y"], d["w"], d["h"])


def near(a, b, tol=2):
    return a is not None and b is not None and all(abs(p - q) <= tol for p, q in zip(a, b))


def contains(screen_geo, x, y):
    gx, gy, gw, gh = screen_geo
    return gx <= x < gx + gw and gy <= y < gy + gh


def screen_of(sb, name):
    for s in sb.screens():
        if s["name"] == name:
            return rect(s["geo"])
    raise Fail("no screen " + name)


# Our two caption-less internal windows are told apart by height, which holds
# for any card count: the popup is one or two card rows (109 to 246 px), while
# the zone overlay covers a whole work area (>= 540 px even at 200 % scale).
# Width cannot tell them apart: seven cards make a popup ~1006 px wide. The
# test panel (open_panel) is a third caption-less window: a short strip as
# wide as its screen, which the popup never is (the cards wrap first).
POPUP_MAX_H = 300


def internal_windows(sb):
    """Visible caption-less windows that are not a panel strip."""
    st = sb.state()
    widths = {s["name"]: s["geo"]["w"] for s in st["screens"]}
    return [w for w in st["windows"]
            if w["caption"] == "" and w["visible"] and
            not (w["geo"]["h"] < POPUP_MAX_H and w["geo"]["w"] >= widths.get(w["output"], 0))]


def popup(sb):
    """Our selector dialog: the short caption-less internal window."""
    c = [w for w in internal_windows(sb) if w["geo"]["h"] < POPUP_MAX_H]
    return c[0] if c else None


def overlay(sb):
    """The zone overlay: the tall caption-less internal window."""
    c = [w for w in internal_windows(sb) if w["geo"]["h"] >= POPUP_MAX_H]
    return c[0] if c else None


def popup_size(cards, card=CARD, rows=1):
    """The popup's size with `cards` cards in `rows` balanced rows."""
    cols = -(-cards // rows)
    return (cols * card[0] + (cols - 1) * GAP + 2 * PAD + 8, rows * card[1] + (rows - 1) * GAP + 2 * PAD + 8)


def card_origin(index, count, cols, card=CARD):
    """A card's offset in the card grid (main.js cardOrigin): rows of `cols`,
    a shorter last row centred."""
    card_w, card_h = card
    row = index // cols
    in_row = min(cols, count - row * cols)
    return ((index % cols) * (card_w + GAP) + (cols - in_row) * (card_w + GAP) / 2, row * (card_h + GAP))


def zone_point(p, zone, layout_index=None, cards=3, h=0.5, v=0.5, card=CARD):
    """Centre of a zone's mini-target on card `layout_index` (default: the
    zone's card among the default three) of the popup `p`, which must show
    exactly `cards` cards (pass `cards=` for any other count: the default
    is three) of size `card` (the screen's shape). The columns and rows are read off the popup's measured size
    (cards, padding and the Breeze frame, as POPUP_W), and the card grid is
    centred in the dialog frame; good to a few px, and every zone is >= 39x21
    px. A popup that cannot be `cards` balanced cards wide (a wrong or
    forgotten `cards=`) fails loudly instead of hovering the wrong place."""
    px, py, pw, ph = rect(p["geo"])
    card_w, card_h = card
    if layout_index is None:
        layout_index = LAYOUT_OF[zone]
    frame_w = POPUP_W - ROW_W  # padding plus Breeze frame, the same on both axes
    cols = round((pw - frame_w + GAP) / (card_w + GAP))
    rows = round((ph - frame_w + GAP) / (card_h + GAP))
    grid_w = cols * card_w + (cols - 1) * GAP
    grid_h = rows * card_h + (rows - 1) * GAP
    check(cols >= 1 and rows >= 1 and abs(pw - (grid_w + frame_w)) <= 4 and abs(ph - (grid_h + frame_w)) <= 4
          and cols * rows >= cards and cols == -(-cards // rows),
          "zone_point: the popup %sx%s is not a balanced grid of %d cards (%dx%d measured); "
          "pass cards= for a popup of another card count, card= for another card size" % (pw, ph, cards, cols, rows))
    ox, oy = card_origin(layout_index, cards, cols, card)
    x0 = px + (pw - grid_w) / 2 + ox
    y0 = py + (ph - grid_h) / 2 + oy
    fx0, fx1, fy0, fy1 = zone_frac(zone, h, v)
    return (x0 + card_w * (fx0 + fx1) / 2, y0 + card_h * (fy0 + fy1) / 2)


def zone_rect(screen_geo, zone, h=0.5, v=0.5):
    """Where KWin's quick tile for `zone` puts a window on that area."""
    x, y, w, hh = screen_geo
    fx0, fx1, fy0, fy1 = zone_frac(zone, h, v)
    return (round(x + w * fx0), round(y + hh * fy0), round(w * (fx1 - fx0)), round(hh * (fy1 - fy0)))


def centre(win):
    g = win["geo"]
    return (g["x"] + g["w"] / 2, g["y"] + g["h"] / 2)


def split_tile(sb, caption, fraction_px):
    """Move the shared split by resizing the quick-tiled window's right edge."""
    sb.probe("win(%s).tile.resizeByPixels(%d, 4 /* Qt.RightEdge */); return 1"
             % (json.dumps(caption), fraction_px))
    sb.settle(0.3)


def logged_h(line):
    """The horizontal split in a debugLog grid line ("grid h=0.650 v=..."), or None."""
    m = re.search(r"\bh=([0-9.]+)", line)
    return float(m.group(1)) if m else None


def grid_logged(sb, screen):
    """The script's debugLog grid lines for `screen` since the last new_log()."""
    return [line for line in sb.new_log().splitlines() if "grid h=" in line and screen in line]


def popup_on_screen(sb):
    """Screens the popup currently covers any part of (by name)."""
    p = popup(sb)
    if p is None:
        return []
    px, py, pw, ph = rect(p["geo"])
    hits = []
    for s in sb.screens():
        x, y, w, h = rect(s["geo"])
        if px < x + w and px + pw > x and py < y + h and py + ph > y:
            hits.append(s["name"])
    return hits


def band_left(screen_geo):
    """The trigger band's left end on a screen: MARGIN left of the popup,
    which is centred on the screen's MaximizeArea (the full screen while no
    side panel narrows it, as in every scenario using this)."""
    x, _, w, _ = screen_geo
    return x + w / 2 - POPUP_W / 2 - MARGIN


def shot(sb, name):
    if SHOTS:
        SHOTS.mkdir(parents=True, exist_ok=True)
        sb.screenshot(SHOTS / (name + ".png"))


def titlebar(sb, caption, dx=None):
    """A point on the window's titlebar, dx px from its left (default: centre)."""
    g = rect(sb.window(caption)["geo"])
    return (g[0] + (g[2] / 2 if dx is None else dx), g[1] + 14)


def settled_popup(sb, y, timeout=2.0):
    """The popup once it has stopped sliding and reaches below global `y`
    (a busy machine can still be sliding it in when the drag's rest is over,
    and a zone aimed at then is off). As it is after `timeout` s."""
    last, end = None, time.time() + timeout
    while True:
        p = popup(sb)
        geo = p and p["geo"]
        if (geo and geo == last and geo["y"] + geo["h"] > y) or time.time() > end:
            return p
        last = geo
        time.sleep(0.03)


def snap_via_popup(sb, caption, grab, band_point, zone, name, meta=False, h=0.5, v=0.5,
                   layout_index=None, cards=3, card=CARD):
    """Drag `caption` from `grab` into the band at `band_point`, hover `zone`
    on the popup (on card `layout_index` of `cards` cards, see zone_point),
    drop. `card` is the card size there. Returns (popup, overlay, window-after)."""
    sb.drag([grab, (band_point[0], band_point[1] + 150), band_point], release=False, meta=meta)
    p = settled_popup(sb, band_point[1])
    check(p is not None, "popup not shown at " + str(band_point))
    sb.hover(*zone_point(p, zone, layout_index=layout_index, cards=cards, h=h, v=v, card=card), ms=450)
    p = popup(sb)
    o = overlay(sb)
    shot(sb, name)
    sb.release(meta)
    time.sleep(0.3)
    return p, o, sb.window(caption)


# ---- scenarios -------------------------------------------------------------------

def s_side_by_side_each_screen(sb_factory):
    """Popup, overlay and snap all land on the monitor the cursor is on."""
    with sb_factory(outputs=2) as sb:
        sb.open_window("W", 300, 300, 800, 500)
        for scr, zone in (("Virtual-0", "left"), ("Virtual-1", "bottomRight"), ("Virtual-1", "top")):
            g = screen_of(sb, scr)
            sb.place("W", g[0] + 300, g[1] + 300, 800, 500)
            p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g[0] + g[2] / 2, g[1] + 40),
                                     zone, "side-%s-%s" % (scr, zone))
            check(contains(g, p["geo"]["x"] + 5, p["geo"]["y"] + 5), "popup not on %s: %s" % (scr, p["geo"]))
            check(o is not None and near(rect(o["geo"]), g), "overlay not covering %s: %s" % (scr, o and o["geo"]))
            check(near(rect(w["geo"]), zone_rect(g, zone)),
                  "%s on %s: window at %s, expected %s" % (zone, scr, w["geo"], zone_rect(g, zone)))


def s_cross_monitor_drag(sb_factory):
    """Start on one monitor, drop on the other monitor's popup."""
    with sb_factory(outputs=2) as sb:
        sb.open_window("W", 300, 300, 800, 500)
        g1 = screen_of(sb, "Virtual-1")
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g1[0] + g1[2] / 2, 40), "left", "cross")
        check(near(rect(w["geo"]), zone_rect(g1, "left")),
              "window at %s, expected left half of Virtual-1 %s" % (w["geo"], zone_rect(g1, "left")))


def s_wide_window_off_centre(sb_factory):
    """A wide window grabbed near its right end: the cursor (and so the
    popup and the preview) is on monitor B while the window's centre is
    still on A. KWin tiles on the output under the window's centre
    (Window::handleQuickTileShortcut), so the snap must still follow the
    popup."""
    with sb_factory(outputs=2) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("W", 0, 300, 2400, 600)
        grab = titlebar(sb, "W", dx=2150)          # 950 px right of the centre, clear of the buttons
        band = (band_left(g1) + 30, 40)             # just inside B's trigger band
        sb.drag([grab, (band[0], band[1] + 150), band], release=False)
        p = popup(sb)
        check(p is not None and contains(g1, p["geo"]["x"] + 5, p["geo"]["y"] + 5),
              "popup not on Virtual-1: %s" % (p and p["geo"]))
        sb.hover(*zone_point(p, "left"), ms=450)
        w = sb.window("W")
        check(contains(g0, *centre(w)), "precondition: window centre %s should be on Virtual-0" % (centre(w),))
        o = overlay(sb)
        shot(sb, "wide-offcentre")
        sb.release()
        w = sb.window("W")
        check(o is not None and near(rect(o["geo"]), g1), "preview not on Virtual-1: %s" % (o and o["geo"]))
        check(near(rect(w["geo"]), zone_rect(g1, "left")),
              "the preview showed Virtual-1's left half %s, but the window was tiled at %s on %s"
              % (zone_rect(g1, "left"), w["geo"], w["output"]))


def _stacked(sb_factory, upper_is_1):
    with sb_factory(outputs=2) as sb:
        if upper_is_1:
            sb.layout(**{"Virtual-1": {"pos": (0, 0)}, "Virtual-0": {"pos": (0, 1080)}})
        else:
            sb.layout(**{"Virtual-0": {"pos": (0, 0)}, "Virtual-1": {"pos": (0, 1080)}})
        upper, lower = ("Virtual-1", "Virtual-0") if upper_is_1 else ("Virtual-0", "Virtual-1")
        gu, gl = screen_of(sb, upper), screen_of(sb, lower)
        sb.open_window("W", gl[0] + 300, gl[1] + 300, 800, 500)
        # Grab and move a little on the lower screen: the popup maps retracted.
        grab = titlebar(sb, "W")
        sb.drag([grab, (grab[0] + 40, grab[1] + 40)], release=False, hold_ms=300)
        p = popup(sb)
        check(p is not None, "setup: popup is not mapped at grab time")
        pg = rect(p["geo"])
        on_upper = pg[1] < gu[1] + gu[3] and pg[1] + pg[3] > gu[1]
        shot(sb, "stacked-retracted-%s" % ("upper1" if upper_is_1 else "upper0"))
        check(not on_upper, "retracted popup %s is visible on the upper monitor %s %s"
              % (pg, upper, gu))
        # Outer band (beyond showDistance): no peek here, nothing on the upper monitor.
        sb.hover(gl[0] + gl[2] / 2, gl[1] + 120, ms=300)
        shot(sb, "stacked-outer-band-%s" % ("upper1" if upper_is_1 else "upper0"))
        check(upper not in popup_on_screen(sb), "popup shows on the upper monitor while peeking")
        # Inner band: the popup drops in, on the lower monitor only, and does
        # not slide there across the upper one (sampled during the 150 ms
        # the slide would take).
        sb.pointer.move(gl[0] + gl[2] / 2, gl[1] + 40)
        seen = set()
        end = time.time() + 0.35
        while time.time() < end:
            seen.update(popup_on_screen(sb))
        check(upper not in seen, "popup crossed the upper monitor while dropping in")
        shown = popup_on_screen(sb)
        check(shown == [lower], "expanded popup on %s, expected only %s" % (shown, lower))
        sb.release()
        # A snap on the lower screen's top (shared) edge still targets the lower screen.
        sb.place("W", gl[0] + 300, gl[1] + 300, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (gl[0] + gl[2] / 2, gl[1] + 40),
                                 "right", "stacked-snap")
        check(near(rect(w["geo"]), zone_rect(gl, "right")), "window at %s, expected %s"
              % (w["geo"], zone_rect(gl, "right")))


def s_stacked_lower_below(sb_factory):
    """Virtual-1 below Virtual-0: the popup for the lower screen must not
    show on the upper one while retracted or peeking."""
    _stacked(sb_factory, upper_is_1=False)


def s_stacked_lower_is_primary(sb_factory):
    """The same with the outputs swapped: Virtual-0 below Virtual-1."""
    _stacked(sb_factory, upper_is_1=True)


def s_cross_into_shared_edge(sb_factory):
    """A above L, R beside L with nothing above it. Crossing from R (free
    top edge) to L (shared) and back mid-drag: the parked popup must never
    be drawn on A, not even while switching screens."""
    with sb_factory(outputs=3) as sb:
        sb.layout(**{"Virtual-0": {"pos": (0, 0)}, "Virtual-1": {"pos": (0, 1080)},
                     "Virtual-2": {"pos": (1920, 1080)}})
        gl, gr = screen_of(sb, "Virtual-1"), screen_of(sb, "Virtual-2")
        sb.open_window("W", gr[0] + 300, gr[1] + 300, 800, 500)
        grab = titlebar(sb, "W")
        sb.drag([grab, (grab[0] + 40, grab[1] + 300)], release=False, hold_ms=200)
        seen = set()
        for x, y in ((gl[0] + 600, gl[1] + 700), (gr[0] + 600, gr[1] + 700), (gl[0] + 900, gl[1] + 500)):
            sb.pointer.move(x, y)
            end = time.time() + 0.3
            while time.time() < end:
                seen.update(popup_on_screen(sb))
        # and into L's band, where it drops in on L only
        sb.pointer.move(gl[0] + gl[2] / 2, gl[1] + 40)
        end = time.time() + 0.3
        while time.time() < end:
            seen.update(popup_on_screen(sb))
        shot(sb, "cross-into-shared")
        sb.release()
        check("Virtual-0" not in seen, "popup drawn on the upper monitor Virtual-0 while switching screens")


def s_top_panel(sb_factory):
    """A 44 px top panel on Virtual-1 only. While the drag is away from the
    top, the popup must not show over the panel; the band, the resting
    popup and the snaps respect the panel (MaximizeArea)."""
    with sb_factory(outputs=2) as sb:
        sb.open_panel(1, 44)
        g1 = screen_of(sb, "Virtual-1")
        a1 = sb.max_area("Virtual-1")
        sb.open_window("W", g1[0] + 300, 300, 800, 500)
        grab = titlebar(sb, "W")
        sb.drag([grab, (grab[0] + 40, grab[1] + 200)], release=False, hold_ms=300)
        shot(sb, "panel-retracted")
        hidden = popup_on_screen(sb)
        # Outer band: the peek sliver hangs off the real top edge, over the
        # panel (a sliver below the panel would need the popup's body to
        # cover the panel).
        sb.hover(g1[0] + g1[2] / 2, a1[1] + 120, ms=300)
        p = popup(sb)
        peek_bottom = p and p["geo"]["y"] + p["geo"]["h"]
        sb.release()
        check(not hidden, "retracted popup is visible (over the panel) on %s" % hidden)
        check(peek_bottom == g1[1] + PEEK, "peek: popup bottom at %s, expected %s" % (peek_bottom, g1[1] + PEEK))
        sb.place("W", g1[0] + 300, 300, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g1[0] + g1[2] / 2, a1[1] + 40),
                                 "topRight", "panel-snap")
        check(abs(p["geo"]["y"] - (a1[1] + TOP_GAP)) <= 2, "resting popup at y=%s, expected %s (below the panel)"
              % (p["geo"]["y"], a1[1] + TOP_GAP))
        check(near(rect(w["geo"]), zone_rect(a1, "topRight")),
              "W at %s, expected %s" % (w["geo"], zone_rect(a1, "topRight")))


def s_retracted_never_visible(sb_factory):
    """Plain side-by-side: during a drag away from the top the (mapped,
    retracted) popup covers no screen at all."""
    with sb_factory(outputs=2) as sb:
        for i, scr in enumerate(("Virtual-0", "Virtual-1")):
            g = screen_of(sb, scr)
            sb.open_window("W%d" % i, g[0] + 300, 300, 800, 500)
            grab = titlebar(sb, "W%d" % i)
            sb.drag([grab, (grab[0] + 60, grab[1] + 200)], release=False, hold_ms=300)
            hidden = popup_on_screen(sb)
            check(popup(sb) is not None, "setup: popup is not mapped at grab time on %s" % scr)
            sb.release()
            check(not hidden, "retracted popup visible on %s while dragging on %s" % (hidden, scr))


def s_peek_unchanged(sb_factory):
    """Where the top edge is free, the two-stage reveal is unchanged: a
    peekHeight sliver in the outer band, the resting popup topGap below
    the top within showDistance (reference: KZones-style reveal)."""
    with sb_factory(outputs=2) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.open_window("W", g1[0] + 300, 300, 800, 500)
        grab = titlebar(sb, "W")
        sb.drag([grab, (g1[0] + g1[2] / 2, 300), (g1[0] + g1[2] / 2, 120)], release=False, hold_ms=300)
        p = popup(sb)
        check(p is not None and p["geo"]["y"] + p["geo"]["h"] == g1[1] + PEEK,
              "peek: popup bottom at %s, expected %s" % (p and p["geo"]["y"] + p["geo"]["h"], g1[1] + PEEK))
        sb.hover(g1[0] + g1[2] / 2, 40, ms=300)
        p = popup(sb)
        check(p["geo"]["y"] == g1[1] + TOP_GAP, "rest: popup at y=%s, expected %s" % (p["geo"]["y"], g1[1] + TOP_GAP))
        sb.release()


def s_band_hugs_popup(sb_factory):
    """The trigger band reaches activationMargin (60 px) beyond the popup
    on each side: 30 px beside the popup it peeks, 100 px beside it the popup
    stays hidden. (Before, the band ran out to a quarter of the screen width:
    257 px beside the popup on a 1920 px screen.)"""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        mid = g[0] + g[2] / 2
        sb.open_window("W", g[0] + 300, 400, 800, 500)
        grab = titlebar(sb, "W")
        sb.drag([grab, (mid, 300), (mid, 120)], release=False, hold_ms=300)
        p = popup(sb)
        check(p is not None and p["geo"]["y"] + p["geo"]["h"] == g[1] + PEEK,
              "setup: popup not peeking at the band's centre: %s" % (p and p["geo"]))
        px, pw = p["geo"]["x"], p["geo"]["w"]
        check(abs(pw - POPUP_W) <= 2, "setup: popup is %s px wide, the scenario assumes %s" % (pw, POPUP_W))
        for label, x, reveals in (("30 px left of", px - 30, True), ("100 px left of", px - 100, False),
                                  ("30 px right of", px + pw + 30, True), ("100 px right of", px + pw + 100, False)):
            sb.hover(x, g[1] + 120, ms=400)
            p = popup(sb)
            peeking = p is not None and p["geo"]["y"] + p["geo"]["h"] > g[1]
            shot(sb, "band-" + label.replace(" ", "-"))
            check(peeking == reveals, "cursor %s the popup: popup %s, expected %s"
                  % (label, "peeks" if peeking else "hidden", "peeking" if reveals else "hidden"))
        sb.release()


def s_half_quarters_card(sb_factory):
    """The optional "left half + right quarters" card (4th card): dropping on
    its topRight lands in that monitor's top-right quick tile, on its left in
    the left half; on one and on two monitors."""
    for outputs in (1, 2):
        with sb_factory(outputs=outputs, script_config={"layoutSlot4": "3"}) as sb:
            scr = "Virtual-%d" % (outputs - 1)
            g = screen_of(sb, scr)
            for zone in ("topRight", "left"):
                caption = "W" + zone
                sb.open_window(caption, g[0] + 300, 300, 800, 500)
                p, o, w = snap_via_popup(sb, caption, titlebar(sb, caption), (g[0] + g[2] / 2, g[1] + 40),
                                         zone, "half-quarters-%d-%s" % (outputs, zone), layout_index=3, cards=4)
                check(p is not None and abs(p["geo"]["w"] - (4 * CARD_W + 3 * GAP + 2 * PAD + 8)) <= 4,
                      "setup: the popup does not show four cards: %s" % (p and p["geo"]))
                check(near(rect(w["geo"]), zone_rect(g, zone)),
                      "%d monitor(s): drop on %s: window at %s, expected %s" % (outputs, zone, w["geo"], zone_rect(g, zone)))


def s_seven_cards_band(sb_factory):
    """All seven cards on 1920 px: a ~1006 px wide popup whose trigger band
    still hugs it: 30 px beside it reveals, 100 px beside it does not."""
    cfg = ALL_CARDS
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        mid = g[0] + g[2] / 2
        sb.open_window("W", g[0] + 300, 400, 800, 500)
        sb.drag([titlebar(sb, "W"), (mid, 300), (mid, 120)], release=False, hold_ms=300)
        p = popup(sb)
        check(p is not None, "setup: popup not mapped at the band's centre: %s" % (p,))
        px, pw = p["geo"]["x"], p["geo"]["w"]
        check(abs(pw - 1006) <= 4, "setup: popup is %s px wide, seven cards should make ~1006" % pw)
        for label, x, reveals in (("30 px left of", px - 30, True), ("100 px left of", px - 100, False),
                                  ("30 px right of", px + pw + 30, True), ("100 px right of", px + pw + 100, False)):
            sb.hover(x, g[1] + 120, ms=400)
            p = popup(sb)
            peeking = p is not None and p["geo"]["y"] + p["geo"]["h"] > g[1]
            shot(sb, "seven-" + label.replace(" ", "-"))
            check(peeking == reveals, "cursor %s the seven-card popup: popup %s, expected %s"
                  % (label, "peeks" if peeking else "hidden", "peeking" if reveals else "hidden"))
        sb.release()


def s_rows_on_narrow_screen(sb_factory):
    """Seven cards on a 960 px (200 % scale) output wrap to two rows. The
    popup stays within the output; just below its card panel, inside the
    6 px leave margin and below the 150 px trigger band, it stays fully
    shown; and a card on the second row, below the band, is still
    reachable: the popup stays up and the drop tiles bottom-left."""
    cfg = ALL_CARDS
    with sb_factory(outputs=1, script_config=cfg) as sb:
        sb.layout(**{"Virtual-0": {"scale": 2}})
        g = screen_of(sb, "Virtual-0")
        check(g[2] == 960, "setup: scale not applied: %s" % (g,))
        sb.open_window("W", g[0] + 100, 150, 600, 300)
        mid = g[0] + g[2] / 2
        sb.drag([titlebar(sb, "W"), (mid, 190), (mid, g[1] + 40)], release=False, hold_ms=300)
        p = popup(sb)
        check(p is not None, "setup: popup not shown")
        check(abs(p["geo"]["h"] - (2 * CARD_H + GAP + 2 * PAD + 8)) <= 4,
              "setup: the popup is %s px high, two rows expected" % p["geo"]["h"])
        px, py, pw, ph = rect(p["geo"])
        check(px >= g[0] and px + pw <= g[0] + g[2] and py >= g[1] and py + ph <= g[1] + g[3],
              "the popup %s is not within the output %s" % (p["geo"], g))
        # The frame's last pixel row: Breeze's 4 px bottom frame puts it
        # 3 px below the card panel (outside it, inside its leave margin).
        below = (mid, py + ph - 1)
        check(below[1] - g[1] > 150, "setup: below the popup is not below the band (y=%s)" % (below[1] - g[1]))
        sb.hover(*below, ms=450)
        p = popup(sb)
        check(p is not None and p["geo"]["y"] == g[1] + TOP_GAP,
              "3 px below the card panel (inside the leave margin) the popup slid away: %s"
              % (p and p["geo"]))
        pt = zone_point(p, "bottomLeft", layout_index=5, cards=7)
        check(pt[1] - g[1] > 150, "setup: card 5 is not below the 150 px band (y=%s)" % (pt[1] - g[1]))
        sb.hover(*pt, ms=450)
        p = popup(sb)
        shot(sb, "rows-card5")
        check(p is not None and p["geo"]["y"] == g[1] + TOP_GAP,
              "the popup retracted on the second row: %s" % (p and p["geo"]))
        sb.release()
        time.sleep(0.3)
        w = sb.window("W")
        check(near(rect(w["geo"]), zone_rect(g, "bottomLeft")),
              "window at %s, expected %s" % (w["geo"], zone_rect(g, "bottomLeft")))


def s_rows_change_between_screens(sb_factory):
    """Seven cards are one row on a 1920 px output and two on the 960 px one
    beside it. Crossing over with the popup already shown once, it takes the
    two-row size, stays within the small output, and a card on its second
    row is drawn and takes the drop; back on the wide one it is one row
    again. (Before 2.4 it kept the first screen's size.)"""
    with sb_factory(outputs=2, script_config=ALL_CARDS) as sb:
        sb.layout(**{"Virtual-1": {"scale": 2}})
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        check(g1[2] == 960, "setup: scale not applied: %s" % (g1,))
        mid0, mid1 = g0[0] + g0[2] / 2, g1[0] + g1[2] / 2
        sb.open_window("W", 300, 300, 600, 300)
        sb.drag([titlebar(sb, "W"), (mid0, 190), (mid0, 40)], release=False, hold_ms=300)
        check_popup_size(popup(sb), 7, CARD, "wide output")
        sb.hover(mid1, g1[1] + 40, ms=500)
        p = popup(sb)
        shot(sb, "rows-crossed")
        check_popup_size(p, 7, CARD, "small output", rows=2)
        px, py, pw, ph = rect(p["geo"])
        check(px >= g1[0] and px + pw <= g1[0] + g1[2], "the popup %s is not within the output %s" % (p["geo"], g1))
        sb.hover(*zone_point(p, "bottomLeft", layout_index=5, cards=7), ms=450)
        sb.release()
        time.sleep(0.3)
        w = sb.window("W")
        check(near(rect(w["geo"]), zone_rect(g1, "bottomLeft")),
              "window at %s, expected %s" % (w["geo"], zone_rect(g1, "bottomLeft")))
        sb.drag([titlebar(sb, "W"), (mid0, 190), (mid0, 40)], release=False, hold_ms=500)
        check_popup_size(popup(sb), 7, CARD, "back on the wide output")
        sb.release()


def check_popup_size(p, cards, card, what, rows=1):
    want = popup_size(cards, card, rows)
    check(p is not None and near((p["geo"]["w"], p["geo"]["h"]), want, 3),
          "%s: popup %s, expected %sx%s (cards of %sx%s)" % (what, p and p["geo"], *want, *card))


def s_cards_portrait_beside_landscape(sb_factory):
    """Every card has the shape of the monitor under the cursor. A drag from
    a landscape monitor to a rotated one gets tall cards there, with nothing
    but the peek showing while the popup resizes; the cards end inside the
    trigger band, drops land where the cards say, and back on the landscape
    monitor the cards are wide again."""
    with sb_factory(outputs=2) as sb:
        sb.layout(**{"Virtual-1": {"rotate": 90}})
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        check(g1[2:] == (1080, 1920), "setup: Virtual-1 is not portrait: %s" % (g1,))
        tall = (56, 100)
        mid0, mid1 = g0[0] + g0[2] / 2, g1[0] + g1[2] / 2
        sb.open_window("W", 300, 300, 600, 400)
        sb.drag([titlebar(sb, "W"), (mid0, 190), (mid0, 40)], release=False)
        check_popup_size(popup(sb), 3, CARD, "landscape")
        # Into the outer band of the portrait one: the peek, never more.
        sb.pointer.move(mid1, g1[1] + 120)
        lowest, end = -9999, time.time() + 0.5
        while time.time() < end:
            p = popup(sb)
            if p is not None and contains(g1, p["geo"]["x"] + 5, g1[1] + 5):
                lowest = max(lowest, p["geo"]["y"] + p["geo"]["h"] - g1[1])
        check(0 < lowest <= PEEK + 1, "crossing over, the popup showed %s px, expected the %s px peek" % (lowest, PEEK))
        sb.hover(mid1, g1[1] + 40, ms=400)
        p = popup(sb)
        shot(sb, "portrait-popup")
        check_popup_size(p, 3, tall, "portrait")
        check(p["geo"]["y"] == g1[1] + TOP_GAP, "portrait: popup rests at %s" % p["geo"]["y"])
        check(p["geo"]["y"] + p["geo"]["h"] - 4 - PAD <= g1[1] + 150, "portrait: the cards reach below the trigger band")
        sb.hover(*zone_point(p, "bottomRight", card=tall), ms=450)
        o = overlay(sb)
        sb.release()
        time.sleep(0.3)
        check(o is not None and near(rect(o["geo"]), g1), "portrait: overlay %s not covering %s" % (o and o["geo"], g1))
        check(near(rect(sb.window("W")["geo"]), zone_rect(g1, "bottomRight")),
              "portrait: window at %s, expected %s" % (sb.window("W")["geo"], zone_rect(g1, "bottomRight")))
        for zone in ("top", "left"):
            sb.place("W", g1[0] + 200, 600, 600, 400)
            p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid1, g1[1] + 40), zone, "portrait-" + zone, card=tall)
            check(near(rect(w["geo"]), zone_rect(g1, zone)),
                  "portrait %s: window at %s, expected %s" % (zone, w["geo"], zone_rect(g1, zone)))
        sb.place("W", g1[0] + 200, 600, 600, 400)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid0, g0[1] + 40), "topLeft", "portrait-back")
        check_popup_size(p, 3, CARD, "back on landscape")
        check(near(rect(w["geo"]), zone_rect(g0, "topLeft")), "back on landscape: window at %s" % w["geo"])


def s_cards_follow_rotation(sb_factory):
    """Rotating the monitor between two drags: the next drag's cards have
    its new shape, both ways, and drops land on the rotated screen's zones."""
    with sb_factory(outputs=1) as sb:
        sb.open_window("W", 200, 400, 600, 400)
        for degrees, card in ((0, CARD), (90, (56, 100)), (180, CARD), (270, (56, 100)), (0, CARD)):
            sb.layout(**{"Virtual-0": {"rotate": degrees}})
            g = screen_of(sb, "Virtual-0")
            sb.place("W", 200, 400, 600, 400)
            p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g[0] + g[2] / 2, g[1] + 40), "bottom",
                                     "rotated-%d" % degrees, card=card)
            check_popup_size(p, 3, card, "rotated %d" % degrees)
            check(near(rect(w["geo"]), zone_rect(g, "bottom")),
                  "rotated %d: window at %s, expected %s" % (degrees, w["geo"], zone_rect(g, "bottom")))


def s_cards_ultrawide(sb_factory):
    """On a 32:9 monitor the cards are wide (249x70), the band still hugs
    the popup, and drops land where the cards say."""
    with sb_factory(outputs=1, width=5120, height=1440) as sb:
        g = screen_of(sb, "Virtual-0")
        wide, mid = (249, 70), g[0] + g[2] / 2
        sb.open_window("W", 2000, 400, 800, 500)
        for zone in ("right", "topLeft"):
            sb.place("W", 2000, 400, 800, 500)
            p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid, g[1] + 40), zone, "ultrawide-" + zone, card=wide)
            check_popup_size(p, 3, wide, "ultrawide")
            check(near(rect(w["geo"]), zone_rect(g, zone)),
                  "ultrawide %s: window at %s, expected %s" % (zone, w["geo"], zone_rect(g, zone)))
        sb.place("W", 2000, 400, 800, 500)
        sb.drag([titlebar(sb, "W"), (mid, 300), (mid, 120)], release=False, hold_ms=300)
        half = popup_size(3, wide)[0] / 2
        for label, off, reveals in (("30 px beside", 30, True), ("100 px beside", 100, False)):
            for side in (-1, 1):
                sb.hover(mid + side * (half + off), g[1] + 120, ms=400)
                p = popup(sb)
                peeking = p is not None and p["geo"]["y"] + p["geo"]["h"] > g[1]
                check(peeking == reveals, "ultrawide: %s the popup it %s" % (label, "peeks" if peeking else "hides"))
        sb.release()


def s_settings_apply_on_reconfigure(sb_factory):
    """A change to the script's settings applies when KWin reconfigures (what
    the KWin Scripts dialog's Apply leads to after a reconfigure): with
    activationMargin 60 the band reaches 30 px beside the popup; after the
    key is set to 0 and KWin reconfigures it no longer does."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        mid = g[0] + g[2] / 2
        sb.open_window("W", g[0] + 300, 400, 800, 500)
        left = None
        for margin in (None, 0):
            if margin is not None:
                sb.set_script_config(activationMargin=margin)
                sb.reconfigure()   # returns once KWin has emitted configChanged
            grab = titlebar(sb, "W")
            sb.drag([grab, (mid, 300), (mid, 120)], release=False, hold_ms=300)
            p = popup(sb)
            check(p is not None, "setup: popup not mapped at the band's centre")
            if left is None:
                left = p["geo"]["x"] - 30
            sb.hover(left, g[1] + 120, ms=400)
            p = popup(sb)
            peeking = p is not None and p["geo"]["y"] + p["geo"]["h"] > g[1]
            shot(sb, "settings-margin-%s" % margin)
            sb.release()
            if margin is None:
                check(peeking, "precondition: 30 px beside the popup the default band must reveal it")
            else:
                check(not peeking, "after activationMargin=0 and a reconfigure the popup peeks 30 px "
                      "beside it, expected hidden (settings read only once)")
            sb.settle(0.5)


def s_settings_extremes(sb_factory):
    """Every setting at the ends of its range still gives a working script:
    all minimums, all maximums, and an odd mix (a 100 px band with full
    reveal at 390 px, the tallest peek and the largest gap above the popup).
    Each time, with Snap Assist and snapped windows together on: the popup
    reveals, a drop on its left zone tiles W to the left half, the assist
    lights the right half with V offered, a click on V tiles it there, and
    the log has no script error. Card 1 stays columns; positions 2-7 are all
    columns (shown once) at the minimum and all None at the maximum, so the
    popup shows one card either way (card order has its own scenarios)."""
    slots = lambda v: {"layoutSlot%d" % n: str(v) for n in range(2, 8)}
    configs = {
        "min": {"activationDistance": "100", "activationMargin": "0", "showDistance": "10", "topGap": "0",
                "peekHeight": "10", "highlightDelay": "0", "overlayFadeIn": "0", "snapAssistScope": "0", **slots(0)},
        "max": {"activationDistance": "400", "activationMargin": "500", "showDistance": "390", "topGap": "316",
                "peekHeight": "78", "highlightDelay": "500", "overlayFadeIn": "1000", "snapAssistScope": "3",
                "snapAssistMinimized": "true", **slots(7)},
        "mix": {"activationDistance": "100", "activationMargin": "0", "showDistance": "390", "topGap": "316",
                "peekHeight": "78", "highlightDelay": "0", "overlayFadeIn": "1000", "snapAssistScope": "2", **slots(7)},
    }
    for name, cfg in configs.items():
        # The largest gap above the popup leaves room only for the smallest card.
        card = CARD if name == "min" else (124, 70)
        cfg = {"layoutSlot1": "0", "snapAssist": "true", "snapGroups": "true", **cfg}
        with sb_factory(outputs=1, script_config=cfg) as sb:
            g = screen_of(sb, "Virtual-0")
            mid = g[0] + g[2] / 2
            sb.open_window("V", g[0] + 900, 500, 600, 400)
            sb.open_window("W", g[0] + 300, 400, 800, 500)
            # 5 px from the top: inside even the smallest full-reveal
            # distance (10 px with topGap 0), so the popup is fully shown
            # before the card is aimed at, as a user would reach for it.
            p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid, g[1] + 5), "left", "extremes-" + name,
                                     layout_index=0, cards=1, card=card)
            check(p is not None, "%s: the popup did not reveal" % name)
            check(near(rect(w["geo"]), zone_rect(g, "left")),
                  "%s: drop on the left zone put W at %s, expected the left half %s" % (name, w["geo"], zone_rect(g, "left")))
            aw = assist_on(sb, ["right"])
            check(aw is not None, "%s: no assist lighting the right half after the snap (got %s)" % (name, assist_windows(sb)))
            click(sb, *assist_card_centre(aw["right"], 1, 0))
            check(wait_for(lambda: near(rect(sb.window("V")["geo"]), zone_rect(g, "right")), 3) is not None,
                  "%s: a click on V's card left V at %s, expected the right half" % (name, sb.window("V")["geo"]))
            check(kwin_alive(sb), "%s: KWin died" % name)
            errs = [l for l in sb.log_text().splitlines() if "kde-snap-overlay" in l and
                    ("TypeError" in l or "ReferenceError" in l or "Error:" in l)]
            check(not errs, "%s: script errors: %s" % (name, errs[:3]))


def s_card_order(sb_factory):
    """The card order follows the slot settings: with slot 1 set to
    quadrants and slot 2 to columns (the rest None, 7) and a reconfigure, the
    popup shows two cards, and dropping on the LEFT card's top-left zone
    snaps to the top-left quarter, so quadrants comes first."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        mid = g[0] + g[2] / 2
        sb.set_script_config(layoutSlot1=2, layoutSlot2=0, layoutSlot3=7)
        sb.reconfigure()   # returns once KWin has emitted configChanged
        sb.open_window("W", g[0] + 300, 400, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid, g[1] + 40), "topLeft", "card-order",
                                 layout_index=0, cards=2)
        check(p is not None and abs(p["geo"]["w"] - (2 * CARD_W + GAP + 2 * PAD + 8)) <= 4,
              "the popup does not show two cards after the reconfigure: %s" % (p and p["geo"]))
        check(near(rect(w["geo"]), zone_rect(g, "topLeft")),
              "drop on the left card's top-left: window at %s, expected the top-left quarter %s "
              "(the left card is not quadrants)" % (w["geo"], zone_rect(g, "topLeft")))


def s_none_closes_up(sb_factory):
    """A None between two cards leaves no gap: slots columns, None, quadrants
    (the rest None) show two cards, the popup is two cards wide, and dropping
    on the RIGHT card's top-left zone snaps to the top-left quarter, so
    quadrants sits second, right next to columns."""
    cfg = {"layoutSlot1": "0", "layoutSlot2": "7", "layoutSlot3": "2"}
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        mid = g[0] + g[2] / 2
        sb.open_window("W", g[0] + 300, 400, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid, g[1] + 40), "topLeft", "none-closes-up",
                                 layout_index=1, cards=2)
        check(p is not None and abs(p["geo"]["w"] - (2 * CARD_W + GAP + 2 * PAD + 8)) <= 4,
              "the popup does not show two cards, closed up: %s" % (p and p["geo"]))
        check(near(rect(w["geo"]), zone_rect(g, "topLeft")),
              "drop on the right card's top-left: window at %s, expected the top-left quarter %s "
              "(the right card is not quadrants)" % (w["geo"], zone_rect(g, "topLeft")))


# ---- the Meta+T card -------------------------------------------------------------

CUSTOM_ON = {"customCard": "true"}
# The room the divider takes beside the usual gap (main.js dividerRoom).
DIVIDER = GAP + 1
FLOATING, COLUMNS, ROWS = 0, 1, 2   # Tile::LayoutDirection


def set_custom_tiles(sb, direction, tiles, screen=0, desktop=0, padding=4):
    """Make `tiles` ([x, y, w, h] fractions) the Meta+T layout of a screen
    and desktop: side by side or stacked, or floating (the last on top)."""
    count = sb.probe("""
        var r = workspace.rootTile(workspace.screens[%d], workspace.desktops[%d]), want = %s;
        while (r.tiles.length > 1) r.tiles[r.tiles.length - 1].remove();
        r.layoutDirection = %d;
        while (r.tiles.length < want.length) r.tiles[r.tiles.length - 1].split(%d);
        want.forEach(function (t, i) { r.tiles[i].relativeGeometry = {x: t[0], y: t[1], width: t[2], height: t[3]}; });
        r.padding = %d;
        return r.tiles.length""" % (screen, desktop, json.dumps(tiles), direction, direction, padding))["result"]
    check(count == len(tiles), "setup: %s tiles, expected %d" % (count, len(tiles)))


def custom_rect(area, tile, padding=4):
    """Where KWin puts a window in that tile: `padding` from the screen's
    edges, half of it between tiles (Tile::windowGeometry)."""
    x, y, w, h = tile
    left, top = (padding if v == 0 else padding / 2 for v in (x, y))
    right, bottom = (padding if v > 0.999 else padding / 2 for v in (x + w, y + h))
    return (area[0] + round(x * area[2]) + left, area[1] + round(y * area[3]) + top,
            round(w * area[2]) - left - right, round(h * area[3]) - top - bottom)


def custom_point(p, fx, fy, cards=4, card=CARD):
    """A point on the Meta+T card, the last of `cards` in the one-row popup `p`."""
    want = popup_size(cards, card)
    px, py, pw, ph = rect(p["geo"])
    check(near((pw, ph), (want[0] + DIVIDER, want[1]), tol=4),
          "popup %sx%s, expected %d cards and the divider, %s" % (pw, ph, cards, want))
    return (px + 4 + PAD + (cards - 1) * (card[0] + GAP) + DIVIDER + fx * card[0], py + 4 + PAD + fy * card[1])


def drop_on_custom(sb, caption, area, fx, fy, name, cards=4, card=CARD):
    """Drag `caption` onto the Meta+T card at those fractions, rest, drop.
    Returns the preview's rect (the debugLog line; None if it was not up at
    the drop) and the window after."""
    sb.new_log()
    top = (area[0] + area[2] / 2, area[1] + 40)
    sb.drag([titlebar(sb, caption), (top[0], top[1] + 150), top], release=False)
    sb.hover(*custom_point(settled_popup(sb, top[1]), fx, fy, cards, card), ms=450)
    shot(sb, name)
    shown = overlay(sb) is not None
    sb.release()
    time.sleep(0.3)
    lit = re.findall(r"overlay (?:engage|switch ->) \S+ rect (\{.*?\})", sb.new_log())
    r = json.loads(lit[-1]) if shown and lit else None
    return r and (r["x"], r["y"], r["width"], r["height"]), sb.window(caption)


def check_custom_drop(sb, what, lit, w, expected):
    check(lit is not None and near(lit, expected), "%s: the preview is %s, expected %s" % (what, lit, expected))
    check(near(rect(w["geo"]), expected), "%s: window at %s, expected %s" % (what, w["geo"], expected))
    check(w["tile"] is not None and w["active"], "%s: not tiled or not active: %s" % (what, w))


def s_custom_card_drop(sb_factory):
    """The Meta+T card shows KWin's 25/50/25 after the three cards; a window
    goes from a built-in zone to its middle tile, into the same tile again,
    and back to a built-in zone. With Snap Assist, auto swap and snap groups
    on, a Meta+T drop starts none of them."""
    cfg = dict(CUSTOM_ON, snapAssist="true", autoSwap="true", snapGroups="true")
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("Other", 1200, 500, 500, 400)
        sb.open_window("W", 300, 400, 700, 450)
        middle = [0.25, 0, 0.5, 1]
        sb.drag([titlebar(sb, "W"), (g[2] / 2, 190), (g[2] / 2, 40)], release=False)
        p = settled_popup(sb, 40)
        x0 = p["geo"]["x"] + 4 + PAD
        sb.hover(x0 + CARD_W * 0.25, p["geo"]["y"] + 4 + PAD + CARD_H / 2, ms=450)
        sb.release()
        check(near(rect(sb.window("W")["geo"]), zone_rect(g, "left")), "setup: W at %s" % sb.window("W")["geo"])
        check(wait_for(lambda: assist_windows(sb)), "setup: no Snap Assist after a built-in zone")
        opened = len(assist_opens(sb))
        for what in ("from the left half", "into the same tile"):
            lit, w = drop_on_custom(sb, "W", g, 0.5, 0.5, "custom-" + what.replace(" ", "-"))
            check_custom_drop(sb, what, lit, w, custom_rect(g, middle))
            time.sleep(0.6)
            check(not assist_windows(sb) and len(assist_opens(sb)) == opened, what + ": Snap Assist opened")
            check(not _auto_swap_lines(sb), what + ": auto swap")
        sb.drag([titlebar(sb, "W"), (g[2] / 2, 190), (g[2] / 2, 40)], release=False)
        p = settled_popup(sb, 40)
        sb.hover(p["geo"]["x"] + 4 + PAD + CARD_W * 0.75, p["geo"]["y"] + 4 + PAD + CARD_H / 2, ms=450)
        sb.release()
        check(near(rect(sb.window("W")["geo"]), zone_rect(g, "right")), "back: W at %s" % sb.window("W")["geo"])
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


def s_custom_card_per_monitor(sb_factory):
    """Three rows on a portrait monitor beside a landscape one with two
    columns and wide gaps: each monitor's popup has its own layout, also when
    a drag crosses over, and drops land as KWin tiles, gaps included."""
    with sb_factory(outputs=2, script_config=CUSTOM_ON) as sb:
        sb.layout(**{"Virtual-1": {"rotate": 90}})
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        rows = [[0, 0, 1, 0.3], [0, 0.3, 1, 0.4], [0, 0.7, 1, 0.3]]
        columns = [[0, 0, 0.7, 1], [0.7, 0, 0.3, 1]]
        set_custom_tiles(sb, ROWS, rows, screen=1)
        set_custom_tiles(sb, COLUMNS, columns, screen=0, padding=40)
        sb.open_window("W", 300, 400, 700, 450)
        for i, row in enumerate(rows):
            lit, w = drop_on_custom(sb, "W", g1, 0.5, row[1] + row[3] / 2, "custom-portrait-%d" % i, card=(56, 100))
            check_custom_drop(sb, "portrait row %d" % i, lit, w, custom_rect(g1, row))
        for i, fx in enumerate((0.35, 0.85)):
            lit, w = drop_on_custom(sb, "W", g0, fx, 0.5, "custom-landscape-%d" % i)
            check_custom_drop(sb, "landscape column %d" % i, lit, w, custom_rect(g0, columns[i], 40))
        # One tile left there: no card and no divider.
        set_custom_tiles(sb, COLUMNS, [[0, 0, 1, 1]], screen=0)
        sb.drag([titlebar(sb, "W"), (g1[0] + g1[2] / 2, 190), (g1[0] + g1[2] / 2, 40)], release=False)
        custom_point(settled_popup(sb, 40), 0.5, 0.5, card=(56, 100))
        sb.hover(g0[0] + g0[2] / 2, 40, ms=500)
        check_popup_size(settled_popup(sb, 40), 3, CARD, "one tile")
        sb.release()
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


def s_custom_card_per_desktop(sb_factory):
    """Each virtual desktop has its own layout: a switch during the drag
    changes the card at once, and the drop uses the new desktop's tiles."""
    with sb_factory(outputs=1, desktops=2, script_config=CUSTOM_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        rows = [[0, 0, 1, 0.6], [0, 0.6, 1, 0.4]]
        set_custom_tiles(sb, COLUMNS, [[0, 0, 1, 1]], desktop=0)
        set_custom_tiles(sb, ROWS, rows, desktop=1)
        sb.open_window("W", 300, 400, 700, 450)
        sb.probe("win('W').onAllDesktops = true; return 1")
        sb.drag([titlebar(sb, "W"), (g[2] / 2, 190), (g[2] / 2, 40)], release=False)
        check_popup_size(settled_popup(sb, 40), 3, CARD, "desktop 1")
        sb.probe("workspace.currentDesktop = workspace.desktops[1]; return 1")
        time.sleep(0.5)
        sb.hover(*custom_point(settled_popup(sb, 40), 0.5, 0.8), ms=450)
        shot(sb, "custom-desktop-2")
        sb.release()
        time.sleep(0.3)
        check(near(rect(sb.window("W")["geo"]), custom_rect(g, rows[1])), "desktop 2: W at %s" % sb.window("W")["geo"])


def s_custom_card_nested(sb_factory):
    """Tiles inside tiles: a left column, and a right one split into a top
    row and two tiles below it. Each drop lands in the tile drawn there."""
    with sb_factory(outputs=1, script_config=CUSTOM_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        set_custom_tiles(sb, COLUMNS, [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]], padding=20)
        sb.probe("var r = workspace.rootTile(workspace.screens[0], workspace.desktops[0]);"
                 " r.tiles[1].split(%d); r.tiles[1].tiles[1].split(%d); return 1" % (ROWS, COLUMNS))
        sb.open_window("W", 300, 400, 700, 450)
        for i, tile in enumerate(([0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.25, 0.5], [0.75, 0.5, 0.25, 0.5])):
            lit, w = drop_on_custom(sb, "W", g, tile[0] + tile[2] / 2, tile[1] + tile[3] / 2, "custom-nested-%d" % i)
            check_custom_drop(sb, "nested tile %d" % i, lit, w, custom_rect(g, tile, 20))


def s_custom_card_floating(sb_factory):
    """Overlapping floating tiles: the one on top is picked where they
    overlap, the one below where it shows, and size-aware zones dims the
    tile the window can't fit, which still covers the one below it."""
    with sb_factory(outputs=1, script_config=CUSTOM_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        big, small = [0, 0, 1, 1], [0.6, 0.5, 0.35, 0.4]
        set_custom_tiles(sb, FLOATING, [big, small], padding=10)
        sb.open_window("W", 300, 400, 700, 450, min_size=(680, 300))
        lit, w = drop_on_custom(sb, "W", g, 0.77, 0.7, "custom-floating-top")
        check(lit is not None and near(lit, custom_rect(g, small, 10)), "on top: the preview is %s" % (lit,))
        lit, w = drop_on_custom(sb, "W", g, 0.3, 0.3, "custom-floating-below")
        check_custom_drop(sb, "below", lit, w, custom_rect(g, big, 10))
        sb.place("W", 300, 400, 700, 450)
        sb.set_script_config(sizeAwareZones="true")
        sb.reconfigure()
        lit, w = drop_on_custom(sb, "W", g, 0.77, 0.7, "custom-floating-unfit")
        check(lit is None and w["tile"] is None, "too small a tile: preview %s, tile %s" % (lit, w["tile"]))
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


# Four floating tiles, each 6% further right and down, the last in front,
# and where the card shows the corner of each (it moves them apart).
STACK = [[0.05 + i * 0.06, 0.05 + i * 0.06, 0.4, 0.4] for i in range(4)]
STACK_POINTS = [(0.07, 0.08), (0.18, 0.28), (0.29, 0.48), (0.5, 0.69)]


def put_in_tile(sb, caption, path):
    """Tile an open window in the Meta+T tile at `path` (child indices)."""
    sb.probe("win('%s').tile; workspace.rootTile(workspace.screens[0], workspace.desktops[0])%s.manage(win('%s'));"
             " return 1" % (caption, "".join(".tiles[%d]" % i for i in path), caption))


def s_custom_card_stack(sb_factory):
    """Four floating tiles in a stack with a window in each of the front
    three: a window goes to every one of them in turn, from the back, behind
    the windows of the tiles in front, whatever was on top before, and keeps
    the focus."""
    with sb_factory(outputs=1, script_config=CUSTOM_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        set_custom_tiles(sb, FLOATING, STACK)
        for i in (3, 1, 2):
            sb.open_window("T%d" % i, 900, 500, 500, 300)
            put_in_tile(sb, "T%d" % i, [i])
        sb.open_window("W", 1000, 600, 600, 350)
        for to in range(4):
            lit, w = drop_on_custom(sb, "W", g, *STACK_POINTS[to], "custom-stack-%d" % to)
            check_custom_drop(sb, "tile %d" % to, lit, w, custom_rect(g, STACK[to]))
            front = ["T%d" % i for i in (1, 2, 3) if i > to]
            order = stacking(sb, ["W", "T1", "T2", "T3"])
            check(order[-1 - len(front):] == ["W"] + front, "tile %d: stacked %s, expected W then %s" % (to, order, front))
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


def s_custom_card_stack_preview(sb_factory):
    """Two overlapping floating tiles inside a column (125 % scale), a window
    in the front one: the preview of the back tile is tinted all over, with
    no seam, and leaves the window in front as it is; after the drop that
    window is still in front."""
    with sb_factory(outputs=1, script_config=CUSTOM_ON) as sb:
        sb.layout(**{"Virtual-0": {"scale": 1.25}})
        g = screen_of(sb, "Virtual-0")
        set_custom_tiles(sb, COLUMNS, [[0, 0, 0.4, 1], [0.4, 0, 0.6, 1]])
        back, front = [0.05, 0.05, 0.3, 0.25], [0.1, 0.1, 0.3, 0.25]
        sb.probe("""
            var c = workspace.rootTile(workspace.screens[0], workspace.desktops[0]).tiles[0];
            c.split(%d); c.tiles[0].split(%d); c.tiles[0].tiles[0].split(%d);
            %s.forEach(function (t, i) {
                c.tiles[0].tiles[i].relativeGeometry = {x: t[0], y: t[1], width: t[2], height: t[3]}; });
            return 1""" % (ROWS, FLOATING, FLOATING, json.dumps([back, front])))
        sb.open_window("F", 700, 400, 500, 300)
        put_in_tile(sb, "F", [0, 0, 1])
        f = rect(sb.window("F")["geo"])
        check(near(f, custom_rect(g, front)), "setup: F at %s" % (f,))
        sb.open_window("W", 800, 450, 500, 300)
        before = sb.capture()
        top = (g[0] + g[2] / 2, g[1] + 40)
        sb.drag([titlebar(sb, "W"), (top[0], top[1] + 150), top], release=False)
        sb.hover(*custom_point(settled_popup(sb, top[1]), 0.05, 0.15), ms=600)
        shot(sb, "custom-stack-preview")
        cap = sb.capture()
        b = custom_rect(g, back)
        tint = rgba_at(cap, b[0] + 30, b[1] + 30)
        check(tint[3] > 0 and not same_colour(tint, rgba_at(before, b[0] + 30, b[1] + 30)), "no preview: %s" % (tint,))
        # Down the strip left of F, past F's top edge, and along the one above it.
        for x, y in ([(b[0] + 30, y / 2) for y in range(int(2 * f[1]) - 20, int(2 * f[1]) + 20)]
                     + [(x / 2, b[1] + 12) for x in range(int(2 * f[0]) - 20, int(2 * f[0]) + 20)]):
            check(same_colour(rgba_at(cap, x, y), tint), "at %s,%s: %s, expected %s" % (x, y, rgba_at(cap, x, y), tint))
        for x, y in ((f[0] + 40, f[1] + 60), (f[0] + 8, f[1] + 60), (b[0] + b[2] - 12, b[1] + b[3] - 12)):
            check(same_colour(rgba_at(cap, x, y), rgba_at(before, x, y)), "the window in front is tinted at %s,%s" % (x, y))
        sb.release()
        time.sleep(0.3)
        w = sb.window("W")
        check(near(rect(w["geo"]), b) and w["active"], "W at %s, expected %s, active" % (w["geo"], b))
        check(stacking(sb, ["W", "F"]) == ["W", "F"], "W came out in front of F")
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


def s_custom_card_tile_deleted(sb_factory):
    """The tiles under the cursor are deleted mid-drag: a drop there does
    nothing, with no script warnings, and the next drag shows what is left."""
    with sb_factory(outputs=1, script_config=CUSTOM_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 300, 400, 700, 450)
        sb.drag([titlebar(sb, "W"), (g[2] / 2, 190), (g[2] / 2, 40)], release=False)
        sb.hover(*custom_point(settled_popup(sb, 40), 0.88, 0.5), ms=450)
        check(overlay(sb) is not None, "setup: no preview")
        set_custom_tiles(sb, COLUMNS, [[0, 0, 1, 1]])
        time.sleep(0.3)
        sb.release()
        time.sleep(0.3)
        w = sb.window("W")
        check(w["tile"] is None and w["geo"]["w"] == 700, "the deleted tile took the window: %s" % w)
        sb.drag([titlebar(sb, "W"), (g[2] / 2, 190), (g[2] / 2, 40)], release=False)
        check_popup_size(settled_popup(sb, 40), 3, CARD, "after the deletion")
        sb.release()
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


def s_custom_card_wraps(sb_factory):
    """Seven cards and the Meta+T card on a narrow screen: balanced rows, the
    divider in the last one, and a drop on the card lands in its tile."""
    with sb_factory(outputs=1, width=1024, height=768, script_config=dict(ALL_CARDS, **CUSTOM_ON)) as sb:
        g, card = screen_of(sb, "Virtual-0"), (130, 98)
        sb.open_window("W", 200, 400, 500, 300)
        sb.drag([titlebar(sb, "W"), (g[2] / 2, 190), (g[2] / 2, 40)], release=False)
        p = settled_popup(sb, 40)
        want = popup_size(8, card, rows=2)
        check(near(rect(p["geo"])[2:], (want[0] + DIVIDER, want[1]), tol=4), "popup %s, expected %s" % (p["geo"], want))
        x0 = p["geo"]["x"] + 4 + PAD + 3 * (card[0] + GAP) + DIVIDER
        y0 = p["geo"]["y"] + 4 + PAD + card[1] + GAP
        sb.hover(x0 + 0.88 * card[0], y0 + card[1] / 2, ms=450)
        shot(sb, "custom-wraps")
        sb.release()
        time.sleep(0.3)
        check(near(rect(sb.window("W")["geo"]), custom_rect(g, [0.75, 0, 0.25, 1])), "W at %s" % sb.window("W")["geo"])


def s_no_shadow_line(sb_factory):
    """Nothing of the retracted popup, not even its theme shadow (drawn
    outside the window), may show along the top edge: single monitor, and
    the topmost monitor of a stacked pair where the lower one parks."""
    with sb_factory(outputs=2) as sb:
        sb.layout(**{"Virtual-0": {"pos": (0, 0)}, "Virtual-1": {"pos": (0, 1080)}})
        for scr in ("Virtual-0", "Virtual-1"):
            g = screen_of(sb, scr)
            sb.open_window("W" + scr, g[0] + 300, g[1] + 300, 800, 500)
            grab = titlebar(sb, "W" + scr)
            sb.drag([grab, (grab[0] + 60, grab[1] + 250)], release=False, hold_ms=300)
            p = popup(sb)
            check(p is not None, "setup: popup not mapped at grab time on %s" % scr)
            px = p["geo"]["x"]
            a = sb.max_alpha(int(px) - 40, 0, int(px + p["geo"]["w"]) + 40, 30)
            shot(sb, "no-shadow-%s" % scr)
            sb.release()
            check(a == 0, "dragging on %s: popup shadow drawn at the top edge (alpha %d)" % (scr, a))
            sb.probe("win('W%s').closeWindow(); return 1" % scr)
            sb.settle(0.3)


def s_first_drag_no_flash(sb_factory):
    """The very first drag after the script loads: the popup maps hidden
    (libplasma only sizes a dialog when it is shown, so a slide from its
    pre-show position would cross the top of the screen)."""
    with sb_factory(outputs=1) as sb:
        sb.open_window("W", 560, 400, 800, 500)
        grab = titlebar(sb, "W")
        sb.pointer.move(*grab)
        time.sleep(0.05)
        sb.pointer.button(True)
        time.sleep(0.05)
        sb.pointer.move(grab[0] + 30, grab[1] + 30)
        seen = max(sb.max_alpha(700, 0, 1220, 70) for _ in range(4))   # ~4 x 50 ms
        shot(sb, "first-drag")
        mapped = popup(sb) is not None
        sb.release()
        check(mapped, "setup: the popup did not map at the grab (script not running?)")
        check(seen == 0, "first drag: popup drawn at the top of the screen (alpha %d)" % seen)


def s_escape_never_snaps(sb_factory):
    """Escape cancels a drag even with a zone highlighted: after a normal
    drag, and after a press held still until KWin starts the move (the
    window then never moves, so KWin's restore changes nothing)."""
    with sb_factory(outputs=1) as sb:
        sb.open_window("W", 560, 300, 800, 500)
        start = rect(sb.window("W")["geo"])
        sb.drag([titlebar(sb, "W"), (960, 190), (960, 40)], release=False)
        sb.hover(*zone_point(popup(sb), "left"), ms=450)
        check(overlay(sb) is not None, "setup: overlay not engaged")
        sb.pointer.key(True, KEY_ESC)
        sb.pointer.key(False, KEY_ESC)
        time.sleep(0.2)
        sb.release()
        w = sb.window("W")
        check(w["tile"] is None and near(rect(w["geo"]), start), "after a drag + Escape: W at %s, tile %s"
              % (w["geo"], w["tile"]))
        # Held press: put the titlebar where the popup's "top" target will be.
        sb.place("W", 560, 40, 800, 500)
        start = rect(sb.window("W")["geo"])
        grab = titlebar(sb, "W")
        sb.pointer.move(*grab)
        time.sleep(0.05)
        sb.pointer.button(True)
        time.sleep(1.0)                      # longer than KWin's startDragTime
        check(sb.window("W")["move"], "setup: KWin did not start the move")
        check(overlay(sb) is not None, "setup: no zone highlighted under the held press")
        sb.pointer.key(True, KEY_ESC)
        sb.pointer.key(False, KEY_ESC)
        time.sleep(0.2)
        sb.release()
        w = sb.window("W")
        check(w["tile"] is None and near(rect(w["geo"]), start), "after a held press + Escape: W at %s, tile %s"
              % (w["geo"], w["tile"]))


def s_maximized_held_drop(sb_factory):
    """A maximized window dropped on a card close to the grab point snaps.
    KWin holds a dragged maximized window in place for about 1/16 of the
    screen, so it has not moved there; Escape at the same spot leaves it
    maximized, and so does a press held still over a card."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 700, 400, 500, 400)

        def maximize():
            sb.probe("win('W').setMaximize(true, true); return 1")
            check(wait_for(lambda: near(rect(sb.window("W")["geo"]), g)), "setup: W not maximized")

        maximize()
        grab = (g[0] + g[2] / 2 - 30, g[1] + 14)
        sb.drag([grab, (grab[0], grab[1] + 8)], release=False)
        time.sleep(0.3)
        target = zone_point(popup(sb), "top")
        check(abs(target[0] - grab[0]) < g[2] / 16 and abs(target[1] - grab[1]) < g[3] / 16,
              "setup: the card %s is not within KWin's hold of %s" % (target, grab))
        sb.hover(*target, ms=450)
        check(overlay(sb) is not None, "setup: overlay not engaged")
        sb.release()
        check(wait_for(lambda: near(rect(sb.window("W")["geo"]), zone_rect(g, "top"))),
              "dropped on the top card: W at %s, tile %s" % (sb.window("W")["geo"], sb.window("W")["tile"]))
        # Dragged off again, it has the size it had before it was maximized.
        sb.drag([titlebar(sb, "W"), (g[0] + 900, g[1] + 500)])
        check(wait_for(lambda: near(rect(sb.window("W")["geo"])[2:], (500, 400))),
              "W lost its size from before the maximize: %s" % sb.window("W")["geo"])

        maximize()
        sb.drag([grab, (grab[0], grab[1] + 8)], release=False)
        sb.hover(*target, ms=450)
        check(overlay(sb) is not None, "setup: overlay not engaged before Escape")
        sb.pointer.key(True, KEY_ESC)
        sb.pointer.key(False, KEY_ESC)
        time.sleep(0.2)
        sb.release()
        time.sleep(0.4)
        w = sb.window("W")
        check(w["tile"] is None and near(rect(w["geo"]), g), "after Escape: W at %s, tile %s" % (w["geo"], w["tile"]))

    with sb_factory(outputs=1, script_config={"topGap": "0"}) as sb:
        sb.open_window("W", 700, 400, 500, 400)
        sb.probe("win('W').setMaximize(true, true); return 1")
        check(wait_for(lambda: near(rect(sb.window("W")["geo"]), g)), "setup: W not maximized")
        sb.pointer.move(grab[0], g[1] + 24)
        time.sleep(0.05)
        sb.pointer.button(True)
        time.sleep(1.0)                      # longer than KWin's startDragTime
        check(sb.window("W")["move"], "setup: KWin did not start the move")
        check(overlay(sb) is not None, "setup: no zone highlighted under the held press")
        held = rect(sb.window("W")["geo"])
        sb.release()
        time.sleep(0.4)
        w = sb.window("W")
        check(near(held, g) and w["tile"] is None and near(rect(w["geo"]), g),
              "a held press changed W: %s, then %s, tile %s" % (held, w["geo"], w["tile"]))


def s_fixed_size_window(sb_factory):
    """KWin can't tile a window that isn't resizable, so it gets no popup."""
    with sb_factory(outputs=1) as sb:
        sb.open_window("F", 300, 300, 800, 500, fixed_size=True)
        check(sb.probe("return win('F').resizeable")["result"] is False, "setup: F is resizable")
        sb.drag([titlebar(sb, "F"), (960, 190), (960, 40)], release=False)
        shown = popup(sb)
        sb.release()
        check(shown is None, "popup shown for a window KWin can't tile")
        # Control: the same drag with a resizable window does get the popup.
        sb.open_window("W", 300, 300, 800, 500)
        sb.drag([titlebar(sb, "W"), (960, 190), (960, 40)], release=False)
        shown = popup(sb)
        sb.release()
        check(shown is not None, "setup: no popup for a resizable window either (script not running?)")


def s_top_gap_max(sb_factory):
    """With topGap at its maximum, the whole card row is still inside the
    trigger band: the bottom row of cards keeps the popup up and snaps."""
    with sb_factory(outputs=1, script_config={"topGap": "999"}) as sb:
        sb.open_window("W", 560, 400, 800, 500)
        sb.drag([titlebar(sb, "W"), (960, 300), (960, 40)], release=False)
        p = popup(sb)
        card = (124, 70)   # the smallest: the gap takes the rest of the band
        y0 = p["geo"]["y"] + (p["geo"]["h"] - card[1]) / 2
        x = zone_point(p, "bottomLeft", card=card)[0]
        sb.hover(x, y0 + card[1] - 3, ms=450)  # just above the card row's bottom edge
        o = overlay(sb)
        sb.release()
        w = sb.window("W")
        check(o is not None, "the bottom of the card row is outside the band (popup at y=%s)" % p["geo"]["y"])
        check(near(rect(w["geo"]), zone_rect((0, 0, 1920, 1080), "bottomLeft")),
              "W at %s, expected bottomLeft" % (w["geo"],))


def s_offset_heights(sb_factory):
    """Side-by-side but vertically offset monitors (B starts 300 px lower)."""
    with sb_factory(outputs=2) as sb:
        sb.layout(**{"Virtual-1": {"pos": (1920, 300)}})
        g1 = screen_of(sb, "Virtual-1")
        sb.open_window("W", 300, 300, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g1[0] + g1[2] / 2, g1[1] + 40),
                                 "topLeft", "offset")
        check(contains(g1, p["geo"]["x"] + 5, p["geo"]["y"] + 5), "popup not on Virtual-1: %s" % p["geo"])
        check(near(rect(w["geo"]), zone_rect(g1, "topLeft")),
              "window at %s, expected %s" % (w["geo"], zone_rect(g1, "topLeft")))


def s_mixed_scale(sb_factory):
    """Virtual-1 at 150 % scale (logical 1280x720)."""
    with sb_factory(outputs=2) as sb:
        sb.layout(**{"Virtual-1": {"scale": 1.5}})
        g1 = screen_of(sb, "Virtual-1")
        check(g1[2] == 1280, "scale not applied: %s" % (g1,))
        sb.open_window("W", 300, 300, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g1[0] + g1[2] / 2, g1[1] + 40),
                                 "bottom", "scale150")
        check(o is not None and near(rect(o["geo"]), g1), "overlay %s not covering %s" % (o and o["geo"], g1))
        check(near(rect(w["geo"]), zone_rect(g1, "bottom")),
              "window at %s, expected %s" % (w["geo"], zone_rect(g1, "bottom")))


def s_three_monitors_sweep(sb_factory):
    """Sweep across three monitors mid-drag, back and forth, then snap on
    the middle one: retargeting never leaves a stale popup or selection."""
    with sb_factory(outputs=3) as sb:
        gs = [screen_of(sb, "Virtual-%d" % i) for i in range(3)]
        sb.open_window("W", 300, 300, 800, 500)
        grab = titlebar(sb, "W")
        path = [grab] + [(g[0] + g[2] / 2, 40) for g in (gs[0], gs[2], gs[0], gs[1])]
        sb.drag(path, release=False, steps=20)
        p = popup(sb)
        check(p is not None and contains(gs[1], p["geo"]["x"] + 5, p["geo"]["y"] + 5),
              "popup not on the middle monitor: %s" % (p and p["geo"]))
        sb.hover(*zone_point(p, "right"), ms=450)
        shot(sb, "three-sweep")
        sb.release()
        w = sb.window("W")
        check(near(rect(w["geo"]), zone_rect(gs[1], "right")),
              "window at %s, expected %s" % (w["geo"], zone_rect(gs[1], "right")))
        check(popup(sb) is None and overlay(sb) is None, "popup/overlay left behind after the drop")


def s_grid_is_per_monitor(sb_factory):
    """A custom quick-tile split on monitor A must not leak into B's preview."""
    with sb_factory(outputs=2) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("A", 300, 300, 800, 500)
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g0[0] + g0[2] / 2, 40), "left", "grid-a")
        # Move A's split to 70 % (resize the tiled window's right edge).
        split_tile(sb, "A", int(g0[2] * 0.2))
        a = sb.window("A")
        sb.open_window("B", 300, 600, 700, 400)
        sb.new_log()
        p, o, w = snap_via_popup(sb, "B", titlebar(sb, "B"), (g1[0] + g1[2] / 2, 40), "left", "grid-b")
        grid = grid_logged(sb, "Virtual-1")
        check(grid and "h=0.500" in grid[-1], "Virtual-1 grid not default: %s (A tiled at %s)" % (grid, a["geo"]))
        check(near(rect(w["geo"]), zone_rect(g1, "left")), "B at %s, expected %s"
              % (w["geo"], zone_rect(g1, "left")))


def s_per_output_desktops(sb_factory):
    """Per-monitor virtual desktops: B shows desktop 2 while A shows desktop 1.
    B's quick tiles (split 0.65 on desktop 2) drive the preview there, and
    the dropped window ends up on desktop 2, tiled on B."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"}) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.probe("var d = workspace.desktops; workspace.setCurrentDesktopForScreen(d[1], "
                 "workspace.screens[1]); return 1")
        sb.settle(0.3)
        st = sb.state()
        check([s["desktop"] for s in st["screens"]] == ["Desktop 1", "Desktop 2"],
              "desktops per screen: %s" % [s["desktop"] for s in st["screens"]])
        # A window quick-tiled on B / desktop 2 with a 65 % split.
        sb.open_window("T", g1[0] + 300, 300, 700, 400)
        check(sb.window("T")["desktops"] == ["Desktop 2"], "setup: T not on Desktop 2")
        snap_via_popup(sb, "T", titlebar(sb, "T"), (g1[0] + g1[2] / 2, 40), "left", "pod-t")
        split_tile(sb, "T", int(g1[2] * 0.15))
        t = sb.window("T")
        h = round(t["geo"]["w"] / g1[2], 2)
        # Now drag a window from A (desktop 1) to B.
        sb.open_window("W", 300, 300, 800, 500)
        sb.new_log()
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g1[0] + g1[2] * 0.6, 40),
                                 "right", "pod-w", h=h)
        grid = grid_logged(sb, "Virtual-1")
        check(grid and abs((logged_h(grid[-1]) or 0) - h) < 0.01,
              "B's grid not used (expected h=%.2f): %s" % (h, grid))
        check(near(rect(w["geo"]), zone_rect(g1, "right", h=h), tol=3),
              "W at %s, expected %s" % (w["geo"], zone_rect(g1, "right", h=h)))
        check(w["desktops"] == ["Desktop 2"], "W on desktops %s, expected Desktop 2" % w["desktops"])


def s_per_output_wide_off_centre(sb_factory):
    """Per-monitor desktops (A: 1, B: 2) and a wide window on A grabbed on
    its part over B. Clicking it makes A KWin's active output, so the
    "current desktop" is A's. B's own quick tiles (65 % split, desktop 2)
    must still drive the preview, and the snapped window must end up tiled
    on B and visible there (on desktop 2), not left on desktop 1."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"}) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        sb.settle(0.3)
        sb.open_window("T", g1[0] + 300, 300, 700, 400)
        snap_via_popup(sb, "T", titlebar(sb, "T"), (g1[0] + g1[2] / 2, 40), "left", "pow-t")
        split_tile(sb, "T", int(g1[2] * 0.15))
        h = round(sb.window("T")["geo"]["w"] / g1[2], 2)
        sb.open_window("W", 0, 300, 2400, 600)
        check(sb.window("W")["desktops"] == ["Desktop 1"], "setup: W not on Desktop 1")
        sb.new_log()
        grab = titlebar(sb, "W", dx=2150)
        band = (band_left(g1) + 30, 40)
        sb.drag([grab, (band[0], band[1] + 150), band], release=False)
        p = popup(sb)
        check(p is not None, "popup not shown")
        sb.hover(*zone_point(p, "right", h=h), ms=450)
        w = sb.window("W")
        check(not contains(g1, *centre(w)), "precondition: W's centre %s should be off Virtual-1" % (centre(w),))
        shot(sb, "pow-wide")
        sb.release()
        time.sleep(0.3)
        grid = grid_logged(sb, "Virtual-1")
        w = sb.window("W")
        check(grid and abs((logged_h(grid[-1]) or 0) - h) < 0.01, "B's grid not used (expected h=%.2f): %s" % (h, grid))
        check(near(rect(w["geo"]), zone_rect(g1, "right", h=h), tol=3),
              "W at %s on %s, expected %s on Virtual-1" % (w["geo"], w["output"], zone_rect(g1, "right", h=h)))
        check(w["desktops"] == ["Desktop 2"], "W on %s, but Virtual-1 shows Desktop 2" % w["desktops"])


def s_desktop_switch_other_monitor(sb_factory):
    """Per-monitor desktops: switching the desktop of the *other* monitor
    mid-drag must not blink the overlay off. A 500 ms dwell makes a
    retarget unmistakable: it would keep the overlay off for half a second."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"},
                    script_config={"highlightDelay": "500"}) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.open_window("W", g1[0] + 300, 300, 800, 500)
        sb.drag([titlebar(sb, "W"), (g1[0] + g1[2] / 2, 190), (g1[0] + g1[2] / 2, 40)], release=False)
        p = popup(sb)
        sb.hover(*zone_point(p, "left"), ms=800)
        check(overlay(sb) is not None, "setup: overlay not engaged")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[0]); return 1")
        gone = [overlay(sb) is None for _ in range(3)]
        sb.release()
        check(not any(gone), "overlay on Virtual-1 went off when Virtual-0 switched desktop")


def s_hotplug_mid_drag(sb_factory):
    """The monitor under the drag is disabled mid-drag: nothing may stick."""
    with sb_factory(outputs=2) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.open_window("W", g1[0] + 300, 300, 800, 500)
        sb.drag([titlebar(sb, "W"), (g1[0] + g1[2] / 2, 190), (g1[0] + g1[2] / 2, 40)], release=False)
        p = popup(sb)
        sb.hover(*zone_point(p, "left"), ms=450)
        sb.layout(**{"Virtual-1": {"enabled": False}})
        sb.pointer.move(960, 500)
        time.sleep(0.3)
        sb.release()
        time.sleep(0.5)
        check(popup(sb) is None and overlay(sb) is None, "popup/overlay stuck after hotplug")
        check(sb.probe("return 1")["result"] == 1, "KWin unresponsive")
        # A normal snap still works afterwards on the remaining screen.
        g0 = screen_of(sb, "Virtual-0")
        sb.place("W", 300, 300, 800, 500)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g0[2] / 2, 40), "right", "hotplug-after")
        check(near(rect(w["geo"]), zone_rect(g0, "right")), "after hotplug: W at %s" % w["geo"])
        errs = [l for l in sb.log_text().splitlines() if "kde-snap-overlay" in l and
                ("TypeError" in l or "ReferenceError" in l or "Error:" in l)]
        check(not errs, "script errors: %s" % errs[:3])


def s_meta_drag_cross(sb_factory):
    """Meta+drag (no activation) across monitors."""
    with sb_factory(outputs=2) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.open_window("X", 1000, 600, 500, 300)       # stays active
        sb.open_window("W", 300, 300, 800, 500)
        sb.probe("workspace.activeWindow = win('X'); return 1")
        mid = (300 + 400, 300 + 250)
        p, o, w = snap_via_popup(sb, "W", mid, (g1[0] + g1[2] / 2, 40), "bottomLeft", "meta", meta=True)
        check(near(rect(w["geo"]), zone_rect(g1, "bottomLeft")),
              "W at %s, expected %s" % (w["geo"], zone_rect(g1, "bottomLeft")))


# ---- the edge-tiling highlight (contents/outline/outline.qml) ----------------------

def rgba_at(cap, x, y):
    """The (r, g, b, a) KWin captured at (x, y) of a Sandbox.capture()
    (premultiplied: the empty desktop is (0, 0, 0, 0))."""
    raw, _, _, stride, fmt = cap
    o = int(y) * stride + int(x) * 4
    r, g, b, a = raw[o:o + 4]
    return (r, g, b, a) if fmt in RGBA_BYTE_ORDER else (b, g, r, a)


def same_colour(a, b, tol=4):
    return all(abs(p - q) <= tol for p, q in zip(a, b))


def zone_fill(sb, caption, screen_geo):
    """The zone overlay's fill on that screen as KWin draws it, the colour
    our edge-tiling highlight must show (same Kirigami highlight colour,
    same alpha): drag `caption` into the band, hover the right half's zone,
    read a pixel deep in it, then Escape so nothing snaps."""
    x, y, w, h = screen_geo
    sb.drag([titlebar(sb, caption), (x + w / 2, y + 190), (x + w / 2, y + 40)], release=False)
    p = popup(sb)
    check(p is not None, "setup: popup not shown for the reference fill")
    sb.hover(*zone_point(p, "right"), ms=450)
    check(overlay(sb) is not None, "setup: zone overlay not engaged for the reference fill")
    # Lower right, clear of the dragged window (top centre) and the border.
    fill = rgba_at(sb.capture(), x + w * 0.85, y + h * 0.75)
    sb.pointer.key(True, KEY_ESC)
    sb.pointer.key(False, KEY_ESC)
    time.sleep(0.2)
    sb.release()
    check(fill[3] > 0, "setup: the zone overlay drew nothing at the reference point")
    check(sb.window(caption)["tile"] is None, "setup: Escape did not cancel the reference drag")
    return fill


def edge_highlight(sb, caption, edge_point, via):
    """Drag `caption` by its titlebar through `via` to `edge_point` (where
    KWin quick-tiles), hold without releasing, and return the capture."""
    sb.drag([titlebar(sb, caption), via, edge_point], release=False, hold_ms=600)
    check(sb.window(caption)["move"], "setup: KWin is not moving the window at the edge")
    return sb.capture()


def tinted_span(cap, y, colour):
    """(first, last) x on row y showing `colour`, or None."""
    xs = [x for x in range(cap[1]) if same_colour(rgba_at(cap, x, y), colour)]
    return (xs[0], xs[-1]) if xs else None


def _edge_highlight_left(sb_factory, ours, plugins=None):
    """One monitor, a drag held at the left edge; returns what the
    highlight drew at a point deep in the left half, the zone overlay's
    fill, the empty desktop there, the tinted span of that row and where the
    window landed."""
    with sb_factory(outputs=1, outline=ours, plugins=plugins) as sb:
        for plugin in (plugins or {}):
            effect = plugin[:-len("Enabled")]
            check(sb.qdbus("org.kde.KWin", "/Effects", "org.kde.kwin.Effects.isEffectLoaded", effect) == "true",
                  "precondition: KWin did not load the %s effect" % effect)
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 700, 300, 800, 500)
        # Deep in the left half, above where the dragged window ends up
        # (its titlebar follows the cursor to y = 540).
        probe = (g[0] + g[2] * 0.3, g[1] + 300)
        background = rgba_at(sb.capture(), *probe)
        check(background[3] == 0, "precondition: %s should show the empty desktop, reads %s"
              % (probe, background))
        fill = zone_fill(sb, "W", g)
        cap = edge_highlight(sb, "W", (g[0], g[1] + 540), (g[0] + 400, g[1] + 540))
        shot(sb, "edge-highlight-%s" % ("ours" if ours else "default"))
        sb.release()
        w = sb.window("W")
        check(near(rect(w["geo"]), zone_rect(g, "left")),
              "setup: KWin did not quick-tile W to the left half (W at %s)" % w["geo"])
        return rgba_at(cap, *probe), fill, background, tinted_span(cap, probe[1], fill), g


def s_edge_highlight_ours(sb_factory):
    """With our outline.qml in the user data dir, KWin's edge-tiling
    highlight (a drag held at the left edge) is drawn like the zone
    overlay: the Kirigami highlight colour at 50 %, over the left half."""
    seen, fill, background, span, g = _edge_highlight_left(sb_factory, ours=True)
    check(not same_colour(seen, background), "no highlight drawn: %s reads the desktop %s" % (seen, background))
    check(same_colour(seen, fill), "highlight reads %s, expected the zone overlay's fill %s" % (seen, fill))
    check(abs(seen[3] - 128) <= 6, "highlight alpha %d, expected ~128 (50 %%)" % seen[3])
    half = g[0] + g[2] / 2
    check(span is not None and span[0] <= g[0] + 4 and half - 8 <= span[1] < half,
          "the tinted row spans %s, expected the left half [%d, %d)" % (span, g[0], half))


def s_edge_highlight_dim_inactive(sb_factory):
    """With KWin's Dim Inactive effect on, the edge highlight still reads
    exactly as the zone overlay. The effect dims every window that is not
    the active one unless KWin counts it as a popup; the zone overlay is
    one, so the highlight window must be one too (without a popup's
    input grab)."""
    seen, fill, _, _, _ = _edge_highlight_left(sb_factory, ours=True,
                                               plugins={"diminactiveEnabled": "true"})
    check(same_colour(seen, fill), "with Dim Inactive the highlight reads %s, the zone overlay %s"
          % (seen, fill))


def _edge_highlight_pixel(sb_factory, **sandbox):
    """One monitor, a drag held at the left edge: (what the highlight drew
    deep in the left half, the empty desktop there). No zone overlay, so it
    also runs without the script."""
    with sb_factory(outputs=1, **sandbox) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 700, 300, 800, 500)
        probe = (g[0] + g[2] * 0.3, g[1] + 300)
        background = rgba_at(sb.capture(), *probe)
        cap = edge_highlight(sb, "W", (g[0], g[1] + 540), (g[0] + 400, g[1] + 540))
        sb.release()
        check(near(rect(sb.window("W")["geo"]), zone_rect(g, "left")),
              "setup: KWin did not quick-tile W to the left half (W at %s)" % sb.window("W")["geo"])
        return rgba_at(cap, *probe), background


def s_edge_highlight_script_removed(sb_factory):
    """Our outline.qml left behind after the script is removed (its package
    gone) draws KWin's own highlight, dimmed by Dim Inactive as KWin's is:
    the same pixel as with no file at all."""
    dim = {"diminactiveEnabled": "true"}
    left, background = _edge_highlight_pixel(sb_factory, outline=True, script=False, plugins=dim)
    default, _ = _edge_highlight_pixel(sb_factory, outline=False, script=False, plugins=dim)
    check(not same_colour(left, background), "no highlight drawn: %s reads the desktop %s" % (left, background))
    check(same_colour(left, default), "without the script our file draws %s, KWin's default %s" % (left, default))


def s_edge_highlight_default(sb_factory):
    """Without our file KWin still draws its own highlight, and it does not
    read as our tint: the override is what changes it."""
    seen, fill, background, span, _ = _edge_highlight_left(sb_factory, ours=False)
    check(not same_colour(seen, background), "KWin's default highlight not drawn: %s reads the desktop %s"
          % (seen, background))
    check(max(abs(p - q) for p, q in zip(seen, fill)) > 24 and span is None,
          "KWin's default highlight %s reads like our tint %s (tinted row %s)" % (seen, fill, span))


def s_edge_highlight_second_monitor(sb_factory):
    """Side by side, a drag held at the right monitor's outer (right)
    edge: our tint fills that monitor's right half and nothing else."""
    with sb_factory(outputs=2, outline=True) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        check(g1[0] == g0[0] + g0[2] and g1[1] == g0[1], "setup: Virtual-1 is not right of Virtual-0")
        sb.open_window("W", g1[0] + 300, g1[1] + 300, 800, 500)
        fill = zone_fill(sb, "W", g1)
        right = g1[0] + g1[2]
        cap = edge_highlight(sb, "W", (right - 1, g1[1] + 540), (right - 400, g1[1] + 540))
        empty_left = sb.max_alpha(g0[0], g0[1], g0[0] + g0[2], g0[1] + g0[3])
        shot(sb, "edge-highlight-second-monitor")
        sb.release()
        w = sb.window("W")
        check(near(rect(w["geo"]), zone_rect(g1, "right")),
              "setup: KWin did not quick-tile W to Virtual-1's right half (W at %s)" % w["geo"])
        # Row 300: above the dragged window, whose titlebar follows the cursor to y = 540.
        span = tinted_span(cap, g1[1] + 300, fill)
        half = g1[0] + g1[2] / 2
        check(span is not None and half <= span[0] <= half + 8 and right - 8 <= span[1] < right,
              "the tinted row spans %s, expected Virtual-1's right half [%d, %d)" % (span, half, right))
        check(empty_left == 0, "something drawn on Virtual-0 (alpha %d)" % empty_left)


# ---- Snap Assist ------------------------------------------------------------------

# Every assist window's title starts with this (contents/ui/components/SnapAssist.qml):
# "kde-snap-overlay assist <zoneId>" for an empty zone, "... drag" for the drag copy.
ASSIST_TITLE = "kde-snap-overlay assist "
# The card grid's sizes, as in main.js (ASSIST_* constants, assistCardGrid).
ASSIST_PADDING, ASSIST_GAP = 24, 16
ASSIST_CARD_MAX_W, ASSIST_CARD_MIN_W = 320, 160
ASSIST_CAPTION_H, ASSIST_THUMB_RATIO = 40, 0.625
# The gap round the lit zones (main.js ASSIST_ZONE_GAP).
ASSIST_ZONE_GAP = 8
ASSIST_ON = {"snapAssist": "true"}


def lit_rect(area, zone, gap=ASSIST_ZONE_GAP):
    """Where the assist lights the empty `zone` of `area` (the work area,
    here the whole screen): main.js insetZoneRect of KWin's quick tile, `gap`
    in from the area's edges, half of it on the inner sides."""
    x, y, w, h = zone_rect(area, zone)
    ax, ay, aw, ah = area
    lead = gap // 2
    trail = gap - lead
    left = x + (gap if x == ax else lead)
    top = y + (gap if y == ay else lead)
    right = x + w - (gap if x + w == ax + aw else trail)
    bottom = y + h - (gap if y + h == ay + ah else trail)
    return (left, top, right - left, bottom - top)


def assist_windows(sb):
    """The visible assist windows, by the end of their title: a zone id,
    or "drag" for the copy following a dragged card. The copy stays mapped
    for the whole assist, empty and 1x1 while no card is dragged; it counts
    only while it shows a card (larger than that)."""
    return {w["caption"][len(ASSIST_TITLE):]: w for w in sb.state()["windows"]
            if w["caption"].startswith(ASSIST_TITLE) and w["visible"]
            and not (w["caption"] == ASSIST_TITLE + "drag" and w["geo"]["w"] * w["geo"]["h"] <= 1)}


# The test windows' fill (window.qml), as a card's live picture shows it.
WINDOW_FILL = (59, 110, 165)


def check_copy_on_top(sb, cursor, what):
    """During a card drag: the copy is above every zone window in KWin's
    stacking order, and the pixel under the cursor (the copy's centre, the
    card's live picture of a test window) is that window's fill, not
    blended with a zone's accent tint."""
    order = [w["caption"][len(ASSIST_TITLE):] for w in sb.state()["windows"]
             if w["caption"].startswith(ASSIST_TITLE)]
    check(order and order[-1] == "drag", "%s: the copy is not above the zone windows (stacking, bottom first: %s)"
          % (what, order))
    seen = rgba_at(sb.capture(), *cursor)
    check(same_colour(seen[:3], WINDOW_FILL), "%s: the copy's centre %s reads %s, expected the card's picture %s"
          " (a zone's tint over it?)" % (what, cursor, seen, WINDOW_FILL))


def wait_for(cond, timeout=3.0, step=0.1):
    """Poll `cond` until it returns something truthy (returned) or time runs out (None)."""
    end = time.time() + timeout
    while True:
        value = cond()
        if value or time.time() >= end:
            return value or None
        time.sleep(step)


def assist_on(sb, zones, timeout=3.0):
    """Wait until the visible assist windows are exactly those of `zones`
    (an assist opening or refreshing maps its windows one by one); returns
    them, or None if that never happened."""
    want = set(zones)
    return wait_for(lambda: (lambda a: a if set(a) == want else None)(assist_windows(sb)), timeout)


def assist_left(sb):
    """Every assist window KWin still knows, shown or not."""
    return [w["caption"] for w in sb.state()["windows"] if w["caption"].startswith(ASSIST_TITLE)]


def assist_opens(sb):
    """The script's "assist open" debugLog lines so far."""
    return [line for line in sb.log_text().splitlines() if "[kde-snap-overlay] assist open" in line]


def stacking(sb, captions):
    """`captions` in KWin's stacking order, bottom first."""
    return [w["caption"] for w in sb.state()["windows"] if w["caption"] in captions]


def script_warnings(sb):
    """kwin.log lines where Qt reports a warning or error in one of the
    script's own files, plus any thumbnail complaint."""
    return [line for line in sb.log_text().splitlines()
            if ("/kde-snap-overlay/contents/" in line and "KSOPROBE" not in line)
            or "thumbnail" in line.lower() or "QSGTexture" in line]


def assist_card_grid(count, width, height):
    """main.js assistCardGrid: (cols, rows, cardW, cardH, scroll)."""
    inner_w, inner_h = width - 2 * ASSIST_PADDING, height - 2 * ASSIST_PADDING
    for card_w in range(ASSIST_CARD_MAX_W, ASSIST_CARD_MIN_W - 1, -1):
        card_h = int(card_w * ASSIST_THUMB_RATIO + ASSIST_CAPTION_H)
        cols = min(count, (inner_w + ASSIST_GAP) // (card_w + ASSIST_GAP))
        if cols < 1:
            continue
        rows = -(-count // cols)
        if rows * card_h + (rows - 1) * ASSIST_GAP <= inner_h:
            return cols, rows, card_w, card_h, False
    cols = max(1, min(count, (inner_w + ASSIST_GAP) // (ASSIST_CARD_MIN_W + ASSIST_GAP)))
    return cols, -(-count // cols), ASSIST_CARD_MIN_W, int(ASSIST_CARD_MIN_W * ASSIST_THUMB_RATIO + ASSIST_CAPTION_H), True


def assist_card_rect(zone_win, count, index):
    """(x, y, w, h) of card `index` of `count` in the assist window hosting
    the cards: the grid is centred in the zone, rows of `cols` filled left
    to right (no scrolling: the scenarios offer a few windows)."""
    x, y, w, h = rect(zone_win["geo"])
    cols, rows, card_w, card_h, scroll = assist_card_grid(count, w, h)
    check(not scroll, "assist_card_rect: %d cards scroll in %dx%d" % (count, w, h))
    grid_w = cols * card_w + (cols - 1) * ASSIST_GAP
    grid_h = rows * card_h + (rows - 1) * ASSIST_GAP
    col, row = index % cols, index // cols
    return (x + (w - grid_w) / 2 + col * (card_w + ASSIST_GAP), y + (h - grid_h) / 2 + row * (card_h + ASSIST_GAP),
            card_w, card_h)


def assist_card_centre(zone_win, count, index):
    """Centre of card `index` of `count` (see assist_card_rect)."""
    x, y, w, h = assist_card_rect(zone_win, count, index)
    return (x + w / 2, y + h / 2)


def offered(sb, captions, exclude):
    """The test windows the assist offers, in its card order: most recently
    used (top of KWin's stacking order) first, without those in `exclude`
    (the snapped window and those placed so far)."""
    order = [w["caption"] for w in sb.state()["windows"] if w["caption"] in captions]
    return [c for c in reversed(order) if c not in exclude]


def click(sb, x, y):
    sb.pointer.move(x, y)
    time.sleep(0.1)
    sb.pointer.button(True)
    time.sleep(0.05)
    sb.pointer.button(False)
    time.sleep(0.4)


def active_caption(sb):
    act = [w["caption"] for w in sb.state()["windows"] if w["active"]]
    return act[0] if act else None


def open_assist(sb, captions, snapped, zone, expect, geos=None):
    """Open each window in `captions` (snapped last, so it is on top; at
    `geos[caption]` if given, else cascaded), snap `snapped` into `zone`
    through the popup and wait for the assist on the zones `expect`.
    Returns (screen geometry, assist windows)."""
    g = screen_of(sb, "Virtual-0")
    for i, c in enumerate(captions + [snapped]):
        sb.open_window(c, *(geos or {}).get(c, (200 + 60 * i, 150 + 50 * i, 700, 450)))
    snap_via_popup(sb, snapped, titlebar(sb, snapped), (g[0] + g[2] / 2, 40), zone, "assist-" + zone)
    w = sb.window(snapped)
    check(near(rect(w["geo"]), zone_rect(g, zone)), "setup: %s not snapped %s (at %s)" % (snapped, zone, w["geo"]))
    aw = assist_on(sb, expect)
    check(aw is not None, "assist windows %s, expected %s" % (sorted(assist_windows(sb)), sorted(expect)))
    for z in expect:
        check(near(rect(aw[z]["geo"]), lit_rect(g, z)),
              "assist window %s at %s, expected the lit zone %s" % (z, aw[z]["geo"], lit_rect(g, z)))
    return g, aw


def pick_card(sb, captions, exclude, host, count, index=0):
    """Click card `index` (of `count`) in the assist window `host`; returns
    the caption of the window that card offers (see offered)."""
    order = offered(sb, captions, exclude)
    check(len(order) >= count, "setup: %d windows to offer, expected %d" % (len(order), count))
    shot(sb, "assist-pick-%s" % host["caption"].split()[-1])
    click(sb, *assist_card_centre(host, count, index))
    return order[index]


def s_assist_popup_columns(sb_factory):
    """Snap Assist after a popup drop on the columns' left zone: the right
    half lights, a click on the first card tiles that window there in
    KWin's tile, the assist closes and that window gets the focus."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C"], "A", "left", ["right"])
        check(active_caption(sb) == "A", "setup: A is not the active window")
        picked = pick_card(sb, ["A", "B", "C"], ["A"], aw["right"], 2)
        gone = wait_for(lambda: not assist_windows(sb))
        w = sb.window(picked)
        check(near(rect(w["geo"]), zone_rect(g, "right")) and w["tile"] is not None
              and near(rect(w["tile"]), zone_rect(g, "right")),
              "the first card's window %s is at %s (tile %s), expected KWin's right tile %s"
              % (picked, w["geo"], w["tile"], zone_rect(g, "right")))
        check(gone, "assist windows left after the last zone was filled: %s" % sorted(assist_windows(sb)))
        check(active_caption(sb) == picked, "active window %s, expected the placed %s"
              % (active_caption(sb), picked))


def s_assist_quadrants_moves_on(sb_factory):
    """Quadrants: three empty zones; each click fills the zone holding the
    cards and the cards move on to the next; the last click closes the
    assist and focuses the last window placed (nothing before that)."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        remaining = ["topRight", "bottomLeft", "bottomRight"]
        placed = ["A"]
        check(stacking(sb, caps)[-1] == "A", "setup: A is not on top (%s)" % stacking(sb, caps))
        for n, zone in enumerate(["topRight", "bottomLeft", "bottomRight"]):
            picked = pick_card(sb, caps, placed, aw[zone], 3 - n)
            placed.append(picked)
            remaining.remove(zone)
            w = sb.window(picked)
            check(near(rect(w["geo"]), zone_rect(g, zone)),
                  "click %d: %s at %s, expected %s %s" % (n + 1, picked, w["geo"], zone, zone_rect(g, zone)))
            if remaining:
                # Workspace.raiseWindow: the window placed goes on top, with
                # nothing activated yet.
                check(stacking(sb, caps)[-1] == picked, "after click %d: %s placed but not raised (stacking %s)"
                      % (n + 1, picked, stacking(sb, caps)))
                aw = wait_for(lambda: (lambda a: a if set(a) == set(remaining) else None)(assist_windows(sb)))
                check(aw is not None, "after click %d: assist windows %s, expected %s"
                      % (n + 1, sorted(assist_windows(sb)), remaining))
                check(active_caption(sb) == "A", "after click %d: %s became active before the assist ended"
                      % (n + 1, active_caption(sb)))
        check(wait_for(lambda: not assist_windows(sb)), "assist windows left after the last zone was filled")
        check(active_caption(sb) == picked, "active window %s, expected the last placed %s"
              % (active_caption(sb), picked))


def s_assist_drag_card_to_zone(sb_factory):
    """A card dragged onto another empty zone (not the one holding the
    cards) tiles its window there; a small input-transparent copy follows
    the cursor during the drag."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        picked = offered(sb, caps, ["A"])[0]
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        during = assist_windows(sb)
        shot(sb, "assist-drag")
        drag = during.get("drag")
        check(drag is not None and contains(rect(drag["geo"]), *target),
              "no drag copy under the cursor %s during the drag (assist windows %s)" % (target, sorted(during)))
        check_copy_on_top(sb, target, "over the bottom-right zone")
        sb.release()
        w = sb.window(picked)
        check(near(rect(w["geo"]), zone_rect(g, "bottomRight")),
              "dragged card's window %s at %s, expected bottomRight %s" % (picked, w["geo"],
                                                                         zone_rect(g, "bottomRight")))
        aw = wait_for(lambda: (lambda a: a if set(a) == {"topRight", "bottomLeft"} else None)(assist_windows(sb)))
        check(aw is not None, "after the drop: assist windows %s, expected topRight and bottomLeft"
              % sorted(assist_windows(sb)))
        check(active_caption(sb) == "A", "%s became active before the assist ended" % active_caption(sb))
        # The copy and its thumbnail are built at the copy's size (not 1x1,
        # which leaves the thumbnail without a texture).
        warnings = script_warnings(sb)
        check(not warnings, "Qt warnings during the card drag: %s" % warnings)


def s_assist_drag_no_trail(sb_factory):
    """With KWin's animations on and Fading Popups, Blur and Translucency
    loaded (the owner's desktop), the copy following a dragged card is one
    window for the whole assist: KWin adds it once when the assist opens
    (empty and 1x1 there) and removes it once when the assist ends, never
    during a drag, and a capture taken while the card is still moving shows
    no fading copy where the copy was a moment earlier. A copy unmapped and
    mapped again during a drag leaves such a trail (Fading Popups fades each
    closed copy out over 600 ms). The capture renders the scene afresh, so it
    proves no stale copy windows, not that the compositor repaints the area
    the copy left (see docs/kwin-notes.md)."""
    effects = {"fadingpopupsEnabled": "true", "blurEnabled": "true", "translucencyEnabled": "true"}
    drag_title = ASSIST_TITLE + "drag"
    with sb_factory(outputs=1, script_config=ASSIST_ON, plugins=effects, animations=True) as sb:
        for plugin in effects:
            effect = plugin[:-len("Enabled")]
            check(sb.qdbus("org.kde.KWin", "/Effects", "org.kde.kwin.Effects.isEffectLoaded", effect) == "true",
                  "precondition: KWin did not load the %s effect" % effect)
        sb.watch_windows(ASSIST_TITLE)
        zones = ["topRight", "bottomLeft", "bottomRight"]
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", zones)
        x0, y0, w, h = g
        time.sleep(0.8)  # past the fade-in
        idle = sb.window(drag_title)
        check(idle is not None and idle["visible"] and idle["geo"]["w"] == 1 and idle["geo"]["h"] == 1,
              "with no card dragged the copy should be mapped, empty and 1x1: %s" % idle)
        drag_events = lambda: [e for e in sb.watched() if e[1] == drag_title]  # noqa: E731
        check(drag_events() == [("added", drag_title)], "setup: copy events when the assist opened: %s"
              % drag_events())
        # Down into the bottom-right zone, left across it and the bottom-left
        # one in small steps (a real mouse's stream of moves), then up over
        # the snapped window, outside every lit zone, so the drop places
        # nothing. The point behind, in the bottom-left zone and clear of
        # every window, is lit as before the drag again once the card left.
        start = assist_card_centre(aw["topRight"], 3, 0)
        row = y0 + h * 0.8
        path = [start, (start[0], row), (x0 + w * 0.9, row), (x0 + w * 0.3, row)]
        over_a = (x0 + w * 0.3, y0 + h * 0.3)
        behind = (x0 + w * 0.45, row)  # passed about 200 ms before the capture
        check(not any(contains(rect(sb.window(c)["geo"]), *behind) for c in "ABCD"),
              "setup: a window lies under %s" % (behind,))
        check(contains(rect(sb.window("A")["geo"]), *over_a), "setup: A is not under %s" % (over_a,))
        reference = rgba_at(sb.capture(), *behind)
        sb.drag(path, step_ms=4, steps=100, hold_ms=0, release=False)
        sb.hover(*over_a, ms=0, steps=10)
        path.append(over_a)
        cap = sb.capture()
        during = assist_windows(sb)
        shot(sb, "assist-drag-no-trail")
        sb.release()
        drag = during.get("drag")
        check(drag is not None and contains(rect(drag["geo"]), *path[-1]),
              "setup: no drag copy under the cursor %s (assist windows %s)" % (path[-1], sorted(during)))
        check(not contains(rect(drag["geo"]), *behind), "setup: the copy still covers %s" % (behind,))
        seen = rgba_at(cap, *behind)
        check(same_colour(seen, reference), "where the copy was 200 ms earlier, %s reads %s, before the drag %s"
              % (behind, seen, reference))
        check(set(assist_windows(sb)) == set(zones), "setup: assist windows %s after a drop over A"
              % sorted(assist_windows(sb)))
        idle = sb.window(drag_title)
        check(idle is not None and idle["geo"]["w"] == 1 and idle["geo"]["h"] == 1,
              "after the drag the copy should be empty and 1x1 again: %s" % idle)
        check(drag_events() == [("added", drag_title)],
              "the copy was unmapped or mapped again during the drag: %s" % drag_events())
        # Ending the assist removes it, once.
        click(sb, x0 + w * 0.05, y0 + h * 0.95)
        check(wait_for(lambda: not assist_left(sb)), "setup: the assist stayed open: %s" % assist_left(sb))
        check(drag_events() == [("added", drag_title), ("removed", drag_title)],
              "copy events over the whole assist: %s, expected one add and one remove" % drag_events())


def s_assist_drag_slide_back(sb_factory):
    """With KWin's Slide Back effect on and animations at a real desktop's
    speed, a card drag starting leaves the lit zones where they are: the
    drag copy is keep-above, so raising it above the zone windows is no
    raise to Slide Back (it skips keep-above windows), which otherwise
    slides the zone windows the copy overlaps away and back (about 186 px
    for 150 ms). The copy still draws above the zone windows."""
    with sb_factory(outputs=1, script_config=ASSIST_ON, plugins={"slidebackEnabled": "true"},
                    animations=True) as sb:
        check(sb.qdbus("org.kde.KWin", "/Effects", "org.kde.kwin.Effects.isEffectLoaded", "slideback") == "true",
              "precondition: KWin did not load the slideback effect")
        zones = ["topRight", "bottomLeft", "bottomRight"]
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", zones)
        time.sleep(0.8)  # past the fade-in
        x, y, w, h = rect(aw["topRight"]["geo"])
        # The cards' zone, clear of the cards and of the copy at the cursor:
        # its top corners and the middle of its top edge.
        probes = [(x + 60, y + 24), (x + w - 24, y + 24), (x + w / 2, y + 24)]
        cap = sb.capture()
        reference = [rgba_at(cap, *p) for p in probes]
        fill = reference[0]
        check(fill[3] > 0 and all(same_colour(c, fill) for c in reference),
              "setup: the cards' zone is not lit evenly at %s: %s" % (probes, reference))
        start = assist_card_centre(aw["topRight"], 3, 0)
        cursor = (start[0] + 30, start[1] + 30)
        sb.drag([start, cursor], step_ms=8, steps=6, hold_ms=0, release=False)
        try:
            # Slide Back's slide lasts about 150 ms from the raise: four
            # captures 50 ms apart cover it.
            seen = []
            for _ in range(4):
                cap = sb.capture()
                seen.append([rgba_at(cap, *p) for p in probes])
                time.sleep(0.05)
            check(sb.window(ASSIST_TITLE + "drag")["geo"]["w"] > 1, "setup: no card dragged")
            check_copy_on_top(sb, cursor, "drag start under Slide Back")
        finally:
            # Dropped over the snapped window, outside every lit zone: nothing placed.
            sb.hover(g[0] + g[2] * 0.25, g[1] + g[3] * 0.25, ms=0, steps=10)
            sb.release()
        # Lit as before, or more strongly (the card is over the zone): the
        # same colour once unpremultiplied, at least as opaque.
        def lit(c):
            return c[3] >= fill[3] - 4 and same_colour([v * 255 / c[3] for v in c[:3]],
                                                       [v * 255 / fill[3] for v in fill[:3]])
        moved = [(i, s) for i, s in enumerate(seen) if not all(lit(c) for c in s)]
        check(not moved, "the cards' zone moved when the drag started: at %s it read %s (capture, colours), before %s"
              % (probes, moved, reference))
        check(set(assist_windows(sb)) == set(zones), "setup: assist windows %s after the drop"
              % sorted(assist_windows(sb)))


def s_assist_zone_gap(sb_factory):
    """The lit zones keep ASSIST_ZONE_GAP (8 px) between each other and from
    the screen's edges: a pixel in each gap shows what is underneath (the
    empty desktop), a pixel just inside each zone is tinted; a card dropped
    in the gap between two lit zones places nothing (what is lit is what
    takes a drop)."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        zones = ["topRight", "bottomLeft", "bottomRight"]
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", zones)
        x0, y0, w, h = g
        for z in zones:
            zx, zy, zw, zh = rect(aw[z]["geo"])
            check(zx > x0 and zy > y0 and zx + zw < x0 + w and zy + zh < y0 + h,
                  "the lit %s at %s touches the screen's edge %s" % (z, aw[z]["geo"], g))
        cap = sb.capture()
        shot(sb, "assist-zone-gap")
        tr, bl, br = (rect(aw[z]["geo"]) for z in zones)
        # Just inside each lit zone, past its 2 px border, in the cards
        # panel's padding (no card there).
        inside = {z: (r[0] + r[2] - 12, r[1] + r[3] - 12) for z, r in zip(zones, (tr, bl, br))}
        # In the gaps: between top-right and bottom-right, between
        # bottom-left and bottom-right, and the right and bottom margins.
        x_mid, y_mid = x0 + w // 2, y0 + h // 2
        gaps = {"between topRight and bottomRight": (x0 + w * 0.8, y_mid),
                "between bottomLeft and bottomRight": (x_mid, y0 + h * 0.8),
                "right margin": (x0 + w - 4, y0 + h * 0.3),
                "bottom margin": (x0 + w * 0.8, y0 + h - 4)}
        for name, pt in gaps.items():
            check(not any(contains(rect(sb.window(c)["geo"]), *pt) for c in caps),
                  "setup: a window lies under the %s point %s" % (name, pt))
            check(rgba_at(cap, *pt)[3] == 0, "%s %s is drawn (%s), expected the empty desktop"
                  % (name, pt, rgba_at(cap, *pt)))
        for z, pt in inside.items():
            check(rgba_at(cap, *pt)[3] > 0, "just inside the lit %s, %s reads %s (not tinted)"
                  % (z, pt, rgba_at(cap, *pt)))
        # A drop in the gap between bottom-left and bottom-right.
        before = {c: rect(sb.window(c)["geo"]) for c in caps}
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = gaps["between bottomLeft and bottomRight"]
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the drag")
        sb.release()
        after = {c: rect(sb.window(c)["geo"]) for c in caps}
        check(after == before, "a drop in the gap placed a window: %s -> %s" % (before, after))
        check(set(assist_windows(sb)) == set(zones), "assist windows %s after a drop in the gap, expected %s"
              % (sorted(assist_windows(sb)), zones))


def s_assist_drag_survives_refresh(sb_factory):
    """An offered window closing while a card is dragged rebuilds the
    cards: the drag is dropped (its copy goes, nothing is placed) and the
    assist stays open for the rest."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        dragged, other = offered(sb, caps, ["A"])[:2]
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
        before = rect(sb.window(dragged)["geo"])
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the drag")
        sb.probe("win(%s).closeWindow(); return 1" % json.dumps(other))
        closed = wait_for(lambda: sb.window(other) is None)
        sb.release()
        check(closed, "setup: %s did not close" % other)
        aw = assist_windows(sb)
        check("drag" not in aw, "the drag copy stayed up after the cards were rebuilt")
        check(set(aw) == {"topRight", "bottomLeft", "bottomRight"},
              "assist windows %s, expected all three zones still empty" % sorted(aw))
        check(near(rect(sb.window(dragged)["geo"]), before), "%s moved though its drag was dropped" % dragged)


def s_assist_drag_dropped_when_cards_move(sb_factory):
    """A zone lit again while a card is dragged moves the cards to it (the
    first empty zone in reading order holds them), though the windows
    offered stay the same: the drag is dropped (its copy goes, nothing is
    placed) and the assist stays open."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        placed = pick_card(sb, caps, ["A"], aw["topRight"], 3)
        aw = wait_for(lambda: (lambda a: a if set(a) == {"bottomLeft", "bottomRight"} else None)(assist_windows(sb)))
        check(aw is not None, "setup: assist windows %s after placing %s in the top-right quarter"
              % (sorted(assist_windows(sb)), placed))
        cards = offered(sb, caps, ["A", placed])
        check(len(cards) == 2, "setup: cards %s" % cards)
        offers = len(assist_offers(sb))
        start = assist_card_centre(aw["bottomLeft"], 2, 0)
        before = rect(sb.window(cards[0])["geo"])
        target = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
        sb.drag([start, (start[0], start[1] - 150), target], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the drag")
        # The placed window minimized: its quarter is empty again and, first
        # in reading order, takes the cards; it is not offered (minimized).
        sb.probe("win(%s).minimized = true; return 1" % json.dumps(placed))
        moved = wait_for(lambda: len(assist_offers(sb)) > offers
                         and {"topRight", "bottomLeft", "bottomRight"} <= set(assist_windows(sb)))
        check(moved, "setup: the top-right quarter was not lit again (assist windows %s)"
              % sorted(assist_windows(sb)))
        check(assist_offers(sb)[-1] == assist_offers(sb)[offers - 1],
              "setup: the cards changed (%s, then %s)" % (assist_offers(sb)[offers - 1], assist_offers(sb)[-1]))
        gone = wait_for(lambda: "drag" not in assist_windows(sb))
        sb.release()
        check(gone, "the drag copy stayed up after the cards moved to the top-right quarter")
        aw = assist_windows(sb)
        check(set(aw) == {"topRight", "bottomLeft", "bottomRight"},
              "assist windows %s, expected all three quarters empty" % sorted(aw))
        check(near(rect(sb.window(cards[0])["geo"]), before), "%s moved though its drag was dropped" % cards[0])


def s_assist_click_empty_zone_ends(sb_factory):
    """A click on a lit empty zone outside the cards is the assist's: it
    closes the assist, nothing moves, nothing is activated, even with
    another window under that point."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        # B reaches under the click point, near the right zone's bottom-right corner.
        g, aw = open_assist(sb, ["B", "C"], "A", "left", ["right"], geos={"B": (1920 - 700, 1080 - 450, 700, 450)})
        point = (g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(contains(rect(sb.window("B")["geo"]), *point), "setup: B is not under the click point")
        check(active_caption(sb) == "A", "setup: A is not the active window")
        before = {c: rect(sb.window(c)["geo"]) for c in ("A", "B", "C")}
        click(sb, *point)
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after a click on its empty zone")
        after = {c: rect(sb.window(c)["geo"]) for c in ("A", "B", "C")}
        check(after == before, "windows moved: %s -> %s" % (before, after))
        check(active_caption(sb) == "A", "the click reached %s (active), not the assist" % active_caption(sb))


def s_assist_off_by_default(sb_factory):
    """Without the setting (the default) a snap opens no assist."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g[0] + g[2] / 2, 40), "left", "assist-off")
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "left")), "setup: A not snapped left")
        time.sleep(0.8)
        check(not assist_windows(sb), "assist shown with the setting off: %s" % sorted(assist_windows(sb)))
        check("assist open" not in sb.log_text(), "the assist opened with the setting off")


def s_assist_scroll_bar(sb_factory):
    """With more windows than fit, the zone holding the cards shows Plasma's
    scroll bar in its right padding, and dragging it scrolls: on a 1280x720
    screen, A snapped top-left offers eight windows in the top-right
    quarter, which scrolls at the minimum card size. A drag down the bar
    keeps the assist open (without the bar the press is on the zone's
    padding, which dismisses it), and a click where the last row now shows
    places the window of that row's first card, not the one there before."""
    caps = ["B", "C", "D", "E", "F", "G", "H", "I"]
    zones = ["topRight", "bottomLeft", "bottomRight"]
    geos = {c: (40 + 40 * i, 80 + 30 * i, 400, 280) for i, c in enumerate(caps + ["A"])}
    with sb_factory(outputs=1, width=1280, height=720, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, caps, "A", "topLeft", zones, geos=geos)
        order = offered(sb, caps, ["A"])
        x, y, w, h = rect(aw["topRight"]["geo"])
        cols, rows, card_w, card_h, scroll = assist_card_grid(len(caps), w, h)
        check(scroll, "setup: %d cards do not scroll in %dx%d" % (len(caps), w, h))
        grid_w = cols * card_w + (cols - 1) * ASSIST_GAP
        grid_h = rows * card_h + (rows - 1) * ASSIST_GAP
        view_h = min(grid_h, h - 2 * ASSIST_PADDING)
        fx, fy = x + round((w - grid_w) / 2), y + round((h - view_h) / 2)
        bar_x = fx + grid_w + ASSIST_PADDING / 2
        last_row = (rows - 1) * cols
        spot = (fx + card_w / 2, fy + view_h - card_h / 2)
        before_row = int((view_h - card_h / 2) // (card_h + ASSIST_GAP))
        check(before_row * cols != last_row, "setup: the last row is already in view")
        shot(sb, "assist-scroll-before")
        sb.drag([(bar_x, fy + 4), (bar_x, fy + view_h / 2), (bar_x, fy + view_h + 120)], hold_ms=200)
        time.sleep(0.3)
        shot(sb, "assist-scroll-after")
        check(assist_on(sb, zones) is not None,
              "a drag down the scroll bar's place ended the assist (no scroll bar there?): %s" % sorted(assist_windows(sb)))
        click(sb, *spot)
        want = order[last_row]
        check(wait_for(lambda: near(rect(sb.window(want)["geo"]), zone_rect(g, "topRight")), 3) is not None,
              "after scrolling to the end, a click on the last row's first card did not place %s top-right "
              "(cards offered %s; %s placed instead?)" % (want, order, order[before_row * cols]))
        check(not script_warnings(sb), "script warnings: %s" % script_warnings(sb)[:3])


def s_assist_drag_card_elsewhere(sb_factory):
    """A card dropped outside every lit zone (over the snapped window)
    places nothing: the card is back, the assist stays open on the same
    zones and nothing moved or was activated."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        zones = ["topRight", "bottomLeft", "bottomRight"]
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", zones)
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = centre(sb.window("A"))
        before = {c: rect(sb.window(c)["geo"]) for c in caps}
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the drag")
        sb.release()
        aw = assist_windows(sb)
        check("drag" not in aw, "the drag copy stayed up after a drop outside the zones")
        check(set(aw) == set(zones), "assist windows %s after the drop, expected %s still open"
              % (sorted(aw), zones))
        after = {c: rect(sb.window(c)["geo"]) for c in caps}
        check(after == before, "windows moved after a drop outside the zones: %s -> %s" % (before, after))
        check(active_caption(sb) == "A", "%s became active after the drop" % active_caption(sb))


def _escape_cancel(sb_factory, outputs, away, **config):
    """A, quick-tiled left with Meta+Left (its assist shows another window
    could be offered), is dragged to `away` (screen 0's geometry in, a
    point out) and the drag is cancelled with Escape: KWin puts A back in
    its tile, and no assist may open for that."""
    with sb_factory(outputs=outputs, script_config={**ASSIST_ON, **config}) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        w = sb.window("A")
        check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, "left")),
              "setup: Meta+Left did not tile A left (at %s)" % w["geo"])
        check(assist_on(sb, ["right"]) is not None, "setup: no assist after A's snap (B to offer)")
        opened = len(assist_opens(sb))
        point = away(sb, g)
        sb.drag([titlebar(sb, "A"), (point[0], g[1] + 500), point], release=False)
        w = sb.window("A")
        check(w["move"] and w["tile"] is None and not near(rect(w["geo"])[2:], zone_rect(g, "left")[2:]),
              "setup: KWin did not untile A to its restore size in the drag (%s, tile %s)" % (w["geo"], w["tile"]))
        check(not assist_windows(sb), "setup: the assist stayed open in the drag")
        sb.pointer.key(True, KEY_ESC)
        sb.pointer.key(False, KEY_ESC)
        time.sleep(0.2)
        sb.release()
        w = wait_for(lambda: (lambda x: x if x["tile"] is not None and near(rect(x["geo"]), zone_rect(g, "left"))
                                else None)(sb.window("A")))
        check(w is not None, "setup: Escape did not put A back in its left tile (A %s)" % sb.window("A"))
        time.sleep(0.8)
        check(not assist_windows(sb) and len(assist_opens(sb)) == opened,
              "an assist opened after an Escape cancel: %s" % assist_opens(sb)[opened:])


def s_assist_escape_cancel_no_assist(sb_factory):
    """A quick-tiled window dragged away (KWin untiles it to its restore
    size) and cancelled with Escape: KWin puts it back in its tile, which
    is no snap, so no assist opens."""
    _escape_cancel(sb_factory, 1, lambda sb, g: (g[0] + 1300, g[1] + 400))


def s_assist_escape_cancel_crossed(sb_factory):
    """The same Escape cancel after the drag crossed to the other monitor:
    KWin puts the window back in its tile on the first, no assist opens."""
    def away(sb, g):
        g1 = screen_of(sb, "Virtual-1")
        return (g1[0] + g1[2] / 2, g1[1] + 400)
    _escape_cancel(sb_factory, 2, away)


POPUP_OFF = {"showPopup": "false"}


def s_popup_off_drag(sb_factory):
    """The popup turned off: a drag to the top maps no popup and no overlay,
    and a drop where a card would be leaves the window floating. Turned on
    again (a reconfigure), the same drag snaps; turned off in the middle of
    a drag, over a card, the popup leaves the screen and the drop doesn't."""
    with sb_factory(outputs=1, script_config=POPUP_OFF) as sb:
        g = screen_of(sb, "Virtual-0")
        mid = g[0] + g[2] / 2
        sb.open_window("W", 300, 400, 800, 500)
        grab = titlebar(sb, "W")
        sb.drag([grab, (mid, 190), (mid, 40)], release=False)
        for y in (40, 60, 80, 120):
            sb.hover(mid - 170, y, ms=300)
            check(not internal_windows(sb), "at y=%d with the popup off: %s" % (y, internal_windows(sb)))
        shot(sb, "popup-off-drag")
        check(sb.window("W")["move"], "setup: W is not being dragged")
        sb.release()
        time.sleep(0.4)
        w = sb.window("W")
        check(w["tile"] is None and near(rect(w["geo"])[2:], (800, 500)),
              "dropped with the popup off: W at %s, tile %s" % (w["geo"], w["tile"]))

        sb.set_script_config(showPopup="true")
        sb.reconfigure()
        sb.place("W", 300, 400, 800, 500)
        _, _, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (mid, 40), "left", "popup-on-again")
        check(near(rect(w["geo"]), zone_rect(g, "left")), "turned on again: W not snapped left (at %s)" % w["geo"])

        sb.open_window("V", 300, 400, 800, 500)
        sb.drag([titlebar(sb, "V"), (mid, 190), (mid, 40)], release=False)
        sb.hover(*zone_point(popup(sb), "right"), ms=450)
        check(overlay(sb) is not None, "setup: no zone lit under V")
        sb.set_script_config(showPopup="false")
        sb.reconfigure()
        time.sleep(0.4)
        check(not popup_on_screen(sb) and overlay(sb) is None,
              "turned off during a drag: popup on %s, overlay %s" % (popup_on_screen(sb), overlay(sb)))
        sb.release()
        time.sleep(0.4)
        check(sb.window("V")["tile"] is None, "V snapped after the popup was turned off: %s" % sb.window("V"))


def s_popup_off_meta_arrow(sb_factory):
    """Snap Assist on its own (issue #33): the popup off and never shown
    since KWin started, Meta+Left opens the assist and a click on its card
    tiles that window beside the first."""
    with sb_factory(outputs=1, script_config={**ASSIST_ON, **POPUP_OFF}) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "left")), "setup: Meta+Left did not tile A left")
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s after Meta+Left, expected right" % sorted(assist_windows(sb)))
        check(near(rect(aw["right"]["geo"]), lit_rect(g, "right")), "assist window right at %s" % aw["right"]["geo"])
        pick_card(sb, ["A", "B"], ["A"], aw["right"], 1)
        check(wait_for(lambda: near(rect(sb.window("B")["geo"]), zone_rect(g, "right"))),
              "B not placed right (at %s)" % sb.window("B")["geo"])
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open once full")
        check(not script_warnings(sb), "warnings: %s" % script_warnings(sb))


def s_popup_off_edge_snap(sb_factory):
    """The popup off: KWin's own edge tiling still opens the assist, as a
    drag's snap, and a drag closes one that is open."""
    with sb_factory(outputs=1, script_config={**ASSIST_ON, **POPUP_OFF}) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 700, 300, 800, 500)
        sb.drag([titlebar(sb, "A"), (g[0] + 400, g[1] + 540), (g[0], g[1] + 540)], hold_ms=600)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "left")), "setup: KWin did not tile A left")
        check(assist_on(sb, ["right"]) is not None, "assist windows %s after KWin's edge snap, expected right"
              % sorted(assist_windows(sb)))
        check(len(assist_opens(sb)) == 1, "opened %s, expected once" % assist_opens(sb))
        sb.drag([titlebar(sb, "A"), (g[0] + 600, g[1] + 500)], release=False)
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open during a drag")
        sb.release()


def s_popup_off_escape_cancel(sb_factory):
    """The popup off: an Escape cancel that puts a snapped window back in its
    tile is no snap, so no assist opens."""
    _escape_cancel(sb_factory, 1, lambda sb, g: (g[0] + 1300, g[1] + 400), **POPUP_OFF)


def replaced(sb):
    """The "assist end snap" lines: an open assist replaced by a new one."""
    return [line for line in sb.log_text().splitlines() if line.rstrip().endswith("assist end snap")]


def s_assist_escape_after_resnap(sb_factory):
    """A new snap replacing an open Snap Assist keeps Escape working. K in
    the top-left quarter, B placed top-right from its card, then a click
    into B (the assist stays open) and Meta+Down on it: the new snap ends
    the open assist and opens one for it in the same call. Escape then
    closes the new assist without reaching B, and reaches B afterwards.
    Repeated, since a lost key could show only now and then."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        for n in range(3):
            for c in ("B", "C", "K"):
                if sb.probe("return !!win(%s)" % json.dumps(c))["result"]:
                    continue
                sb.open_window(c, 600 + 100 * "BCK".index(c), 300, 600, 400, keys=(c == "B"))
            for c in ("B", "C", "K"):
                sb.probe("var w = win(%s); if (w.tile) w.tile.unmanage(w); return 1" % json.dumps(c))
                sb.place(c, 600 + 100 * "BCK".index(c), 300, 600, 400)
            time.sleep(0.4)
            quick_tile(sb, "K", "topLeft")
            aw = assist_on(sb, ["topRight", "bottomLeft", "bottomRight"])
            check(aw is not None, "round %d, setup: K top-left opened no assist" % n)
            order = offered(sb, ["B", "C"], [])
            idx = order.index("B")
            click(sb, *assist_card_centre(aw["topRight"], 2, idx))
            check(wait_for(lambda: sb.window("B")["tile"] is not None
                           and near(rect(sb.window("B")["geo"]), zone_rect(g, "topRight"))),
                  "round %d, setup: B not placed top-right" % n)
            check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
                  "round %d, setup: the assist did not stay open on the bottom quarters" % n)
            click(sb, *zone_centre(g, "topRight"))
            check(active_caption(sb) == "B", "round %d, setup: the click did not activate B (%s)" % (n, active_caption(sb)))
            check(assist_windows(sb), "round %d, setup: the click into B closed the assist" % n)
            opened = len(assist_opens(sb))
            ends = len(replaced(sb))
            sb.shortcut(KEY_LEFTMETA, KEY_DOWN)
            check(wait_for(lambda: len(assist_opens(sb)) == opened + 1 and assist_windows(sb)),
                  "round %d, setup: Meta+Down on B opened no new assist (%s)" % (n, assist_opens(sb)[opened:]))
            check(len(replaced(sb)) == ends + 1, "round %d, setup: the new assist did not replace the open one" % n)
            time.sleep(0.6)  # the replaced handler's removal has long run
            got = sb.escapes("B")
            sb.shortcut(KEY_ESC)
            check(wait_for(lambda: not assist_windows(sb)),
                  "round %d: Escape left the new assist open (it reached B: %s)" % (n, sb.escapes("B") > got))
            time.sleep(0.3)
            check(sb.escapes("B") == got, "round %d: the Escape that closed the assist reached B too" % n)
            before = sb.escapes("B")
            sb.shortcut(KEY_ESC)
            check(wait_for(lambda: sb.escapes("B") == before + 1), "round %d: Escape did not reach B afterwards" % n)


def s_assist_escape_closes(sb_factory):
    """Escape closes Snap Assist, nothing activated, nothing moved; that
    Escape does not reach the app. Escape is the assist's only while it is
    open: before, after it closes (Escape, a click on its zone, a card
    placed) and between, it reaches the focused app. During a card drag it
    ends the assist and the copy."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1100, 150, 600, 400)
        sb.open_window("C", 1150, 250, 600, 400)
        sb.open_window("K", 200, 200, 700, 450, keys=True)
        check(active_caption(sb) == "K", "setup: K is not the active window")

        def escape_reaches_k(when):
            before = sb.escapes("K")
            sb.shortcut(KEY_ESC)
            check(wait_for(lambda: sb.escapes("K") == before + 1),
                  "Escape did not reach K %s (%d -> %d)" % (when, before, sb.escapes("K")))

        def snap_k():
            sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.3)
            sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.4)
            sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
            aw = assist_on(sb, ["right"])
            check(aw is not None, "setup: Meta+Left on K opened no assist")
            return aw

        escape_reaches_k("before any assist")
        snap_k()
        before = {c: rect(sb.window(c)["geo"]) for c in ("B", "C", "K")}
        got = sb.escapes("K")
        sb.shortcut(KEY_ESC)
        check(wait_for(lambda: not assist_windows(sb)), "Escape left the assist open: %s" % sorted(assist_windows(sb)))
        check("[kde-snap-overlay] assist end escape" in sb.log_text(), "the assist did not end by Escape")
        time.sleep(0.3)
        check(sb.escapes("K") == got, "the Escape that closed the assist reached K too")
        check(active_caption(sb) == "K", "%s became active, expected K to keep the focus" % active_caption(sb))
        after = {c: rect(sb.window(c)["geo"]) for c in ("B", "C", "K")}
        check(after == before, "windows moved: %s -> %s" % (before, after))
        escape_reaches_k("after Escape closed the assist")

        snap_k()
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_windows(sb)), "setup: a click on the empty zone left the assist open")
        escape_reaches_k("after a click closed the assist")

        aw = snap_k()
        start = assist_card_centre(aw["right"], 2, 0)
        sb.drag([start, (start[0] - 200, start[1] + 150)], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the card drag")
        sb.shortcut(KEY_ESC)
        check(wait_for(lambda: not assist_windows(sb)),
              "Escape during a card drag left %s up" % sorted(assist_windows(sb)))
        sb.release()
        time.sleep(0.3)
        check(not assist_windows(sb), "the assist came back after the card drag's release")
        check(sb.window("K")["tile"] is not None, "K left its tile")
        check(active_caption(sb) == "K", "%s became active after the card drag" % active_caption(sb))
        escape_reaches_k("after Escape during a card drag")

        aw = snap_k()
        pick_card(sb, ["B", "C"], ["K"], aw["right"], 2)
        check(wait_for(lambda: not assist_windows(sb)), "setup: placing a card left the assist open")
        sb.place("K", *rect(sb.window("K")["geo"]))
        escape_reaches_k("after the assist filled up")


def s_assist_kwin_edge_snap(sb_factory):
    """KWin's own edge tiling opens the assist: A dragged to the left
    screen edge is quick-tiled there by KWin and the right half lights.
    Maximizing A (Meta+PgUp) then ends the assist."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("C", 260, 200, 700, 450)
        sb.open_window("A", 700, 300, 800, 500)
        sb.drag([titlebar(sb, "A"), (g[0] + 400, g[1] + 540), (g[0], g[1] + 540)], hold_ms=600)
        w = sb.window("A")
        check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, "left")),
              "setup: KWin did not quick-tile A to the left half (A at %s)" % w["geo"])
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s after KWin's edge snap, expected right"
              % sorted(assist_windows(sb)))
        check(near(rect(aw["right"]["geo"]), lit_rect(g, "right")),
              "assist window right at %s, expected %s" % (aw["right"]["geo"], lit_rect(g, "right")))
        check(any(" kwin left " in line for line in assist_opens(sb)), "not opened as a KWin snap: %s"
              % assist_opens(sb))
        check(active_caption(sb) == "A", "setup: A is not the active window")
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP)
        check(near(rect(sb.window("A")["geo"]), g), "setup: Meta+PgUp did not maximize A (at %s)"
              % sb.window("A")["geo"])
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after A was maximized")


def s_assist_meta_arrow(sb_factory):
    """Meta+Left on the active window opens the assist on its monitor.
    Meta+Shift+Right then sends it to the other monitor in the same zone:
    a move, not a snap, so the assist ends and no new one opens there,
    though a window there could be offered."""
    with sb_factory(outputs=2, script_config=ASSIST_ON) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("D", g1[0] + 300, 200, 700, 450)
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        check(active_caption(sb) == "A", "setup: A is not the active window")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        w = sb.window("A")
        check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g0, "left")),
              "setup: Meta+Left did not tile A left (A at %s)" % w["geo"])
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s after Meta+Left, expected right" % sorted(assist_windows(sb)))
        check(near(rect(aw["right"]["geo"]), lit_rect(g0, "right")),
              "assist window right at %s, expected %s" % (aw["right"]["geo"], lit_rect(g0, "right")))
        opened = len(assist_opens(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_LEFTSHIFT, KEY_RIGHT)
        w = sb.window("A")
        check(w["output"] == "Virtual-1" and w["tile"] is not None and near(rect(w["geo"]), zone_rect(g1, "left")),
              "setup: Meta+Shift+Right did not send A to Virtual-1's left tile (A %s on %s)" % (w["geo"], w["output"]))
        check(wait_for(lambda: not assist_windows(sb)), "assist windows %s after A moved to the other monitor: %s"
              % (sorted(assist_windows(sb)), assist_opens(sb)[opened:]))
        time.sleep(0.8)
        check(not assist_windows(sb) and len(assist_opens(sb)) == opened,
              "a move keeping the zone opened an assist: %s" % assist_opens(sb)[opened:])


# A stand-in for Window Geometry Restore's "back into its tile on restore":
# window A, maximized from a tile, is put back in it when it is restored,
# with Qt.callLater from maximizedAboutToChange(0) (a synchronous
# Tile.manage there would re-enter KWin's maximize, docs/kwin-notes.md).
RETILE_ON_RESTORE = """
import QtQuick
import org.kde.kwin
Item {
    function hook(w) {
        if (!w.normalWindow || w.caption !== "A") return
        var from = null
        w.maximizedAboutToChange.connect(function (mode) {
            if (mode !== 0) {
                if (w.tile) from = w.tile
            } else if (from) {
                var t = from
                from = null
                Qt.callLater(function () { t.manage(w); console.info("KSORETILE " + w.caption) })
            }
        })
    }
    Component.onCompleted: { Workspace.stackingOrder.forEach(hook); Workspace.windowAdded.connect(hook) }
}
"""


def s_assist_restore_into_zone_not_a_snap(sb_factory):
    """Another script putting a window back in the zone it was maximized
    from, as the window is restored, opens no assist (a restore, not a
    snap), for Meta+PgUp and for a title-bar double-click (KWin queues the
    decoration's request). The zone is forgotten once the app confirms the
    restore: B, restored floating, and Meta+Left back there is a snap again.
    Meta+Left on B while it is maximized from the left half is a snap too
    (KWin tiles it: the user's own snap, as in 2.0.0)."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1100, 200, 600, 400)
        sb.open_window("A", 300, 250, 700, 450)
        sb.load_qml_script("kso-retile", RETILE_ON_RESTORE)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "setup: Meta+Left opened no assist on the right half")

        def double_click_title():
            w = sb.window("A")
            sb.pointer.move(w["geo"]["x"] + w["geo"]["w"] // 2, w["geo"]["y"] + 12)
            time.sleep(0.05)
            for _ in range(2):
                sb.pointer.button(True)
                time.sleep(0.03)
                sb.pointer.button(False)
                time.sleep(0.06)
            time.sleep(0.6)

        for how, toggle in (("Meta+PgUp", lambda: sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)),
                            ("title-bar double-click", double_click_title)):
            retiles = sb.log_text().count("KSORETILE A")
            toggle()
            check(near(rect(sb.window("A")["geo"]), (g[0], g[1], g[2], g[3])),
                  "setup: %s did not maximize A (at %s)" % (how, sb.window("A")["geo"]))
            # Maximized, A left its tile: the open assist ends.
            check(wait_for(lambda: not assist_windows(sb)), "setup: the assist stayed open after %s" % how)
            opened = len(assist_opens(sb))
            toggle()
            check(wait_for(lambda: sb.log_text().count("KSORETILE A") == retiles + 1),
                  "setup: the stand-in did not re-tile A after %s" % how)
            w = sb.window("A")
            check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, "left")),
                  "setup: A not back in the left half after %s (at %s)" % (how, w["geo"]))
            time.sleep(0.8)
            check(not assist_windows(sb) and len(assist_opens(sb)) == opened,
                  "restoring A into its zone (%s) opened an assist: %s" % (how, assist_opens(sb)[opened:]))

        # B (the stand-in leaves it alone), snapped left over A, maximized
        # and restored floating: Meta+Left back into the left half is a
        # snap, A offered for the right half.
        click(sb, 1400, 400)
        check(active_caption(sb) == "B", "setup: B is not the active window")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "setup: Meta+Left on B opened no assist")
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the assist stayed open after B was maximized")
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)
        check(sb.window("B")["tile"] is None, "setup: B was re-tiled on restore")
        opened = len(assist_opens(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None and len(assist_opens(sb)) == opened + 1,
              "Meta+Left after a floating restore opened no assist: %s" % assist_opens(sb)[opened:])

        # B maximized from the left half and Meta+Left while maximized:
        # KWin tiles it (the user's snap, as in 2.0.0), so the assist opens.
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the assist stayed open after B was maximized again")
        check(near(rect(sb.window("B")["geo"]), (g[0], g[1], g[2], g[3])), "setup: B not maximized")
        opened = len(assist_opens(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None and len(assist_opens(sb)) == opened + 1,
              "Meta+Left on the maximized B, back into the left half, opened no assist: %s"
              % assist_opens(sb)[opened:])


def s_assist_tiled_as_it_opens_not_a_snap(sb_factory):
    """Another script quick-tiling a window as KWin announces it (Window
    Geometry Restore reopening an app into its tile), heard after our
    script: no assist (a restore, not a snap). A Meta+arrow on it later is
    a snap. (The other load order is s_joint_wgr_reopen_into_tile's.)"""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1100, 200, 600, 400)
        sb.load_qml_script("kso-tile-on-open", """
import QtQuick
import org.kde.kwin
Item {
    Component.onCompleted: Workspace.windowAdded.connect(function (w) {
        if (w.caption !== "A") return
        console.info("KSOTILEONOPEN active=" + (Workspace.activeWindow === w))
        Workspace.slotWindowQuickTileLeft()
    })
}
""")
        sb.open_window("A", 0, 0, 0, 0, place=False)
        check(wait_for(lambda: sb.window("A")["tile"] is not None
                       and near(rect(sb.window("A")["geo"]), zone_rect(g, "left"))),
              "setup: the stand-in did not tile A left as it opened (%s; %s)"
              % (sb.window("A")["geo"], [l for l in sb.log_text().splitlines() if "KSOTILEONOPEN" in l]))
        time.sleep(1.0)
        check(not assist_windows(sb) and not assist_opens(sb),
              "A tiled as it opened opened Snap Assist: %s" % assist_opens(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(assist_on(sb, ["left"]) is not None, "Meta+Right on A later opened no assist on the left half")


def s_assist_successive_snaps(sb_factory):
    """Meta+Left then Meta+Up in quick succession (KWin makes that the
    top-left quarter): one assist only, for the last snap, on the three
    other quarters."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("C", 260, 200, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        p = sb.pointer
        # Meta held, Left then Up tapped: ~70 ms, well inside the settle wait.
        for pressed, key in ((True, KEY_LEFTMETA), (True, KEY_LEFT), (False, KEY_LEFT), (True, KEY_UP),
                             (False, KEY_UP), (False, KEY_LEFTMETA)):
            p.key(pressed, key)
            time.sleep(0.01)
        zones = ["topRight", "bottomLeft", "bottomRight"]
        aw = assist_on(sb, zones)
        w = sb.window("A")
        check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, "topLeft")),
              "setup: Meta+Left, Meta+Up did not tile A top-left (A at %s)" % w["geo"])
        check(aw is not None, "assist windows %s, expected %s" % (sorted(assist_windows(sb)), zones))
        for z in zones:
            check(near(rect(aw[z]["geo"]), lit_rect(g, z)),
                  "assist window %s at %s, expected %s" % (z, aw[z]["geo"], lit_rect(g, z)))
        time.sleep(0.5)
        opens = assist_opens(sb)
        check(len(opens) == 1 and " kwin topLeft " in opens[0], "expected one assist, for the top-left snap: %s"
              % opens)


def s_assist_other_monitor_windows_not_offered(sb_factory):
    """Two monitors with windows on both: after a snap on the first, the
    assist's windows stay on that monitor and its cards offer only that
    monitor's windows (those on the other are more recently used)."""
    with sb_factory(outputs=2, script_config=ASSIST_ON) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("C", 260, 200, 700, 450)
        sb.open_window("D", g1[0] + 200, 150, 700, 450)
        sb.open_window("E", g1[0] + 260, 200, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        outputs = {c: sb.window(c)["output"] for c in "ABCDE"}
        check(outputs == {"A": "Virtual-0", "B": "Virtual-0", "C": "Virtual-0", "D": "Virtual-1", "E": "Virtual-1"},
              "setup: windows on %s" % outputs)
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g0[0] + g0[2] / 2, 40), "left", "assist-two-monitors")
        check(near(rect(sb.window("A")["geo"]), zone_rect(g0, "left")), "setup: A not snapped left on Virtual-0")
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s, expected right" % sorted(assist_windows(sb)))
        zone_windows = [c for c in assist_left(sb) if c != ASSIST_TITLE + "drag"]
        check(len(zone_windows) == 1, "assist zone windows KWin knows: %s, expected only Virtual-0's right"
              % zone_windows)
        check(aw["right"]["output"] == "Virtual-0" and near(rect(aw["right"]["geo"]), lit_rect(g0, "right")),
              "assist window right on %s at %s, expected Virtual-0's right half %s"
              % (aw["right"]["output"], aw["right"]["geo"], lit_rect(g0, "right")))
        check(any("windows=2 screen=Virtual-0" in line for line in assist_opens(sb)),
              "expected 2 windows offered on Virtual-0: %s" % assist_opens(sb))
        others = {c: rect(sb.window(c)["geo"]) for c in "DE"}
        picked = pick_card(sb, ["B", "C"], [], aw["right"], 2)
        check(near(rect(sb.window(picked)["geo"]), zone_rect(g0, "right")),
              "the first card's window %s at %s, expected Virtual-0's right half" % (picked, sb.window(picked)["geo"]))
        check({c: rect(sb.window(c)["geo"]) for c in "DE"} == others, "a window on Virtual-1 moved")


def s_assist_per_output_desktops(sb_factory):
    """Per-output desktops (Virtual-0 shows desktop 1, Virtual-1 desktop
    2), the pointer on Virtual-0: a snap on Virtual-1 offers only its
    windows on desktop 2 (not one there on desktop 1); switching the other
    monitor's desktop leaves the assist open, its own ends it."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"},
                    script_config=ASSIST_ON) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        sb.settle(0.3)
        check([s["desktop"] for s in sb.screens()] == ["Desktop 1", "Desktop 2"],
              "setup: desktops per screen %s" % [s["desktop"] for s in sb.screens()])
        sb.open_window("C", g1[0] + 200, 150, 700, 450)
        sb.probe("win('C').desktops = [workspace.desktops[0]]; return 1")
        sb.open_window("B", g1[0] + 260, 200, 700, 450)
        sb.open_window("E", 200, 150, 700, 450)
        sb.open_window("A", g1[0] + 300, 250, 700, 450)
        where = {c: (sb.window(c)["output"], sb.window(c)["desktops"]) for c in "ABCE"}
        check(where == {"A": ("Virtual-1", ["Desktop 2"]), "B": ("Virtual-1", ["Desktop 2"]),
                        "C": ("Virtual-1", ["Desktop 1"]), "E": ("Virtual-0", ["Desktop 1"])},
              "setup: windows at %s" % where)
        sb.hover(960, 900)
        st = sb.state()
        check(st["desktop"] == "Desktop 1", "precondition: KWin's current desktop is %s with the pointer on "
              "Virtual-0, expected Desktop 1 (not Virtual-1's)" % st["desktop"])
        check(active_caption(sb) == "A", "setup: A is not the active window")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        w = sb.window("A")
        check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g1, "left")),
              "setup: Meta+Left did not tile A left on Virtual-1 (A at %s)" % w["geo"])
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s, expected right" % sorted(assist_windows(sb)))
        check(near(rect(aw["right"]["geo"]), lit_rect(g1, "right")),
              "assist window right at %s, expected Virtual-1's right half" % aw["right"]["geo"])
        check(any("windows=1 screen=Virtual-1" in line for line in assist_opens(sb)),
              "expected 1 window (B) offered on Virtual-1: %s" % assist_opens(sb))
        # Virtual-0 switches desktop while the pointer is on Virtual-1 (on
        # the pointer's monitor, KWin hands the focus to that desktop).
        sb.hover(g1[0] + 300, 900)
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[0]); return 1")
        sb.settle(0.5)
        check(active_caption(sb) == "A", "setup: switching Virtual-0's desktop activated %s" % active_caption(sb))
        check(set(assist_windows(sb)) == {"right"}, "the assist ended when the other monitor switched desktop")
        # Its own monitor switches with the pointer on the other: KWin moves
        # no focus (it does only on the pointer's monitor), A stays active.
        sb.hover(960, 900)
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[0], workspace.screens[1]); return 1")
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its monitor switched desktop")
        check(active_caption(sb) == "A", "setup: the switch moved the focus to %s" % active_caption(sb))
        check(rect(sb.window("C")["geo"]) == (g1[0] + 200, 150, 700, 450) and sb.window("B")["tile"] is None,
              "something was placed: B %s, C %s" % (sb.window("B")["geo"], sb.window("C")["geo"]))


def s_assist_per_output_desktops_pick(sb_factory):
    """Per-output desktops: the card offered after a snap on Virtual-1
    (desktop 2) is its window on desktop 2, and a click tiles it there."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"},
                    script_config=ASSIST_ON) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        sb.settle(0.3)
        sb.open_window("B", g1[0] + 260, 200, 700, 450)
        sb.open_window("C", g1[0] + 200, 150, 700, 450)
        sb.probe("win('C').desktops = [workspace.desktops[0]]; return 1")
        sb.open_window("A", g1[0] + 300, 250, 700, 450)
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g1[0] + g1[2] / 2, 40), "left", "assist-pod")
        check(near(rect(sb.window("A")["geo"]), zone_rect(g1, "left")), "setup: A not snapped left on Virtual-1")
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s, expected right" % sorted(assist_windows(sb)))
        click(sb, *assist_card_centre(aw["right"], 1, 0))
        b = sb.window("B")
        check(near(rect(b["geo"]), zone_rect(g1, "right")) and b["desktops"] == ["Desktop 2"],
              "B at %s on %s, expected Virtual-1's right half on Desktop 2" % (b["geo"], b["desktops"]))
        check(sb.window("C")["tile"] is None, "C (desktop 1) was placed")
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")


def s_assist_other_monitor_retile_keeps(sb_factory):
    """Per-output desktops: W, on all desktops, is quick-tiled on
    Virtual-1's desktop 2. While an assist is open on Virtual-0, Virtual-1
    switches to desktop 2 and KWin puts W back in its tile there. That is
    no snap, so the assist on Virtual-0 stays open, nothing is placed and A
    stays active."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"},
                    script_config=ASSIST_ON) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        sb.settle(0.3)
        sb.open_window("W", g1[0] + 300, 250, 700, 450)
        sb.probe("win('W').onAllDesktops = true; return 1")
        sb.probe("workspace.activeWindow = win('W'); workspace.slotWindowQuickTileLeft(); return 1")
        sb.settle(0.5)
        check(near(rect(sb.window("W")["geo"]), zone_rect(g1, "left")), "setup: W not tiled left on Virtual-1 (%s)"
              % sb.window("W")["geo"])
        # Virtual-1 to desktop 1 with the pointer on Virtual-0: KWin untiles W there, moves no focus.
        sb.hover(960, 900)
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[0], workspace.screens[1]); return 1")
        sb.settle(0.5)
        check(sb.window("W")["tile"] is None, "setup: KWin did not untile W on Virtual-1's desktop 1")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g0, "left")), "setup: Meta+Left did not tile A left")
        check(assist_on(sb, ["right"]) is not None, "setup: assist windows %s on Virtual-0, expected right"
              % sorted(assist_windows(sb)))
        opened = len(assist_opens(sb))
        before = rect(sb.window("B")["geo"])
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        w = wait_for(lambda: (lambda x: x if x["tile"] is not None else None)(sb.window("W")))
        check(w is not None and near(rect(w["geo"]), zone_rect(g1, "left")),
              "setup: KWin did not put W back in its tile on desktop 2 (%s)" % sb.window("W"))
        check(active_caption(sb) == "A", "setup: Virtual-1's switch moved the focus to %s" % active_caption(sb))
        time.sleep(0.8)
        ends = [line for line in sb.log_text().splitlines() if "[kde-snap-overlay] assist end" in line]
        check(set(assist_windows(sb)) == {"right"}, "the assist on Virtual-0 ended when Virtual-1 re-tiled W: %s"
              % ends)
        check(len(assist_opens(sb)) == opened, "an assist opened for the re-tile: %s" % assist_opens(sb)[opened:])
        check(rect(sb.window("B")["geo"]) == before, "B moved")


def _tiled_top_right(sb):
    """One monitor; P quick-tiled top-right while the setting is still
    off, then Snap Assist turned on; B and C behind the lower right
    quarter and the left half, A on top."""
    sb.open_window("B", 1000, 600, 800, 400)
    sb.open_window("C", 100, 600, 700, 400)
    sb.open_window("P", 1000, 60, 800, 400)
    sb.probe("workspace.activeWindow = win('P'); workspace.slotWindowQuickTileTopRight(); return 1")
    sb.settle(0.3)
    g = screen_of(sb, "Virtual-0")
    check(near(rect(sb.window("P")["geo"]), zone_rect(g, "topRight")), "setup: P not tiled top-right (%s)"
          % sb.window("P")["geo"])
    sb.set_script_config(snapAssist="true")
    sb.reconfigure()
    sb.open_window("A", 300, 250, 500, 350)


def _snap_left_beside_p(sb):
    """Meta+Left on A (active): the right half's free quarter, bottomRight,
    lights (P holds topRight). Returns the assist windows."""
    g = screen_of(sb, "Virtual-0")
    check(active_caption(sb) == "A", "setup: A is not the active window (%s)" % active_caption(sb))
    sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
    check(near(rect(sb.window("A")["geo"]), zone_rect(g, "left")), "setup: Meta+Left did not tile A left")
    aw = assist_on(sb, ["bottomRight"])
    check(aw is not None, "assist windows %s, expected bottomRight" % sorted(assist_windows(sb)))
    return aw


def s_assist_ffm_cross_to_cards(sb_factory):
    """Focus follows mouse, quadrants: the pointer crossing an empty zone
    (a window behind it) to the cards keeps the assist open and activates
    nothing; a card's window placed under the pointer may take the focus
    without ending the assist; the next zone's card then fills it."""
    caps = ["B", "C", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON, windows_config={"FocusPolicy": "FocusFollowsMouse"}) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1000, 60, 860, 420)
        sb.open_window("C", 1000, 600, 800, 400)
        sb.open_window("A", 300, 100, 500, 350)
        sb.hover(550, 300, ms=600)
        check(active_caption(sb) == "A", "setup: focus follows mouse did not activate A under the pointer")
        p = sb.pointer
        for pressed, key in ((True, KEY_LEFTMETA), (True, KEY_LEFT), (False, KEY_LEFT), (True, KEY_UP),
                             (False, KEY_UP), (False, KEY_LEFTMETA)):
            p.key(pressed, key)
            time.sleep(0.01)
        zones = ["topRight", "bottomLeft", "bottomRight"]
        aw = assist_on(sb, zones)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "topLeft")), "setup: A not tiled top-left")
        check(aw is not None, "assist windows %s, expected %s" % (sorted(assist_windows(sb)), zones))
        card = assist_card_centre(aw["topRight"], 2, 0)
        check(contains(rect(sb.window("B")["geo"]), *card), "setup: B is not behind the cards")
        sb.hover(*card, ms=800, steps=12)
        check(set(assist_windows(sb)) == set(zones), "crossing the empty zone to the cards ended the assist")
        check(active_caption(sb) == "A", "crossing the empty zone activated %s" % active_caption(sb))
        first = offered(sb, caps, ["A"])[0]
        click(sb, *card)
        check(near(rect(sb.window(first)["geo"]), zone_rect(g, "topRight")),
              "%s at %s, expected topRight" % (first, sb.window(first)["geo"]))
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "assist windows %s after the first pick (active %s)" % (sorted(assist_windows(sb)), active_caption(sb)))
        # The pointer moves on inside the window just placed under it.
        sb.hover(card[0] + 60, card[1] + 60, ms=800)
        check(active_caption(sb) == first, "setup: focus follows mouse did not hand %s the focus (active %s)"
              % (first, active_caption(sb)))
        check(set(assist_windows(sb)) == {"bottomLeft", "bottomRight"},
              "the placed window taking the focus ended the assist (assist windows %s)" % sorted(assist_windows(sb)))
        aw = assist_windows(sb)
        card = assist_card_centre(aw["bottomLeft"], 1, 0)
        sb.hover(*card, ms=600, steps=12)
        click(sb, *card)
        second = [c for c in ("B", "C") if c != first][0]
        check(near(rect(sb.window(second)["geo"]), zone_rect(g, "bottomLeft")),
              "%s at %s, expected bottomLeft" % (second, sb.window(second)["geo"]))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open with nothing left to offer")
        check(active_caption(sb) == second, "active %s, expected the last placed %s" % (active_caption(sb), second))


def _ffm_beside_p(sb):
    """Focus follows mouse, _tiled_top_right: the pointer rests over B (under
    the bottom-right quarter), A gets the focus and Meta+Left snaps it left;
    the assist opening under the resting pointer activates nothing."""
    point = (1440, 810)
    check(contains(rect(sb.window("B")["geo"]), *point), "setup: B is not under the resting point")
    sb.hover(*point, ms=600)
    sb.probe("workspace.activeWindow = win('A'); return 1")
    sb.settle(0.2)
    _snap_left_beside_p(sb)
    time.sleep(0.8)
    check(set(assist_windows(sb)) == {"bottomRight"} and active_caption(sb) == "A",
          "the assist mapping under the pointer: assist windows %s, active %s"
          % (sorted(assist_windows(sb)), active_caption(sb)))


def s_assist_ffm_hover_other_windows(sb_factory):
    """Focus follows mouse: the pointer resting on other windows on its way
    to the cards gives them the focus and keeps the assist open (KWin
    focuses the window under the pointer without raising it): P (tiled
    top-right), then the snapped A, which was on top all along; a card
    picked then fills the last zone, and the assist completes."""
    with sb_factory(outputs=1, windows_config={"FocusPolicy": "FocusFollowsMouse"}) as sb:
        _tiled_top_right(sb)
        g = screen_of(sb, "Virtual-0")
        _ffm_beside_p(sb)
        since = len(sb.log_text())
        sb.hover(1440, 270, ms=800, steps=12)
        check(active_caption(sb) == "P", "setup: focus follows mouse did not activate P (active %s)"
              % active_caption(sb))
        check(set(assist_windows(sb)) == {"bottomRight"}, "the pointer resting on P ended the assist: %s"
              % assist_lines(sb, since))
        sb.hover(480, 540, ms=800, steps=12)
        check(active_caption(sb) == "A", "setup: focus follows mouse did not activate A again (active %s)"
              % active_caption(sb))
        check(set(assist_windows(sb)) == {"bottomRight"}, "the pointer resting on the snapped A ended the assist: %s"
              % assist_lines(sb, since))
        first = offered(sb, ["B", "C"], [])[0]
        card = assist_card_centre(assist_windows(sb)["bottomRight"], 2, 0)
        sb.hover(*card, ms=300, steps=12)
        click(sb, *card)
        check(near(rect(sb.window(first)["geo"]), zone_rect(g, "bottomRight")),
              "%s at %s, expected bottomRight" % (first, sb.window(first)["geo"]))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open with every zone filled")
        check([line for line in assist_lines(sb, since) if line.startswith("end")] == ["end done"],
              "the assist ended %s, expected once, done" % assist_lines(sb, since))


def s_assist_ffm_hover_dialog(sb_factory):
    """Focus follows mouse: the snapped A has a non-modal dialog, which KWin
    keeps above it; the pointer resting on the dialog, on P, then on A again
    gives each the focus and keeps the assist open (nothing is raised)."""
    with sb_factory(outputs=1, windows_config={"FocusPolicy": "FocusFollowsMouse"}) as sb:
        _tiled_top_right(sb)
        sb.open_window("D", 300, 250, 500, 350, dialog=True)
        dialog = "D dialog"
        check(sb.window(dialog) is not None, "setup: D's dialog did not open")
        sb.probe("workspace.activeWindow = win('D'); return 1")
        sb.settle(0.2)
        check(active_caption(sb) == "D", "setup: D does not have the focus (active %s)" % active_caption(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        g = screen_of(sb, "Virtual-0")
        check(near(rect(sb.window("D")["geo"]), zone_rect(g, "left")), "setup: Meta+Left did not tile D left")
        check(assist_on(sb, ["bottomRight"]) is not None, "setup: assist windows %s, expected bottomRight"
              % sorted(assist_windows(sb)))
        order = [w["caption"] for w in sb.state()["windows"] if not w["caption"].startswith(ASSIST_TITLE)]
        check(order[-1] == dialog and order[-2] == "D", "setup: D's dialog not on top, over D: %s" % order)
        # Inside D's half, clear of the lit zone's windows (they would take the pointer).
        sb.probe("win(%s).frameGeometry = {x: 200, y: 300, width: 300, height: 200}; return 1" % json.dumps(dialog))
        sb.settle(0.3)
        d = rect(sb.window(dialog)["geo"])
        check(contains(zone_rect(g, "left"), d[0] + d[2] / 2, d[1] + d[3] / 2),
              "setup: D's dialog at %s, not over D's half" % (d,))
        since = len(sb.log_text())
        for caption, point in ((dialog, (d[0] + d[2] / 2, d[1] + d[3] / 2)), ("P", (1440, 270)),
                               ("D", (100, 900))):
            check(contains(rect(sb.window(caption)["geo"]), *point), "setup: %s is not under %s" % (caption, point))
            sb.hover(*point, ms=800, steps=12)
            check(active_caption(sb) == caption, "setup: focus follows mouse did not activate %s (active %s)"
                  % (caption, active_caption(sb)))
            check(set(assist_windows(sb)) == {"bottomRight"}, "the pointer resting on %s ended the assist: %s"
                  % (caption, assist_lines(sb, since)))


def s_assist_ffm_click_other_window_ends(sb_factory):
    """Focus follows mouse: the pointer resting on another window outside
    the empty zones (P, tiled top-right) gives it the focus and keeps the
    assist open; a click on P then raises it (KWin's clickRaise) and ends
    the assist, with nothing placed."""
    with sb_factory(outputs=1, windows_config={"FocusPolicy": "FocusFollowsMouse"}) as sb:
        _tiled_top_right(sb)
        before = {c: rect(sb.window(c)["geo"]) for c in "BC"}
        _ffm_beside_p(sb)
        since = len(sb.log_text())
        sb.hover(1440, 270, ms=800, steps=12)
        check(active_caption(sb) == "P", "setup: focus follows mouse did not activate P (active %s)"
              % active_caption(sb))
        check(set(assist_windows(sb)) == {"bottomRight"}, "the pointer resting on P ended the assist: %s"
              % assist_lines(sb, since))
        check(stacking(sb, ["A", "P"])[-1] == "A", "setup: P was raised by the focus alone")
        click(sb, 1440, 270)
        check(stacking(sb, ["A", "P"])[-1] == "P", "setup: the click on P did not raise it")
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after a click on P")
        check(assist_lines(sb, since) == ["end focus"], "assist lines %s, expected one end, focus"
              % assist_lines(sb, since))
        check(active_caption(sb) == "P", "P lost the focus (active %s)" % active_caption(sb))
        check({c: rect(sb.window(c)["geo"]) for c in "BC"} == before, "a window was placed")


def s_assist_ffm_click_snapped_after_pick(sb_factory):
    """Focus follows mouse with a long focus delay, quadrants: a card picked
    raises its window over the snapped A, which keeps the focus (the pointer
    leaves the placed window before the delay runs out); a click on A then
    raises A again (KWin's clickRaise) and ends the assist, though A was on
    top, with the focus, when the assist opened."""
    caps = ["B", "C", "A"]
    windows = {"FocusPolicy": "FocusFollowsMouse", "DelayFocusInterval": "3000"}
    with sb_factory(outputs=1, script_config=ASSIST_ON, windows_config=windows) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1000, 60, 860, 420)
        sb.open_window("C", 1000, 600, 800, 400)
        sb.open_window("A", 300, 100, 500, 350)
        sb.hover(550, 300, ms=300)
        check(active_caption(sb) == "A", "setup: A, opened last, does not have the focus")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        sb.shortcut(KEY_LEFTMETA, KEY_UP)
        zones = ["topRight", "bottomLeft", "bottomRight"]
        aw = assist_on(sb, zones)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "topLeft")), "setup: A not tiled top-left")
        check(aw is not None, "assist windows %s, expected %s" % (sorted(assist_windows(sb)), zones))
        first = offered(sb, caps, ["A"])[0]
        card = assist_card_centre(aw["topRight"], 2, 0)
        sb.hover(*card, ms=100, steps=3)
        click(sb, *card)
        check(near(rect(sb.window(first)["geo"]), zone_rect(g, "topRight")),
              "setup: %s at %s, expected topRight" % (first, sb.window(first)["geo"]))
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "setup: assist windows %s after the pick" % sorted(assist_windows(sb)))
        check(active_caption(sb) == "A" and stacking(sb, caps)[-1] == first,
              "setup: expected A focused under the placed %s (active %s, stacking %s)"
              % (first, active_caption(sb), stacking(sb, caps)))
        since = len(sb.log_text())
        sb.hover(480, 270, ms=50, steps=3)
        click(sb, 480, 270)
        check(stacking(sb, caps)[-1] == "A", "setup: the click on A did not raise it (stacking %s)"
              % stacking(sb, caps))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after a click raised A")
        check(assist_lines(sb, since) == ["end focus"], "assist lines %s, expected one end, focus"
              % assist_lines(sb, since))
        check(active_caption(sb) == "A", "A lost the focus (active %s)" % active_caption(sb))


def s_assist_ffm_quick_click_ends(sb_factory):
    """Focus follows mouse with a long focus delay: a click on another
    window (P) before the pointer resting there gives it the focus ends the
    assist (KWin focuses it on the press and raises it on the release, by
    default), with nothing placed."""
    windows = {"FocusPolicy": "FocusFollowsMouse", "DelayFocusInterval": "3000"}
    with sb_factory(outputs=1, windows_config=windows) as sb:
        _tiled_top_right(sb)
        before = {c: rect(sb.window(c)["geo"]) for c in "BC"}
        _ffm_beside_p(sb)
        since = len(sb.log_text())
        sb.hover(1440, 270, ms=100, steps=6)
        check(active_caption(sb) == "A" and set(assist_windows(sb)) == {"bottomRight"},
              "setup: before the click, active %s, assist windows %s (expected A, the assist open)"
              % (active_caption(sb), sorted(assist_windows(sb))))
        click(sb, 1440, 270)
        check(active_caption(sb) == "P", "the click on P did not activate it (active %s)" % active_caption(sb))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after a click on P")
        check(assist_lines(sb, since) == ["end focus"], "assist lines %s, expected one end, focus"
              % assist_lines(sb, since))
        check({c: rect(sb.window(c)["geo"]) for c in "BC"} == before, "a window was placed")


def s_assist_ffm_autoraise_ends(sb_factory):
    """Focus follows mouse with KWin's autoraise: the pointer resting on
    another window (P) raises it (after 150 ms) and then gives it the focus
    (after 600 ms), which ends the assist as a click would, with nothing
    placed: a window on top of its layer as it gets the focus, not on top
    when the focus last moved."""
    windows = {"FocusPolicy": "FocusFollowsMouse", "AutoRaise": "true", "AutoRaiseInterval": "150",
               "DelayFocusInterval": "600"}
    with sb_factory(outputs=1, windows_config=windows) as sb:
        _tiled_top_right(sb)
        before = {c: rect(sb.window(c)["geo"]) for c in "BC"}
        _ffm_beside_p(sb)
        since = len(sb.log_text())
        sb.hover(1440, 270, ms=1200, steps=12)
        check(active_caption(sb) == "P" and stacking(sb, ["A", "P"])[-1] == "P",
              "setup: autoraise did not activate and raise P (active %s, stacking %s)"
              % (active_caption(sb), stacking(sb, ["A", "P"])))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after P was raised")
        check(assist_lines(sb, since) == ["end focus"], "assist lines %s, expected one end, focus"
              % assist_lines(sb, since))
        check({c: rect(sb.window(c)["geo"]) for c in "BC"} == before, "a window was placed")


def s_assist_click_other_window_works(sb_factory):
    """Click to focus: a click on a visible part of another window outside
    the empty zones (P, tiled top-right) reaches it at once: P is active
    and the assist is gone, with nothing placed."""
    with sb_factory(outputs=1) as sb:
        _tiled_top_right(sb)
        before = {c: rect(sb.window(c)["geo"]) for c in "BC"}
        _snap_left_beside_p(sb)
        click(sb, 1440, 270)
        check(active_caption(sb) == "P", "the click on P did not activate it (active %s)" % active_caption(sb))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after a click on P")
        check({c: rect(sb.window(c)["geo"]) for c in "BC"} == before, "a window was placed")


def s_assist_desktop_switch_ends(sb_factory):
    """A desktop switch ends the assist, with nothing placed. The snapped
    window is on all desktops: KWin keeps it active, untiles it on the
    switch and puts it back in its tile on the way back, which is no snap,
    so switching back opens no assist."""
    with sb_factory(outputs=1, desktops=2, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("C", 260, 200, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.probe("win('A').onAllDesktops = true; return 1")
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g[0] + g[2] / 2, 40), "left", "assist-desktop")
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "left")), "setup: A not snapped left")
        check(assist_on(sb, ["right"]) is not None, "setup: assist windows %s, expected right"
              % sorted(assist_windows(sb)))
        before = {c: rect(sb.window(c)["geo"]) for c in "BC"}
        opened = len(assist_opens(sb))
        sb.probe("workspace.currentDesktop = workspace.desktops[1]; return 1")
        check(wait_for(lambda: not assist_left(sb)), "the assist stayed open after a desktop switch")
        check(active_caption(sb) == "A", "setup: the switch moved the focus to %s" % active_caption(sb))
        sb.probe("workspace.currentDesktop = workspace.desktops[0]; return 1")
        a = wait_for(lambda: (lambda w: w if w["tile"] is not None else None)(sb.window("A")))
        check(a is not None and near(rect(a["geo"]), zone_rect(g, "left")),
              "setup: KWin did not put A back in its tile on desktop 1 (%s)" % sb.window("A"))
        time.sleep(0.8)
        check(not assist_windows(sb) and len(assist_opens(sb)) == opened,
              "switching back opened an assist: %s" % assist_opens(sb)[opened:])
        check({c: rect(sb.window(c)["geo"]) for c in "BC"} == before, "a window was placed")


def s_assist_dim_inactive(sb_factory):
    """With KWin's Dim Inactive effect on, the lit empty zone reads exactly
    as the zone overlay, undimmed. The effect dims every window that is not
    the active one unless KWin counts it as a popup; the assist's windows
    must be (Qt.ToolTip, as the edge highlight's), without a popup grab:
    the card click still lands."""
    dim = {"diminactiveEnabled": "true"}
    with sb_factory(outputs=1, script_config=ASSIST_ON, plugins=dim) as sb:
        check(sb.qdbus("org.kde.KWin", "/Effects", "org.kde.kwin.Effects.isEffectLoaded", "diminactive") == "true",
              "precondition: KWin did not load the diminactive effect")
        geos = {"B": (40, 100, 600, 400), "C": (80, 500, 600, 400)}
        g, aw = open_assist(sb, ["B", "C"], "A", "left", ["right"], geos=geos)
        # Low in the right half: below the cards, clear of every window
        # and of the border; zone_fill reads the overlay at the same point.
        probe = (g[0] + g[2] * 0.85, g[1] + g[3] * 0.75)
        check(contains(rect(aw["right"]["geo"]), *probe), "setup: the probe point is outside the lit zone")
        check(not any(contains(rect(sb.window(c)["geo"]), *probe) for c in "ABC"),
              "setup: a window lies under the probe point")
        check(active_caption(sb) == "A", "setup: A is not the active window")
        time.sleep(0.4)  # past any fade-in
        seen = rgba_at(sb.capture(), *probe)
        shot(sb, "assist-dim-inactive")
        picked = pick_card(sb, ["A", "B", "C"], ["A"], aw["right"], 2)
        check(near(rect(sb.window(picked)["geo"]), zone_rect(g, "right")),
              "the card click did not place %s (at %s)" % (picked, sb.window(picked)["geo"]))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
        # The reference: the zone overlay over the same, now empty, half,
        # dragging the window left over (A minimized too: it covers that
        # window's titlebar).
        sb.probe("win(%s).minimized = true; win('A').minimized = true; return 1" % json.dumps(picked))
        fill = zone_fill(sb, [c for c in "BC" if c != picked][0], g)
        check(fill[3] > 0, "setup: no zone overlay fill read (%s)" % (fill,))
        check(same_colour(seen, fill), "with Dim Inactive the lit zone reads %s, the zone overlay %s" % (seen, fill))


def assist_desktops(sb):
    """Every assist window KWin knows (shown or not, the idle 1x1 copy too),
    by the end of its title: (the desktops it is on, ['*'] for all, its
    output)."""
    return {w["caption"][len(ASSIST_TITLE):]: (w["desktops"], w["output"]) for w in sb.state()["windows"]
            if w["caption"].startswith(ASSIST_TITLE)}


def s_assist_windows_on_assist_desktop_only(sb_factory):
    """The assist's windows (the lit zones and the drag copy, idle and in
    the middle of a card drag) are on the assist's desktop only, here
    desktop 2 of 2, not on all desktops as KWin puts its internal windows.
    Overview draws every window on a desktop in that desktop's thumbnail, so
    on all desktops the assist showed on every desktop there."""
    with sb_factory(outputs=1, desktops=2, script_config=ASSIST_ON) as sb:
        sb.probe("workspace.currentDesktop = workspace.desktops[1]; return 1")
        sb.settle(0.3)
        check(sb.state()["desktop"] == "Desktop 2", "setup: KWin's current desktop is %s" % sb.state()["desktop"])
        zones = ["topRight", "bottomLeft", "bottomRight"]
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", zones)
        where = {c: sb.window(c)["desktops"] for c in "ABCD"}
        check(all(d == ["Desktop 2"] for d in where.values()), "setup: windows on %s" % where)
        want = {z: (["Desktop 2"], "Virtual-0") for z in zones + ["drag"]}
        got = assist_desktops(sb)
        check(got == want, "assist windows on %s, expected each on Desktop 2 only" % got)
        # In the middle of a card drag: the copy shows the card, still on
        # desktop 2 only. Dropped over A (no lit zone there), nothing goes.
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        during = assist_windows(sb)
        mid = assist_desktops(sb)
        sb.hover(*centre(sb.window("A")), ms=200)
        sb.release()
        check("drag" in during and contains(rect(during["drag"]["geo"]), *target),
              "setup: no drag copy under the cursor %s (assist windows %s)" % (target, sorted(during)))
        check(mid == want, "mid drag, assist windows on %s, expected each on Desktop 2 only" % mid)
        check(set(assist_windows(sb)) == set(zones), "setup: assist windows %s after a drop over A"
              % sorted(assist_windows(sb)))
        warnings = script_warnings(sb)
        check(not warnings, "Qt warnings: %s" % warnings)


def s_assist_windows_on_assist_desktop_only_per_output(sb_factory):
    """Per-output desktops (Virtual-0 shows desktop 1, Virtual-1 desktop
    2), the pointer on Virtual-0, so KWin's current desktop is desktop 1: the
    windows of an assist opened on Virtual-1 are on desktop 2 only, on
    Virtual-1, and drawn there (a window on a desktop its output does not
    show is not drawn). The copy following a card dragged onto Virtual-0
    goes on desktop 1 meanwhile, so it stays drawn under the cursor."""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"},
                    script_config=ASSIST_ON) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        sb.settle(0.3)
        check([s["desktop"] for s in sb.screens()] == ["Desktop 1", "Desktop 2"],
              "setup: desktops per screen %s" % [s["desktop"] for s in sb.screens()])
        sb.open_window("B", g1[0] + 260, 200, 700, 450)
        sb.open_window("E", 200, 150, 700, 450)
        sb.open_window("A", g1[0] + 300, 250, 700, 450)
        where = {c: (sb.window(c)["output"], sb.window(c)["desktops"]) for c in "ABE"}
        check(where == {"A": ("Virtual-1", ["Desktop 2"]), "B": ("Virtual-1", ["Desktop 2"]),
                        "E": ("Virtual-0", ["Desktop 1"])}, "setup: windows at %s" % where)
        sb.hover(960, 900)
        check(sb.state()["desktop"] == "Desktop 1", "precondition: KWin's current desktop is %s with the pointer "
              "on Virtual-0, expected Desktop 1" % sb.state()["desktop"])
        check(active_caption(sb) == "A", "setup: A is not the active window")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g1, "left")), "setup: Meta+Left did not tile A left "
              "on Virtual-1 (A at %s)" % sb.window("A")["geo"])
        aw = assist_on(sb, ["right"])
        check(aw is not None, "assist windows %s, expected right" % sorted(assist_windows(sb)))
        want = {z: (["Desktop 2"], "Virtual-1") for z in ["right", "drag"]}
        got = assist_desktops(sb)
        check(got == want, "assist windows on %s, expected each on Desktop 2 only, on Virtual-1" % got)
        # Drawn: low in the lit zone, below the card and clear of B.
        lit = lit_rect(g1, "right")
        probe = (lit[0] + 40, lit[1] + lit[3] - 40)
        check(not any(contains(rect(sb.window(c)["geo"]), *probe) for c in "AB"),
              "setup: a window lies under the probe point %s" % (probe,))
        time.sleep(0.3)
        seen = rgba_at(sb.capture(), *probe)
        check(seen[3] > 0, "the lit zone is not drawn at %s (reads %s)" % (probe, seen))
        # Mid drag on Virtual-1: the copy too. Carried on to Virtual-0, the
        # copy goes on the desktop shown there (desktop 1), so it is still
        # drawn under the cursor (the card's picture of B), as it was on all
        # desktops; back on Virtual-1, on desktop 2 again.
        start = assist_card_centre(aw["right"], 1, 0)
        target = (g1[0] + g1[2] * 0.75, g1[1] + g1[3] * 0.85)
        other = (900, 700)
        check(not contains(rect(sb.window("E")["geo"]), *other), "setup: E lies under %s" % (other,))
        sb.drag([start, target], release=False, hold_ms=300)
        during = assist_windows(sb)
        mid = assist_desktops(sb)
        sb.hover(g1[0] + 300, 700, ms=200)
        sb.hover(*other, ms=400)
        across = assist_desktops(sb)
        seen_across = rgba_at(sb.capture(), *other)
        sb.hover(*centre(sb.window("A")), ms=400)
        back = assist_desktops(sb)
        sb.release()
        check("drag" in during, "setup: no drag copy during the card drag (assist windows %s)" % sorted(during))
        check(mid == want, "mid drag, assist windows on %s, expected each on Desktop 2 only, on Virtual-1" % mid)
        check(across == {"right": (["Desktop 2"], "Virtual-1"), "drag": (["Desktop 1"], "Virtual-0")},
              "with the card dragged onto Virtual-0, assist windows on %s, expected the copy on Desktop 1 there"
              % across)
        check(same_colour(seen_across[:3], WINDOW_FILL) and seen_across[3] == 255,
              "the copy is not drawn under the cursor on Virtual-0: %s reads %s, expected the card's picture %s"
              % (other, seen_across, WINDOW_FILL))
        check(back == want, "dragged back onto Virtual-1, assist windows on %s, expected each on Desktop 2 only"
              % back)
        check(set(assist_windows(sb)) == {"right"} and sb.window("B")["tile"] is None,
              "setup: the drop over A placed B or ended the assist (assist windows %s)" % sorted(assist_windows(sb)))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        warnings = script_warnings(sb)
        check(not warnings, "Qt warnings: %s" % warnings)


def s_assist_minimized_offered_window(sb_factory):
    """An offered window minimized while the assist is open leaves the
    cards at once: the one card left offers the other window, which a click
    places; the minimized one stays minimized and untiled (KWin's
    Tile.manage would tile it hidden, and completing would unminimize it)."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C"], "A", "left", ["right"])
        first, second = offered(sb, ["A", "B", "C"], ["A"])
        sb.probe("win(%s).minimized = true; return 1" % json.dumps(first))
        check(wait_for(lambda: not sb.window(first)["visible"]), "setup: %s did not minimize" % first)
        time.sleep(0.4)
        shot(sb, "assist-minimized")
        # One card now, centred in the zone (two would leave a gap there).
        click(sb, *assist_card_centre(aw["right"], 1, 0))
        check(near(rect(sb.window(second)["geo"]), zone_rect(g, "right")),
              "%s at %s, expected the right half (the minimized %s still offered?)"
              % (second, sb.window(second)["geo"], first))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
        w = sb.window(first)
        check(not w["visible"] and w["tile"] is None, "the minimized %s: visible %s, tile %s"
              % (first, w["visible"], w["tile"]))
        check(active_caption(sb) == second, "active %s, expected the placed %s" % (active_caption(sb), second))


def s_assist_ends_when_snapped_minimized(sb_factory):
    """The snapped window minimized ends the assist (KWin keeps a minimized
    window in its tile, so it would stay open over a hidden window): its
    windows go, nothing is placed or activated by the script. The snapped
    window is not the active one here (a window the assist placed is), so
    KWin's hand-over of the focus does not end it first, as it does when the
    active window is minimized: only its minimizing does."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        picked = pick_card(sb, caps, ["A"], aw["topRight"], 3)
        check(near(rect(sb.window(picked)["geo"]), zone_rect(g, "topRight")),
              "setup: %s not placed top-right (at %s)" % (picked, sb.window(picked)["geo"]))
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "setup: assist windows %s after the pick" % sorted(assist_windows(sb)))
        sb.probe("workspace.activeWindow = win(%s); return 1" % json.dumps(picked))
        check(wait_for(lambda: active_caption(sb) == picked), "setup: %s not active" % picked)
        time.sleep(0.3)
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "setup: activating the placed %s ended the assist: %s" % (picked, sorted(assist_windows(sb))))
        before = {c: rect(sb.window(c)["geo"]) for c in caps if c != "A"}
        since = len(sb.log_text())
        sb.probe("win('A').minimized = true; return 1")
        check(wait_for(lambda: not sb.window("A")["visible"]), "setup: A did not minimize")
        gone = wait_for(lambda: not assist_left(sb), timeout=2.0)
        shot(sb, "assist-snapped-minimized")
        check(gone, "assist windows %s left after the snapped A was minimized" % assist_left(sb))
        time.sleep(0.5)
        lines = assist_lines(sb, since)
        check([line for line in lines if line.startswith(("place ", "end "))] == ["end snapped minimized"],
              "expected the assist to end as 'snapped minimized' and nothing placed: %s" % lines)
        check({c: rect(sb.window(c)["geo"]) for c in before} == before, "windows moved")
        check(not sb.window("A")["visible"], "A was unminimized")
        check(active_caption(sb) == picked, "active %s, expected %s unchanged" % (active_caption(sb), picked))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_ends_when_snapped_moves_desktop(sb_factory):
    """The snapped window sent to another desktop while the assist is open
    on desktop 1 ends it (the window is hidden there, still in its tile),
    with nothing placed or activated. A window the assist placed is the
    active one, so KWin's hand-over of the focus cannot end it first."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, desktops=2, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        picked = pick_card(sb, caps, ["A"], aw["topRight"], 3)
        check(near(rect(sb.window(picked)["geo"]), zone_rect(g, "topRight")),
              "setup: %s not placed top-right (at %s)" % (picked, sb.window(picked)["geo"]))
        sb.probe("workspace.activeWindow = win(%s); return 1" % json.dumps(picked))
        check(wait_for(lambda: active_caption(sb) == picked), "setup: %s not active" % picked)
        time.sleep(0.3)
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "setup: activating the placed %s ended the assist: %s" % (picked, sorted(assist_windows(sb))))
        before = {c: rect(sb.window(c)["geo"]) for c in caps if c != "A"}
        since = len(sb.log_text())
        sb.probe("win('A').desktops = [workspace.desktops[1]]; return 1")
        check(wait_for(lambda: "Desktop 2" in sb.window("A")["desktops"]), "setup: A did not move to desktop 2")
        gone = wait_for(lambda: not assist_left(sb), timeout=2.0)
        shot(sb, "assist-snapped-desktop")
        check(gone, "assist windows %s left after the snapped A moved to desktop 2" % assist_left(sb))
        time.sleep(0.5)
        lines = assist_lines(sb, since)
        check([line for line in lines if line.startswith(("place ", "end "))] == ["end snapped desktop"],
              "expected the assist to end as 'snapped desktop' and nothing placed: %s" % lines)
        check({c: rect(sb.window(c)["geo"]) for c in before} == before, "windows moved")
        check(active_caption(sb) == picked, "active %s, expected %s unchanged" % (active_caption(sb), picked))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def _layered(sb, tiled):
    """One monitor; each (caption, zone) of `tiled` opened and quick-tiled
    in turn (each on top of the ones before) while the setting is still
    off, then Snap Assist turned on and D opened on top, active."""
    g = screen_of(sb, "Virtual-0")
    for i, (caption, zone) in enumerate(tiled):
        sb.open_window(caption, 200 + 60 * i, 150 + 50 * i, 700, 450)
        sb.probe("workspace.activeWindow = win(%s); workspace.slotWindowQuickTile%s(); return 1"
                 % (json.dumps(caption), zone[0].upper() + zone[1:]))
        sb.settle(0.3)
        check(near(rect(sb.window(caption)["geo"]), zone_rect(g, zone)), "setup: %s not tiled %s (%s)"
              % (caption, zone, sb.window(caption)["geo"]))
    sb.set_script_config(snapAssist="true")
    sb.reconfigure()
    sb.open_window("D", 400, 300, 600, 400)
    caps = [c for c, _ in tiled] + ["D"]
    check(stacking(sb, caps) == caps, "setup: stacking %s, expected %s" % (stacking(sb, caps), caps))
    check(active_caption(sb) == "D", "setup: D is not the active window (%s)" % active_caption(sb))
    return g


def _layered_pick(sb, g, zone, picked):
    """The assist open on `zone` alone with one card, `picked`: clicking it
    tiles `picked` there in KWin's tile, ends the assist and activates it."""
    aw = assist_on(sb, [zone])
    check(aw is not None, "assist windows %s, expected %s alone" % (sorted(assist_windows(sb)), zone))
    check(near(rect(aw[zone]["geo"]), lit_rect(g, zone)),
          "assist window %s at %s, expected %s" % (zone, aw[zone]["geo"], lit_rect(g, zone)))
    check(assist_opens(sb) and assist_opens(sb)[-1].split("windows=")[-1].split()[0] == "1",
          "expected one window offered (%s): %s" % (picked, assist_opens(sb)))
    shot(sb, "assist-layered-%s" % zone)
    click(sb, *assist_card_centre(aw[zone], 1, 0))
    w = sb.window(picked)
    check(w["tile"] is not None and near(rect(w["tile"]), zone_rect(g, zone)) and near(rect(w["geo"]), zone_rect(g, zone)),
          "%s at %s (tile %s), expected KWin's %s tile %s" % (picked, w["geo"], w["tile"], zone, zone_rect(g, zone)))
    check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
    check(active_caption(sb) == picked, "active %s, expected the placed %s" % (active_caption(sb), picked))


def s_assist_layered_quarter_over_half(sb_factory):
    """Layered tiling, the owner's case: A left and C right, then D snapped
    top-left over A (Meta+Left, Meta+Up). Only the visible top layer counts:
    the bottom-left quarter, where A shows through, lights with A's card
    (C, on top of its half, is not offered); a click tiles A there, the
    assist ends and A is active."""
    with sb_factory(outputs=1) as sb:
        g = _layered(sb, [("A", "left"), ("C", "right")])
        p = sb.pointer
        for pressed, key in ((True, KEY_LEFTMETA), (True, KEY_LEFT), (False, KEY_LEFT), (True, KEY_UP),
                             (False, KEY_UP), (False, KEY_LEFTMETA)):
            p.key(pressed, key)
            time.sleep(0.01)
        _layered_pick(sb, g, "bottomLeft", "A")
        check(near(rect(sb.window("D")["geo"]), zone_rect(g, "topLeft")) and
              near(rect(sb.window("C")["geo"]), zone_rect(g, "right")),
              "D at %s and C at %s, expected top-left and right" % (sb.window("D")["geo"], sb.window("C")["geo"]))


def s_assist_layered_three_layers(sb_factory):
    """Three layers: A left, B top-left over A, then D snapped right
    (Meta+Right). B covers A, so A's half does not count: the bottom-left
    quarter lights with A's card, B's quarter stays taken."""
    with sb_factory(outputs=1) as sb:
        g = _layered(sb, [("A", "left"), ("B", "topLeft")])
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("D")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile D right (%s)"
              % sb.window("D")["geo"])
        _layered_pick(sb, g, "bottomLeft", "A")


def _under_maximized(sb, tiled):
    """The windows of `tiled` ([(caption, zone)]) quick-tiled, M maximized
    over them and D floating on top; returns the screen geometry."""
    g = screen_of(sb, "Virtual-0")
    for c, z in tiled:
        sb.open_window(c, g[0] + 300, g[1] + 200, 700, 450)
        quick_tile(sb, c, z)
    sb.open_window("M", g[0] + 350, g[1] + 220, 700, 450)
    sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP)
    check(near(rect(sb.window("M")["geo"]), g), "setup: Meta+PgUp did not maximize M (%s)" % sb.window("M")["geo"])
    sb.open_window("D", g[0] + 500, g[1] + 300, 800, 500)
    sb.settle(0.5)
    check(not assist_windows(sb), "setup: an assist is open: %s" % sorted(assist_windows(sb)))
    return g


def s_assist_under_maximized(sb_factory):
    """A left and B right, M maximized over both, then D snapped right by
    the popup, KWin's edge tiling or Meta+Right: A and B are hidden, so the left half
    lights with M's card first; a click tiles M there beside D."""
    for how in ("popup", "edge", "keyboard"):
        with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
            g = _under_maximized(sb, [("A", "left"), ("B", "right")])
            if how == "popup":
                snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "right", "under-maximized")
            elif how == "edge":
                edge = (g[0] + g[2] - 1, g[1] + 540)
                sb.drag([titlebar(sb, "D"), (edge[0] - 400, edge[1]), edge], hold_ms=600)
            else:
                sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
            check(near(rect(sb.window("D")["geo"]), zone_rect(g, "right")), "setup: %s: D not snapped right" % how)
            aw = assist_on(sb, ["left"])
            check(aw is not None, "%s: assist windows %s, expected left" % (how, sorted(assist_windows(sb))))
            offer_is(sb, [("M", []), ("B", []), ("A", [])], how)
            pick_offered(sb, aw["left"], "M")
            check(wait_for(lambda: near(rect(sb.window("M")["geo"]), zone_rect(g, "left"))),
                  "%s: M at %s, expected left" % (how, sb.window("M")["geo"]))
            check(wait_for(lambda: not assist_windows(sb)), "%s: the assist stayed open" % how)
            check(stacking(sb, "ABMD") == ["A", "B", "D", "M"], "%s: stacking %s" % (how, stacking(sb, "ABMD")))


def s_assist_under_fullscreen(sb_factory):
    """A left, B right and F tiled right over B, then fullscreen (KWin keeps
    its tile): D snapped right over F lights the left half, for A is hidden,
    and offers B and A, not F."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        for c, z in (("A", "left"), ("B", "right"), ("F", "right")):
            sb.open_window(c, 300, 200, 700, 450)
            quick_tile(sb, c, z)
        sb.probe("win('F').fullScreen = true; return 1")
        check(wait_for(lambda: near(rect(sb.window("F")["geo"]), g)), "setup: F not fullscreen")
        check(sb.window("F")["tile"] is not None, "KWin took F's tile as it went fullscreen (see uncoveredTiled)")
        sb.open_window("D", 500, 300, 800, 500)
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("D")["geo"]), zone_rect(g, "right")), "setup: D not snapped right")
        aw = assist_on(sb, ["left"])
        check(aw is not None, "assist windows %s, expected left" % sorted(assist_windows(sb)))
        offer_is(sb, [("B", []), ("A", [])], "over a fullscreen window")


def s_assist_under_maximized_quarters(sb_factory):
    """A left and B bottom right, M maximized over both, D dropped top right on
    the quadrants card: the other three quarters light. B put in one leaves
    the rest lit; M, no longer maximized once it is picked, uncovers nothing
    beside them, so the last one is filled too."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = _under_maximized(sb, [("A", "left"), ("B", "bottomRight")])
        snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "topRight", "under-maximized-quarters",
                       layout_index=2)
        zones = ["topLeft", "bottomLeft", "bottomRight"]
        for zone, pick in zip(list(zones), "BMA"):
            aw = assist_on(sb, zones)
            check(aw is not None, "before %s: assist windows %s, expected %s" % (pick, sorted(assist_windows(sb)), zones))
            pick_offered(sb, aw[zone], pick)
            zones.remove(zone)
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
        for c, z in (("D", "topRight"), ("B", "topLeft"), ("M", "bottomLeft"), ("A", "bottomRight")):
            check(near(rect(sb.window(c)["geo"]), zone_rect(g, z)), "%s at %s, expected %s" % (c, sb.window(c)["geo"], z))


def s_assist_card_splits_half(sb_factory):
    """R fills the right half and D is dropped on the left of the "left half
    + right quarters" card: the card's two right quarters light over R, with
    C and R offered. C fills the top one, R (picked last) the bottom one.
    With B on the bottom half, a drop on the card's top right lights its left
    half and bottom right. The first drop on the columns card, and Meta+Left, light nothing."""
    cfg = {"layoutSlot4": "3"}
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = _layered(sb, [("C", "topLeft"), ("R", "right")])
        snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "left", "card-splits-half",
                       layout_index=3, cards=4)
        aw = assist_on(sb, ["topRight", "bottomRight"])
        check(aw is not None, "assist windows %s, expected the two right quarters" % sorted(assist_windows(sb)))
        offer_is(sb, [("R", []), ("C", [])], "over the half")
        pick_offered(sb, aw["topRight"], "C")
        aw = assist_on(sb, ["bottomRight"])
        check(aw is not None, "after the first pick: assist windows %s, expected bottomRight"
              % sorted(assist_windows(sb)))
        offer_is(sb, [("R", [])], "after the first pick")
        pick_offered(sb, aw["bottomRight"], "R")
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
        for c, z in (("D", "left"), ("C", "topRight"), ("R", "bottomRight")):
            check(near(rect(sb.window(c)["geo"]), zone_rect(g, z)), "%s at %s, expected %s"
                  % (c, sb.window(c)["geo"], z))
        warnings = script_warnings(sb)
        check(not warnings, "Qt warnings from the script: %s" % warnings)
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = _layered(sb, [("B", "bottom")])
        snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "topRight", "card-across-half",
                       layout_index=3, cards=4)
        aw = assist_on(sb, ["left", "bottomRight"])
        check(aw is not None, "bottom half filled: assist windows %s, expected left and bottomRight"
              % sorted(assist_windows(sb)))
        offer_is(sb, [("B", [])], "across the half")
        pick_offered(sb, aw["left"], "B")
        check(near(rect(sb.window("B")["geo"]), zone_rect(g, "left")), "B at %s, expected left" % sb.window("B")["geo"])
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open with no window left to offer")
    for how in ("columns", "keyboard"):
        with sb_factory(outputs=1, script_config=cfg) as sb:
            g = _layered(sb, [("C", "topLeft"), ("R", "right")])
            if how == "columns":
                snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "left", "card-keeps-half",
                               layout_index=0, cards=4)
            else:
                quick_tile(sb, "D", "left")
            time.sleep(1)
            check(near(rect(sb.window("D")["geo"]), zone_rect(g, "left")), "%s: D not snapped left" % how)
            check(not assist_opens(sb), "%s: an assist opened: %s" % (how, assist_opens(sb)))


def s_assist_card_over_quarter(sb_factory):
    """Q in the top-right quarter, C floating and used later: D dropped on
    the left of the columns card lights the whole right half, Q's card
    first; picking it enlarges Q to that half and ends the assist. After
    Meta+Left only the empty bottom-right quarter lights, for C."""
    for how in ("columns", "keyboard"):
        with sb_factory(outputs=1) as sb:
            g = screen_of(sb, "Virtual-0")
            sb.open_window("Q", 900, 150, 700, 450)
            quick_tile(sb, "Q", "topRight")
            sb.open_window("C", 700, 720, 500, 300)
            sb.open_window("D", 200, 300, 600, 400)
            sb.set_script_config(snapAssist="true")
            sb.reconfigure()
            if how == "keyboard":
                quick_tile(sb, "D", "left")
                check(assist_on(sb, ["bottomRight"]) is not None, "Meta+Left: assist windows %s, expected bottomRight"
                      % sorted(assist_windows(sb)))
                offer_is(sb, [("C", [])], "Meta+Left")
                continue
            snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "left", "card-over-quarter")
            aw = assist_on(sb, ["right"])
            check(aw is not None, "assist windows %s, expected the right half" % sorted(assist_windows(sb)))
            offer_is(sb, [("Q", []), ("C", [])], "over the quarter")
            pick_offered(sb, aw["right"], "Q")
            check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
            check(near(rect(sb.window("Q")["geo"]), zone_rect(g, "right")), "Q at %s, expected the right half"
                  % sb.window("Q")["geo"])
            check(active_caption(sb) == "Q", "active %s, expected Q" % active_caption(sb))
            warnings = script_warnings(sb)
            check(not warnings, "Qt warnings from the script: %s" % warnings)


def assist_offers(sb):
    """The script's "assist offer" debugLog lines so far (one each time the
    assist opens or is worked out again), each the cards in order as
    [(caption, [badges])]."""
    marker = "[kde-snap-overlay] assist offer "
    out = []
    for line in sb.log_text().splitlines():
        i = line.find(marker)
        if i >= 0:
            out.append([(c, b) for c, b in json.loads(line[i + len(marker):])])
    return out


def offer_is(sb, want, what):
    """Wait until the latest offer is exactly `want` ([(caption, [badges])],
    in card order)."""
    got = wait_for(lambda: (lambda o: o if o and o[-1] == want else None)(assist_offers(sb)))
    check(got is not None, "%s: cards %s, expected %s" % (what, (assist_offers(sb) or [None])[-1], want))


def pick_offered(sb, host, caption):
    """Click the card offering `caption` in the assist window `host`, by the
    latest logged card order."""
    cards = [c for c, _ in assist_offers(sb)[-1]]
    shot(sb, "assist-pick-%s" % caption)
    click(sb, *assist_card_centre(host, len(cards), cards.index(caption)))


QUARTERS_LEFT = ["topRight", "bottomLeft", "bottomRight"]


def _from_elsewhere(sb, g, caption, zone, check_here):
    """The assist open on QUARTERS_LEFT, its cards C (here) then `caption`
    (from elsewhere): clicking `caption`'s card tiles it into `zone` here,
    `check_here(window)` holds, nothing is activated and the cards move on to
    C alone; clicking C ends the assist and activates C."""
    aw = assist_on(sb, QUARTERS_LEFT)
    pick_offered(sb, aw["topRight"], caption)
    w = wait_for(lambda: (lambda x: x if x["tile"] is not None and near(rect(x["geo"]), zone_rect(g, zone))
                          else None)(sb.window(caption)))
    check(w is not None and near(rect(w["tile"]), zone_rect(g, zone)),
          "%s at %s (tile %s), expected KWin's %s tile %s here" % (caption, sb.window(caption)["geo"],
                                                                   sb.window(caption)["tile"], zone, zone_rect(g, zone)))
    check_here(w)
    rest = [z for z in QUARTERS_LEFT if z != zone]
    aw = assist_on(sb, rest)
    check(aw is not None, "after the pick: assist windows %s, expected %s" % (sorted(assist_windows(sb)), rest))
    check(active_caption(sb) == "A", "%s became active before the assist ended" % active_caption(sb))
    offer_is(sb, [("C", [])], "after the pick")
    click(sb, *assist_card_centre(aw[rest[0]], 1, 0))
    check(near(rect(sb.window("C")["geo"]), zone_rect(g, rest[0])), "C at %s, expected %s"
          % (sb.window("C")["geo"], rest[0]))
    check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open with no window left to offer")
    check(active_caption(sb) == "C", "active %s, expected the last placed C" % active_caption(sb))
    warnings = script_warnings(sb)
    check(not warnings, "Qt warnings from the script: %s" % warnings)


def s_assist_scope_all_desktops(sb_factory):
    """"All desktops on this screen": B, on desktop 2, is offered after C
    (here) with a badge naming its desktop. Its card brings it to desktop 1
    and tiles it there, activating nothing until the assist ends."""
    with sb_factory(outputs=1, desktops=2, script_config={**ASSIST_ON, "snapAssistScope": "1"}) as sb:
        sb.open_window("B", 200, 150, 700, 450)
        sb.probe("win('B').desktops = [workspace.desktops[1]]; return 1")
        g, _ = open_assist(sb, ["C"], "A", "topLeft", QUARTERS_LEFT)
        check(sb.window("B")["desktops"] == ["Desktop 2"], "setup: B on %s" % sb.window("B")["desktops"])
        offer_is(sb, [("C", []), ("B", ["Desktop 2"])], "on open")

        def here(b):
            check(b["desktops"] == ["Desktop 1"] and b["visible"], "B on %s, visible %s; expected on Desktop 1, shown"
                  % (b["desktops"], b["visible"]))
        _from_elsewhere(sb, g, "B", "topRight", here)


def s_assist_scope_every_screen(sb_factory):
    """"This desktop on every screen", two monitors with per-output
    desktops (Virtual-0 shows desktop 1, Virtual-1 desktop 2): D, on
    Virtual-1's desktop 2, is offered after C with its screen's name alone (it
    is on the desktop its monitor shows). Its card moves it to desktop 1 and
    this monitor and tiles it there, activating nothing until the end. (On
    one shared desktop Tile.manage alone would move it across monitors;
    another desktop needs the move first.)"""
    with sb_factory(outputs=2, desktops=2, windows_config={"PerOutputVirtualDesktops": "true"},
                    script_config={**ASSIST_ON, "snapAssistScope": "2"}) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[1], workspace.screens[1]); return 1")
        sb.settle(0.3)
        check([s["desktop"] for s in sb.screens()] == ["Desktop 1", "Desktop 2"],
              "setup: desktops per screen %s" % [s["desktop"] for s in sb.screens()])
        sb.open_window("D", g1[0] + 200, 150, 700, 450)
        g, _ = open_assist(sb, ["C"], "A", "topLeft", QUARTERS_LEFT)
        d = sb.window("D")
        check((d["output"], d["desktops"]) == ("Virtual-1", ["Desktop 2"]), "setup: D on %s, %s"
              % (d["output"], d["desktops"]))
        offer_is(sb, [("C", []), ("D", ["Virtual-1"])], "on open")   # the screen's name: virtual outputs report no make or model

        def here(d):
            check((d["output"], d["desktops"]) == ("Virtual-0", ["Desktop 1"]),
                  "D on %s, %s; expected Virtual-0, Desktop 1" % (d["output"], d["desktops"]))
        _from_elsewhere(sb, g, "D", "topRight", here)


def s_assist_include_minimized(sb_factory):
    """"Include minimized windows": the minimized B is offered after C with
    "Minimized". Its card un-minimizes and tiles it, activating nothing
    until the end."""
    with sb_factory(outputs=1, script_config={**ASSIST_ON, "snapAssistMinimized": "true"}) as sb:
        sb.open_window("B", 200, 150, 700, 450)
        sb.probe("win('B').minimized = true; return 1")
        g, _ = open_assist(sb, ["C"], "A", "topLeft", QUARTERS_LEFT)
        check(not sb.window("B")["visible"], "setup: B is not minimized")
        offer_is(sb, [("C", []), ("B", ["Minimized"])], "on open")

        def here(b):
            check(b["visible"], "B is still minimized")
        _from_elsewhere(sb, g, "B", "topRight", here)


def s_assist_defaults_unchanged(sb_factory):
    """With the defaults the assist offers exactly what 3a offered: this
    monitor's windows on its current desktop, most recent first, without
    badges; not B (desktop 2), M (minimized) or D (other monitor), which
    stay as they were."""
    with sb_factory(outputs=2, desktops=2, script_config=ASSIST_ON) as sb:
        g1 = screen_of(sb, "Virtual-1")
        sb.open_window("B", 200, 150, 700, 450)
        sb.probe("win('B').desktops = [workspace.desktops[1]]; return 1")
        sb.open_window("M", 260, 200, 700, 450)
        sb.probe("win('M').minimized = true; return 1")
        sb.open_window("D", g1[0] + 200, 150, 700, 450)
        before = {c: sb.window(c) for c in "BMD"}
        g, aw = open_assist(sb, ["C", "E"], "A", "left", ["right"])
        offer_is(sb, [("E", []), ("C", [])], "on open")
        check(any("windows=2 screen=Virtual-0" in line for line in assist_opens(sb)),
              "expected 2 windows offered on Virtual-0: %s" % assist_opens(sb))
        pick_offered(sb, aw["right"], "E")
        check(near(rect(sb.window("E")["geo"]), zone_rect(g, "right")), "E at %s, expected the right half"
              % sb.window("E")["geo"])
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
        check(active_caption(sb) == "E", "active %s, expected the placed E" % active_caption(sb))
        for c in "BMD":
            w = sb.window(c)
            check((w["output"], w["desktops"], w["visible"], w["geo"], w["tile"]) ==
                  (before[c]["output"], before[c]["desktops"], before[c]["visible"], before[c]["geo"], None),
                  "%s changed: %s, was %s" % (c, w, before[c]))


def s_assist_stale_tile_listing(sb_factory):
    """"All desktops on this screen": W, quick-tiled left on desktop 2, then
    moved to desktop 1 (KWin keeps it listed in desktop 2's left tile:
    setDesktops has no tile code) and tiled top there. Its card after A's
    snap right on desktop 2 brings it back and tiles it into the left half
    there, though Tile.manage returns at once for a window its tile already
    lists, without tiling it (found by tests/kwin/stress.py, seed 5)."""
    with sb_factory(outputs=1, desktops=2, script_config={**ASSIST_ON, "snapAssistScope": "1"}) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 200, 150, 700, 450)
        sb.probe("win('W').desktops = [workspace.desktops[1]]; workspace.currentDesktop = workspace.desktops[1];"
                 " workspace.activeWindow = win('W'); workspace.slotWindowQuickTileLeft(); return 1")
        sb.settle(0.3)
        check(near(rect(sb.window("W")["tile"] or {"x": 0, "y": 0, "w": 0, "h": 0}), zone_rect(g, "left")),
              "setup: W not tiled left on desktop 2 (%s)" % sb.window("W"))
        sb.probe("win('W').desktops = [workspace.desktops[0]]; workspace.currentDesktop = workspace.desktops[0];"
                 " workspace.activeWindow = win('W'); workspace.slotWindowQuickTileTop(); return 1")
        sb.settle(0.3)
        w = sb.window("W")
        check(w["desktops"] == ["Desktop 1"] and near(rect(w["geo"]), zone_rect(g, "top")),
              "setup: W not tiled top on desktop 1 (%s)" % w)
        sb.probe("workspace.currentDesktop = workspace.desktops[1]; return 1")
        sb.settle(0.3)
        sb.open_window("A", 300, 250, 700, 450)
        check(sb.window("A")["desktops"] == ["Desktop 2"], "setup: A on %s" % sb.window("A")["desktops"])
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile A right")
        check(sb.probe("var r = win('A').tile.parent; return r.tiles.some(function (t) {"
                       " return t.windows.indexOf(win('W')) >= 0 && t !== win('W').tile; })")["result"],
              "precondition: desktop 2's quick tiles no longer list W")
        aw = assist_on(sb, ["left"])
        check(aw is not None, "assist windows %s, expected left" % sorted(assist_windows(sb)))
        offer_is(sb, [("W", ["Desktop 1"])], "on open")
        click(sb, *assist_card_centre(aw["left"], 1, 0))
        w = wait_for(lambda: (lambda x: x if x["tile"] is not None and near(rect(x["geo"]), zone_rect(g, "left"))
                              else None)(sb.window("W")))
        w = w or sb.window("W")
        check(w["desktops"] == ["Desktop 2"] and near(rect(w["tile"] or {"x": 0, "y": 0, "w": 0, "h": 0}),
                                                      zone_rect(g, "left"))
              and near(rect(w["geo"]), zone_rect(g, "left")),
              "W on %s at %s (tile %s), expected desktop 2's left tile %s"
              % (w["desktops"], w["geo"], w["tile"], zone_rect(g, "left")))
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after its last zone was filled")
        check(active_caption(sb) == "W", "active %s, expected the placed W" % active_caption(sb))


def s_assist_placed_window_closes(sb_factory):
    """A window the assist placed closing while it is still open lights its
    zone again at once: KWin's tiles drop a closing window (Tile::unmanage)
    before the script hears of it."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        picked = pick_card(sb, caps, ["A"], aw["topRight"], 3)
        check(near(rect(sb.window(picked)["geo"]), zone_rect(g, "topRight")),
              "setup: %s not placed top-right (at %s)" % (picked, sb.window(picked)["geo"]))
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "setup: assist windows %s after the pick" % sorted(assist_windows(sb)))
        sb.probe("win(%s).closeWindow(); return 1" % json.dumps(picked))
        check(wait_for(lambda: sb.window(picked) is None), "setup: %s did not close" % picked)
        aw = assist_on(sb, ["topRight", "bottomLeft", "bottomRight"])
        check(aw is not None, "after the placed %s closed: assist windows %s, expected its zone lit again"
              % (picked, sorted(assist_windows(sb))))
        check(near(rect(aw["topRight"]["geo"]), lit_rect(g, "topRight")),
              "the relit zone at %s, expected %s" % (aw["topRight"]["geo"], lit_rect(g, "topRight")))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        # The relit zone was mapped after the copy: a card dragged over it
        # still shows above it. Dropped over A, so nothing is placed.
        count = len(offered(sb, caps, ["A"]))
        start = assist_card_centre(aw["topRight"], count, 0)
        tr = rect(aw["topRight"]["geo"])
        over = (tr[0] + tr[2] - 120, tr[1] + tr[3] - 90)
        sb.drag([start, (start[0], start[1] + 40), over], release=False, hold_ms=300)
        shot(sb, "assist-drag-relit")
        check("drag" in assist_windows(sb), "no drag from the first of %d cards at %s (is a card for the closed %s"
              " still offered?)" % (count, start, picked))
        check_copy_on_top(sb, over, "over the relit top-right zone")
        sb.hover(*centre(sb.window("A")), ms=200)
        sb.release()
        check(active_caption(sb) == "A", "%s became active after the drag" % active_caption(sb))


def s_assist_thumbnails_freed(sb_factory):
    """After an assist ends (by a click on its empty zone, then by filling
    up), none of its windows is left and the log shows no thumbnail or
    other warning from the script."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C"], "A", "left", ["right"])
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_left(sb)), "assist windows left after a dismissal: %s" % assist_left(sb))
        sb.place("A", 300, 250, 700, 450)
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g[0] + g[2] / 2, 40), "left", "assist-again")
        aw = assist_on(sb, ["right"])
        check(aw is not None, "setup: no second assist (%s)" % sorted(assist_windows(sb)))
        pick_card(sb, ["A", "B", "C"], ["A"], aw["right"], 2)
        check(wait_for(lambda: not assist_left(sb)), "assist windows left after filling up: %s" % assist_left(sb))
        warnings = script_warnings(sb)
        check(not warnings, "warnings in kwin.log: %s" % warnings[:5])



# ---- Snap Assist under timing pressure ----------------------------------------------

def sleep_until(t):
    """Sleep until time.perf_counter() reaches `t`, to about a millisecond."""
    while True:
        left = t - time.perf_counter()
        if left <= 0:
            return
        time.sleep(left - 0.002 if left > 0.004 else 0.0005)


def assist_lines(sb, since):
    """The script's "assist ..." debugLog lines (open, end, place, skipped;
    not the offers, nor the zones logged with each) logged after offset
    `since`, without the prefix."""
    mark = "[kde-snap-overlay] assist "
    return [line[line.find(mark) + len(mark):].strip() for line in sb.log_text()[since:].splitlines()
            if mark in line and mark + "offer" not in line and mark + "zones" not in line]


def chain_snaps(sb, keys, gap_ms):
    """Meta held, tap each arrow of `keys` `gap_ms` apart (press to press);
    returns when each press was sent (perf_counter seconds)."""
    p = sb.pointer
    p.key(True, KEY_LEFTMETA)
    time.sleep(0.03)
    sent = []
    start = time.perf_counter()
    for i, key in enumerate(keys):
        sleep_until(start + i * gap_ms / 1000)
        p.key(True, key)
        sent.append(time.perf_counter())
        time.sleep(0.005)
        p.key(False, key)
    time.sleep(0.02)
    p.key(False, KEY_LEFTMETA)
    return sent


def is_subsequence(part, whole):
    it = iter(whole)
    return all(any(x == y for y in it) for x in part)


CHAIN_GAPS_MS = (20, 80, 140, 160, 200)


def s_assist_snap_chain_timing(sb_factory):
    """Four Meta+arrow snaps of one window (left, right, left, right) 20, 80
    and 140 ms apart, inside the 150 ms settle wait: only the last opens an
    assist. 160 ms apart, just past it: the assist left open is the last
    snap's, and any earlier one that opened closed before the next opened.
    (Whether one did is a race: QML's Timer fires on the animation tick,
    measured 162 to 171 ms after a snap; docs/kwin-notes.md.) 200 ms apart,
    clear of that: each snap opens one, so a settle wait grown too long
    fails here."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        snaps = ["left", "right", "left", "right"]
        for gap in CHAIN_GAPS_MS:
            check(active_caption(sb) == "A", "setup %d ms: A is not the active window" % gap)
            since = len(sb.log_text())
            sent = chain_snaps(sb, [KEY_LEFT, KEY_RIGHT, KEY_LEFT, KEY_RIGHT], gap)
            gaps = [round((b - a) * 1000) for a, b in zip(sent, sent[1:])]
            aw = assist_on(sb, ["left"])
            time.sleep(0.5)
            lines = assist_lines(sb, since)
            w = sb.window("A")
            check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, "right")),
                  "setup %d ms: the chain did not leave A right (at %s, gaps %s)" % (gap, w["geo"], gaps))
            check(aw is not None, "%d ms: assist windows %s after the chain, expected the left zone lit (log %s)"
                  % (gap, sorted(assist_windows(sb)), lines))
            events = [line for line in lines if line.startswith(("open ", "end "))]
            opens = [line.split()[2] for line in events if line.startswith("open ")]
            ends = [line.split()[1] for line in events if line.startswith("end ")]
            if gap < 150:
                check(len(opens) == 1 and events[0].startswith("open kwin right ") and not ends,
                      "%d ms apart (sent %s): expected one assist, for the last snap (right): %s" % (gap, gaps, events))
            else:
                alternate = all(e.startswith("open " if i % 2 == 0 else "end ") for i, e in enumerate(events))
                check(gap < 200 or opens == snaps,
                      "%d ms apart (sent %s): expected an assist for each of the four snaps: %s" % (gap, gaps, events))
                check(events and alternate and events[-1].startswith("open kwin right ")
                      and is_subsequence(opens, snaps) and ends == ["snapped"] * (len(opens) - 1),
                      "%d ms apart (sent %s): expected each assist opened for the snap of its time, closed by the"
                      " next snap, the last one the right snap's: %s" % (gap, gaps, events))
            # Dismissed with a click on the empty left zone, so the next chain starts with none open.
            click(sb, g[0] + 40, g[1] + g[3] - 40)
            check(wait_for(lambda: not assist_left(sb)), "%d ms: the assist stayed after a click on its empty zone"
                  % gap)
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


# (ms after the previous pick, taken): ignored while that placement's
# arrival wait runs, which ends 300 ms after it at the latest.
ARRIVAL_PICKS = ((0, False), (100, False), (290, False), (310, True))


def s_assist_pick_during_arrival(sb_factory):
    """A pick 0, 100 or 290 ms after the previous one is ignored while that
    placement's arrival wait runs; one 310 ms after is taken, since the
    wait ends 300 ms after a placement at the latest. The first window
    placed is a frozen client (SIGSTOP), so it never fills its tile and only
    that bound can end the wait."""
    zones = ["topRight", "bottomLeft", "bottomRight"]
    for delay, taken in ARRIVAL_PICKS:
        with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
            g, aw = open_assist(sb, ["B", "C"], "A", "topLeft", zones)
            frozen = sb.clients[0]
            cards = [c for c, _ in assist_offers(sb)[-1]]
            check(cards == ["C", "B"], "setup %d ms: cards %s, expected C then B" % (delay, cards))
            # A point on C's card both with two cards and with C alone (once
            # B's wait is over): the click lands on C whichever the assist
            # shows then.
            r2 = assist_card_rect(aw["topRight"], 2, 0)
            r1 = assist_card_rect(aw["topRight"], 1, 0)
            x0, y0 = max(r2[0], r1[0]) + 4, max(r2[1], r1[1]) + 4
            x1, y1 = min(r2[0] + r2[2], r1[0] + r1[2]) - 4, min(r2[1] + r2[3], r1[1] + r1[3]) - 4
            check(x0 < x1 and y0 < y1, "setup: C's card at %s with two cards and %s alone do not overlap" % (r2, r1))
            point = ((x0 + x1) / 2, (y0 + y1) / 2)
            start = assist_card_centre(aw["topRight"], 2, 1)
            drop = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
            os.kill(frozen.pid, signal.SIGSTOP)
            try:
                since = len(sb.log_text())
                sb.drag([start, (start[0], start[1] + 200), drop], release=False, hold_ms=300)
                p = sb.pointer
                p.button(False)
                first = time.perf_counter()
                p.move(*point)
                sleep_until(first + delay / 1000)
                # Press and release back to back: a refresh between them
                # would rebuild the cards under the press.
                p.button(True)
                p.button(False)
                second = time.perf_counter()
                time.sleep(1.0)
                lines = assist_lines(sb, since)
                places = [line for line in lines if line.startswith("place ")]
                b, c = sb.window("B"), sb.window("C")
                check(not near(rect(b["geo"]), zone_rect(g, "bottomRight")),
                      "setup %d ms: the frozen B filled its tile (%s)" % (delay, b["geo"]))
                check(places[:1] == ["place bottomRight tiled"],
                      "setup %d ms: B's card dropped on the bottom-right zone placed %s" % (delay, places))
                ms = round((second - first) * 1000)
                in_tile = c["tile"] is not None and near(rect(c["tile"]), zone_rect(g, "topRight"))
                if taken:
                    check(places == ["place bottomRight tiled", "place topRight tiled"] and in_tile,
                          "a pick %d ms after the previous one (sent %d ms) was not taken: %s; C at %s (tile %s)"
                          % (delay, ms, lines, c["geo"], c["tile"]))
                    # Nothing left to offer: done, and the last window placed gets the focus.
                    check(wait_for(lambda: not assist_left(sb)) and active_caption(sb) == "C",
                          "%d ms: expected the assist done and C active: %s, active %s"
                          % (delay, assist_lines(sb, since), active_caption(sb)))
                else:
                    check(len(places) == 1 and not in_tile,
                          "a pick %d ms after the previous one (sent %d ms), inside its arrival wait, was taken: %s"
                          % (delay, ms, lines))
                    aw2 = assist_on(sb, ["topRight", "bottomLeft"])
                    check(aw2 is not None, "%d ms: assist windows %s after B's arrival wait, expected topRight and"
                          " bottomLeft" % (delay, sorted(assist_windows(sb))))
                    offer_is(sb, [("C", [])], "%d ms: after B's arrival wait" % delay)
                    check(active_caption(sb) == "A", "%d ms: %s became active" % (delay, active_caption(sb)))
                check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])
            finally:
                os.kill(frozen.pid, signal.SIGCONT)


# ms after a placement: the click lands in the frame after its arrival wait
# ended (assistArriveTimer fires some 307 ms after the drop here) and the
# cards were rebuilt; both stay 10 ms past the 300 ms bound, so the pick is
# taken whichever side of the timer it falls.
REBUILT_CLICKS = (310, 311)


def s_assist_click_on_rebuilt_cards(sb_factory):
    """A click in the frame after the cards were rebuilt places the window
    of the card under the pointer. With D, C and B offered, B (frozen,
    SIGSTOP) is dropped on the bottom-right zone; its arrival wait ends by
    the timer, the cards are rebuilt as D and C, and a click lands on a
    point that is D's card in both layouts. Each card must be where it
    belongs from the moment it exists: cards stacked where the grid starts
    until it lays them out put the last one, C, under the pointer."""
    caps = ["B", "C", "D"]
    zones = ["topRight", "bottomLeft", "bottomRight"]
    for delay in REBUILT_CLICKS:
        with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
            g, aw = open_assist(sb, caps, "A", "topLeft", zones)
            cards = [c for c, _ in assist_offers(sb)[-1]]
            check(sorted(cards) == caps, "setup %d ms: cards %s, expected B, C and D" % (delay, cards))
            target, other, moved = cards
            frozen = sb.clients[caps.index(moved)]
            r3 = assist_card_rect(aw["topRight"], 3, 0)
            r2 = assist_card_rect(aw["topRight"], 2, 0)
            x0, y0 = max(r3[0], r2[0]) + 4, max(r3[1], r2[1]) + 4
            x1, y1 = min(r3[0] + r3[2], r2[0] + r2[2]) - 4, min(r3[1] + r3[3], r2[1] + r2[3]) - 4
            check(x0 < x1 and y0 < y1, "setup: the first card at %s with three cards and %s with two do not overlap"
                  % (r3, r2))
            point = ((x0 + x1) / 2, (y0 + y1) / 2)
            start = assist_card_centre(aw["topRight"], 3, 2)
            drop = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
            os.kill(frozen.pid, signal.SIGSTOP)
            try:
                since = len(sb.log_text())
                sb.drag([start, (start[0], start[1] + 200), drop], release=False, hold_ms=300)
                p = sb.pointer
                p.button(False)
                first = time.perf_counter()
                p.move(*point)
                sleep_until(first + delay / 1000)
                p.button(True)
                p.button(False)
                ms = round((time.perf_counter() - first) * 1000)
                time.sleep(1.0)
                lines = assist_lines(sb, since)
                places = [line for line in lines if line.startswith("place ")]
                check(places[:1] == ["place bottomRight tiled"],
                      "setup %d ms: %s's card dropped on the bottom-right zone placed %s" % (delay, moved, places))

                def in_top_right(cap):
                    w = sb.window(cap)
                    return w["tile"] is not None and near(rect(w["tile"]), zone_rect(g, "topRight"))

                check(places == ["place bottomRight tiled", "place topRight tiled"] and in_top_right(target),
                      "a click on %s's card %d ms after a placement (sent %d ms) did not place %s: %s; %s in the"
                      " top-right tile: %s" % (target, delay, ms, target, lines, other, in_top_right(other)))
                offer_is(sb, [(other, [])], "%d ms: after %s was placed" % (delay, target))
                check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])
            finally:
                os.kill(frozen.pid, signal.SIGCONT)


def kwin_alive(sb):
    """Whether the sandbox's KWin is still running."""
    return sb.procs[1].poll() is None


def s_assist_offered_closes_during_arrival(sb_factory):
    """An offered window closing while a placement's arrival wait runs
    leaves the cards at once, and KWin survives the end of the wait. The
    placed D is a frozen client, so only the 300 ms bound ends the wait,
    and that end moves the cards to another zone window: a card still
    built for the closed C then crashed KWin (a Repeater building a
    delegate for a destroyed window, docs/kwin-notes.md)."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        order = offered(sb, caps, ["A"])
        check(order == ["D", "C", "B"], "setup: cards %s, expected D, C, B" % order)
        frozen = sb.clients[caps.index("D")]
        since = len(sb.log_text())
        os.kill(frozen.pid, signal.SIGSTOP)
        try:
            sb.pointer.move(*assist_card_centre(aw["topRight"], 3, 0))
            time.sleep(0.1)
            sb.pointer.button(True)
            time.sleep(0.03)
            sb.pointer.button(False)
            # About 50 ms into D's wait (300 ms at most).
            time.sleep(0.05)
            sb.probe("win('C').closeWindow(); return 1")
            time.sleep(0.8)
            lines = assist_lines(sb, since)
            check(lines[:1] == ["place topRight tiled"], "setup: D's card placed %s" % lines)
            # The wait's end works the offer out again (logged), or KWin
            # dies on it (KCrash may hold the process a moment).
            wait_for(lambda: not kwin_alive(sb) or "[kde-snap-overlay] assist offer" in sb.log_text()[since:], 5)
            time.sleep(0.3)
            check(kwin_alive(sb), "KWin died (exit %s) when D's arrival wait ended after the offered C closed in it"
                  % sb.procs[1].poll())
            check(not near(rect(sb.window("D")["geo"]), zone_rect(g, "topRight")),
                  "setup: the frozen D filled its tile, so no arrival wait ran")
            # C closed inside D's wait: its removal is logged before the
            # offer worked out when the wait ended.
            log = sb.log_text()[since:]
            removed = log.find("[kde-snap-overlay] sizes removed")
            check(0 <= removed < log.find("[kde-snap-overlay] assist offer"),
                  "setup: C did not close inside D's arrival wait (log %s)" % assist_lines(sb, since))
        finally:
            os.kill(frozen.pid, signal.SIGCONT)
        time.sleep(0.5)
        check(kwin_alive(sb), "KWin died (exit %s) after D's client was thawed" % sb.procs[1].poll())
        check(sb.window("C") is None, "setup: C did not close")
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "after D's arrival wait: assist windows %s, expected bottomLeft and bottomRight" % sorted(assist_windows(sb)))
        offer_is(sb, [("B", [])], "after the offered C closed and D's wait ended")
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_placed_offered_closes_during_arrival(sb_factory):
    """A placed window that left its zone, and so is offered again, closing
    while another placement's arrival wait runs leaves the cards at once,
    and KWin survives the end of the wait. C is placed top-right, then its
    app maximizes it (KWin untiles it): its zone lights again and C has a
    card while it is still placed. The frozen D is picked into that zone and
    C closes inside D's wait: C's card was kept until the wait ended, and
    the cards moving to another zone window then crashed KWin (a Repeater
    building a delegate for a destroyed window, docs/kwin-notes.md)."""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        pick_offered(sb, aw["topRight"], "C")
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "setup: C not placed (log %s)" % assist_lines(sb, 0))
        sb.probe("win('C').setMaximize(true, true); return 1")
        aw = assist_on(sb, ["topRight", "bottomLeft", "bottomRight"])
        check(aw is not None, "setup: C maximized, its zone not lit again: %s" % sorted(assist_windows(sb)))
        offer_is(sb, [("C", []), ("D", []), ("B", [])], "setup: C maximized")
        frozen = sb.clients[caps.index("D")]
        since = len(sb.log_text())
        os.kill(frozen.pid, signal.SIGSTOP)
        try:
            sb.pointer.move(*assist_card_centre(aw["topRight"], 3, 1))
            time.sleep(0.1)
            sb.pointer.button(True)
            time.sleep(0.03)
            sb.pointer.button(False)
            # About 50 ms into D's wait (300 ms at most).
            time.sleep(0.05)
            sb.probe("win('C').closeWindow(); return 1")
            time.sleep(0.8)
            lines = assist_lines(sb, since)
            check(lines[:1] == ["place topRight tiled"], "setup: D's card placed %s" % lines)
            wait_for(lambda: not kwin_alive(sb) or "[kde-snap-overlay] assist offer" in sb.log_text()[since:], 5)
            time.sleep(0.3)
            check(kwin_alive(sb), "KWin died (exit %s) when D's arrival wait ended after the placed, offered C "
                  "closed in it" % sb.procs[1].poll())
            check(not near(rect(sb.window("D")["geo"]), zone_rect(g, "topRight")),
                  "setup: the frozen D filled its tile, so no arrival wait ran")
            log = sb.log_text()[since:]
            removed = log.find("[kde-snap-overlay] sizes removed")
            check(0 <= removed < log.find("[kde-snap-overlay] assist offer"),
                  "setup: C did not close inside D's arrival wait (log %s)" % assist_lines(sb, since))
        finally:
            os.kill(frozen.pid, signal.SIGCONT)
        time.sleep(0.5)
        check(kwin_alive(sb), "KWin died (exit %s) after D's client was thawed" % sb.procs[1].poll())
        check(sb.window("C") is None, "setup: C did not close")
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None,
              "after D's arrival wait: assist windows %s, expected bottomLeft and bottomRight" % sorted(assist_windows(sb)))
        offer_is(sb, [("B", [])], "after the placed, offered C closed and D's wait ended")
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_next_monitor_slow_client(sb_factory):
    """A snap that sends a window on to the next monitor opens the assist
    there even when the app is slower than the 150 ms settle wait. Meta+Right
    on a window tiled right sends it to the left half of the monitor to the
    right, a scaled one (another size), so KWin moves its output only once
    the client acks the new size; frozen 400 ms, it still showed the old
    monitor when the assist opened, which offered that monitor's windows.
    The monitor is the one the tile tree covers."""
    with sb_factory(outputs=2, script_config=ASSIST_ON) as sb:
        sb.layout(**{"Virtual-1": {"scale": 1.5}})
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        check(g1[2] != g0[2], "setup: Virtual-1 is not another size (%s)" % (g1,))
        sb.open_window("D", g1[0] + 200, g1[1] + 100, 500, 300)
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        check(sb.window("D")["output"] == "Virtual-1" and sb.window("B")["output"] == "Virtual-0",
              "setup: D not on Virtual-1 or B not on Virtual-0")
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g0, "right")), "setup: Meta+Right did not tile A right")
        check(assist_on(sb, ["left"]) is not None, "setup: no assist after the first snap")
        since = len(sb.log_text())
        frozen = sb.clients[2]
        os.kill(frozen.pid, signal.SIGSTOP)
        try:
            sb.shortcut(KEY_LEFTMETA, KEY_RIGHT, settle=0)
            time.sleep(0.4)
            a = sb.window("A")
            check(a["output"] == "Virtual-0", "setup: A's output followed before its client acked (%s)" % a["output"])
        finally:
            os.kill(frozen.pid, signal.SIGCONT)
        a = wait_for(lambda: (lambda w: w if w["output"] == "Virtual-1" else None)(sb.window("A")))
        check(a is not None and near(rect(a["geo"]), zone_rect(g1, "left")),
              "setup: A did not reach Virtual-1's left half (%s)" % sb.window("A"))
        opens = [line for line in assist_lines(sb, since) if line.startswith("open ")]
        check(len(opens) == 1 and "screen=Virtual-1" in opens[0],
              "the snap to Virtual-1 opened %s, expected one assist there" % opens)
        aw = assist_on(sb, ["right"])
        check(aw is not None and near(rect(aw["right"]["geo"]), lit_rect(g1, "right")),
              "assist windows %s, expected Virtual-1's right half lit at %s"
              % ({k: v["geo"] for k, v in assist_windows(sb).items()}, lit_rect(g1, "right")))
        offer_is(sb, [("D", [])], "cards for the snap to Virtual-1")
        check(assist_desktops(sb).get("right", (None, None))[1] == "Virtual-1",
              "the lit zone is on %s" % (assist_desktops(sb).get("right"),))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


BTN_RIGHT = 0x111


def s_assist_follows_split_resize(sb_factory):
    """The lit zone follows a split moved while the assist is open. With A
    on the left half and the right half lit, A is resized wider with
    Meta+right-drag (KWin moves the shared split, Tile::resizeFromGravity):
    the lit zone must cover the new right tile, inset as always, and not
    the 136 px of A it covered before; a card placed then fills that tile.
    The same for the other split: A on the top half (Meta+Up) made taller
    from its bottom edge, the bottom half lit."""
    gap, half = ASSIST_ZONE_GAP, ASSIST_ZONE_GAP // 2
    # (snap key, lit zone, drag start, drag step, A's tile grown along x?)
    for key, zone, (x0, y0), (dx, dy), across in ((KEY_LEFT, "right", (850, 540), (250, 0), True),
                                                   (KEY_UP, "bottom", (960, 480), (0, 250), False)):
        with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
            g = screen_of(sb, "Virtual-0")
            sb.open_window("B", 1000, 300, 700, 450)
            sb.open_window("C", 1100, 400, 700, 450)
            sb.open_window("A", 200, 250, 700, 450)
            sb.shortcut(KEY_LEFTMETA, key)
            aw = assist_on(sb, [zone])
            check(aw is not None, "setup: no assist on the %s half: %s" % (zone, sorted(assist_windows(sb))))
            since = len(sb.log_text())
            p = sb.pointer
            p.move(x0, y0)
            time.sleep(0.1)
            p.key(True, KEY_LEFTMETA)
            time.sleep(0.05)
            p.button(True, BTN_RIGHT)
            time.sleep(0.1)
            for i in range(1, 13):
                p.move(x0 + dx * i / 12, y0 + dy * i / 12)
                time.sleep(0.02)
            time.sleep(0.2)
            p.button(False, BTN_RIGHT)
            time.sleep(0.05)
            p.key(False, KEY_LEFTMETA)
            time.sleep(0.5)
            a = sb.window("A")
            check(a["tile"] is not None and (a["tile"]["w"] > 1050 if across else a["tile"]["h"] > 700),
                  "setup: the resize did not move the %s split (A's tile %s)" % (zone, a["tile"]))
            check(not [line for line in assist_lines(sb, since) if line.startswith("end ")],
                  "setup: the resize ended the assist: %s" % assist_lines(sb, since))
            if across:
                split = a["tile"]["x"] + a["tile"]["w"]
                want = (split + half, g[1] + gap, g[0] + g[2] - gap - (split + half), g[3] - 2 * gap)
                tile = (split, g[1], g[0] + g[2] - split, g[3])
            else:
                split = a["tile"]["y"] + a["tile"]["h"]
                want = (g[0] + gap, split + half, g[2] - 2 * gap, g[1] + g[3] - gap - (split + half))
                tile = (g[0], split, g[2], g[1] + g[3] - split)
            aw = wait_for(lambda: (lambda w: w if zone in w and near(rect(w[zone]["geo"]), want) else None)(
                assist_windows(sb)))
            check(aw is not None, "after the split moved to %d: the lit %s at %s, expected %s"
                  % (split, zone, (assist_windows(sb).get(zone) or {}).get("geo"), want))
            cards = [c for c, _ in assist_offers(sb)[-1]]
            click(sb, *assist_card_centre(aw[zone], len(cards), 0))
            placed = sb.window(cards[0])
            check(placed["tile"] is not None and near(rect(placed["tile"]), tile),
                  "%s placed in %s, expected the %s tile %s" % (cards[0], placed["tile"], zone, tile))
            check(active_caption(sb) in ("A", cards[0]), "%s became active" % active_caption(sb))
            check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


KEEP_B_MAXIMIZED = """[General]
count=1
rules=1

[1]
Description=keep B maximized
title=B
titlematch=1
maximizehoriz=true
maximizehorizrule=2
maximizevert=true
maximizevertrule=2
"""


def s_assist_rule_kept_maximized_refused(sb_factory):
    """A window a rule keeps maximized is refused like any window KWin will
    not tile: Tile::manage lists it and returns true, but Window::requestTile
    keeps the rule's maximize mode and tiles nothing. The assist must not
    report it placed: it drops the listing, takes the card away and stays
    open for the rest; a later snap then finds the right half empty. A
    window KWin maximized (no rule) is still placed: its maximize mode
    changes only when the client acks, after the placement."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("C", 1100, 400, 600, 400)
        sb.open_window("B", 1000, 300, 700, 450)
        (sb.root / "config" / "kwinrulesrc").write_text(KEEP_B_MAXIMIZED)
        sb.reconfigure()
        check(wait_for(lambda: sb.window("B")["geo"]["w"] == g[2]), "setup: the rule did not maximize B (%s)"
              % sb.window("B")["geo"])
        sb.open_window("A", 200, 250, 700, 450)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        aw = assist_on(sb, ["right"])
        check(aw is not None, "setup: no assist on the right half: %s" % sorted(assist_windows(sb)))
        offer_is(sb, [("B", []), ("C", [])], "setup")
        since = len(sb.log_text())
        pick_offered(sb, aw["right"], "B")
        time.sleep(0.5)
        lines = assist_lines(sb, since)
        b = sb.window("B")
        listed = sb.probe("var ts = win('A').tile.parent.tiles; var r = []; for (var i = 0; i < ts.length; i++)"
                          " r = r.concat(ts[i].windows.map(function (w) { return w.caption })); return r")["result"]
        check(b["geo"]["w"] == g[2] and b["tile"] is None, "setup: B left its maximized state (%s, tile %s)"
              % (b["geo"], b["tile"]))
        check(lines == ["place right refused by KWin"], "B kept maximized was reported %s, expected refused" % lines)
        check("B" not in listed, "the quick tiles still list B: %s" % listed)
        offer_is(sb, [("C", [])], "after B was refused")
        check(set(assist_windows(sb)) == {"right"}, "assist windows %s, expected the right half still lit"
              % sorted(assist_windows(sb)))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        # A later snap: no stale listing of B occupies the right half.
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_left(sb)), "setup: a click on the empty zone did not end the assist")
        sb.probe("win('C').setMaximize(true, true); return 1")
        check(wait_for(lambda: sb.window("C")["geo"]["w"] == g[2]), "setup: C was not maximized (%s)"
              % sb.window("C")["geo"])
        sb.probe("workspace.activeWindow = win('A'); return 1")
        since = len(sb.log_text())
        sb.shortcut(KEY_LEFTMETA, KEY_UP)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "topLeft")), "setup: Meta+Up did not tile A top-left")
        aw = assist_on(sb, ["topRight", "bottomLeft", "bottomRight"])
        check(aw is not None, "after Meta+Up: assist windows %s (log %s), expected the three other quarters"
              % (sorted(assist_windows(sb)), assist_lines(sb, since)))
        # C, maximized by KWin and no rule, is placed like any window.
        since = len(sb.log_text())
        pick_offered(sb, aw["topRight"], "C")
        check(wait_for(lambda: near(rect(sb.window("C")["geo"]), zone_rect(g, "topRight"))),
              "C, maximized without a rule, was not tiled top-right (%s, log %s)"
              % (sb.window("C")["geo"], assist_lines(sb, since)))
        check(assist_lines(sb, since)[:1] == ["place topRight tiled"],
              "C, maximized without a rule, was reported %s, expected placed" % assist_lines(sb, since))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_occupier_leaves_relights(sb_factory):
    """A zone emptied while the assist is open by a window it neither
    offered nor placed lights again, and a window uncovered meanwhile
    counts as shown. P tiled top-right holds that quarter (only
    bottom-right lit): P minimized by its app lights the whole right half;
    with B under P on the right half, P closing uncovers B, which then
    fills the half, so nothing is left to light and the assist ends,
    activating nothing. A placed window maximized by its app empties its
    zone again too."""
    with sb_factory(outputs=1) as sb:
        _tiled_top_right(sb)
        _snap_left_beside_p(sb)
        sb.probe("win('P').minimized = true; return 1")
        check(assist_on(sb, ["right"]) is not None,
              "after P (top-right, not offered) was minimized: assist windows %s, expected the whole right half lit"
              % sorted(assist_windows(sb)))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1000, 300, 700, 450)
        sb.probe("workspace.activeWindow = win('B'); workspace.slotWindowQuickTileRight(); return 1")
        sb.open_window("P", 1000, 60, 800, 400)
        sb.probe("workspace.activeWindow = win('P'); workspace.slotWindowQuickTileTopRight(); return 1")
        sb.settle(0.3)
        check(near(rect(sb.window("B")["geo"]), zone_rect(g, "right"))
              and near(rect(sb.window("P")["geo"]), zone_rect(g, "topRight")), "setup: B not right or P not top-right")
        sb.set_script_config(snapAssist="true")
        sb.reconfigure()
        sb.open_window("C", 100, 600, 700, 400)
        sb.open_window("A", 300, 250, 500, 350)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["bottomRight"]) is not None, "setup: assist windows %s, expected bottomRight (B covered)"
              % sorted(assist_windows(sb)))
        offer_is(sb, [("C", []), ("B", [])], "setup: B covered is offered")
        since = len(sb.log_text())
        sb.clients[1].terminate()
        check(wait_for(lambda: sb.window("P") is None), "setup: P did not close")
        check(wait_for(lambda: not assist_left(sb)),
              "after P closed, uncovering B on the right half: assist windows %s, expected none (log %s)"
              % (sorted(assist_windows(sb)), assist_lines(sb, since)))
        check(assist_lines(sb, since) == ["end empty"], "expected 'assist end empty': %s" % assist_lines(sb, since))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        placed = pick_card(sb, caps, ["A"], aw["topRight"], 3)
        check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None, "setup: assist windows %s after the pick"
              % sorted(assist_windows(sb)))
        sb.probe("win(%s).setMaximize(true, true); return 1" % json.dumps(placed))
        check(wait_for(lambda: sb.window(placed)["tile"] is None), "setup: the maximized %s kept its tile" % placed)
        check(assist_on(sb, ["topRight", "bottomLeft", "bottomRight"]) is not None,
              "after the placed %s was maximized by its app: assist windows %s, expected its zone lit again"
              % (placed, sorted(assist_windows(sb))))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_placed_focused_closes(sb_factory):
    """A placed window that took the focus, then closes, lights its zone
    again and the assist stays open: KWin hands the focus to the snapped
    window first (activateNextWindow), which is no focus change of the
    user's. A click into the snapped window while a placed one has the
    focus still ends it ("focus")."""
    caps = ["B", "C", "D", "A"]
    for action in ("close", "click"):
        with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
            g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
            placed = pick_card(sb, caps, ["A"], aw["topRight"], 3)
            check(assist_on(sb, ["bottomLeft", "bottomRight"]) is not None, "setup %s: assist windows %s after the pick"
                  % (action, sorted(assist_windows(sb))))
            tr = zone_rect(g, "topRight")
            click(sb, tr[0] + tr[2] / 2, tr[1] + tr[3] / 2)
            check(active_caption(sb) == placed, "setup %s: a click did not focus the placed %s (%s)"
                  % (action, placed, active_caption(sb)))
            since = len(sb.log_text())
            check(set(assist_windows(sb)) == {"bottomLeft", "bottomRight"}, "setup %s: the click ended the assist: %s"
                  % (action, assist_lines(sb, since)))
            if action == "close":
                sb.probe("win(%s).closeWindow(); return 1" % json.dumps(placed))
            else:
                tl = zone_rect(g, "topLeft")
                click(sb, tl[0] + tl[2] / 2, tl[1] + tl[3] / 2)
            time.sleep(0.5)
            lines = assist_lines(sb, since)
            if action == "click":
                check(lines == ["end focus"] and not assist_left(sb),
                      "a click into the snapped A while %s had the focus: %s, assist windows %s, expected it to end"
                      % (placed, lines, assist_left(sb)))
                continue
            check(active_caption(sb) == "A", "setup %s: KWin handed the focus to %s, not A" % (action, active_caption(sb)))
            check(not [line for line in lines if line.startswith("end ")],
                  "the placed %s that had the focus closed: the assist ended (%s)" % (placed, lines))
            check(assist_on(sb, ["topRight", "bottomLeft", "bottomRight"]) is not None,
                  "after the focused %s closed: assist windows %s, expected its zone lit again"
                  % (placed, sorted(assist_windows(sb))))
            check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_reconfigure_refreshes_offer(sb_factory):
    """A reconfigure that changes snapAssistScope or snapAssistMinimized
    while the assist is open changes its cards at once: E on desktop 2 is
    offered once the scope is widened to any desktop, and the minimized F
    once minimized windows are allowed."""
    with sb_factory(outputs=1, desktops=2, script_config=ASSIST_ON) as sb:
        sb.open_window("F", 1300, 600, 500, 350)
        sb.open_window("E", 1200, 500, 600, 400)
        sb.probe("win('E').desktops = [workspace.desktops[1]]; win('F').minimized = true; return 1")
        sb.open_window("B", 1000, 300, 700, 450)
        sb.open_window("A", 200, 250, 700, 450)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "setup: no assist on the right half")
        offer_is(sb, [("B", [])], "setup: the default scope")
        sb.set_script_config(snapAssistScope="1")
        sb.reconfigure()
        offer_is(sb, [("B", []), ("E", ["Desktop 2"])], "after the scope was widened to any desktop")
        sb.set_script_config(snapAssistMinimized="true")
        sb.reconfigure()
        offer_is(sb, [("B", []), ("E", ["Desktop 2"]), ("F", ["Minimized"])], "after minimized windows were allowed")
        check(set(assist_windows(sb)) == {"right"} and active_caption(sb) == "A",
              "assist windows %s, active %s" % (sorted(assist_windows(sb)), active_caption(sb)))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_new_window_offered(sb_factory):
    """A window that opens during the assist without taking the focus
    (focus stealing prevention at Extreme) is offered, as the scope covers
    it; the assist stays open and nothing is activated. (With the default
    focus settings a new window takes the focus, which ends the assist.)"""
    with sb_factory(outputs=1, script_config=ASSIST_ON, windows_config={"FocusStealingPreventionLevel": "4"}) as sb:
        sb.open_window("B", 1000, 300, 700, 450)
        sb.open_window("A", 200, 250, 700, 450)
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "setup: no assist on the right half")
        offer_is(sb, [("B", [])], "setup")
        since = len(sb.log_text())
        # Not sb.open_window: it would activate N.
        p = subprocess.Popen([QML, str(HERE / "window.qml"), "--", "N"], env=sb._env(),
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        sb.clients.append(p)
        check(wait_for(lambda: sb.window("N") is not None, 10), "setup: N did not open")
        check(active_caption(sb) == "A", "setup: N took the focus (%s)" % active_caption(sb))
        got = wait_for(lambda: (lambda o: o if o and "N" in [c for c, _ in o[-1]] else None)(assist_offers(sb)))
        check(got is not None, "N opened during the assist: cards %s, expected N offered too"
              % (assist_offers(sb) or [None])[-1])
        check(sorted(c for c, _ in assist_offers(sb)[-1]) == ["B", "N"], "cards %s" % assist_offers(sb)[-1])
        check(not [line for line in assist_lines(sb, since) if line.startswith("end ")] and active_caption(sb) == "A",
              "the assist ended or the focus moved: %s, active %s" % (assist_lines(sb, since), active_caption(sb)))
        check(set(assist_windows(sb)) == {"right"}, "assist windows %s" % sorted(assist_windows(sb)))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_dragged_window_closes(sb_factory):
    """The window whose card is being dragged closes mid-drag: the cards are
    rebuilt without it, the drag is dropped, and the release over a lit
    zone places nothing; the assist stays open for the rest, with no
    script error."""
    caps = ["B", "C", "D", "A"]
    zones = ["topRight", "bottomLeft", "bottomRight"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", zones)
        dragged = offered(sb, caps, ["A"])[0]
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
        since = len(sb.log_text())
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the drag")
        sb.probe("win(%s).closeWindow(); return 1" % json.dumps(dragged))
        closed = wait_for(lambda: sb.window(dragged) is None)
        sb.release()
        check(closed, "setup: %s did not close" % dragged)
        check(not [line for line in assist_lines(sb, since) if line.startswith(("place ", "end "))],
              "the release after the dragged %s closed placed or ended something: %s"
              % (dragged, assist_lines(sb, since)))
        aw = assist_windows(sb)
        check(set(aw) == set(zones), "assist windows %s, expected all three zones still lit and no copy" % sorted(aw))
        offer_is(sb, [(c, []) for c in offered(sb, caps, ["A"])], "after the dragged window closed")
        check(dragged not in [c for c, _ in assist_offers(sb)[-1]], "the closed %s is still offered" % dragged)
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_snapped_closes_mid_drag(sb_factory):
    """The snapped window closes while a card is dragged: the assist ends
    at once, its windows go while the button is still held, the release
    places nothing and moves no window, with no script error. (It ends by
    "focus": KWin hands the focus of the closing window on before it
    announces the removal, which would end it as "snapped".)"""
    caps = ["B", "C", "D", "A"]
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C", "D"], "A", "topLeft", ["topRight", "bottomLeft", "bottomRight"])
        start = assist_card_centre(aw["topRight"], 3, 0)
        target = centre({"geo": dict(zip("xywh", zone_rect(g, "bottomRight")))})
        before = {c: rect(sb.window(c)["geo"]) for c in caps if c != "A"}
        since = len(sb.log_text())
        sb.drag([start, (start[0], start[1] + 200), target], release=False, hold_ms=300)
        check("drag" in assist_windows(sb), "setup: no drag copy during the drag")
        sb.probe("win('A').closeWindow(); return 1")
        check(wait_for(lambda: sb.window("A") is None), "setup: A did not close")
        gone = wait_for(lambda: not assist_left(sb))
        sb.release()
        check(gone, "assist windows left with the snapped A closed mid-drag: %s" % assist_left(sb))
        lines = assist_lines(sb, since)
        check([line for line in lines if line.startswith(("place ", "end "))] in (["end focus"], ["end snapped"]),
              "expected the assist to end (focus or snapped) and nothing placed: %s" % lines)
        after = {c: rect(sb.window(c)["geo"]) for c in before}
        check(after == before, "windows moved: %s -> %s" % (before, after))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_snapped_closes_in_settle(sb_factory):
    """A window snapped and closed within the 150 ms settle wait opens no
    assist and leaves no error; the next snap opens one as usual."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("C", 260, 200, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.watch_tiles()
        since = len(sb.log_text())
        # One probe: the snap's tile change and the close request run back
        # to back; the client's close reaches KWin a few ms later.
        sb.probe("workspace.activeWindow = win('A'); workspace.slotWindowQuickTileLeft();"
                 " win('A').closeWindow(); return 1")
        check(wait_for(lambda: sb.window("A") is None), "setup: A did not close")
        log = sb.log_text()[since:]
        check("KSOTILE A" in log and log.find("KSOTILE A") < log.find("sizes removed"),
              "setup: A was not snapped before it closed (no KSOTILE A before its removal)")
        time.sleep(0.8)
        check(not assist_left(sb) and not assist_opens(sb),
              "an assist opened for the snapped A that closed within the settle wait: %s, log %s"
              % (assist_left(sb), assist_lines(sb, since)))
        sb.probe("workspace.activeWindow = win('C'); return 1")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(near(rect(sb.window("C")["geo"]), zone_rect(g, "left")), "setup: Meta+Left did not tile C left")
        check(assist_on(sb, ["right"]) is not None, "no assist after the next snap: %s" % assist_lines(sb, since))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_snapped_minimized_in_settle(sb_factory):
    """A window snapped and minimized within the 150 ms settle wait opens no
    assist (it would be open over a hidden window); the next snap opens one
    as usual."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("C", 260, 200, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.watch_tiles()
        since = len(sb.log_text())
        # One probe: the snap's tile change and the minimize run back to back.
        sb.probe("workspace.activeWindow = win('A'); workspace.slotWindowQuickTileLeft();"
                 " win('A').minimized = true; return 1")
        check(wait_for(lambda: not sb.window("A")["visible"]), "setup: A did not minimize")
        log = sb.log_text()[since:]
        check("KSOTILE A" in log and sb.window("A")["tile"] is not None, "setup: A was not snapped (no KSOTILE A)")
        time.sleep(0.8)
        check(not assist_left(sb) and not assist_opens(sb),
              "an assist opened for the snapped A that was minimized within the settle wait: %s, log %s"
              % (assist_left(sb), assist_lines(sb, since)))
        sb.probe("workspace.activeWindow = win('C'); return 1")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(near(rect(sb.window("C")["geo"]), zone_rect(g, "left")), "setup: Meta+Left did not tile C left")
        check(assist_on(sb, ["right"]) is not None, "no assist after the next snap: %s" % assist_lines(sb, since))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_setting_off_mid_assist(sb_factory):
    """Snap Assist turned off by a reconfigure while an assist is open ends
    it ("setting") with nothing placed or activated, and a snap opens none
    while it is off; turned on again, the next snap opens one."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g, aw = open_assist(sb, ["B", "C"], "A", "left", ["right"])
        since = len(sb.log_text())
        sb.set_script_config(snapAssist="false")
        sb.reconfigure()
        check(wait_for(lambda: not assist_left(sb)), "assist windows left after the setting went off: %s"
              % assist_left(sb))
        check(assist_lines(sb, since) == ["end setting"], "expected only 'assist end setting': %s"
              % assist_lines(sb, since))
        check(active_caption(sb) == "A", "%s became active" % active_caption(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile A right")
        time.sleep(0.8)
        check(not assist_left(sb) and len(assist_opens(sb)) == 1, "an assist opened with the setting off: %s"
              % assist_lines(sb, since))
        sb.set_script_config(snapAssist="true")
        sb.reconfigure()
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "no assist after the setting came back on: %s"
              % assist_lines(sb, since))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_assist_setting_off_in_settle(sb_factory):
    """Snap Assist turned off by a reconfigure that lands inside a snap's
    150 ms settle wait: no assist opens. The snap is pressed 100 ms into
    KWin's 200 ms reconfigure timer; the log must show it before the
    reconfigure took effect (else the attempt is repeated)."""
    with sb_factory(outputs=1, script_config=ASSIST_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        sb.open_window("A", 300, 250, 700, 450)
        sb.watch_tiles()
        attempts = []
        for key, zone in ((KEY_LEFT, "left"), (KEY_RIGHT, "right"), (KEY_LEFT, "left")):
            check(active_caption(sb) == "A", "setup: A is not the active window")
            since = len(sb.log_text())
            sb.set_script_config(snapAssist="false")
            sb.reconfigure(during=lambda: (time.sleep(0.1), sb.shortcut(KEY_LEFTMETA, key, settle=0)))
            time.sleep(0.8)
            text = sb.log_text()[since:]
            check(near(rect(sb.window("A")["geo"]), zone_rect(g, zone)), "setup: A not tiled %s" % zone)
            snap_at = text.find("KSOTILE A")
            fired_at = text.find(" fired", text.find("KSOCONFIG "))
            open_at = text.find("[kde-snap-overlay] assist open")
            attempts.append((snap_at, fired_at, open_at))
            if 0 <= snap_at < fired_at and not (0 <= open_at < fired_at):
                check(open_at < 0 and not assist_left(sb),
                      "an assist opened after Snap Assist was turned off inside the settle wait: %s"
                      % assist_lines(sb, since))
                check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])
                return
            # Missed the wait (the snap after the reconfigure, or its assist
            # before it): on again, and once more.
            sb.set_script_config(snapAssist="true")
            sb.reconfigure()
            sb.probe("workspace.activeWindow = win('A'); return 1")
        check(False, "setup: the snap never landed inside the reconfigure's settle wait (log offsets snap, reconfigure,"
                     " open: %s)" % attempts)


# ---- snap groups ----------------------------------------------------------------

GROUPS_ON = {"snapGroups": "true"}
GROUP_MARK = "[kde-snap-overlay] group raise "


def group_raises(sb, since=0):
    """The script's "group raise" debugLog lines after log offset `since`,
    each "<trigger> + <members>"."""
    return [line.split(GROUP_MARK, 1)[1].strip() for line in sb.log_text()[since:].splitlines()
            if GROUP_MARK in line]


def quick_tile(sb, caption, zone):
    """Activate `caption` and quick-tile it into `zone` with KWin's own slot
    (as Meta+arrow does: no restack), on the screen it is on."""
    sb.probe("workspace.activeWindow = win(%s); workspace.slotWindowQuickTile%s(); return 1"
             % (json.dumps(caption), zone[0].upper() + zone[1:]))
    sb.settle(0.3)
    w = sb.window(caption)
    g = screen_of(sb, w["output"])
    check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, zone)),
          "setup: %s not tiled %s on %s (%s)" % (caption, zone, w["output"], w["geo"]))


def over(g, zone, w=600, h=400):
    """A floating window's (x, y, w, h) inside `zone` of the screen `g`,
    clear of the zone's edges."""
    zx, zy, zw, zh = zone_rect(g, zone)
    return (zx + 100, zy + 120, min(w, zw - 200), min(h, zh - 200))


def zone_centre(g, zone):
    x, y, w, h = zone_rect(g, zone)
    return (x + w / 2, y + h / 2)


def _snapped_pair(sb, g, names="ABC", zones=("left", "right")):
    """On the screen `g`: B quick-tiled into zones[1], A into zones[0], then
    the floating C over B, on top and active (names: A, B, C)."""
    a, b, c = names
    sb.open_window(b, g[0] + 900, g[1] + 150, 700, 450)
    quick_tile(sb, b, zones[1])
    sb.open_window(a, g[0] + 200, g[1] + 150, 700, 450)
    quick_tile(sb, a, zones[0])
    sb.open_window(c, *over(g, zones[1]))
    check(stacking(sb, names) == [b, a, c], "setup: stacking %s, expected %s" % (stacking(sb, names), [b, a, c]))
    check(active_caption(sb) == c, "setup: %s is not the active window (%s)" % (c, active_caption(sb)))


def _group_click(sb):
    """s_group_raise_on_click on a started sandbox; returns the log offset
    before the click."""
    g = screen_of(sb, "Virtual-0")
    _snapped_pair(sb, g)
    check(not group_raises(sb), "setup: a group came up while the windows were opened and snapped: %s"
          % group_raises(sb))
    sb.watch_activations()
    since = len(sb.log_text())
    click(sb, *zone_centre(g, "left"))
    check(wait_for(lambda: stacking(sb, "ABC") == ["C", "B", "A"]),
          "clicking A left B under C: stacking %s, expected C, B, A (bottom first)" % stacking(sb, "ABC"))
    check(active_caption(sb) == "A", "active %s, expected the clicked A" % active_caption(sb))
    check(group_raises(sb, since) == ["A + 1"], "group raise lines %s, expected one, A + 1" % group_raises(sb, since))
    acts = sb.activations(since)
    check(acts and acts[-1] == "A" and "B" not in acts, "activated %s, expected A alone (B never)" % acts)
    return since


def s_group_raise_on_click(sb_factory):
    """Snap groups: A left, B right, a floating C over B. A click on A
    brings B up right behind it, over C: A is active and B was never
    activated."""
    with sb_factory(outputs=1, script_config=GROUPS_ON) as sb:
        _group_click(sb)
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_group_ffm_hover_no_raise(sb_factory):
    """Snap groups with focus follows mouse: B right under a floating C, A
    left on top. The pointer resting on C, then on A, gives each the focus
    without raising it, so nothing comes up, though A is on top with C
    between it and B."""
    with sb_factory(outputs=1, script_config=GROUPS_ON, windows_config={"FocusPolicy": "FocusFollowsMouse"}) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 900, 150, 700, 450)
        quick_tile(sb, "B", "right")
        sb.open_window("C", *over(g, "right"))
        sb.open_window("A", 200, 150, 700, 450)
        quick_tile(sb, "A", "left")
        check(stacking(sb, "ABC") == ["B", "C", "A"], "setup: stacking %s" % stacking(sb, "ABC"))
        since = len(sb.log_text())
        sb.hover(*centre(sb.window("C")), ms=600, steps=12)
        time.sleep(0.5)
        check(active_caption(sb) == "C", "setup: focus follows mouse did not activate C (active %s)"
              % active_caption(sb))
        sb.hover(*zone_centre(g, "left"), ms=600, steps=12)
        time.sleep(0.5)
        check(active_caption(sb) == "A", "setup: focus follows mouse did not activate A (active %s)"
              % active_caption(sb))
        check(stacking(sb, "ABC") == ["B", "C", "A"], "the pointer resting on C, then A restacked: %s, expected"
              " B, C, A (bottom first)" % stacking(sb, "ABC"))
        check(not group_raises(sb, since), "the pointer resting on A brought a group up: %s" % group_raises(sb, since))


def s_group_covered_layer(sb_factory):
    """Snap groups, the owner's layered case: A left, C right, D top-left
    over A and a floating F across A's lower half and C. A click on D
    brings up C, its visible top layer, over F; A, covered by D, stays
    where it was, under F."""
    with sb_factory(outputs=1, script_config=GROUPS_ON) as sb:
        for caption, zone in (("A", "left"), ("C", "right"), ("D", "topLeft")):
            sb.open_window(caption, 200, 150, 700, 450)
            quick_tile(sb, caption, zone)
        sb.open_window("F", 760, 600, 500, 380)
        check(stacking(sb, "ACDF") == ["A", "C", "D", "F"], "setup: stacking %s" % stacking(sb, "ACDF"))
        since = len(sb.log_text())
        click(sb, 300, 270)
        check(active_caption(sb) == "D", "setup: the click did not activate D (active %s)" % active_caption(sb))
        check(wait_for(lambda: stacking(sb, "ACDF") == ["A", "F", "C", "D"]),
              "after the click on D: stacking %s, expected A, F, C, D (C over F; A, covered by D, not raised)"
              % stacking(sb, "ACDF"))
        check(group_raises(sb, since) == ["D + 1"], "group raise lines %s, expected D + 1" % group_raises(sb, since))



def _bring(sb, caption, names, top):
    """Activate `caption` as a taskbar does: `top` (top first) are then the
    top windows of `names`, and `caption` alone is active."""
    sb.probe("workspace.activeWindow = win(%s); return 1" % json.dumps(caption))
    check(wait_for(lambda: stacking(sb, names)[::-1][:len(top)] == top),
          "%s brought up: stacking from the top %s, expected %s first" % (caption, stacking(sb, names)[::-1], top))
    sb.settle(0.3)
    got = stacking(sb, names)[::-1]
    check(got[:len(top)] == top, "%s brought up: stacking changed late to %s" % (caption, got))
    check(active_caption(sb) == caption, "%s brought up: active %s" % (caption, active_caption(sb)))
    return got


def s_group_two_pairs(sb_factory):
    """Snap groups remember what was snapped together, the owner's case: A
    left + B right, M maximized over them, D snapped right and M picked
    for the left half. Whichever is brought up, in any order, comes with
    its own partner. Then B, pulled out and dropped right beside M, is
    M's partner, and D and A each come up alone."""
    cfg = dict(ASSIST_ON, snapGroups="true", snapGroupsRemember="true")
    with sb_factory(outputs=1, script_config=cfg) as sb:
        names = "ABMD"
        g = _under_maximized(sb, [("A", "left"), ("B", "right")])
        snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "right", "two-pairs")
        aw = assist_on(sb, ["left"])
        check(aw is not None, "setup: assist windows %s, expected left" % sorted(assist_windows(sb)))
        pick_offered(sb, aw["left"], "M")
        check(wait_for(lambda: near(rect(sb.window("M")["geo"]), zone_rect(g, "left")) and not assist_windows(sb)),
              "setup: M not placed left (%s)" % sb.window("M")["geo"])
        mate = {"A": "B", "B": "A", "M": "D", "D": "M"}
        for c in "ADBMABDAMB":
            _bring(sb, c, names, [c, mate[c]])
        # B, on top beside A, dragged off its tile; then M (and D) up, B
        # over them, dropped right.
        sb.drag([titlebar(sb, "B"), (g[0] + 900, g[1] + 500), (g[0] + 1000, g[1] + 560)])
        check(sb.window("B")["tile"] is None, "setup: B is still tiled")
        _bring(sb, "M", names, ["M", "D"])
        sb.probe("workspace.activeWindow = win('B'); return 1")
        sb.settle(0.3)
        snap_via_popup(sb, "B", titlebar(sb, "B"), (g[0] + g[2] / 2, 40), "right", "two-pairs-new")
        sb.settle(0.5)
        check(near(rect(sb.window("B")["geo"]), zone_rect(g, "right")), "setup: B not snapped right")
        _bring(sb, "A", names, ["A", "B"])  # alone: B was next to the top already
        _bring(sb, "M", names, ["M", "B"])
        _bring(sb, "D", names, ["D", "M"])  # alone: M was on top
        _bring(sb, "B", names, ["B", "M"])
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])


def s_group_pair_over_pair(sb_factory):
    """Nothing maximized, no Snap Assist: A left, B right, then D left over
    A (seen beside B) and E right over B. A+B and D+E are two pairs, in any
    order; E pulled off, A+B still are and D is alone."""
    cfg = dict(GROUPS_ON, snapGroupsRemember="true")
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        names = "ABDE"
        for c, z in (("A", "left"), ("B", "right"), ("D", "left"), ("E", "right")):
            sb.open_window(c, 300, 200, 700, 450)
            quick_tile(sb, c, z)
            sb.settle(0.4)
        mate = {"A": "B", "B": "A", "D": "E", "E": "D"}
        for c in "ADBEABDEAE":
            _bring(sb, c, names, [c, mate[c]])
        sb.drag([titlebar(sb, "E"), (g[0] + 900, g[1] + 500), (g[0] + 1000, g[1] + 560)])
        check(sb.window("E")["tile"] is None, "setup: E is still tiled")
        _bring(sb, "A", names, ["A", "B"])
        _bring(sb, "D", names, ["D"])
        _bring(sb, "B", names, ["B", "A"])


def s_group_pinned_window(sb_factory):
    """W, on all desktops, is snapped left beside B on desktop 1 and beside
    C on desktop 2: a group on each. B still brings W up over E on desktop
    1 after the snap on desktop 2, and C brings it up over F there."""
    cfg = dict(GROUPS_ON, snapGroupsRemember="true")
    with sb_factory(outputs=1, desktops=2, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 300, 200, 700, 450)
        sb.probe("win('W').onAllDesktops = true; return 1")
        for desktop, mate, cover in ((0, "B", "E"), (1, "C", "F")):
            _set_desktop(sb, 0, desktop)
            sb.open_window(mate, 500, 250, 700, 450)
            quick_tile(sb, mate, "right")
            sb.probe("workspace.activeWindow = win('W'); return 1")
            sb.settle(0.3)
            quick_tile(sb, "W", "left")
            check(near(rect(sb.window("W")["geo"]), zone_rect(g, "left")), "setup: W not left on desktop %d" % (desktop + 1))
            sb.settle(0.4)
            sb.open_window(cover, 200, 150, 900, 600)
        for desktop, mate, cover in ((0, "B", "E"), (1, "C", "F"), (0, "B", "E")):
            _set_desktop(sb, 0, desktop)
            sb.probe("workspace.activeWindow = win('%s'); workspace.raiseWindow(win('%s')); return 1" % (cover, cover))
            sb.settle(0.4)
            check(stacking(sb, ["W", mate, cover])[-1] == cover, "setup: %s not on top" % cover)
            _bring(sb, mate, ["W", mate, cover], [mate, "W"])


# A script that quick-tiles a window (condition on w, side) as KWin announces it.
TILE_ON_OPEN = """
import QtQuick
import org.kde.kwin
Item {
    Component.onCompleted: Workspace.windowAdded.connect(function (w) {
        if (%s) Workspace.slotWindowQuickTile%s()
    })
}
"""


def s_group_reopened_rejoins(sb_factory):
    """A left + B right are a pair. B closes, and a script tiles the new B
    right as KWin announces it (as Window Geometry Restore does): it is A's
    partner again, also from under a floating C. A third window opened the
    same way over B, whose place is taken, joins nothing."""
    cfg = dict(GROUPS_ON, snapGroupsRemember="true")
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        for c, z in (("A", "left"), ("B", "right")):
            sb.open_window(c, 300, 200, 700, 450)
            quick_tile(sb, c, z)
            sb.settle(0.4)
        sb.load_qml_script("kso-tile-on-open", TILE_ON_OPEN % ('w.caption === "B" || w.caption === "D"', "Right"))
        def tiled_right(c):
            return wait_for(lambda: sb.window(c)["tile"] is not None
                            and near(rect(sb.window(c)["geo"]), zone_rect(g, "right")))
        sb.close_window("B")
        sb.settle(0.5)
        sb.open_window("B", 0, 0, 0, 0, place=False)
        check(tiled_right("B"), "setup: B not tiled right as it opened (%s)" % sb.window("B")["geo"])
        sb.settle(0.4)
        sb.open_window("C", 200, 150, 1400, 700)
        _bring(sb, "A", "ABC", ["A", "B"])
        sb.probe("workspace.activeWindow = win('C'); return 1")
        sb.settle(0.4)
        _bring(sb, "B", "ABC", ["B", "A"])
        sb.open_window("D", 0, 0, 0, 0, place=False)
        check(tiled_right("D"), "setup: D not tiled right as it opened (%s)" % sb.window("D")["geo"])
        sb.settle(0.4)
        _bring(sb, "A", "ABD", ["A", "B"])


def s_group_sent_away(sb_factory):
    """A left + B right, then C right over B (A+C). C sent to desktop 2 keeps
    its tile (KWin), but A and B are a pair again; C sent back is A's."""
    cfg = dict(GROUPS_ON, snapGroupsRemember="true")
    with sb_factory(outputs=1, desktops=2, script_config=cfg) as sb:
        for c, z in (("A", "left"), ("B", "right"), ("C", "right")):
            sb.open_window(c, 300, 200, 700, 450)
            quick_tile(sb, c, z)
            sb.settle(0.4)
        sb.probe("win('C').desktops = [workspace.desktops[1]]; return 1")
        sb.settle(0.4)
        sb.open_window("Z", 200, 150, 1400, 700)
        _bring(sb, "A", "ABZ", ["A", "B"])
        _bring(sb, "B", "ABZ", ["B", "A"])
        sb.probe("win('C').desktops = [workspace.desktops[0]]; return 1")
        sb.settle(0.4)
        _bring(sb, "Z", "ABCZ", ["Z"])
        _bring(sb, "A", "ABCZ", ["A", "C"])


def s_group_opened_for_sent_away(sb_factory):
    """A left + B right are a pair on desktop 1; A is sent to desktop 2, which
    KWin's left tile goes on listing. D, tiled left as it opens, is B's
    partner."""
    cfg = dict(GROUPS_ON, snapGroupsRemember="true")
    with sb_factory(outputs=1, desktops=2, script_config=cfg) as sb:
        for c, z in (("A", "left"), ("B", "right")):
            sb.open_window(c, 300, 200, 700, 450)
            quick_tile(sb, c, z)
            sb.settle(0.4)
        sb.load_qml_script("kso-tile-on-open", TILE_ON_OPEN % ('w.caption === "D"', "Left"))
        sb.probe("win('A').desktops = [workspace.desktops[1]]; return 1")
        sb.settle(0.4)
        sb.open_window("D", 0, 0, 0, 0, place=False)
        check(wait_for(lambda: sb.window("D")["tile"] is not None), "setup: D not tiled as it opened")
        sb.settle(0.4)
        sb.open_window("C", 200, 150, 1400, 700)
        _bring(sb, "B", "BCD", ["B", "D"])


def s_group_layout_over_pair(sb_factory):
    """A left + B right are a pair. D dropped on the left of the "left half
    + right quarters" card is seen beside B until M and N fill the card's
    quarters over it: A and B are still a pair, D, M and N the other group."""
    cfg = dict(ASSIST_ON, snapGroups="true", snapGroupsRemember="true", layoutSlot4="3")
    with sb_factory(outputs=1, script_config=cfg) as sb:
        g = screen_of(sb, "Virtual-0")
        for c, z in (("A", "left"), ("B", "right")):
            sb.open_window(c, 300, 200, 700, 450)
            quick_tile(sb, c, z)
        for i, c in enumerate("MND"):
            sb.open_window(c, 400 + 60 * i, 250 + 50 * i, 700, 450)
        snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "left", "layout-over-pair",
                       layout_index=3, cards=4)
        for zone, c, lit in (("topRight", "M", ["topRight", "bottomRight"]), ("bottomRight", "N", ["bottomRight"])):
            aw = assist_on(sb, lit)
            check(aw is not None, "setup: assist windows %s, expected %s" % (sorted(assist_windows(sb)), lit))
            pick_offered(sb, aw[zone], c)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the assist stayed open")
        names = "ABMND"
        for _ in range(2):
            _bring(sb, "A", names, ["A", "B"])
            check(set(_bring(sb, "D", names, ["D"])[:3]) == set("DMN"), "D came up without M and N")
            _bring(sb, "B", names, ["B", "A"])
            check(set(_bring(sb, "N", names, ["N"])[:3]) == set("DMN"), "N came up without M and D")


def s_group_dismissed_alone(sb_factory):
    """D snapped right over the maximized M and the assist closed with
    Escape: D has no partner, so nothing comes up with it, and A and B
    under M are still a pair. D then taken to the right screen edge, into
    the tile it already fills, beside the A it sees there: a pair."""
    cfg = dict(ASSIST_ON, snapGroups="true", snapGroupsRemember="true")
    with sb_factory(outputs=1, script_config=cfg) as sb:
        names = "ABMD"
        g = _under_maximized(sb, [("A", "left"), ("B", "right")])
        snap_via_popup(sb, "D", titlebar(sb, "D"), (g[0] + g[2] / 2, 40), "right", "dismissed")
        check(assist_on(sb, ["left"]) is not None, "setup: no assist")
        sb.shortcut(KEY_ESC)
        check(wait_for(lambda: not assist_windows(sb)), "setup: Escape did not close the assist")
        since = len(sb.log_text())
        _bring(sb, "M", names, ["M", "D"])
        _bring(sb, "D", names, ["D", "M"])
        check(not group_raises(sb, since), "D brought up a group: %s" % group_raises(sb, since))
        _bring(sb, "A", names, ["A", "B"])
        _bring(sb, "D", names, ["D", "A", "B"])
        edge = (g[0] + g[2] - 1, g[1] + 540)
        sb.drag([titlebar(sb, "D"), (edge[0] - 400, edge[1]), edge], hold_ms=600)
        check(near(rect(sb.window("D")["geo"]), zone_rect(g, "right")), "setup: D not back in the right half")
        _bring(sb, "M", names, ["M"])
        _bring(sb, "D", names, ["D", "A", "M"])


def _visible_point(sb, caption, order):
    """A point inside `caption` (clear of its edges and title bar) that no
    window above it in `order` (bottom first) covers, or None."""
    wins = {w["caption"]: rect(w["geo"]) for w in sb.state()["windows"] if w["caption"] in order}
    x, y, w, h = wins[caption]
    above = [wins[c] for c in order[order.index(caption) + 1:]]
    for fy in (0.5, 0.3, 0.7, 0.15, 0.85):
        for fx in (0.5, 0.3, 0.7, 0.15, 0.85):
            px, py = x + 30 + fx * (w - 60), y + 50 + fy * (h - 80)
            if not any(ax <= px < ax + aw and ay <= py < ay + ah for ax, ay, aw, ah in above):
                return (px, py)
    return None


def s_group_precision_cycles(sb_factory):
    """Snap groups, repeated: four windows in the quarters (one group) and
    two floating windows over them; 30 seeded rounds, each a click on a
    visible part of one of the six or its activation as a taskbar does.
    After each the stacking is exactly as predicted (a quarter's raise:
    the other three in their order right under it, over both floating
    windows; a floating window's: it alone on top), only the chosen window
    was activated, and the script logged exactly the group raises
    predicted (one when the others were not already right under it)."""
    with sb_factory(outputs=1, script_config=GROUPS_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        quarters = {"Q1": "topLeft", "Q2": "topRight", "Q3": "bottomLeft", "Q4": "bottomRight"}
        for caption, zone in quarters.items():
            sb.open_window(caption, 300, 200, 700, 450)
            quick_tile(sb, caption, zone)
        sb.open_window("F1", *over(g, "right"))
        sb.open_window("F2", *over(g, "bottomLeft", 500, 300))
        names = list(quarters) + ["F1", "F2"]
        order = stacking(sb, names)
        check(order == ["Q1", "Q2", "Q3", "Q4", "F1", "F2"], "setup: stacking %s" % order)
        check(not group_raises(sb), "setup: a group came up: %s" % group_raises(sb))
        sb.watch_activations()
        rng = random.Random(20261208)
        for n in range(30):
            target = rng.choice(names)
            point = _visible_point(sb, target, order)
            how = "click" if point and rng.random() < 0.6 else "activate"
            expected = [c for c in order if c != target] + [target]
            raises = []
            if target in quarters and order[-1] != target:
                members = [c for c in expected[:-1] if c in quarters]
                rest = [c for c in expected[:-1] if c not in quarters]
                if expected[-1 - len(members):-1] != members:
                    raises = ["%s + %d" % (target, len(members))]
                expected = rest + members + [target]
            since = len(sb.log_text())
            if how == "click":
                click(sb, *point)
            else:
                sb.probe("workspace.activeWindow = win(%s); return 1" % json.dumps(target))
            step = "round %d, %s %s (stacking was %s)" % (n + 1, how, target, order)
            check(wait_for(lambda: stacking(sb, names) == expected, 3.0),
                  "%s: stacking %s, expected %s" % (step, stacking(sb, names), expected))
            time.sleep(0.3)  # anything late would show here
            order = stacking(sb, names)
            check(order == expected, "%s: stacking changed late to %s, expected %s" % (step, order, expected))
            check(active_caption(sb) == target, "%s: active %s" % (step, active_caption(sb)))
            acts = [a for a in sb.activations(since) if a]
            check(set(acts) <= {target}, "%s: activated %s, expected %s alone" % (step, acts, target))
            check(group_raises(sb, since) == raises, "%s: group raise lines %s, expected %s"
                  % (step, group_raises(sb, since), raises))
        check(not script_warnings(sb), "warnings in kwin.log: %s" % script_warnings(sb)[:5])

def _set_desktop(sb, screen, desktop):
    sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[%d], workspace.screens[%d]); return 1"
             % (desktop, screen))
    sb.settle(0.4)


def s_group_other_desktop_untouched(sb_factory):
    """Snap groups with per-output desktops on two screens: a click on A
    (top-left, desktop 1 of Virtual-0) brings B (top-right) up over C and
    leaves the windows snapped on Virtual-0's desktop 2 (X bottom-left, Y
    bottom-right under a floating Z) and on Virtual-1 where they are.
    Switching Virtual-0 to desktop 2 then hands the focus to Y, its last
    active window, without raising it: nothing comes up and nothing on
    Virtual-1 moves."""
    with sb_factory(outputs=2, desktops=2, script_config=GROUPS_ON,
                    windows_config={"PerOutputVirtualDesktops": "true"}) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.hover(g0[0] + 960, g0[1] + 900)
        _set_desktop(sb, 0, 1)
        sb.open_window("Y", 900, 150, 700, 450)
        quick_tile(sb, "Y", "bottomRight")
        sb.open_window("X", 200, 150, 700, 450)
        quick_tile(sb, "X", "bottomLeft")
        sb.open_window("Z", *over(g0, "bottomRight", h=300))
        # Y last active, under Z.
        sb.probe("workspace.activeWindow = win('Y'); workspace.raiseWindow(win('Z')); return 1")
        sb.settle(0.3)
        check(stacking(sb, "XYZ") == ["X", "Y", "Z"] and active_caption(sb) == "Y",
              "setup: desktop 2 stacking %s, active %s" % (stacking(sb, "XYZ"), active_caption(sb)))
        _set_desktop(sb, 0, 0)
        _snapped_pair(sb, g0, zones=("topLeft", "topRight"))
        _snapped_pair(sb, g1, names="PQR", zones=("bottomLeft", "bottomRight"))
        where = {c: (sb.window(c)["output"], sb.window(c)["desktops"]) for c in "ABCPQRXYZ"}
        want = dict([(c, ("Virtual-0", ["Desktop 1"])) for c in "ABC"] + [(c, ("Virtual-1", ["Desktop 1"])) for c in "PQR"]
                    + [(c, ("Virtual-0", ["Desktop 2"])) for c in "XYZ"])
        check(where == want, "setup: windows at %s" % where)
        before = {c: rect(sb.window(c)["geo"]) for c in "PQRXYZ"}
        since = len(sb.log_text())
        click(sb, *zone_centre(g0, "topLeft"))
        check(active_caption(sb) == "A", "setup: the click did not activate A (active %s)" % active_caption(sb))
        check(wait_for(lambda: stacking(sb, "ABC") == ["C", "B", "A"]),
              "clicking A left B under C: %s" % stacking(sb, "ABC"))
        check(stacking(sb, "XYZ") == ["X", "Y", "Z"] and stacking(sb, "PQR") == ["Q", "P", "R"],
              "the group raise on desktop 1 moved others: desktop 2 %s (expected X, Y, Z), Virtual-1 %s"
              " (expected Q, P, R)" % (stacking(sb, "XYZ"), stacking(sb, "PQR")))
        check(group_raises(sb, since) == ["A + 1"], "group raise lines %s, expected A + 1" % group_raises(sb, since))
        # Virtual-0 (the pointer's screen) switches to desktop 2.
        order = stacking(sb, "ABCPQRXYZ")
        since = len(sb.log_text())
        _set_desktop(sb, 0, 1)
        time.sleep(0.4)
        check(active_caption(sb) == "Y", "setup: switching to desktop 2 activated %s, expected Y (its last active)"
              % active_caption(sb))
        check(stacking(sb, "ABCPQRXYZ") == order and not group_raises(sb, since),
              "the desktop switch restacked: %s, expected %s; group raise lines %s"
              % (stacking(sb, "ABCPQRXYZ"), order, group_raises(sb, since)))
        check({c: rect(sb.window(c)["geo"]) for c in "PQRXYZ"} == before,
              "windows moved: %s, expected %s" % ({c: rect(sb.window(c)["geo"]) for c in "PQRXYZ"}, before))


def s_group_other_screen_untouched(sb_factory):
    """Snap groups on two screens sharing one desktop: a click on A
    (top-left on Virtual-0) brings B up over C there and leaves the windows
    snapped on Virtual-1 (P bottom-left, Q bottom-right under a floating R)
    where they are, though their zones would join A's top layer."""
    with sb_factory(outputs=2, script_config=GROUPS_ON) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        _snapped_pair(sb, g1, names="PQR", zones=("bottomLeft", "bottomRight"))
        _snapped_pair(sb, g0, zones=("topLeft", "topRight"))
        check(all(sb.window(c)["output"] == "Virtual-1" for c in "PQR"), "setup: P, Q, R not on Virtual-1")
        before = {c: rect(sb.window(c)["geo"]) for c in "PQR"}
        since = len(sb.log_text())
        click(sb, *zone_centre(g0, "topLeft"))
        check(active_caption(sb) == "A", "setup: the click did not activate A (active %s)" % active_caption(sb))
        check(wait_for(lambda: stacking(sb, "ABC") == ["C", "B", "A"]),
              "clicking A left B under C: %s" % stacking(sb, "ABC"))
        check(stacking(sb, "PQR") == ["Q", "P", "R"] and {c: rect(sb.window(c)["geo"]) for c in "PQR"} == before,
              "the group raise on Virtual-0 moved Virtual-1's windows: %s, expected Q, P, R" % stacking(sb, "PQR"))
        check(group_raises(sb, since) == ["A + 1"], "group raise lines %s, expected A + 1" % group_raises(sb, since))


def s_group_keep_above_stays(sb_factory):
    """Snap groups: a keep-above floating K over B stays above it when a
    click on A brings B up over the floating C."""
    with sb_factory(outputs=1, script_config=GROUPS_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        _snapped_pair(sb, g)
        x, y, w, h = over(g, "right")
        sb.open_window("K", x + 150, y + 100, 400, 300)
        sb.probe("win('K').keepAbove = true; return 1")
        sb.settle(0.2)
        check(stacking(sb, "ABCK") == ["B", "A", "C", "K"], "setup: stacking %s" % stacking(sb, "ABCK"))
        since = len(sb.log_text())
        click(sb, *zone_centre(g, "left"))
        check(active_caption(sb) == "A", "setup: the click did not activate A (active %s)" % active_caption(sb))
        check(wait_for(lambda: stacking(sb, "ABC") == ["C", "B", "A"]),
              "clicking A left B under C: %s" % stacking(sb, "ABCK"))
        check(stacking(sb, "ABCK") == ["C", "B", "A", "K"], "the keep-above K did not stay on top: %s"
              % stacking(sb, "ABCK"))
        check(group_raises(sb, since) == ["A + 1"], "group raise lines %s, expected A + 1" % group_raises(sb, since))


def _unload_and_reload(sb, state):
    """Unload the script (as unticking it in System Settings does) in
    `state`, check KWin lives on, then load it again."""
    kwin = sb.procs[1]
    sb.qdbus("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.unloadScript", PKG_ID)
    time.sleep(1.0)
    check(kwin.poll() is None, "KWin died unloading the script with %s (exit %s)" % (state, kwin.poll()))
    loaded = lambda: sb.qdbus("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.isScriptLoaded",
                              PKG_ID).strip() == "true"
    check(not loaded(), "the script is still loaded after unloading it with %s" % state)
    sb.qdbus("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.start")
    check(wait_for(loaded, 5.0), "the script did not load again after %s" % state)
    time.sleep(1.0)
    check(kwin.poll() is None, "KWin died loading the script again after %s" % state)


def s_unload_survives(sb_factory):
    """Unloading the script (unticked in System Settings, a reinstall)
    and loading it again never takes KWin down, in each state that holds
    something: a window maximized from a tile (its record), Snap Assist
    open (its windows and its Escape shortcut), mid-drag with the popup
    shown, snap groups hooked up. Afterwards Escape reaches the app again
    and the reloaded script works: a snap opens Snap Assist. (KWin's
    crash with Window Geometry Restore came from KWin queries made while
    unloading; this script makes none: it has no destruction handler.)"""
    with sb_factory(outputs=1, script_config=dict(ASSIST_ON, **GROUPS_ON)) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1100, 200, 600, 400)
        sb.open_window("K", 300, 250, 700, 450, keys=True)

        def snap_k_left():
            sb.probe("workspace.activeWindow = win('K'); return 1")
            sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
            return assist_on(sb, ["right"]) is not None

        def float_k():
            sb.probe("var w = win('K'); if (w.tile) w.tile.unmanage(w); w.setMaximize(false, false); return 1")
            sb.place("K", 300, 250, 700, 450)
            time.sleep(0.4)

        # The unloaded script's hooks on windows stay connected (KWin
        # undoes none of them) and throw, caught and logged, when they fire
        # (the same in 2.0.0, see kwin-notes): warnings count until then.
        warnings_before = []

        # 1. Maximized from a tile (and snap groups hooked up on K).
        check(snap_k_left(), "setup: Meta+Left on K opened no assist")
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the click left the assist open")
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)
        check(near(rect(sb.window("K")["geo"]), g), "setup: K not maximized")
        warnings_before = script_warnings(sb)
        _unload_and_reload(sb, "a window maximized from a tile")
        float_k()

        # 2. Snap Assist open, holding Escape.
        check(snap_k_left(), "setup: Meta+Left on K opened no assist (after a reload)")
        _unload_and_reload(sb, "Snap Assist open")
        check(wait_for(lambda: not assist_windows(sb)), "Snap Assist's windows stayed after the unload: %s"
              % assist_windows(sb))
        before = sb.escapes("K")
        sb.probe("workspace.activeWindow = win('K'); return 1")
        sb.shortcut(KEY_ESC)
        check(wait_for(lambda: sb.escapes("K") == before + 1), "Escape did not reach K after unloading with Snap Assist open")
        float_k()

        # 3. Mid-drag, the popup shown.
        w = sb.window("K")
        x, y = w["geo"]["x"] + w["geo"]["w"] // 2, w["geo"]["y"] + 12
        sb.drag([(x, y), (g[0] + g[2] // 2, g[1] + 6)], release=False, hold_ms=500)
        _unload_and_reload(sb, "a drag under way")
        sb.release()
        time.sleep(0.6)
        float_k()

        # The reloaded script works.
        check(snap_k_left(), "after the unloads, Meta+Left on K opened no assist")
        check(not warnings_before, "warnings in kwin.log before the unloads: %s" % warnings_before[:5])


def s_group_off_by_default(sb_factory):
    """Snap groups are off by default: with the setting unset, a click on A
    raises A alone and C stays over B."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _snapped_pair(sb, g)
        click(sb, *zone_centre(g, "left"))
        check(active_caption(sb) == "A", "setup: the click did not activate A (active %s)" % active_caption(sb))
        time.sleep(0.5)
        check(stacking(sb, "ABC") == ["B", "C", "A"], "with the setting unset: stacking %s, expected B, C, A"
              % stacking(sb, "ABC"))
        check(not group_raises(sb), "group raise lines with the setting unset: %s" % group_raises(sb))


def s_group_no_raise_on_side_effects(sb_factory):
    """Snap groups bring nothing up as a side effect. B left under a
    floating C, A right on top: closing a floating E over A (the focus
    falls back to A, unraised), Meta+Right on a floating F, a popup drop of
    a floating G onto the right half, and (in a second sandbox, Snap Assist
    on) a Snap Assist finish each leave B under C."""
    with sb_factory(outputs=1, script_config=GROUPS_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 200, 150, 700, 450)
        quick_tile(sb, "B", "left")
        sb.open_window("C", *over(g, "left"))
        sb.open_window("A", 900, 150, 700, 450)
        # A snapped (KWin's slot, as Meta+Right) on top, with C between it and B.
        quick_tile(sb, "A", "right")
        time.sleep(0.4)
        check(stacking(sb, "ABC") == ["B", "C", "A"] and not group_raises(sb),
              "snapping A brought a group up: stacking %s, group raise lines %s" % (stacking(sb, "ABC"), group_raises(sb)))
        sb.open_window("E", *over(g, "right"))
        check(stacking(sb, "ABCE") == ["B", "C", "A", "E"] and active_caption(sb) == "E",
              "setup: stacking %s, active %s" % (stacking(sb, "ABCE"), active_caption(sb)))
        # Closing E: KWin hands the focus to A (requestFocus, no raise).
        sb.probe("win('E').closeWindow(); return 1")
        check(wait_for(lambda: sb.window("E") is None), "setup: E did not close")
        time.sleep(0.4)
        check(active_caption(sb) == "A", "setup: closing E handed the focus to %s, expected A" % active_caption(sb))
        check(stacking(sb, "ABC") == ["B", "C", "A"] and not group_raises(sb),
              "closing E brought a group up: stacking %s, group raise lines %s" % (stacking(sb, "ABC"), group_raises(sb)))
        # Meta+Right on a floating F: a fresh snap, no restack.
        sb.open_window("F", 1100, 300, 600, 400)
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("F")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile F right (%s)"
              % sb.window("F")["geo"])
        time.sleep(0.4)
        check(stacking(sb, "ABCF") == ["B", "C", "A", "F"] and not group_raises(sb),
              "Meta+Right on F brought a group up: stacking %s, group raise lines %s"
              % (stacking(sb, "ABCF"), group_raises(sb)))
        # A popup drop of a floating G onto the right half.
        sb.open_window("G", 1000, 300, 600, 400)
        snap_via_popup(sb, "G", titlebar(sb, "G"), (g[0] + g[2] / 2, 40), "right", "group-drop")
        check(near(rect(sb.window("G")["geo"]), zone_rect(g, "right")) and sb.window("G")["tile"] is not None,
              "setup: the popup drop did not tile G right (%s)" % sb.window("G")["geo"])
        time.sleep(0.4)
        check(stacking(sb, "ABCFG") == ["B", "C", "A", "F", "G"] and not group_raises(sb),
              "the popup drop of G brought a group up: stacking %s, group raise lines %s"
              % (stacking(sb, "ABCFG"), group_raises(sb)))
    # A Snap Assist finish: B bottom-right under a floating C, A snapped
    # top-left opens the assist on top-right and bottom-left; D and E are
    # placed there, the assist is done and activates E.
    with sb_factory(outputs=1, script_config=GROUPS_ON) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 900, 500, 700, 450)
        quick_tile(sb, "B", "bottomRight")
        sb.open_window("C", *over(g, "bottomRight", h=300))
        sb.set_script_config(snapAssist="true")
        sb.reconfigure()
        sb.open_window("D", 300, 200, 500, 350)
        sb.open_window("E", 400, 300, 500, 350)
        sb.open_window("A", 200, 150, 700, 450)
        quick_tile(sb, "A", "topLeft")
        aw = assist_on(sb, ["topRight", "bottomLeft"])
        check(aw is not None, "setup: assist windows %s, expected topRight and bottomLeft" % sorted(assist_windows(sb)))
        pick_offered(sb, aw["topRight"], "D")
        check(wait_for(lambda: near(rect(sb.window("D")["geo"]), zone_rect(g, "topRight"))),
              "setup: D not placed top-right (%s)" % sb.window("D")["geo"])
        aw = assist_on(sb, ["bottomLeft"])
        check(aw is not None, "setup: assist windows %s, expected bottomLeft" % sorted(assist_windows(sb)))
        since = len(sb.log_text())
        pick_offered(sb, aw["bottomLeft"], "E")
        check(wait_for(lambda: not assist_windows(sb)), "setup: the assist stayed open with every zone filled")
        time.sleep(0.4)
        check(any(line == "end done" for line in assist_lines(sb, since)),
              "setup: the assist did not end done: %s" % assist_lines(sb, since))
        check(stacking(sb, "BC") == ["B", "C"] and not group_raises(sb),
              "the Snap Assist finish brought a group up: stacking %s, group raise lines %s"
              % (stacking(sb, "ABCDE"), group_raises(sb)))
        check(active_caption(sb) == "E", "setup: the assist finish activated %s, expected E" % active_caption(sb))


# ---- the swap offer ---------------------------------------------------------------

# The swap offer is part of Snap Assist, with no setting of its own.
SWAP_ON = ASSIST_ON


def _swap_setup(sb, g, x_zone="left", y_zone="right", config=SWAP_ON, x_tiled=True, y_min=None):
    """On the screen `g`, with the script's settings at their defaults: Y
    quick-tiled into `y_zone`, a floating C clear of the zones' centres,
    then X (quick-tiled into `x_zone` unless `x_tiled` is false), on top
    and active. Then `config` is applied."""
    sb.open_window("Y", g[0] + 900, g[1] + 150, 700, 450, min_size=y_min)
    if y_min:
        # KWin tiles it whatever its minimum (it then spills over).
        sb.probe("workspace.activeWindow = win('Y'); workspace.slotWindowQuickTile%s(); return 1"
                 % (y_zone[0].upper() + y_zone[1:]))
        sb.settle(0.3)
    else:
        quick_tile(sb, "Y", y_zone)
    sb.open_window("C", g[0] + 700, g[1] + 720, 500, 300)
    sb.open_window("X", g[0] + 200, g[1] + 150, 700, 450)
    if x_tiled:
        quick_tile(sb, "X", x_zone)
    sb.set_script_config(**config)
    sb.reconfigure()
    check(stacking(sb, "XYC") == ["Y", "C", "X"], "setup: stacking %s, expected Y, C, X" % stacking(sb, "XYC"))
    check(active_caption(sb) == "X", "setup: X is not the active window (%s)" % active_caption(sb))
    check(not assist_opens(sb), "setup: an assist opened: %s" % assist_opens(sb))


def _swap_offered(sb, g, zones, cards, what):
    """The assist open on exactly `zones` (lit where they belong), its cards
    `cards` in order, opened as a swap from zones[0]; returns its windows."""
    aw = assist_on(sb, zones)
    check(aw is not None, "%s: assist windows %s, expected %s" % (what, sorted(assist_windows(sb)), zones))
    for z in zones:
        check(near(rect(aw[z]["geo"]), lit_rect(g, z)), "%s: assist window %s at %s, expected %s"
              % (what, z, aw[z]["geo"], lit_rect(g, z)))
    offer_is(sb, [(c, []) for c in cards], what)
    check(assist_opens(sb)[-1].endswith(" swap=" + zones[0]), "%s: not opened as a swap from %s: %s"
          % (what, zones[0], assist_opens(sb)[-1]))
    return aw


def _no_swap(sb, zones, cards, what):
    """The assist open on `zones` with its cards in plain order, no swap."""
    aw = assist_on(sb, zones)
    check(aw is not None, "%s: assist windows %s, expected %s" % (what, sorted(assist_windows(sb)), zones))
    offer_is(sb, [(c, []) for c in cards], what)
    check("swap=" not in assist_opens(sb)[-1], "%s: opened as a swap: %s" % (what, assist_opens(sb)[-1]))
    return aw


def _swapped(sb, g, picked, picked_zone, other, other_zone, ends=True):
    """`picked` tiled into `picked_zone` in KWin's tile, `other` still in
    `other_zone`; with `ends`, the assist over and `picked` active."""
    w = wait_for(lambda: (lambda x: x if x["tile"] is not None and near(rect(x["geo"]), zone_rect(g, picked_zone))
                          else None)(sb.window(picked)))
    check(w is not None and near(rect(w["tile"]), zone_rect(g, picked_zone)),
          "%s at %s (tile %s), expected KWin's %s tile" % (picked, sb.window(picked)["geo"],
                                                           sb.window(picked)["tile"], picked_zone))
    o = sb.window(other)
    check(o["tile"] is not None and near(rect(o["geo"]), zone_rect(g, other_zone)),
          "%s at %s, expected still %s" % (other, o["geo"], other_zone))
    if ends:
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after the swap")
        check(active_caption(sb) == picked, "active %s, expected the picked %s" % (active_caption(sb), picked))
    warnings = script_warnings(sb)
    check(not warnings, "Qt warnings from the script: %s" % warnings)


def _badge_on(sb, host, count, index):
    """Whether card `index` (of `count`) in `host` shows the swap badge: a
    point on the badge's disc beside its arrows is not the window's own
    picture (WINDOW_FILL), as it is on a card without one."""
    x, y, w, h = assist_card_rect(host, count, index)
    ph = h - ASSIST_CAPTION_H - 8
    diameter = round(min(48, ph * 0.5))
    px, py = x + w / 2 - diameter * 4.5 / 12, y + 8 + ph / 2
    return not same_colour(rgba_at(sb.capture(), round(px), round(py))[:3], WINDOW_FILL, tol=12)


def s_swap_offer_halves_popup(sb_factory):
    """Swap offer, the user story: X left, Y right; X dropped on the
    popup's right half lands on Y, and the left half lights with Y's card
    first (badged), then C's; a click on Y's card puts Y in the left half:
    the two have traded places, and Y is active."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g)
        snap_via_popup(sb, "X", titlebar(sb, "X"), (g[0] + g[2] / 2, 40), "right", "swap-popup")
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: X not snapped right")
        aw = _swap_offered(sb, g, ["left"], ["Y", "C"], "popup drop")
        shot(sb, "swap-badge")
        check(_badge_on(sb, aw["left"], 2, 0) and not _badge_on(sb, aw["left"], 2, 1),
              "the swap badge is not on Y's card alone")
        pick_offered(sb, aw["left"], "Y")
        _swapped(sb, g, "Y", "left", "X", "right")


def s_swap_offer_halves_kwin_edge(sb_factory):
    """Swap offer through KWin's own edge tiling: X dragged from the left
    half to the right screen edge lands on Y; Y is offered first for the
    left half and a click swaps them."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g)
        sb.drag([titlebar(sb, "X"), (g[0] + g[2] - 400, g[1] + 540), (g[0] + g[2] - 1, g[1] + 540)], hold_ms=600)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: KWin did not tile X right (%s)"
              % sb.window("X")["geo"])
        aw = _swap_offered(sb, g, ["left"], ["Y", "C"], "edge snap")
        pick_offered(sb, aw["left"], "Y")
        _swapped(sb, g, "Y", "left", "X", "right")


def s_swap_offer_keyboard(sb_factory):
    """Swap offer through Meta+Right: X moves from the left half onto Y in
    the right half; Y is offered first for the left half and a click swaps
    them."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g)
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile X right")
        aw = _swap_offered(sb, g, ["left"], ["Y", "C"], "Meta+Right")
        pick_offered(sb, aw["left"], "Y")
        _swapped(sb, g, "Y", "left", "X", "right")


def s_swap_offer_quarters(sb_factory):
    """Swap offer between quarters: X from the bottom-left quarter onto Y in
    the top-right one. The quarter X left lights first, then the other
    empty ones; Y's card comes first. Picking Y swaps the two, and the
    assist goes on with C for the rest."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, "bottomLeft", "topRight")
        quick_tile(sb, "X", "topRight")
        aw = _swap_offered(sb, g, ["bottomLeft", "topLeft", "bottomRight"], ["Y", "C"], "quarters")
        pick_offered(sb, aw["bottomLeft"], "Y")
        _swapped(sb, g, "Y", "bottomLeft", "X", "topRight", ends=False)
        check(assist_on(sb, ["topLeft", "bottomRight"]) is not None, "after the swap: assist windows %s, expected"
              " the other two quarters" % sorted(assist_windows(sb)))
        offer_is(sb, [("C", [])], "after the swap")
        check(active_caption(sb) == "X", "%s became active before the assist ended" % active_caption(sb))


def s_swap_offer_ignored_keeps_stack(sb_factory):
    """An ignored swap offer changes nothing: a click on the lit half
    outside the cards ends the assist, X stays over Y in the right half and
    nothing else moved."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g)
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        _swap_offered(sb, g, ["left"], ["Y", "C"], "Meta+Right")
        x, y, w, h = lit_rect(g, "left")
        click(sb, x + 40, y + 40)
        check(wait_for(lambda: not assist_windows(sb)), "the assist stayed open after a click outside the cards")
        for c, z in (("X", "right"), ("Y", "right")):
            win = sb.window(c)
            check(win["tile"] is not None and near(rect(win["geo"]), zone_rect(g, z)), "%s at %s, expected %s"
                  % (c, win["geo"], z))
        check(stacking(sb, "XY") == ["Y", "X"], "stacking %s, expected X over Y" % stacking(sb, "XY"))
        check(active_caption(sb) == "X", "active %s, expected X" % active_caption(sb))


def s_swap_offer_other_cards_follow(sb_factory):
    """With more windows, only Y moves to the front: X left, Y right, C and
    D floating (D the more recent); Meta+Right offers Y, then D and C as
    ever, most recently used first."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("Y", g[0] + 900, g[1] + 150, 700, 450)
        quick_tile(sb, "Y", "right")
        sb.open_window("C", g[0] + 700, g[1] + 720, 500, 300)
        sb.open_window("D", g[0] + 760, g[1] + 760, 500, 300)
        sb.open_window("X", g[0] + 200, g[1] + 150, 700, 450)
        quick_tile(sb, "X", "left")
        sb.set_script_config(**SWAP_ON)
        sb.reconfigure()
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        aw = _swap_offered(sb, g, ["left"], ["Y", "D", "C"], "Meta+Right")
        check(_badge_on(sb, aw["left"], 3, 0) and not _badge_on(sb, aw["left"], 3, 1)
              and not _badge_on(sb, aw["left"], 3, 2), "the swap badge is not on Y's card alone")


def s_swap_offer_needs_snap_assist(sb_factory):
    """The swap offer is part of Snap Assist: with Snap Assist off (an old
    swapOffer=true changes nothing), Meta+Right puts X over Y and nothing
    lights."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config={"swapOffer": "true"})
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile X right")
        time.sleep(0.8)
        check(not assist_windows(sb) and not assist_opens(sb), "an assist opened with Snap Assist off: %s"
              % assist_opens(sb))


def s_swap_offer_card_without_t(sb_factory):
    """The zone left wins over the card's own zones: X in the left half
    dropped on the right half of the 'right half + left quarters' card
    lights the left half for the swap, not the card's two left quarters."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=dict(SWAP_ON, layoutSlot4="4"))
        snap_via_popup(sb, "X", titlebar(sb, "X"), (g[0] + g[2] / 2, 40), "right", "swap-card-without-t",
                       layout_index=3, cards=4)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: X not snapped right")
        aw = _swap_offered(sb, g, ["left"], ["Y", "C"], "card drop")
        pick_offered(sb, aw["left"], "Y")
        _swapped(sb, g, "Y", "left", "X", "right")


def s_swap_offer_none_half_to_quarter(sb_factory):
    """No swap between shapes: X from the left half onto Y in the top-right
    quarter opens the plain assist (the other quarters, C first)."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, "left", "topRight")
        quick_tile(sb, "X", "topRight")
        _no_swap(sb, ["topLeft", "bottomLeft", "bottomRight"], ["C", "Y"], "half onto a quarter")


def s_swap_offer_none_from_floating(sb_factory):
    """No swap for a floating window: X snapped from no zone onto Y in the
    right half opens the plain assist on the left half, C first."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, x_tiled=False)
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile X right")
        _no_swap(sb, ["left"], ["C", "Y"], "floating X")


def s_swap_offer_none_across_monitors(sb_factory):
    """No swap across monitors: X in Virtual-0's right half, sent on to
    Virtual-1's left half by Meta+Right, lands on Y there. The right half
    it left is another monitor's: the plain assist opens on Virtual-1."""
    with sb_factory(outputs=2) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("Y", g1[0] + 200, g1[1] + 150, 700, 450)
        quick_tile(sb, "Y", "left")
        sb.open_window("X", g0[0] + 200, g0[1] + 150, 700, 450)
        quick_tile(sb, "X", "right")
        sb.set_script_config(**SWAP_ON)
        sb.reconfigure()
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        w = sb.window("X")
        check(w["output"] == "Virtual-1" and near(rect(w["geo"]), zone_rect(g1, "left")),
              "setup: Meta+Right did not send X to Virtual-1's left half (%s on %s)" % (w["geo"], w["output"]))
        aw = _no_swap(sb, ["right"], ["Y"], "across monitors")
        check(near(rect(aw["right"]["geo"]), lit_rect(g1, "right")), "assist window at %s, expected Virtual-1's"
              " right half" % aw["right"]["geo"])
        check(not _badge_on(sb, aw["right"], 1, 0), "Y's card has the swap badge")


def s_swap_offer_built_in(sb_factory):
    """The swap offer is built into Snap Assist: with Snap Assist on and an
    old swapOffer=false left in kwinrc, Meta+Right onto Y offers Y first,
    with the badge, though C is more recent."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=dict(ASSIST_ON, swapOffer="false"))
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        aw = _swap_offered(sb, g, ["left"], ["Y", "C"], "Snap Assist alone")
        check(_badge_on(sb, aw["left"], 2, 0) and not _badge_on(sb, aw["left"], 2, 1),
              "the swap badge is not on Y's card alone")


def s_swap_offer_groups_on(sb_factory):
    """With snap groups on too: the swap works, and afterwards the swapped
    pair is a normal group (clicking X brings Y up behind it)."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=dict(SWAP_ON, snapGroups="true"))
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        aw = _swap_offered(sb, g, ["left"], ["Y", "C"], "Meta+Right")
        pick_offered(sb, aw["left"], "Y")
        _swapped(sb, g, "Y", "left", "X", "right")
        sb.probe("workspace.raiseWindow(win('C')); return 1")
        check(stacking(sb, "XYC")[-1] == "C", "setup: C is not on top (%s)" % stacking(sb, "XYC"))
        since = len(sb.log_text())
        click(sb, *zone_centre(g, "right"))
        check(wait_for(lambda: stacking(sb, "XYC")[-2:] == ["Y", "X"]),
              "clicking X did not bring Y up behind it: stacking %s" % stacking(sb, "XYC"))
        check(group_raises(sb, since), "no group raise logged")
        check(active_caption(sb) == "X", "active %s, expected X" % active_caption(sb))


# ---- auto swap -------------------------------------------------------------------

AUTO_ON = {"autoSwap": "true"}


def _auto_swapped(sb, g, x_from, x_to, what):
    """After X moved from `x_from` onto Y in `x_to`: Y tiled into `x_from`
    in KWin's tile, X still in `x_to` and still active, Y above C, one
    `auto swap` line that took, and no script warnings."""
    w = wait_for(lambda: (lambda y: y if y["tile"] is not None and near(rect(y["geo"]), zone_rect(g, x_from))
                          else None)(sb.window("Y")))
    check(w is not None and near(rect(w["tile"]), zone_rect(g, x_from)), "%s: Y at %s (tile %s), expected KWin's %s"
          " tile" % (what, sb.window("Y")["geo"], sb.window("Y")["tile"], x_from))
    x = sb.window("X")
    check(x["tile"] is not None and near(rect(x["geo"]), zone_rect(g, x_to)), "%s: X at %s, expected still %s"
          % (what, x["geo"], x_to))
    check(active_caption(sb) == "X", "%s: active %s, expected X" % (what, active_caption(sb)))
    check(stacking(sb, "YC").index("Y") > stacking(sb, "YC").index("C"), "%s: Y not raised over C (%s)"
          % (what, stacking(sb, "YXC")))
    lines = _auto_swap_lines(sb)
    check(lines == ["auto swap %s %s tiled" % (x_from, x_to)], "%s: auto swap lines %s" % (what, lines))
    warnings = script_warnings(sb)
    check(not warnings, "%s: Qt warnings from the script: %s" % (what, warnings))


def _auto_swap_lines(sb):
    """The script's "auto swap" debugLog lines so far, without the prefix."""
    mark = "[kde-snap-overlay] "
    return [line[line.index(mark) + len(mark):].strip() for line in sb.log_text().splitlines()
            if mark + "auto swap" in line]


def _no_auto_swap(sb, g, y_zone, what):
    """Nothing swapped: Y still in `y_zone`, no `auto swap` line."""
    time.sleep(0.8)
    y = sb.window("Y")
    check(y["tile"] is not None and near(rect(y["geo"]), zone_rect(g, y_zone)), "%s: Y at %s, expected still %s"
          % (what, y["geo"], y_zone))
    check(not _auto_swap_lines(sb), "%s: auto swap lines %s" % (what, _auto_swap_lines(sb)))


def s_auto_swap_halves_popup(sb_factory):
    """Auto swap, Snap Assist off: X in the left half dropped on the popup's
    right half lands on Y, and Y moves into the left half by itself; X keeps
    the focus and nothing lights."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=AUTO_ON)
        snap_via_popup(sb, "X", titlebar(sb, "X"), (g[0] + g[2] / 2, 40), "right", "auto-swap-popup")
        _auto_swapped(sb, g, "left", "right", "popup drop")
        check(not assist_windows(sb) and not assist_opens(sb), "an assist opened with Snap Assist off")


def s_auto_swap_kwin_edge(sb_factory):
    """Auto swap through KWin's own edge tiling, Snap Assist off."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=AUTO_ON)
        sb.drag([titlebar(sb, "X"), (g[0] + g[2] - 400, g[1] + 540), (g[0] + g[2] - 1, g[1] + 540)], hold_ms=600)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: KWin did not tile X right (%s)"
              % sb.window("X")["geo"])
        _auto_swapped(sb, g, "left", "right", "edge snap")


def s_auto_swap_keyboard_with_assist(sb_factory):
    """Auto swap through Meta+Right with Snap Assist on: the halves swap
    and, both filled, no assist opens. Meta+Left on X then swaps them
    back: Y's move was no snap of its own and its zone is known."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=dict(AUTO_ON, snapAssist="true"))
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        _auto_swapped(sb, g, "left", "right", "Meta+Right")
        time.sleep(0.5)
        check(not assist_windows(sb) and not assist_opens(sb), "an assist opened: %s" % assist_opens(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(wait_for(lambda: near(rect(sb.window("Y")["geo"]), zone_rect(g, "right"))
                       and near(rect(sb.window("X")["geo"]), zone_rect(g, "left"))),
              "Meta+Left did not swap back: X at %s, Y at %s" % (sb.window("X")["geo"], sb.window("Y")["geo"]))
        check(_auto_swap_lines(sb)[-1:] == ["auto swap right left tiled"], "lines %s" % _auto_swap_lines(sb))


def s_auto_swap_quarters_assist_rest(sb_factory):
    """Auto swap between quarters with Snap Assist on: X from the bottom-left
    quarter onto Y in the top-right one; Y moves to the bottom-left, then
    the assist opens on the two quarters still empty, with C, no swap."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, "bottomLeft", "topRight", config=dict(AUTO_ON, snapAssist="true"))
        quick_tile(sb, "X", "topRight")
        _auto_swapped(sb, g, "bottomLeft", "topRight", "quarters")
        _no_swap(sb, ["topLeft", "bottomRight"], ["C"], "after the auto swap")
        # Y's move is the script's own, no snap: one assist, X's, stays.
        time.sleep(0.6)
        opens = assist_opens(sb)
        check(len(opens) == 1 and " topRight " in opens[0], "assists opened: %s, expected X's alone" % opens)


def s_auto_swap_none(sb_factory):
    """No auto swap between shapes (X from the left half onto Y in the
    top-right quarter), from a floating window, or under a keep-above
    window: Y stays put each time."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, "left", "topRight", config=AUTO_ON)
        quick_tile(sb, "X", "topRight")
        _no_auto_swap(sb, g, "topRight", "half onto a quarter")
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=AUTO_ON, x_tiled=False)
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile X right")
        _no_auto_swap(sb, g, "right", "floating X")
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=AUTO_ON)
        sb.probe("win('Y').keepAbove = true; return 1")
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        check(near(rect(sb.window("X")["geo"]), zone_rect(g, "right")), "setup: Meta+Right did not tile X right")
        _no_auto_swap(sb, g, "right", "keep-above Y")


def s_auto_swap_none_across_monitors(sb_factory):
    """No auto swap across monitors: X in Virtual-0's right half, sent on to
    Virtual-1's left half by Meta+Right, lands on Y there; Y stays."""
    with sb_factory(outputs=2) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("Y", g1[0] + 200, g1[1] + 150, 700, 450)
        quick_tile(sb, "Y", "left")
        sb.open_window("X", g0[0] + 200, g0[1] + 150, 700, 450)
        quick_tile(sb, "X", "right")
        sb.set_script_config(**AUTO_ON)
        sb.reconfigure()
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        w = sb.window("X")
        check(w["output"] == "Virtual-1" and near(rect(w["geo"]), zone_rect(g1, "left")),
              "setup: Meta+Right did not send X to Virtual-1's left half (%s on %s)" % (w["geo"], w["output"]))
        _no_auto_swap(sb, g1, "left", "across monitors")


def s_auto_swap_groups_on(sb_factory):
    """With snap groups on: the auto swap brings up no group, and afterwards
    the swapped pair is a normal group (clicking X brings Y up behind it)."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        _swap_setup(sb, g, config=dict(AUTO_ON, snapGroups="true"))
        since = len(sb.log_text())
        sb.shortcut(KEY_LEFTMETA, KEY_RIGHT)
        _auto_swapped(sb, g, "left", "right", "Meta+Right")
        time.sleep(0.3)
        check(not group_raises(sb, since), "the auto swap brought a group up: %s" % group_raises(sb, since))
        sb.probe("workspace.raiseWindow(win('C')); return 1")
        check(stacking(sb, "XYC")[-1] == "C", "setup: C is not on top (%s)" % stacking(sb, "XYC"))
        since = len(sb.log_text())
        click(sb, *zone_centre(g, "right"))
        check(wait_for(lambda: stacking(sb, "XYC")[-2:] == ["Y", "X"]),
              "clicking X did not bring Y up behind it: stacking %s" % stacking(sb, "XYC"))
        check(group_raises(sb, since), "no group raise logged")


# ---- size-aware zones (sizeAwareZones) and auto swap's fit check ----------

SIZE_AWARE = {"sizeAwareZones": "true"}


def _log_lines(sb, what):
    """The script's debugLog lines containing `what`, without the prefix."""
    mark = "[kde-snap-overlay] "
    return [line[line.index(mark) + len(mark):].strip() for line in sb.log_text().splitlines()
            if mark + what in line]


def s_minsize_popup_quarters_refused(sb_factory):
    """Size-aware zones: a window with a 900x600 minimum (on 1920x1080) is
    too tall for every quarter and row: hovering the popup's top-right
    quarter lights no zone and shows no overlay, and a drop there snaps
    nothing; the left column (960x1080) still snaps it."""
    with sb_factory(outputs=1, script_config=SIZE_AWARE) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 200, 300, 950, 650, min_size=(900, 600))
        mins = sb.probe("var m = win('W').minSize; return [m.width, m.height]")["result"]
        check(mins == [900, 600], "setup: KWin reports minSize %s, expected 900x600" % mins)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g[0] + g[2] / 2, 40), "topRight", "minsize-quarter")
        check(o is None, "an overlay showed over a zone too small: %s" % (o and o["geo"]))
        check(w["tile"] is None, "W was tiled into the top-right quarter (tile %s)" % w["tile"])
        small = _log_lines(sb, "zones too small")
        check(small and small[-1].startswith("zones too small top,bottom,topLeft,topRight,bottomLeft,bottomRight"),
              "zones too small lines %s" % small)
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g[0] + g[2] / 2, 40), "left", "minsize-left")
        check(o is not None, "no overlay over the left column, which fits")
        check(w["tile"] is not None and near(rect(w["geo"]), zone_rect(g, "left")),
              "W not snapped into the left column (at %s)" % w["geo"])
        warnings = script_warnings(sb)
        check(not warnings, "Qt warnings from the script: %s" % warnings)


def s_minsize_off_by_default(sb_factory):
    """With the setting at its default (off), the same window snaps into
    the top-right quarter as in 2.2.0 (KWin tiles it; it spills over), and
    no zone is reported too small."""
    with sb_factory(outputs=1) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("W", 200, 300, 950, 650, min_size=(900, 600))
        p, o, w = snap_via_popup(sb, "W", titlebar(sb, "W"), (g[0] + g[2] / 2, 40), "topRight", "minsize-off")
        check(o is not None, "no overlay with the setting off")
        check(w["tile"] is not None, "W not tiled with the setting off (at %s)" % w["geo"])
        check(not _log_lines(sb, "zones too small"), "zones reported too small with the setting off")


def s_minsize_assist_card(sb_factory):
    """Size-aware zones and Snap Assist: A dropped on the top-left quarter
    of the bottom half + top quarters card leaves the top-right quarter
    (960x540, holding the cards) and the bottom half (1920x540). B, with a
    1000x300 minimum, is too wide for the quarter: a click on its card
    places nothing and keeps the assist, a drop on the quarter places
    nothing, a drag onto the bottom half places it there. C fits: a click
    places it in the quarter and the assist completes."""
    config = dict(ASSIST_ON, **SIZE_AWARE, **ALL_CARDS)
    with sb_factory(outputs=1, script_config=config) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 300, 500, 1050, 450, min_size=(1000, 300))
        sb.open_window("C", 360, 550, 700, 450)
        sb.open_window("A", 420, 600, 700, 450)
        snap_via_popup(sb, "A", titlebar(sb, "A"), (g[0] + g[2] / 2, 40), "topLeft", "minsize-assist",
                       layout_index=6, cards=7)
        check(near(rect(sb.window("A")["geo"]), zone_rect(g, "topLeft")), "setup: A not in the top-left quarter")
        aw = assist_on(sb, ["topRight", "bottom"])
        check(aw is not None, "assist windows %s, expected topRight and bottom" % sorted(assist_windows(sb)))
        order = offered(sb, ["A", "B", "C"], ["A"])
        unfit = _log_lines(sb, "assist unfit")
        check(unfit and json.loads(unfit[-1][len("assist unfit "):]) == [[c, ["topRight"] if c == "B" else []]
                                                                        for c in order],
              "assist unfit lines %s for cards %s" % (unfit, order))
        b_card = assist_card_centre(aw["topRight"], 2, order.index("B"))
        shot(sb, "minsize-assist-cards")
        click(sb, *b_card)
        time.sleep(0.5)
        check(sb.window("B")["tile"] is None, "a click on the Oversized card placed B")
        check(set(assist_windows(sb)) >= {"topRight", "bottom"}, "the assist ended after the click: %s"
              % sorted(assist_windows(sb)))
        # Dropped on the quarter it doesn't fit (beside the cards): nothing.
        tr = lit_rect(g, "topRight")
        sb.drag([b_card, (b_card[0], b_card[1] + 30), (tr[0] + 40, tr[1] + 40)], hold_ms=300)
        time.sleep(0.5)
        check(sb.window("B")["tile"] is None, "B placed in the quarter it doesn't fit")
        # Dragged onto the bottom half, which it fits: placed there.
        bottom = centre({"geo": dict(zip("xywh", zone_rect(g, "bottom")))})
        sb.drag([b_card, (b_card[0], b_card[1] + 200), bottom], hold_ms=300)
        b = wait_for(lambda: (lambda w: w if w["tile"] is not None else None)(sb.window("B")))
        check(b is not None and near(rect(b["geo"]), zone_rect(g, "bottom")),
              "B not placed in the bottom half (at %s)" % sb.window("B")["geo"])
        aw = wait_for(lambda: (lambda a: a if set(a) == {"topRight"} else None)(assist_windows(sb)))
        check(aw is not None, "after B: assist windows %s, expected topRight" % sorted(assist_windows(sb)))
        click(sb, *assist_card_centre(aw["topRight"], 1, 0))
        c = wait_for(lambda: (lambda w: w if w["tile"] is not None else None)(sb.window("C")))
        check(c is not None and near(rect(c["geo"]), zone_rect(g, "topRight")),
              "C not placed in the top-right quarter (at %s)" % sb.window("C")["geo"])
        check(wait_for(lambda: not assist_windows(sb)), "the assist did not complete")
        warnings = script_warnings(sb)
        check(not warnings, "Qt warnings from the script: %s" % warnings)


def s_minsize_auto_swap_fit_check(sb_factory):
    """Auto swap's fit check: Y, with a 1000x300 minimum, is too wide for
    the left half X leaves: with the check on it stays where it is; with
    it off (size-aware zones on or not) the two swap as in 2.2.0."""
    for config, swaps in (({"autoSwap": "true", "autoSwapFitCheck": "true"}, False),
                          ({"autoSwap": "true", "sizeAwareZones": "true"}, True)):
        with sb_factory(outputs=1) as sb:
            g = screen_of(sb, "Virtual-0")
            _swap_setup(sb, g, config=config, y_min=(1000, 300))
            right = sb.window("Y")["tile"]
            snap_via_popup(sb, "X", titlebar(sb, "X"), (g[0] + g[2] / 2, 40), "right", "minsize-swap")
            time.sleep(0.8)
            y = sb.window("Y")
            lines = _auto_swap_lines(sb)
            if swaps:
                check(y["tile"] is not None and near(rect(y["tile"]), zone_rect(g, "left")),
                      "%s: Y not swapped into the left half (tile %s)" % (config, y["tile"]))
                check(lines == ["auto swap left right tiled"], "%s: auto swap lines %s" % (config, lines))
            else:
                check(y["tile"] is not None and near(rect(y["tile"]), rect(right)),
                      "%s: Y moved (tile %s, was %s)" % (config, y["tile"], right))
                check(lines == ["auto swap left right too small for it"], "%s: auto swap lines %s" % (config, lines))


SCENARIOS = [
    s_side_by_side_each_screen,
    s_cross_monitor_drag,
    s_wide_window_off_centre,
    s_stacked_lower_below,
    s_stacked_lower_is_primary,
    s_cross_into_shared_edge,
    s_top_panel,
    s_retracted_never_visible,
    s_peek_unchanged,
    s_band_hugs_popup,
    s_half_quarters_card,
    s_seven_cards_band,
    s_rows_on_narrow_screen,
    s_rows_change_between_screens,
    s_cards_portrait_beside_landscape,
    s_cards_follow_rotation,
    s_cards_ultrawide,
    s_settings_apply_on_reconfigure,
    s_settings_extremes,
    s_card_order,
    s_none_closes_up,
    s_custom_card_drop,
    s_custom_card_per_monitor,
    s_custom_card_per_desktop,
    s_custom_card_nested,
    s_custom_card_floating,
    s_custom_card_stack,
    s_custom_card_stack_preview,
    s_custom_card_tile_deleted,
    s_custom_card_wraps,
    s_no_shadow_line,
    s_first_drag_no_flash,
    s_escape_never_snaps,
    s_maximized_held_drop,
    s_fixed_size_window,
    s_top_gap_max,
    s_offset_heights,
    s_mixed_scale,
    s_three_monitors_sweep,
    s_grid_is_per_monitor,
    s_per_output_desktops,
    s_per_output_wide_off_centre,
    s_desktop_switch_other_monitor,
    s_hotplug_mid_drag,
    s_meta_drag_cross,
    s_edge_highlight_ours,
    s_edge_highlight_dim_inactive,
    s_edge_highlight_script_removed,
    s_edge_highlight_default,
    s_edge_highlight_second_monitor,
    s_assist_popup_columns,
    s_assist_quadrants_moves_on,
    s_assist_drag_card_to_zone,
    s_assist_zone_gap,
    s_assist_drag_no_trail,
    s_assist_drag_slide_back,
    s_assist_drag_survives_refresh,
    s_assist_drag_dropped_when_cards_move,
    s_assist_click_empty_zone_ends,
    s_assist_off_by_default,
    s_assist_drag_card_elsewhere,
    s_assist_scroll_bar,
    s_assist_escape_cancel_no_assist,
    s_assist_escape_cancel_crossed,
    s_assist_escape_after_resnap,
    s_assist_escape_closes,
    s_assist_kwin_edge_snap,
    s_assist_meta_arrow,
    s_assist_restore_into_zone_not_a_snap,
    s_assist_tiled_as_it_opens_not_a_snap,
    s_assist_successive_snaps,
    s_assist_other_monitor_windows_not_offered,
    s_assist_per_output_desktops,
    s_assist_per_output_desktops_pick,
    s_assist_other_monitor_retile_keeps,
    s_assist_ffm_cross_to_cards,
    s_assist_ffm_hover_other_windows,
    s_assist_ffm_hover_dialog,
    s_assist_ffm_click_other_window_ends,
    s_assist_ffm_click_snapped_after_pick,
    s_assist_ffm_quick_click_ends,
    s_assist_ffm_autoraise_ends,
    s_assist_click_other_window_works,
    s_assist_desktop_switch_ends,
    s_assist_dim_inactive,
    s_assist_windows_on_assist_desktop_only,
    s_assist_windows_on_assist_desktop_only_per_output,
    s_assist_minimized_offered_window,
    s_assist_ends_when_snapped_minimized,
    s_assist_ends_when_snapped_moves_desktop,
    s_assist_layered_quarter_over_half,
    s_assist_layered_three_layers,
    s_assist_under_maximized,
    s_assist_under_fullscreen,
    s_assist_under_maximized_quarters,
    s_assist_card_splits_half,
    s_assist_card_over_quarter,
    s_assist_scope_all_desktops,
    s_assist_scope_every_screen,
    s_assist_include_minimized,
    s_assist_defaults_unchanged,
    s_assist_stale_tile_listing,
    s_assist_placed_window_closes,
    s_assist_thumbnails_freed,
    s_assist_snap_chain_timing,
    s_assist_pick_during_arrival,
    s_assist_click_on_rebuilt_cards,
    s_assist_offered_closes_during_arrival,
    s_assist_placed_offered_closes_during_arrival,
    s_assist_next_monitor_slow_client,
    s_assist_follows_split_resize,
    s_assist_rule_kept_maximized_refused,
    s_assist_occupier_leaves_relights,
    s_assist_placed_focused_closes,
    s_assist_reconfigure_refreshes_offer,
    s_assist_new_window_offered,
    s_assist_dragged_window_closes,
    s_assist_snapped_closes_mid_drag,
    s_assist_snapped_closes_in_settle,
    s_assist_snapped_minimized_in_settle,
    s_assist_setting_off_mid_assist,
    s_assist_setting_off_in_settle,
    s_group_raise_on_click,
    s_group_ffm_hover_no_raise,
    s_group_covered_layer,
    s_group_two_pairs,
    s_group_pair_over_pair,
    s_group_pinned_window,
    s_group_reopened_rejoins,
    s_group_sent_away,
    s_group_opened_for_sent_away,
    s_group_layout_over_pair,
    s_group_dismissed_alone,
    s_group_other_desktop_untouched,
    s_group_other_screen_untouched,
    s_group_keep_above_stays,
    s_unload_survives,
    s_group_off_by_default,
    s_group_no_raise_on_side_effects,
    s_group_precision_cycles,
    s_swap_offer_halves_popup,
    s_swap_offer_halves_kwin_edge,
    s_swap_offer_keyboard,
    s_swap_offer_quarters,
    s_swap_offer_ignored_keeps_stack,
    s_swap_offer_other_cards_follow,
    s_swap_offer_needs_snap_assist,
    s_swap_offer_card_without_t,
    s_swap_offer_none_half_to_quarter,
    s_swap_offer_none_from_floating,
    s_swap_offer_none_across_monitors,
    s_swap_offer_built_in,
    s_swap_offer_groups_on,
    s_auto_swap_halves_popup,
    s_auto_swap_kwin_edge,
    s_auto_swap_keyboard_with_assist,
    s_auto_swap_quarters_assist_rest,
    s_auto_swap_none,
    s_auto_swap_none_across_monitors,
    s_auto_swap_groups_on,
    s_minsize_popup_quarters_refused,
    s_minsize_off_by_default,
    s_minsize_assist_card,
    s_minsize_auto_swap_fit_check,
    s_popup_off_drag,
    s_popup_off_meta_arrow,
    s_popup_off_edge_snap,
    s_popup_off_escape_cancel,
]


# ---- Joint tests with Window Geometry Restore ----
# Run with --with-wgr PATH (WGR's package: metadata.json and contents/, e.g.
# ~/Projects/window-geometry-restore/src). Each test window gets its own app
# id, which is what WGR remembers a window by. Not part of the default run:
# KDE Snap Overlay never depends on WGR.
WGR = None


def joint_sandbox(sb_factory, **wgr_config):
    return sb_factory(outputs=1, script_config=ASSIST_ON,
                      extra_scripts=[(WGR, {"debug": "true", **wgr_config})])


def wait_tile(sb, caption, zone_geo, timeout=6.0):
    def there():
        w = sb.window(caption)
        return w["tile"] is not None and near(rect(w["geo"]), zone_geo)
    return wait_for(there, timeout)


def no_new_assist(sb, opened, wait=1.0):
    time.sleep(wait)
    return not assist_windows(sb) and len(assist_opens(sb)) == opened


def s_joint_wgr_reopen_into_tile(sb_factory):
    """WGR reopening an app into the quick tile it was closed in (with a
    zone left empty): it lands there, and Snap Assist does not open (a
    restore, not a snap)."""
    with joint_sandbox(sb_factory) as sb:
        g = screen_of(sb, "Virtual-0")
        sb.open_window("B", 1100, 200, 600, 400, app_id="kso.beta")
        sb.open_window("A", 300, 250, 700, 450, app_id="kso.alpha")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "setup: Meta+Left on A opened no assist")
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the click left the assist open")
        time.sleep(1.0)  # WGR notes the tile
        sb.close_window("A")
        time.sleep(0.5)
        opened = len(assist_opens(sb))
        sb.open_window("A", 0, 0, 0, 0, app_id="kso.alpha", place=False)
        check(wait_tile(sb, "A", zone_rect(g, "left")),
              "setup: WGR did not reopen A in the left half (A at %s, tile %s)"
              % (sb.window("A")["geo"], sb.window("A")["tile"]))
        check(no_new_assist(sb, opened), "WGR reopening A into its tile opened Snap Assist: %s"
              % assist_opens(sb)[opened:])


def s_joint_wgr_maximize_round_trip(sb_factory):
    """WGR's "back into its tile after a maximize" (restoreMaximizedTile):
    restored by Meta+PgUp and by a title-bar double-click, A is back in the
    left half with no Snap Assist; a fast Meta+drag off the top while
    maximized brings it out floating, not maximized again; Meta+Left on the
    maximized A is the user's snap and opens Snap Assist; closed maximized
    and reopened, restoring it puts it back with no Snap Assist either."""
    with joint_sandbox(sb_factory) as sb:
        g = screen_of(sb, "Virtual-0")
        left = zone_rect(g, "left")
        sb.open_window("B", 1100, 200, 600, 400, app_id="kso.beta")
        sb.open_window("A", 300, 250, 700, 450, app_id="kso.alpha")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(assist_on(sb, ["right"]) is not None, "setup: Meta+Left on A opened no assist")
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the click left the assist open")

        def double_click_title():
            w = sb.window("A")
            sb.pointer.move(w["geo"]["x"] + w["geo"]["w"] // 2, w["geo"]["y"] + 12)
            time.sleep(0.05)
            for _ in range(2):
                sb.pointer.button(True)
                time.sleep(0.03)
                sb.pointer.button(False)
                time.sleep(0.06)
            time.sleep(0.6)

        for how, toggle in (("Meta+PgUp", lambda: sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)),
                            ("title-bar double-click", double_click_title)):
            toggle()
            check(near(rect(sb.window("A")["geo"]), g), "setup: %s did not maximize A" % how)
            opened = len(assist_opens(sb))
            toggle()
            check(wait_tile(sb, "A", left), "A not back in the left half after %s (needs WGR's "
                  "restoreMaximizedTile; A at %s)" % (how, sb.window("A")["geo"]))
            check(no_new_assist(sb, opened), "restoring A (%s) opened Snap Assist: %s"
                  % (how, assist_opens(sb)[opened:]))

        # A fast Meta+drag off the top (one big jump) while maximized: out
        # floating at 700x450, not tile-sized and not maximized again.
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.8)
        check(near(rect(sb.window("A")["geo"]), g), "setup: A not maximized for the drag")
        sb.drag([(960, 300), (960, 700)], steps=1, hold_ms=500, meta=True)
        time.sleep(0.5)
        w = sb.window("A")
        check(not near(rect(w["geo"]), g), "a fast Meta+drag left A maximized (%s)" % w["geo"])
        check((w["geo"]["w"], w["geo"]["h"]) == (700, 450),
              "a fast Meta+drag brought A out at %dx%d, expected its floating 700x450"
              % (w["geo"]["w"], w["geo"]["h"]))
        quick_tile(sb, "A", "left")
        if assist_on(sb, ["right"]) is not None:
            click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
            check(wait_for(lambda: not assist_windows(sb)), "setup: the click left the assist open")
        time.sleep(1.0)

        # Meta+Left on the maximized A, back into the left half: the
        # user's own snap, so Snap Assist opens (as in 2.0.0).
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.8)
        check(near(rect(sb.window("A")["geo"]), g), "setup: A not maximized for Meta+Left")
        opened = len(assist_opens(sb))
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(wait_tile(sb, "A", left), "Meta+Left on the maximized A did not tile it left (%s)" % sb.window("A")["geo"])
        check(assist_on(sb, ["right"]) is not None and len(assist_opens(sb)) == opened + 1,
              "Meta+Left on the maximized A opened no Snap Assist: %s" % assist_opens(sb)[opened:])
        click(sb, g[0] + g[2] - 40, g[1] + g[3] - 40)
        check(wait_for(lambda: not assist_windows(sb)), "setup: the click left the assist open")
        time.sleep(1.0)

        # Closed while maximized, reopened maximized; restoring it returns it.
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=1.0)
        sb.close_window("A")
        time.sleep(0.5)
        opened = len(assist_opens(sb))
        sb.open_window("A", 0, 0, 0, 0, app_id="kso.alpha", place=False)
        check(wait_for(lambda: near(rect(sb.window("A")["geo"]), g), 6.0),
              "reopened A is not maximized (at %s)" % sb.window("A")["geo"])
        check(no_new_assist(sb, opened), "reopening A maximized opened Snap Assist: %s" % assist_opens(sb)[opened:])
        sb.shortcut(KEY_LEFTMETA, KEY_PAGEUP, settle=0.6)
        check(wait_tile(sb, "A", left), "reopened A not back in the left half on restore (at %s)"
              % sb.window("A")["geo"])
        check(no_new_assist(sb, opened), "restoring the reopened A opened Snap Assist: %s" % assist_opens(sb)[opened:])


def s_joint_wgr_reopen_on_other_monitor(sb_factory):
    """Two monitors: A closed in the left half of the second one, reopened
    while the first is active (KWin opens it there). WGR moves it to the
    second monitor and tiles it once its frame arrives, after KWin has
    announced it: still a restore, so no Snap Assist."""
    with sb_factory(outputs=2, script_config=ASSIST_ON,
                    extra_scripts=[(WGR, {"debug": "true"})]) as sb:
        g0, g1 = screen_of(sb, "Virtual-0"), screen_of(sb, "Virtual-1")
        sb.open_window("C", g0[0] + 300, g0[1] + 200, 600, 400, app_id="kso.gamma")
        sb.open_window("B", g1[0] + 1100, g1[1] + 200, 600, 400, app_id="kso.beta")
        sb.open_window("A", g1[0] + 300, g1[1] + 250, 700, 450, app_id="kso.alpha")
        sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
        check(wait_tile(sb, "A", zone_rect(g1, "left")), "setup: Meta+Left did not tile A on the second monitor (%s)"
              % sb.window("A")["geo"])
        if assist_on(sb, ["right"]) is not None:
            click(sb, g1[0] + g1[2] - 40, g1[1] + g1[3] - 40)
            check(wait_for(lambda: not assist_windows(sb)), "setup: the click left the assist open")
        time.sleep(1.0)
        sb.close_window("A")
        click(sb, *centre(sb.window("C")))
        check(active_caption(sb) == "C" and sb.state()["active"] == "Virtual-0",
              "setup: C on the first monitor is not active (%s, %s)" % (active_caption(sb), sb.state()["active"]))
        time.sleep(0.5)
        opened = len(assist_opens(sb))
        sb.open_window("A", 0, 0, 0, 0, app_id="kso.alpha", place=False)
        check(wait_tile(sb, "A", zone_rect(g1, "left")),
              "setup: WGR did not reopen A in the second monitor's left half (A at %s, tile %s)"
              % (sb.window("A")["geo"], sb.window("A")["tile"]))
        check(no_new_assist(sb, opened), "WGR reopening A into its tile on the other monitor opened Snap Assist: %s"
              % assist_opens(sb)[opened:])


def s_joint_wgr_reopen_rejoins_group(sb_factory):
    """A left + B right are a remembered pair; B closed and reopened by WGR
    into its tile is A's partner again."""
    with sb_factory(outputs=1, script_config=dict(GROUPS_ON, snapGroupsRemember="true"),
                    extra_scripts=[(WGR, {"debug": "true"})]) as sb:
        g = screen_of(sb, "Virtual-0")
        for c, z, app in (("A", "left", "kso.alpha"), ("B", "right", "kso.beta")):
            sb.open_window(c, 300, 200, 700, 450, app_id=app)
            quick_tile(sb, c, z)
            sb.settle(0.4)
        time.sleep(1.0)  # WGR notes the tile
        sb.close_window("B")
        time.sleep(0.5)
        sb.open_window("B", 0, 0, 0, 0, app_id="kso.beta", place=False)
        check(wait_tile(sb, "B", zone_rect(g, "right")), "setup: WGR did not reopen B right (%s)" % sb.window("B")["geo"])
        sb.settle(0.5)
        sb.open_window("C", 200, 150, 1400, 700, app_id="kso.gamma")
        _bring(sb, "A", "ABC", ["A", "B"])


JOINT_SCENARIOS = [s_joint_wgr_reopen_rejoins_group, s_joint_wgr_reopen_into_tile, s_joint_wgr_maximize_round_trip, s_joint_wgr_reopen_on_other_monitor]


def main():
    global SHOTS, WGR
    ap = argparse.ArgumentParser(description="Multi-monitor scenarios against a real, headless KWin.")
    ap.add_argument("-k", default="", metavar="TEXT", help="run only scenarios whose name contains TEXT")
    ap.add_argument("--list", action="store_true", help="list the scenarios and exit")
    ap.add_argument("--shots", metavar="DIR", help="save screenshots of key moments into DIR")
    ap.add_argument("--keep", action="store_true", help="keep each sandbox folder (logs, probes)")
    ap.add_argument("--with-wgr", metavar="PATH",
                    help="run only the joint tests with Window Geometry Restore's package at PATH")
    a = ap.parse_args()
    SHOTS = Path(a.shots) if a.shots else None

    WGR = Path(a.with_wgr).expanduser() if a.with_wgr else None
    selected = [s for s in (JOINT_SCENARIOS if WGR else SCENARIOS) if a.k in s.__name__]
    if a.list:
        for s in selected:
            summary = " ".join((s.__doc__ or "").split()).split(". ")[0]
            print("%-32s %s" % (s.__name__, summary))
        return
    if not selected:
        sys.exit("no scenario matches -k %r (see --list)" % a.k)
    missing = missing_requirements()
    if missing:
        sys.exit("missing: %s\nRun dev/setup-container.sh inside the dev container." % ", ".join(missing))

    def factory(**kw):
        return Sandbox(keep=a.keep, **kw)

    failed = 0
    for s in selected:
        t = time.time()
        try:
            s(factory)
            print("PASS  %-36s %5.1fs" % (s.__name__, time.time() - t), flush=True)
        except Fail as e:
            failed += 1
            print("FAIL  %-36s %5.1fs  %s" % (s.__name__, time.time() - t, e), flush=True)
        except Exception:
            failed += 1
            print("ERROR %-36s %5.1fs\n%s" % (s.__name__, time.time() - t, traceback.format_exc()), flush=True)
    print(json.dumps({"ran": len(selected), "failed": failed}))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
