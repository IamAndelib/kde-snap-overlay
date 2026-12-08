"""Runs window.qml as an app with its own Wayland app id (its resourceClass in
KWin), for the joint tests with Window Geometry Restore, which remembers a
window by it; Qt's qml tool always reports org.qt-project.qml. Arguments: the
app id, then window.qml's own (options, then the title)."""
import sys
from pathlib import Path

from PySide6.QtGui import QGuiApplication
from PySide6.QtQml import QQmlApplicationEngine

app = QGuiApplication([sys.argv[0], "--", *sys.argv[2:]])
app.setDesktopFileName(sys.argv[1])
engine = QQmlApplicationEngine(str(Path(__file__).with_name("window.qml")))
sys.exit(app.exec() if engine.rootObjects() else 1)
