"""Seeded random stress for Snap Assist, run against a real, headless KWin.

Each run starts one sandbox (tests/kwin/sandbox.py) with Snap Assist on and
takes `--steps` random steps from a weighted mix of what a person does
around it (ACTIONS): snaps through the popup, KWin's edge tiling and the
keyboard, Escape-cancelled drags, card clicks and drags, clicks on the lit
zones and on other windows, pointer sweeps (focus follows mouse), windows
opening, closing, (un)minimizing and (un)maximizing (as their apps do), slow
apps (a card's window frozen for up to 400 ms as it is picked), desktop
switches and reconfigures. After every step it checks the assist's
invariants (Run.problems) against KWin's window list and the script's
debugLog, allowing for the documented waits.

A failing run prints its seed, the step, the failing invariants and the
step log, and keeps its sandbox (kwin.log, steps.txt). `--seed N` replays a
run: every step draws the same random numbers, so the steps are the same as
long as KWin answers the same (its timing can still differ).

`--endurance N` replaces the random steps with N assist cycles (snap, pick
the first card, the assist done) and then N window cycles (open one, close
it), with the same invariants after every step. After every ENDURANCE_EVERY
cycles it records KWin's resident memory, the assist windows KWin has and
the script's bookkeeping sizes (its `sizes` debugLog line); every sizes line
must stay within the windows KWin has, with nothing kept for an assist
outside one, and the memory must not grow steadily (rss_problem).

Usage: see tests/kwin/README.md (python3 -I tests/kwin/stress.py --help).
"""

import argparse
import json
import os
import random
import re
import signal
import shutil
import sys
import time
import traceback
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sandbox import (KEY_DOWN, KEY_ESC, KEY_LEFT, KEY_LEFTMETA, KEY_LEFTSHIFT, KEY_PAGEUP,  # noqa: E402
                     KEY_RIGHT, KEY_UP, Sandbox, missing_requirements)
from scenarios import (ASSIST_TITLE, Fail, assist_card_centre, contains, lit_rect, near, rect,  # noqa: E402
                       snap_via_popup, zone_frac, zone_rect)

ZONES = ["left", "right", "top", "bottom", "topLeft", "topRight", "bottomLeft", "bottomRight"]

# The action mix: (action, weight). A card action with no assist open is a
# popup snap instead (which opens one); any other action that cannot run
# (no window for it, too many or too few windows) opens a window when fewer
# than two are on screen, else waits.
ACTIONS = [
    ("popup_snap", 10),
    ("edge_snap", 5),
    ("meta_arrow", 8),
    ("meta_shift_arrow", 3),
    ("escape_drag", 3),
    ("click_card", 12),
    ("slow_pick", 3),
    ("drag_card", 8),
    ("click_empty_zone", 3),
    ("click_window", 5),
    ("raise_tiled", 5),
    ("sweep", 4),
    ("open_window", 4),
    ("close_window", 3),
    ("minimize", 4),
    ("maximize", 3),
    ("switch_desktop", 3),
    ("reconfigure", 2),
    ("wait", 6),
]
CARD_ACTIONS = ("click_card", "slow_pick", "drag_card", "click_empty_zone")

# At most 7 windows: 6 cards at most, which fit a quarter without scrolling.
MAX_WINDOWS, MIN_WINDOWS, START_WINDOWS = 7, 2, 4
# How long an invariant may take to hold after a step: the 150 ms settle
# wait, the 300 ms arrival wait and KWin's own work, with room for a loaded
# machine. It starts afresh while the problems change (Run.check), so a
# real lag of 3 to 6 s passes here: the scenarios hold the real timing.
SETTLE = 3.0
# slow_pick: the longest a card's window is frozen (SIGSTOP) as it is picked.
FREEZE_MS = 400

OPEN_RE = re.compile(r"\[kde-snap-overlay\] assist open (\S+) (\S+) zones=(\S*) windows=(\d+) screen=(\S+)")
END_RE = re.compile(r"\[kde-snap-overlay\] assist end (\S+)")
PLACE_RE = re.compile(r"\[kde-snap-overlay\] assist place (\S+) (tiled|refused)")
OFFER_MARK = "[kde-snap-overlay] assist offer "
# The empty zones of each offer in its order: the first holds the cards
# (with a swap offer, the zone the snapped window left comes first).
ZONES_RE = re.compile(r"\[kde-snap-overlay\] assist zones (\S*)")
SIZES_RE = re.compile(r"\[kde-snap-overlay\] sizes (\S+) ((?:\w+=\d+ ?)+)")
GROUP_RE = re.compile(r"\[kde-snap-overlay\] group raise (.+) \+ (\d+)\s*$")
# --groups: a group remembered, [caption, zone] for each of its windows.
MADE_MARK = "[kde-snap-overlay] group of "
# --groups: what the watcher (DRAG_JS) logs, so a group raise can be placed
# against a drag and the activations of a step.
DRAG_RE = re.compile(r"KSODRAG (start|end) ")
ACTIVE_RE = re.compile(r"KSOACTIVE (.*?)\s*$")
# What the script keeps for the open assist (cleared when it ends).
ASSIST_SIZES = ("assistWindows", "assistBadges", "assistPlaced", "assistExcluded", "assistEmpty")

# --endurance: a record every ENDURANCE_EVERY cycles. KWin's resident memory
# fails the run only when, after the first ENDURANCE_EVERY cycles of a phase,
# it grows at every record and by more than RSS_GROWTH_KB (see rss_problem).
ENDURANCE_EVERY = 50
RSS_GROWTH_KB = 16 * 1024

# Everything the invariants read, in one probe: screens with the desktop
# each shows, every window in stacking order (bottom first), the active one.
WORLD_JS = """
    var s = workspace.screens.map(function (o) {
        var d = workspace.currentDesktopForScreen(o);
        return {name: o.name, geo: g(o.geometry), desktop: d ? d.name : null};
    });
    var w = workspace.stackingOrder.map(function (x) {
        return {caption: x.caption, geo: g(x.frameGeometry), output: x.output ? x.output.name : null,
                tile: x.tile ? g(x.tile.absoluteGeometry) : null, minimized: x.minimized,
                desktops: x.onAllDesktops ? ['*'] : x.desktops.map(function (d) { return d.name; })};
    });
    return {screens: s, windows: w, active: workspace.activeWindow ? workspace.activeWindow.caption : null,
            desktops: workspace.desktops.length, cursor: [workspace.cursorPos.x, workspace.cursorPos.y]};
"""


# --groups: a script that stays loaded and logs every interactive move or
# resize starting and ending ("KSODRAG start|end <caption>") and every
# activation ("KSOACTIVE <caption>"), in kwin.log's order with the script's
# own lines.
DRAG_JS = """
function hook(w) {
    w.interactiveMoveResizeStarted.connect(function () { print('KSODRAG start ' + w.caption) });
    w.interactiveMoveResizeFinished.connect(function () { print('KSODRAG end ' + w.caption) });
}
workspace.stackingOrder.forEach(hook);
workspace.windowAdded.connect(hook);
workspace.windowActivated.connect(function (w) { print('KSOACTIVE ' + (w ? w.caption : '')) });
print('KSODRAG ready');
"""


def top_layer(zone, tiled):
    """main.js topLayer: of `tiled` ((caption, zone) from the top of the
    stack), those whose zone overlaps no zone above them, `zone` on top."""
    above, kept = [zone], []
    for cap, z in tiled:
        if not any(zones_overlap(a, z) for a in above):
            kept.append(cap)
        above.append(z)
    return kept


class StressFail(AssertionError):
    pass


def zones_overlap(a, b):
    """Whether two quick zones share area (main.js zonesOverlap)."""
    ax0, ax1, ay0, ay1 = zone_frac(a)
    bx0, bx1, by0, by1 = zone_frac(b)
    return ax0 < bx1 and bx0 < ax1 and ay0 < by1 and by0 < ay1


def inside(inner, outer):
    x, y, w, h = inner
    ox, oy, ow, oh = outer
    return x >= ox and y >= oy and x + w <= ox + ow and y + h <= oy + oh


def on_desktop(w, desktop):
    return "*" in w["desktops"] or desktop in w["desktops"]


def reading_key(zone):
    """main.js readingOrder: top to bottom, then left to right."""
    x0, _, y0, _ = zone_frac(zone)
    return (y0, x0)


def bad_line(line):
    """A kwin.log line that is a script error or warning: what
    scenarios.script_warnings looks for (Qt naming one of the script's own
    files, thumbnail complaints), any JS exception, and a script log line
    reporting an error."""
    if any(m in line for m in ("KSOPROBE", "KSOCONFIG", "KSOWATCH", "KSODRAG", "KSOACTIVE")):
        return False
    # KWin's own scripted effects run without a file name; the script's
    # errors always name its file. KWin 6.8's maximize effect throws at
    # some maximizes (effects/maximize/contents/code/main.js:99 retargets
    # maximizeAnimation2, which it never sets; see docs/kwin-notes.md).
    if line.startswith("<Unknown File>:"):
        return False
    low = line.lower()
    return ("/kde-snap-overlay/contents/" in line or "thumbnail" in low or "QSGTexture" in line
            or any(e in line for e in ("TypeError", "ReferenceError", "RangeError", "SyntaxError"))
            or ("[kde-snap-overlay]" in line and "error" in low))


def pick(seq, u):
    """The element of `seq` that u in [0, 1) falls on, or None."""
    return seq[min(int(u * len(seq)), len(seq) - 1)] if seq else None


class Run:
    def __init__(self, sb, seed, ffm, per_output, verbose=False, groups=False):
        self.sb = sb
        self.seed = seed
        self.rng = random.Random(seed)
        self.ffm = ffm
        self.per_output = per_output
        self.verbose = verbose
        self.windows = []        # our test windows' captions, in opening order
        self.serial = 0
        self.steps = []          # the step log
        self.pos = 0             # kwin.log read up to here
        self.config = {"snapAssist": True, "snapAssistScope": 0, "snapAssistMinimized": False, "autoSwap": False}
        # (log offset from which it applies, config, offset from which it
        # applies to an offer: see config_at)
        self.configs = [(0, dict(self.config), 0)]
        self.assist = None       # the open assist, as seen in the log (see on_open)
        self.last_snap = None    # the latest snap a step made: {caption, zone, screen}
        self.pending = []        # placements logged, not yet seen in their tile
        self.target = None       # the window the current step's card offers
        self.expect = []         # this step's own checks: callables(world) -> problem or None
        self.sticky = []         # problems seen in the log this step (they never go away)
        self.ended = []          # (assist, reason) ends seen this step
        self.stats = Counter()
        # Windows whose desktops changed while tiled (an assist bringing one
        # here, a drag across monitors with per-output desktops): KWin keeps
        # them listed in their tile of the desktop they left, and its own
        # quick tiling there then does nothing (see stale_kwin_tile).
        self.desktops_seen = {}
        self.stale = set()
        # The open assist and its cards as the current step read them.
        self.read_assist, self.read_offer = None, None
        self.n = 0               # the current step's number
        self.sizes = None        # the latest `sizes` line: {name: count}
        self.records = []        # --endurance: one dict per record
        self.clients = {}        # caption -> its client process
        self.frozen = {}         # caption -> when its client is thawed (time.time())
        self.handoff = None      # (assist, "close" | "minimize"): this step took the focus holder away
        self.groups = groups     # --groups: snap groups on
        self.kind = None         # the current step's action
        self.in_drag = False     # between a KSODRAG start and end line
        self.step_groups = []    # this step's group raises: (trigger caption, members)
        self.step_active = []    # this step's activations (KSOACTIVE)
        # The groups remembered, newest first: (number, maker, {caption: (zone,
        # screen, desktops)} as snapped together). As Logic.groupsNow and addGroup.
        self.made = []
        self.made_n = 0

    # ---- KWin's state and the log ----------------------------------------------

    def world(self):
        return self.sb.probe(WORLD_JS)["result"]

    def snapshot(self):
        """KWin's state and the log up to that probe's line: what the script
        logged before KWin answered, so the two agree."""
        self.thaw()
        world = self.world()
        text = self.sb.log_text()
        cut = text.rfind("KSOPROBE ")
        cut = text.find("\n", cut) + 1 if cut >= 0 else len(text)
        self.consume(text[:cut], world)
        return world

    def config_at(self, pos, offer=False):
        """The config in force at log offset `pos`: from the reconfigure
        watcher's "fired" line on, our handler having run just before it.
        For an offer, from the watcher's "ready" line on: our handler
        refreshes the offer (logged just before "fired"), so the offer it
        leaves is the new config's either way, and one logged inside KWin's
        200 ms reconfigure delay is replaced by it if the new config
        differs."""
        cfg = self.configs[0][1]
        for at, c, offer_at in self.configs:
            if (offer_at if offer else at) <= pos:
                cfg = c
        return cfg

    def consume(self, text, world):
        """Fold the script's log lines since the last snapshot into the
        model of the open assist."""
        at = self.pos
        for line in text[self.pos:].splitlines(keepends=True):
            where, at = at, at + len(line)
            if bad_line(line):
                self.sticky.append("kwin.log: " + line.strip()[:400])
            if "[kde-snap-overlay] auto swap " in line:
                tiled = line.rstrip().endswith(" tiled")
                self.stats["auto swap" if tiled else "auto swap refused"] += 1
                if tiled:
                    self.on_auto_swap(line)
                continue
            m = OPEN_RE.search(line)
            if m:
                self.on_open(m.groups(), where)
                if " swap=" in line:
                    self.stats["swap offer"] += 1
                continue
            m = ZONES_RE.search(line)
            if m:
                if self.assist is not None:
                    self.assist["order"] = m.group(1).split(",")
                continue
            m = END_RE.search(line)
            if m:
                self.on_end(m.group(1), world)
                continue
            m = PLACE_RE.search(line)
            if m:
                self.on_place(m.group(1), m.group(2) == "tiled", world)
                continue
            i = line.find(MADE_MARK)
            if i >= 0:
                self.on_group_made(json.loads(line[i + len(MADE_MARK):]), world)
                continue
            m = GROUP_RE.search(line)
            if m:
                self.on_group(m.group(1), int(m.group(2)))
                continue
            m = DRAG_RE.search(line)
            if m:
                self.in_drag = m.group(1) == "start"
                continue
            m = ACTIVE_RE.search(line)
            if m:
                self.step_active.append(m.group(1))
                continue
            m = SIZES_RE.search(line)
            if m:
                self.on_sizes(m.group(1), dict((k, int(v)) for k, v in
                                               (kv.split("=") for kv in m.group(2).split())))
                continue
            i = line.find(OFFER_MARK)
            if i >= 0:
                self.on_offer(json.loads(line[i + len(OFFER_MARK):]), where)
        self.pos = len(text)
        for w in world["windows"]:
            before = self.desktops_seen.get(w["caption"])
            if before and before[0] != w["desktops"] and before[1]:
                self.stale.add(w["caption"])
            self.desktops_seen[w["caption"]] = (w["desktops"], w["tile"] is not None)
        a = self.assist
        if a is not None and not a["seen"]:
            # First seen open: whatever has the focus now had it when it
            # opened (opening activates nothing), and the desktop it shows.
            a["seen"] = True
            a["holder"] = world["active"]
            screen = {s["name"]: s for s in world["screens"]}.get(a["screen"])
            a["desktop"] = screen["desktop"] if screen else None

    def on_open(self, groups, where):
        source, zone, zones, count, screen = groups
        self.stats["open"] += 1
        if not self.config_at(where)["snapAssist"]:
            self.sticky.append("an assist opened (%s %s) with Snap Assist off" % (source, zone))
        if self.assist is not None:
            self.sticky.append("an assist opened over an open one with no 'assist end' logged")
        # The latest snap a step made, in this zone on this screen; one snap
        # opens one assist at most, so the open uses it up.
        snap = self.last_snap
        snapped = snap["caption"] if snap and (snap["zone"], snap["screen"]) == (zone, screen) else None
        if snapped is None:
            self.sticky.append("an assist opened (%s %s on %s) for no snap of ours (latest snap %s)"
                               % (source, zone, screen, snap))
        self.last_snap = None
        self.assist = {"source": source, "zone": zone, "screen": screen, "snapped": snapped,
                       "zones": zones.split(","), "seen": False, "holder": None, "desktop": None,
                       "placed": [], "may": set(), "offer": None, "offer_cfg": None}

    def on_end(self, reason, world):
        a = self.assist
        self.stats["end " + reason] += 1
        if a is None:
            self.sticky.append("'assist end %s' logged with no assist open" % reason)
            return
        self.ended.append((a, reason))
        self.assist = None
        # Completion activates the last window placed that is still shown
        # there (focus follows mouse may move the focus on at once).
        if reason == "done" and not self.ffm:
            wins = {w["caption"]: w for w in world["windows"]}
            sg = self.screen_geo(world, a["screen"])
            shown = [c for c in a["placed"] if c in wins and not wins[c]["minimized"]
                     and on_desktop(wins[c], a["desktop"]) and sg and wins[c]["tile"]
                     and any(near(rect(wins[c]["tile"]), zone_rect(sg, z)) for z in ZONES)]
            if shown and world["active"] != shown[-1]:
                self.sticky.append("the assist completed but %s is active, expected the last placed %s (placed %s)"
                                   % (world["active"], shown[-1], a["placed"]))

    def on_place(self, zone, tiled, world):
        a = self.assist
        if not tiled:
            # Our test windows are resizable and never kept anywhere by a rule.
            self.stats["refused"] += 1
            self.sticky.append("KWin refused to tile %s into %s" % (self.target, zone))
            return
        self.stats["place"] += 1
        if a is None:
            self.sticky.append("'assist place %s' logged with no assist open" % zone)
            return
        a["placed"].append(self.target)
        # Whether the cards changed between the step reading them and this
        # placement (another assist, or a refresh): only then may the window
        # placed differ from the card's (placement_problems).
        changed = a is not self.read_assist or a["offer"] != self.read_offer
        self.pending.append({"assist": a, "zone": zone, "target": self.target, "changed": changed,
                             "screen_geo": self.screen_geo(world, a["screen"])})

    def on_auto_swap(self, line):
        """`auto swap <from> <to> tiled`: the window right under the one
        snapped into <to> went into <from>, the zone the snapped one left
        (logged before the assist opens, so last_snap is still that snap).
        A placement still on its way into <to> there (its client frozen, not
        yet judged) was that window: it must now arrive in <from>."""
        parts = line[line.index("auto swap ") + len("auto swap "):].split()
        if len(parts) < 3:
            return
        src, dst = parts[0], parts[1]
        screen = self.last_snap["screen"] if self.last_snap else None
        for p in self.pending:
            if p["zone"] == dst and (screen is None or p["assist"]["screen"] == screen):
                p["zone"] = src
                self.note("auto swap moved %s, placed in %s, on into %s" % (p["target"], dst, src))

    def on_offer(self, cards, where):
        if self.assist is None:
            self.sticky.append("'assist offer' logged with no assist open")
            return
        self.assist["offer"] = [(c, b) for c, b in cards]
        self.assist["offer_cfg"] = self.config_at(where, offer=True)

    def on_group(self, trigger, members):
        """A group raise: only with the setting on, never while an assist
        is open or during a drag."""
        self.stats["group raise"] += 1
        self.stats["group raise in " + (self.kind or "setup")] += 1
        self.step_groups.append((trigger, members))
        if not self.groups:
            self.sticky.append("a group raise (%s + %d) with snap groups off" % (trigger, members))
        if self.assist is not None:
            self.sticky.append("a group raise (%s + %d) while an assist is open" % (trigger, members))
        if self.in_drag:
            self.sticky.append("a group raise (%s + %d) during a drag" % (trigger, members))

    def on_group_made(self, members, world):
        """The script remembers `members` as snapped together."""
        self.stats["group of %d" % len(members)] += 1
        if not self.groups:
            self.sticky.append("a group remembered (%s) with snap groups off" % members)
        zones = [z for _, z in members]
        if any(zones_overlap(a, b) for i, a in enumerate(zones) for b in zones[:i]):
            self.sticky.append("a group of windows that overlap: %s" % members)
        self.made_n += 1
        wins = {w["caption"]: w for w in world["windows"]}
        maker = members[0][0]
        places = {}
        for cap, zone in members:
            w = wins.get(cap)
            places[cap] = (zone, w and w["output"], w and w["desktops"])
        for _, _, at in self.made:
            at.pop(maker, None)
        self.made.insert(0, (self.made_n, maker, places))
        ids = self.group_ids(world)
        for cap, n in ids.items():
            mates = [c for c in ids if ids[c] == n]
            for g, _, at in self.made[1:]:
                if n in (g, self.made_n):
                    break
                if any(at.get(c) == p for c, p in places.items()) and any(c not in at for c in mates):
                    at.pop(cap, None)

    def group_ids(self, world):
        """{caption: the group it is in now}: a group stands while its maker is
        in it, or its others are in no older group together."""
        now = {w["caption"]: (self.zone_of(world, w["caption"])[0], w["output"], w["desktops"])
               for w in world["windows"] if w["caption"] in self.windows}
        ids = {}
        for i, (n, maker, places) in enumerate(self.made):
            here = [c for c, p in places.items() if c not in ids and now.get(c) == p]
            older = any(all(at.get(c) == places[c] for c in here) for _, _, at in self.made[i + 1:])
            if maker in here or (len(here) > 1 and not older):
                ids.update((c, n) for c in here)
        return ids

    def group_after_click(self, world, cap):
        """After a click on `cap`: each group raise of this step is `cap`'s,
        which stays active, with the windows snapped together with it on its
        screen and that screen's desktop (none remembered: the top_layer of
        the tiled windows like it) right below it, and nothing but `cap` was activated."""
        if not self.step_groups:
            return None
        if any(t != cap for t, _ in self.step_groups):
            return "a click on %s brought up the group of %s" % (cap, self.step_groups)
        if any(a != cap for a in self.step_active):
            return "a click on %s with a group raise activated %s" % (cap, self.step_active)
        if world["active"] != cap:
            return None  # the click's own check reports it
        wins = {w["caption"]: w for w in world["windows"]}
        me = wins.get(cap)
        if me is None:
            return "%s, clicked and raised with its group, is gone" % cap
        desk = {s["name"]: s["desktop"] for s in world["screens"]}.get(me["output"])
        stack = [w["caption"] for w in reversed(world["windows"]) if w["caption"] in self.windows
                 and not w["minimized"] and w["output"] == me["output"] and on_desktop(w, desk)]
        zone = self.zone_of(world, cap)[0]
        if not stack or stack[0] != cap or zone is None:
            return "after the group raise of %s it is not on top of its screen's windows or not tiled (%s)" % (cap, stack)
        tiled = [(c, z) for c, z in ((c, self.zone_of(world, c)[0]) for c in stack[1:]) if z]
        ids = self.group_ids(world)
        own = ids.get(cap, 0)
        tiled = [(c, z) for c, z in tiled if ids.get(c, 0) == own]
        members = [c for c, _ in tiled] if own else top_layer(zone, tiled)
        n = self.step_groups[-1][1]
        if len(members) != n or set(stack[1:1 + n]) != set(members):
            return "after the group raise of %s + %d: below it %s, its top layer %s" % (cap, n, stack[1:], members)
        return None

    def on_sizes(self, reason, sizes):
        """The script's bookkeeping never outgrows the windows KWin has, and
        keeps nothing for an assist outside one."""
        self.sizes = sizes
        windows = sizes.get("windows", 0)
        over = {k: v for k, v in sizes.items() if k != "windows" and v > windows}
        if over:
            self.sticky.append("the script keeps more than the %d windows KWin has (%s): %s" % (windows, reason, over))
        if self.assist is None and any(sizes.get(k) for k in ASSIST_SIZES):
            self.sticky.append("the script keeps assist state with no assist open (%s): %s" % (reason, sizes))

    @staticmethod
    def screen_geo(world, name):
        for s in world["screens"]:
            if s["name"] == name:
                return rect(s["geo"])
        return None

    # ---- invariants ----------------------------------------------------------------

    def problems(self, world):
        """What breaks the assist's contract in this snapshot."""
        out = []
        screens = {s["name"]: s for s in world["screens"]}
        wins = {w["caption"]: w for w in world["windows"]}
        ours = [w for w in world["windows"] if w["caption"].startswith(ASSIST_TITLE)]
        a = self.assist
        if a is None:
            if ours:
                out.append("assist windows with no assist open: %s" % [w["caption"] for w in ours])
        else:
            out += self.open_problems(a, world, screens, wins, ours)
        out += self.placement_problems(world, wins)
        for e in self.expect:
            p = e(world)
            if p:
                out.append(p)
        return out

    def open_problems(self, a, world, screens, wins, ours):
        out = []
        if not self.config_at(self.pos)["snapAssist"]:
            out.append("the assist is still open with Snap Assist off")
        sg = self.screen_geo(world, a["screen"])
        if sg is None:
            return out + ["the assist is open on %s, which KWin does not list" % a["screen"]]
        ids = [w["caption"][len(ASSIST_TITLE):] for w in ours]
        dupes = sorted({i for i in ids if ids.count(i) > 1})
        if dupes:
            out.append("more than one assist window for %s: %s" % (dupes, ids))
        lit = {}
        for w in ours:
            i, g = w["caption"][len(ASSIST_TITLE):], rect(w["geo"])
            if not inside(g, sg):
                out.append("assist window %s at %s is off the assist's screen %s %s" % (i, g, a["screen"], sg))
            # On the assist's desktop only (Overview draws a window on every
            # desktop it is on); the copy carried onto another monitor goes
            # on the desktop shown there.
            shown = a["desktop"] if w["output"] == a["screen"] else screens.get(w["output"], {}).get("desktop")
            if a["desktop"] is not None and w["desktops"] != [shown]:
                out.append("assist window %s on %s is on %s, expected only %s"
                           % (i, w["output"], w["desktops"], shown))
            if i == "drag":
                if g[2] * g[3] > 1:
                    out.append("the drag copy is %s with no card dragged" % (g,))
            elif i not in ZONES:
                out.append("an assist window for no zone: %s" % w["caption"])
            else:
                lit[i] = g
                if not near(g, lit_rect(sg, i)):
                    out.append("lit %s at %s, expected %s" % (i, g, lit_rect(sg, i)))
                if zones_overlap(i, a["zone"]):
                    out.append("%s is lit over the snapped zone %s" % (i, a["zone"]))
        if "drag" not in ids:
            out.append("no drag copy while the assist is open")
        if not lit:
            out.append("the assist is open with no lit zone")
        s = wins.get(a["snapped"]) if a["snapped"] else None
        if a["snapped"] and s is None:
            out.append("the assist is still open after the snapped %s closed" % a["snapped"])
        elif s is not None and not (s["tile"] and near(rect(s["tile"]), zone_rect(sg, a["zone"]))):
            out.append("the assist on %s is still open, but the snapped %s is not in its %s tile there (tile %s)"
                       % (a["screen"], a["snapped"], a["zone"], s["tile"]))
        if s is not None and s["minimized"]:
            out.append("the assist is still open after the snapped %s was minimized" % a["snapped"])
        if s is not None and a["desktop"] is not None and not on_desktop(s, a["desktop"]):
            out.append("the assist is still open after the snapped %s left %s (on %s)"
                       % (a["snapped"], a["desktop"], s["desktops"]))
        if a["desktop"] is not None and screens[a["screen"]]["desktop"] != a["desktop"]:
            out.append("the assist is still open after %s switched from %s to %s"
                       % (a["screen"], a["desktop"], screens[a["screen"]]["desktop"]))
        # Nothing activated before completion: the focus stays where it was
        # when the assist opened, or moves to a window it placed: one clicked
        # (a["may"]), or, in the step that minimizes or closes the focused
        # window, the one KWin's focus chain picks; after a close it may also
        # hand it back to the snapped window (a placed window closing with
        # the focus leaves the assist open; minimized, it ends the assist).
        # With focus follows mouse the pointer gives any window the focus
        # without ending the assist: only a raise ends it (a_click_window).
        active = world["active"]
        if active != a["holder"]:
            handoff = self.handoff[1] if self.handoff and self.handoff[0] is a else None
            may = a["placed"] if handoff else [c for c in a["placed"] if c in a["may"]]
            if handoff == "close":
                may = may + [a["snapped"]]
            if self.ffm or active in may:
                a["holder"] = active
            else:
                out.append("%s is active while the assist is open (it opened with %s active; placed %s)"
                           % (active, a["holder"], a["placed"]))
        out += self.dark_problems(a, world, sg, lit)
        out += self.offer_problems(a, world, screens, wins)
        return out

    def dark_problems(self, a, world, sg, lit):
        """A window placed in its tile, on top there, darkens its zone."""
        out = []
        if any(p["assist"] is a for p in self.pending):
            return out
        order = world["windows"]
        for c in a["placed"]:
            idx = next((i for i, w in enumerate(order) if w["caption"] == c), None)
            if idx is None:
                continue
            w = order[idx]
            if w["minimized"] or not on_desktop(w, a["desktop"]) or not w["tile"]:
                continue
            zone = next((z for z in ZONES if near(rect(w["tile"]), zone_rect(sg, z))), None)
            if zone is None:
                continue
            covered = any(x["caption"] in self.windows and x["tile"] and not x["minimized"]
                          and on_desktop(x, a["desktop"])
                          and any(near(rect(x["tile"]), zone_rect(sg, z)) and zones_overlap(z, zone) for z in ZONES)
                          for x in order[idx + 1:])
            if not covered:
                for z in lit:
                    if zones_overlap(z, zone):
                        out.append("%s is still lit with the placed %s in its %s tile" % (z, c, zone))
        return out

    def offer_problems(self, a, world, screens, wins):
        """Every card is a live window the settings of its offer cover, with
        the right badges, the windows here first."""
        out = []
        cards = a["offer"]
        if cards is None:
            return ["no 'assist offer' logged for the open assist"]
        cfg = a["offer_cfg"]
        names = [c for c, _ in cards]
        if len(set(names)) != len(names):
            out.append("a window offered twice: %s" % names)
        groups = []
        for c, badges in cards:
            w = wins.get(c)
            if w is None:
                out.append("a card for %s, which is gone" % c)
                continue
            if c not in self.windows:
                out.append("a card for %s, not one of the test windows" % c)
            if c == a["snapped"]:
                out.append("the snapped %s is offered" % c)
            here_screen = w["output"] == a["screen"]
            shows = screens.get(w["output"], {}).get("desktop")
            if w["minimized"] and not cfg["snapAssistMinimized"]:
                out.append("the minimized %s is offered" % c)
            scope = cfg["snapAssistScope"]
            if ((scope == 0 and not (here_screen and on_desktop(w, a["desktop"])))
                    or (scope == 1 and not here_screen)
                    or (scope == 2 and not on_desktop(w, a["desktop"] if here_screen else shows))):
                out.append("%s (on %s, %s) is offered with scope %d" % (c, w["output"], w["desktops"], scope))
            # Another screen's chip is its name: the virtual outputs report
            # no make or model, so the connector (Virtual-1).
            want = (["Minimized"] if w["minimized"] else []) + ([] if here_screen else [w["output"]])
            if not on_desktop(w, a["desktop"] if here_screen else shows) and w["desktops"]:
                want.append(w["desktops"][0])
            if badges != want:
                out.append("%s carries %s, expected %s" % (c, badges, want))
            groups.append(here_screen and not w["minimized"] and on_desktop(w, a["desktop"]))
            placed = c in a["placed"] and w["tile"] and not w["minimized"] and on_desktop(w, a["desktop"])
            if placed and not any(p["assist"] is a for p in self.pending):
                out.append("the placed %s is still offered" % c)
        if groups != sorted(groups, reverse=True):
            out.append("the cards %s do not offer the windows here first" % names)
        return out

    def placement_problems(self, world, wins):
        """A window the assist placed sits in that zone's tile (KWin's tile
        geometry), once it arrived."""
        out = []
        desk = {s["name"]: s["desktop"] for s in world["screens"]}
        for p in list(self.pending):
            t = wins.get(p["target"]) if p["target"] else None
            if p["target"] not in self.windows:
                self.pending.remove(p)  # closed by a step before it arrived
                continue
            if p["target"] in self.frozen:
                continue  # its client cannot take the tile yet: judged once thawed
            if t and (t["minimized"] or not on_desktop(t, desk.get(t["output"]))):
                # Hidden before it arrived: a client that had not acked the
                # tile's configure by then keeps its old size even once
                # shown again (KWin alone does it too, docs/kwin-notes.md),
                # so from now on KWin's tile is what counts.
                p["hidden"] = True
                continue
            sg = p["screen_geo"]
            zr = zone_rect(sg, p["zone"]) if sg else None
            if zr and t and t["tile"] and near(rect(t["tile"]), zr) and (p.get("hidden") or near(rect(t["geo"]), zr)):
                self.pending.remove(p)
                continue
            # Another window on top in that tile: right only if the cards
            # changed between the step reading them and the placement (the
            # card clicked then offered that window); otherwise a card placed
            # the wrong window.
            top = next((w for w in reversed(world["windows"]) if w["caption"] in self.windows
                        and zr and w["tile"] and near(rect(w["tile"]), zr)), None)
            if top and top["caption"] != p["target"] and near(rect(top["geo"]), zr) and not (
                    t and t["tile"] and near(rect(t["tile"]), zr)):
                if not p["changed"]:
                    out.append("the card of %s placed %s in %s, with the cards unchanged since they were read"
                               % (p["target"], top["caption"], p["zone"]))
                    continue
                placed = p["assist"]["placed"]
                if p["target"] in placed:
                    placed[placed.index(p["target"])] = top["caption"]
                self.stats["swap"] += 1
                self.note("placed %s in %s, not the card's %s (the cards changed meanwhile)"
                          % (top["caption"], p["zone"], p["target"]))
                self.pending.remove(p)
                continue
            out.append("%s, placed in %s, is not in KWin's tile %s there (at %s, tile %s)"
                       % (p["target"], p["zone"], zr, t and t["geo"], t and t["tile"]))
        return out

    def check(self, min_wait=0.0):
        """Poll the invariants until they hold (allowing SETTLE for the
        assist's waits); a problem the log showed fails at once. The SETTLE
        budget starts afresh whenever the problems change (an end that
        leaves windows closing, then their removal), up to twice SETTLE in
        all, so a slow probe under load does not eat the next wait's time."""
        first = start = time.time()
        last = None
        while True:
            world = self.snapshot()
            if self.sticky:
                raise StressFail("; ".join(self.sticky) + "\n  world: " + self.describe(world))
            found = self.problems(world)
            now = time.time()
            if found != last and now - first < SETTLE:
                start = now
            last = found
            if not found and now - first >= min_wait:
                return world
            if found and now - start > SETTLE:
                raise StressFail("; ".join(found) + "\n  world: " + self.describe(world))
            time.sleep(0.05)

    def describe(self, world):
        """KWin's state in one line, for a failure report."""
        return "active %s, pointer %s; stacking (bottom first): %s" % (
            world["active"], world.get("cursor"), "; ".join(
                "%s %s%s%s" % (w["caption"].replace(ASSIST_TITLE, "assist "), tuple(rect(w["geo"])),
                               " tile" if w["tile"] else "", " min" if w["minimized"] else "")
                + ("" if w["caption"].startswith(ASSIST_TITLE) else " " + ",".join(w["desktops"]))
                for w in world["windows"] if w["caption"]))

    # ---- helpers for the actions --------------------------------------------------------

    def note(self, text):
        self.steps.append("      " + text)

    def shown(self, world):
        """Our windows on screen: not minimized, on the desktop their screen
        shows, not frozen (KWin moves a window waiting on a configure only
        once its client acks, so a drag of one is an unmoved drop); by
        caption, so the choice does not follow the stacking."""
        desk = {s["name"]: s["desktop"] for s in world["screens"]}
        return sorted((w for w in world["windows"] if w["caption"] in self.windows and not w["minimized"]
                       and w["caption"] not in self.frozen
                       and on_desktop(w, desk.get(w["output"]))), key=lambda w: w["caption"])

    def free_point(self, world, caption, region, u):
        """A point in `region` of the window ("title": its titlebar, away
        from the buttons; "body": below it) that no window above it covers,
        outside every lit zone and on a screen; None if none is found."""
        desk = {s["name"]: s["desktop"] for s in world["screens"]}
        order = world["windows"]
        idx = next(i for i, w in enumerate(order) if w["caption"] == caption)
        x, y, w, h = rect(order[idx]["geo"])
        # A window's resize borders reach 12 px beyond its frame (Breeze,
        # measured): keep 16 px away from every window above.
        above = [(r[0] - 16, r[1] - 16, r[2] + 32, r[3] + 32) for r in
                 (rect(o["geo"]) for o in order[idx + 1:]
                  if (o["caption"] in self.windows and not o["minimized"] and on_desktop(o, desk.get(o["output"])))
                  or (o["caption"].startswith(ASSIST_TITLE) and o["caption"] != ASSIST_TITLE + "drag"))]
        screens = [rect(s["geo"]) for s in world["screens"]]
        sub = random.Random(u)
        for _ in range(40):
            if region == "title":
                # The titlebar's middle row (scenarios.titlebar's y + 14;
                # nearer the top edge a press resizes the window) and middle
                # 60 % (Breeze's buttons sit at both ends).
                p = (x + w * (0.2 + 0.6 * sub.random()), y + 12 + sub.random() * 5)
            else:
                p = (x + 10 + sub.random() * max(w - 20, 1), y + 40 + sub.random() * max(h - 50, 1))
            if any(contains(s, *p) for s in screens) and not any(contains(r, *p) for r in above):
                return p
        return None

    def window_with_point(self, world, cands, region, u0, u1):
        """The first of `cands` from the one u0 falls on with a free point."""
        for k in range(len(cands)):
            w = cands[(min(int(u0 * len(cands)), len(cands) - 1) + k) % len(cands)]
            p = self.free_point(world, w["caption"], region, u1)
            if p:
                return w, p
        return None, None

    def zone_of(self, world, caption):
        """(zone, screen) of a window's quick tile, (None, None) if none."""
        w = next((x for x in world["windows"] if x["caption"] == caption), None)
        if not w or not w["tile"]:
            return None, None
        for s in world["screens"]:
            for z in ZONES:
                if near(rect(w["tile"]), zone_rect(rect(s["geo"]), z)):
                    return z, s["name"]
        return None, None

    def lit(self, world):
        """The lit zones now: {zone: rect}."""
        return {w["caption"][len(ASSIST_TITLE):]: rect(w["geo"]) for w in world["windows"]
                if w["caption"].startswith(ASSIST_TITLE) and w["caption"] != ASSIST_TITLE + "drag"}

    def tap(self, x, y, after):
        """A click, then `after` seconds."""
        p = self.sb.pointer
        p.move(x, y)
        time.sleep(0.05)
        p.button(True)
        time.sleep(0.04)
        p.button(False)
        time.sleep(after)

    def stale_kwin_tile(self, cap, what):
        """KWin's own quick tiling did nothing for a window it still lists
        in a tile of a desktop the window left (Tile::manage returns at once
        for a window its tile lists; reproduced with KWin alone, see
        docs/kwin-notes.md): KWin's bug, noted, not failed."""
        self.stats["kwin stale tile"] += 1
        self.last_snap = None
        self.expect = [e for e in self.expect if getattr(e, "__name__", "") != "landed"]
        self.note("%s left %s untiled: KWin's stale tile listing (its desktops changed while tiled)" % (what, cap))
        return None

    def focus_goes(self, cap, how):
        """`cap` is about to be minimized or closed (`how`): if it has the
        focus, KWin's focus chain may hand it on within this step."""
        a = self.assist
        if a is not None and cap == a["holder"]:
            self.handoff = (a, how)

    def thaw(self, everything=False):
        """Thaw the frozen clients whose time is up (or all of them)."""
        for cap, until in list(self.frozen.items()):
            if everything or time.time() >= until:
                try:
                    os.kill(self.clients[cap].pid, signal.SIGCONT)
                except ProcessLookupError:
                    pass
                del self.frozen[cap]

    def expect_no_place(self):
        places = self.stats["place"]
        self.expect.append(lambda w: "a window was placed" if self.stats["place"] != places else None)

    # ---- actions: each returns its description, None when it cannot run --------------------

    def a_popup_snap(self, world, u):
        win, grab = self.window_with_point(world, self.shown(world), "title", u[0], u[7])
        if not win or self.placing(win["caption"]):
            return None
        screen = pick(sorted(world["screens"], key=lambda s: s["name"]), u[1])
        g = rect(screen["geo"])
        zone = pick(ZONES, u[2])
        cap = win["caption"]
        self.last_snap = None  # a drag start drops a snap still waiting
        try:
            snap_via_popup(self.sb, cap, grab, (g[0] + g[2] / 2, g[1] + 40), zone, "stress")
        except Fail as e:
            st = self.sb.state()
            self.sb.release()
            w = next((x for x in st["windows"] if x["caption"] == cap), {})
            e = "%s (grabbed %s at %s: moving %s, at %s; pointer %s, active %s)" % (
                e, cap, tuple(round(v) for v in grab), w.get("move"), w.get("geo"), st["cursor"],
                next((x["caption"] for x in st["windows"] if x["active"]), None))
            self.sticky.append("popup snap: %s" % e)
            return "popup snap %s -> %s %s: %s" % (cap, screen["name"], zone, e)
        self.last_snap = {"caption": cap, "zone": zone, "screen": screen["name"]}
        zr = zone_rect(g, zone)

        def landed(w):
            x = next((v for v in w["windows"] if v["caption"] == cap), None)
            if x and x["tile"] and near(rect(x["tile"]), zr) and near(rect(x["geo"]), zr):
                return None
            if x and x["tile"] is None and cap in self.stale and time.time() - dropped > 1.0:
                return self.stale_kwin_tile(cap, "the popup drop on %s %s" % (screen["name"], zone))
            return "the popup drop did not tile %s in %s %s (at %s, tile %s)" % (
                cap, screen["name"], zone, x and x["geo"], x and x["tile"])
        dropped = time.time()
        self.expect.append(landed)
        return "popup snap %s -> %s %s" % (cap, screen["name"], zone)

    def a_edge_snap(self, world, u):
        win, grab = self.window_with_point(world, self.shown(world), "title", u[0], u[7])
        if not win or self.placing(win["caption"]):
            return None
        geos = [rect(s["geo"]) for s in world["screens"]]
        left = min(geos, key=lambda g: g[0])
        right = max(geos, key=lambda g: g[0] + g[2])
        lx, rx = left[0], right[0] + right[2] - 1
        targets = [("left edge", (lx, left[1] + left[3] / 2), 1), ("top-left corner", (lx, left[1]), 1),
                   ("bottom-left corner", (lx, left[1] + left[3] - 1), 1),
                   ("right edge", (rx, right[1] + right[3] / 2), -1), ("top-right corner", (rx, right[1]), -1),
                   ("bottom-right corner", (rx, right[1] + right[3] - 1), -1)]
        name, point, inward = pick(targets, u[1])
        mid = (left if inward > 0 else right)[1] + (left if inward > 0 else right)[3] / 2
        cap = win["caption"]
        before = win["tile"]
        self.last_snap = None
        self.sb.drag([grab, (point[0] + inward * 400, mid), point], hold_ms=600)
        after = self.world()
        zone, screen = self.zone_of(after, cap)
        tile = next((w["tile"] for w in after["windows"] if w["caption"] == cap), None)
        if zone and tile != before:
            self.last_snap = {"caption": cap, "zone": zone, "screen": screen}
        return "edge snap %s -> %s (%s)" % (cap, name, zone or "not tiled")

    def arriving(self, cap):
        """Whether `cap` is frozen or placed by the assist and not yet seen
        in its tile: a snap of it now would move it before its placement
        is judged."""
        return cap in self.frozen or self.placing(cap)

    def placing(self, cap):
        """Whether the assist placed `cap` and that is not judged yet (its app
        was frozen): a drag or a maximize now would take it out first."""
        return any(p["target"] == cap for p in self.pending)

    def a_meta_arrow(self, world, u):
        if world["active"] not in self.windows or self.arriving(world["active"]):
            return None
        key, name = pick([(KEY_LEFT, "Left"), (KEY_RIGHT, "Right"), (KEY_UP, "Up"), (KEY_DOWN, "Down"),
                          (KEY_PAGEUP, "PgUp")], u[1])
        before = {c: self.zone_of(world, c)[0] for c in self.windows}
        self.last_snap = None
        self.sb.shortcut(KEY_LEFTMETA, key, settle=0.05 + u[2] * 0.3)
        after = self.world()
        # KWin tiles the window active at the key press, which focus follows
        # mouse may have changed since `world` (a window placed under the
        # pointer): the snap is whichever window's zone changed.
        cap = after["active"] if after["active"] in self.windows else world["active"]
        changed = [c for c in self.windows if self.zone_of(after, c)[0] not in (None, before.get(c))]
        if changed:
            cap = cap if cap in changed else changed[0]
        zone, screen = self.zone_of(after, cap)
        if cap in changed:
            self.last_snap = {"caption": cap, "zone": zone, "screen": screen}
        return "Meta+%s on %s (%s -> %s)" % (name, cap, before.get(cap), zone)

    def a_meta_shift_arrow(self, world, u):
        cap = world["active"]
        if cap not in self.windows or self.arriving(cap):
            return None
        key, name = pick([(KEY_LEFT, "Left"), (KEY_RIGHT, "Right")], u[1])
        # A move keeping the zone, not a snap: no assist may open for it.
        opens = self.stats["open"]
        self.last_snap = None
        self.sb.shortcut(KEY_LEFTMETA, KEY_LEFTSHIFT, key, settle=0.05 + u[2] * 0.3)
        self.expect.append(lambda w: "an assist opened after Meta+Shift+%s" % name if self.stats["open"] != opens
                           else None)
        return "Meta+Shift+%s on %s" % (name, cap)

    def a_escape_drag(self, world, u):
        cands = [w for w in self.shown(world) if w["tile"]]
        win, grab = self.window_with_point(world, cands, "title", u[0], u[7])
        if not win:
            return None
        g = rect(pick(sorted(world["screens"], key=lambda s: s["name"]), u[1])["geo"])
        away = (g[0] + 300 + u[2] * (g[2] - 600), g[1] + 300 + u[3] * (g[3] - 500))
        opens = self.stats["open"]
        self.last_snap = None
        self.sb.drag([grab, (away[0], g[1] + 500), away], release=False)
        self.sb.pointer.key(True, KEY_ESC)
        self.sb.pointer.key(False, KEY_ESC)
        time.sleep(0.2)
        self.sb.release()
        self.expect.append(lambda w: "an assist opened after an Escape cancel" if self.stats["open"] != opens else None)
        return "Escape-cancelled drag of %s to %s" % (win["caption"], tuple(round(v) for v in away))

    def cards(self, world):
        """(host zone window, cards) of the open assist, or (None, None)."""
        a = self.assist
        lit = self.lit(world)
        if a is None or not a["offer"] or not lit:
            return None, None
        order = [z for z in a.get("order") or [] if z in lit]
        host = order[0] if order else min(lit, key=reading_key)
        g = lit[host]
        return {"caption": ASSIST_TITLE + host, "geo": dict(zip("xywh", g))}, [c for c, _ in a["offer"]]

    def a_click_card(self, world, u):
        host, cards = self.cards(world)
        if not host:
            return None
        i = min(int(u[1] * len(cards)), len(cards) - 1)
        try:
            centre = assist_card_centre(host, len(cards), i)
        except Fail:
            return None
        self.target = cards[i]
        self.tap(*centre, after=0.05 + u[2] * 0.4)
        return "click card %d/%d (%s) in %s" % (i + 1, len(cards), cards[i], host["caption"].split()[-1])

    def a_slow_pick(self, world, u):
        """A card clicked for an app slow to take its tile: its client is
        frozen for up to FREEZE_MS, so the arrival wait runs to its bound,
        and the next steps may land inside it."""
        host, cards = self.cards(world)
        if not host:
            return None
        i = min(int(u[1] * len(cards)), len(cards) - 1)
        cap = cards[i]
        if cap not in self.clients or cap in self.frozen:
            return None
        try:
            centre = assist_card_centre(host, len(cards), i)
        except Fail:
            return None
        ms = int(u[2] * FREEZE_MS)
        os.kill(self.clients[cap].pid, signal.SIGSTOP)
        self.frozen[cap] = time.time() + ms / 1000
        self.target = cap
        self.stats["slow pick"] += 1
        self.tap(*centre, after=0.02)
        return "slow pick: card %d/%d (%s) in %s, its app frozen %d ms" % (
            i + 1, len(cards), cap, host["caption"].split()[-1], ms)

    def a_drag_card(self, world, u):
        host, cards = self.cards(world)
        if not host:
            return None
        i = min(int(u[1] * len(cards)), len(cards) - 1)
        try:
            start = assist_card_centre(host, len(cards), i)
        except Fail:
            return None
        lit = self.lit(world)
        if u[2] < 0.7:
            zone = pick(sorted(lit), u[3])
            x, y, w, h = lit[zone]
            target, where = (x + w * (0.2 + 0.6 * u[4]), y + h * (0.2 + 0.6 * u[5])), zone
        else:
            # Nowhere: just outside a lit zone (the gaps, the margins, the
            # snapped zone) or over the snapped zone's middle.
            sg = self.screen_geo(world, self.assist["screen"])
            x, y, w, h = lit[pick(sorted(lit), u[3])]
            spots = [(x - 4, y + h / 2), (x + w + 3, y + h / 2), (x + w / 2, y - 4), (x + w / 2, y + h + 3)]
            sr = zone_rect(sg, self.assist["zone"])
            spots.append((sr[0] + sr[2] / 2, sr[1] + sr[3] / 2))
            spots = [p for p in spots if contains(sg, *p) and not any(contains(r, *p) for r in lit.values())]
            if not spots:
                return None
            target, where = pick(spots, u[4]), "nowhere"
            self.expect_no_place()
            # Focus follows mouse included: the window under the drop gets
            # the focus, but nothing raises it.
            a = self.assist
            # A placement still on its way may fill the last zone meanwhile:
            # its arrival completes the assist (done).
            arriving = any(p["assist"] is a for p in self.pending)
            self.expect.append(lambda w: "the assist ended after a card dropped outside the lit zones: %s"
                               % self.ended if any(e[0] is a and not (arriving and e[1] == "done")
                                                   for e in self.ended) else None)
        self.target = cards[i]
        self.sb.drag([start, (start[0], start[1] + 40), target], release=False, hold_ms=int(150 + 250 * u[6]))
        self.sb.release()
        return "drag card %d/%d (%s) to %s %s" % (i + 1, len(cards), cards[i], where,
                                                  tuple(round(v) for v in target))

    def a_click_empty_zone(self, world, u):
        lit = self.lit(world)
        if self.assist is None or not lit:
            return None
        zone = pick(sorted(lit), u[1])
        x, y, w, h = lit[zone]
        corner = pick([(x + 12, y + 12), (x + w - 12, y + 12), (x + 12, y + h - 12), (x + w - 12, y + h - 12)], u[2])
        a = self.assist
        self.expect_no_place()
        self.expect.append(lambda w: None if any(e[0] is a for e in self.ended)
                           else "a click on the empty %s did not end the assist" % zone)
        self.tap(*corner, after=0.05 + u[3] * 0.4)
        return "click empty %s at %s" % (zone, corner)

    def a_click_window(self, world, u):
        return self.click_one(world, self.shown(world), u)

    def a_raise_tiled(self, world, u):
        """A click on a visible part of a quick-tiled window (with --groups,
        its group comes up behind it)."""
        return self.click_one(world, [w for w in self.shown(world) if w["tile"]], u)

    def click_one(self, world, cands, u):
        win, p = self.window_with_point(world, cands, "body", u[0], u[7])
        if not win:
            return None
        cap = win["caption"]
        a = self.assist
        if a is not None and cap in a["placed"]:
            a["may"].add(cap)
        # Focus follows mouse: the click raises a window not on top of the
        # stack, which ends the assist (KWin raises it on the release, or on
        # the press if it has the focus already). On top already, it is
        # raised by nothing, and KWin tells the script nothing.
        top = [w["caption"] for w in world["windows"] if w["caption"] in self.windows]
        if self.ffm and a is not None and cap not in a["placed"] and top and top[-1] != cap:
            self.expect.append(lambda w: None if any(e[0] is a for e in self.ended)
                               else "the click on %s (under %s) did not end the assist" % (cap, top[-1]))
        # A click on the window that has the focus already changes nothing
        # KWin reports, so a placement still on its way filling the last
        # zone meanwhile completes the assist (done) and activates the
        # window placed last (on_end checks that one).
        arriving = (a is not None and world["active"] == cap
                    and any(p["assist"] is a for p in self.pending))
        self.tap(*p, after=0.05 + u[1] * 0.4)
        self.expect.append(lambda w: None if w["active"] == cap
                           or (arriving and any(e[0] is a and e[1] == "done" for e in self.ended))
                           else "the click on %s did not activate it (%s is)" % (cap, w["active"]))
        self.expect.append(lambda w: self.group_after_click(w, cap))
        return "click window %s at %s" % (cap, tuple(round(v) for v in p))

    def a_sweep(self, world, u):
        geos = [rect(s["geo"]) for s in world["screens"]]
        sub = random.Random(u[7])
        points = []
        for _ in range(2 + int(u[0] * 3)):
            g = pick(geos, sub.random())
            points.append((g[0] + 10 + sub.random() * (g[2] - 20), g[1] + 60 + sub.random() * (g[3] - 70)))
        for p in points:
            self.sb.hover(*p, ms=int(100 + 300 * u[1]), steps=8)
        return "sweep the pointer through %s" % [tuple(round(v) for v in p) for p in points]

    def a_open_window(self, world, u):
        if len(self.windows) >= MAX_WINDOWS:
            return None
        g = rect(pick(sorted(world["screens"], key=lambda s: s["name"]), u[1])["geo"])
        w, h = int(500 + u[2] * 400), int(350 + u[3] * 250)
        x, y = int(g[0] + u[4] * (g[2] - w)), int(g[1] + 40 + u[5] * (g[3] - h - 40))
        self.serial += 1
        cap = "W%d" % self.serial
        self.sb.open_window(cap, x, y, w, h)
        self.clients[cap] = self.sb.clients[-1]
        self.windows.append(cap)
        return "open %s at %s" % (cap, (x, y, w, h))

    def a_close_window(self, world, u):
        if len(self.windows) <= MIN_WINDOWS:
            return None
        return self.close(pick(sorted(self.windows), u[1]))

    def a_close_newest(self, world, u):
        """--endurance: close the window opened last."""
        return self.close(self.windows[-1]) if len(self.windows) > MIN_WINDOWS else None

    def close(self, cap):
        self.focus_goes(cap, "close")
        self.sb.probe("win(%s).closeWindow(); return 1" % json.dumps(cap))
        self.windows.remove(cap)
        self.expect.append(lambda w: "%s did not close" % cap if any(v["caption"] == cap for v in w["windows"])
                           else None)
        return "close %s" % cap

    def a_minimize(self, world, u):
        cap = pick(sorted(self.windows), u[1])
        w = next((v for v in world["windows"] if v["caption"] == cap), None)
        if w is None:
            return None
        if not w["minimized"]:
            self.focus_goes(cap, "minimize")
        self.sb.probe("var c = win(%s); c.minimized = !c.minimized; return 1" % json.dumps(cap))
        return "%s %s" % ("unminimize" if w["minimized"] else "minimize", cap)

    def a_maximize(self, world, u):
        """Its app maximizes or restores a window (KWin untiles one it
        maximizes, XdgToplevelWindow::maximize); mostly one the open assist
        placed, which then leaves its zone and is offered again."""
        a = self.assist
        placed = [c for c in (a["placed"] if a else []) if c in self.windows]
        cap = pick(sorted(placed), u[2]) if placed and u[1] < 0.5 else pick(sorted(self.windows), u[2])
        if cap is None or self.placing(cap):
            return None
        was = self.sb.probe("var c = win(%s); var m = c.maximizeMode === 3; c.setMaximize(!m, !m); return m"
                            % json.dumps(cap))["result"]
        self.stats["restore" if was else "maximize"] += 1
        return "%s %s" % ("restore" if was else "maximize", cap)

    def a_switch_desktop(self, world, u):
        n = world["desktops"]
        if n < 2:
            return None
        screens = sorted(world["screens"], key=lambda s: s["name"])
        if self.per_output:
            si = min(int(u[1] * len(screens)), len(screens) - 1)
        else:
            si = 0
        current = int(screens[si]["desktop"].split()[-1]) - 1
        target = pick([d for d in range(n) if d != current], u[2])
        if self.per_output:
            self.sb.probe("workspace.setCurrentDesktopForScreen(workspace.desktops[%d], workspace.screens.filter("
                          "function (s) { return s.name === %s; })[0]); return 1"
                          % (target, json.dumps(screens[si]["name"])))
            return "%s to Desktop %d" % (screens[si]["name"], target + 1)
        self.sb.probe("workspace.currentDesktop = workspace.desktops[%d]; return 1" % target)
        return "switch to Desktop %d" % (target + 1)

    def a_reconfigure(self, world, u):
        # Mostly on: off now and then, and back on soon after.
        on = u[1] >= (0.15 if self.config["snapAssist"] else 0.2)
        # Auto swap now and then: a snap onto a same-shape window then moves
        # that window into the zone left (counted: "auto swap").
        cfg = {"snapAssist": on, "snapAssistScope": int(u[2] * 4), "snapAssistMinimized": u[3] < 0.5,
               "autoSwap": u[4] < 0.3}
        self.sb.set_script_config(snapAssist="true" if on else "false", snapAssistScope=str(cfg["snapAssistScope"]),
                                  snapAssistMinimized="true" if cfg["snapAssistMinimized"] else "false",
                                  autoSwap="true" if cfg["autoSwap"] else "false")
        self.sb.reconfigure()
        # It applies from the watcher's "fired" line on (to an offer from its
        # "ready" line: config_at): our configChanged
        # handler ran just before it.
        text = self.sb.log_text()
        fired = text.rfind("KSOCONFIG ")
        self.configs.append((fired, cfg, text.rfind("KSOCONFIG ", 0, fired)))
        self.config = cfg
        return "reconfigure %s" % cfg

    def a_wait(self, world, u):
        ms = int(u[1] * 400)
        time.sleep(ms / 1000)
        return "wait %d ms" % ms

    # ---- the run ----------------------------------------------------------------------------

    def setup(self):
        if self.groups:
            path = self.sb.root / "kso-drag.js"
            path.write_text(DRAG_JS)
            sid = self.sb.qdbus("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.loadScript", str(path), "kso-drag")
            self.sb.qdbus("org.kde.KWin", "/Scripting/Script" + sid, "org.kde.kwin.Script.run")
            end = time.time() + 5
            while "KSODRAG ready" not in self.sb.log_text():
                if time.time() > end:
                    raise StressFail("the drag watcher did not start")
                time.sleep(0.05)
        screens = sorted(self.world()["screens"], key=lambda s: s["name"])
        for i in range(START_WINDOWS):
            g = rect(screens[i % len(screens)]["geo"])
            self.serial += 1
            cap = "W%d" % self.serial
            self.sb.open_window(cap, g[0] + 150 + 120 * i, g[1] + 100 + 80 * i, 700, 450)
            self.clients[cap] = self.sb.clients[-1]
            self.windows.append(cap)
        self.check()

    def step(self, n):
        names = [a for a, _ in ACTIONS]
        weights = [w for _, w in ACTIONS]
        kind = self.rng.choices(names, weights)[0]
        u = [self.rng.random() for _ in range(8)]
        self.act(n, kind, u)

    def act(self, n, kind, u, strict=False):
        """Step `n`: action `kind` with the random numbers `u`, then the
        invariants. `strict` (--endurance): the action must run as asked."""
        self.n = n
        self.expect, self.ended, self.target, self.handoff = [], [], None, None
        world = self.snapshot()
        self.read_assist = self.assist
        self.read_offer = list(self.assist["offer"]) if self.assist and self.assist["offer"] else None
        if kind in CARD_ACTIONS and self.assist is None:
            if strict:
                raise StressFail("step %d: %s with no assist open" % (n, kind))
            kind = "popup_snap"
        self.kind, self.step_groups, self.step_active = kind, [], []
        desc = getattr(self, "a_" + kind)(world, u)
        if desc is None and strict:
            raise StressFail("step %d: %s could not run" % (n, kind))
        if desc is None:
            # Nothing to act on: a window more when few are on screen (a
            # desktop switch can leave none), else a wait.
            other = self.a_open_window if len(self.shown(world)) < 2 else self.a_wait
            desc = "(%s: nothing to do) %s" % (kind, other(world, u) or self.a_wait(world, u))
        self.steps.append("%4d %s" % (n, desc))
        if self.verbose:
            print(self.steps[-1], flush=True)
        self.check(min_wait=0.5 if kind in ("escape_drag", "meta_shift_arrow") else 0.0)

    # ---- --endurance ----------------------------------------------------------------------

    def wait_assist(self, opened, what):
        """Poll until the log shows an assist open (or none), within SETTLE."""
        end = time.time() + SETTLE
        while (self.assist is not None) != opened:
            if time.time() > end:
                raise StressFail("step %d: %s" % (self.n, what))
            time.sleep(0.05)
            self.check()

    def assist_cycle(self):
        """Meta+Left on the active window (it leaves the right half empty),
        the assist opens there, the first card is clicked, the assist is
        done."""
        done = self.stats["end done"]
        self.act(self.n + 1, "meta_arrow", [0.0] * 8, strict=True)
        self.wait_assist(True, "no assist opened after Meta+Left")
        self.act(self.n + 1, "click_card", [0.0] * 8, strict=True)
        self.wait_assist(False, "the assist did not end after its last zone was filled")
        if self.stats["end done"] != done + 1:
            raise StressFail("step %d: the assist ended, but not by being filled: %s" % (self.n, dict(self.stats)))

    def window_cycle(self):
        self.act(self.n + 1, "open_window", [0.3] * 8, strict=True)
        self.act(self.n + 1, "close_newest", [0.0] * 8, strict=True)

    def record(self, phase, cycle):
        world = self.check()
        kwin = next(p for p in self.sb.procs if p.args[0] == "kwin_wayland")
        rss = int(next(line.split()[1] for line in Path("/proc/%d/status" % kwin.pid).read_text().splitlines()
                       if line.startswith("VmRSS:")))
        ours = [w["caption"] for w in world["windows"] if w["caption"].startswith(ASSIST_TITLE)]
        rec = {"phase": phase, "cycle": cycle, "rss_kb": rss, "assist_windows": len(ours),
               "windows": len(world["windows"]), "sizes": dict(self.sizes or {})}
        self.records.append(rec)
        print("  %-7s %4d  RSS %7d kB  assist windows %d  windows %d  sizes %s"
              % (phase, cycle, rss, len(ours), rec["windows"], rec["sizes"]), flush=True)
        if ours:
            raise StressFail("step %d: assist windows with no assist open: %s" % (self.n, ours))

    def endurance(self, cycles):
        for phase, cycle in (("assist", self.assist_cycle), ("windows", self.window_cycle)):
            self.record(phase, 0)
            for i in range(1, cycles + 1):
                cycle()
                if i % ENDURANCE_EVERY == 0 or i == cycles:
                    self.record(phase, i)
            problem = rss_problem([r["rss_kb"] for r in self.records if r["phase"] == phase and r["cycle"] > 0])
            if problem:
                raise StressFail("%s cycles: %s" % (phase, problem))


def rss_problem(values):
    """KWin's resident memory at one phase's records from the first
    ENDURANCE_EVERY cycles on: a problem only if it grew at every record
    and by more than RSS_GROWTH_KB in all. The first cycles warm KWin and
    the QML engine up (about 9 MB in two runs of 300 assist cycles); after
    them the same runs grew about 4 MB over 250 cycles (some 17 kB a cycle,
    the engine's garbage collector trimming late), and probes alone grow
    nothing. 16 MB is four times that: a zone window's buffers (about
    2 MB) leaked every cycle would go past it within ten cycles."""
    rises = all(b > a for a, b in zip(values, values[1:]))
    if len(values) > 2 and rises and values[-1] - values[0] > RSS_GROWTH_KB:
        return "KWin's memory grew at every record, by %d kB in all: %s" % (values[-1] - values[0], values)
    return None


def run_one(seed, args):
    per_output = args.outputs > 1
    windows = {"FocusPolicy": "FocusFollowsMouse"} if args.ffm else {}
    if per_output:
        windows["PerOutputVirtualDesktops"] = "true"
    plugins = {"diminactiveEnabled": "true"} if args.dim else {}
    setup = "%d output%s, %d desktops%s%s%s%s" % (args.outputs, "s" if args.outputs > 1 else "", args.desktops,
                                                   ", per output" if per_output else "", ", FFM" if args.ffm else "",
                                                   ", Dim Inactive" if args.dim else "",
                                                   ", groups" if args.groups else "")
    what = "endurance %d" % args.endurance if args.endurance else "%d steps" % args.steps
    t = time.time()
    config = {"snapAssist": "true"}
    if args.groups:
        config["snapGroups"] = "true"
    if args.remember:
        config["snapGroupsRemember"] = "true"
    sb = Sandbox(outputs=args.outputs, desktops=args.desktops, windows_config=windows, plugins=plugins,
                 script_config=config, keep=True)
    run = None
    failure = None
    try:
        with sb:
            run = Run(sb, seed, args.ffm, per_output, args.verbose, args.groups)
            try:
                run.setup()
                if args.endurance:
                    run.endurance(args.endurance)
                else:
                    for step in range(1, args.steps + 1):
                        run.step(step)
            finally:
                run.thaw(everything=True)
    except StressFail as e:
        failure = str(e)
    except Exception:
        failure = traceback.format_exc()
    took = time.time() - t
    stats = dict(run.stats) if run else {}
    step = run.n if run else 0
    if failure is None:
        print("PASS  seed %-4d %s, %s, %.0fs  %s" % (seed, setup, what, took, json.dumps(stats)), flush=True)
        if not args.keep:
            shutil.rmtree(sb.root, ignore_errors=True)
        return True
    log = run.steps if run else []
    (sb.root / "steps.txt").write_text("\n".join(log) + "\n")
    print("FAIL  seed %-4d %s, %s, step %d, %.0fs\n  %s\n  replay: python3 -I tests/kwin/stress.py --seed %d "
          "%s%s\n  sandbox: %s\n  steps:\n%s"
          % (seed, setup, what, step, took, failure, seed,
             "--endurance %d" % args.endurance if args.endurance else "--steps %d" % step,
             "".join(" " + f for f in (("--outputs %d" % args.outputs) if args.outputs != 1 else "",
                                       ("--desktops %d" % args.desktops) if args.desktops != 2 else "",
                                       "--ffm" if args.ffm else "", "--dim" if args.dim else "",
                                       "--groups" if args.groups else "",
                                       "--remember" if args.remember else "") if f),
             sb.root, "\n".join(log)), flush=True)
    return False


def main():
    ap = argparse.ArgumentParser(description="Seeded random stress for Snap Assist against a real, headless KWin.")
    ap.add_argument("--seed", type=int, help="run (or replay) this seed")
    ap.add_argument("--seeds", metavar="A-B", help="run seeds A to B, one sandbox each")
    ap.add_argument("--steps", type=int, default=200, help="steps per run (default 200)")
    ap.add_argument("--outputs", type=int, default=1, help="virtual monitors; more than one gets per-output desktops")
    ap.add_argument("--desktops", type=int, default=2, help="virtual desktops (default 2)")
    ap.add_argument("--ffm", action="store_true", help="focus follows mouse")
    ap.add_argument("--dim", action="store_true", help="KWin's Dim Inactive effect on")
    ap.add_argument("--remember", action="store_true",
                    help="with --groups, they are remembered (Remember snapped groups)")
    ap.add_argument("--groups", action="store_true", help="snap groups on (Bring up snapped windows together)")
    ap.add_argument("--endurance", type=int, metavar="N", default=0,
                    help="N assist cycles, then N window open/close cycles, recording KWin's memory and the"
                         " script's bookkeeping every %d (instead of random steps)" % ENDURANCE_EVERY)
    ap.add_argument("--keep", action="store_true", help="keep the sandbox of a passing run too")
    ap.add_argument("-v", "--verbose", action="store_true", help="print each step as it runs")
    args = ap.parse_args()
    if args.seeds:
        a, _, b = args.seeds.partition("-")
        seeds = list(range(int(a), int(b or a) + 1))
    else:
        seeds = [args.seed if args.seed is not None else 1]
    missing = missing_requirements()
    if missing:
        sys.exit("missing: %s\nRun dev/setup-container.sh inside the dev container." % ", ".join(missing))
    failed = [s for s in seeds if not run_one(s, args)]
    print(json.dumps({"runs": len(seeds), "steps": args.steps, "endurance": args.endurance, "failed": failed}))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
