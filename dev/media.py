#!/usr/bin/env python3
"""Records the README's screenshots and GIFs into screenshots/ in a nested
KWin (tests/kwin's sandbox) that looks like a Plasma desktop: Breeze Dark,
Plasma's "Next" wallpaper, a bottom panel (dev/media/desktop.qml) and real
apps (Konsole, Dolphin, Kate). Container only, after dev/setup-container.sh:

    python3 -I dev/media.py              # every scene
    python3 -I dev/media.py popup        # one or more scenes by name

Frames come from KWin's ScreenShot2 (with the cursor) while the scene
drives the fake pointer; ffmpeg turns them into a GIF with one palette.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(REPO / "tests" / "kwin"))
import scenarios as S  # noqa: E402
from sandbox import QML, Sandbox, _write_png  # noqa: E402

OUT = REPO / "screenshots"
KEY_LEFTALT, KEY_TAB = 56, 15
COLORS = Path("/usr/share/color-schemes/BreezeDark.colors")


class MediaSandbox(Sandbox):
    """A sandbox dressed as a Plasma desktop: Breeze Dark, animations on."""

    def __init__(self, config=None, **kw):
        super().__init__(outputs=1, animations=True, script_config=config or {}, **kw)

    def _env(self):
        env = super()._env()
        # No "Distrobox" badge in Konsole: it reads the container from these.
        for k in [k for k in env if k.startswith(("CONTAINER_", "DISTROBOX_", "TOOLBOX_"))]:
            del env[k]
        env.update({"QT_QPA_PLATFORMTHEME": "kde", "XCURSOR_THEME": "breeze_cursors", "XCURSOR_SIZE": "24"})
        return env

    def _write_config(self):
        super()._write_config()
        cfg = self.root / "config"
        (cfg / "kdeglobals").write_text(
            COLORS.read_text() + "\n[General]\nColorScheme=BreezeDark\n"
            "[Icons]\nTheme=breeze-dark\n[KDE]\nAnimationDurationFactor=1\n"
            "LookAndFeelPackage=org.kde.breezedark.desktop\n")

    def capture(self):
        import dbus
        bus = dbus.bus.BusConnection(self._env()["DBUS_SESSION_BUS_ADDRESS"])
        iface = dbus.Interface(bus.get_object("org.kde.KWin", "/org/kde/KWin/ScreenShot2"),
                               "org.kde.KWin.ScreenShot2")
        r, w = os.pipe()
        meta = iface.CaptureWorkspace({"native-resolution": False, "include-cursor": True}, dbus.types.UnixFd(w))
        os.close(w)
        chunks = []
        while True:
            b = os.read(r, 1 << 20)
            if not b:
                break
            chunks.append(b)
        os.close(r)
        return (b"".join(chunks), int(meta["width"]), int(meta["height"]), int(meta["stride"]),
                int(meta.get("format", 5)))


def dress(sb):
    """Wallpaper and panel, a home with the usual folders, then the pointer
    parked mid-screen."""
    for d in ("Desktop", "Documents", "Downloads", "Music", "Pictures", "Projects", "Videos"):
        (sb.root / "home" / d).mkdir(parents=True, exist_ok=True)
    p = subprocess.Popen([QML, str(HERE / "media" / "desktop.qml")], env=sb._env(),
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sb.clients.append(p)
    name = sb.screens()[0]["name"]
    sb._wait(lambda: sb.max_area(name)[3] == 1080 - 44, 10, "media panel")
    sb.pointer.move(960, 700)
    sb.settle(0.8)


def apps(sb):
    return sb.probe("return workspace.stackingOrder.filter(function (w) { return w.normalWindow && w.resourceClass !== 'qml' })"
                    ".map(function (w) { return {c: w.resourceClass, t: w.caption, g: g(w.frameGeometry),"
                    " a: w === workspace.activeWindow} })")["result"]


def find(sb, cls):
    return next((w for w in apps(sb) if cls in w["c"]), None)


def launch(sb, argv, cls, geo):
    """Start a real app, wait for its window and give it `geo`."""
    p = subprocess.Popen(argv, env=sb._env(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sb.clients.append(p)
    sb._wait(lambda: find(sb, cls), 20, argv[0])
    sb.settle(1.0)
    move(sb, cls, geo)


def js_win(cls):
    return ("var c = workspace.stackingOrder.filter(function (w) { return w.normalWindow && w.resourceClass !== 'qml' && "
            "w.resourceClass.indexOf(%s) >= 0 })[0];" % json.dumps(cls))


def move(sb, cls, geo, activate=True):
    x, y, w, h = geo
    sb.probe(js_win(cls) + " c.setMaximize(false, false); c.frameGeometry = {x:%d,y:%d,width:%d,height:%d};"
             " %s return 1" % (x, y, w, h, "workspace.activeWindow = c;" if activate else ""))
    sb.settle(0.4)


def activate(sb, cls):
    sb.probe(js_win(cls) + " workspace.activeWindow = c; return 1")
    sb.settle(0.3)


def titlebar(sb, cls):
    g = find(sb, cls)["g"]
    return (g["x"] + g["w"] / 2, g["y"] + 14)


class Recorder:
    """Grabs frames on a thread until stopped (20 a second at most); gif()
    writes the animation. A raw frame is 8 MB, so they go on disk
    (/var/tmp), not in a /tmp that lives in memory."""

    def __init__(self, sb):
        self.sb, self.dir = sb, Path(tempfile.mkdtemp(prefix="kso-media-", dir="/var/tmp"))
        self.frames, self.stop_flag = [], False

    def __enter__(self):
        self.thread = threading.Thread(target=self._run)
        self.thread.start()
        return self

    def _run(self):
        while not self.stop_flag:
            t = time.time()
            raw, w, h, stride, fmt = self.sb.capture()
            path = self.dir / ("%05d.raw" % len(self.frames))
            path.write_bytes(raw)
            self.frames.append((t, path, w, h, stride, fmt))
            time.sleep(max(0.05 - (time.time() - t), 0))

    def __exit__(self, exc_type, *exc):
        self.stop_flag = True
        self.thread.join()
        if exc_type:
            shutil.rmtree(self.dir, ignore_errors=True)

    def gif(self, name, crop=None, width=1280, fps=15):
        lst = self.dir / "list.txt"
        lines = []
        for i, (t, raw, w, h, stride, fmt) in enumerate(self.frames):
            png = raw.with_suffix(".png")
            _write_png(str(png), raw.read_bytes(), w, h, stride, fmt)
            raw.unlink()
            nxt = self.frames[i + 1][0] if i + 1 < len(self.frames) else t + 0.1
            lines += ["file '%s'" % png, "duration %.3f" % max(nxt - t, 0.02)]
        lines.append("file '%s'" % png)
        lst.write_text("\n".join(lines) + "\n")
        vf = ("crop=%d:%d:%d:%d," % crop if crop else "") + (
            "fps=%d,scale=%d:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];"
            "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" % (fps, width))
        out = OUT / (name + ".gif")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst),
                        "-vf", vf, "-loop", "0", str(out)], check=True)
        shutil.rmtree(self.dir, ignore_errors=True)
        print("%s: %d frames, %.0f kB" % (out.name, len(self.frames), out.stat().st_size / 1024), flush=True)


def still(sb, name, crop=None, width=1280):
    raw, w, h, stride, fmt = sb.capture()
    tmp = Path(tempfile.mkdtemp(prefix="kso-still-")) / "full.png"
    _write_png(str(tmp), raw, w, h, stride, fmt)
    vf = ("crop=%d:%d:%d:%d," % crop if crop else "") + "scale=%d:-1:flags=lanczos" % width
    out = OUT / (name + ".png")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(tmp), "-vf", vf, str(out)], check=True)
    shutil.rmtree(tmp.parent, ignore_errors=True)
    print("%s: %.0f kB" % (out.name, out.stat().st_size / 1024), flush=True)


def glide(sb, a, b, ms=500):
    """Pointer from a to b (no button change), smoothly."""
    steps = max(int(ms / 16), 2)
    for i in range(1, steps + 1):
        f = i / steps
        f = f * f * (3 - 2 * f)
        sb.pointer.move(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)
        time.sleep(ms / 1000 / steps)
    return b


def press(sb, down):
    sb.pointer.button(down)
    time.sleep(0.08)


def desk(sb):
    launch(sb, ["dolphin", "--new-window"], "dolphin", (180, 150, 980, 640))
    # A copy outside the repository: Kate shows the git branch otherwise.
    code = sb.root / "home" / "Projects" / "main.js"
    shutil.copy(REPO / "contents" / "code" / "main.js", code)
    launch(sb, ["kate", "-n", str(code)], "kate", (760, 230, 980, 640))
    launch(sb, ["konsole", "--workdir", str(sb.root / "home")], "konsole", (420, 330, 900, 560))
    sb.pointer.move(1500, 800)
    sb.settle(2.5)  # the launch cursor and Konsole's size label fade


def scene_popup():
    """The hero: a window dragged to the top, the popup, zones lit, a snap."""
    with MediaSandbox() as sb:
        dress(sb)
        desk(sb)
        with Recorder(sb) as rec:
            time.sleep(0.6)
            at = glide(sb, (1500, 800), titlebar(sb, "konsole"), 600)
            press(sb, True)
            at = glide(sb, at, (930, 330), 500)
            at = glide(sb, at, (960, 40), 700)
            time.sleep(0.5)
            p = S.popup(sb)
            for zone, card in (("left", 0), ("top", 1), ("topRight", 2), ("right", 0)):
                at = glide(sb, at, S.zone_point(p, zone, layout_index=card, cards=3), 450)
                time.sleep(0.9)
            press(sb, False)
            time.sleep(0.4)
            glide(sb, at, (1300, 600), 500)
            time.sleep(1.2)
        rec.gif("popup")


def scene_layouts():
    """All seven cards in the popup, the zone overlay behind."""
    cfg = {"layoutSlot%d" % n: str(n - 1) for n in range(1, 8)}
    with MediaSandbox(cfg) as sb:
        dress(sb)
        desk(sb)
        at = glide(sb, (960, 700), titlebar(sb, "konsole"), 300)
        press(sb, True)
        at = glide(sb, at, (960, 300), 400)
        at = glide(sb, at, (960, 30), 400)
        time.sleep(0.6)
        p = S.popup(sb)
        glide(sb, at, S.zone_point(p, "left", layout_index=3, cards=7), 400)
        time.sleep(1.2)
        still(sb, "layouts")
        press(sb, False)


def scene_meta_t():
    """The Meta+T card: a wide column and two tiles beside it, from KDE's
    editor. Dolphin is in the upper one; Konsole goes to the lower one, Kate
    to the wide column."""
    card = (130, 70)  # the work area's shape, less the panel
    with MediaSandbox({"customCard": "true"}) as sb:
        dress(sb)
        S.set_custom_tiles(sb, S.COLUMNS, [[0, 0, 0.62, 1], [0.62, 0, 0.38, 1]], padding=12)
        sb.probe("workspace.rootTile(workspace.screens[0], workspace.desktops[0]).tiles[1].split(%d); return 1" % S.ROWS)
        desk(sb)
        sb.probe(js_win("dolphin") + " workspace.rootTile(workspace.screens[0], workspace.desktops[0])"
                 ".tiles[1].tiles[0].manage(c); return 1")
        sb.settle(0.8)
        with Recorder(sb) as rec:
            time.sleep(0.6)
            at = (1500, 800)
            for cls, stops in (("konsole", ((0.31, 0.5), (0.81, 0.25), (0.81, 0.75))), ("kate", ((0.31, 0.5),))):
                at = glide(sb, at, titlebar(sb, cls), 600)
                press(sb, True)
                at = glide(sb, at, (960, 320), 450)
                at = glide(sb, at, (960, 40), 600)
                time.sleep(0.5)
                p = S.popup(sb)
                for fx, fy in stops:
                    at = glide(sb, at, S.custom_point(p, fx, fy, cards=4, card=card), 500)
                    time.sleep(0.9)
                press(sb, False)
                time.sleep(0.9)
            glide(sb, at, (1300, 560), 500)
            time.sleep(1.2)
        rec.gif("meta-t")


def scene_assist():
    """Snap Assist: a snap, the empty half lit with cards, a click fills it."""
    with MediaSandbox({"snapAssist": "true"}) as sb:
        dress(sb)
        desk(sb)
        activate(sb, "kate")
        with Recorder(sb) as rec:
            time.sleep(0.5)
            at = glide(sb, (1500, 850), titlebar(sb, "kate"), 600)
            press(sb, True)
            at = glide(sb, at, (960, 300), 500)
            at = glide(sb, at, (960, 40), 600)
            time.sleep(0.4)
            p = S.popup(sb)
            at = glide(sb, at, S.zone_point(p, "left", layout_index=0, cards=3), 450)
            time.sleep(0.8)
            press(sb, False)
            aw = S.wait_for(lambda: S.assist_windows(sb).get("right"), 4)
            time.sleep(1.4)
            host = aw if isinstance(aw, dict) and "geo" in aw else S.assist_windows(sb)["right"]
            card = S.assist_card_centre(host, 2, 1)
            at = glide(sb, at, card, 700)
            time.sleep(0.7)
            press(sb, True)
            press(sb, False)
            time.sleep(1.8)
        rec.gif("snap-assist")


def scene_pills():
    """Windows from elsewhere: badges on the cards."""
    cfg = {"snapAssist": "true", "snapAssistScope": "3", "snapAssistMinimized": "true"}
    with MediaSandbox(cfg, desktops=2) as sb:
        dress(sb)
        desk(sb)
        sb.probe(js_win("dolphin") + " c.minimized = true; return 1")
        sb.probe(js_win("konsole") + " c.desktops = [workspace.desktops[1]]; return 1")
        sb.settle(0.5)
        activate(sb, "kate")
        sb.pointer.move(700, 600)
        sb.shortcut(S.KEY_LEFTMETA, S.KEY_LEFT)
        S.wait_for(lambda: S.assist_windows(sb).get("right"), 4)
        time.sleep(1.5)
        sb.pointer.move(1500, 1000)
        time.sleep(0.3)
        still(sb, "snap-assist-pills", crop=(760, 340, 1060, 350), width=760)


def scene_swap():
    """The swap offer: Kate moved onto Dolphin's half, the half it left lit
    with Dolphin's card first, marked with the swap badge."""
    with MediaSandbox({"snapAssist": "true"}) as sb:
        dress(sb)
        desk(sb)
        activate(sb, "dolphin")
        sb.shortcut(S.KEY_LEFTMETA, S.KEY_RIGHT)
        activate(sb, "konsole")
        activate(sb, "kate")
        sb.shortcut(S.KEY_LEFTMETA, S.KEY_LEFT)
        sb.settle(1.0)
        sb.shortcut(S.KEY_LEFTMETA, S.KEY_RIGHT)
        host = S.wait_for(lambda: S.assist_windows(sb).get("left"), 4)
        time.sleep(1.5)
        sb.pointer.move(1500, 1000)
        time.sleep(0.3)
        x0, y0, w0, h0 = S.assist_card_rect(host, 2, 0)
        x1, y1, w1, h1 = S.assist_card_rect(host, 2, 1)
        pad = 40
        x, y = int(x0) - pad, int(y0) - pad
        w, h = int(x1 + w1) + pad - x, int(max(y0 + h0, y1 + h1)) + pad - y
        still(sb, "snap-assist-swap", crop=(w, h, x, y), width=w)


def scene_groups():
    """Snapped windows come up together over a floating one: a click on
    Kate brings Dolphin up too; Alt+Tab to Konsole, then a click on Dolphin
    brings Kate up with it."""
    with MediaSandbox({"snapGroups": "true"}) as sb:
        dress(sb)
        desk(sb)
        activate(sb, "kate")
        sb.shortcut(S.KEY_LEFTMETA, S.KEY_LEFT)
        activate(sb, "dolphin")
        sb.shortcut(S.KEY_LEFTMETA, S.KEY_RIGHT)
        move(sb, "konsole", (560, 220, 800, 560))
        sb.pointer.move(960, 980)
        sb.settle(1.5)
        with Recorder(sb) as rec:
            time.sleep(1.2)
            at = glide(sb, (960, 980), (220, 640), 900)
            time.sleep(0.3)
            press(sb, True)
            press(sb, False)
            time.sleep(1.8)
            sb.shortcut(KEY_LEFTALT, KEY_TAB, settle=0.2)
            time.sleep(1.6)
            at = glide(sb, at, (1700, 640), 1000)
            time.sleep(0.3)
            press(sb, True)
            press(sb, False)
            time.sleep(1.8)
        rec.gif("snap-groups")


def scene_settings():
    """The settings page, Breeze Dark, rendered from contents/ui/config.ui."""
    with MediaSandbox() as sb:
        dress(sb)
        p = subprocess.Popen(["python3", "-I", str(HERE / "media" / "show_ui.py"), str(REPO / "contents/ui/config.ui")],
                             env=sb._env(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        sb.clients.append(p)
        sb._wait(lambda: find(sb, "systemsettings"), 20, "settings window")
        sb.settle(1.5)
        g = (find(sb, "systemsettings"))["g"]
        sb.probe(js_win("systemsettings")
                 + " c.frameGeometry = {x:%d,y:%d,width:c.width,height:c.height}; return 1"
                 % ((1920 - g["w"]) // 2, max((1036 - g["h"]) // 2, 0)))
        sb.settle(0.6)
        g = (find(sb, "systemsettings"))["g"]
        sb.pointer.move(1900, 1000)
        pad = 24
        still(sb, "settings", crop=(int(g["w"]) + 2 * pad, int(g["h"]) + 2 * pad, int(g["x"]) - pad, int(g["y"]) - pad),
              width=int(g["w"]) + 2 * pad)


SCENES = {"popup": scene_popup, "layouts": scene_layouts, "meta-t": scene_meta_t, "snap-assist": scene_assist,
          "pills": scene_pills, "swap": scene_swap, "snap-groups": scene_groups, "settings": scene_settings}

if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for name in sys.argv[1:] or list(SCENES):
        SCENES[name]()
