"""Shows contents/ui/config.ui in a dialog shaped like KWin's script settings
dialog (title, the form, Help/Defaults/OK/Apply/Cancel), with the system's
Qt and Breeze, for dev/media.py's settings screenshot. Argument: the .ui."""
import sys

from PySide6.QtCore import QFile, QIODevice
from PySide6.QtUiTools import QUiLoader
from PySide6.QtWidgets import QApplication, QDialog, QDialogButtonBox, QLabel, QVBoxLayout

app = QApplication(sys.argv[:1])
app.setDesktopFileName("systemsettings")  # its icon in the title bar
app.setStyle("Breeze")
f = QFile(sys.argv[1])
f.open(QIODevice.ReadOnly)
form = QUiLoader().load(f)
f.close()
dlg = QDialog()
dlg.setWindowTitle("Configure — System Settings")
lay = QVBoxLayout(dlg)
title = QLabel("KDE Snap Overlay")
font = title.font()
font.setPointSizeF(font.pointSizeF() * 1.4)
title.setFont(font)
lay.addWidget(title)
lay.addWidget(form)
B = QDialogButtonBox.StandardButton
lay.addWidget(QDialogButtonBox(B.Help | B.RestoreDefaults | B.Ok | B.Apply | B.Cancel))
dlg.show()
sys.exit(app.exec())
