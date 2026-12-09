"""
DF Case Tracker — desktop app entry point (what the Windows installer runs).

Runs the case server privately inside this process and shows the UI in a native app window
(Microsoft Edge WebView2, built into Windows 10/11). No browser, no console window.

  * Data lives in %LOCALAPPDATA%\\DF Case Tracker\\data by default (changeable in Settings).
  * Only one copy runs at a time; launching again brings the open window to the front.
  * The local server requires a random per-launch token, so other programs or users on
    the same PC can't read case data from it.

Fallbacks if WebView2 is unavailable: an Edge "app mode" window, then the default browser.
"""
import ctypes
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

import casetracker as ct

WINDOW_TITLE = ct.APP_NAME


def app_home() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    p = Path(base) / "DF Case Tracker"
    p.mkdir(parents=True, exist_ok=True)
    return p


HOME = app_home()
LOG_FILE = HOME / "app.log"
CONFIG_FILE = HOME / "config.json"
IS_WIN = sys.platform == "win32"


# ----------------------------------------------------------------------------- plumbing
def setup_logging():
    """A windowed .exe has no console, so send output to a log file."""
    if getattr(sys, "frozen", False) or sys.stdout is None:
        try:
            if LOG_FILE.exists() and LOG_FILE.stat().st_size > 1_000_000:
                LOG_FILE.replace(LOG_FILE.with_suffix(".old.log"))
        except OSError:
            pass
        f = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = f
    print(f"\n=== {ct.APP_NAME} {ct.VERSION} started {time.strftime('%Y-%m-%d %H:%M:%S')} ===")


def message_box(text, flags=0x40):
    """flags: 0x40 info, 0x10 error, 0x05 retry/cancel. Returns the button id."""
    print("[message]", text)
    if IS_WIN:
        return ctypes.windll.user32.MessageBoxW(None, text, WINDOW_TITLE, flags | 0x10000)  # MB_SETFOREGROUND
    return 0


_mutex = None


def claim_single_instance() -> bool:
    global _mutex
    if not IS_WIN:
        return True
    k32 = ctypes.windll.kernel32
    _mutex = k32.CreateMutexW(None, False, "Local\\DFCaseTracker_SingleInstance")
    return k32.GetLastError() != 183  # ERROR_ALREADY_EXISTS


def focus_existing_window():
    if not IS_WIN:
        return
    u32 = ctypes.windll.user32
    hwnd = u32.FindWindowW(None, WINDOW_TITLE)
    if hwnd:
        u32.ShowWindow(hwnd, 9)  # SW_RESTORE
        u32.SetForegroundWindow(hwnd)
    else:
        message_box(f"{ct.APP_NAME} is already running.")


def resolve_data_dir() -> Path:
    if os.environ.get("CASETRACKER_DATA"):
        return Path(os.environ["CASETRACKER_DATA"])
    cfg = ct.read_json(CONFIG_FILE, {}) or {}
    default = HOME / "data"
    want = Path(cfg.get("dataDir") or default)
    # A configured folder on a network share / USB drive may be offline. Don't silently switch to an
    # empty folder (it would look like all cases vanished) — ask.
    while want != default:
        try:
            want.mkdir(parents=True, exist_ok=True)
            if os.access(want, os.W_OK):
                return want
        except OSError:
            pass
        r = message_box(f"Your case data folder isn't available:\n\n{want}\n\n"
                        "Connect the drive / share and click Retry, or Cancel to quit.", 0x05 | 0x30)
        if r != 4:  # IDRETRY
            sys.exit(0)
    return default


def start_server():
    server, port = ct.start_server()
    if not server:
        raise RuntimeError("Couldn't open a local port for the app (8765-8784 are all in use).")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, port


# ----------------------------------------------------------------------------- UI hosts
_window = None


class JsApi:
    """Functions the page can call via window.pywebview.api (keep free of object attributes)."""

    def pick_folder(self):
        import webview
        kind = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
        r = _window.create_file_dialog(kind)
        return r[0] if r else None

    def pick_backup(self):
        import webview
        kind = webview.FileDialog.OPEN if hasattr(webview, "FileDialog") else webview.OPEN_DIALOG
        r = _window.create_file_dialog(kind, file_types=("Case Tracker backup (*.zip)", "All files (*.*)"))
        return r[0] if r else None


def run_webview(url) -> bool:
    global _window
    import webview
    _window = webview.create_window(
        WINDOW_TITLE, url, js_api=JsApi(), width=1440, height=920, min_size=(1000, 660),
        background_color="#0d1016", text_select=True, zoomable=True, maximized=True,
    )
    # private_mode=False keeps UI preferences (theme) between launches. Case data is never stored in the webview.
    webview.start(private_mode=False, storage_path=str(HOME / "webview"))
    return True


def find_edge():
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
        if base:
            p = Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            if p.exists():
                return p
    return shutil.which("msedge")


def run_edge_app(url) -> bool:
    edge = find_edge()
    if not edge:
        return False
    # A dedicated profile makes Edge start its own process, so wait() returns when the window closes.
    proc = subprocess.Popen([str(edge), f"--app={url}", f"--user-data-dir={HOME / 'edge-app-profile'}",
                             "--no-first-run", "--no-default-browser-check", "--start-maximized"])
    proc.wait()
    return True


def run_browser(url):
    import webbrowser
    webbrowser.open(url)
    message_box(f"{ct.APP_NAME} is running in your web browser.\n\nClick OK when you're done to close it.")


# ----------------------------------------------------------------------------- self test (used by CI)
def selftest() -> int:
    """Exercise the packaged app end-to-end without a window. Exit code 0 = good."""
    tmp = Path(tempfile.mkdtemp(prefix="dfct-selftest-"))
    try:
        ct.set_data_dir(tmp / "data")
        ct.CONFIG_FILE = tmp / "config.json"
        ct.API_TOKEN = token = secrets.token_urlsafe(16)
        server, port = start_server()
        base = f"http://127.0.0.1:{port}/"

        def call(method, path, body=None, tok=token):
            req = urllib.request.Request(base + "api/" + path, method=method,
                                         data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Content-Type": "application/json", "X-CaseTracker": "1",
                                                  "X-CaseTracker-Token": tok})
            with urllib.request.urlopen(req, timeout=10) as r:
                raw = r.read()
                return json.loads(raw) if "json" in r.headers.get("Content-Type", "") else raw.decode()

        static = lambda p: urllib.request.urlopen(base + p, timeout=10).read().decode()  # noqa: E731
        assert "app.js" in static(""), "UI files not bundled"
        assert "--accent" in static("styles.css"), "stylesheet not bundled"
        assert call("GET", "meta")["version"] == ct.VERSION
        try:
            call("GET", "cases", tok="wrong")
            raise AssertionError("token check not enforced")
        except urllib.error.HTTPError as e:
            assert e.code == 401
        c = call("POST", "cases", {"title": "Selftest", "localCaseNo": "ST-1",
                                   "devices": [{"id": "d1", "item": "1", "type": "Phone", "stage": "intake"}]})
        assert c["stage"] == "intake"
        # 1.6: an image chain (DD base -> E01 working copy), several hashes, versioned tools
        tool = {"name": "FTK Imager", "maker": "Exterro", "version": "4.7.1", "kind": "software"}
        img1 = {"id": "i1", "n": 1, "source": "device", "method": "Physical", "format": "Raw / DD", "tool": tool, "writeBlocker": None,
                "hashes": [{"algo": "MD5", "value": "0" * 32}, {"algo": "SHA-1", "value": "1" * 40}], "verified": True,
                "file": "", "size": 64, "sizeUnit": "GB", "at": "2026-01-01T10:00", "note": ""}
        work = dict(img1, id="i2", n=2, source="i1", format="E01", hashes=[{"algo": "SHA-256", "value": "2" * 64}])
        dev = {"id": "d1", "item": "1", "type": "Phone", "stage": "processing", "images": [img1, work],
               "milestones": [{"id": "m1", "stage": "acquisition", "images": ["i1", "i2"], "at": "2026-01-01T10:00"}]}
        r = call("PUT", f"cases/{c['id']}", {"devices": [dev], "suspects": ["Doe, John"], "jurisdiction": "Test County"})
        assert r["case"]["stage"] == "processing", r
        # correct the base image after the device moved on: logged with old -> new, device stays put
        dev["images"][0] = dict(img1, hashes=img1["hashes"] + [{"algo": "SHA-256", "value": "3" * 64}])
        r = call("PUT", f"cases/{c['id']}", {"devices": [dev]})
        assert r["case"]["devices"][0]["stage"] == "processing"
        call("POST", f"cases/{c['id']}/log", {"text": "note"})
        log = [l["text"] for l in call("GET", f"cases/{c['id']}")["log"]]
        assert any("imaged — Image 1: FTK Imager 4.7.1 (Exterro)" in t and "Image 2 (from Image 1)" in t for t in log), log
        assert any("Image 1 corrected – hash added: SHA-256" in t for t in log), log
        # case reference: Word always; PDF when Edge / Chrome is on the machine
        rep = call("POST", f"cases/{c['id']}/report", {"format": "docx", "open": False})
        assert Path(rep["path"]).stat().st_size > 3000 and rep["name"].endswith(".docx"), rep
        import zipfile
        with zipfile.ZipFile(rep["path"]) as z:
            doc = z.read("word/document.xml").decode("utf-8")
        assert "2222222222" in doc and "Doe, John" in doc and "FTK Imager" in doc, "report content missing"
        if call("GET", "meta")["pdf"]:
            pdf = call("POST", f"cases/{c['id']}/report", {"format": "pdf", "open": False})
            assert not pdf["fellBack"] and Path(pdf["path"]).read_bytes()[:5] == b"%PDF-", pdf
            print("PDF report OK")
        st = call("GET", "stats?from=&to=&basis=received")
        assert st["summary"]["cases"] == 1 and st["summary"]["dataGB"] == 64, st["summary"]
        # backup -> change -> restore brings the old state back, and a tampered zip is refused
        bk = call("POST", "backups")
        assert bk["files"] >= 3 and call("POST", "backups/verify", {"name": bk["name"]})["ok"], bk
        call("PUT", f"cases/{c['id']}", {"title": "Changed after backup"})
        rs = call("POST", "backups/restore", {"name": bk["name"]})
        assert call("GET", f"cases/{c['id']}")["case"]["title"] == "Selftest", rs
        assert any(b["preRestore"] for b in call("GET", "backups")["backups"])
        bad = tmp / "tampered.zip"
        with zipfile.ZipFile(bk["path"]) as zi, zipfile.ZipFile(bad, "w") as zo:
            for n in zi.namelist():
                zo.writestr(n, zi.read(n).replace(b"Selftest", b"Tampered") if n.endswith("case.json") else zi.read(n))
        try:
            call("POST", "backups/restore", {"path": str(bad)})
            raise AssertionError("tampered backup was restored")
        except urllib.error.HTTPError as e:
            assert e.code == 400
        call("POST", f"cases/{c['id']}/archive", {"disposition": "done"})
        arch = list((tmp / "data" / "archive").iterdir())
        assert len(arch) == 1 and (arch[0] / "case_summary.html").exists()
        moved = call("POST", "data-folder", {"path": str(tmp / "moved")})
        assert moved["copied"] and (tmp / "moved" / "archive").exists()
        server.shutdown()
        import webview  # noqa: F401  — confirms the window library is bundled
        print(f"pywebview {getattr(webview, '__version__', '?')} importable")
        print("SELFTEST OK")
        return 0
    except Exception:
        traceback.print_exc()
        print("SELFTEST FAILED")
        return 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ----------------------------------------------------------------------------- main
def main():
    setup_logging()
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    if not claim_single_instance():
        focus_existing_window()
        return
    try:
        ct.set_data_dir(resolve_data_dir())
        ct.CONFIG_FILE = CONFIG_FILE
        ct.API_TOKEN = secrets.token_urlsafe(32)
        server, port = start_server()
        url = f"http://127.0.0.1:{port}/?t={ct.API_TOKEN}"
        print(f"data: {ct.DATA}  port: {port}")
        try:
            run_webview(url)
        except Exception:
            print("WebView window failed, falling back:")
            traceback.print_exc()
            if not run_edge_app(url):
                run_browser(url)
        server.shutdown()
    except SystemExit:
        raise
    except Exception as ex:
        traceback.print_exc()
        message_box(f"{ct.APP_NAME} hit an error and has to close:\n\n{ex}\n\nDetails: {LOG_FILE}", 0x10)


if __name__ == "__main__":
    main()
