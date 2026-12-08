"""Writes packaging/version_info.txt (Windows exe 'Details' tab) from casetracker.VERSION."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import casetracker as ct  # noqa: E402

v = tuple(int(x) for x in ct.VERSION.split(".")) + (0,)
open(os.path.join(os.path.dirname(__file__), "version_info.txt"), "w", encoding="utf-8").write(f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={v}, prodvers={v}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'DF Case Tracker'),
      StringStruct('FileDescription', '{ct.APP_NAME}'),
      StringStruct('FileVersion', '{ct.VERSION}'),
      StringStruct('InternalName', 'DFCaseTracker'),
      StringStruct('OriginalFilename', 'DF Case Tracker.exe'),
      StringStruct('ProductName', '{ct.APP_NAME}'),
      StringStruct('ProductVersion', '{ct.VERSION}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])]
)
""")
print(ct.VERSION)
