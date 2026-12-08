"""Fills a running Case Tracker (script mode) with FICTIONAL demo cases. Used by CI screenshots.
Usage: python packaging/demo_seed.py http://127.0.0.1:8765/"""
import json, urllib.request, datetime, random
import sys
B=(sys.argv[1] if len(sys.argv)>1 else "http://127.0.0.1:8765/").rstrip("/")+"/api/"
def call(m,u,b=None):
    r=urllib.request.Request(B+u,method=m,data=json.dumps(b).encode() if b is not None else None,headers={"Content-Type":"application/json","X-CaseTracker":"1"})
    return json.load(urllib.request.urlopen(r))
d=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
at=lambda n,h=10:(datetime.datetime.combine(datetime.date.today()+datetime.timedelta(days=n),datetime.time(h,15))).strftime("%Y-%m-%dT%H:%M")
call("PUT","settings",{"examiner":"Det. Examiner","unit":"Digital Forensics Unit"})
ids=iter(range(10000))
def M(stage,n,**kw): return {"id":f"m{next(ids)}","stage":stage,"at":at(n),**kw}
def T(text,due="",flag=False): return {"id":f"t{next(ids)}","text":text,"done":False,"due":due,"flag":flag}
STEPS=["intake","acquisition","processing","analysis","reporting","return"]
def dev(i,item,ty,mm,stage="intake",**kw):
    """device at `stage` with plausible milestones for every stage it has already passed"""
    ms=[]; k=STEPS.index(stage) if stage in STEPS else 6
    tool={"Mobile Phone":"Cellebrite UFED","Tablet":"GrayKey"}.get(ty,"FTK Imager")
    day=-k*3
    for s in STEPS[:k]:
        x={"acquisition":dict(tool=tool,acq="Full File System" if "Phone" in ty or ty=="Tablet" else "E01 Image"),
           "processing":dict(tool="Magnet AXIOM"),"reporting":dict(to="Det. A. Shah"),
           "return":dict(method="booked",to="Property locker 14")}.get(s,{})
        ms.append(M(s,day,**x)); day+=2
    return {"id":f"d{i}","item":str(item),"type":ty,"makeModel":mm,"stage":stage,"milestones":ms,"tools":sorted({m["tool"] for m in ms if m.get("tool")}),**kw}

random.seed(7)
kinds=[("Mobile Phone","Apple iPhone 13"),("Mobile Phone","Samsung Galaxy A54"),("Laptop","Lenovo ThinkPad T14"),("USB Flash Drive","Kingston 32GB"),("External HDD/SSD","WD My Passport 2TB"),("SD / Memory Card","SanDisk Ultra 128GB"),("Tablet","iPad Air"),("Desktop","Custom tower")]
# the prosecutor wants 5 of 23 items examined; the rest are held
BIG=[]
plan={1:("processing",dict(priority="high",bench=True,due=d(2))),4:("acquisition",dict(bench=True)),5:("analysis",dict(due=d(6))),9:("intake",dict(priority="high",due=d(-1))),12:("released",{})}
for i in range(1,24):
    ty,mm=kinds[(i-1)%len(kinds)]
    if i in plan:
        st,kw=plan[i]; BIG.append(dev(i,i,ty,mm,st,**kw))
    else:
        BIG.append(dev(i,i,ty,mm,"intake",notRequested=True))
BIG[3].setdefault("tasks",[]).append(T("Get passcode from Det. Shah",due=d(0),flag=True))

cases=[
 dict(title="Doe – Child Exploitation",localCaseNo="26-004512",agency="State Police",agencyCaseNo="SP-26-11873",caseAgent="Tpr. R. Alvarez",offense="CSAM",priority="critical",dueDate=d(2),legalAuthority="Search Warrant",authorityRef="SW-2026-3391",tools=["Griffeye Analyze DI"],tags=["ICAC"],
   devices=[dev(1,1,"Mobile Phone","Apple iPhone 15 Pro","analysis",serial="IMEI 356789104455621",lockState="Locked - AFU",hash="SHA256 9f2c…a41b",bench=True,due=d(-1),
               tasks=[T("Chat logs 9/1–10/15 for detention hearing",due=d(-1),flag=True)]),
            dev(2,2,"Laptop","Dell XPS 13","processing",serial="CN-0X9H3K",priority="high",due=d(3)),
            dev(3,3,"USB Flash Drive","SanDisk 64GB","acquisition",priority="low")]),
 dict(title="Rivera – Multi-device fraud ring",localCaseNo="26-005120",agency="State Police",agencyCaseNo="SP-26-12240",caseAgent="Det. A. Shah",offense="Fraud",priority="medium",dueDate=d(40),legalAuthority="Search Warrant",authorityRef="SW-2026-3710",
   devices=BIG),
 dict(title="Smith Homicide",localCaseNo="26-003980",agency="County Sheriff",agencyCaseNo="CSO-26-0442",caseAgent="Det. K. Moore",offense="Homicide",priority="high",dueDate=d(5),courtDate=d(12),legalAuthority="Search Warrant",
   devices=[dev(1,"4A","Mobile Phone","Samsung Galaxy S24","reporting")]),
 dict(title="Garcia Narcotics",localCaseNo="26-004701",agency="DEA",agencyCaseNo="GD-26-0091",caseAgent="SA T. Nguyen",offense="Drug Trafficking",priority="medium",dueDate=d(18),legalAuthority="Search Warrant",
   devices=[dev(1,1,"Mobile Phone","Motorola Moto G",lockState="Locked - BFU"),
            dev(2,2,"Mobile Phone","iPhone 12","acquisition",lockState="Locked - BFU",tasks=[T("Brute force running on GrayKey – check daily",flag=True)])]),
 dict(title="Burglary series – shop DVR",localCaseNo="26-004890",agency="City PD",agencyCaseNo="CPD-26-55021",caseAgent="Det. J. Park",offense="Burglary",priority="low",dueDate=d(30)),
 dict(title="Embezzlement – Acme Corp",localCaseNo="26-003355",agency="",caseAgent="Det. L. Brooks",offense="Fraud",priority="medium",dueDate=d(-3),onHold=True,holdReason="Waiting on 2nd warrant for cloud accounts",
   devices=[dev(1,1,"Desktop","HP EliteDesk","processing")]),
 dict(title="Missing person – Lee",localCaseNo="26-004950",agency="County Sheriff",agencyCaseNo="CSO-26-0510",caseAgent="Sgt. M. Diaz",offense="Missing Person",priority="high",dueDate=d(9),
   devices=[dev(1,1,"Cloud Account","Google account return","intake",due=d(0))]),
 dict(title="Old closed case",localCaseNo="26-001010",agency="City PD",agencyCaseNo="CPD-26-1000",offense="Theft",priority="low",
   devices=[dev(1,1,"Mobile Phone","iPhone 8","released")]),
]
out=[]
for c in cases:
    r=call("POST","cases",c); out.append(r["id"])
call("POST",f"cases/{out[0]}/log",{"text":"Spoke with Tpr. Alvarez – priority is chat logs w/ minor between 9/1 and 10/15. Report needed for detention hearing."})
call("POST",f"cases/{out[-1]}/archive",{"disposition":"Report delivered; evidence returned to property"})
print(out)
