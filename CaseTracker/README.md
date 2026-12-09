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

Work is tracked **per device**. A case is just the folder its devices live in: you might take in 23 items, examine the 5 the prosecutor needs, and leave the rest alone. Each device moves through its own stages, on its own timeline:

**Intake → Acquisition → Processing → Analysis → Reporting → Return / Release → Released**

Finishing a stage is one button (*Start work*, *Mark imaged*, *Mark processed*, *Mark analyzed*, *Data provided*, *Returned / booked*). It asks for the date/time plus the detail that matters for that step: the image details when imaged, the tools when processed or analyzed, who got the data, and who the device went back to (or that it was booked into property). Then it writes **one plain line to the case log**, e.g. `Item 4 – Mobile Phone – iPhone 14: imaged — Image 1: GrayKey 3.2.1 (Magnet Forensics), Full File System, ZIP, 128 GB, SHA-256 9f2c…, verified [2026-12-08 14:05]`.

### Images, hashes and corrections (1.6)

- **Every image is its own record:** what it was made from (the device, or an earlier image), the tool or imager with its version, the write blocker, the method, format, file name, size, and **as many hashes as you need**, each with its algorithm (MD5, SHA-1, SHA-256, SHA-512, or any you add). MD5/SHA-1/SHA-256/SHA-512 values are checked for the right length, so a pasted typo is caught.
- **Image chains.** Example: a Passware raw DD kept as the base image, then an FTK Imager E01 working copy made *from the DD*. The device panel shows the chain, with the working copy indented under its base.
- **Fix things later without moving the device.** Click any image to correct it, or the ✎ next to any history entry to fix its date, tools or note. You can also remove an entry made by mistake. The device stays in its current stage, and the case log records the correction with the **old and new values**.
- **How access was gained.** Locked phones and encrypted media get an *Access* field (passcode provided, brute-forced, recovery key located, BFU only, not gained…) plus a detail line. The list is editable in Settings.

### Case reference (PDF / Word)

**Case reference** on the case page builds a clean, device-by-device record to keep beside you while you write the report. It's saved in the case folder and opened for you. It includes:

- case info, suspects and jurisdiction
- a device summary
- every tool used, with version and maker
- for each device: its details, how access was gained, every image (source, tool, write blocker, format, size, file, hashes, verified) and its exam history

Choose **PDF** or **Word (.docx)**. Tick boxes decide whether your working notes (on by default) and the case log are included. PDF uses Microsoft Edge, which Windows already has. If it can't be found, a printable page opens instead.

### Stats

The **Stats** page counts cases received (or closed) in a date range, with quick picks for this or last month and this or last year. It shows:

- cases, devices examined vs. held, and locked / encrypted devices
- the total data volume imaged (base images only, so a working copy isn't counted twice)
- breakdowns by device type, offense, jurisdiction and how access was gained

**Export spreadsheet (CSV)** writes one row per device, plus the summary, to `data/exports/` and opens it in Excel.

- **Dashboard**
  - **Next action** and **Up Next**: every device you're working, each with its next step and a ✓ button, ordered overdue → ⚡ on bench → soonest due.
  - **⚡ On My Bench**: the devices you're physically working right now, across all cases.
  - The **Case Galaxy**: a 3D globe made of stars, with a spiral galaxy turning inside it. Each case is a star. Higher means due sooner, the red cap means overdue, and longer spikes mean higher priority. Drag to orbit, scroll to fly, and click a star to fly in and see that case's devices and their next steps. A **Flat** toggle switches to a 2D radar.
  - The **Focus Queue** ranks your cases by priority and deadlines (due date, court date, overdue devices). **Pin** a case to force it to the top.
  - The **Device Pipeline** shows how many devices sit in each stage, and the **Deadline Runway** gives a 3-week timeline.
- **Board.** Columns are the stages, and the cards are *devices*, grouped under their case number. Drag a device to the next column (or press ✓) to log that step.
- **Case page**
  - A compact header shows the case #, its status (*Not started → In progress → Complete*, worked out from the devices) and a **stage strip** showing how many devices are in each stage. Click a stage to filter the list.
  - **Devices** (the main tab): one row per device with its stage, next step, due date, priority and a ✓ button. Click a row for the device's **history** (every milestone with date and time), optional **notes & to-dos** (e.g. "get passcode from detective"), its own priority and due date, and its details. Every device has an **Encryption** field (not encrypted, encrypted with or without the key, partially encrypted) plus the encryption type or software (BitLocker, VeraCrypt, FileVault…; the suggestion list is editable in Settings). Encrypted devices show a 🔒. Phone-style lock states (BFU/AFU) only appear for phones and tablets. Devices you hold but aren't examining can be marked **Not requested for exam**: they stay listed but stay off your queues until you request them. *Save & add another* makes logging a stack of items quick.
  - **Case details:** local case #, outside agency and case #, lab request #, case agent, offense (from your list), jurisdiction, suspect(s), tags, legal authority type and warrant #, tools (rolled up from the devices, with versions), and working notes.
  - **Working notes vs. the case log.** These are kept deliberately separate and look different in the app:
    - **Working notes** (dashed amber card, labelled *Scratchpad · not in the case log*): your scratchpad. You can edit or erase them at any time, they aren't timestamped, and they aren't part of the record. *Add to log…* copies the selected text (or all of it) into a permanent log entry after you confirm.
    - **Case log** (labelled *Permanent*): It holds milestones, devices added or removed, detail edits, hold and archive, plus your own entries. Day-to-day clicks (bench, priority, to-dos) aren't logged.
  - **On Hold** toggle with a reason (waiting on a warrant, passcode, the DA…).
- **Settings**
  - **This installation:** your name, ID / badge # and unit. These are stamped on every log entry and printed on case references. The first launch asks for them.
  - **Lab inventory:** software, write blockers and hardware imagers, each with a **name, version / firmware and manufacturer / author**. These feed the pick lists. Each record keeps a copy of the tool exactly as it was that day, so updating a version later never changes an old case. **Retire** takes a tool off the pick lists without touching the records that used it. A tool typed in as *Other* while you work can be added to the inventory at the same time.
  - **Pick lists** you can edit: hash algorithms, acquisition methods, image formats, access methods, offense categories, jurisdictions, device types, encryption types and agencies.
  - Everything in Settings saves as you go.
- **Close & archive.** The whole case folder moves to `data/archive/`, and a printable `case_summary.html` is written inside it. Archived cases are read-only and searchable, and you can reopen them.
- **Global search** (press `/`) covers active and archived cases: case numbers, agents, suspects, jurisdiction, serials/IMEIs, image hashes and file names, tools, tags and to-dos.
- **Backups, built in.** See [Backups](#backups) below.
- **Saves are confirmed.** If a save fails (a disk error, the data folder going missing), you get a *Not saved* message and the dialog stays open with what you typed. A success message only appears after the record is actually written.
- Dark theme. Keyboard shortcuts: `N` new case, `/` search, `Esc` close a dialog, `Ctrl+Enter` save a log entry.

## Where your data lives

```
data/
  settings.json
  active/<case-id>/        case.json, log.jsonl, files/, Case reference - <case #> - <date>.pdf/.docx
  archive/<closed-date>_<case-no>__<case-id>/   same, plus case_summary.html
  exports/                 Stats spreadsheets (CSV)
  trash/                   "deleted" cases end up here; nothing is hard-deleted
  backups/                 daily checksummed zip backups (the location can be changed)
```

To keep the data somewhere else, such as an encrypted volume or a network share you back up, set the `CASETRACKER_DATA` environment variable to that folder before you start the app. To use a different port, set `CASETRACKER_PORT`.

> `data/` is git-ignored so case data never gets committed.

## Backups

**Settings → Backups** handles this. You don't need to copy folders by hand.

- **What's in a backup:** one zip (`DFCaseTracker-backup-YYYYMMDD-HHMMSS.zip`) of every active, archived and trashed case plus your settings. A `manifest.json` inside records the app version, the time, case counts and a **SHA-256 for every file**. Each backup is read back and checked against those hashes right after it's written.
- **When it runs:** automatically **once a day** while the app is in use (you can turn this off), or whenever you press **Back up now**.
- **How many are kept:** the last 30 (choose 7–90). Older ones are removed. *Before restore* safety copies are never removed automatically.
- **Where they go:** `data/backups/` by default. **Choose another drive or a network share with *Change…***. The app warns you while backups sit on the same drive as the case data, because one disk failure would take out both.
- **Problems are shown on screen:**
  - the sidebar always shows when the last backup ran
  - the dashboard shows a banner if the last backup failed, or none has run in over 2 days
- **Verify** re-checks any backup's hashes.
- **Restore** (from the list, or *Restore from file…* for a zip you copied elsewhere):
  1. The zip is verified first. If any file doesn't match its hash, nothing is touched.
  2. A *Before restore* backup of your current data is made.
  3. The current data is **moved aside** into `data/_replaced-by-restore-<time>/`. It isn't deleted.
  4. The backup is put in place, and every restored case gets a log entry recording the restore: which backup, when it was made, and where the replaced data went.

  If anything goes wrong partway (for example, a file in a case folder is open in another program), the restore is undone and your data is left as it was.

## Upgrading to 1.6

Nothing to do. The first time 1.6 opens a case:

- The old single *Acquisition type* and *Hash* fields, and the tool on each *imaged* entry, become an **Image 1** record. The hash algorithm is worked out from its length.
- Tool names become tool records.
- One line in the case log notes the upgrade.

Archived cases are shown in the new layout but their files aren't changed. Your old *Forensic tools* list becomes the software inventory; add versions there when you have a minute. A damaged case file no longer stops the app: it shows in the list as *Can't be read*, with a pointer to restore it from a backup.

## Upgrading from 1.3 or earlier

Your cases update automatically the first time 1.4 opens them:

- Each device's old status becomes its stage. Received → Intake, Acquired → Processing, Analyzed → Reporting, Returned → Released, and Unable / Locked → Acquisition with a flagged to-do.
- The old case-wide checklist is retired. Its items are saved as one entry in the case log, so nothing is silently lost.
- Legal deadlines are no longer shown.
