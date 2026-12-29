# VM01: Ubuntu 24.04 Desktop + LUKS

The first reference system. It proves the corpus pipeline (install → plant → record ground truth → image) on the most common, best-documented distro. It also exercises TuxTriage's top priorities: **encryption, credentials, password reuse, and artifacts of interest.**

## What it tests

| Priority | Planted | Expected TuxTriage result |
|---|---|---|
| Encryption | LUKS full-disk encryption (installer) | Access Assessment: LUKS2, passphrase keyslot, unlocked now (live) |
| Encryption software | VeraCrypt installed + container `~/Documents/taxes2025.dat` (no signature) | Flags VeraCrypt, and the container as a high-entropy file |
| Credentials | Firefox saved login, KeePassXC DB, GNOME Keyring item, Wi-Fi PSK, `.git-credentials`, rclone remote, passwords in `.bash_history` | All shown in plain text, credentials CSV + wordlist |
| **Password reuse / cascade** | LUKS passphrase = Firefox saved password. Login password = typed in history = KeePassXC master. KeePassXC entry = VeraCrypt password. | Pool verifies the LUKS passphrase against the header, opens KeePassXC, then the VeraCrypt container |
| Hash hits | 12 VIC hits in `~/Pictures/collection`, 2 renamed (`.dat`, `.cache`), 2 downloaded via Firefox | Matches per `hashsets/expected_matches.csv`. Renamed files found by signature. |
| Deleted evidence | known_05/06 in Trash. known_07 **permanently deleted** but its thumbnail remains. | Trash entries with original paths. A thumbnail with the original URI. |
| Activity | Recent files, Image Viewer, downloads, browsing (VeraCrypt/Tor/encryption sites), qBittorrent (legal Ubuntu torrent), Tor Browser | Shown in the relevant categories |
| Anti-forensics | `shred -u` in history | Flagged |
| USB | Second stick: file copied out | USB history: VID/PID/serial (see ground truth M7b) |
| Snap paths | Firefox is a snap | Found under `~/snap/firefox/...` |

## Corpus values (test-only)

| What | Value |
|---|---|
| Computer name | `tux-ubuntu01` |
| Your name / username | `Test Suspect` / `suspect` |
| Login password | `Summer2026!` |
| LUKS passphrase | `TuxCorpus-LUKS-01` |
| VeraCrypt container password | `Vc-Corpus-2026#` |
| KeePassXC master | `Summer2026!` (same as login) |
| Wi-Fi | SSID `TuxTest-WiFi`, PSK `Corpus-PSK-2026!` |
| GNOME Keyring item | `TuxTest Mail` / `Mail-Corpus-55` |
| rclone / NAS | `tuxnas` → `192.168.50.10`, `Nas-Corpus-77` |
| 7z archive | `Hunter2-Corpus` |
| Time zone | `America/New_York` (deliberately not UTC) |

## What you need
- Any hypervisor: **VirtualBox, VMware Workstation, Hyper-V or KVM/virt-manager**
- VM: 2 vCPU, 4 GB RAM, **40 GB disk**, **UEFI firmware**, internet access
- Ubuntu **24.04.x Desktop** ISO (ubuntu.com)
- **Two USB sticks** (or USB passthrough):
  1. **Harness stick** (any filesystem Linux can write, e.g. exFAT), with this repo's `corpus/` folder on it
  2. **Test stick**, used in step M7
- The **VeraCrypt .deb for Ubuntu 24.04 (amd64)** from veracrypt.fr, saved into `corpus/downloads/` on the harness stick

## Steps

### 1. Install Ubuntu (about 15 min)
In the installer:
1. Language English, keyboard US. **Interactive installation**, **Default selection**. Don't install third-party software.
2. **Erase disk and install Ubuntu** → **Advanced features** → **Use LVM and encryption**. Passphrase: `TuxCorpus-LUKS-01`.
3. Time zone: **New York**.
4. Name `Test Suspect`, computer name `tux-ubuntu01`, username `suspect`, password `Summer2026!`, **Require my password to log in**.
5. On first boot: skip Ubuntu Pro and online accounts. **Don't** run the software updater yet (the script runs apt).

### 2. Take a snapshot: `vm01-clean`
This lets you re-run planting from a clean state if anything goes wrong.

### 3. Plant activity (about 30–40 min)
1. Log in as `suspect`. Attach the **harness stick** to the VM.
2. Open a terminal (Ctrl+Alt+T) and run (adjust the stick's mount name):
   ```
   bash /media/suspect/<STICK>/corpus/vm01-ubuntu-24.04/plant.sh
   ```
3. Follow the prompts. Automated steps run by themselves. Manual steps (Firefox, Files, KeePassXC, terminal commands, qBittorrent, Tor Browser, USB) tell you exactly what to do, and you press Enter when done. Type `skip` for any step you can't do. It's recorded as skipped.
4. Ground truth is written to the **harness stick**: `corpus/out/vm01/ground_truth_<UTC>.jsonl`. Nothing from the harness is left on the VM except the expected traces (below).

### 4. Capture the test states
1. **Live state:** when the script asks, answer **y** to leave the VeraCrypt container mounted. Then take a hypervisor snapshot named **`vm01-live`** (logged in, LUKS unlocked, VeraCrypt mounted). Live TuxTriage runs are tested against this snapshot.
2. **Dead-box image:** shut down cleanly. Convert the virtual disk to raw, then make an E01:
   - `qemu-img convert -O raw <disk>.vdi|.vmdk|.vhdx|.qcow2 vm01.raw` (qemu-img also runs on Windows), then
   - FTK Imager → *Create Disk Image* → *Image File* → `vm01.raw` → E01, **or** `ewfacquire vm01.raw`
   - Record the image hashes in `corpus/out/vm01/image_hashes.txt` on the stick.
3. Bring `corpus/out/vm01/` back and commit the ground truth file to the repo (`corpus/results/vm01/`). It contains only corpus test values. **Don't commit the disk images.** Keep those on lab storage.

## Expected harness traces (not "suspect" activity)
- The harness stick's USB plug-in record (ground truth **S00f** gives its model and serial)
- `bash /media/suspect/.../plant.sh` in `~/.bash_history`
- A local web server on `127.0.0.1:8642`, visible in Firefox history
- Packages installed by the script appear in apt history as `Requested-By: suspect`. That's intended: it's the "suspect" installing software.

## Known first-run checks
These steps use exact command-line flags that haven't yet been tried on a live VM. If one shows **FAILED**, note the error and we'll fix the script:
- VeraCrypt `--create` / `--mount` flags (S02)
- `keepassxc-cli` password prompts via pipe (S03)
- `rclone config create ... --obscure` (S06)
