<div align="center">

<img src="assets/icon.svg" width="112" alt="KDE Snap Overlay logo">

# KDE Snap Overlay

**Snap Layouts for KDE Plasma 6.**<br>
Drag a window to the top of the screen, drop it on a layout, done.

[![Plasma 6](https://img.shields.io/badge/Plasma-6-1d99f3?logo=kde&logoColor=white)](https://kde.org/plasma-desktop/)
[![Wayland](https://img.shields.io/badge/Wayland-ready-ffbc00?logo=wayland&logoColor=white)](https://wayland.freedesktop.org/)
[![Latest release](https://img.shields.io/github/v/release/IamAndelib/kde-snap-overlay?color=2ea44f)](https://github.com/IamAndelib/kde-snap-overlay/releases/latest)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)](LICENSE)
[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-support%20this%20project-ff5e5b?logo=kofi&logoColor=white)](https://ko-fi.com/iamandelib)

[Install](#install) · [Features](#features) · [User guide](docs/guide.md) · [Changelog](CHANGELOG.md) · [Support](#support-the-project)

<img src="screenshots/popup.gif" width="900" alt="Dragging Konsole to the top of the screen: a popup of layouts drops down, the zones light up, and the window snaps to the right half">

</div>

## Why you'll like it

|  |  |
| --- | --- |
| 🧩 **KWin's own tiling** | Every drop is KWin's native quick tiling, so windows stick together and resize their neighbours exactly as with Plasma's edge tiling. |
| 🎨 **Looks like Plasma** | A real Plasma dialog in your theme and accent colour, with blur behind it. Light, dark, any accent. |
| 🖥️ **Every monitor** | Multi-monitor and per-monitor virtual desktops. The cards take the shape of the monitor you're on: wide on an ultrawide, tall on a portrait one. |
| 🤝 **Stays out of the way** | The very top edge still maximizes, corners and edges still tile, Escape still cancels. |
| 👥 **Layouts that stay together** | Turn on snap groups and the windows snapped beside the one you click come up with it. Let it remember them and you can keep several layouts on one desktop. |
| ✨ **Optional extras** | Your Meta+T layout as a card, Snap Assist, snap groups, auto swap and size-aware zones. Each is off until you turn it on. |

## Features

### Snap layouts at the top edge

Drag any window toward the top of the screen and a popup of layouts slides down. Hover a zone and the screen shows exactly where the window will go; let go and it snaps. Drop anywhere else and nothing happens.

### Seven layouts, in your order

Columns, rows and quadrants by default, plus four layouts of one half and two quarters. Show up to seven, in any order. On a narrow screen they wrap into rows.

<p align="center"><img src="screenshots/layouts.png" width="900" alt="The popup with all seven layout cards, the left half of the screen lit as a preview"></p>

### Your Meta+T layout <sup>opt in</sup>

Want three rows on a portrait monitor, or a wide column with two tiles beside it? Draw it once in KDE's own tiling editor (**Meta+T**), tick *Show your Meta+T layout*, and it's the last card in the popup. Each monitor and virtual desktop shows its own layout, and windows land with the gaps you set. Needs Plasma 6.4 or later.

<p align="center"><img src="screenshots/meta-t.gif" width="900" alt="The popup's last card shows a wide column and two tiles beside it; Konsole drops into the lower tile and Kate into the wide column, next to Dolphin"></p>

Floating tiles work too. Where they're stacked, the card draws them apart so each is easy to hit, and a window dropped in the back one stays behind those in front. Snap Assist, auto swap and snap groups only work with the other cards.

### Snap Assist <sup>opt in</sup>

Snap one window and the rest of the layout lights up, with a card for each of your other windows. Click a card, or drag it onto a zone, and it fills that zone. The next empty zone is offered until the layout is full. Escape closes it.

It goes by what you see: windows hidden under a maximized one don't count as filling their places. Snap your editor over a maximized browser and the browser is the first one offered for the other half, whatever is tiled underneath.

<p align="center"><img src="screenshots/snap-assist.gif" width="900" alt="Kate snaps to the left half; the right half lights up with cards of Dolphin and Konsole; a click on Dolphin tiles it there"></p>

It can also offer windows from other desktops, other monitors and minimized ones. A pill in your accent colour says where each comes from. With many windows the cards shrink and the zone scrolls.

<p align="center"><img src="screenshots/snap-assist-pills.png" width="640" alt="Snap Assist cards with accent pills reading Minimized and Desktop 2"></p>

Move a snapped window onto another of the same size and it offers to swap them: the covered window comes first for the place you left, marked with two arrows; pick it and the two trade places. Or tick *Auto swap windows snapped into the same zone* and they trade places at once, with or without Snap Assist.

<p align="center"><img src="screenshots/snap-assist-swap.png" width="640" alt="Snap Assist cards after Kate was moved onto Dolphin: Dolphin's card comes first with a round accent badge of two arrows, then Konsole's"></p>

### Snap groups <sup>opt in</sup>

Bring up one snapped window (a click, its taskbar entry, Alt+Tab) and the windows snapped beside it come up with it, over whatever floated on top. Only the one you picked gets the focus.

Tick *Remember snapped groups* as well, and you can keep several layouts on one desktop, one over the other:

| You snapped | You click | Comes up with it |
| --- | --- | --- |
| Terminal 1 + Terminal 2 | Terminal 1 | Terminal 2 |
| Editor + browser, over the terminals | Editor | Browser |

It works with all seven layouts, from pairs to four quarters. To change partners, snap a window beside another: the latest snap wins. Groups last until you log out or unplug their monitor. With snap groups off, a click brings up only the window you clicked. [More in the guide](docs/guide.md#snap-groups).

<p align="center"><img src="screenshots/snap-groups.gif" width="900" alt="Kate and Dolphin are snapped side by side under a floating Konsole; clicking Kate brings Dolphin up with it"></p>

### Size-aware zones <sup>opt in</sup>

Some apps can't shrink below a certain size, and KWin tiles them anyway, so they spill over their neighbour. Tick *Dim the zones a window is too big for* and, while you drag such a window, the zones it can't fit are dimmed and can't be picked. In Snap Assist its card is marked *Oversized* where it doesn't fit, and you can still drag it onto a zone that's big enough. Auto swap has a matching option: *Don't swap a window into a zone too small for it*.

### A settings page

Every option in System Settings, in two tidy columns, each with a sensible range. A matching edge-tiling highlight comes with it, so KWin's own edge preview looks like the zone overlay.

<p align="center"><img src="screenshots/settings.png" width="760" alt="The KDE Snap Overlay settings page in two columns"></p>

## Install

Needs **Plasma 6** (tested on 6.8) on **Wayland**.

Works with [Window Geometry Restore](https://github.com/IamAndelib/window-geometry-restore) 1.5.0 or newer: a window it puts back into its tile, after a maximize or as an app reopens, doesn't open Snap Assist.

**From the KDE Store:** System Settings → Window Management → KWin Scripts → **Get New Scripts…**, search for *KDE Snap Overlay*, install, tick it and press **Apply**.

**From a file:** download `kde-snap-overlay-2.5.0.kwinscript` from the [latest release](https://github.com/IamAndelib/kde-snap-overlay/releases/latest), then KWin Scripts → **Install from File…**, tick *KDE Snap Overlay* and press **Apply**.

**With the installer** (also sets up the matching edge-tiling highlight):

```sh
git clone https://github.com/IamAndelib/kde-snap-overlay.git
cd kde-snap-overlay
./install.sh
```

After an upgrade, log out and back in: KWin keeps running the old version until the session ends. Manual commands and uninstalling are in the [user guide](docs/guide.md#uninstall).

## Settings

KWin Scripts → *KDE Snap Overlay* → **Configure** (the gear). The Meta+T card, Snap Assist, snap groups, auto swap and size-aware zones are off until you tick them. Only want Snap Assist with Meta+arrow or the screen edges? Untick *Show the popup when you drag a window to the top of the screen*. Changes apply at your next login, or right away with:

```sh
qdbus6 org.kde.KWin /KWin reconfigure   # qdbus-qt6 on Fedora and its derivatives
```

Every key, its default and its range is in the [user guide](docs/guide.md#settings).

## Support the project

KDE Snap Overlay is free, open source and stays that way. It's built and tested in my spare time. If it makes your desktop nicer, a coffee keeps it going:

<p align="center"><a href="https://ko-fi.com/iamandelib"><img src="https://storage.ko-fi.com/cdn/kofi2.png?v=6" alt="Buy Me a Coffee at ko-fi.com" height="44"></a></p>

Other ways to help: ⭐ star the repo, rate it on the KDE Store, [report a bug](https://github.com/IamAndelib/kde-snap-overlay/issues/new/choose), or tell a friend who runs Plasma.

## Documentation

- [User guide](docs/guide.md): every setting, Snap Assist and snap groups in detail, the edge highlight, troubleshooting and limits.
- [Changelog](CHANGELOG.md): what's new in each release.
- [Contributing](CONTRIBUTING.md): setup, tests, conventions and releases. The architecture is in [docs/architecture.md](docs/architecture.md), and the KWin internals it relies on are in [docs/kwin-notes.md](docs/kwin-notes.md).

With `debugLog` on, `journalctl --user -f | grep kde-snap-overlay` shows what the script does on each drag.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Parts of the popup and overlay are derived from [KZones](https://github.com/gerritdevriese/kzones) (GPL-3.0-or-later, Gerrit de Vries and contributors); see [NOTICE](NOTICE).
