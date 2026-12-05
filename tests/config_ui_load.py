"""Loads contents/ui/config.ui the way KWin's script settings dialog does
(QUiLoader) and checks that every <entry> in contents/config/main.xml has its
kcfg_<name> widget, every card its cardPicture_<id> and cardName_<id> labels,
and each of the seven card positions a kcfg_layoutSlot<N> drop-down with
eight items (None and the seven cards). Container only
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
        for card in CARD_IDS:
            for prefix in ("cardPicture_", "cardName_"):
                if form.findChild(QLabel, prefix + card) is None:
                    problems.append("no label named " + prefix + card)
        for n in range(1, SLOTS + 1):
            name = "kcfg_layoutSlot%d" % n
            combo = form.findChild(QComboBox, name)
            if combo is None:
                problems.append("no drop-down named " + name)
                continue
            if combo.count() != len(CARD_IDS) + 1:
                problems.append("%s has %d items, expected %d" % (name, combo.count(), len(CARD_IDS) + 1))
            elif combo.itemText(0) != "None":
                problems.append("%s item 0 is %r, expected 'None'" % (name, combo.itemText(0)))
            if combo.currentIndex() != slot_defaults.get("layoutSlot%d" % n, -1):
                problems.append("%s shows item %d, expected its main.xml default %s"
                                % (name, combo.currentIndex(), slot_defaults.get("layoutSlot%d" % n)))
            if combo.isEditable():
                problems.append(name + " is editable (KConfigDialogManager would store its text)")

    for p in problems:
        print("FAIL:", p)
    if not problems:
        print("OK: config.ui loads, %d kcfg_ widgets, %d card pictures and names, %d position drop-downs found"
              % (len(keys), len(CARD_IDS), SLOTS))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
