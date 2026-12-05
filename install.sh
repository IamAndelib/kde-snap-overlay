#!/usr/bin/env bash
#
# KDE Snap Overlay - KWin script installer
#
# Installs (or removes) the kde-snap-overlay KWin script and enables it.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_ID="kde-snap-overlay"

# The script uses Qt 6 / KWin 6 APIs only, so Plasma 5 is not supported.
KPACKAGE="kpackagetool6"
KWRITE="kwriteconfig6"
for tool in "$KPACKAGE" "$KWRITE"; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "Error: $tool not found on PATH (KDE Plasma 6 is required)." >&2
        exit 1
    fi
done
# Our edge-tiling highlight: a separate file KWin loads from the user's data dir. It draws
# with contents/outline/Frame.qml from the installed package, so it falls back to KWin's
# own look once the package is gone. It is ours only if it carries the marker; any other
# file there is never touched.
OUTLINE_SRC="$SCRIPT_DIR/contents/outline/outline.qml"
OUTLINE_DST="${XDG_DATA_HOME:-$HOME/.local/share}/kwin/outline/plasma/outline.qml"
OUTLINE_MARKER="kde-snap-overlay outline"
QDBUS="$(command -v qdbus6 || command -v qdbus-qt6 || command -v qdbus || true)"

# Whether the package is installed. grep reads the whole list on purpose:
# with pipefail, an early-exiting `grep -q` can SIGPIPE kpackagetool and
# make the pipeline report "not installed".
is_installed() {
    "$KPACKAGE" --type KWin/Script --list 2>/dev/null | grep -x "$PKG_ID" >/dev/null
}

reconfigure_kwin() {
    if [ -n "$QDBUS" ]; then
        "$QDBUS" org.kde.KWin /KWin reconfigure 2>/dev/null || true
    else
        echo "Note: qdbus not found; reopen/restart KWin or use System Settings to apply." >&2
    fi
}

# Something is at the target, a dangling symlink included ([ -e ] alone misses one).
outline_present() {
    [ -e "$OUTLINE_DST" ] || [ -L "$OUTLINE_DST" ]
}

# We only ever write a regular file, so any symlink there is foreign, even one to a
# file carrying the marker: cp would write through it and rm would delete the link.
outline_is_ours() {
    [ ! -L "$OUTLINE_DST" ] && [ -f "$OUTLINE_DST" ] && grep -qF -- "$OUTLINE_MARKER" "$OUTLINE_DST"
}

# Never fatal: the highlight is an extra, so a failure here warns and the script
# install still completes and enables.
install_outline() {
    if outline_present && ! outline_is_ours; then
        echo ">>> $OUTLINE_DST exists and is not ours; leaving it untouched."
        return 0
    fi
    echo ">>> Installing the edge-tiling highlight..."
    if mkdir -p "$(dirname "$OUTLINE_DST")" && cp "$OUTLINE_SRC" "$OUTLINE_DST"; then
        echo "    The highlight change shows after the next login."
    else
        echo "Warning: could not install the edge-tiling highlight at $OUTLINE_DST;" \
            "the script itself is installed." >&2
    fi
}

remove_outline() {
    if outline_is_ours; then
        rm -f "$OUTLINE_DST"
        echo ">>> Removed the edge-tiling highlight; KWin's default shows after the next login."
    elif outline_present; then
        echo ">>> $OUTLINE_DST is not ours; leaving it untouched."
    fi
}

do_install() {
    echo ">>> Staging runtime files for installation..."
    STAGE_DIR="$(mktemp -d)"
    trap 'rm -rf "$STAGE_DIR"' EXIT
    cp -r "$SCRIPT_DIR/metadata.json" "$SCRIPT_DIR/LICENSE" "$SCRIPT_DIR/NOTICE" "$SCRIPT_DIR/contents" "$STAGE_DIR/"

    echo ">>> Installing KWin script package..."
    UPGRADED=false
    if is_installed; then
        "$KPACKAGE" --type KWin/Script --upgrade "$STAGE_DIR"
        UPGRADED=true
    else
        "$KPACKAGE" --type KWin/Script --install "$STAGE_DIR"
    fi

    install_outline

    echo ">>> Enabling $PKG_ID..."
    "$KWRITE" --file kwinrc --group Plugins --key "${PKG_ID}Enabled" true

    echo ">>> Reloading KWin scripts..."
    reconfigure_kwin

    echo
    echo "Done! To verify:"
    echo "  ${QDBUS:-qdbus6} org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded $PKG_ID"
    echo
    echo "You can also toggle it in System Settings -> Window Management -> KWin Scripts."
    if [ "$UPGRADED" = true ]; then
        echo
        echo "Upgraded: log out and back in to run the new version (KWin can keep a loaded"
        echo "script's old code until the session ends)."
    fi
}

do_uninstall() {
    echo ">>> Disabling $PKG_ID..."
    "$KWRITE" --file kwinrc --group Plugins --key "${PKG_ID}Enabled" false

    echo ">>> Removing KWin script package..."
    if is_installed; then
        "$KPACKAGE" --type KWin/Script --remove "$PKG_ID"
    else
        echo ">>> Package not installed; skipping removal."
    fi

    remove_outline

    echo ">>> Reloading KWin scripts..."
    reconfigure_kwin

    echo
    echo "Done! $PKG_ID has been uninstalled."
}

case "${1:-install}" in
    install|-i|--install)   do_install ;;
    uninstall|-r|--uninstall) do_uninstall ;;
    help|-h|--help)
        echo "Usage: $0 [install|uninstall]"
        echo "  install   (default) Install and enable the KWin script and its edge-tiling highlight."
        echo "  uninstall           Disable and remove the KWin script and our highlight file."
        ;;
    *) echo "Unknown option: $1 (use install or uninstall)" >&2; exit 1 ;;
esac
