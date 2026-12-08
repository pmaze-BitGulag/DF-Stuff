# DF Case Tracker

A local case management app for digital forensics examiners. It shows what you're working on, what's coming up, and what to do next, and keeps a separate, append-only log for every case.

- **A real Windows app.** Install it with a normal setup wizard and launch it from the Start menu. It opens in its own window. You can also run it from source in a browser on any OS.
- **Runs only on your machine.** The app's data service listens only on `127.0.0.1`, so nothing can reach it over the network, and it makes no outside connections (no CDNs, no analytics).
- **Plain files on disk.** Every case is its own folder, so your data is easy to read, back up and keep.

## Windows app (recommended)

1. Download **`DFCaseTracker-Setup-x.y.z.exe`**, either from the repo's **Releases** page or from the latest run of **Actions → "CaseTracker - Windows installer"** (under *Artifacts*).
2. Run it. If you see "Windows protected your PC", click **More info → Run anyway**. That warning appears because the installer isn't code-signed yet.
3. It installs just for you by default, so no admin rights are needed. You can choose "all users" instead. It adds a Start-menu shortcut and, if you want one, a desktop icon.

The app opens in its own window, not a browser tab. It uses Microsoft's WebView2, which is built into Windows 10 and 11.

- **Case data:** `%LOCALAPPDATA%\DF Case Tracker\data`. You can move it from **Settings → Change…**, for example to a BitLocker drive or a backed-up share. Uninstalling the app never deletes your data.
- **Log file for troubleshooting:** `%LOCALAPPDATA%\DF Case Tracker\app.log`
- Only one copy runs at a time. The local data service is locked to the app window with a random token for each launch, so other programs or users on the PC can't read your cases from it.

### Building the installer yourself
GitHub Actions builds it automatically (`.github/workflows/casetracker-windows.yml`): PyInstaller → self-test → Inno Setup installer → silent-install test → uninstall test. Pushing a tag like `casetracker-v1.2.0` also publishes a Release. To build by hand on a Windows PC:
```
pip install -r packaging/requirements-desktop.txt
python packaging/write_version_info.py
pyinstaller --noconfirm packaging/DFCaseTracker.spec
"C:\Program Files (x86)\Inno Setup 6\ISCC.exe" /DAppVersion=1.2.0 packaging\installer.iss
```

## Running from source (any OS, browser mode)

| OS | How |
|---|---|
| Windows | Double-click `Start CaseTracker (Windows).bat` |
| Mac | Double-click `Start CaseTracker (Mac).command` (the first time: right-click → Open) |
| Any | `python3 casetracker.py` |

This needs Python 3.8+. It opens at `http://127.0.0.1:8765` in your browser, and data goes in `data/` next to the script.

## What's in it

- **Dashboard**
  - The **Case Galaxy**: a 3D globe made of stars, with a spiral galaxy turning inside it. Each case is a bright star. Higher on the globe means due sooner, the red nebula cap means overdue, each wedge of longitude is an exam stage, and longer star-spikes mean higher priority. Drag to orbit and scroll to fly in and out. **Click a star** to fly to it and open a panel with deadlines, open tasks (which you can tick off right there) and devices. Press Esc to back out, and use ⛶ for full screen. Hovering a task in the Mission Queue turns the globe to that case. A **Flat** toggle switches to the 2D radar.
  - A **Focus Queue** ranks your cases by priority plus deadlines: due date, legal and warrant deadline, court date, and overdue tasks. Each case shows *why* it's ranked where it is and what its next task is. **Pin** a case to force it to the top.
  - **Coming Up** is a 30-day timeline of due dates, legal deadlines, court dates and task due dates.
  - **Next Action** and the **Mission Queue** list open tasks from every case and every device, ordered overdue → ⚡ on bench → flagged → soonest. A device task shows a chip with the item number, so you can see *which* device it's for. You can check tasks off right there.
  - **⚡ On My Bench** lists the devices you're physically working right now, across all cases, with each one's next step and progress.
  - **Workload by stage** shows how many cases are in each stage.
- **Board.** A Kanban view (Intake → Acquisition → Processing → Analysis → Reporting → Review). Drag a card to move a case to another stage.
- **Case page**
  - Local case #, outside agency and its case #, lab request #, case agent, offense and tags.
  - Legal authority type, reference and deadline.
  - Tools used: set on the case, plus the tools logged on each device, which roll up automatically.
  - **Devices.** Each device runs on its own timeline: photograph, image, verify and process it whenever you get to it. Big cases stay manageable:
    - A compact list shows each device's next step, due date, progress, priority and status. Filter by *On bench / Open work / Not started / Done*, or search by item #, model or serial.
    - Click a device to open its **own task list**, with free-form steps plus one-tap *quick-add* buttons (Photograph, Acquire / image, Verify hash…). You can edit the buttons in Settings.
    - Each device has its **own priority** (or follows the case) and an optional **due date**. A flash drive you need tomorrow can outrank a laptop you imaged weeks ago.
    - **⚡ On my bench** marks the devices you're working right now. They jump to the top of the dashboard.
    - Details: evidence item #, type, make/model, serial/IMEI, owner, lock state (BFU/AFU), acquisition type, tools, hash, notes and status. Only add the devices assigned to you.
  - **Case tasks:** a short case-level checklist (legal authority, report, peer review, delivery, evidence return), with due dates and flags. Device work lives on the devices.
  - **On Hold** toggle with a reason, such as waiting on a warrant, a passcode or the DA.
  - **Case Log:** an append-only, timestamped log. Every change is recorded automatically (stage moves, priority changes, devices added, tasks completed and so on), and you can add your own entries. Entries can't be edited or deleted. To fix one, add a correction entry.
- **Close & archive.** The whole case folder moves to `data/archive/`, and a printable `case_summary.html` is written inside it. Archived cases are read-only and searchable, and you can reopen them.
- **Global search** (press `/`) covers active and archived cases: case numbers, agents, serials/IMEIs, hashes, tools, tags and task text.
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
