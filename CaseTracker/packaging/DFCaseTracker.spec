# PyInstaller build spec — run from the CaseTracker folder:  pyinstaller packaging/DFCaseTracker.spec
# Produces dist/DF Case Tracker/ (a folder build: starts fast and is less likely to trip antivirus than one-file builds).
import os
from PyInstaller.utils.hooks import collect_submodules

ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))
ICON = os.path.join(ROOT, "assets", "app.ico")

a = Analysis(
    [os.path.join(ROOT, "desktop.py")],
    pathex=[ROOT],
    datas=[(os.path.join(ROOT, "static"), "static")],
    hiddenimports=collect_submodules("webview.platforms") if os.name == "nt" else [],
    excludes=["tkinter", "unittest", "pydoc", "test"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz, a.scripts, [],
    exclude_binaries=True,
    name="DF Case Tracker",
    icon=ICON,
    console=False,          # no black console window
    upx=False,              # UPX-packed exes get flagged by antivirus far more often
    version=os.path.join(SPECPATH, "version_info.txt") if os.path.exists(os.path.join(SPECPATH, "version_info.txt")) else None,
)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="DF Case Tracker")
