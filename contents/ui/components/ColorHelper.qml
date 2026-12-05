// Design tokens ported from KZones (https://github.com/gerritdevriese/kzones),
// ColorHelper.qml as of 0.9.3 (GPL-3.0). Used under the project's license;
// see NOTICE at the repo root.
import QtQuick
import org.kde.kirigami as Kirigami

Item {
    Kirigami.Theme.colorSet: Kirigami.Theme.View

    property var theme: {
        const brightness = Kirigami.ColorUtils.brightnessForColor(Kirigami.Theme.backgroundColor);
        return brightness === Kirigami.ColorUtils.Light ? "light" : "dark";
    }

    property var buttonColor: {
        if (theme === "light")
            return Kirigami.ColorUtils.tintWithAlpha(Kirigami.Theme.backgroundColor, "black", 0.15);

        if (theme === "dark")
            return Kirigami.ColorUtils.tintWithAlpha(Kirigami.Theme.backgroundColor, "white", 0.10);
    }

    property var accentColor: {
        return Kirigami.Theme.hoverColor;
    }

    // Zone outline overlay tokens (v1.2.1 pattern): translucent accent fill
    // with a stronger accent border, over the Kirigami highlight color.
    // fillAlpha and borderAlpha are set by the overlay's caller from
    // main.js (OVERLAY_FILL_ALPHA, OVERLAY_BORDER_ALPHA), so the look has one
    // source; the border stays near-opaque so the zone reads crisply. The
    // defaults equal those constants, so a ColorHelper used without them
    // draws the same look.
    property real fillAlpha: 0.5     // same as OVERLAY_FILL_ALPHA
    property real borderAlpha: 0.85  // same as OVERLAY_BORDER_ALPHA
    property var highColor: Kirigami.Theme.highlightColor
    property var overlayFill: withAlpha(highColor, fillAlpha)
    property var overlayBorder: withAlpha(highColor, borderAlpha)

    function withAlpha(c, a) {
        return Qt.rgba(c.r, c.g, c.b, a)
    }

    function getBorderColor(color) {
        if (theme === "light")
            return Kirigami.ColorUtils.tintWithAlpha(color, "black", 0.15);

        if (theme === "dark")
            return Kirigami.ColorUtils.tintWithAlpha(color, "white", 0.1);
    }
}
