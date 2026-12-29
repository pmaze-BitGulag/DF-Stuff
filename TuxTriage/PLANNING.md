# TuxTriage: Planning Document

**Status:** Planning, v0.3
**Name:** TuxTriage
**Companion doc:** [ARTIFACTS.md](ARTIFACTS.md), the artifact catalog

---

## 1. Mission: three questions, answered on scene

This is **not** an on-scene exam. The tool exists to answer three questions fast, so the examiner can act:

| # | Question | What the tool shows |
|---|---|---|
| **1** | **Is this system of interest?** | Red flags and artifacts of interest: hash hits, P2P, Tor, wallets, comms apps, user activity. Plus what **clears** the system or user, presented neutrally. |
| **2** | **Can we get back into it once it's a dead box?** | An **Access Assessment**: what's encrypted, how it unlocks (passphrase, TPM, FIDO2 key, keyfile, network), what's unlocked *right now*, the memory capture status, and credentials found. |
| **3** | **What can we pull right now** to support custody or clear the suspect? | A preview cache of hits and artifacts. The examiner picks what to keep, and it's saved to the task force drive at the end. |

The dashboard is literally organized around these three questions.

**The top priorities, in order:** encryption → encryption software → credentials → artifacts of interest.

---

## 2. Decisions log

| # | Decision | Answer | Date |
|---|---|---|---|
| D1 | Distribution | Internal, shared with task force members | 2026-12-29 |
| D2 | Memory capture | **First collection step whenever root/sudo is available.** If it fails, it's sidelined with the reason logged, and collection continues. | 2026-12-29 |
| D3 | Hash sets | **Project VIC (VICS JSON)** | 2026-12-29 |
| D4 | Media handling | Task force drives are **evidence drives**, so copying media to them is fine | 2026-12-29 |
| D5 | Workflow | **Triage → preview cache → examiner selects → save to the task force drive as the last step before closing** | 2026-12-29 |
| D6 | Priority distros | **CachyOS, Ubuntu, Fedora, Pop!_OS, Bazzite**, then Nobara, SteamOS (Steam Deck), Garuda, Mint | 2026-12-29 |
| D7 | Scope | Triage only, no full exam. Built to be **audited** later (§15). | 2026-12-29 |
| D8 | Credentials | **Like OSTriage: runs and displays, no extra steps.** Saved at close as part of the scan report. | 2026-12-29 |
| D9 | Audit log | **Basic, not granular.** Written with the report at close. | 2026-12-29 |
| D10 | Report contents | **What was found** (summary) **+ what was tagged and exported.** No "seen, not exported" list. Deep review happens later. | 2026-12-29 |
| D11 | Keep-awake | **Yes**, for the whole run | 2026-12-29 |
| D12 | Name | **TuxTriage** | 2026-12-29 |
| D13 | One device = one folder | **Every run saves to its own device folder**, even under the same case #. **Every run requires fresh examiner input** (nothing carried over) and a **must-check "all information verified" box** before the scan can start. | 2026-12-29 |
| D14 | Hash sets (revised) | **Project VIC (VICS JSON) plus custom sets** (plain hash lists, CSV). Corpus uses a benign simulated set (`corpus/hashsets/`). | 2026-12-29 |
| D15 | Corpus | **One VM at a time**, starting with **VM01 Ubuntu 24.04 + LUKS** (`corpus/vm01-ubuntu-24.04/`) | 2026-12-29 |

**What D1 means for licensing:** if we build on Fox-IT's `dissect` (AGPL-3.0), each task force member who receives the tool must also be able to get the source code. Since we'd share the source with them anyway, that's no obstacle. The engine choice stays open until the spike (§11.2).

---

## 3. Target platforms

The gamer distros change the picture: **Btrfs is now as important as ext4**, and **immutable/atomic** systems (Bazzite, SteamOS) put things in different places.

| Distro | Base | Default FS | Package / app sources | Default desktop | Encryption at install | Triage quirks |
|---|---|---|---|---|---|---|
| **CachyOS** | Arch | **Btrfs** (ext4/XFS/F2FS/bcachefs offered) | pacman, CachyOS repos, AUR helpers (paru/yay), Flatpak | KDE Plasma (many offered) | LUKS checkbox | Custom `linux-cachyos` kernels (memory symbols are hard to get, see §5.2). Rolling release, so paths drift. Snapshot tools are often installed. |
| **Ubuntu** | Debian | ext4 | apt/dpkg, **snap** (Firefox, Thunderbird are snaps), Flatpak | GNOME | LUKS option. TPM-backed FDE was offered experimentally from 23.10 on (snapd-managed recovery key). | Snap paths for browsers and mail |
| **Fedora** | — | **Btrfs** (Workstation) | **dnf5** (new history DB location), Flatpak | GNOME / KDE edition | LUKS2 checkbox | zram swap means swap never touches disk. SELinux. |
| **Pop!_OS** | Ubuntu | ext4 | apt, **Flatpak-first** store | **COSMIC** (new desktop, its own config under `~/.config/cosmic/`) | **Installer encourages LUKS** | Expect encryption more often |
| **Bazzite** | Fedora Atomic (Universal Blue) | **Btrfs** | **Image-based** (rpm-ostree/bootc), apps via **Flatpak**, Distrobox containers | KDE or GNOME, plus a Steam "Gaming Mode" | LUKS optional. Has a helper to bind LUKS to the TPM. | Home dirs at **`/var/home`**. Read-only `/usr`. Package history comes from rpm-ostree, not dnf. Users run other distros inside **Distrobox** (`~/.local/share/containers`). |
| Nobara | Fedora | Btrfs (Fedora default; verify) | dnf, Flatpak | KDE | LUKS option | Fedora layout |
| SteamOS | Arch | ext4 `/home`, read-only A/B root | Flatpak (Discover) | Gaming Mode / KDE desktop | None by default | **User `deck` often has no password, so sudo isn't available and memory gets sidelined.** |
| Garuda | Arch | **Btrfs + snapshots by default** | pacman, Chaotic-AUR | KDE (Dr460nized) | LUKS option | Snapshot-rich |
| Mint | Ubuntu | ext4 | apt, Flatpak (no snap) | Cinnamon | LUKS option | Close to Ubuntu |

**What follows for the design:**
- **Btrfs support (live and image) is Tier 1**, alongside ext4.
- **Btrfs snapshots (Snapper / Timeshift) are an artifact category of their own.** They can hold earlier versions of history files and files the user later deleted. On scene we only *flag* them ("14 snapshots, oldest 2026-09-02"), and the examiner can preview key files inside them.
- **Paths must be templated**: `/home` vs `/var/home`, and native vs snap vs flatpak for every user app.
- **KDE Plasma is the most common desktop** across our targets, so KDE artifacts (KWallet, kactivitymanagerd, Dolphin, Klipper) move up in priority.
- **Gaming rigs have big RAM and many disks.** Expect 32–64 GB RAM, 2–4 drives, Steam libraries on secondary drives, and **dual-boot Windows** (possibly BitLocker). The pre-flight disk inventory has to show *every* disk and partition, not just what's mounted.
- **Gamer-specific artifacts** become a new category: Steam accounts, Discord, Wine/Proton prefixes, OBS recordings, game chat logs (ARTIFACTS.md §21).
- **Performance trap:** game folders hold hundreds of thousands of image textures. Media hashing **skips game install folders, Proton prefixes' game dirs, and system/runtime folders** by default (configurable), or on-scene hashing would take hours.

---

## 4. The on-scene run sequence (live mode)

```
 ┌───────────────────────────────────────────────────────────────────────┐
 │ 0. CASE SETUP        fresh entry EVERY run (§4.1): case #, suspect,    │
 │                      device, evidence #, location, examiner… +         │
 │                      destination drive + "verified" checkbox → START   │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 1. PRIVILEGE CHECK   already root? → sudo -n (no prompt)? →            │
 │                      sudo with password (examiner enters it)? →        │
 │                      pkexec? → else NON-ROOT MODE                      │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 2. INSTANT SNAPSHOT  (≤5 s, reads only /proc and /sys, nothing on disk)│
 │                      RAM size, free space on destination, kernel       │
 │                      lockdown state, mounts, unlocked dm-crypt volumes │
 │                      → shows the ENCRYPTION BANNER while memory runs   │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 3. MEMORY CAPTURE    root only. AVML → streamed DIRECTLY to the        │
 │                      destination drive (compressed). On failure →      │
 │                      SIDELINED (reason logged) → continue              │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 4. VOLATILE          processes, network, sessions, mounts, modules,    │
 │                      open shells, dm-crypt key check                   │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 5. TRIAGE            access assessment, credentials discovery,         │
 │                      artifacts of interest, Project VIC hash matching  │
 │                      → results go into the PREVIEW CACHE (§6)          │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 6. REVIEW & SELECT   examiner previews, bookmarks, ticks items         │
 ├───────────────────────────────────────────────────────────────────────┤
 │ 7. SAVE & CLOSE      re-read → hash → copy → verify → report →         │
 │                      SHA256SUMS → close                                │
 └───────────────────────────────────────────────────────────────────────┘
```

### 4.1 Case setup: required on every run
Running the same drive on several devices at one scene is the normal workflow. Mixing up two devices' data is the main risk, so **each run starts from a blank form**. Nothing is carried over from the previous run, even under the same case #.

**Fields** (* = required):
| Field | Notes |
|---|---|
| Case number * | Must be retyped on every run, never picked from a list, so a typo shows up instead of silently matching the last case |
| Suspect name * | "Unknown" allowed, but it must be typed |
| Device description * | Make, model, color, form factor (e.g. "Black custom tower, NZXT case") |
| Device serial number | If visible. Shown next to the serials the tool detects (below). |
| Evidence / item number * | Agency evidence or property tag |
| Location * | Address, plus the room or position at the scene |
| Examiner name / ID * | |
| Agency * | |
| Legal authority reference | Warrant #, consent, etc. |
| Notes | Free text (e.g. "screen was on, user logged in") |
| Date/time | Filled in automatically: target clock **and** examiner-confirmed trusted time |

**Cross-check panel.** Next to the form, the tool shows what it detects on this device: hostname, machine ID, logged-in users, **disk models and serial numbers**, and system/motherboard serial (DMI). The examiner can compare it with the evidence label before verifying. Both the entered and detected identifiers go in the report.

**Must-check box:**
> ☐ **I have verified that all information above is correct and refers to the device in front of me.**

**START stays disabled** until every required field is filled **and** the box is checked. The report and audit log record the verification, with the time it was checked.

**Destination folder:** created only after START, one per device:
`cases/<case#>/<evidence#>_<device-description>_<UTC timestamp>/`
- **Never overwritten or merged.** The timestamp makes every run unique.
- **Duplicate warning:** if a folder with the same case # **and** evidence # already exists, the tool warns: *"Evidence #4 under case 2026-1187 was already scanned at 14:05 (hostname: gamerig). Is this the same device again?"* The examiner can continue, which creates a new folder, or go back and fix the number.
- **Mismatch warning:** if the detected hostname or disk serials match a *different* evidence # already scanned in this case, the tool warns that this may be the same device under the wrong number.

### Why step 2 comes before memory
You said memory first, and memory **is** the first collection step. Step 2 is a few seconds of reading `/proc` and `/sys`, and the memory step needs it anyway: it has to know the RAM size, whether it fits on the drive, and whether the kernel will even allow a capture. As a bonus, the examiner sees the encryption status **while** the multi-minute memory capture runs, rather than after it. It touches nothing on disk and its effect on memory is negligible next to running AVML itself.

### Getting root
| Situation | What the tool does |
|---|---|
| Already running as root | Proceed |
| Passwordless sudo (`NOPASSWD`) | `sudo -n true` succeeds silently, so proceed |
| **A password from the case credential pool** (found on another device at this scene, §8.3) | The tool ranks pool passwords for this user (same username, matching names, most reused) and tries the **top candidates, capped at 2 attempts**. Some systems lock the account after ~3 failures (`pam_faillock`), and failures land in the auth log, so it never sprays the whole pool. |
| Suspect provides the password, or it's known | Examiner types it into the tool's prompt. It's added to the case pool. |
| Graphical session with polkit | Offer `pkexec` |
| None of these (e.g. Steam Deck with no password set) | **Non-root mode.** Memory sidelined. The report lists exactly what couldn't be reached. |

---

## 5. Memory capture

### 5.1 Behavior
- **Tool:** AVML (Microsoft, MIT licence, static binary, no kernel module needed). We bundle it on the drive.
- **First collection step** when root is available.
- **Streams straight to the destination drive.** Memory can't wait for the save-at-the-end step, because it's too big to hold anywhere else. This is the only exception to "save last" (§6.4).
- **Compression on** (AVML's snappy option) to cut the write time over USB. We convert it for Volatility in the lab.
- **Hash** while writing (SHA-256 + MD5). The hashes go in the report.
- **Keep-awake (D11):** from start to close, the tool holds a sleep/screen-lock inhibitor so the session doesn't lock mid-run. It's released when the tool closes and noted in the report.
- **Time estimate up front:** "48 GB RAM → about 6–10 min to this drive." Measured at the start, then updated live.

### 5.2 Failure → sidelined
| Failure | Detected by | Report says |
|---|---|---|
| No root | Step 1 | "Sidelined: no root/sudo available" |
| Not enough space on the destination | Step 2 (RAM size vs free space) | "Sidelined: needs ~X GB, Y GB free". The examiner can override with a different drive. |
| Kernel lockdown blocks access (Secure Boot setups, usually in "confidentiality" mode) | Step 2 reads `/sys/kernel/security/lockdown`, and AVML errors | "Sidelined: kernel lockdown (confidentiality)" |
| No usable memory source (`/proc/kcore` disabled on a hardened kernel, etc.) | AVML errors | "Sidelined: no memory source available" |
| Examiner cancels | Button | "Sidelined: cancelled by examiner at hh:mm (partial image kept/deleted)" |
| Capture errors partway | AVML exit status | "Sidelined: failed after X GB, partial image retained, hash recorded" |

Any of these: **log it, show it, move on to collection.** The run never stops because memory failed.

### 5.3 Making the image usable later (important for CachyOS and rolling distros)
Volatility 3 needs symbols for the **exact** kernel. On CachyOS's custom kernels, the debug packages may not exist. So alongside the image, we always collect:
- `uname -a`, `/proc/version`, the kernel package version
- `/proc/kallsyms` (as root), `/boot/System.map-*` if present, `/boot/config-*` or `/proc/config.gz`
- **`/sys/kernel/btf/vmlinux`** (BTF type info). Tools exist that build Volatility symbol tables from BTF plus kallsyms, which may be the only practical route for custom kernels. **Validate this in Phase 0.**

### 5.4 What memory buys us
- LUKS/dm-crypt master keys (especially LUKS2, whose keys usually sit in the kernel keyring where `dmsetup` can't show them)
- VeraCrypt keys for mounted volumes
- Unsaved shell history in open terminals
- Decrypted content of running apps (password managers, messengers)

---

## 6. Triage → preview cache → select → save

### 6.1 How it works
1. **Triage reads, it doesn't copy.** Each finding goes into the **preview cache**, which is an in-memory index. Each entry holds what was found, its source path, metadata, a hash taken at triage time, and a generated preview (text excerpt, table rows, thumbnail).
2. **The cache holds references and previews, not copies of evidence.** Opening a preview reads the source again (read-only). This avoids writing to the target and avoids filling RAM with copies.
3. The examiner **selects** at whatever level they want:
   - a single hit, file or record
   - a whole artifact ("all of Firefox history")
   - a whole category ("all P2P")
   - a folder
4. A **selection basket** shows the running total: item count, total size, free space on the destination, and an estimated save time.
5. **Save & Close** copies the selected items, then writes the report and closes.

### 6.2 The save step (forensically careful)
For each selected item:
1. Re-read it from the source.
2. Hash it, and **compare with the hash taken at triage time**. On a live system, a file can change between triage and save (a log getting a new line, a browser DB updating). A mismatch isn't an error: we keep the saved version and **record both hashes** with an explanation.
3. Write it to the destination, preserving its original metadata in the manifest.
4. **Verify** by re-reading the written copy and checking its hash.
5. Then write the report, the manifest and a final `SHA256SUMS`, and close.

### 6.3 Always saved, whatever is selected
These are mandatory and can't be deselected:
- Case info (all entered fields + detected identifiers + the verification time), the basic audit log (§10), and the system summary (identity, users, disks)
- **The Access Assessment** (§7)
- **The Credentials table and wordlist** (§8)
- The volatile snapshot (processes, network, mounts): small, and gone once the machine is off
- The memory image, if captured (already on the drive)
- Kernel symbol material (§5.3)
- **The scan report (D10):** a summary of **what was found** (by category, with counts and red flags), plus **the items tagged and exported**. Nothing more. The deep review happens later, in the lab.

### 6.4 The only exception to "save last"
**The memory image** has to stream to the drive as it's captured (§5.1). Everything else, including the credentials and the audit log, is written in the save at close.

### 6.5 Closing guard
- Closing with unsaved selections → **"Save now / Close without saving (logged with reason) / Cancel."**
- Nothing selected → "Save mandatory items only?" The report, credentials and audit log are always written.
- After saving, a one-screen **receipt**: item count, total size, hash of the manifest, and the destination path. The examiner can photograph it for their notes.

---

## 7. Access Assessment ("can we get back in?")

This is the most important on-scene panel. It reads the disks and config and gives a **plain-language verdict** per volume, with the evidence behind it.

### 7.1 What it checks
| Check | How | Why |
|---|---|---|
| **Every disk and partition**, mounted or not | `/sys/block`, partition tables, signatures | Gaming rigs have several drives and often dual-boot |
| **Encryption type** per partition | LUKS1/LUKS2 header, **BitLocker** signature (dual-boot Windows), FileVault n/a, **high-entropy partition with no filesystem** (possible VeraCrypt or plain dm-crypt) | What's locked |
| **Unlocked right now?** | Active dm-crypt mappings, VeraCrypt mounts, eCryptfs/fscrypt/gocryptfs/CryFS mounts | **"Image live before power-off"** banner |
| **How LUKS2 unlocks** | Parse the LUKS2 header's JSON metadata: keyslots and **tokens** (`systemd-tpm2`, `systemd-fido2`, `systemd-recovery`, `clevis`, PKCS#11) | This tells you how you could unlock it later |
| **TPM-bound unlock** | LUKS2 token + `/etc/crypttab` (`tpm2-device=auto`), Ubuntu TPM-FDE/snapd state | If bound **without a PIN**: the box may unlock itself when it boots. **Keep the disk in this machine, and don't change BIOS/UEFI or Secure Boot settings**, because changing them can break the TPM unseal. |
| **FIDO2 / YubiKey enrolled** | LUKS2 `systemd-fido2` token, `pam_u2f` configs (`~/.config/Yubico/u2f_keys`) | **Seize the security key** |
| **Network-bound (Clevis/Tang)** | `clevis` token with Tang server URL | It unlocks only on the suspect's network, so document the Tang server, which may itself need seizing |
| **Keyfiles** | `/etc/crypttab` keyfile paths, `/etc/cryptsetup-keys.d/`, keyfiles inside an initramfs on **unencrypted** `/boot`, keyfiles on USB (crypttab paths to removable devices) | A keyfile may unlock it offline |
| **Recovery keys** | Enrolled recovery keyslot. For dual-boot BitLocker, Windows device encryption often escrows the recovery key to the user's Microsoft account. | Legal process path |
| **Auto-login** | GDM `AutomaticLoginEnable`, SDDM `Autologin`, LightDM `autologin-user` | Combined with TPM unlock, **the box may boot straight to the desktop** |
| **Screen lock policy** | Lock timeout and lock-on-suspend settings | Live handling: how long until it locks |
| **Encryption software installed** | VeraCrypt, cryptsetup extras, gocryptfs, CryFS, Cryptomator, Plasma Vaults, EncFS, Tomb, KeePassXC… plus their configs and history | Containers to search for in the lab |
| **Memory capture status** | From step 3 | "Keys may be recoverable from the memory image ✓" |
| **Credentials found** | §8 | Possible passphrase reuse |

### 7.2 Example verdict card
> **Disk 1: nvme0n1 (2 TB), LUKS2 on p3 (root + home): UNLOCKED NOW**
> Unlock methods: passphrase (slot 0), **TPM2 (token 0, PCR 7, no PIN)**
> **→ Likely to unlock on boot if kept in this machine with firmware unchanged.** Memory image captured ✓ (master key likely recoverable). LUKS header saved ✓.
>
> **Disk 2: sda (4 TB), BitLocker (Windows dual-boot): LOCKED**
> → Recovery key may be in the user's Microsoft account (legal process).
>
> **Containers:** VeraCrypt installed. 2 favorite volumes: `/home/x/games/data.bin` (not mounted, 200 GB).
> **Credentials:** Firefox saved logins ×22 (no primary password), Wi-Fi PSKs ×3, KeePassXC DB `~/Documents/k.kdbx`.

---

## 8. Credentials

Same approach as OSTriage: **find them, decrypt them, show them in plain text during triage, and save them out.**

### 8.1 What we look for
| Source | On scene (live) | Dead box / lab |
|---|---|---|
| **Firefox saved logins** (`logins.json` + `key4.db`) | Decrypted and shown (works whenever there's no primary password) | Same |
| **Chromium-family saved logins** (Chrome, Brave, Edge, Vivaldi, Opera, Steam's and Discord's embedded Chromium) | Decrypted and shown. With an **unlocked session**, the key comes from the user's keyring ("Chrome Safe Storage" etc.) via the Secret Service, run *as that user*. | Without a keyring, Chromium uses a fixed fallback key, so it's decryptable. With a keyring, it needs the login password. |
| **GNOME Keyring / KWallet** | Unlocked in a live session, so every entry is dumped and shown in plain text | Needs the user's login password |
| **Wi-Fi PSKs** | NetworkManager stores them in plaintext (system-wide connections) | Same |
| **Password managers** | KeePassXC/Bitwarden/1Password/Proton Pass: **detect whether running and unlocked**, then flag: "KeePassXC is OPEN: examine the screen/photograph before shutdown." Note database and keyfile locations. | Database files for the lab |
| **System login hashes** (`/etc/shadow`) | Collect | Crack in the lab. **Login password is often reused as the LUKS passphrase.** Modern distros use yescrypt (slow; John the Ripper handles it). |
| **LUKS headers** | Save a header copy for every LUKS volume (a few MB) | Offline attack in the lab. LUKS1 is well supported. LUKS2/Argon2id is slower, with newer tooling. |
| **Plaintext credential files** | `~/.git-credentials`, `~/.netrc`, `~/.pgpass`, `~/.docker/config.json` (base64 decoded), `~/.aws/credentials`, `~/.smbcredentials`, CIFS credential files in `/etc`, `rclone.conf` ("obscured" passwords decoded), VPN configs | Same |
| **Passwords typed on the command line** | Shell history patterns: `cryptsetup … --key-file`, `veracrypt … -p`/`--password`, `7z -p`, `openssl … -pass pass:`, `sshpass -p`, `mysql -p…`, `curl -u`, `echo … \| sudo -S` | Same |
| **Notes and "passwords.txt"** | File-name and content keyword hits: `password`, `passphrase`, `luks`, `veracrypt`, `seed`, `recovery`. Sticky-notes apps. | Same |
| **SSH / GPG private keys** | Collect (often unencrypted) | Same |
| **Session tokens** (Discord, Steam, browser cookies for key services) | Extracted and shown | Same, where not keyring-protected |

### 8.2 The Credentials panel
- **One consolidated plain-text table** of everything found: source (app/file), OS user, service/URL, username, password or secret, and when it was last used/changed where known. You can sort and filter it, and click through to the source file.
- **No extra steps (D8).** It runs as part of triage and shows the results, like OSTriage.
- **Saved at close as part of the scan report**, plus a CSV.
- **Wordlist export:** every recovered password plus variants (usernames, Wi-Fi PSKs, passphrases from history and notes) is written as a **custom wordlist** for attacking LUKS, VeraCrypt, KeePass and `/etc/shadow` in the lab (Hashcat, John, Passware). Password reuse is the most common way back into an encrypted dead box.
- **The Access Assessment links to it:** "22 credentials recovered → wordlist ready for the LUKS header."

---

### 8.3 Case credential pool (cross-device, on scene)
Credentials found on one device often unlock the others at the same scene. So credentials belong to the **case**, not to one device.

**How it works**
- **Each device's credentials stay in that device's own folder** (`<device folder>/credentials/`), saved at close with its scan report.
- **The pool is built by reading them**: at the start of a run, the tool reads the `credentials/` folders of every *other* device already saved under the same case #. Nothing is copied between device folders.
- **Every device triaged afterwards, under the same case #, loads the pool automatically**, with no extra steps. The case setup screen shows: *"Case pool: 37 credentials from 2 devices (Item 1 laptop, Item 3 NAS)."*
- **Manual entries go in too:** a PIN the suspect gave, a password on a sticky note on the monitor, a Wi-Fi password from the router label. Each is tagged with where it came from.
- **Each credential carries its provenance:** found on which item, which file and record, and when. When a credential later unlocks something, the report notes **which credential unlocked what**, showing the chain "password from Item 1's Firefox → unlocked Item 2's sudo → memory captured."

**Where the tool uses the pool automatically (on the next Linux device)**
| Target | How | Notes |
|---|---|---|
| **sudo** on a live box | Ranked candidates, max 2 attempts (§4) | Gets you root, and with it memory capture |
| **LUKS volumes** (locked disks, images, a powered-off second machine's drive) | Test each pool password against the LUKS header **offline and read-only**: nothing is written, and the source can't be locked out | A hit opens the volume for triage |
| **VeraCrypt containers** found on this device | Same, against the header | Same |
| **KeePassXC / KeePass databases** | Try pool passwords and any keyfiles found | **Cascades:** an opened vault adds its entries to the pool |
| **GNOME Keyring / KWallet files** (dead box) | Try pool passwords (the login password usually unlocks them) | Cascades, same as above |
| **`/etc/shadow` hashes** | Quick check of pool passwords against the hash (single attempts, not cracking) | Confirms a user's login password, which is often the LUKS passphrase too |

**What the tool points out for devices it can't run on** (phones, routers, NAS boxes, Windows machines)
| Found here | Use on scene |
|---|---|
| **iPhone pairing records** (`/var/lib/lockdown/*.plist`) | Pairing records for the suspect's iPhone. Mobile forensic tools can use these to get trusted access to the paired phone. **Save them and hand them to your mobile examiner.** |
| **Android ADB keys** (`~/.android/adbkey`) | This computer's key may already be authorized on the suspect's Android phone, which allows ADB access without the on-phone prompt |
| **SSH keys + `known_hosts` / `~/.ssh/config`** | Keys and hostnames for other machines (NAS, servers, Raspberry Pi) |
| **Wi-Fi PSKs, router logins** (browser-saved logins for `192.168.x.x`) | Router admin access: connected-device list (**other devices on scene**), DHCP leases |
| **NAS / Synology / QNAP logins** (browser, rclone, SMB credentials files) | Into the NAS |
| **Apple ID / Google / Microsoft account names** | Phone and cloud account identities. Microsoft accounts may hold BitLocker recovery keys. |
| **Phone PINs or patterns in notes/files** | Keyword hits on `pin`, `passcode`, `pattern`, 4–6 digit strings near those words |

**Exports for other tools** (in each device's own `credentials/` folder):
- `credentials.csv`: the full plain-text table, with provenance
- `wordlist.txt`: this device's passwords plus simple variants, for Hashcat/John/Passware/mobile tools
- `case_wordlist.txt`: this device's passwords **plus the case pool** at the time of the scan (convenience copy, with each entry's source device listed in `credentials.csv`)
- `pairing_records/`, `adb_keys/`, `ssh_keys/`: ready to hand to the mobile or lab examiner

## 9. Hash matching (Project VIC + custom sets)

- **Formats:** Project VIC VICS JSON (1.x and 2.0 shapes), plus **custom sets**: plain lists (one MD5/SHA-1/SHA-256 per line, type detected by length) and CSV (`hash, hash_type, category, name, comment`). Several sets can be loaded at once, and each hit shows which set matched.
- **Import in the lab, not on scene.** VICS JSON files can be very large. A one-time import on the workstation compiles them into a compact lookup index on the drive. The index records each source file's name, date, record count and hash, and the **report states which hash set version was used**.
- **On scene:** files identified as media **by signature** are hashed MD5 + SHA-1 in a single read and looked up instantly. Each hit shows its **VIC category, as defined in the imported set**.
- **Honest limitation, shown in the UI:** **thumbnail cache and browser cache images are re-encoded copies, so they won't hash-match** the originals in Project VIC. They're still valuable visual leads: the examiner sees them in the gallery and selects them manually.
- **PhotoDNA:** VICS data can carry PhotoDNA values, but matching them needs Microsoft's licensed library. We leave a plug-in slot in case your agency has access through a licensed path.
- **Export:** selected media hits are written as **VICS JSON**, ready for Griffeye/VIC-compatible tools in the lab.
- **Speed:** user folders come first. Skip game install folders, Proton/Wine game directories, Flatpak runtimes, icon themes and `/usr` (configurable). Hashing streams in the background while the examiner reviews other results.
- **Gallery:** blurred by default, click to reveal, no autoplay.

---

## 10. Forensic soundness (unchanged principles, updated details)
1. **Read-only source access.** Images are parsed in user space. Mounted paths are checked for `ro` + journal-replay safety (ext4 `noload`, XFS `norecovery`; Btrfs mounted read-only can still be at risk, so check `ro,norecovery`/`rescue=nologreplay`). Live: `O_RDONLY` + `O_NOATIME` (as root).
2. **The target gets no writes**, except the keep-awake inhibitor (§5.1) and the unavoidable USB plug-in traces. We record **our drive's serial, VID/PID and plug-in time** so later examiners can separate our footprint from the suspect's.
3. **Hashes:** SHA-256 + MD5 + SHA-1, at triage time and at save time (§6.2).
4. **Manifest:** original path, inode, size, mode, uid/gid, MACB including crtime (via `statx`), and xattrs. This preserves Linux metadata on exFAT/NTFS drives.
5. **Audit log (D9): basic, not granular.** Start/end times (UTC), examiner, tool version, privilege method, memory result (captured or sidelined + reason), profile run, items saved, and the destination. Written with the report at close.
6. **Clock:** target time vs an examiner-entered trusted time, with the offset recorded.
7. **Tool identity** in every report: version, artifact-definition version, binary hash, hash-set version.

---

## 11. Architecture

```
FRONT-END (runs as the logged-in user)        WORKER (runs as root via sudo/pkexec, or user if no root)
┌─────────────────────────────┐   JSON pipe   ┌───────────────────────────────────────────────┐
│ Qt GUI (TUI fallback)       │◄────────────►│ Source layer: live │ mounted │ image │ ingest   │
│  • 3-question dashboard     │               │ Profiler: distro, desktop, homes, pkg system  │
│  • Access Assessment        │               │ Memory (AVML) → destination                   │
│  • Preview cache & gallery  │               │ Volatile collector (/proc, /sys, no target    │
│  • Selection basket         │               │   binaries)                                   │
│  • Save & Close             │               │ Artifact definitions (YAML) → parsers         │
└─────────────────────────────┘               │ Analyzers: access, credentials, red flags,    │
                                               │   Project VIC index                           │
                                               │ Preview cache (in-memory index + previews)    │
                                               │ Saver: re-read → hash → copy → verify         │
                                               │ Reporter: HTML/PDF/CSV/VICS JSON              │
                                               └───────────────────────────────────────────────┘
```

### 11.1 Stack
- **Python** engine, **Qt (PySide6)** GUI, **Textual** TUI fallback.
- **PyInstaller bundles built on an old glibc** (runs on nearly all distros), **x86_64 baseline**. CachyOS's own packages are optimized for newer CPUs, but our baseline build runs fine on those machines. aarch64 later.
- **The GUI runs as the user, the worker as root.** Root GUIs are blocked on Wayland, and the split also lets the worker ask the user's keyring for Chromium keys, as that user (§8).
- Bundled static helpers: **AVML**, busybox.

### 11.2 Engine foundation
Still a spike: **Fox-IT dissect** (leaning; AGPL is fine per D1) vs **dfVFS/libyal**. **Btrfs (including snapshots) and LUKS2 token parsing are now must-pass spike criteria**, alongside ext4 and E01.

### 11.3 Output on the task force drive
```
<destination>/cases/<case#>/
  <evidence#>_<device-description>_<UTC>/   ← ONE FOLDER PER DEVICE PER RUN (§4.1)
    case_info.json           ← entered fields, detected identifiers, verification time
    credentials/             ← this device's credentials: credentials.csv, wordlist.txt,
                               case_wordlist.txt, pairing_records/, adb_keys/, ssh_keys/
    audit.log                ← basic, written at close
    memory/                  ← streamed during step 3: image, hashes, kernel symbol material
    volatile/                ← mandatory
    access_assessment.json   ← mandatory
    luks_headers/            ← mandatory (small)
    collected/               ← selected items, paths preserved (tar or folder tree)
    manifest.jsonl           ← every saved item: triage hash, save hash, original metadata
    report/report.html       ← what was found + tagged/exported items + credentials
    exports/                 ← CSV/XLSX, VICS JSON
    SHA256SUMS               ← last thing written
  <evidence#>_<device-description>_<UTC>/   ← next device, same case: its own folder
```

### 11.4 Artifact definitions (KAPE-style YAML)
One file per artifact. It says where to look (with every path variant), how to parse, what to flag, and how it's tested. Adding an artifact means writing a definition, not changing code.

```yaml
id: steam_login_users
name: Steam accounts on this machine
category: gaming
priority: quick                 # quick | standard | full
question: of_interest           # of_interest | access | pull_now (dashboard grouping)
scope: per_user
collect:
  paths:
    - "{home}/.local/share/Steam/config/loginusers.vdf"                                   # native
    - "{home}/.steam/steam/config/loginusers.vdf"                                         # symlinked layout
    - "{home}/.var/app/com.valvesoftware.Steam/.local/share/Steam/config/loginusers.vdf"  # flatpak
  home_roots: ["/home", "/var/home", "/root"]   # /var/home for Bazzite / Fedora Atomic
  snapshots: false              # true = also look inside Btrfs snapshots
parse:
  parser: steam.vdf_loginusers
  version: 1
outputs: [account_identity]
flags:
  - rule: account_identity_found
tests: [corpus/bazzite-01/steam_login, corpus/cachyos-01/steam_login]
references:
  - "<documentation link used to validate the parser>"
limitations: "Lists accounts that logged in on this client. Doesn't prove who was at the keyboard."
```

**Profiles** are lists of definitions: **Quick** (ARTIFACTS.md, end), **Standard**, **Full**, **Custom** (a checkbox tree).

---

## 12. GUI

1. **Case setup** (§4.1): blank form every run, cross-check panel, destination drive (free-space check; warn on FAT32's 4 GB file limit), **must-check verification box**. START is disabled until it's complete.
2. **Privilege** prompt (§4).
3. **Memory**: progress bar with time remaining. Meanwhile the **instant snapshot** shows: encryption banner, disks, users, OS.
4. **Dashboard, organized around the three questions:**
   - **Of interest?** Red flags (hash hits, P2P, Tor, wallets, wipers, comms, gaming chat), each linking to its evidence. Also a "context" strip showing facts that may clear a user (e.g. multiple users, remote access tools, recent installs).
   - **Get back in?** Access Assessment cards (§7.2), plus a credentials panel (§8).
   - **Pull now?** The preview cache by category, the gallery, search, and the selection basket.
5. **Preview** anything: SQLite rows, text, images (blurred), file metadata, and its source path + record location.
6. **Basket → Save & Close** (§6).

---

## 13. Testing and validation (corpus updated for D6)

Scripted reference VMs with planted activity. The planting script **is** the ground truth:

| VM | Why |
|---|---|
| **CachyOS** KDE, Btrfs + snapshots, LUKS2 | Top target. Custom kernel memory test. |
| **Ubuntu 24.04** GNOME, ext4, snap Firefox, LUKS | Top target |
| **Fedora** Workstation, Btrfs, LUKS2 **with TPM2 enrollment** (virtual TPM) | Tests access assessment |
| **Pop!_OS** COSMIC, LUKS default | Top target, new desktop |
| **Bazzite** KDE, Btrfs, `/var/home`, Flatpak Steam/Discord, Distrobox | Immutable layout |
| SteamOS (or a real Steam Deck if available) | No-sudo path |
| A dual-boot disk with a BitLocker partition | Disk inventory, BitLocker detection |

Planted content includes Steam login, Discord, a Wine prefix with a Windows P2P client, OBS recordings, Minecraft chat logs, a VeraCrypt container, a KeePassXC database, Firefox/Chrome saved logins, a test crypto wallet, torrents, USB events, and benign test images standing in for VIC hits (a test VICS file with their hashes).

Each release runs against the corpus. Results feed the **validation report**.

---

## 14. Handling
- **Remote and cloud locations** (mounted shares, rclone remotes, sync folders) are flagged separately in the results, so it's clear what's local and what's off-device. The tool itself never connects out to any service.
- **Examiner wellness:** blurred gallery, no autoplay.
- **Neutral presentation:** the dashboard shows exculpatory context as well (multiple users, remote access software, malware indicators).

---

## 15. Built to be audited

So your later audit is a review rather than an excavation:
- **Traceability:** each artifact definition carries its references and a **test-case ID** from the corpus, and every finding records its source path, record location and **parser version**.
- **Pinned dependencies + an SBOM** (software bill of materials) for every release.
- **Reproducible builds:** CI builds from a tagged commit, and the binary hash is published with the release.
- **The validation report** is produced automatically from corpus runs (§13).
- **Architecture notes** kept in-repo, one module = one responsibility, and no hidden network access (the tool makes **zero** outbound connections).
- **Known limitations** documented per artifact.

---

## 16. Open decisions

| # | Question | Recommendation |
|---|---|---|
| O1 | Windows build for lab use (images/collections) in v1? | Yes if the spike picks dissect |

---

## 17. Roadmap (re-ordered for the live, on-scene priority)

| Phase | Scope |
|---|---|
| **0. Foundations** | Reference corpus (CachyOS, Ubuntu, Fedora+TPM, Pop!_OS, Bazzite), engine spike (Btrfs, LUKS2 tokens, ext4, E01), BTF-based symbol test for memory, artifact schema |
| **1. Live core (CLI)** | Case setup, privilege ladder, instant snapshot, **memory capture with sidelining**, volatile collection, **Access Assessment**, **credential extraction + decryption (plain text) + case credential pool + wordlist**, pool used for sudo, core artifacts, preview cache, select + save + verify, basic audit log, keep-awake, HTML scan report |
| **2. GUI** | Three-question dashboard, previews, selection basket, Save & Close guard, pool panel (manual entries, provenance, "what it unlocked") |
| **3. LE content** | Project VIC import + matching + gallery + VICS export, gaming artifacts, comms, P2P, crypto, Btrfs snapshot previews |
| **4. Dead box** | Mounted paths, E01/raw images, LUKS with key/passphrase, dual-disk systems, Windows lab build |
| **5. Breadth** | TUI fallback, Nobara/SteamOS/Garuda/Mint specifics, UAC ingest, aarch64 |
| **6. Release** | Validation report, SBOM, user guide, training scenario, **audit package** |

---

## 18. Risks

| Risk | Mitigation |
|---|---|
| Memory symbols unavailable for custom/rolling kernels | Collect BTF + kallsyms + config. Test BTF-based symbol generation in Phase 0. |
| Kernel lockdown blocks memory | Detect up front, sideline cleanly, rely on other access paths |
| Huge game folders slow hashing | Default exclusions, user folders first, background hashing |
| Live files change between triage and save | Hash both times, record both, explain in the report |
| App crash or battery loss before save | Keep the laptop on power. Keep-awake stops sleep. The memory image is already on the drive. |
| Distro drift (rolling releases, immutable layouts) | Templated paths, profiler-driven definitions, regular corpus refresh |
| Court challenge to methodology | Corpus validation, documented footprint, audit package (§15) |
