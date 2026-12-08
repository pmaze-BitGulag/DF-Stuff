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
VERSION = "1.4.1"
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
# Work is tracked per DEVICE. Each device moves through these stages on its own timeline;
# finishing the last one ("return") marks it "released" (returned / booked into property).
STAGES = [
    {"key": "intake", "label": "Intake"},
    {"key": "acquisition", "label": "Acquisition"},
    {"key": "processing", "label": "Processing"},
    {"key": "analysis", "label": "Analysis"},
    {"key": "reporting", "label": "Reporting"},
    {"key": "return", "label": "Return / Release"},
]
STAGE_KEYS = [x["key"] for x in STAGES]
RELEASED = "released"
SCHEMA = 2
PRIORITIES = [
    {"key": "critical", "label": "Critical"},
    {"key": "high", "label": "High"},
    {"key": "medium", "label": "Medium"},
    {"key": "low", "label": "Low"},
]
# pre-1.4 device statuses -> device stage
OLD_STATUS_STAGE = {"received": "intake", "acquiring": "acquisition", "acquired": "processing",
                    "processing": "processing", "analyzed": "reporting", "unable": "acquisition",
                    "returned": RELEASED}
LEGAL_TYPES = ["Search Warrant", "Consent", "Subpoena", "Court Order", "Probation/Parole", "Exigent", "Other"]
ACQ_TYPES = ["Full File System", "Physical", "Logical", "Advanced Logical", "Cloud / Account",
             "Chip-off / ISP / JTAG", "E01 Image", "Raw (dd) Image", "Targeted / Triage", "Live / RAM", "Other"]
LOCK_STATES = ["Unknown", "Unlocked / Passcode known", "Locked - BFU", "Locked - AFU", "Not applicable"]  # phones / tablets
ENC_STATES = ["Unknown", "Not encrypted", "Encrypted – key known", "Encrypted – no key", "Partially encrypted"]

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
    # suggested when a device is marked encrypted (free text is always allowed)
    "encryptionTypes": ["BitLocker", "FileVault 2", "VeraCrypt", "TrueCrypt", "LUKS", "APFS encrypted volume",
                        "Self-encrypting drive (SED / OPAL)", "Hardware-encrypted USB (IronKey, Apricorn…)",
                        "Trellix / McAfee Drive Encryption", "Symantec Endpoint Encryption", "Sophos SafeGuard",
                        "Encrypted archive (7-Zip / ZIP / RAR)", "Android FBE / FDE", "Other"],
}

FIELD_LABELS = {
    "title": "Title", "localCaseNo": "Local case #", "agency": "Outside agency",
    "agencyCaseNo": "Agency case #", "caseAgent": "Case agent", "agentContact": "Agent contact",
    "offense": "Offense / case type", "priority": "Priority",
    "receivedDate": "Received date", "dueDate": "Due date", "legalAuthority": "Legal authority",
    "authorityRef": "Authority reference", "courtDate": "Court date", "labRequestNo": "Lab request #",
}
LABELS = {
    "stage": {**{s["key"]: s["label"] for s in STAGES}, RELEASED: "Released", "done": "Complete"},
    "priority": {p["key"]: p["label"] for p in PRIORITIES},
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
            if root == ACTIVE:
                c = migrate_case(d, c)
            c["_folder"] = str(d)
            out.append(c)
    return out


def new_case_record(data):
    cid = datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    c = {
        "id": cid, "title": "", "localCaseNo": "", "agency": "", "agencyCaseNo": "", "labRequestNo": "",
        "caseAgent": "", "agentContact": "", "offense": "", "priority": "medium", "stage": "intake",
        "receivedDate": today(), "dueDate": "", "legalAuthority": "", "authorityRef": "",
        "courtDate": "", "tags": [], "tools": [], "notes": "",
        "devices": [], "tasks": [], "pinned": False, "onHold": False, "holdReason": "",
        "created": now_iso(), "updated": now_iso(), "archivedAt": None, "schema": SCHEMA,
    }
    for k, v in (data or {}).items():
        if k in c and k not in ("id", "created", "updated", "archivedAt", "schema"):
            c[k] = v
    for d in c["devices"]:
        d.setdefault("stage", "intake")
    c["stage"] = case_stage(c)
    return c


def dev_stage(d):
    st = d.get("stage")
    return st if st in STAGE_KEYS or st == RELEASED else "intake"


def case_stage(c):
    """Derived, never set by hand: 'intake' until any requested device is started, then the
    stage of the furthest-behind device still being worked, 'done' once every requested device
    is released."""
    active = [d for d in c.get("devices") or [] if not d.get("notRequested")]
    started = [dev_stage(d) for d in active if dev_stage(d) != "intake"]
    if not started:
        return "intake"
    working = [s for s in started if s != RELEASED]
    if not working:
        return "done" if all(dev_stage(d) == RELEASED for d in active) else "acquisition"
    return min(working, key=STAGE_KEYS.index)


def migrate_case(case_dir: Path, c):
    """One-time upgrade of a pre-1.4 case to per-device stages. Idempotent."""
    if (c.get("schema") or 0) >= SCHEMA:
        return c
    for d in c.get("devices") or []:
        if "stage" not in d:
            old = d.get("status") or "received"
            d["stage"] = OLD_STATUS_STAGE.get(old, "intake")
            if old == "unable":
                d.setdefault("tasks", []).append({"id": "m" + secrets.token_hex(4), "text": "Unable to acquire (locked) – revisit",
                                                  "done": False, "due": "", "flag": True, "created": now_iso()})
        d.pop("status", None)
        d.setdefault("milestones", [])
    tasks = c.get("tasks") or []
    if tasks:
        lines = [("☑ " if t.get("done") else "☐ ") + (t.get("text") or "") for t in tasks]
        append_log(case_dir, "Case checklist retired (v1.4 – work is now tracked per device). It read:\n" + "\n".join(lines))
    c["tasks"] = []
    c["stage"] = case_stage(c)
    c["schema"] = SCHEMA
    write_json(case_dir / "case.json", c)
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


def fmt_at(at):
    """'2026-12-08T14:05' -> '2026-12-08 14:05'"""
    return (at or "").replace("T", " ")[:16]


def milestone_text(dl, m):
    st, extra = m.get("stage"), []
    if st == "intake":
        head = f"{dl}: work started"
    elif st == "acquisition":
        head = f"{dl}: imaged"
        extra = [m.get("tool"), m.get("acq"), ("hash " + m["hash"]) if m.get("hash") else ""]
    elif st == "processing":
        head = f"{dl}: processed"
        extra = [m.get("tool")]
    elif st == "analysis":
        head = f"{dl}: analyzed"
    elif st == "reporting":
        head = f"{dl}: report / data provided" + (f" to {m['to']}" if m.get("to") else "")
    elif st == "return":
        if m.get("method") == "booked":
            head = f"{dl}: booked into property" + (f" ({m['to']})" if m.get("to") else "")
        else:
            head = f"{dl}: returned" + (f" to {m['to']}" if m.get("to") else "")
    else:  # a manual move
        head = f"{dl}: moved to {LABELS['stage'].get(m.get('to'), m.get('to'))}"
    extra = [x for x in extra if x]
    txt = head + (" — " + ", ".join(extra) if extra else "")
    if m.get("note"):
        txt += f". {m['note']}"
    if m.get("at"):
        txt += f"  [{fmt_at(m['at'])}]"
    return txt


def enc_text(d):
    st = d.get("encryption") or ""
    if not st or st == "Unknown":
        return ""
    return st + (f" ({d['encType']})" if d.get("encType") and st != "Not encrypted" else "")


def diff_case(old, new):
    """Plain, milestone-level entries for the case log (no bench/priority/to-do chatter)."""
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

    od = {d["id"]: d for d in old.get("devices") or [] if "id" in d}
    nd = {d["id"]: d for d in new.get("devices") or [] if "id" in d}
    dev_fields = {"item": "Item #", "type": "Type", "makeModel": "Make/model", "serial": "Serial/IMEI",
                  "owner": "Owner/source", "lockState": "Lock state", "encryption": "Encryption",
                  "encType": "Encryption type", "acquisition": "Acquisition",
                  "hash": "Hash", "storage": "Capacity"}
    for did, d in nd.items():
        dl = device_label(d)
        if did not in od:
            msgs.append(f"Device added: {dl}" + (f" (S/N {d['serial']})" if d.get("serial") else "")
                        + (f" — {enc_text(d)}" if enc_text(d) else "")
                        + (" — not requested for exam" if d.get("notRequested") else ""))
            for m in d.get("milestones") or []:
                msgs.append(milestone_text(dl, m))
            continue
        o = od[did]
        seen = {m.get("id") for m in o.get("milestones") or []}
        added = [m for m in d.get("milestones") or [] if m.get("id") not in seen]
        for m in added:
            msgs.append(milestone_text(dl, m))
        if not added and dev_stage(o) != dev_stage(d):
            msgs.append(f"{dl}: moved to {LABELS['stage'].get(dev_stage(d))}")
        if bool(o.get("notRequested")) != bool(d.get("notRequested")):
            msgs.append(f"{dl}: " + ("marked not requested" if d.get("notRequested") else "requested for exam"))
        if enc_text(o) != enc_text(d):
            msgs.append(f"{dl}: encryption – {enc_text(o) or 'unknown'} → {enc_text(d) or 'unknown'}")
        skip = ({"acquisition", "hash"} if added else set()) | {"encryption", "encType"}
        changed = [label for f, label in dev_fields.items() if f not in skip and (o.get(f) or "") != (d.get(f) or "")]
        if changed:
            msgs.append(f"{dl}: details edited ({', '.join(changed)})")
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
    status = {"intake": "Not started", "done": "Complete"}.get(case.get("stage"), "In progress")
    prio = LABELS["priority"].get(case.get("priority"), case.get("priority"))
    rows = [
        ("Local case #", case.get("localCaseNo")), ("Outside agency", case.get("agency")),
        ("Agency case #", case.get("agencyCaseNo")), ("Lab request #", case.get("labRequestNo")),
        ("Case agent", case.get("caseAgent")), ("Agent contact", case.get("agentContact")),
        ("Offense / type", case.get("offense")), ("Priority", prio), ("Status", status),
        ("On hold", ("Yes — " + (case.get("holdReason") or "")) if case.get("onHold") else ""),
        ("Disposition", case.get("disposition")),
        ("Received", case.get("receivedDate")), ("Due", case.get("dueDate")),
        ("Legal authority", " – ".join(x for x in (case.get("legalAuthority"), case.get("authorityRef")) if x)),
        ("Court date", case.get("courtDate")),
        ("Tags", ", ".join(case.get("tags") or [])),
        ("Created", case.get("created")), ("Archived", case.get("archivedAt")),
    ]
    info = "".join(f"<tr><th>{e(k)}</th><td>{e(v)}</td></tr>" for k, v in rows if v)
    all_tools = sorted(set(case.get("tools") or []) | {t for d in case.get("devices") or [] for t in d.get("tools") or []})

    def dev_rows(d):
        st = "Not requested" if d.get("notRequested") else LABELS["stage"].get(dev_stage(d), dev_stage(d))
        out = (f"<tr><td>{e(d.get('item'))}</td><td>{e(d.get('type'))}</td><td>{e(d.get('makeModel'))}</td>"
               f"<td>{e(d.get('serial'))}</td><td>{e(st)}</td>"
               f"<td>{e(d.get('acquisition'))}</td><td>{e(', '.join(d.get('tools') or []))}</td>"
               f"<td class='mono'>{e(d.get('hash'))}</td></tr>")
        ms = d.get("milestones") or []
        if ms:
            out += "<tr class='sub'><td></td><td colspan='7'>" + "<br>".join(
                e((lambda x: x[:1].upper() + x[1:])(milestone_text("", m).lstrip(": ").strip())) for m in ms) + "</td></tr>"
        enc = " – ".join(x for x in (d.get("encryption") if d.get("encryption") not in (None, "", "Unknown") else "", d.get("encType")) if x)
        lock = d.get("lockState") if d.get("lockState") not in (None, "", "Unknown", "Not applicable") else ""
        if enc or lock:
            out += "<tr class='sub'><td></td><td colspan='7'>" + e("; ".join(x for x in (("Encryption: " + enc) if enc else "", ("Lock state: " + lock) if lock else "") if x)) + "</td></tr>"
        if d.get("notes"):
            out += f"<tr class='sub'><td></td><td colspan='7'>{e(d.get('notes'))}</td></tr>"
        return out
    devs = "".join(dev_rows(d) for d in case.get("devices") or []) or "<tr><td colspan='8'>No devices recorded.</td></tr>"
    tasks = "".join(
        f"<li class='{'done' if t.get('done') else ''}'>{'☑' if t.get('done') else '☐'} {e(t.get('text'))}"
        + (f" <span class='muted'>(due {e(t.get('due'))})</span>" if t.get("due") else "")
        + (f" <span class='muted'>– done {e((t.get('completedAt') or '')[:10])}</span>" if t.get("done") else "")
        + "</li>"
        for t in case.get("tasks") or []
    )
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
<h2>Devices / Evidence Items</h2><table><thead><tr><td>Item</td><td>Type</td><td>Make/Model</td><td>Serial/IMEI</td><td>Stage</td><td>Acquisition</td><td>Tools</td><td>Hash</td></tr></thead>{devs}</table>
{"<h2>Tasks</h2><ul>" + tasks + "</ul>" if tasks else ""}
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
                                    "legalTypes": LEGAL_TYPES,
                                    "acqTypes": ACQ_TYPES, "lockStates": LOCK_STATES, "encStates": ENC_STATES, "dataDir": str(DATA),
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
                    if not m.startswith(tuple(FIELD_LABELS.values())):  # fields already listed above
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
                if where == "active":
                    c = migrate_case(d, c)
                c["_folder"] = str(d)
                c["_where"] = where
                return self._send(200, {"case": c, "log": read_log(d)})

            if action is None and method == "PUT":
                if where != "active":
                    raise ApiError(409, "Archived cases are read-only. Reopen the case to edit it.")
                old = read_json(d / "case.json")
                new = dict(old)
                for k, v in body.items():
                    if not k.startswith("_") and k not in ("id", "created", "archivedAt", "stage", "schema"):
                        new[k] = v
                new["stage"] = case_stage(new)
                msgs = diff_case(old, new)
                new_entries = []
                if new != old:
                    # bench, priority, to-dos etc. are saved without cluttering the log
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
                c = migrate_case(dest, c)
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
