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
from PySide6.QtWidgets import QApplication, QComboBox, QLabel, QWidget

CARD_IDS = ["columns", "rows", "quadrants", "leftHalfRightQuarters",
            "rightHalfLeftQuarters", "topHalfBottomQuarters", "bottomHalfTopQuarters"]
SLOTS = 7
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
