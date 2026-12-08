# DF Case Tracker

A local case management app for digital forensics examiners. It shows what you're working on, what's coming up, and what to do next, and keeps a separate, append-only log for every case.

- **Runs only on your machine.** It starts a small web server bound to `127.0.0.1` and opens in your browser. Nothing can reach it over the network, and it makes no outside connections (no CDNs, no analytics).
- **No installs beyond Python 3.** It uses only the Python standard library.
- **Plain files on disk.** Every case is its own folder, so your data is easy to read, back up and keep.

## Starting it

| OS | How |
|---|---|
| **Windows** | Double-click `Start CaseTracker (Windows).bat` |
| **Mac** | Double-click `Start CaseTracker (Mac).command`. The first time, right-click it and choose **Open** to get past Gatekeeper. |
| Any | `python3 casetracker.py` |

A terminal window opens and your browser goes to `http://127.0.0.1:8765`. Keep that window open while you work, and close it (or press Ctrl+C) to quit.

You need **Python 3.8 or newer**. Macs with the Xcode command line tools already have it. On Windows, install it from python.org and tick "Add python.exe to PATH".

## What's in it

- **Dashboard**
  - A **Focus Queue** ranks your cases by priority plus deadlines: due date, legal and warrant deadline, court date, and overdue tasks. Each case shows *why* it's ranked where it is and what its next task is. **Pin** a case to force it to the top.
  - **Coming Up** is a 30-day timeline of due dates, legal deadlines, court dates and task due dates.
  - **Open Tasks** lists the open tasks from every case, and you can check them off right there.
  - **Workload by stage** shows how many cases are in each stage.
- **Board.** A Kanban view (Intake → Acquisition → Processing → Analysis → Reporting → Review). Drag a card to move a case to another stage.
- **Case page**
  - Local case #, outside agency and its case #, lab request #, case agent, offense and tags.
  - Legal authority type, reference and deadline.
  - Tools used: set on the case, plus the tools logged on each device, which roll up automatically.
  - **Devices:** evidence item #, type, make/model, serial/IMEI, owner, lock state (BFU/AFU), acquisition type, tools, hash, notes and status pipeline.
  - **Tasks:** due dates, flags, and a one-click *standard checklist* that you can edit in Settings.
  - **On Hold** toggle with a reason, such as waiting on a warrant, a passcode or the DA.
  - **Case Log:** an append-only, timestamped log. Every change is recorded automatically (stage moves, priority changes, devices added, tasks completed and so on), and you can add your own entries. Entries can't be edited or deleted. To fix one, add a correction entry.
- **Close & archive.** The whole case folder moves to `data/archive/`, and a printable `case_summary.html` is written inside it. Archived cases are read-only and searchable, and you can reopen them.
- **Global search** (press `/`) covers active and archived cases: case numbers, agents, serials/IMEIs, hashes, tools and tags.
- Dark and light themes. Keyboard shortcuts: `N` new case, `/` search, `Esc` close a dialog, `Ctrl+Enter` save a log entry.

## Where your data lives

```
data/
  settings.json
  active/<case-id>/        case.json, log.jsonl, files/   (drop reports/screenshots in files/)
  archive/<closed-date>_<case-no>__<case-id>/   same, plus case_summary.html
  trash/                   "deleted" cases end up here; nothing is hard-deleted
```

To keep the data somewhere else, such as an encrypted volume or a network share you back up, set the `CASETRACKER_DATA` environment variable to that folder before you start the app. To use a different port, set `CASETRACKER_PORT`.

> `data/` is git-ignored so case data never gets committed.
