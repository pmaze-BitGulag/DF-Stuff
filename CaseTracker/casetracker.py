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
      backups/                        dated, checksummed zip backups (location can be changed in Settings)
"""
import datetime
import hashlib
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
import zipfile

import report  # case reference output (HTML / PDF / Word)
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

APP_NAME = "DF Case Tracker"
VERSION = "1.6.0"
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
SCHEMA = 3   # 2 = per-device stages (1.4), 3 = image records / access / suspects (1.6)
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
             "Chip-off / ISP / JTAG", "Targeted / Triage", "Live / RAM", "Image conversion / copy", "Other"]
LOCK_STATES = ["Unknown", "Unlocked / Passcode known", "Locked - BFU", "Locked - AFU", "Not applicable"]  # phones / tablets
ENC_STATES = ["Unknown", "Not encrypted", "Encrypted – key known", "Encrypted – no key", "Partially encrypted"]

# Lab inventory. Each record that uses a tool keeps a copy of its name / maker / version as it was that day,
# so updating a version (or retiring a tool) here never rewrites an old case.
INV_KINDS = {"software": "Software", "writeblocker": "Write blocker", "imager": "Imager (hardware)"}
KNOWN_MAKERS = {
    "Cellebrite UFED": "Cellebrite", "Cellebrite Physical Analyzer": "Cellebrite", "Cellebrite Inseyets": "Cellebrite",
    "Cellebrite Premium": "Cellebrite", "GrayKey": "Magnet Forensics", "Magnet AXIOM": "Magnet Forensics",
    "Magnet Verakey": "Magnet Forensics", "Oxygen Forensic Detective": "Oxygen Forensics", "MSAB XRY": "MSAB",
    "Belkasoft X": "Belkasoft", "X-Ways Forensics": "X-Ways Software Technology", "FTK Imager": "Exterro",
    "FTK": "Exterro", "EnCase": "OpenText", "Autopsy": "Sleuth Kit Labs", "KAPE": "Kroll",
    "Arsenal Image Mounter": "Arsenal Recon", "Passware Kit": "Passware", "Hashcat": "hashcat (open source)",
    "Elcomsoft iOS Forensic Toolkit": "ElcomSoft", "Tableau Write Blocker": "OpenText", "Griffeye Analyze DI": "Griffeye",
}
DEFAULT_SOFTWARE = ["Cellebrite UFED", "Cellebrite Physical Analyzer", "Cellebrite Inseyets", "Cellebrite Premium",
                    "GrayKey", "Magnet AXIOM", "Magnet Verakey", "Oxygen Forensic Detective", "MSAB XRY",
                    "Belkasoft X", "X-Ways Forensics", "FTK Imager", "FTK", "EnCase", "Autopsy", "KAPE",
                    "Arsenal Image Mounter", "Passware Kit", "Hashcat", "Elcomsoft iOS Forensic Toolkit", "Griffeye Analyze DI"]
DEFAULT_HARDWARE = [("writeblocker", "Tableau T35u", "OpenText"), ("writeblocker", "Tableau T8u", "OpenText"),
                    ("writeblocker", "WiebeTech Forensic UltraDock", "CRU"),
                    ("imager", "Tableau TX1", "OpenText"), ("imager", "Logicube Falcon-NEO2", "Logicube")]


def inv_item(kind, name, maker="", version=""):
    return {"id": "t" + secrets.token_hex(4), "kind": kind, "name": name, "maker": maker, "version": version, "retired": False}


def default_inventory(names=None):
    inv = []
    for n in (names if names is not None else DEFAULT_SOFTWARE):
        kind = "writeblocker" if re.search(r"write.?block", n, re.I) else "software"
        inv.append(inv_item(kind, n, KNOWN_MAKERS.get(n, "")))
    have = {i["name"].lower() for i in inv}
    inv += [inv_item(k, n, m) for k, n, m in DEFAULT_HARDWARE if n.lower() not in have]
    return inv


DEFAULT_SETTINGS = {
    "examiner": "",
    "examinerId": "",        # badge / employee ID, printed with the name on log entries and reports
    "setupDone": False,      # first launch asks who this installation belongs to
    "leadNumber": "local",   # which case number leads everywhere: "local" or "agency"
    "unit": "",
    "inventory": [],         # filled on first run (see migrate_settings)
    "hashAlgos": ["MD5", "SHA-1", "SHA-256", "SHA-512"],
    "acqTypes": ACQ_TYPES,
    "imageFormats": ["Raw / DD", "E01", "Ex01", "AFF4", "DMG", "VHD / VHDX", "AD1 (logical)", "L01 / Lx01 (logical)",
                     "ZIP (full file system)", "TAR", "UFD / UFDR (Cellebrite)", "Other"],
    "accessMethods": ["Not locked / not encrypted", "Passcode / password provided", "Passcode brute-forced",
                      "Password cracked (dictionary / brute force)", "Recovery key / key file located",
                      "BFU extraction only (partial data)", "Exploit / bypass", "Chip-off / ISP", "Access not gained", "Other"],
    "offenses": ["Child exploitation / CSAM", "Homicide / death investigation", "Narcotics", "Fraud / financial crime",
                 "Burglary / theft", "Robbery", "Sexual assault", "Assault / domestic violence", "Human trafficking",
                 "Missing person", "Threats / harassment / stalking", "Cybercrime / intrusion", "Weapons", "Other"],
    "jurisdictions": [],
    "deviceTypes": ["Mobile Phone", "Tablet", "Laptop", "Desktop", "External HDD/SSD", "USB Flash Drive",
                    "SD / Memory Card", "Gaming Console", "Smartwatch / Wearable", "DVR / NVR", "Vehicle",
                    "Drone", "Cloud Account", "Optical Media", "Other"],
    "agencies": [],
    # suggested when a device is marked encrypted (free text is always allowed)
    "encryptionTypes": ["BitLocker", "FileVault 2", "VeraCrypt", "TrueCrypt", "LUKS", "APFS encrypted volume",
                        "Self-encrypting drive (SED / OPAL)", "Hardware-encrypted USB (IronKey, Apricorn…)",
                        "Trellix / McAfee Drive Encryption", "Symantec Endpoint Encryption", "Sophos SafeGuard",
                        "Encrypted archive (7-Zip / ZIP / RAR)", "Android FBE / FDE", "Other"],
    "backupDir": "",        # blank = <data folder>/backups
    "backupKeep": 30,       # how many backups to keep (pre-restore safety copies are never pruned)
    "autoBackup": True,     # one automatic backup per day, made when the app is in use
}

FIELD_LABELS = {
    "title": "Title", "localCaseNo": "Local case #", "agency": "Outside agency",
    "agencyCaseNo": "Agency case #", "caseAgent": "Case agent", "agentContact": "Agent contact",
    "offense": "Offense / case type", "priority": "Priority",
    "receivedDate": "Received date", "dueDate": "Due date", "legalAuthority": "Legal authority",
    "jurisdiction": "Jurisdiction",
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


def free_dest(path: Path) -> Path:
    """A folder name that isn't taken yet (…_2, …_3), so moving a case never lands inside or on top of another."""
    if not path.exists():
        return path
    head, sep, cid = path.name.rpartition("__")  # keep "__<case id>" last: that's how archived cases are found
    for n in range(2, 1000):
        alt = path.with_name(f"{head}_{n}{sep}{cid}" if sep else f"{path.name}_{n}")
        if not alt.exists():
            return alt
    raise ApiError(409, f"Too many folders named {path.name}. Tidy the folder and try again.")


def write_json(path: Path, obj):
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


class BadFile(Exception):
    """A JSON file exists but can't be parsed (truncated by a crash, a sync tool, a hand edit…)."""


def read_json(path: Path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except (ValueError, UnicodeDecodeError) as ex:  # JSONDecodeError is a ValueError
        raise BadFile(f"{path.name} in {path.parent} is damaged and can't be read ({type(ex).__name__})")


SETTINGS_WARNING = None


def load_settings():
    """Settings merged over the defaults. A damaged settings file is set aside (never overwritten)."""
    global SETTINGS_WARNING
    try:
        s = read_json(SETTINGS_FILE, {}) or {}
    except BadFile:
        aside = SETTINGS_FILE.with_name(f"settings.damaged-{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}.json")
        try:
            os.replace(SETTINGS_FILE, aside)
            SETTINGS_WARNING = f"Your settings file was damaged. It was set aside as {aside.name} and the defaults are in use."
        except OSError:
            SETTINGS_WARNING = "Your settings file is damaged; the defaults are in use."
        s = {}
    merged = dict(DEFAULT_SETTINGS)
    merged.update(s)
    return merged


def ensure_dirs():
    for d in (ACTIVE, ARCHIVE, TRASH):
        d.mkdir(parents=True, exist_ok=True)
    if not SETTINGS_FILE.exists():
        write_json(SETTINGS_FILE, {**DEFAULT_SETTINGS, "inventory": default_inventory()})
    migrate_settings()


def migrate_settings():
    """1.6: turn the old plain tool list into the inventory (name / maker / version), once."""
    try:
        s = read_json(SETTINGS_FILE, {}) or {}
    except BadFile:
        return
    if s.get("inventory"):
        return
    old = s.get("tools")
    s["inventory"] = default_inventory(old if isinstance(old, list) and old else None)
    write_json(SETTINGS_FILE, s)


def append_log(case_dir: Path, text, kind="system"):
    entry = {"ts": now_iso(), "type": kind, "text": text}
    st = load_settings()
    if st.get("examiner"):
        entry["by"] = st["examiner"] + (f" (ID {st['examinerId']})" if st.get("examinerId") else "")
    with open(case_dir / "log.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        f.flush()
        os.fsync(f.fileno())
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
        try:
            c = read_json(d / "case.json") if d.is_dir() else None
        except BadFile as ex:
            cid = d.name.split("__")[-1]
            c = {"id": cid if ID_RE.match(cid) else d.name, "title": "⚠ Damaged case file", "localCaseNo": d.name,
                 "priority": "low", "stage": "intake", "devices": [], "tags": [], "tasks": [], "receivedDate": "",
                 "dueDate": "", "_damaged": str(ex), "_folder": str(d)}
            out.append(c)
            continue
        if c:
            c = migrate_case(d, c, persist=(root == ACTIVE))
            c["_folder"] = str(d)
            out.append(c)
    return out


def new_case_record(data):
    cid = datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    c = {
        "id": cid, "title": "", "localCaseNo": "", "agency": "", "agencyCaseNo": "", "labRequestNo": "",
        "caseAgent": "", "agentContact": "", "offense": "", "priority": "medium", "stage": "intake",
        "receivedDate": today(), "dueDate": "", "legalAuthority": "", "authorityRef": "",
        "courtDate": "", "tags": [], "tools": [], "notes": "", "suspects": [], "jurisdiction": "",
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


def migrate_case(case_dir: Path, c, persist=True):
    """One-time upgrade of older cases. Idempotent. persist=False upgrades in memory only (archived,
    read-only cases are shown in the new layout without touching their files)."""
    ver = c.get("schema") or 0
    if ver >= SCHEMA:
        return c
    if ver < 2:
        migrate_v2(case_dir, c, persist)
    if ver < 3:
        moved = False
        for d in c.get("devices") or []:
            moved = migrate_device_v3(d) or moved
        c.setdefault("suspects", [])
        c.setdefault("jurisdiction", "")
        if moved and persist:
            append_log(case_dir, "Updated to the v1.6 format: each device's acquisition details (tool, method, hash) "
                                 "are now kept as image records. No values were changed.")
    c["stage"] = case_stage(c)
    c["schema"] = SCHEMA
    if persist:
        write_json(case_dir / "case.json", c)
    return c


def new_image(n, **kw):
    im = {"id": "i" + secrets.token_hex(4), "n": n, "source": "device", "method": "", "format": "", "tool": None,
          "writeBlocker": None, "hashes": [], "verified": False, "file": "", "size": "", "sizeUnit": "GB", "at": "", "note": ""}
    im.update(kw)
    return im


def migrate_device_v3(d):
    """Acquisition milestones / device hash + acquisition fields -> image records; tool names -> tool records."""
    d.setdefault("access", "")
    d.setdefault("accessNote", "")
    if "images" in d:
        return False
    imgs = []
    for m in d.get("milestones") or []:
        if m.get("stage") == "acquisition" and (m.get("tool") or m.get("acq") or m.get("hash")):
            h = (m.get("hash") or "").strip()
            im = new_image(len(imgs) + 1, method=m.get("acq") or "", at=m.get("at") or "",
                           tool=tool_snap(m["tool"]) if m.get("tool") else None,
                           hashes=[{"algo": guess_algo(h), "value": h}] if h else [])
            imgs.append(im)
            m["images"] = [im["id"]]
            for k in ("tool", "acq", "hash"):
                m.pop(k, None)
        elif m.get("tool"):
            m["tools"] = [tool_snap(m.pop("tool"))]
    h = (d.pop("hash", "") or "").strip()
    acq = d.pop("acquisition", "") or ""
    if h and not any(x["value"].lower() == h.lower() for im in imgs for x in im["hashes"]):
        if imgs:
            imgs[-1]["hashes"].append({"algo": guess_algo(h), "value": h})
        else:
            imgs.append(new_image(1, method=acq, hashes=[{"algo": guess_algo(h), "value": h}]))
    elif acq and not imgs:
        imgs.append(new_image(1, method=acq))
    d["images"] = imgs
    return bool(imgs)


def migrate_v2(case_dir, c, persist):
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
    if tasks and persist:
        lines = [("☑ " if t.get("done") else "☐ ") + (t.get("text") or "") for t in tasks]
        append_log(case_dir, "Case checklist retired (v1.4 – work is now tracked per device). It read:\n" + "\n".join(lines))
        c["tasks"] = []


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


VERB = {"intake": "work started", "acquisition": "imaged", "processing": "processed", "analysis": "analyzed",
        "reporting": "report / data provided", "return": "returned", "move": "moved"}
HASH_LEN = {"MD5": 32, "SHA-1": 40, "SHA-256": 64, "SHA-512": 128}


def guess_algo(h):
    """Label a bare hash by its length (old records only — new ones are entered with their algorithm)."""
    h = (h or "").strip()
    return {32: "MD5", 40: "SHA-1", 64: "SHA-256", 128: "SHA-512"}.get(len(h), "") if re.fullmatch(r"[0-9a-fA-F]+", h) else ""


def tool_snap(name):
    """A tool record from an old plain tool name."""
    kind = "writeblocker" if re.search(r"write.?block", name or "", re.I) else "software"
    return {"name": name, "maker": KNOWN_MAKERS.get(name, ""), "version": "", "kind": kind}


def tool_text(t):
    """'Magnet AXIOM 8.4.1 (Magnet Forensics)'"""
    if not t:
        return ""
    if isinstance(t, str):
        return t
    txt = " ".join(x for x in (t.get("name"), t.get("version")) if x)
    return txt + (f" ({t['maker']})" if t.get("maker") else "")


def hashes_text(hs):
    return ", ".join(f"{h.get('algo') or 'Hash'} {h.get('value')}" for h in hs or [] if h.get("value"))


def size_gb(im):
    try:
        v = float(im.get("size") or 0)
    except (TypeError, ValueError):
        return 0.0
    return v * {"MB": 1 / 1024, "GB": 1, "TB": 1024}.get(im.get("sizeUnit") or "GB", 1)


def size_text(im):
    return f"{im['size']} {im.get('sizeUnit') or 'GB'}" if im.get("size") not in (None, "") else ""


def image_name(im):
    return f"Image {im.get('n') or '?'}"


def image_source(im, dev):
    src = (im or {}).get("source") or "device"
    if src == "device":
        return ""
    p = next((x for x in dev.get("images") or [] if x.get("id") == src), None)
    return f"from {image_name(p)}" if p else "from an earlier image"


def image_text(im, dev, same_at=""):
    head = image_name(im) + (f" ({image_source(im, dev)})" if image_source(im, dev) else "")
    bits = [tool_text(im.get("tool")), im.get("method"), im.get("format"),
            ("write blocker " + tool_text(im.get("writeBlocker"))) if im.get("writeBlocker") else "",
            size_text(im), ("file " + im["file"]) if im.get("file") else "", hashes_text(im.get("hashes")),
            "verified" if im.get("verified") else ""]
    txt = head + ": " + (", ".join(b for b in bits if b) or "no details yet")
    if im.get("note"):
        txt += f". {im['note']}"
    if im.get("at") and im["at"][:16] != (same_at or "")[:16]:  # no second timestamp when it matches the entry's
        txt += f" [{fmt_at(im['at'])}]"
    return txt


def ms_tools_text(m):
    ts = [tool_text(t) for t in m.get("tools") or []] or ([m["tool"]] if m.get("tool") else [])
    return ", ".join(t for t in ts if t)


def ms_label(m):
    if m.get("stage") == "return" and m.get("method") == "booked":
        return "booked into property"
    return VERB.get(m.get("stage"), "entry")


def milestone_text(dl, m, dev=None, brief=False):
    """One readable line for a history entry. brief=True names the images instead of repeating their
    details (the case reference prints each image in full just above the history)."""
    st, extra = m.get("stage"), []
    if st == "intake":
        head = f"{dl}: work started"
    elif st == "acquisition":
        head = f"{dl}: imaged"
        imgs = [x for x in (dev or {}).get("images") or [] if x.get("id") in (m.get("images") or [])]
        if imgs and brief:
            extra = [" and ".join(image_name(x) + (f", {x['format']}" if x.get("format") else "") for x in imgs) + "; details above"]
        elif imgs:
            extra = [" | ".join(image_text(x, dev, m.get("at")) for x in imgs)]
        else:  # pre-1.6 record
            extra = [ms_tools_text(m), m.get("acq"), ("hash " + m["hash"]) if m.get("hash") else ""]
    elif st in ("processing", "analysis"):
        head = f"{dl}: {VERB[st]}"
        extra = [ms_tools_text(m)]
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


def access_text(d):
    return " – ".join(x for x in (d.get("access"), d.get("accessNote")) if x)


def _changes(pairs):
    return [f"{label}: {a or '(blank)'} → {b or '(blank)'}" for label, a, b in pairs if (a or "") != (b or "")]


def ms_changes(o, n):
    to_label = "Moved to" if o.get("stage") == "move" else "Recipient / property"
    fmt_to = (lambda m: LABELS["stage"].get(m.get("to"), m.get("to"))) if o.get("stage") == "move" else (lambda m: m.get("to"))
    return _changes([("Date/time", fmt_at(o.get("at")), fmt_at(n.get("at"))), ("Tools", ms_tools_text(o), ms_tools_text(n)),
                     (to_label, fmt_to(o), fmt_to(n)), ("Method", o.get("method"), n.get("method")),
                     ("Note", o.get("note"), n.get("note"))])


def image_changes(o, n, dev_o, dev_n):
    out = _changes([
        ("Source", image_source(o, dev_o) or "device", image_source(n, dev_n) or "device"),
        ("Tool", tool_text(o.get("tool")), tool_text(n.get("tool"))),
        ("Write blocker", tool_text(o.get("writeBlocker")), tool_text(n.get("writeBlocker"))),
        ("Method", o.get("method"), n.get("method")), ("Format", o.get("format"), n.get("format")),
        ("File / location", o.get("file"), n.get("file")), ("Size", size_text(o), size_text(n)),
        ("Date/time", fmt_at(o.get("at")), fmt_at(n.get("at"))),
        ("Verified", "yes" if o.get("verified") else "no", "yes" if n.get("verified") else "no"),
        ("Note", o.get("note"), n.get("note"))])
    key = lambda h: f"{h.get('algo') or 'Hash'} {h.get('value')}"  # noqa: E731
    oh, nh = [key(h) for h in o.get("hashes") or [] if h.get("value")], [key(h) for h in n.get("hashes") or [] if h.get("value")]
    out += [f"hash removed: {h}" for h in oh if h not in nh] + [f"hash added: {h}" for h in nh if h not in oh]
    return out


DEV_FIELDS = {"item": "Item #", "type": "Type", "makeModel": "Make/model", "serial": "Serial/IMEI",
              "owner": "Owner/source", "lockState": "Lock state", "storage": "Capacity",
              "acquisition": "Acquisition", "hash": "Hash"}  # the last two only exist on pre-1.6 records


def diff_case(old, new):
    """Plain, milestone-level entries for the case log (no bench / device priority / to-do chatter).
    Anything that changes a recorded fact is logged with its old and new value."""
    msgs = []
    for f, label in FIELD_LABELS.items():
        if (old.get(f) or "") != (new.get(f) or ""):
            msgs.append(f"{label}: {fmt_val(f, old.get(f))} → {fmt_val(f, new.get(f))}")
    os_, ns_ = old.get("suspects") or [], new.get("suspects") or []
    msgs += [f"Suspect added: {x}" for x in ns_ if x not in os_] + [f"Suspect removed: {x}" for x in os_ if x not in ns_]
    if bool(old.get("onHold")) != bool(new.get("onHold")):
        if new.get("onHold"):
            msgs.append("Placed ON HOLD" + (f": {new.get('holdReason')}" if new.get("holdReason") else ""))
        else:
            msgs.append("Taken off hold")
    elif new.get("onHold") and (old.get("holdReason") or "") != (new.get("holdReason") or ""):
        msgs.append(f"Hold reason: {new.get('holdReason') or '(blank)'}")

    od = {d["id"]: d for d in old.get("devices") or [] if "id" in d}
    nd = {d["id"]: d for d in new.get("devices") or [] if "id" in d}
    for did, d in nd.items():
        dl = device_label(d)
        if did not in od:
            msgs.append(f"Device added: {dl}" + (f" (S/N {d['serial']})" if d.get("serial") else "")
                        + (f" — {enc_text(d)}" if enc_text(d) else "")
                        + (f" — access: {access_text(d)}" if access_text(d) else "")
                        + (" — not requested for exam" if d.get("notRequested") else ""))
            for m in d.get("milestones") or []:
                msgs.append(milestone_text(dl, m, d))
            covered = {i for m in d.get("milestones") or [] for i in m.get("images") or []}
            msgs += [f"{dl}: {image_text(im, d)} added" for im in d.get("images") or [] if im.get("id") not in covered]
            continue
        o = od[did]
        # details first, old -> new, so a corrected serial / make leaves a trail
        ch = _changes([(label, o.get(f), d.get(f)) for f, label in DEV_FIELDS.items()])
        if ch:
            msgs.append(f"{dl}: details changed – " + "; ".join(ch))
        oms = {m.get("id"): m for m in o.get("milestones") or []}
        nms = {m.get("id"): m for m in d.get("milestones") or []}
        added = [m for m in d.get("milestones") or [] if m.get("id") not in oms]
        msgs += [milestone_text(dl, m, d) for m in added]
        for mid, om in oms.items():
            if mid not in nms:
                msgs.append(f"{dl}: history entry removed – " + milestone_text("", om, o).lstrip(": "))
            else:
                ch = ms_changes(om, nms[mid])
                if ch:
                    msgs.append(f"{dl}: “{ms_label(om)}” entry corrected – " + "; ".join(ch))
        covered = {i for m in added for i in m.get("images") or []}
        oi = {im.get("id"): im for im in o.get("images") or []}
        ni = {im.get("id"): im for im in d.get("images") or []}
        for iid, im in ni.items():
            if iid not in oi:
                if iid not in covered:
                    msgs.append(f"{dl}: {image_text(im, d)} added")
            else:
                ch = image_changes(oi[iid], im, o, d)
                if ch:
                    msgs.append(f"{dl}: {image_name(im)} corrected – " + "; ".join(ch))
        msgs += [f"{dl}: {image_text(im, o)} removed" for iid, im in oi.items() if iid not in ni]
        if not added and dev_stage(o) != dev_stage(d):
            msgs.append(f"{dl}: moved to {LABELS['stage'].get(dev_stage(d))}")
        if bool(o.get("notRequested")) != bool(d.get("notRequested")):
            msgs.append(f"{dl}: " + ("marked not requested" if d.get("notRequested") else "requested for exam"))
        if enc_text(o) != enc_text(d):
            msgs.append(f"{dl}: encryption – {enc_text(o) or 'unknown'} → {enc_text(d) or 'unknown'}")
        if access_text(o) != access_text(d):
            msgs.append(f"{dl}: access – {access_text(o) or 'not recorded'} → {access_text(d) or 'not recorded'}")
    for did, d in od.items():
        if did not in nd:
            imgs = d.get("images") or []
            msgs.append(f"Device removed: {device_label(d)}" + (f" (S/N {d['serial']})" if d.get("serial") else "")
                        + ("".join(f"\n  {image_text(im, d)}" for im in imgs)))
    return msgs


def case_tools(c):
    """Every tool / write blocker used on a case, as text, for the reference sheet and search."""
    out = list(c.get("tools") or [])
    for d in c.get("devices") or []:
        out += d.get("tools") or []
        for im in d.get("images") or []:
            out += [tool_text(im.get("tool")), tool_text(im.get("writeBlocker"))]
        for m in d.get("milestones") or []:
            out += [tool_text(t) for t in m.get("tools") or []] + ([m["tool"]] if m.get("tool") else [])
    seen, res = set(), []
    for t in out:
        if t and t.lower() not in seen:
            seen.add(t.lower())
            res.append(t)
    return res


def open_in_file_manager(path: Path):
    """Open a file/folder with its default app. Returns False if the OS couldn't (the caller shows the path)."""
    path = str(path)
    system = platform.system()
    try:
        if system == "Windows":
            os.startfile(path)  # noqa
        elif system == "Darwin":
            subprocess.Popen(["open", path])
        else:
            subprocess.Popen(["xdg-open", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except OSError:
        return False


# ----------------------------------------------------------------------------- case reference (PDF / Word / print)
def examiner_line(st):
    return (st.get("examiner") or "") + (f" (ID {st['examinerId']})" if st.get("examinerId") else "")


def case_number(c):
    return c.get("localCaseNo") or c.get("agencyCaseNo") or c.get("title") or c.get("id")


def case_blocks(case, log, st, notes=True, include_log=True):
    """The case reference: everything done to each device, in an order that follows a report."""
    status = {"intake": "Not started", "done": "Complete"}.get(case.get("stage"), "In progress")
    if case.get("archivedAt"):
        status = "Closed " + case["archivedAt"][:10]
    elif case.get("onHold"):
        status += " — ON HOLD" + (f": {case['holdReason']}" if case.get("holdReason") else "")
    sub = " · ".join(x for x in (case.get("title"), case.get("agency") and f"{case['agency']} {case.get('agencyCaseNo') or ''}".strip()) if x)
    B = [("title", f"Case Reference — {case_number(case)}", sub),
         ("byline", [f"Examiner: {examiner_line(st) or '—'}" + (f" · {st['unit']}" if st.get("unit") else ""),
                     f"Prepared {fmt_at(now_iso())} from DF Case Tracker {VERSION} records · status: {status}"])]
    B.append(("h1", "Case information"))
    B.append(("kv", [
        ("Local case #", case.get("localCaseNo"), False), ("Lab request #", case.get("labRequestNo"), False),
        ("Outside agency", case.get("agency"), False), ("Agency case #", case.get("agencyCaseNo"), False),
        ("Case agent", " – ".join(x for x in (case.get("caseAgent"), case.get("agentContact")) if x), False),
        ("Offense", case.get("offense"), False), ("Jurisdiction", case.get("jurisdiction"), False),
        ("Suspect(s)", "; ".join(case.get("suspects") or []), False),
        ("Legal authority", " – ".join(x for x in (case.get("legalAuthority"), case.get("authorityRef")) if x), False),
        ("Received", case.get("receivedDate"), False), ("Due", case.get("dueDate"), False),
        ("Court date", case.get("courtDate"), False), ("Disposition", case.get("disposition"), False),
        ("Tags", ", ".join(case.get("tags") or []), False)]))

    devs = case.get("devices") or []
    req = [d for d in devs if not d.get("notRequested")]
    nreq = [d for d in devs if d.get("notRequested")]
    def dstatus(d):
        return "Not requested" if d.get("notRequested") else LABELS["stage"].get(dev_stage(d), dev_stage(d))
    if devs:
        B.append(("h1", f"Devices ({len(req)} examined" + (f", {len(nreq)} not requested" if nreq else "") + ")"))
        B.append(("table", ["Item", "Device", "Serial / IMEI", "Status", "Access", "Images"],
                  [[d.get("item") or "", " – ".join(x for x in (d.get("type"), d.get("makeModel")) if x), d.get("serial") or "",
                    dstatus(d), access_text(d) or ("—" if not (is_locked(d) or is_encrypted(d)) else "not recorded"),
                    str(len(d.get("images") or []) or "")] for d in req + nreq],
                  {"widths": [.07, .30, .2, .13, .22, .08], "mono": {2}}))

    # tools: every distinct tool record used anywhere in the case, with its version and maker
    seen, trows = set(), []
    def add_tool(t, used):
        if not t:
            return
        if isinstance(t, str):
            t = {"name": t}
        key = (t.get("name"), t.get("version"), t.get("maker"))
        if key in seen:
            return
        seen.add(key)
        trows.append([t.get("name") or "", t.get("version") or "—", t.get("maker") or "—", INV_KINDS.get(t.get("kind"), used)])
    for d in devs:
        for im in d.get("images") or []:
            add_tool(im.get("tool"), "Software")
            add_tool(im.get("writeBlocker"), "Write blocker")
        for m in d.get("milestones") or []:
            for t in m.get("tools") or ([m["tool"]] if m.get("tool") else []):
                add_tool(t, "Software")
        for t in d.get("tools") or []:
            add_tool(t, "Software")
    for t in case.get("tools") or []:
        add_tool(t, "Software")
    if trows:
        B.append(("h1", "Tools and equipment used"))
        B.append(("table", ["Tool", "Version / firmware", "Manufacturer / author", "Kind"], trows, {"widths": [.36, .2, .27, .17]}))

    for d in req:
        B.append(("h2", device_label(d), dstatus(d)))
        B.append(("kv", [("Type", d.get("type"), False), ("Make / model", d.get("makeModel"), False),
                         ("Serial / IMEI", d.get("serial"), True), ("Owner / source", d.get("owner"), False),
                         ("Capacity", d.get("storage"), False),
                         ("Lock state", d.get("lockState") if d.get("lockState") not in ("Unknown", "Not applicable") else "", False),
                         ("Encryption", enc_text(d), False), ("Access gained", access_text(d), False)]))
        imgs = d.get("images") or []
        by_id = {im.get("id"): im for im in imgs}
        def depth(im, n=0):
            src = im.get("source") or "device"
            return n if src == "device" or src not in by_id or n > 5 else depth(by_id[src], n + 1)
        # an image chain reads top-down: each derived image right under the one it was made from
        ordered, placed = [], set()
        def place(parent_id):
            for im in sorted(imgs, key=lambda x: x.get("n") or 0):
                src = im.get("source") or "device"
                if im.get("id") not in placed and ((src == parent_id) or (parent_id == "device" and src not in by_id)):
                    placed.add(im.get("id"))
                    ordered.append(im)
                    place(im.get("id"))
        place("device")
        ordered += [im for im in imgs if im.get("id") not in placed]
        for im in ordered:
            lvl = depth(im)
            for _ in range(lvl):
                B.append(("indent", True))
            src = image_source(im, d)
            B.append(("h3", image_name(im) + (" — " + im["format"] if im.get("format") else ""), src or "from the device"))
            B.append(("kv", [("Date / time", fmt_at(im.get("at")), False), ("Tool", tool_text(im.get("tool")), False),
                             ("Write blocker", tool_text(im.get("writeBlocker")), False), ("Method", im.get("method"), False),
                             ("Format", im.get("format"), False), ("File / location", im.get("file"), True),
                             ("Size", size_text(im), False), ("Verified", "Yes — hashes verified" if im.get("verified") else "", False),
                             ("Note", im.get("note"), False)]))
            hs = [h for h in im.get("hashes") or [] if h.get("value")]
            if hs:
                B.append(("table", ["Hash", "Value"], [[h.get("algo") or "—", h.get("value")] for h in hs],
                          {"widths": [.16, .84], "mono": {1}}))
            for _ in range(lvl):
                B.append(("indent", False))
        ms = d.get("milestones") or []
        if ms:
            rows = []
            for m in ms:
                txt = milestone_text("", m, d, brief=True).lstrip(": ")
                txt = re.sub(r"\s+\[[^\]]*\]$", "", txt)  # the time has its own column
                rows.append([fmt_at(m.get("at")) or "—", (txt[:1].upper() + txt[1:])])
            B.append(("p", "Exam history", "muted"))
            B.append(("table", ["Date / time", "Step"], rows, {"widths": [.18, .82]}))
    if nreq:
        B.append(("h1", "Held but not requested for exam"))
        B.append(("table", ["Item", "Device", "Serial / IMEI", "Owner / source"],
                  [[d.get("item") or "", " – ".join(x for x in (d.get("type"), d.get("makeModel")) if x), d.get("serial") or "",
                    d.get("owner") or ""] for d in nreq], {"widths": [.08, .42, .25, .25], "mono": {2}}))
    if notes and (case.get("notes") or "").strip():
        B.append(("h1", "Working notes"))
        B.append(("pre", case["notes"]))
    if include_log and log:
        B.append(("h1", "Case log"))
        B.append(("table", ["Time", "Entry"], [[(l.get("ts") or "").replace("T", " ")[:16], l.get("text") or ""] for l in log],
                  {"widths": [.17, .83]}))
    return B


def render_summary(case, log, notes=True, include_log=True):
    """Print-ready HTML (also written as case_summary.html when a case is archived)."""
    case = migrate_case(None, json.loads(json.dumps(case)), persist=False)
    return report.blocks_to_html(case_blocks(case, log, load_settings(), notes, include_log),
                                 f"Case Reference – {case_number(case)}", f"Case {case_number(case)} · {APP_NAME}")


def write_report(d: Path, case, log, fmt, notes=True, include_log=True):
    """Write the case reference into the case folder. Returns (path, fell_back_to_html)."""
    case = migrate_case(None, json.loads(json.dumps(case)), persist=False)
    blocks = case_blocks(case, log, load_settings(), notes, include_log)
    title = f"Case Reference – {case_number(case)}"
    foot = f"Case {case_number(case)} · {APP_NAME}"
    base = f"Case reference - {safe_name(case_number(case), 40)} - {today()}"
    def target(ext):
        p, n = d / f"{base}.{ext}", 2
        while True:
            try:
                if p.exists():
                    with open(p, "ab"):
                        pass  # still open in Word / a PDF viewer? then pick another name
                return p
            except OSError:
                p, n = d / f"{base} ({n}).{ext}", n + 1
    if fmt == "docx":
        out = target("docx")
        report.blocks_to_docx(blocks, out, title, foot)
        return out, False
    page = report.blocks_to_html(blocks, title, foot)
    if fmt == "pdf":
        out = target("pdf")
        if report.html_to_pdf(page, out):
            return out, False
    out = target("html")
    out.write_text(page, encoding="utf-8")
    return out, fmt == "pdf"


LIST_SETTINGS = ("deviceTypes", "agencies", "encryptionTypes", "hashAlgos", "acqTypes", "imageFormats",
                 "accessMethods", "offenses", "jurisdictions")


def clean_inventory(items):
    if not isinstance(items, list):
        raise ApiError(400, "Inventory must be a list")
    out = []
    for it in items:
        if not isinstance(it, dict) or not str(it.get("name") or "").strip():
            continue
        out.append({"id": it["id"] if ID_RE.match(str(it.get("id") or "")) else "t" + secrets.token_hex(4),
                    "kind": it.get("kind") if it.get("kind") in INV_KINDS else "software",
                    "name": str(it["name"]).strip(), "maker": str(it.get("maker") or "").strip(),
                    "version": str(it.get("version") or "").strip(), "retired": bool(it.get("retired"))})
    return out


# ----------------------------------------------------------------------------- stats (for monthly / annual stat sheets)
def all_cases_for_stats():
    return [("active", c) for c in list_cases(ACTIVE) if not c.get("_damaged")] + \
           [("archive", c) for c in list_cases(ARCHIVE) if not c.get("_damaged")]


def is_locked(d):
    return (d.get("lockState") or "").startswith("Locked")


def is_encrypted(d):
    return (d.get("encryption") or "").startswith(("Encrypted", "Partially"))


STAT_COLUMNS = ["Local case #", "Outside agency", "Agency case #", "Received", "Closed", "Jurisdiction", "Offense",
                "Suspects", "Item", "Device type", "Make / model", "Serial / IMEI", "Examined", "Status", "Locked",
                "Lock state", "Encrypted", "Encryption", "Access method", "Access note", "Images", "Data volume (GB)", "Tools"]


def compute_stats(frm="", to="", basis="received"):
    """Cases whose received (or closed) date falls in [frm, to]; one row per device plus totals."""
    rows, cases = [], []
    for where, c in all_cases_for_stats():
        day = (c.get("receivedDate") or "") if basis == "received" else (c.get("archivedAt") or "")[:10]
        if not day or (frm and day < frm) or (to and day > to):
            continue
        cases.append(c)
        for d in c.get("devices") or []:
            gb = sum(size_gb(im) for im in d.get("images") or [] if (im.get("source") or "device") == "device")
            status = "Not requested" if d.get("notRequested") else LABELS["stage"].get(dev_stage(d), dev_stage(d))
            rows.append({
                "Local case #": c.get("localCaseNo"), "Outside agency": c.get("agency"), "Agency case #": c.get("agencyCaseNo"),
                "Received": c.get("receivedDate"), "Closed": (c.get("archivedAt") or "")[:10], "Jurisdiction": c.get("jurisdiction"),
                "Offense": c.get("offense"), "Suspects": "; ".join(c.get("suspects") or []), "Item": d.get("item"),
                "Device type": d.get("type"), "Make / model": d.get("makeModel"), "Serial / IMEI": d.get("serial"),
                "Examined": "No" if d.get("notRequested") else "Yes", "Status": status,
                "Locked": "Yes" if is_locked(d) else ("No" if d.get("lockState") not in (None, "", "Unknown", "Not applicable") else ""),
                "Lock state": d.get("lockState") if d.get("lockState") not in ("Unknown", "Not applicable") else "",
                "Encrypted": "Yes" if is_encrypted(d) else ("No" if d.get("encryption") == "Not encrypted" else ""),
                "Encryption": enc_text(d), "Access method": d.get("access"), "Access note": d.get("accessNote"),
                "Images": len(d.get("images") or []), "Data volume (GB)": round(gb, 2) if gb else "",
                "Tools": "; ".join(case_tools({"devices": [d]})),
            })

    def count(vals):
        out = {}
        for v in vals:
            out[v or "(not recorded)"] = out.get(v or "(not recorded)", 0) + 1
        return sorted(out.items(), key=lambda kv: (-kv[1], kv[0]))
    ex = [r for r in rows if r["Examined"] == "Yes"]
    gate = [r for r in ex if r["Locked"] == "Yes" or r["Encrypted"] == "Yes"]
    return {
        "from": frm, "to": to, "basis": basis, "rows": rows, "columns": STAT_COLUMNS,
        "summary": {
            "cases": len(cases), "devices": len(rows), "examined": len(ex), "notRequested": len(rows) - len(ex),
            "locked": sum(1 for r in ex if r["Locked"] == "Yes"), "encrypted": sum(1 for r in ex if r["Encrypted"] == "Yes"),
            "dataGB": round(sum(r["Data volume (GB)"] or 0 for r in ex), 2),
            "byType": count(r["Device type"] for r in ex), "byOffense": count(c.get("offense") for c in cases),
            "byJurisdiction": count(c.get("jurisdiction") for c in cases),
            "access": count(r["Access method"] for r in gate),
        },
    }


def export_stats_csv(st):
    import csv
    out_dir = DATA / "exports"
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = f"{st['from'] or 'start'}_to_{st['to'] or 'today'}"
    path = out_dir / f"DFCaseTracker-stats-{rng}-{datetime.datetime.now().strftime('%H%M%S')}.csv"
    with open(path, "w", newline="", encoding="utf-8-sig") as f:  # -sig so Excel reads accents correctly
        w = csv.writer(f)
        w.writerow(st["columns"])
        for r in st["rows"]:
            w.writerow([r.get(c, "") for c in st["columns"]])
        sm = st["summary"]
        w.writerow([])
        w.writerow(["Summary", f"{'Received' if st['basis'] == 'received' else 'Closed'} {st['from'] or '(any)'} to {st['to'] or '(any)'}"])
        for label, v in (("Cases", sm["cases"]), ("Devices examined", sm["examined"]), ("Devices not requested", sm["notRequested"]),
                         ("Locked (examined)", sm["locked"]), ("Encrypted (examined)", sm["encrypted"]),
                         ("Data volume examined (GB)", sm["dataGB"])):
            w.writerow([label, v])
        for title, key in (("Devices by type", "byType"), ("Cases by offense", "byOffense"),
                           ("Cases by jurisdiction", "byJurisdiction"), ("Access gained (locked / encrypted devices)", "access")):
            w.writerow([])
            w.writerow([title])
            for k, v in sm[key]:
                w.writerow([k, v])
    return path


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


# ----------------------------------------------------------------------------- backup & restore
# A backup is one zip of the whole data folder (active, archive, trash, settings) plus a manifest.json
# holding the app version, a timestamp, case counts and the SHA-256 of every file. Restore refuses any
# zip whose files don't match their hashes, makes a safety backup of the current data first, and moves
# the current data aside (never deletes it).
BACKUP_PREFIX = "DFCaseTracker-backup-"
PRERESTORE_PREFIX = "DFCaseTracker-prerestore-"
BACKUP_LOCK = threading.Lock()
DATA_PARTS = ("active", "archive", "trash")
APP_FILES = {"case.json", "log.jsonl", "settings.json", "case_summary.html"}  # files the app itself writes


def is_app_file(rel):
    """settings.json at the top, or case.json / log.jsonl / case_summary.html directly in a case folder."""
    parts = rel.split("/")
    return rel == "settings.json" or (len(parts) == 3 and parts[0] in DATA_PARTS and parts[2] in APP_FILES)


def backup_dir():
    s = load_settings()
    return Path(s["backupDir"]).expanduser() if s.get("backupDir") else DATA / "backups"


def backup_state_file():
    return DATA / ".backup-state.json"


def backup_state():
    try:
        return read_json(backup_state_file(), {}) or {}
    except BadFile:
        return {}


def set_backup_state(**kw):
    st = backup_state()
    st.update(kw)
    write_json(backup_state_file(), st)
    return st


def sha256_file(path: Path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def count_cases():
    return {k: sum(1 for x in (DATA / k).iterdir() if x.is_dir()) if (DATA / k).is_dir() else 0 for k in DATA_PARTS}


def data_files():
    """Every file that belongs in a backup, as (relative posix path, absolute path)."""
    out = []
    if SETTINGS_FILE.exists():
        out.append(("settings.json", SETTINGS_FILE))
    for part in DATA_PARTS:
        root = DATA / part
        if root.is_dir():
            for f in sorted(root.rglob("*")):
                if f.is_file() and not f.name.endswith(".tmp"):
                    out.append((f.relative_to(DATA).as_posix(), f))
    return out


def make_backup(reason="manual"):
    """Write a verified backup zip. Returns its listing entry. Raises ApiError on failure (and records it)."""
    if not BACKUP_LOCK.acquire(timeout=120):
        raise ApiError(409, "A backup is already running.")
    try:
        dest = backup_dir()
        try:
            dest.mkdir(parents=True, exist_ok=True)
            stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
            name = (PRERESTORE_PREFIX if reason == "pre-restore" else BACKUP_PREFIX) + stamp + ".zip"
            final = dest / name
            n = 1
            while final.exists():
                final = dest / name.replace(".zip", f"-{n}.zip")
                n += 1
            part = final.with_suffix(".zip.part")
            # Snapshot the files the app writes (small) under the data lock, so a case record and its log
            # always match. Other files (reports etc. in files/) are read afterwards without blocking the app.
            with LOCK:
                files = data_files()
                snap = {rel: f.read_bytes() for rel, f in files if is_app_file(rel)}
                counts = count_cases()
            manifest = {"app": APP_NAME, "version": VERSION, "created": now_iso(), "reason": reason,
                        "dataDir": str(DATA), "counts": counts, "files": {}, "skipped": []}
            with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
                for rel, f in files:
                    if rel in snap:
                        data = snap[rel]
                        z.writestr(rel, data)
                        manifest["files"][rel] = {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                    else:
                        try:
                            digest = sha256_file(f)
                            z.write(f, rel)
                            manifest["files"][rel] = {"size": f.stat().st_size, "sha256": digest}
                        except FileNotFoundError:  # moved by an archive/reopen while we were working
                            manifest["skipped"].append(rel)
                z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
            check = verify_backup(part)  # read it back before calling it good
            if not check["ok"]:
                part.unlink(missing_ok=True)
                raise ApiError(500, "Backup failed its own check: " + check["error"])
            os.replace(part, final)
            prune_backups()
            set_backup_state(lastOk=manifest["created"], lastFile=str(final), lastError=None, lastErrorAt=None)
            return backup_entry(final)
        except ApiError as ex:
            set_backup_state(lastError=ex.msg, lastErrorAt=now_iso())
            raise
        except OSError as ex:
            set_backup_state(lastError=f"{ex.strerror or ex} ({dest})", lastErrorAt=now_iso())
            raise ApiError(500, f"Backup failed: {ex.strerror or ex} ({dest})")
    finally:
        BACKUP_LOCK.release()


def read_manifest(path: Path):
    with zipfile.ZipFile(path) as z:
        return json.loads(z.read("manifest.json").decode("utf-8"))


def safe_member(rel):
    parts = rel.split("/")
    return (rel == "settings.json" or parts[0] in DATA_PARTS) and ".." not in parts and "" not in parts \
        and not rel.startswith("/") and ":" not in rel and "\\" not in rel


def verify_backup(path: Path):
    """Check every file in the zip against the manifest's SHA-256."""
    try:
        with zipfile.ZipFile(path) as z:
            m = json.loads(z.read("manifest.json").decode("utf-8"))
            if m.get("app") != APP_NAME:
                return {"ok": False, "error": "Not a DF Case Tracker backup."}
            names = set(z.namelist()) - {"manifest.json"}
            listed = set(m.get("files", {}))
            if names != listed:
                return {"ok": False, "error": "The files in the zip don't match its manifest."}
            for rel, info in m["files"].items():
                if not safe_member(rel):
                    return {"ok": False, "error": f"Unexpected path in backup: {rel}"}
                h = hashlib.sha256()
                with z.open(rel) as f:
                    for chunk in iter(lambda: f.read(1024 * 1024), b""):
                        h.update(chunk)
                if h.hexdigest() != info.get("sha256"):
                    return {"ok": False, "error": f"Checksum mismatch: {rel}"}
            return {"ok": True, "files": len(listed), "manifest": m}
    except (zipfile.BadZipFile, KeyError, ValueError, OSError) as ex:
        return {"ok": False, "error": f"Unreadable backup ({type(ex).__name__}: {ex})"}


def backup_entry(path: Path):
    e = {"name": path.name, "path": str(path), "size": path.stat().st_size,
         "preRestore": path.name.startswith(PRERESTORE_PREFIX)}
    try:
        m = read_manifest(path)
        e.update(created=m.get("created"), version=m.get("version"), reason=m.get("reason"),
                 counts=m.get("counts"), files=len(m.get("files", {})))
    except Exception:
        e["unreadable"] = True
    return e


def list_backups():
    d = backup_dir()
    if not d.is_dir():
        return []
    zips = [f for f in d.iterdir() if f.is_file() and f.suffix == ".zip"
            and f.name.startswith((BACKUP_PREFIX, PRERESTORE_PREFIX))]
    return sorted((backup_entry(f) for f in zips), key=lambda e: e["name"].split("-", 2)[-1], reverse=True)


def prune_backups():
    keep = max(3, int(load_settings().get("backupKeep") or 30))
    d = backup_dir()
    regular = sorted(f for f in d.iterdir() if f.is_file() and f.name.startswith(BACKUP_PREFIX) and f.suffix == ".zip")
    for f in regular[:-keep]:
        f.unlink(missing_ok=True)


def backup_status():
    st = backup_state()
    s = load_settings()
    d = backup_dir()
    try:
        same = d.resolve() == DATA or DATA in d.resolve().parents or os.stat(d if d.exists() else DATA).st_dev == os.stat(DATA).st_dev
    except OSError:
        same = False
    age = None
    if st.get("lastOk"):
        try:
            age = (datetime.datetime.now().astimezone() - datetime.datetime.fromisoformat(st["lastOk"])).total_seconds() / 86400
        except ValueError:
            pass
    return {"dir": str(d), "default": not s.get("backupDir"), "sameDrive": same, "keep": s.get("backupKeep"),
            "auto": s.get("autoBackup", True), "lastOk": st.get("lastOk"), "ageDays": age,
            "lastError": st.get("lastError"), "lastErrorAt": st.get("lastErrorAt"),
            "hasData": any(count_cases().values())}


def auto_backup_due():
    st = backup_status()
    return st["auto"] and st["hasData"] and (st["ageDays"] is None or (st["lastOk"] or "")[:10] < today()) \
        and not ((st["lastErrorAt"] or "") > (st["lastOk"] or "") and (st["lastErrorAt"] or "")[:13] == now_iso()[:13])


def maybe_auto_backup():
    """Kick off the daily backup in the background (at most one try an hour if it keeps failing)."""
    try:
        if auto_backup_due() and not BACKUP_LOCK.locked():
            threading.Thread(target=lambda: _quiet(make_backup, "auto"), daemon=True).start()
    except Exception:
        pass


def _quiet(fn, *a):
    try:
        fn(*a)
    except Exception:
        pass


def restore_backup(path: Path):
    """Replace the current data with a backup. The current data is backed up and moved aside first."""
    check = verify_backup(path)
    if not check["ok"]:
        raise ApiError(400, "Restore cancelled, nothing was changed: " + check["error"])
    m = check["manifest"]
    safety = make_backup("pre-restore")  # if this fails we stop here, with the current data untouched
    with LOCK:
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        staging = DATA / f".restore-{stamp}"
        aside = DATA / f"_replaced-by-restore-{stamp}"
        try:
            with zipfile.ZipFile(path) as z:
                for rel in m["files"]:
                    out = staging / rel
                    out.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(rel) as src, open(out, "wb") as dst:
                        shutil.copyfileobj(src, dst)
        except OSError as ex:
            shutil.rmtree(staging, ignore_errors=True)
            raise ApiError(500, f"Restore cancelled, nothing was changed: {ex}")
        keep = {k: v for k, v in load_settings().items() if k in ("backupDir", "backupKeep", "autoBackup")}
        aside.mkdir()
        moved_out, moved_in = [], []
        try:
            for part in DATA_PARTS + ("settings.json",):
                if (DATA / part).exists():
                    os.rename(DATA / part, aside / part)  # same folder, so a rename: instant, all-or-nothing per item
                    moved_out.append(part)
            for part in DATA_PARTS + ("settings.json",):
                if (staging / part).exists():
                    os.rename(staging / part, DATA / part)
                    moved_in.append(part)
        except OSError as ex:
            # e.g. a file in a case folder is open in another program (Windows won't move it): put everything back
            for part in moved_in:
                shutil.rmtree(DATA / part, ignore_errors=True) if (DATA / part).is_dir() else (DATA / part).unlink(missing_ok=True)
            for part in moved_out:
                os.rename(aside / part, DATA / part)
            shutil.rmtree(staging, ignore_errors=True)
            shutil.rmtree(aside, ignore_errors=True)
            raise ApiError(409, f"Restore cancelled, nothing was changed: {ex.strerror or ex}. "
                                "Close any case files open in other programs and try again.")
        shutil.rmtree(staging, ignore_errors=True)
        ensure_dirs()
        s = read_json(SETTINGS_FILE, {}) or {}
        s.update(keep)  # backups keep going to the same place after a restore
        write_json(SETTINGS_FILE, s)
        when = fmt_at(m.get("created", "")[:16])
        note = (f"Data restored from backup {path.name} (made {when}, v{m.get('version')}). "
                f"Anything recorded after that was rolled back; the replaced data is kept in {aside.name} "
                f"and in {safety['name']}.")
        for d in ACTIVE.iterdir():
            if d.is_dir() and (d / "case.json").exists():
                append_log(d, note)
        set_backup_state(lastRestore={"from": path.name, "at": now_iso(), "aside": str(aside), "safety": safety["name"]})
        return {"restored": path.name, "created": m.get("created"), "counts": m.get("counts"),
                "aside": str(aside), "safety": safety["name"]}


def resolve_backup(body):
    """A backup named from the list, or (desktop) any zip the user picked."""
    if body.get("name"):
        name = Path(body["name"]).name
        f = backup_dir() / name
        if not f.is_file() or not name.startswith((BACKUP_PREFIX, PRERESTORE_PREFIX)):
            raise ApiError(404, "Backup not found")
        return f
    if body.get("path"):
        f = Path(body["path"]).expanduser()
        if not f.is_absolute() or not f.is_file() or f.suffix.lower() != ".zip":
            raise ApiError(400, "Pick a backup .zip file.")
        return f
    raise ApiError(400, "Which backup?")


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
                body = self._body() if method in ("POST", "PUT") else \
                    {k: v[-1] for k, v in parse_qs(urlparse(self.path).query).items()}
                if parts[:1] == ["backups"]:
                    # backups and restore take the locks they need themselves, always BACKUP_LOCK before LOCK,
                    # so a restore can't get stuck behind a daily backup that's waiting for the data lock
                    return self.route(method, parts, body)
                with LOCK:
                    return self.route(method, parts, body)
            if method != "GET":
                raise ApiError(405, "Method not allowed")
            return self.static(path)
        except ApiError as ex:
            return self._send(ex.status, {"error": ex.msg})
        except BadFile as ex:
            return self._send(500, {"error": f"{ex}. Restore it from a backup (Settings → Backups) or repair the file."})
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
            maybe_auto_backup()
            return self._send(200, {"app": APP_NAME, "version": VERSION, "stages": STAGES, "priorities": PRIORITIES,
                                    "legalTypes": LEGAL_TYPES,
                                    "lockStates": LOCK_STATES, "encStates": ENC_STATES, "invKinds": INV_KINDS,
                                    "hashLen": HASH_LEN, "dataDir": str(DATA), "desktop": CONFIG_FILE is not None,
                                    "backup": backup_status(), "settingsWarning": SETTINGS_WARNING,
                                    "pdf": bool(report.find_pdf_browser())})
        if p == ["settings"]:
            if method == "GET":
                return self._send(200, load_settings())
            if method == "PUT":
                s = load_settings()
                for k in DEFAULT_SETTINGS:
                    if k in body:
                        if k == "leadNumber" and body[k] not in ("local", "agency"):
                            continue
                        if k == "backupKeep":
                            try:
                                body[k] = min(365, max(3, int(body[k])))
                            except (TypeError, ValueError):
                                continue
                        if k in ("autoBackup", "setupDone"):
                            body[k] = bool(body[k])
                        if k in LIST_SETTINGS:
                            if not isinstance(body[k], list):
                                continue
                            seen, vals = set(), []
                            for v in body[k]:
                                v = str(v).strip()
                                if v and v.lower() not in seen:
                                    seen.add(v.lower())
                                    vals.append(v)
                            body[k] = vals
                        if k == "inventory":
                            body[k] = clean_inventory(body[k])
                        if k in ("examiner", "examinerId", "unit"):
                            body[k] = str(body[k] or "").strip()
                        if k == "backupDir" and body[k]:
                            bd = Path(str(body[k])).expanduser()
                            if not bd.is_absolute():
                                raise ApiError(400, "Pick a backup folder.")
                            bd = bd.resolve()
                            if any(bd == DATA / x or (DATA / x) in bd.parents for x in DATA_PARTS):
                                raise ApiError(400, "Backups can't go inside the case folders.")
                            try:
                                bd.mkdir(parents=True, exist_ok=True)
                                (bd / ".write_test").write_text("ok")
                                (bd / ".write_test").unlink()
                            except OSError:
                                raise ApiError(400, "Can't write to that folder.")
                            body[k] = str(bd)
                        if k == "backupDir" and body[k] != s.get("backupDir"):
                            set_backup_state(lastError=None, lastErrorAt=None)  # new place: try again fresh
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
        if p == ["backups"] and method == "GET":
            return self._send(200, {"status": backup_status(), "backups": list_backups(),
                                    "lastRestore": backup_state().get("lastRestore")})
        if p == ["backups"] and method == "POST":
            return self._send(201, make_backup("manual"))
        if p == ["backups", "verify"] and method == "POST":
            r = verify_backup(resolve_backup(body))
            m = r.pop("manifest", None) or {}
            r["info"] = {k: m.get(k) for k in ("created", "version", "counts", "reason")}
            return self._send(200, r)
        if p == ["backups", "restore"] and method == "POST":
            return self._send(200, restore_backup(resolve_backup(body)))
        if p == ["backups", "open-folder"] and method == "POST":
            d = backup_dir()
            d.mkdir(parents=True, exist_ok=True)
            open_in_file_manager(d)
            return self._send(200, {"ok": True})
        if p == ["stats"] and method == "GET":
            return self._send(200, compute_stats(body.get("from") or "", body.get("to") or "", body.get("basis") or "received"))
        if p == ["stats", "export"] and method == "POST":
            st = compute_stats(body.get("from") or "", body.get("to") or "", body.get("basis") or "received")
            path = export_stats_csv(st)
            return self._send(200, {"path": str(path), "name": path.name, "opened": open_in_file_manager(path), "rows": len(st["rows"])})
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
                c = migrate_case(d, read_json(d / "case.json"), persist=(where == "active"))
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

            if action == "report" and method == "POST":
                fmt = body.get("format") if body.get("format") in ("pdf", "docx", "html") else "pdf"
                case = migrate_case(d, read_json(d / "case.json"), persist=(where == "active"))  # archived: upgraded in memory only
                out, fell_back = write_report(d, case, read_log(d), fmt,
                                              notes=body.get("notes", True) is not False, include_log=body.get("log", True) is not False)
                opened = open_in_file_manager(out) if body.get("open", True) else False
                return self._send(200, {"path": str(out), "name": out.name, "format": out.suffix[1:], "fellBack": fell_back,
                                        "opened": opened})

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
                dest = free_dest(ARCHIVE / name)
                shutil.move(str(d), str(dest))
                c["_folder"] = str(dest)
                return self._send(200, c)

            if action == "reopen" and method == "POST":
                if where != "archive":
                    raise ApiError(409, "Case is not archived")
                c = read_json(d / "case.json")
                dest = ACTIVE / c["id"]
                if dest.exists():
                    raise ApiError(409, f"Can't reopen: a folder named {c['id']} already exists in the active cases folder. "
                                        "Move or rename it first.")
                c["archivedAt"] = None
                c["updated"] = now_iso()
                write_json(d / "case.json", c)
                append_log(d, "Case reopened from archive")
                shutil.move(str(d), str(dest))
                c = migrate_case(dest, c)
                return self._send(200, c)

            if action is None and method == "DELETE":
                if where != "active":
                    raise ApiError(409, "Archived cases can't be deleted from the app.")
                append_log(d, "Case moved to trash")
                dest = free_dest(TRASH / f"{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}__{cid}")
                shutil.move(str(d), str(dest))
                return self._send(200, {"ok": True, "trash": str(dest)})

        raise ApiError(404, "Unknown endpoint")


def start_server(port=DEFAULT_PORT):
    """Bind the HTTP server (trying a few ports). Returns (server, port) or (None, None)."""
    ensure_dirs()
    maybe_auto_backup()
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
