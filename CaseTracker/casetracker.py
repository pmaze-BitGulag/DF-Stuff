#!/usr/bin/env python3
"""
DF Case Tracker — a local case management app for digital forensics examiners.

Runs a small web server bound to 127.0.0.1 only (never reachable from the network)
and opens the UI in your default browser. Standard library only — no installs.

Data layout (all plain files, easy to back up / review):
    data/
      settings.json
      active/<case-id>/case.json      current case record
      active/<case-id>/log.jsonl      append-only activity log (one JSON entry per line)
      active/<case-id>/files/         drop reports, screenshots, etc. here
      archive/<closed-date>_<case-no>__<case-id>/   closed cases (same files + case_summary.html)
      trash/                          deleted active cases (never hard-deleted by the app)
"""
import datetime
import html
import json
import os
import platform
import re
import secrets
import shutil
import subprocess
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_NAME = "DF Case Tracker"
VERSION = "1.3.0"
APP_DIR = Path(__file__).resolve().parent
# When packaged with PyInstaller the UI files are unpacked to sys._MEIPASS.
STATIC = Path(getattr(sys, "_MEIPASS", APP_DIR)) / "static"
HOST = "127.0.0.1"

# Set by the desktop launcher: a per-launch secret every API call must carry (so other
# programs/users on the same PC can't read case data from the localhost port), and the
# config file that remembers where the data folder lives.
API_TOKEN = None
CONFIG_FILE = None


def set_data_dir(path):
    """Point the app at a data folder (can be changed while running)."""
    global DATA, ACTIVE, ARCHIVE, TRASH, SETTINGS_FILE
    DATA = Path(path).expanduser().resolve()
    ACTIVE = DATA / "active"
    ARCHIVE = DATA / "archive"
    TRASH = DATA / "trash"
    SETTINGS_FILE = DATA / "settings.json"


set_data_dir(os.environ.get("CASETRACKER_DATA", APP_DIR / "data"))
DEFAULT_PORT = int(os.environ.get("CASETRACKER_PORT", "8765"))

LOCK = threading.RLock()
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")

# ----------------------------------------------------------------------------- meta
STAGES = [
    {"key": "intake", "label": "Intake"},
    {"key": "acquisition", "label": "Acquisition"},
    {"key": "processing", "label": "Processing"},
    {"key": "analysis", "label": "Analysis"},
    {"key": "reporting", "label": "Reporting"},
    {"key": "review", "label": "Review"},
]
PRIORITIES = [
    {"key": "critical", "label": "Critical"},
    {"key": "high", "label": "High"},
    {"key": "medium", "label": "Medium"},
    {"key": "low", "label": "Low"},
]
DEVICE_STATUSES = [
    {"key": "received", "label": "Received"},
    {"key": "acquiring", "label": "Acquiring"},
    {"key": "acquired", "label": "Acquired"},
    {"key": "processing", "label": "Processing"},
    {"key": "analyzed", "label": "Analyzed"},
    {"key": "unable", "label": "Unable / Locked"},
    {"key": "returned", "label": "Returned / Released"},
]
LEGAL_TYPES = ["Search Warrant", "Consent", "Subpoena", "Court Order", "Probation/Parole", "Exigent", "Other"]
ACQ_TYPES = ["Full File System", "Physical", "Logical", "Advanced Logical", "Cloud / Account",
             "Chip-off / ISP / JTAG", "E01 Image", "Raw (dd) Image", "Targeted / Triage", "Live / RAM", "Other"]
LOCK_STATES = ["Unknown", "Unlocked / Passcode known", "Locked - BFU", "Locked - AFU", "Not applicable"]

DEFAULT_SETTINGS = {
    "examiner": "",
    "leadNumber": "local",   # which case number leads everywhere: "local" or "agency"
    "unit": "",
    "tools": [
        "Cellebrite UFED", "Cellebrite Physical Analyzer", "Cellebrite Inseyets", "Cellebrite Premium",
        "GrayKey", "Magnet AXIOM", "Magnet Verakey", "Oxygen Forensic Detective", "MSAB XRY",
        "Belkasoft X", "X-Ways Forensics", "FTK Imager", "FTK", "EnCase", "Autopsy", "KAPE",
        "Arsenal Image Mounter", "Passware Kit", "Hashcat", "Elcomsoft iOS Forensic Toolkit",
        "Tableau Write Blocker", "Griffeye Analyze DI",
    ],
    "deviceTypes": ["Mobile Phone", "Tablet", "Laptop", "Desktop", "External HDD/SSD", "USB Flash Drive",
                    "SD / Memory Card", "Gaming Console", "Smartwatch / Wearable", "DVR / NVR", "Vehicle",
                    "Drone", "Cloud Account", "Optical Media", "Other"],
    "agencies": [],
    # case-level work only; device work lives on each device
    "taskTemplate": [
        "Verify legal authority & scope",
        "Draft report",
        "Peer / technical review",
        "Deliver report & export to case agent",
        "Evidence return / retention",
    ],
    # one-click steps offered on every device (free-form: add only what you're doing)
    "deviceTaskPresets": [
        "Photograph", "Acquire / image", "Verify hash", "Process", "Analyze", "Export / report", "Return / release",
    ],
}
# the pre-1.3 case checklist mixed device work into the case; swap it out if the user never edited it
OLD_TASK_TEMPLATE = [
    "Verify legal authority & scope", "Photograph & document evidence", "Acquire / image all devices",
    "Verify hashes", "Process extractions", "Analyze & tag relevant artifacts", "Draft report",
    "Peer / technical review", "Deliver report & export to case agent", "Evidence return / retention",
]

FIELD_LABELS = {
    "title": "Title", "localCaseNo": "Local case #", "agency": "Outside agency",
    "agencyCaseNo": "Agency case #", "caseAgent": "Case agent", "agentContact": "Agent contact",
    "offense": "Offense / case type", "priority": "Priority", "stage": "Stage",
    "receivedDate": "Received date", "dueDate": "Due date", "legalAuthority": "Legal authority",
    "authorityRef": "Authority reference", "authorityExpires": "Authority deadline",
    "courtDate": "Court date", "labRequestNo": "Lab request #",
}
LABELS = {
    "stage": {s["key"]: s["label"] for s in STAGES},
    "priority": {p["key"]: p["label"] for p in PRIORITIES},
    "devstatus": {d["key"]: d["label"] for d in DEVICE_STATUSES},
}


# ----------------------------------------------------------------------------- helpers
def now_iso():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def today():
    return datetime.date.today().isoformat()


def safe_name(s, maxlen=60):
    s = re.sub(r"[^A-Za-z0-9._-]+", "_", (s or "").strip()).strip("._")
    return s[:maxlen] or "case"


def write_json(path: Path, obj):
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def read_json(path: Path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def ensure_dirs():
    for d in (ACTIVE, ARCHIVE, TRASH):
        d.mkdir(parents=True, exist_ok=True)
    if not SETTINGS_FILE.exists():
        write_json(SETTINGS_FILE, DEFAULT_SETTINGS)


def load_settings():
    s = read_json(SETTINGS_FILE, {}) or {}
    merged = dict(DEFAULT_SETTINGS)
    merged.update(s)
    if merged.get("taskTemplate") == OLD_TASK_TEMPLATE:
        merged["taskTemplate"] = list(DEFAULT_SETTINGS["taskTemplate"])
    return merged


def append_log(case_dir: Path, text, kind="system"):
    entry = {"ts": now_iso(), "type": kind, "text": text}
    examiner = load_settings().get("examiner")
    if examiner:
        entry["by"] = examiner
    with open(case_dir / "log.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


def read_log(case_dir: Path):
    out = []
    p = case_dir / "log.jsonl"
    if p.exists():
        with open(p, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except json.JSONDecodeError:
                        out.append({"ts": "", "type": "system", "text": "[unreadable log line] " + line})
    return out


def find_case_dir(case_id):
    """Returns (path, 'active'|'archive') or (None, None)."""
    if not ID_RE.match(case_id or ""):
        return None, None
    p = ACTIVE / case_id
    if (p / "case.json").exists():
        return p, "active"
    if ARCHIVE.exists():
        for d in ARCHIVE.iterdir():
            if d.is_dir() and (d.name == case_id or d.name.endswith("__" + case_id)):
                if (d / "case.json").exists():
                    return d, "archive"
    return None, None


def list_cases(root: Path):
    out = []
    if not root.exists():
        return out
    for d in sorted(root.iterdir()):
        c = read_json(d / "case.json") if d.is_dir() else None
        if c:
            c["_folder"] = str(d)
            out.append(c)
    return out


def new_case_record(data):
    cid = datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    c = {
        "id": cid, "title": "", "localCaseNo": "", "agency": "", "agencyCaseNo": "", "labRequestNo": "",
        "caseAgent": "", "agentContact": "", "offense": "", "priority": "medium", "stage": "intake",
        "receivedDate": today(), "dueDate": "", "legalAuthority": "", "authorityRef": "",
        "authorityExpires": "", "courtDate": "", "tags": [], "tools": [], "notes": "",
        "devices": [], "tasks": [], "pinned": False, "onHold": False, "holdReason": "",
        "created": now_iso(), "updated": now_iso(), "archivedAt": None,
    }
    for k, v in (data or {}).items():
        if k in c and k not in ("id", "created", "updated", "archivedAt"):
            c[k] = v
    return c


def fmt_val(field, v):
    if v in (None, "", []):
        return "(blank)"
    if field in ("stage", "priority"):
        return LABELS[field].get(v, v)
    return str(v)


def device_label(d):
    bits = [b for b in (("Item " + d["item"]) if d.get("item") else "", d.get("type"), d.get("makeModel")) if b]
    return " – ".join(bits) or "Device"


def diff_case(old, new):
    """Human-readable change descriptions for the audit log."""
    msgs = []
    for f, label in FIELD_LABELS.items():
        if (old.get(f) or "") != (new.get(f) or ""):
            msgs.append(f"{label}: {fmt_val(f, old.get(f))} → {fmt_val(f, new.get(f))}")
    if bool(old.get("onHold")) != bool(new.get("onHold")):
        if new.get("onHold"):
            msgs.append("Placed ON HOLD" + (f": {new.get('holdReason')}" if new.get("holdReason") else ""))
        else:
            msgs.append("Taken off hold")
    elif new.get("onHold") and (old.get("holdReason") or "") != (new.get("holdReason") or ""):
        msgs.append(f"Hold reason: {new.get('holdReason') or '(blank)'}")
    if bool(old.get("pinned")) != bool(new.get("pinned")):
        msgs.append("Pinned to top of focus queue" if new.get("pinned") else "Unpinned from focus queue")

    for key, label in (("tools", "Tool"), ("tags", "Tag")):
        o, n = set(old.get(key) or []), set(new.get(key) or [])
        for t in sorted(n - o):
            msgs.append(f"{label} added: {t}")
        for t in sorted(o - n):
            msgs.append(f"{label} removed: {t}")

    if (old.get("notes") or "") != (new.get("notes") or ""):
        msgs.append("Working notes edited")

    # tasks
    ot = {t["id"]: t for t in old.get("tasks") or [] if "id" in t}
    nt = {t["id"]: t for t in new.get("tasks") or [] if "id" in t}
    for tid, t in nt.items():
        if tid not in ot:
            msgs.append(f"Task added: {t.get('text', '')}")
        else:
            o = ot[tid]
            if not o.get("done") and t.get("done"):
                msgs.append(f"Task completed: {t.get('text', '')}")
            elif o.get("done") and not t.get("done"):
                msgs.append(f"Task reopened: {t.get('text', '')}")
            if (o.get("text") or "") != (t.get("text") or ""):
                msgs.append(f"Task renamed: {o.get('text', '')} → {t.get('text', '')}")
            if (o.get("due") or "") != (t.get("due") or ""):
                msgs.append(f"Task due date ({t.get('text', '')}): {o.get('due') or '(none)'} → {t.get('due') or '(none)'}")
    for tid, t in ot.items():
        if tid not in nt:
            msgs.append(f"Task removed: {t.get('text', '')}")

    # devices
    od = {d["id"]: d for d in old.get("devices") or [] if "id" in d}
    nd = {d["id"]: d for d in new.get("devices") or [] if "id" in d}
    dev_fields = {"item": "Item #", "type": "Type", "makeModel": "Make/model", "serial": "Serial/IMEI",
                  "owner": "Owner/source", "lockState": "Lock state", "acquisition": "Acquisition",
                  "hash": "Hash", "storage": "Capacity", "notes": "Notes"}
    for did, d in nd.items():
        if did not in od:
            msgs.append(f"Device added: {device_label(d)}" + (f" (S/N {d['serial']})" if d.get("serial") else ""))
            continue
        o = od[did]
        if o.get("status") != d.get("status"):
            msgs.append(f"{device_label(d)} status: {LABELS['devstatus'].get(o.get('status'), o.get('status'))}"
                        f" → {LABELS['devstatus'].get(d.get('status'), d.get('status'))}")
        for f, label in dev_fields.items():
            if (o.get(f) or "") != (d.get(f) or ""):
                if f == "notes":
                    msgs.append(f"{device_label(d)}: notes edited")
                else:
                    msgs.append(f"{device_label(d)} {label}: {o.get(f) or '(blank)'} → {d.get(f) or '(blank)'}")
        dl = device_label(d)
        if (o.get("priority") or "") != (d.get("priority") or ""):
            msgs.append(f"{dl} priority: {fmt_val('priority', o.get('priority'))} → {fmt_val('priority', d.get('priority'))}")
        if (o.get("due") or "") != (d.get("due") or ""):
            msgs.append(f"{dl} due date: {o.get('due') or '(none)'} → {d.get('due') or '(none)'}")
        if bool(o.get("bench")) != bool(d.get("bench")):
            msgs.append(f"{dl}: {'put on the bench (working now)' if d.get('bench') else 'taken off the bench'}")
        odt = {t["id"]: t for t in o.get("tasks") or [] if "id" in t}
        ndt = {t["id"]: t for t in d.get("tasks") or [] if "id" in t}
        for tid, t in ndt.items():
            if tid not in odt:
                msgs.append(f"{dl}: task added – {t.get('text', '')}")
                continue
            x = odt[tid]
            if not x.get("done") and t.get("done"):
                msgs.append(f"{dl}: task completed – {t.get('text', '')}")
            elif x.get("done") and not t.get("done"):
                msgs.append(f"{dl}: task reopened – {t.get('text', '')}")
            if (x.get("text") or "") != (t.get("text") or ""):
                msgs.append(f"{dl}: task renamed – {x.get('text', '')} → {t.get('text', '')}")
            if (x.get("due") or "") != (t.get("due") or ""):
                msgs.append(f"{dl}: task due date ({t.get('text', '')}) – {x.get('due') or '(none)'} → {t.get('due') or '(none)'}")
        for tid, t in odt.items():
            if tid not in ndt:
                msgs.append(f"{dl}: task removed – {t.get('text', '')}")
        ot_, nt_ = set(o.get("tools") or []), set(d.get("tools") or [])
        for t in sorted(nt_ - ot_):
            msgs.append(f"{device_label(d)}: tool used – {t}")
        for t in sorted(ot_ - nt_):
            msgs.append(f"{device_label(d)}: tool removed – {t}")
    for did, d in od.items():
        if did not in nd:
            msgs.append(f"Device removed: {device_label(d)}")
    return msgs


def open_in_file_manager(path: Path):
    path = str(path)
    system = platform.system()
    if system == "Windows":
        os.startfile(path)  # noqa
    elif system == "Darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


# ----------------------------------------------------------------------------- summary report
def render_summary(case, log):
    e = lambda v: html.escape(str(v or ""))  # noqa: E731
    settings = load_settings()
    stage = LABELS["stage"].get(case.get("stage"), case.get("stage"))
    prio = LABELS["priority"].get(case.get("priority"), case.get("priority"))
    rows = [
        ("Local case #", case.get("localCaseNo")), ("Outside agency", case.get("agency")),
        ("Agency case #", case.get("agencyCaseNo")), ("Lab request #", case.get("labRequestNo")),
        ("Case agent", case.get("caseAgent")), ("Agent contact", case.get("agentContact")),
        ("Offense / type", case.get("offense")), ("Priority", prio), ("Stage", stage),
        ("On hold", ("Yes — " + (case.get("holdReason") or "")) if case.get("onHold") else ""),
        ("Disposition", case.get("disposition")),
        ("Received", case.get("receivedDate")), ("Due", case.get("dueDate")),
        ("Legal authority", " – ".join(x for x in (case.get("legalAuthority"), case.get("authorityRef")) if x)),
        ("Authority deadline", case.get("authorityExpires")), ("Court date", case.get("courtDate")),
        ("Tags", ", ".join(case.get("tags") or [])),
        ("Created", case.get("created")), ("Archived", case.get("archivedAt")),
    ]
    info = "".join(f"<tr><th>{e(k)}</th><td>{e(v)}</td></tr>" for k, v in rows if v)
    all_tools = sorted(set(case.get("tools") or []) | {t for d in case.get("devices") or [] for t in d.get("tools") or []})
    devs = "".join(
        f"<tr><td>{e(d.get('item'))}</td><td>{e(d.get('type'))}</td><td>{e(d.get('makeModel'))}</td>"
        f"<td>{e(d.get('serial'))}</td><td>{e(LABELS['devstatus'].get(d.get('status'), d.get('status')))}</td>"
        f"<td>{e(d.get('acquisition'))}</td><td>{e(', '.join(d.get('tools') or []))}</td>"
        f"<td class='mono'>{e(d.get('hash'))}</td></tr>"
        + (f"<tr class='sub'><td></td><td colspan='7'>{e(d.get('notes'))}</td></tr>" if d.get("notes") else "")
        + ("<tr class='sub'><td></td><td colspan='7'>" + "<br>".join(
            f"{'☑' if t.get('done') else '☐'} {e(t.get('text'))}"
            + (f" – done {e((t.get('completedAt') or '')[:10])}" if t.get("done") else (f" (due {e(t.get('due'))})" if t.get("due") else ""))
            for t in d.get("tasks") or []) + "</td></tr>" if d.get("tasks") else "")
        for d in case.get("devices") or []
    ) or "<tr><td colspan='8'>No devices recorded.</td></tr>"
    tasks = "".join(
        f"<li class='{'done' if t.get('done') else ''}'>{'☑' if t.get('done') else '☐'} {e(t.get('text'))}"
        + (f" <span class='muted'>(due {e(t.get('due'))})</span>" if t.get("due") else "")
        + (f" <span class='muted'>– done {e((t.get('completedAt') or '')[:10])}</span>" if t.get("done") else "")
        + "</li>"
        for t in case.get("tasks") or []
    ) or "<li>No tasks.</li>"
    logrows = "".join(
        f"<tr><td class='mono'>{e(l.get('ts', '').replace('T', ' ')[:19])}</td>"
        f"<td>{'NOTE' if l.get('type') == 'note' else 'system'}</td><td>{e(l.get('by'))}</td>"
        f"<td style='white-space:pre-wrap'>{e(l.get('text'))}</td></tr>"
        for l in log
    )
    title = case.get("title") or case.get("localCaseNo") or case.get("id")
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Case Summary – {e(title)}</title>
<style>
body{{font:13px/1.45 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1f2b;max-width:1000px;margin:30px auto;padding:0 24px}}
h1{{margin:0 0 4px;font-size:22px}} h2{{font-size:15px;margin:28px 0 8px;border-bottom:2px solid #1a1f2b;padding-bottom:4px}}
table{{border-collapse:collapse;width:100%}} th,td{{text-align:left;vertical-align:top;padding:5px 8px;border-bottom:1px solid #dde2ea}}
th{{width:180px;color:#4a5568;font-weight:600}} .mono{{font-family:Consolas,Menlo,monospace;font-size:11.5px;word-break:break-all}}
.muted{{color:#718096}} li.done{{color:#4a5568}} ul{{list-style:none;padding-left:0}} li{{padding:2px 0}}
thead td{{font-weight:600;background:#f1f4f8}} tr.sub td{{color:#4a5568;font-style:italic;border-bottom:1px solid #dde2ea}}
.notes{{white-space:pre-wrap;background:#f7f9fb;border:1px solid #dde2ea;padding:10px;border-radius:6px}}
.hdr{{display:flex;justify-content:space-between;align-items:flex-end}} @media print{{body{{margin:0}}}}
</style></head><body>
<div class="hdr"><div><h1>{e(title)}</h1><div class="muted">Case ID {e(case.get('id'))}</div></div>
<div class="muted" style="text-align:right">Examiner: {e(settings.get('examiner') or '—')}<br>{e(settings.get('unit'))}<br>Generated {e(now_iso().replace('T', ' ')[:19])}</div></div>
<h2>Case Information</h2><table>{info}</table>
<h2>Tools Used</h2><div>{e(', '.join(all_tools) or 'None recorded')}</div>
<h2>Devices / Evidence Items</h2><table><thead><tr><td>Item</td><td>Type</td><td>Make/Model</td><td>Serial/IMEI</td><td>Status</td><td>Acquisition</td><td>Tools</td><td>Hash</td></tr></thead>{devs}</table>
<h2>Tasks</h2><ul>{tasks}</ul>
<h2>Working Notes</h2><div class="notes">{e(case.get('notes') or 'None')}</div>
<h2>Activity Log</h2><table><thead><tr><td>Timestamp</td><td>Type</td><td>By</td><td>Entry</td></tr></thead>{logrows}</table>
<p class="muted" style="margin-top:30px">Generated by {APP_NAME} v{VERSION}. The activity log is append-only; the source of truth is log.jsonl in this folder.</p>
</body></html>"""


def has_case_data(d: Path):
    return any((d / sub).is_dir() and any((d / sub).iterdir()) for sub in ("active", "archive", "trash"))


def change_data_folder(path):
    """Move the app to a new data folder. Existing data is copied (never deleted) when the new folder is empty."""
    if CONFIG_FILE is None:
        raise ApiError(409, "Set the CASETRACKER_DATA environment variable to change the data folder in this mode.")
    new = Path(path).expanduser()
    if not path or not new.is_absolute():
        raise ApiError(400, "Pick a folder.")
    new = new.resolve()
    old = DATA
    if new == old:
        return {"dataDir": str(old), "copied": False}
    if old in new.parents:
        raise ApiError(400, "The new folder can't be inside the current data folder.")
    new.mkdir(parents=True, exist_ok=True)
    probe = new / ".write_test"
    try:
        probe.write_text("ok")
        probe.unlink()
    except OSError:
        raise ApiError(400, "Can't write to that folder.")
    copied = False
    if has_case_data(new) or (new / "settings.json").exists():
        pass  # adopt the existing data there (e.g. pointing back at an old location or a restored backup)
    elif old.exists():
        shutil.copytree(old, new, dirs_exist_ok=True)
        copied = True
    set_data_dir(new)
    ensure_dirs()
    cfg = read_json(CONFIG_FILE, {}) or {}
    cfg["dataDir"] = str(new)
    write_json(CONFIG_FILE, cfg)
    return {"dataDir": str(new), "copied": copied, "oldDir": str(old)}


# ----------------------------------------------------------------------------- HTTP
class ApiError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status
        self.msg = msg


class Handler(BaseHTTPRequestHandler):
    server_version = "DFCaseTracker/" + VERSION

    def log_message(self, fmt, *args):  # quiet console
        pass

    # --- plumbing
    def _host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _send(self, status, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20 * 1024 * 1024:
            raise ApiError(413, "Request too large")
        raw = self.rfile.read(n) if n else b""
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ApiError(400, "Invalid JSON")

    def _dispatch(self, method):
        if not self._host_ok():
            return self._send(403, {"error": "Forbidden host"})
        path = urlparse(self.path).path
        try:
            if path.startswith("/api/"):
                if API_TOKEN and not secrets.compare_digest(self.headers.get("X-CaseTracker-Token") or "", API_TOKEN):
                    raise ApiError(401, "Not authorized")
                # Mutating calls must carry a custom header: blocks cross-site form/fetch CSRF.
                if method != "GET" and self.headers.get("X-CaseTracker") != "1":
                    raise ApiError(403, "Missing app header")
                parts = [p for p in path[5:].split("/") if p]
                body = self._body() if method in ("POST", "PUT") else {}
                with LOCK:
                    return self.route(method, parts, body)
            if method != "GET":
                raise ApiError(405, "Method not allowed")
            return self.static(path)
        except ApiError as ex:
            return self._send(ex.status, {"error": ex.msg})
        except Exception as ex:  # pragma: no cover
            import traceback
            traceback.print_exc()
            return self._send(500, {"error": f"Server error: {ex}"})

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        target = (STATIC / path.lstrip("/")).resolve()
        if STATIC.resolve() not in target.parents or not target.is_file():
            raise ApiError(404, "Not found")
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                 ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
                 ".ico": "image/x-icon"}.get(target.suffix, "application/octet-stream")
        self._send(200, target.read_bytes(), ctype)

    # --- API
    def route(self, method, p, body):
        if p == ["meta"] and method == "GET":
            return self._send(200, {"app": APP_NAME, "version": VERSION, "stages": STAGES, "priorities": PRIORITIES,
                                    "deviceStatuses": DEVICE_STATUSES, "legalTypes": LEGAL_TYPES,
                                    "acqTypes": ACQ_TYPES, "lockStates": LOCK_STATES, "dataDir": str(DATA),
                                    "desktop": CONFIG_FILE is not None})
        if p == ["settings"]:
            if method == "GET":
                return self._send(200, load_settings())
            if method == "PUT":
                s = load_settings()
                for k in DEFAULT_SETTINGS:
                    if k in body:
                        if k == "leadNumber" and body[k] not in ("local", "agency"):
                            continue
                        s[k] = body[k]
                write_json(SETTINGS_FILE, s)
                return self._send(200, s)
        if p == ["cases"]:
            if method == "GET":
                return self._send(200, list_cases(ACTIVE))
            if method == "POST":
                c = new_case_record(body)
                d = ACTIVE / c["id"]
                d.mkdir(parents=True)
                (d / "files").mkdir()
                write_json(d / "case.json", c)
                label = c.get("title") or c.get("localCaseNo") or c["id"]
                details = [f"{FIELD_LABELS[f]}: {fmt_val(f, c.get(f))}" for f in FIELD_LABELS
                           if c.get(f) and f != "title"]
                append_log(d, f"Case created: {label}" + ("\n" + "\n".join(details) if details else ""))
                blank = new_case_record({})
                for m in diff_case({**blank, **{f: c.get(f) for f in FIELD_LABELS}}, c):
                    append_log(d, m)
                return self._send(201, c)
        if p == ["archive"] and method == "GET":
            out = list_cases(ARCHIVE)
            out.sort(key=lambda c: c.get("archivedAt") or "", reverse=True)
            return self._send(200, out)
        if p == ["data-folder"] and method == "POST":
            return self._send(200, change_data_folder(body.get("path") or ""))
        if p == ["open-data-folder"] and method == "POST":
            open_in_file_manager(DATA)
            return self._send(200, {"ok": True})

        if len(p) >= 2 and p[0] == "cases":
            cid = p[1]
            d, where = find_case_dir(cid)
            if not d:
                raise ApiError(404, "Case not found")
            action = p[2] if len(p) > 2 else None

            if action is None and method == "GET":
                c = read_json(d / "case.json")
                c["_folder"] = str(d)
                c["_where"] = where
                return self._send(200, {"case": c, "log": read_log(d)})

            if action is None and method == "PUT":
                if where != "active":
                    raise ApiError(409, "Archived cases are read-only. Reopen the case to edit it.")
                old = read_json(d / "case.json")
                new = dict(old)
                for k, v in body.items():
                    if not k.startswith("_") and k not in ("id", "created", "archivedAt"):
                        new[k] = v
                msgs = diff_case(old, new)
                new_entries = []
                if msgs:
                    new["updated"] = now_iso()
                    write_json(d / "case.json", new)
                    for m in msgs:
                        new_entries.append(append_log(d, m))
                new["_folder"] = str(d)
                new["_where"] = where
                return self._send(200, {"case": new, "newLog": new_entries})

            if action == "log" and method == "POST":
                if where != "active":
                    raise ApiError(409, "Archived cases are read-only.")
                text = (body.get("text") or "").strip()
                if not text:
                    raise ApiError(400, "Empty note")
                entry = append_log(d, text, kind="note")
                c = read_json(d / "case.json")
                c["updated"] = now_iso()
                write_json(d / "case.json", c)
                return self._send(201, entry)

            if action == "summary" and method == "GET":
                return self._send(200, render_summary(read_json(d / "case.json"), read_log(d)),
                                  "text/html; charset=utf-8")

            if action == "open-summary" and method == "POST":
                # Write a fresh summary into the case folder and open it in the default browser (for printing/PDF).
                out = d / "case_summary.html"
                if where == "active" or not out.exists():
                    out.write_text(render_summary(read_json(d / "case.json"), read_log(d)), encoding="utf-8")
                open_in_file_manager(out)
                return self._send(200, {"ok": True, "path": str(out)})

            if action == "open-folder" and method == "POST":
                (d / "files").mkdir(exist_ok=True)
                open_in_file_manager(d)
                return self._send(200, {"ok": True})

            if action == "archive" and method == "POST":
                if where != "active":
                    raise ApiError(409, "Already archived")
                c = read_json(d / "case.json")
                c["archivedAt"] = now_iso()
                c["disposition"] = (body.get("disposition") or "").strip()
                c["updated"] = c["archivedAt"]
                write_json(d / "case.json", c)
                msg = "Case closed and archived"
                if c["disposition"]:
                    msg += f" — Disposition: {c['disposition']}"
                append_log(d, msg)
                (d / "case_summary.html").write_text(render_summary(c, read_log(d)), encoding="utf-8")
                name = f"{c['archivedAt'][:10]}_{safe_name(c.get('localCaseNo') or c.get('agencyCaseNo') or c.get('title'))}__{c['id']}"
                dest = ARCHIVE / name
                shutil.move(str(d), str(dest))
                c["_folder"] = str(dest)
                return self._send(200, c)

            if action == "reopen" and method == "POST":
                if where != "archive":
                    raise ApiError(409, "Case is not archived")
                c = read_json(d / "case.json")
                c["archivedAt"] = None
                c["updated"] = now_iso()
                write_json(d / "case.json", c)
                append_log(d, "Case reopened from archive")
                dest = ACTIVE / c["id"]
                shutil.move(str(d), str(dest))
                return self._send(200, c)

            if action is None and method == "DELETE":
                if where != "active":
                    raise ApiError(409, "Archived cases can't be deleted from the app.")
                append_log(d, "Case moved to trash")
                dest = TRASH / f"{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}__{cid}"
                shutil.move(str(d), str(dest))
                return self._send(200, {"ok": True, "trash": str(dest)})

        raise ApiError(404, "Unknown endpoint")


def start_server(port=DEFAULT_PORT):
    """Bind the HTTP server (trying a few ports). Returns (server, port) or (None, None)."""
    ensure_dirs()
    for attempt in range(20):
        try:
            return ThreadingHTTPServer((HOST, port + attempt), Handler), port + attempt
        except OSError:
            continue
    return None, None


def main():
    server, port = start_server()
    if not server:
        print("Could not find a free port. Set CASETRACKER_PORT to choose one.")
        sys.exit(1)
    url = f"http://{HOST}:{port}/"
    print(f"\n  {APP_NAME} v{VERSION}")
    print(f"  Running at  {url}")
    print(f"  Data folder {DATA}")
    print("  (Local only — not reachable from the network.)")
    print("  Leave this window open while you work. Press Ctrl+C to quit.\n")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
