# Linux Triage Tool: Planning Document

**Status:** Planning, nothing built yet
**Working name:** LinuxTriage (placeholder, to be renamed)
**Companion doc:** [ARTIFACTS.md](ARTIFACTS.md), the full artifact catalog

---

## 1. The problem

Windows examiners have plenty of mature triage tools: OSTriage, KAPE, Magnet AXIOM Cyber, Cyber Triage and more. Examiners who walk up to a Linux box have far less.

**What already exists (so we don't reinvent it):**

| Tool | What it is | Why it doesn't fill the gap |
|---|---|---|
| **UAC** (Unix-like Artifacts Collector) | Free shell-script collector. YAML artifact definitions, many Unix flavors, tar output with hashes. | CLI only. Collects but doesn't parse or present anything. Built for incident response, not for law enforcement on scene. |
| **Velociraptor** | DFIR agent with an offline collector and Linux artifacts | Server/agent mindset with a steep learning curve. No on-scene "show me what matters" view. |
| **CatScale** (WithSecure) | Bash collection script | IR-focused, CLI, no analysis. |
| **Fox-IT `dissect` / `acquire`** | Python framework that reads images, filesystems and artifacts | A library and CLI, not an examiner tool. **We might build on it** (see §6). |
| **Plaso / log2timeline** | Timeline engine with many Linux parsers | Produces timelines, not triage. Too slow for on-scene work. |
| **Autopsy / X-Ways / AXIOM** | Full suites | Can read ext4 and similar, but Linux *artifact* parsing is thin. Lab tools, not on-scene. |
| **AVML / LiME** | Memory acquisition | Memory only. |

**The gap:** nothing is a GUI, law-enforcement-oriented, plug-in-and-go tool that does all of the following:
1. Runs from an HTCU drive on a live Linux system **or** against an image or mounted drive.
2. Collects in a forensically sound, documented way.
3. **Parses and presents** findings within minutes, so the examiner can decide on scene whether to seize, what to image, and whether to image live before power-off.
4. Handles LE-specific needs: CSAM hash matching with a safe gallery, P2P, Tor, crypto wallets, encryption detection, and chain-of-custody reporting.

That gap is what we fill.

---

## 2. Goals and non-goals

### Goals
- **One tool, three source types:** a live system, a mounted path (drive behind a write blocker, or an already-mounted image), and image files (E01, raw/dd, VMDK, VHD(X), qcow2), with partitions, LVM, mdraid and LUKS (given a key) handled underneath.
- **KAPE-style declarative artifact definitions** (YAML). Adding an artifact means writing a definition, not changing code.
- **OSTriage-style on-scene results:** a dashboard of red flags, user activity, a media gallery with hash hits, and a report you can hand over.
- **Forensic soundness by design:** read-only access to sources, everything hashed, every action logged, the examiner's footprint documented.
- **Portable:** runs from external media with nothing installed on the target. Supports x86_64 and aarch64 (Raspberry Pi, ARM laptops, some NAS units).
- **Runs on the examiner's workstation too**, including Windows, for dead-box images in the lab.

### Non-goals (for now)
- A full analysis suite. This is triage. Deep analysis stays in AXIOM, X-Ways and the rest; we export to them.
- Deleted-file carving or recovery on ext4. Hard, slow and unreliable, and wrong for on-scene. Thumbnails and Trash cover much of what matters.
- Non-Linux Unix (macOS, BSD, Solaris, AIX, ESXi). Instead we **ingest UAC collections**, so UAC can be the collector on oddball systems.
- Network-wide or enterprise deployment. One box at a time.

---

## 3. Operating modes

### 3.1 Live mode (on scene, running system)
The hardest and most valuable mode, and the one with the most constraints.

**Priorities, in order of volatility:**
1. **Encryption check first.** Detect unlocked LUKS/dm-crypt, VeraCrypt, eCryptfs, fscrypt, gocryptfs/CryFS/EncFS mounts. Show a **big banner**: *"Encrypted volume /dev/mapper/luks-xxxx is unlocked and mounted at /home. If powered off, this data may be unrecoverable without a key. Consider live logical acquisition now."* This one feature can make or break a case.
2. Memory capture (optional, see the decisions in §10). Bundle AVML, which is a static binary and needs no kernel module.
3. Volatile state: processes (including deleted or running-from-memory executables), network connections, logged-in users, mounts (including network and cloud mounts such as NFS, SMB, sshfs and `rclone mount`, which are evidence *not on the local disk*), loaded kernel modules, ARP/neighbor table, routes, DNS cache.
4. Key-material opportunity: `dmsetup table --showkeys` can reveal LUKS1 master keys. LUKS2 usually keeps keys in the kernel keyring, so you see a reference, not the key, and the memory image becomes the fallback. Legal review needed (see §9).
5. Shells that are still running: their command history **isn't on disk yet**. Flag open shells per user, and note that memory capture preserves the history.
6. Then the on-disk artifacts, the same as in dead-box mode, read through the live filesystem.

**Live-mode realities we must design for:**
- **Root is needed** for other users' homes, `/var/log`, `shadow`, other users' `/proc` entries and memory. Without root, run in a **limited mode** and clearly list what was skipped.
- **Don't trust the target's binaries.** `ps`, `ls` and `netstat` may be aliased, replaced or rootkitted. Read `/proc` directly in our own code. If we ever shell out, use a bundled static busybox.
- **Write nothing to the target.** All output goes to the external drive. If the drive is mounted `noexec` (some distros do this), fall back to a launcher that copies to `/dev/shm` (RAM only) and runs from there. Document that this was done.
- **Our own footprint is unavoidable.** Plugging in the USB drive writes to udev/udisks/journal logs, and the GUI may touch the user's session. Record **our drive's serial, VID/PID and plug-in time** so a later examiner can tell our activity from the suspect's.
- **GUI as root under Wayland is blocked** by default (GNOME and others). The GUI runs **as the logged-in user**, and a **privileged worker** runs as root via `sudo`/`pkexec`. They talk over a pipe. This privilege separation is the right design anyway.
- **Headless servers, SSH sessions and a bare TTY** have no display, so we need a **TUI fallback** that drives the same engine.
- **Locked screen:** out of scope (no access). Note it in the report.
- **Clock check:** record the system time against a trusted time the examiner enters (from a phone or GPS), and store the offset.

### 3.2 Mounted-path mode (dead box behind a write blocker, or a pre-mounted image)
- Point the tool at a mount point. It finds the root filesystem, `/home` and `/var` (which may be separate partitions).
- **Mount safety warning:** a read-only mount of ext4 **still replays the journal** unless you use `noload`. XFS needs `norecovery`. The tool checks mount options and warns. We also ship a helper script that mounts the right way (`ro,noload,noexec,nodev`, plus `blockdev --setro`).

### 3.3 Image mode (E01 / raw / VM disks)
- Open images directly in user space, with **no OS mounting**. That makes it read-only by nature and lets it work on Windows.
- Volume layers: MBR/GPT → LVM2 → mdraid (NAS boxes!) → LUKS (with passphrase, keyfile or recovered master key) → filesystem.
- Filesystems by priority: **ext4 > XFS > Btrfs > (ZFS, F2FS, squashfs later)**. Fedora defaults to Btrfs, RHEL to XFS, Ubuntu/Debian/Mint to ext4, and Synology NAS boxes are often Btrfs on mdraid+LVM.
- Multiple images per item (separate disks) are assembled into one logical system.

### 3.4 Ingest mode (existing collections)
- Load a UAC tarball, a Velociraptor offline-collection zip, or our own collection. Parse and present it the same way. This lets other tools collect where ours can't run.

---

## 4. What we collect and parse

The full catalog, with paths, is in **[ARTIFACTS.md](ARTIFACTS.md)**. Categories, organized by the investigative question each one answers:

| # | Category | Question it answers | LE priority |
|---|---|---|---|
| 1 | System identity | What is this box, and what time zone/clock does it use? | Required |
| 2 | Users and accounts | Who uses it? Who has admin? | Required |
| 3 | Logins and authentication | Who logged in, when, and from where? | High |
| 4 | Command history | What did they type? | High |
| 5 | Desktop user activity | What files did they open, view or delete? | **Very high** |
| 6 | Media and CSAM indicators | Is there contraband, including evidence of files since deleted? | **Very high** |
| 7 | Browsers | Where did they go online, and what did they download? | High |
| 8 | Communications | Who did they talk to? | High |
| 9 | P2P and file sharing | Did they download or share files? | **Very high** |
| 10 | Cloud and sync | Where else does the data live? | High (preservation letters) |
| 11 | Encryption, anonymity, anti-forensics | Is data hidden, encrypted or wiped? Do they use Tor? | **Very high** |
| 12 | Cryptocurrency | Are there wallets to seize before the funds move? | High (time-critical) |
| 13 | External devices (USB/Bluetooth/phones) | What was connected? Paired phones? | High |
| 14 | Network | Which networks, VPNs, SSH targets and .onion services? | Medium–High |
| 15 | Installed software and execution | What was installed or run, and by whom? | Medium |
| 16 | VMs and containers | Is there a second computer inside this one? | Medium |
| 17 | Printing | What did they print? | Medium |
| 18 | Logs (general) | The supporting timeline | Medium |
| 19 | Persistence and compromise (IR-style) | Was it hacked? (The "Trojan defense") | Low–Medium |
| 20 | Volatile (live only) | What's happening right now? | High when live |

**Linux-specific truths the design must accept:**
- **Distro diversity is the #1 problem.** `auth.log` vs `secure`, syslog vs journald-only, dpkg vs rpm vs pacman, GNOME vs KDE vs XFCE vs Cinnamon, and NixOS's odd layout. Artifact definitions must allow **multiple path variants and condition checks** (for example, "if Debian family").
- **Snap and Flatpak move user data.** On Ubuntu 22.04+, Firefox is a snap, so its profile is in `~/snap/firefox/common/.mozilla/firefox/`, not `~/.mozilla/firefox/`. Flatpak apps live under `~/.var/app/<app-id>/`. Every user-app artifact needs native, snap and flatpak path variants. Most existing tools miss this.
- **Execution evidence is weak** compared to Windows (no Prefetch, Amcache or ShimCache). We combine shell history, the journal (`_EXE`/`_CMDLINE`), auditd (if enabled), process accounting (if installed), desktop "recent apps" databases, and package-manager logs. **The report must say this honestly.**
- **Logs rotate.** USB history especially lives only in logs (there's no registry), so we collect rotated and compressed logs (`.1`, `.gz`) and parse inside the archives.
- **Formats are shifting:** some newer distros replace `wtmp`/`lastlog` with SQLite (`wtmpdb`, `lastlog2`). We support both.
- **Birth time (crtime):** ext4, XFS and Btrfs store it, but on a live system it's only available via `statx()`, which Python's `os.stat` doesn't expose on Linux. We need a small helper.

---

## 5. Forensic soundness requirements

These are hard requirements, not nice-to-haves:

1. **Read-only source access.**
   - Images: user-space parsing, never mounted.
   - Mounted paths: verify read-only status and journal-replay safety, and warn.
   - Live: open files `O_RDONLY` with `O_NOATIME` where permitted (root can), so access times are preserved as far as possible. Document any residual changes.
2. **Hash everything collected:** SHA-256 always, plus MD5 and SHA-1 (configurable) for hash-set compatibility.
3. **Preserve original metadata in a manifest:** path, size, inode, mode, uid/gid (plus resolved names), MACB timestamps at nanosecond resolution (including crtime), and xattrs. This matters because the HTCU drive is probably exFAT, which can't store Linux ownership or permissions.
4. **Append-only, hash-chained audit log:** every action, command and error, with UTC timestamps. Each entry includes the hash of the previous one, so tampering shows.
5. **Tool identity in every report:** tool version, artifact-definition version, and the hash of the tool binary that ran.
6. **Case metadata captured up front:** case #, item/evidence #, examiner, agency, location, legal authority reference, and notes.
7. **Time handling:** store everything in UTC, display in the target's local zone *and* UTC, and record clock skew.
8. **Repeatability:** given the same image and profile, the output is identical. This is testable, so we test it (§8).
9. **Validation package:** documented tests against known-content reference images, so the tool can be defended in court (§8).

---

## 6. Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│  FRONT-ENDS (unprivileged)                                          │
│   ┌──────────────┐   ┌──────────────┐   ┌───────────────────────┐   │
│   │  GUI (Qt)    │   │ TUI (Textual)│   │ CLI (scripted/batch)  │   │
│   └──────┬───────┘   └──────┬───────┘   └──────────┬────────────┘   │
└──────────┼──────────────────┼──────────────────────┼────────────────┘
           │   JSON-lines over pipe (live: worker runs as root via sudo/pkexec)
┌──────────▼──────────────────────────────────────────────────────────┐
│  ENGINE (worker)                                                     │
│                                                                      │
│  1. Source layer (VFS)                                               │
│     LiveSource │ MountedPathSource │ ImageSource │ CollectionSource  │
│        └── image → partitions → LVM/mdraid → LUKS → ext4/XFS/Btrfs   │
│                                                                      │
│  2. System profiler: OS/distro, desktop env, users, homes, package   │
│     manager, init system, time zone (drives which definitions apply) │
│                                                                      │
│  3. Artifact definitions (YAML): collect targets + parse modules     │
│                                                                      │
│  4. Collector: copy → hash → manifest → output container             │
│                                                                      │
│  5. Parsers (Python plugins) → normalized records                    │
│                                                                      │
│  6. Analyzers: red-flag rules, hash-set matching, keyword hits       │
│                                                                      │
│  7. Case store: SQLite (records, flags, bookmarks, audit)            │
│                                                                      │
│  8. Reporters: HTML (self-contained), PDF, CSV/XLSX, timeline CSV,   │
│     JSON, VICS JSON export                                           │
└──────────────────────────────────────────────────────────────────────┘
```

### 6.1 Language and stack (recommendation)
- **Python** for the engine. It matches the CaseTracker codebase, the forensic library ecosystem is in Python, and it's fast to write parsers in.
- **GUI: Qt (PySide6).** *Not* pywebview as in CaseTracker. On Linux, pywebview needs WebKitGTK or QtWebEngine **installed on the target**, which we can't count on. Qt Widgets can be fully bundled.
- **TUI: Textual.** Same engine, for headless systems and SSH sessions.
- **Packaging:** PyInstaller one-folder bundles per architecture, **built on an old glibc** (manylinux2014, glibc 2.17) so they run on nearly every distro. That excludes musl-based Alpine, which we handle with a CLI-only static build later if needed. Plus a **Windows build** for lab use on images.
- **Bundled static helpers:** AVML (memory), busybox (fallback utilities).

### 6.2 Engine foundation: build vs. reuse (decide after a spike)
| Option | Pros | Cons |
|---|---|---|
| **A. Fox-IT `dissect`** | Pure Python. Reads E01, LVM, mdraid, LUKS, ext/XFS/Btrfs and more. Many Linux artifact plugins already exist (history, wtmp, journal, browsers…). Ingests UAC and `acquire` collections. Works on Windows. | **AGPL-3.0**: fine for an internal agency tool, but if we distribute, we share source (see §10). We depend on their release cadence. |
| **B. dfVFS + libyal (Plaso stack)** | Apache-2.0. Mature E01, LVM and LUKS (libyal) support. Used in court-tested tooling. | Heavy dependencies with native libraries. Btrfs/XFS support is newer. Few ready-made triage parsers; we'd write most of them. |
| **C. Own code + pytsk3/libewf** | Full control. | Most work. Sleuth Kit's Linux filesystem coverage lags. |

**Recommendation:** a 1–2 week **spike comparing A and B** against our reference images (§8). Lean toward **A for the source layer and parsing helpers**. Write **our own artifact definitions, LE analyzers, GUI and reporting**: that's where the gap is, and that layer stays ours whatever engine sits underneath. Put a thin interface between them so the engine can be swapped.

### 6.3 Artifact definition format (draft)
KAPE splits *Targets* (what to collect) from *Modules* (how to process). We do the same in one YAML file per artifact:

```yaml
id: firefox_history
name: Firefox browsing history
category: browsers
priority: high              # used by Quick profile & on-scene ordering
applies_to:
  scope: per_user           # expanded for every home directory found
collect:
  paths:
    - "{home}/.mozilla/firefox/*/places.sqlite*"                    # native
    - "{home}/snap/firefox/common/.mozilla/firefox/*/places.sqlite*" # Ubuntu snap
    - "{home}/.var/app/org.mozilla.firefox/.mozilla/firefox/*/places.sqlite*"  # flatpak
  include_wal: true         # always grab -wal / -journal alongside SQLite DBs
parse:
  parser: firefox.places
  outputs: [web_history, downloads, bookmarks]
flags:
  - rule: url_matches_watchlist
  - rule: onion_domain
references:
  - https://...             # documentation for validation
```

- We can also **import UAC artifact definitions and ForensicArtifacts YAML** to bootstrap collection coverage.
- Profiles are lists of artifact IDs/categories: **Quick (≤5 min)**, **Standard**, **Full**, **CSAM focus**, **IR / compromise**, **Custom**.

### 6.4 Output layout on the HTCU drive
```
LinuxTriage/
  bin/x86_64/ , bin/aarch64/ , bin/windows/
  definitions/   profiles/   hashsets/   keywords/
  cases/
    <case#>/<item#>_<hostname>_<UTCtimestamp>/
      case_info.json
      audit.log                 # hash-chained, append-only
      manifest.jsonl            # every collected file: hashes + original metadata
      collection.tar            # collected files with paths preserved (exFAT-safe)
      volatile/                 # live-only: processes, network, mounts...
      memory/                   # optional AVML image + kernel symbol material
      triage.sqlite             # parsed records, flags, bookmarks
      report/report.html        # self-contained, opens anywhere
      exports/                  # CSV/XLSX, timeline, VICS JSON
      SHA256SUMS                # final hashes of everything above
```

---

## 7. GUI workflow (on-scene first)

1. **Start / case info:** case #, item #, examiner, agency, location, legal authority, notes. Choose the output drive. The tool **refuses to write to the source**.
2. **Choose source:** Live system · Mounted path · Image file(s) · Existing collection. Live mode auto-detects root and offers to relaunch the worker elevated.
3. **Pre-flight scan (≈10–30 s):** distro, desktop, users, disks and partitions, **encryption state (banner)**, RAM size, free space on the output drive, network and cloud mounts, running VMs, sync clients and P2P clients, and clock skew. Ends with recommendations: *"Unlocked LUKS volume: consider live logical image," "qBittorrent running with 14 active torrents," "Signal Desktop installed."*
4. **Profile:** Quick / Standard / Full / CSAM / IR / Custom (a KAPE-style checkbox tree), with an **estimated time and size**.
5. **Run:** progress per artifact, live log, pause/cancel. Results stream in as each parser finishes, so you can start reviewing early.
6. **Results dashboard:**
   - **Red flags** at the top (encryption, Tor, wiping tools, wallets, hash hits, P2P with matching keywords…), each linking to its evidence.
   - Tiles: System · Users · Timeline · Files/activity · Browsers · Comms · P2P · Cloud · Devices · Encryption · Crypto · Media.
   - Every row shows **its source file and the record's location** (path, plus row/offset), so an examiner can verify it.
7. **Media gallery:** thumbnails **blurred/greyscale by default** (wellness), with click-to-reveal. Hash hits are colored by category. Filter by origin: thumbnail cache (original may be deleted), Trash, Downloads, browser cache, P2P folders. Shows EXIF GPS where present.
8. **Search:** keyword search across all parsed records (and optionally file content), with agency keyword lists.
9. **Bookmark and note:** tag items for the report.
10. **Report:** HTML (self-contained), PDF, CSV/XLSX, a timeline CSV (works with Timeline Explorer), and a VICS JSON export of media hits for Griffeye-style tools. The **on-scene summary page** is one page with the key facts for the seize/don't-seize decision.

---

## 8. Testing and validation

This is how we make it court-defensible, and it doubles as our development test suite.

1. **Reference corpus.** Scripted VMs (Packer + Ansible or shell) with **known, planted activity**:
   - Ubuntu 24.04 (GNOME, snap Firefox), Linux Mint (Cinnamon), Fedora (KDE, Btrfs), Debian (server, no GUI), Arch (pacman, XFCE), RHEL/Rocky (XFS, LVM), and one with LUKS full-disk encryption.
   - A Synology-style mdraid + LVM + Btrfs layout.
   - Planted activity includes browsing, downloads, torrents, USB plug-ins (logged), test "media" files with known hashes (benign test images standing in for contraband), deleted files that leave thumbnails and Trash entries, Tor install, a test wallet, VeraCrypt use and command history.
   - The script that plants activity **is the ground truth**.
2. **Images** of each VM in E01 + raw, plus live runs against the running VMs.
3. **Automated regression tests:** each artifact parser is checked against ground truth on every commit (GitHub Actions, as CaseTracker's build already uses).
4. **Soundness tests:** hash the source before and after a run (images and write-blocked media must be unchanged). For live runs, diff the filesystem metadata and document exactly what changed.
5. **Validation report** generated from the test results, per release (NIST CFTT style): what was tested, the results, and known limitations.

---

## 9. Legal, policy and safety considerations
- **Scope of authority:** live collection can reach **data not on the device** (cloud-synced folders, mounted network shares, `rclone` remotes, logged-in web sessions). The tool must **flag remote/cloud locations separately** and not collect from them by default. That's a legal call per warrant.
- **Memory and key capture:** capturing RAM or LUKS keys may need specific authority in some jurisdictions. Make each one an explicit opt-in step that's logged.
- **Contraband handling:** copying suspected CSAM to the triage drive makes that drive evidence and contraband. Offer a **"hash and thumbnail-reference only, don't copy media"** mode, and make policy the default per agency config.
- **Examiner wellness:** blurred gallery by default, no autoplay of video, and category-only view options.
- **Hash-set licensing:** Project VIC / VICS JSON, CAID and agency lists are fine to import. **PhotoDNA is licensed and can't simply be bundled**, so we design a plugin slot for it. PDQ/TMK (Meta, open source) is a possible open perceptual-hash alternative. Confirm what your agency is licensed for.
- **Privileged data:** a flag for attorney-client material is out of scope, but the bookmarking and filtering design shouldn't prevent it.

---

## 10. Decisions we need from you

| # | Decision | My recommendation |
|---|---|---|
| D1 | **Where does the GUI run?** On the target (OSTriage-style) and/or the examiner's workstation? | **Both:** the same app runs on the target (live) or the workstation (images/collections), with a TUI fallback for headless targets. |
| D2 | **Engine foundation:** dissect, dfVFS, or our own | Spike A vs B. Leaning **dissect** with our own triage layer on top. |
| D3 | **Distribution / license:** internal-only, shared with other agencies, or public open source? | Affects D2 (AGPL). If it's going public anyway, AGPL is fine. |
| D4 | **Memory capture in v1?** | Yes as an **opt-in** step (AVML), plus collecting the kernel symbol material needed to analyze it later (`System.map`, kernel config, exact version). |
| D5 | **Hash-set formats** your unit actually uses (VICS JSON, CAID, NCMEC lists, Griffeye exports, plain MD5/SHA1 lists)? | Start with VICS JSON + plain lists. |
| D6 | **Copy media to the triage drive, or reference and hash only?** | Configurable per agency, defaulting to reference-only on scene. |
| D7 | **Distros to prioritize** based on what you actually encounter | Ubuntu/Mint/Debian first, then Fedora, Arch and NAS (Synology/QNAP). |
| D8 | **Windows build for lab use in v1** or later? | v1 if we choose dissect (pure Python makes it cheap). Otherwise later. |
| D9 | **Name** | Your call. |

---

## 11. Phased roadmap

| Phase | Scope | Outcome |
|---|---|---|
| **0. Foundations** (2–3 wk) | Reference corpus v1 (3 distros), engine spike (D2), artifact definition schema, output layout | A decision on the engine, plus test data |
| **1. Engine MVP** (CLI) | Mounted-path + live sources, ~30 high-value artifacts (system, users, logins, shell history, Firefox/Chrome, recent files, thumbnails, Trash, USB from logs, NetworkManager Wi-Fi, encryption detection, P2P basics), manifest + hashing + audit log, HTML report | Works end-to-end from the terminal |
| **2. GUI + images** | Qt GUI (§7 workflow), E01/raw/VM images, LVM/LUKS, privilege-separated worker, profiles | The on-scene tool for desktops |
| **3. LE features** | Media gallery, hash sets (VICS), keyword lists, red-flag rules, bookmarks, on-scene summary, crypto wallets, Tor, comms apps | An OSTriage-class feature set |
| **4. Live depth** | Volatile collection via `/proc`, AVML memory, dm-crypt key check, open-shell detection, network/cloud mount flagging, TUI fallback, `/dev/shm` noexec fallback | Full live triage |
| **5. Breadth** | journald binary parsing at scale, KDE/GNOME activity databases, XFS/Btrfs/mdraid NAS, more distros, UAC/Velociraptor ingest, timeline export, aarch64 builds | Broad coverage |
| **6. Release** | Validation report, user guide, training scenario, signed builds | Court-ready v1.0 |

---

## 12. Risks

| Risk | Mitigation |
|---|---|
| Distro and desktop diversity explodes the path matrix | Profiler-driven definitions, multiple path variants, a reference corpus per distro |
| Snap/Flatpak path changes | Templated path variants in every user-app definition |
| A bundled GUI fails on old or odd targets (glibc, missing X libs, Wayland) | Old-glibc build, bundled Qt platform plugins, automatic TUI fallback, CLI as a last resort |
| On-scene time pressure on large drives (hashing TBs of media) | Prioritized ordering (user dirs first), size and time budgets, "Quick" profile, results that stream as they're ready |
| Running as root on a hostile or compromised box | Read `/proc` ourselves, no target binaries, static helpers |
| Court challenge to methodology | Validation corpus, a documented footprint, hash-chained audit log, open artifact definitions |
| Engine dependency risk (dissect/dfVFS changes) | A thin internal interface between the engine and our triage layer |
