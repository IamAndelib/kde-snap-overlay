"""Loads contents/ui/config.ui the way KWin's script settings dialog does
(QUiLoader) and checks that every <entry> in contents/config/main.xml has its
kcfg_<name> widget and each of the seven card positions a kcfg_layoutSlot<N> drop-down with
eight items (None and the seven cards), and that the form is no taller than
MAX_HEIGHT, so System Settings opens it as a normal-size dialog rather than one
as tall as the screen (the two-column layout is about 520 px), and that the
Ko-fi line's link opens in the browser. Container only
(needs PySide6):

    QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py

KSO_ROOT=/path/to/copy checks another checkout. Exits non-zero on failure.
"""
import os
import re
import sys

from PySide6.QtCore import QFile, QIODevice
from PySide6.QtUiTools import QUiLoader
from PySide6.QtWidgets import QApplication, QCheckBox, QComboBox, QLabel, QWidget

CARD_IDS = ["columns", "rows", "quadrants", "leftHalfRightQuarters",
            "rightHalfLeftQuarters", "topHalfBottomQuarters", "bottomHalfTopQuarters"]
SLOTS = 7
# The groups that only matter with the popup on.
FOLLOW_THE_POPUP = ["cardsGroup", "popupGroup", "overlayGroup"]
# The options that only matter with Snap Assist on.
DEPENDS_ON_SNAP_ASSIST = ["label_snapAssistScope", "kcfg_snapAssistScope", "kcfg_snapAssistMinimized"]
MAX_HEIGHT = 700  # px, the form's size hint; one column of six groups was about 960
ROOT = os.environ.get("KSO_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    problems = []
    with open(os.path.join(ROOT, "contents/config/main.xml"), encoding="utf-8") as f:
        xml = f.read()
    keys = re.findall(r'<entry\s+name="(\w+)"', xml)
    slot_defaults = {m[0]: int(m[1]) for m in
                     re.findall(r'<entry\s+name="(layoutSlot\d)"[^>]*>.*?<default>(\d+)</default>', xml, re.S)}
    if not keys:
        problems.append("main.xml has no entries")

    # QWidget needs an application object alive while the form is built.
    app = QApplication.instance() or QApplication(sys.argv[:1])
    assert app is not None
    loader = QUiLoader()
    ui_file = QFile(os.path.join(ROOT, "contents/ui/config.ui"))
    if not ui_file.open(QIODevice.ReadOnly):
        print("FAIL: cannot open config.ui")
        return 1
    form = loader.load(ui_file)
    ui_file.close()

    if form is None or loader.errorString():
        problems.append("QUiLoader: %s" % (loader.errorString() or "returned no widget"))
    elif not isinstance(form, QWidget):
        problems.append("root is not a QWidget")
    else:
        for key in keys:
            if form.findChild(QWidget, "kcfg_" + key) is None:
                problems.append("no widget named kcfg_" + key)
        for n in range(1, SLOTS + 1):
            name = "kcfg_layoutSlot%d" % n
            combo = form.findChild(QComboBox, name)
            if combo is None:
                problems.append("no drop-down named " + name)
                continue
            # Slot 1 holds the seven cards; slots 2-7 the seven cards, then None.
            want = len(CARD_IDS) + (0 if n == 1 else 1)
            if combo.count() != want:
                problems.append("%s has %d items, expected %d" % (name, combo.count(), want))
            elif n == 1 and combo.findText("None") >= 0:
                problems.append(name + " offers None (position 1 always has a card)")
            elif n > 1 and combo.itemText(want - 1) != "None":
                problems.append("%s last item is %r, expected 'None'" % (name, combo.itemText(want - 1)))
            if combo.currentIndex() != slot_defaults.get("layoutSlot%d" % n, -1):
                problems.append("%s shows item %d, expected its main.xml default %s"
                                % (name, combo.currentIndex(), slot_defaults.get("layoutSlot%d" % n)))
            if combo.isEditable():
                problems.append(name + " is editable (KConfigDialogManager would store its text)")
        support = form.findChild(QLabel, "supportLabel")
        if support is None:
            problems.append("no supportLabel (the Ko-fi line)")
        elif not support.openExternalLinks() or 'href="https://ko-fi.com/iamandelib"' not in support.text():
            problems.append("supportLabel does not open https://ko-fi.com/iamandelib")
        # The popup's three groups follow its check box, on by default: saved
        # enabled, greyed out while it is off, back again with it on.
        popup = form.findChild(QCheckBox, "kcfg_showPopup")
        followers = [form.findChild(QWidget, n) for n in FOLLOW_THE_POPUP]
        if popup is None or None in followers:
            problems.append("the popup's check box or one of its groups is missing")
        else:
            states = [popup.isChecked(), [g.isEnabled() for g in followers]]
            for on in (False, True):
                popup.setChecked(on)
                states.append([g.isEnabled() for g in followers])
            if states != [True, [True] * 3, [False] * 3, [True] * 3]:
                problems.append("the popup's groups do not follow its check box: %s" % states)
        # Snap Assist's own options are greyed out while it is off: saved
        # disabled (its default is off), and the form's own connections
        # follow the check box, which KConfigDialogManager sets from the
        # stored value with the box's signals let through.
        toggle = form.findChild(QCheckBox, "kcfg_snapAssist")
        dependents = [form.findChild(QWidget, n) for n in DEPENDS_ON_SNAP_ASSIST]
        if toggle is None or None in dependents:
            problems.append("Snap Assist's check box or one of its options is missing")
        else:
            def enabled():
                return [w.objectName() for w in dependents if w.isEnabled()]
            if enabled():
                problems.append("enabled while Snap Assist is off: " + ", ".join(enabled()))
            toggle.setChecked(True)
            if len(enabled()) != len(dependents):
                problems.append("still greyed out with Snap Assist on: "
                                + ", ".join(sorted(set(DEPENDS_ON_SNAP_ASSIST) - set(enabled()))))
            toggle.setChecked(False)
            if enabled():
                problems.append("not greyed out again with Snap Assist off: " + ", ".join(enabled()))
        # Auto swap's fit check is greyed out while auto swap is off, the
        # same way; size-aware zones greys nothing out and is never greyed.
        swap = form.findChild(QCheckBox, "kcfg_autoSwap")
        fit = form.findChild(QCheckBox, "kcfg_autoSwapFitCheck")
        aware = form.findChild(QCheckBox, "kcfg_sizeAwareZones")
        if swap is None or fit is None or aware is None:
            problems.append("auto swap, its fit check or size-aware zones is missing")
        else:
            if fit.isEnabled():
                problems.append("the fit check is enabled while auto swap is off")
            swap.setChecked(True)
            if not fit.isEnabled():
                problems.append("the fit check is still greyed out with auto swap on")
            swap.setChecked(False)
            if fit.isEnabled():
                problems.append("the fit check is not greyed out again with auto swap off")
            if not aware.isEnabled():
                problems.append("size-aware zones is greyed out")
        # Remembering snap groups, the same way under snap groups.
        groups = form.findChild(QCheckBox, "kcfg_snapGroups")
        remember = form.findChild(QCheckBox, "kcfg_snapGroupsRemember")
        if groups is None or remember is None:
            problems.append("snap groups or its remember option is missing")
        else:
            states = [remember.isEnabled()]
            for on in (True, False):
                groups.setChecked(on)
                states.append(remember.isEnabled())
            if states != [False, True, False]:
                problems.append("remembering groups does not follow snap groups: enabled %s" % states)
        height = form.sizeHint().height()
        if height > MAX_HEIGHT:
            problems.append("the form is %d px tall, more than %d (the dialog would fill the screen)"
                            % (height, MAX_HEIGHT))

    for p in problems:
        print("FAIL:", p)
    if not problems:
        print("OK: config.ui loads, %d kcfg_ widgets, %d position drop-downs found"
              % (len(keys), SLOTS))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
