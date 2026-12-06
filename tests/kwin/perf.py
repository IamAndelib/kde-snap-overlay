"""Performance workload for kde-snap-overlay, run against a real, headless KWin.

Runs one fixed workload in a sandbox (tests/kwin/sandbox.py) and records the
nested KWin's CPU time (utime + stime from /proc/<pid>/stat) and resident
memory (VmRSS, VmHWM from /proc/<pid>/status) after each phase:

- setup: 8 windows open, cascaded (not part of the totals);
- idle: 200 scripted window moves and resizes, none near the top edge, so
  only the per-window handlers run (the idle path);
- drags: 50 titlebar drags of the top window into the trigger band, hovering
  a zone on each of the three default cards, then back down and released
  outside the band (the popup and the zone overlay, no snap);
- assists: 30 rounds of Meta+Left on the active window, then a click where
  the first card of the assist in the right half sits (with Snap Assist on,
  a placement that completes the assist).

The pointer and keyboard input and the waits are the same in every
configuration, so the configurations differ only by what the script does:
`none` (script not installed), `off` (installed, Snap Assist off) and `on`
(Snap Assist on). debugLog is off unless --debug-log is given, as for a
user. Every run prints one JSON line; with several runs per configuration a
summary gives each phase's median and spread (max - min).

With Snap Assist on, a round counts as placed when the active window ends
in the right half's tile; all 30 must be, or the run fails (the workload did
not do what it measures).

`--counts` reads a `perf counts <json>` line that a temporary,
uncommitted instrumentation of main.qml prints at each reconfigure (point
KSO_ROOT at the instrumented copy); the workload reconfigures after each
phase then. Without such a line the counts are empty.

Usage: see tests/kwin/README.md (python3 -I tests/kwin/perf.py --help).
"""

import argparse
import json
import os
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sandbox import KEY_LEFT, KEY_LEFTMETA, Sandbox, missing_requirements  # noqa: E402
from scenarios import (CARD_H, PAD, ROW_W, assist_card_centre, click, lit_rect, near,  # noqa: E402
                       popup, rect, zone_point, zone_rect)

CONFIGS = {
    "none": {"script": False, "script_config": {}},
    "off": {"script": True, "script_config": {}},
    "on": {"script": True, "script_config": {"snapAssist": "true"}},
}
PHASES = ("idle", "drags", "assists")
WINDOWS = 8
MOVES = 200
MOVES_PER_PROBE = 10
DRAGS = 50
ASSISTS = 30
SCREEN = (0, 0, 1920, 1080)
WIN_W, WIN_H = 700, 450
CLK_TCK = os.sysconf("SC_CLK_TCK")
COUNTS_MARK = "[kde-snap-overlay] perf counts "


def cascade(i):
    """Window i's resting place (0-based): cascaded, all below the band."""
    return (100 + 80 * i, 150 + 50 * i, WIN_W, WIN_H)


def resting_popup():
    """The popup's geometry fully shown with the default settings and
    cards: centred, topGap (25) below the top, three cards (the Breeze
    frame as in scenarios.POPUP_W)."""
    w = ROW_W + 2 * PAD + 8
    h = CARD_H + 2 * PAD + 8
    return {"geo": {"x": (SCREEN[2] - w) // 2, "y": 25, "w": w, "h": h}}


def kwin_pid(sb):
    return next(p.pid for p in sb.procs if p.args[0] == "kwin_wayland")


def cpu_ms(pid):
    """utime + stime of the process, in ms (clock-tick resolution)."""
    fields = Path("/proc/%d/stat" % pid).read_text().rsplit(")", 1)[1].split()
    # After the ")" closing comm: state is field 3, utime 14, stime 15.
    return (int(fields[11]) + int(fields[12])) * 1000 // CLK_TCK


def memory_kb(pid):
    out = {}
    for line in Path("/proc/%d/status" % pid).read_text().splitlines():
        key, _, value = line.partition(":")
        if key in ("VmRSS", "VmHWM"):
            out[key] = int(value.split()[0])
    return out


class Workload:
    def __init__(self, sb, config, counts):
        self.sb = sb
        self.config = config
        self.counts = counts
        self.pid = kwin_pid(sb)
        self.phases = {}
        self.placed = 0
        self.notes = []

    def mark(self, phase, t0, cpu0):
        mem = memory_kb(self.pid)
        rec = {"cpu_ms": cpu_ms(self.pid) - cpu0, "wall_s": round(time.time() - t0, 1),
               "rss_kb": mem.get("VmRSS"), "hwm_kb": mem.get("VmHWM")}
        if self.counts:
            rec["counts"] = self.read_counts()
        self.phases[phase] = rec

    def read_counts(self):
        """The instrumented script's handler counts so far (its reconfigure
        line), or {} without the instrumentation."""
        before = len(self.sb.log_text())
        self.sb.reconfigure()
        for line in reversed(self.sb.log_text()[before:].splitlines()):
            i = line.find(COUNTS_MARK)
            if i >= 0:
                return json.loads(line[i + len(COUNTS_MARK):])
        return {}

    def run(self):
        t0, c0 = time.time(), cpu_ms(self.pid)
        for i in range(WINDOWS):
            self.sb.open_window("W%d" % (i + 1), *cascade(i))
        self.mark("setup", t0, c0)
        for phase in PHASES:
            t0, c0 = time.time(), cpu_ms(self.pid)
            getattr(self, phase)()
            self.mark(phase, t0, c0)

    def idle(self):
        """Scripted moves (same size: KWin applies them at once) and resizes
        (the client acks them), each to another window, none near the top."""
        for p in range(MOVES // MOVES_PER_PROBE):
            body = []
            for k in range(MOVES_PER_PROBE):
                n = p * MOVES_PER_PROBE + k
                i = n % WINDOWS
                x, y, w, h = cascade(i)
                if n % 2:
                    w, h = w - 40 * (1 + n % 3), h - 30 * (1 + n % 3)
                else:
                    x, y = x + 15 * (1 + n % 4), y + 10 * (1 + n % 4)
                body.append("win('W%d').frameGeometry = {x:%d,y:%d,width:%d,height:%d};" % (i + 1, x, y, w, h))
            self.sb.probe(" ".join(body) + " return 1")
            time.sleep(0.1)
        # Back where they were, the top one (W8) active.
        self.sb.probe(" ".join("win('W%d').frameGeometry = {x:%d,y:%d,width:%d,height:%d};"
                               % ((i + 1,) + cascade(i)) for i in range(WINDOWS))
                      + " workspace.activeWindow = win('W%d'); return 1" % WINDOWS)
        time.sleep(0.3)

    def drags(self):
        x, y, w, _ = cascade(WINDOWS - 1)
        grab = (x + w / 2, y + 14)
        band = (SCREEN[2] / 2, 40)
        p = resting_popup()
        hovers = [zone_point(p, "left"), zone_point(p, "top"), zone_point(p, "topRight")]
        for n in range(DRAGS):
            self.sb.drag([grab, (band[0], band[1] + 150), band], release=False, hold_ms=150)
            if n == 0:
                # The popup where resting_popup() says (equal work in every
                # configuration: the probe runs in each).
                shown = popup(self.sb)
                if self.config != "none" and not (shown and near(rect(shown["geo"]), rect(p["geo"]))):
                    raise RuntimeError("popup at %s, expected %s" % (shown and shown["geo"], p["geo"]))
            for pt in hovers:
                self.sb.hover(*pt, ms=150)
            self.sb.hover(*grab, ms=100, steps=10)
            self.sb.release()

    def assists(self):
        host = {"geo": dict(zip("xywh", lit_rect(SCREEN, "right")))}
        card = assist_card_centre(host, WINDOWS - 1, 0)
        right = zone_rect(SCREEN, "right")
        for _ in range(ASSISTS):
            self.sb.shortcut(KEY_LEFTMETA, KEY_LEFT)
            time.sleep(0.35)
            click(self.sb, *card)
            time.sleep(0.3)
            active = self.sb.probe("var a = workspace.activeWindow;"
                                   " return a && a.tile ? g(a.tile.absoluteGeometry) : null")["result"]
            if active and near(rect(active), right):
                self.placed += 1
        if self.config == "on" and self.placed != ASSISTS:
            raise RuntimeError("Snap Assist placed a window in %d of %d rounds" % (self.placed, ASSISTS))


def run_one(config, args, n):
    spec = CONFIGS[config]
    script_config = dict(spec["script_config"])
    script_config["debugLog"] = "true" if args.debug_log else "false"
    sb = Sandbox(outputs=1, width=SCREEN[2], height=SCREEN[3], desktops=1, script=spec["script"],
                 script_config=script_config, keep=args.keep)
    with sb:
        wl = Workload(sb, config, args.counts)
        wl.run()
        log = sb.log_text()
    problems = [line for line in log.splitlines()
                if ("/kde-snap-overlay/contents/" in line and "KSOPROBE" not in line)
                or "TypeError" in line or "ReferenceError" in line]
    out = {"config": config, "run": n, "phases": wl.phases, "placed": wl.placed,
           "total_cpu_ms": sum(wl.phases[p]["cpu_ms"] for p in PHASES),
           "script_problems": problems[:5]}
    print(json.dumps(out), flush=True)
    return out


def summary(results):
    print("\n%-5s %-8s %8s %8s %8s %10s %10s" % ("conf", "phase", "cpu ms", "spread", "runs", "RSS kB", "spread"))
    for config in CONFIGS:
        rs = [r for r in results if r["config"] == config]
        if not rs:
            continue
        for phase in PHASES + ("total",):
            if phase == "total":
                cpu = [r["total_cpu_ms"] for r in rs]
                rss = [r["phases"]["assists"]["rss_kb"] for r in rs]
            else:
                cpu = [r["phases"][phase]["cpu_ms"] for r in rs]
                rss = [r["phases"][phase]["rss_kb"] for r in rs]
            print("%-5s %-8s %8d %8d %8d %10d %10d" % (config, phase, statistics.median(cpu), max(cpu) - min(cpu),
                                                      len(rs), statistics.median(rss), max(rss) - min(rss)))


def main():
    ap = argparse.ArgumentParser(description="Fixed performance workload for kde-snap-overlay in a headless KWin.")
    ap.add_argument("--config", choices=list(CONFIGS) + ["all"], default="all",
                    help="none (script not installed), off (Snap Assist off), on, or all (default)")
    ap.add_argument("--runs", type=int, default=3, help="runs per configuration (default 3), interleaved")
    ap.add_argument("--debug-log", action="store_true", help="run with the script's debugLog on")
    ap.add_argument("--counts", action="store_true",
                    help="read handler counts from an instrumented copy (KSO_ROOT) after each phase")
    ap.add_argument("--json", metavar="FILE", help="also append each run's JSON line to FILE")
    ap.add_argument("--keep", action="store_true", help="keep the sandboxes")
    args = ap.parse_args()
    missing = missing_requirements()
    if missing:
        sys.exit("missing: %s\nRun dev/setup-container.sh inside the dev container." % ", ".join(missing))
    configs = list(CONFIGS) if args.config == "all" else [args.config]
    results = []
    failed = 0
    for n in range(1, args.runs + 1):
        for config in configs:
            try:
                r = run_one(config, args, n)
            except Exception as e:
                failed += 1
                print(json.dumps({"config": config, "run": n, "error": str(e)}), flush=True)
                continue
            if r["script_problems"]:
                failed += 1
            results.append(r)
            if args.json:
                with open(args.json, "a") as f:
                    f.write(json.dumps(r) + "\n")
    summary(results)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
