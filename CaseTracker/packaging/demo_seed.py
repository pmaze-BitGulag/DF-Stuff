"""Fills a running Case Tracker (script mode) with FICTIONAL demo cases. Used by CI screenshots.
Usage: python packaging/demo_seed.py http://127.0.0.1:8765/"""
import json, urllib.request, datetime, random
import sys
B=(sys.argv[1] if len(sys.argv)>1 else "http://127.0.0.1:8765/").rstrip("/")+"/api/"
def call(m,u,b=None):
    r=urllib.request.Request(B+u,method=m,data=json.dumps(b).encode() if b is not None else None,headers={"Content-Type":"application/json","X-CaseTracker":"1"})
    return json.load(urllib.request.urlopen(r))
d=lambda n:(datetime.date.today()+datetime.timedelta(days=n)).isoformat()
call("PUT","settings",{"examiner":"Det. Examiner","unit":"Digital Forensics Unit"})
tid=iter(range(1000))
def T(text,done=False,due="",flag=False): return {"id":f"t{next(tid)}","text":text,"done":done,"due":due,"flag":flag}

random.seed(7)
P=["Photograph","Acquire / image","Verify hash","Process","Analyze"]
kinds=[("Mobile Phone","Apple iPhone 13"),("Mobile Phone","Samsung Galaxy A54"),("Laptop","Lenovo ThinkPad T14"),("USB Flash Drive","Kingston 32GB"),("External HDD","WD My Passport 2TB"),("SD Card","SanDisk Ultra 128GB"),("Tablet","iPad Air"),("Desktop","Custom tower")]
BIG=[]
for i in range(24):
    ty,mm=kinds[i%len(kinds)]; n=random.choice([0,0,1,2,3,3,4,5])
    st=["received","received","acquired","acquired","processing","analyzed"][min(n,5)] if n else "received"
    ts=[T(x,True) for x in P[:n]]+([T(P[n],due=d(random.choice([-2,1,3,7,14])) if random.random()<.4 else "")] if n<5 else [])
    dv=dict(id=f"d{i+1}",item=str(i+1),type=ty,makeModel=mm,status=st,tasks=ts if (n or i%3==0) else [])
    if i in (4,11): dv["priority"]="high"; dv["due"]=d(3 if i==4 else -1)
    if i in (4,): dv["bench"]=True
    if i in (17,20): dv["priority"]="low"
    BIG.append(dv)
cases=[
 dict(title="Doe – Child Exploitation",localCaseNo="26-004512",agency="State Police",agencyCaseNo="SP-26-11873",caseAgent="Tpr. R. Alvarez",offense="CSAM",priority="critical",stage="analysis",dueDate=d(2),legalAuthority="Search Warrant",authorityRef="SW-2026-3391",authorityExpires=d(1),tools=["Griffeye Analyze DI"],tags=["ICAC"],
   devices=[dict(id="d1",item="1",type="Mobile Phone",makeModel="Apple iPhone 15 Pro",serial="IMEI 356789104455621",status="analyzed",lockState="Locked - AFU",acquisition="Full File System",tools=["GrayKey","Cellebrite Physical Analyzer"],hash="SHA256 9f2c…a41b",
              tasks=[T("Photograph",True),T("Acquire / image",True),T("Verify hash",True),T("Chat logs 9/1–10/15 for detention hearing",due=d(-1),flag=True)],bench=True),
            dict(id="d2",item="2",type="Laptop",makeModel="Dell XPS 13",serial="CN-0X9H3K",status="processing",acquisition="E01 Image",tools=["FTK Imager","Magnet AXIOM"],priority="high",due=d(6),
              tasks=[T("Photograph",True),T("Acquire / image",True),T("Verify hash",True),T("Process in AXIOM",due=d(1))]),
            dict(id="d3",item="3",type="USB Flash Drive",makeModel="SanDisk 64GB",status="acquired",acquisition="E01 Image",tools=["FTK Imager"],priority="low",
              tasks=[T("Photograph",True),T("Acquire / image",True),T("Verify hash")])],
   tasks=[T("Verify legal authority & scope",True),T("Tag CSAM series in Griffeye",due=d(-1),flag=True),T("Draft report",due=d(2))]),
 dict(title="Rivera – Multi-device fraud ring",localCaseNo="26-005120",agency="State Police",agencyCaseNo="SP-26-12240",caseAgent="Det. A. Shah",offense="Fraud",priority="medium",stage="acquisition",dueDate=d(40),legalAuthority="Search Warrant",authorityRef="SW-2026-3710",
   devices=BIG,
   tasks=[T("Verify legal authority & scope",True),T("Draft report")]),
 dict(title="Smith Homicide",localCaseNo="26-003980",agency="County Sheriff",agencyCaseNo="CSO-26-0442",caseAgent="Det. K. Moore",offense="Homicide",priority="high",stage="reporting",dueDate=d(5),courtDate=d(12),legalAuthority="Search Warrant",
   devices=[dict(id="d1",item="4A",type="Mobile Phone",makeModel="Samsung Galaxy S24",status="analyzed",acquisition="Full File System",tools=["Cellebrite Premium"])],
   tasks=[T("Location timeline 10/12–10/14",True),T("Draft report",due=d(3)),T("Peer / technical review",due=d(5))]),
 dict(title="Garcia Narcotics",localCaseNo="26-004701",agency="DEA",agencyCaseNo="GD-26-0091",caseAgent="SA T. Nguyen",offense="Drug Trafficking",priority="medium",stage="acquisition",dueDate=d(18),legalAuthority="Search Warrant",authorityExpires=d(6),
   devices=[dict(id="d1",item="1",type="Mobile Phone",makeModel="Motorola Moto G",status="received",lockState="Locked - BFU"),dict(id="d2",item="2",type="Mobile Phone",makeModel="iPhone 12",status="unable",lockState="Locked - BFU",notes="Passcode brute force running on GrayKey")],
   tasks=[T("Acquire / image all devices",due=d(5)),T("Photograph & document evidence",True)]),
 dict(title="Burglary series – shop DVR",localCaseNo="26-004890",agency="City PD",agencyCaseNo="CPD-26-55021",caseAgent="Det. J. Park",offense="Burglary",priority="low",stage="intake",dueDate=d(30),tasks=[T("Pick up DVR from property")]),
 dict(title="Embezzlement – Acme Corp",localCaseNo="26-003355",agency="",caseAgent="Det. L. Brooks",offense="Fraud",priority="medium",stage="processing",dueDate=d(-3),onHold=True,holdReason="Waiting on 2nd warrant for cloud accounts",
   devices=[dict(id="d1",item="1",type="Desktop",makeModel="HP EliteDesk",status="acquired",acquisition="E01 Image",tools=["X-Ways Forensics"])]),
 dict(title="Missing person – Lee",localCaseNo="26-004950",agency="County Sheriff",agencyCaseNo="CSO-26-0510",caseAgent="Sgt. M. Diaz",offense="Missing Person",priority="high",stage="processing",dueDate=d(9),tasks=[T("Pull Google account return",due=d(0),flag=True)]),
 dict(title="Old closed case",localCaseNo="26-001010",agency="City PD",agencyCaseNo="CPD-26-1000",offense="Theft",priority="low",stage="review"),
]
ids=[]
for c in cases:
    r=call("POST","cases",c); ids.append(r["id"])
call("POST",f"cases/{ids[0]}/log",{"text":"Spoke with Tpr. Alvarez – priority is chat logs w/ minor between 9/1 and 10/15. Report needed for detention hearing."})
call("PUT",f"cases/{ids[0]}",{"stage":"analysis","notes":"Keywords: ..."})
call("POST",f"cases/{ids[-1]}/archive",{"disposition":"Report delivered; evidence returned to property"})
print(ids)
