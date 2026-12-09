"""Fills a running Case Tracker (script mode) with FICTIONAL demo cases. Used by CI screenshots.
Usage: python packaging/demo_seed.py http://127.0.0.1:8765/"""
import datetime
import hashlib
import json
import random
import sys
import urllib.request

B = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/").rstrip("/") + "/api/"


def call(m, u, b=None):
    r = urllib.request.Request(B + u, method=m, data=json.dumps(b).encode() if b is not None else None,
                               headers={"Content-Type": "application/json", "X-CaseTracker": "1"})
    return json.load(urllib.request.urlopen(r))


d = lambda n: (datetime.date.today() + datetime.timedelta(days=n)).isoformat()
at = lambda n, h=10: datetime.datetime.combine(datetime.date.today() + datetime.timedelta(days=n), datetime.time(h, 15)).strftime("%Y-%m-%dT%H:%M")
fake = lambda seed, algo: hashlib.new({"MD5": "md5", "SHA-1": "sha1", "SHA-256": "sha256"}[algo], seed.encode()).hexdigest()

# a lab inventory with versions / firmware, the way an examiner would fill it in
VER = {"Cellebrite UFED": "7.69", "Cellebrite Physical Analyzer": "7.69.1", "GrayKey": "3.2.1", "Magnet AXIOM": "8.4.1",
       "FTK Imager": "4.7.1", "Passware Kit": "2024.2", "X-Ways Forensics": "21.2", "Griffeye Analyze DI": "24.1",
       "Tableau T35u": "FW 2.0.7", "Tableau T8u": "FW 1.4.0", "Tableau TX1": "FW 22.1"}
st = call("GET", "settings")
inv = st["inventory"]
for i in inv:
    i["version"] = VER.get(i["name"], i.get("version", ""))
call("PUT", "settings", {"examiner": "Det. Examiner", "examinerId": "1042", "unit": "Digital Forensics Unit", "setupDone": True,
                         "inventory": inv, "jurisdictions": ["Riverside County", "City of Lakeview", "State (multi-county)"]})
T_ = {i["name"]: {"name": i["name"], "maker": i.get("maker", ""), "version": i["version"], "kind": i["kind"]} for i in inv}

ids = iter(range(10000))
nid = lambda p: f"{p}{next(ids)}"


def M(stage, n, **kw): return {"id": nid("m"), "stage": stage, "at": at(n), **kw}
def T(text, due="", flag=False): return {"id": nid("t"), "text": text, "done": False, "due": due, "flag": flag}


def IMG(n, day, tool, method, fmt, size, unit="GB", source="device", wb=None, algos=("MD5", "SHA-1"), file="", note="", seed=""):
    return {"id": nid("i"), "n": n, "source": source, "method": method, "format": fmt, "tool": T_[tool],
            "writeBlocker": T_[wb] if wb else None, "hashes": [{"algo": a, "value": fake(seed + str(n) + a, a)} for a in algos],
            "verified": True, "file": file, "size": size, "sizeUnit": unit, "at": at(day), "note": note}


STEPS = ["intake", "acquisition", "processing", "analysis", "reporting", "return"]


def dev(i, item, ty, mm, stage="intake", **kw):
    """device at `stage` with plausible images + milestones for every stage it has already passed"""
    ms, imgs = [], []
    k = STEPS.index(stage) if stage in STEPS else 6
    mobile = "Phone" in ty or ty == "Tablet"
    day = -k * 3
    for s in STEPS[:k]:
        x = {}
        if s == "acquisition":
            if mobile:
                im = IMG(1, day, "GrayKey" if ty == "Tablet" else "Cellebrite UFED", "Full File System", "ZIP (full file system)",
                         round(random.uniform(40, 220), 1), algos=("SHA-256",), seed=f"{mm}{i}")
            else:
                im = IMG(1, day, "FTK Imager", "Physical", "E01", round(random.uniform(30, 900), 1), wb="Tableau T35u", seed=f"{mm}{i}")
            imgs.append(im)
            x = {"images": [im["id"]]}
        elif s in ("processing", "analysis"):
            x = {"tools": [T_["Magnet AXIOM" if s == "processing" else "Cellebrite Physical Analyzer" if mobile else "X-Ways Forensics"]]}
        elif s == "reporting":
            x = {"to": "Det. A. Shah"}
        elif s == "return":
            x = {"method": "booked", "to": "Property locker 14"}
        ms.append(M(s, day, **x))
        day += 2
    return {"id": f"d{i}", "item": str(item), "type": ty, "makeModel": mm, "stage": stage, "milestones": ms, "images": imgs,
            "access": "", "accessNote": "", **kw}


random.seed(7)
kinds = [("Mobile Phone", "Apple iPhone 13"), ("Mobile Phone", "Samsung Galaxy A54"), ("Laptop", "Lenovo ThinkPad T14"),
         ("USB Flash Drive", "Kingston 32GB"), ("External HDD/SSD", "WD My Passport 2TB"), ("SD / Memory Card", "SanDisk Ultra 128GB"),
         ("Tablet", "iPad Air"), ("Desktop", "Custom tower")]
# the prosecutor wants 5 of 23 items examined; the rest are held
BIG = []
plan = {1: ("processing", dict(priority="high", bench=True, due=d(2))), 4: ("acquisition", dict(bench=True)), 5: ("analysis", dict(due=d(6))),
        9: ("intake", dict(priority="high", due=d(-1))), 12: ("released", {})}
for i in range(1, 24):
    ty, mm = kinds[(i - 1) % len(kinds)]
    if i in plan:
        stg, kw = plan[i]
        BIG.append(dev(i, i, ty, mm, stg, **kw))
    else:
        BIG.append(dev(i, i, ty, mm, "intake", notRequested=True))
BIG[3].setdefault("tasks", []).append(T("Get passcode from Det. Shah", due=d(0), flag=True))

# Item 2 of the first case: a BitLocker laptop imaged with Passware to a raw DD (kept as the base),
# then FTK Imager made a working E01 from the DD
lap = dev(2, 2, "Laptop", "Dell XPS 13", "processing", serial="CN-0X9H3K", priority="high", due=d(3), encryption="Encrypted",
          encType="BitLocker", access="Recovery key / key file located", accessNote="Recovery key from suspect's Microsoft account (warrant return)")
base = IMG(1, -10, "Passware Kit", "Physical (decrypted)", "Raw / DD", 476.9, file="26-004512_Item2.dd", wb="Tableau T35u",
           note="Base image. Kept on evidence NAS, not worked from.", seed="xps-base")
work = IMG(2, -9, "FTK Imager", "Image conversion", "E01", 401.2, source=base["id"], file="26-004512_Item2.E01",
           note="Working copy for AXIOM. Source hashes matched the DD.", seed="xps-work")
lap["images"] = [base, work]
lap["milestones"][1]["images"] = [base["id"], work["id"]]

phone = dev(1, 1, "Mobile Phone", "Apple iPhone 15 Pro", "analysis", serial="IMEI 356789104455621", lockState="Locked - AFU",
            access="Passcode brute-forced", accessNote="GrayKey AFU, 6-digit passcode, 2 days", bench=True, due=d(-1),
            tasks=[T("Chat logs 9/1–10/15 for detention hearing", due=d(-1), flag=True)])
phone["images"][0]["tool"] = T_["GrayKey"]

cases = [
    dict(title="Doe – Child Exploitation", localCaseNo="26-004512", agency="State Police", agencyCaseNo="SP-26-11873", caseAgent="Tpr. R. Alvarez",
         offense="Child exploitation / CSAM", jurisdiction="Riverside County", suspects=["John Doe"], priority="critical", dueDate=d(2),
         legalAuthority="Search Warrant", authorityRef="SW-2026-3391", tags=["ICAC"],
         devices=[phone, lap, dev(3, 3, "USB Flash Drive", "SanDisk 64GB", "acquisition", priority="low")]),
    dict(title="Rivera – Multi-device fraud ring", localCaseNo="26-005120", agency="State Police", agencyCaseNo="SP-26-12240", caseAgent="Det. A. Shah",
         offense="Fraud / financial crime", jurisdiction="State (multi-county)", suspects=["M. Rivera", "T. Rivera", "K. Holt"], priority="medium",
         dueDate=d(40), legalAuthority="Search Warrant", authorityRef="SW-2026-3710", devices=BIG),
    dict(title="Smith Homicide", localCaseNo="26-003980", agency="County Sheriff", agencyCaseNo="CSO-26-0442", caseAgent="Det. K. Moore",
         offense="Homicide / death investigation", jurisdiction="Riverside County", priority="high", dueDate=d(5), courtDate=d(12),
         legalAuthority="Search Warrant",
         devices=[dev(1, "4A", "Mobile Phone", "Samsung Galaxy S24", "reporting", lockState="Locked - BFU", access="Passcode / password provided",
                      accessNote="Pattern lock from family")]),
    dict(title="Garcia Narcotics", localCaseNo="26-004701", agency="DEA", agencyCaseNo="GD-26-0091", caseAgent="SA T. Nguyen", offense="Narcotics",
         jurisdiction="City of Lakeview", suspects=["R. Garcia"], priority="medium", dueDate=d(18), legalAuthority="Search Warrant",
         devices=[dev(1, 1, "Mobile Phone", "Motorola Moto G", lockState="Locked - BFU"),
                  dev(2, 2, "Mobile Phone", "iPhone 12", "acquisition", lockState="Locked - BFU",
                      tasks=[T("Brute force running on GrayKey – check daily", flag=True)])]),
    dict(title="Burglary series – shop DVR", localCaseNo="26-004890", agency="City PD", agencyCaseNo="CPD-26-55021", caseAgent="Det. J. Park",
         offense="Burglary / theft", jurisdiction="City of Lakeview", priority="low", dueDate=d(30)),
    dict(title="Embezzlement – Acme Corp", localCaseNo="26-003355", agency="", caseAgent="Det. L. Brooks", offense="Fraud / financial crime",
         priority="medium", dueDate=d(-3), onHold=True, holdReason="Waiting on 2nd warrant for cloud accounts",
         devices=[dev(1, 1, "Desktop", "HP EliteDesk", "processing")]),
    dict(title="Missing person – Lee", localCaseNo="26-004950", agency="County Sheriff", agencyCaseNo="CSO-26-0510", caseAgent="Sgt. M. Diaz",
         offense="Missing person", jurisdiction="Riverside County", priority="high", dueDate=d(9),
         devices=[dev(1, 1, "Cloud Account", "Google account return", "intake", due=d(0))]),
    dict(title="Old closed case", localCaseNo="26-001010", agency="City PD", agencyCaseNo="CPD-26-1000", offense="Burglary / theft",
         jurisdiction="City of Lakeview", priority="low", devices=[dev(1, 1, "Mobile Phone", "iPhone 8", "released")]),
]
out = []
for c in cases:
    r = call("POST", "cases", c)
    out.append(r["id"])
call("POST", f"cases/{out[0]}/log", {"text": "Spoke with Tpr. Alvarez – priority is chat logs w/ minor between 9/1 and 10/15. Report needed for detention hearing."})
call("POST", f"cases/{out[-1]}/archive", {"disposition": "Report delivered; evidence returned to property"})
print(out)
