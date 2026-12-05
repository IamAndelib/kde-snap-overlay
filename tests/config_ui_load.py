"""Loads contents/ui/config.ui the way KWin's script settings dialog does
(QUiLoader) and checks that every <entry> in contents/config/main.xml has its
kcfg_<name> widget and every card its cardPicture_<id> label. Container only
(needs PySide6):

    QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py

KSO_ROOT=/path/to/copy checks another checkout. Exits non-zero on failure.
"""
import os
import re
import sys

from PySide6.QtCore import QFile, QIODevice
from PySide6.QtUiTools import QUiLoader
from PySide6.QtWidgets import QApplication, QLabel, QWidget

CARD_IDS = ["columns", "rows", "quadrants", "leftHalfRightQuarters",
            "rightHalfLeftQuarters", "topHalfBottomQuarters", "bottomHalfTopQuarters"]
ROOT = os.environ.get("KSO_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    problems = []
    with open(os.path.join(ROOT, "contents/config/main.xml"), encoding="utf-8") as f:
        keys = re.findall(r'<entry\s+name="(\w+)"', f.read())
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
            if form.findChild(QLabel, "cardPicture_" + card) is None:
                problems.append("no label named cardPicture_" + card)

    for p in problems:
        print("FAIL:", p)
    if not problems:
        print("OK: config.ui loads, %d kcfg_ widgets and %d card pictures found" % (len(keys), len(CARD_IDS)))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
