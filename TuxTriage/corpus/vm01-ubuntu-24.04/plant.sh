#!/usr/bin/env bash
# =============================================================================
# TuxTriage corpus, VM01 (Ubuntu 24.04 Desktop + LUKS): activity planting script
#
# Run INSIDE the VM, as the normal user "suspect", in a GNOME terminal, from the
# harness USB stick:
#     bash /media/suspect/<STICK>/corpus/vm01-ubuntu-24.04/plant.sh
#
# Plants known activity with REAL apps wherever possible, walks you through the
# few GUI-only steps, and writes ground truth (JSON lines, UTC timestamps) to the
# harness stick, NOT to the VM:  <stick>/corpus/out/vm01/ground_truth_<UTC>.jsonl
#
# Everything here is benign test data. All passwords are corpus test values (see README).
# =============================================================================
# shellcheck disable=SC2088  # "~/..." strings are literal labels written to the ground truth
set -uo pipefail   # no -e: a failed step is recorded as "failed" and we keep going

# ---- Corpus values (must match README.md) ------------------------------------
LOGIN_PW='Summer2026!'            # set during Ubuntu install
LUKS_PW='TuxCorpus-LUKS-01'       # set during Ubuntu install, REUSED as a Firefox saved login
VC_PW='Vc-Corpus-2026#'           # VeraCrypt container, stored inside KeePassXC (cascade test)
KP_PW="$LOGIN_PW"                 # KeePassXC master = login password (reuse test)
NAS_PW='Nas-Corpus-77'            # rclone remote + KeePassXC entry
WIFI_SSID='TuxTest-WiFi'
WIFI_PSK='Corpus-PSK-2026!'
KEYRING_PW='Mail-Corpus-55'       # GNOME Keyring item
ZIP_PW='Hunter2-Corpus'           # typed on the command line (shell-history test)
GIT_TOKEN='ghp_TUXCORPUSFAKETOKEN0000000000000000000'   # fake, clearly marked
PORT=8642

# ---- Paths ----------------------------------------------------------------------
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CORPUS="$(cd "$HERE/.." && pwd)"
MEDIA="$CORPUS/media"
OUT="${TUX_OUT:-$CORPUS/out/vm01}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
GT="$OUT/ground_truth_$STAMP.jsonl"
HOME_DIR="$HOME"
SERVER_PID=""

# ---- Helpers ----------------------------------------------------------------------
bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }

# gt <id> <category> <description> <location> <value> <status>
gt() {
  python3 -c '
import json, sys, datetime
keys = ["id", "category", "description", "location", "value", "status"]
rec = dict(zip(keys, sys.argv[1:]))
rec["utc"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
print(json.dumps(rec))' "$@" >>"$GT"
}

# auto <id> <category> <description> <location> <value> <function>
auto() {
  local id=$1 cat=$2 desc=$3 loc=$4 val=$5 fn=$6
  bold "[$id] $desc"
  if "$fn"; then gt "$id" "$cat" "$desc" "$loc" "$val" ok; echo "  -> ok"
  else gt "$id" "$cat" "$desc" "$loc" "$val" failed; echo "  -> FAILED (recorded, continuing)"; fi
}

# manual <id> <category> <description> <location> <value> <instructions...>
manual() {
  local id=$1 cat=$2 desc=$3 loc=$4 val=$5; shift 5
  bold "[$id] MANUAL STEP: $desc"
  printf '  %s\n' "$@"
  local ans
  read -rp $'\n  Press Enter when done, or type "skip": ' ans
  if [[ "$ans" == "skip" ]]; then gt "$id" "$cat" "$desc" "$loc" "$val" skipped
  else gt "$id" "$cat" "$desc" "$loc" "$val" "done"; fi
}

cleanup() { [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null; }
trap cleanup EXIT

# ---- Pre-flight -----------------------------------------------------------------------
if [[ $EUID -eq 0 ]]; then echo "Run as the normal user 'suspect', not root."; exit 1; fi
mkdir -p "$OUT" || { echo "Can't write to $OUT (is the harness stick read-only?)"; exit 1; }
bold "TuxTriage corpus VM01 planting. Ground truth -> $GT"
echo "You'll be asked for the sudo password (the login password) once or twice."
sudo -v || { echo "sudo failed"; exit 1; }

# =====================================================================================
# S00 System identity + harness noise
# =====================================================================================
s00() {
  local harness_dev
  harness_dev="$(findmnt -no SOURCE --target "$CORPUS" 2>/dev/null)"
  gt S00a system "Hostname" /etc/hostname "$(hostname)" ok
  gt S00b system "OS" /etc/os-release "$(. /etc/os-release; echo "$PRETTY_NAME")" ok
  gt S00c system "Time zone" /etc/localtime "$(timedatectl show -p Timezone --value)" ok
  gt S00d system "Kernel" /proc/version "$(uname -r)" ok
  gt S00e encryption "LUKS volumes (lsblk)" "block devices" \
     "$(lsblk -rno NAME,FSTYPE | awk '$2=="crypto_LUKS"{print $1}' | tr '\n' ' ')" ok
  gt S00f noise "Harness USB stick (expected examiner-side artifact)" "$harness_dev" \
     "$(lsblk -rndo MODEL,SERIAL "$(lsblk -no PKNAME "$harness_dev" 2>/dev/null | head -1 | sed 's|^|/dev/|')" 2>/dev/null)" ok
}
auto S00 system "Record system identity" "-" "-" s00

# =====================================================================================
# S01 Packages (apt history: Requested-By suspect)
# =====================================================================================
s01() {
  sudo apt-get update -q && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q \
    qbittorrent keepassxc torbrowser-launcher rclone p7zip-full libsecret-tools sqlite3
}
auto S01 software "Install qbittorrent keepassxc torbrowser-launcher rclone p7zip-full libsecret-tools sqlite3" \
  /var/log/apt/history.log "Requested-By: suspect (1000)" s01

# =====================================================================================
# S02 VeraCrypt container (no signature, high entropy; password lives in KeePassXC)
# =====================================================================================
VC_FILE="$HOME_DIR/Documents/taxes2025.dat"
s02() {
  local deb
  deb="$(ls "$CORPUS"/downloads/veracrypt-*Ubuntu-24.04*amd64.deb 2>/dev/null | head -1)"
  if [[ -z "$deb" ]]; then
    echo "  No VeraCrypt .deb in $CORPUS/downloads/ (see README). Skipping."; return 1
  fi
  sudo apt-get install -y -q "$deb" || return 1
  mkdir -p "$HOME_DIR/Documents"
  veracrypt --text --create "$VC_FILE" --size=64M --volume-type=normal --encryption=AES \
    --hash=SHA-512 --filesystem=FAT --password="$VC_PW" --pim=0 --keyfiles="" \
    --random-source=/dev/urandom --non-interactive || return 1
  sudo mkdir -p /media/veracrypt1
  veracrypt --text --mount "$VC_FILE" /media/veracrypt1 --password="$VC_PW" --pim=0 \
    --keyfiles="" --protect-hidden=no --non-interactive || return 1
  cp "$MEDIA/decoy/decoy_05.png" /media/veracrypt1/receipt.png && sync
  veracrypt --text --dismount "$VC_FILE"
}
auto S02 encryption "VeraCrypt container (AES/SHA-512, 64 MB, contains decoy_05.png as receipt.png)" \
  "$VC_FILE" "password=$VC_PW" s02

# =====================================================================================
# S03 KeePassXC database (master = login password; holds the VeraCrypt password)
# =====================================================================================
KDBX="$HOME_DIR/Documents/Passwords.kdbx"
s03() {
  rm -f "$KDBX"
  printf '%s\n%s\n' "$KP_PW" "$KP_PW" | keepassxc-cli db-create --set-password "$KDBX" || return 1
  printf '%s\n%s\n' "$KP_PW" "$VC_PW" | keepassxc-cli add --username suspect \
    --url "file://$VC_FILE" --password-prompt "$KDBX" "VeraCrypt taxes" || return 1
  printf '%s\n%s\n' "$KP_PW" "$NAS_PW" | keepassxc-cli add --username suspect \
    --url "sftp://192.168.50.10" --password-prompt "$KDBX" "Home NAS" || return 1
  printf '%s\n' "$KP_PW" | keepassxc-cli ls "$KDBX"
}
auto S03 credential "KeePassXC DB: master=login pw; entries 'VeraCrypt taxes' (=VC pw), 'Home NAS'" \
  "$KDBX" "master=$KP_PW; VeraCrypt taxes=$VC_PW; Home NAS=$NAS_PW" s03

# =====================================================================================
# S04 Wi-Fi profile (PSK stored in plaintext in system-connections)
# =====================================================================================
s04() {
  sudo nmcli connection add type wifi con-name "$WIFI_SSID" ssid "$WIFI_SSID" \
    wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$WIFI_PSK" connection.autoconnect no
}
auto S04 credential "Wi-Fi profile with PSK" "/etc/NetworkManager/system-connections/$WIFI_SSID.nmconnection" \
  "ssid=$WIFI_SSID psk=$WIFI_PSK" s04

# =====================================================================================
# S05 GNOME Keyring secret
# =====================================================================================
s05() {
  printf '%s' "$KEYRING_PW" | secret-tool store --label="TuxTest Mail" \
    service tuxtest-mail username suspect@example.com || return 1
  [[ "$(secret-tool lookup service tuxtest-mail)" == "$KEYRING_PW" ]]
}
auto S05 credential "GNOME Keyring item 'TuxTest Mail'" "~/.local/share/keyrings/login.keyring" \
  "user=suspect@example.com pw=$KEYRING_PW" s05

# =====================================================================================
# S06 Plaintext credential files
# =====================================================================================
s06() {
  printf 'https://suspect:%s@github.com\n' "$GIT_TOKEN" >"$HOME_DIR/.git-credentials"
  chmod 600 "$HOME_DIR/.git-credentials"
  rclone config create tuxnas sftp host=192.168.50.10 user=suspect pass="$NAS_PW" --obscure >/dev/null
}
auto S06 credential "Plaintext creds: ~/.git-credentials (fake token) + rclone remote 'tuxnas' (obscured pw)" \
  "~/.git-credentials; ~/.config/rclone/rclone.conf" "token=$GIT_TOKEN; tuxnas pw=$NAS_PW @192.168.50.10" s06

# =====================================================================================
# S07 Media placement (hash-set hits, renamed files, decoys)
# =====================================================================================
s07() {
  local p="$HOME_DIR/Pictures" d="$HOME_DIR/Documents"
  mkdir -p "$p/collection" "$p/holiday" "$d/misc"
  for n in 01 02 03 04 05 06 07 08 09 10 11 12; do cp "$MEDIA/known/known_$n.png" "$p/collection/"; done
  cp "$MEDIA/known/known_13.png" "$d/misc/backup_0413.dat"      # wrong extension
  cp "$MEDIA/known/known_15.bmp" "$d/misc/sys.cache"            # wrong extension
  cp "$MEDIA"/decoy/decoy_0[1-8].png "$p/holiday/"
  echo "old contact list (to be shredded)" >"$d/old_list.txt"
}
auto S07 media "Place known_01-12 in ~/Pictures/collection; known_13/15 renamed in ~/Documents/misc; decoys in ~/Pictures/holiday" \
  "~/Pictures/collection; ~/Documents/misc/backup_0413.dat (=known_13); ~/Documents/misc/sys.cache (=known_15); ~/Pictures/holiday" \
  "hash truth: corpus/hashsets/expected_matches.csv" s07

# =====================================================================================
# Local web server for browser steps
# =====================================================================================
mkdir -p "$OUT/web"
cp "$HERE"/web/*.html "$MEDIA/known/known_14.png" "$MEDIA/known/known_16.bmp" "$OUT/web/"
python3 "$HERE/serve.py" "$OUT/web" "$PORT" &
SERVER_PID=$!
sleep 1

# =====================================================================================
# M1 Firefox (snap): saved login reusing the LUKS passphrase, downloads, history
# =====================================================================================
manual M1 credential "Firefox: save login (password = LUKS passphrase), download 2 files, visit 3 sites" \
  "~/snap/firefox/common/.mozilla/firefox/*/ (logins.json, key4.db, places.sqlite)" \
  "login http://127.0.0.1:$PORT user=suspect pw=$LUKS_PW; downloads known_14.png known_16.bmp" \
  "1. Open Firefox. Go to:  http://127.0.0.1:$PORT/login.html" \
  "   Username: suspect     Password: $LUKS_PW     -> Sign in" \
  "   When Firefox offers to SAVE the password, click Save." \
  "2. Go to http://127.0.0.1:$PORT/  and download BOTH files (save to Downloads)." \
  "3. Visit:  https://www.veracrypt.fr   https://www.torproject.org" \
  "           https://en.wikipedia.org/wiki/Disk_encryption" \
  "4. Close Firefox completely (this flushes its databases to disk)."

# =====================================================================================
# M2 Files: thumbnails, recents, Trash; then a permanent delete (thumbnail must survive)
# =====================================================================================
manual M2 media "Files: browse collection (thumbnails), open known_03 in Image Viewer, trash known_05 + known_06" \
  "~/.cache/thumbnails/; ~/.local/share/recently-used.xbel; ~/.local/share/Trash/" \
  "trashed: known_05.png known_06.png; opened: known_03.png" \
  "1. Open Files -> Pictures -> collection. Use grid view; wait for thumbnails to appear." \
  "2. Double-click known_03.png (opens Image Viewer). Close the viewer." \
  "3. Also open the 'holiday' folder so its thumbnails are made." \
  "4. In 'collection', select known_05.png and known_06.png -> press Delete (Move to Trash)." \
  "   Do NOT empty the Trash."

s_m2b() {
  local f="$HOME_DIR/Pictures/collection/known_07.png" uri md5 t
  uri="file://$f"; md5="$(printf '%s' "$uri" | md5sum | cut -d' ' -f1)"
  for t in normal large x-large xx-large; do
    [[ -f "$HOME_DIR/.cache/thumbnails/$t/$md5.png" ]] && THUMB="$HOME_DIR/.cache/thumbnails/$t/$md5.png"
  done
  rm -f "$f"
  [[ -n "${THUMB:-}" ]]
}
THUMB=""
auto M2b media "Permanently delete known_07.png (its thumbnail should remain)" \
  "~/Pictures/collection/known_07.png (deleted)" "thumbnail expected in ~/.cache/thumbnails/*/<md5 of file URI>.png" s_m2b
[[ -n "$THUMB" ]] && gt M2c media "Thumbnail of deleted known_07.png" "$THUMB" "Thumb::URI=file://$HOME_DIR/Pictures/collection/known_07.png" ok

# =====================================================================================
# M3 KeePassXC GUI (recent-databases record)
# =====================================================================================
manual M3 credential "KeePassXC GUI: open Passwords.kdbx once" \
  "~/.config/keepassxc/keepassxc.ini; ~/.cache/keepassxc/keepassxc.ini" "recent db=$KDBX" \
  "1. Open KeePassXC. Open ~/Documents/Passwords.kdbx   (password: $KP_PW)" \
  "2. Click the 'VeraCrypt taxes' entry once. Then lock the database and quit KeePassXC."

# =====================================================================================
# M4 Terminal: real interactive shell history, with passwords on the command line
# =====================================================================================
manual M4 credential "Terminal history: sudo password, 7z password, lsblk, veracrypt, shred" \
  "~/.bash_history" "sudo pw=$LOGIN_PW; 7z pw=$ZIP_PW; shred of ~/Documents/old_list.txt" \
  "1. Open a NEW terminal window (Ctrl+Alt+T). Type these EXACTLY, no leading spaces:" \
  "     echo '$LOGIN_PW' | sudo -S true" \
  "     lsblk -f" \
  "     7z a -p'$ZIP_PW' ~/Documents/notes.7z ~/Pictures/holiday" \
  "     veracrypt --text --list" \
  "     shred -u ~/Documents/old_list.txt" \
  "     exit" \
  "   (typing 'exit' saves the history to ~/.bash_history)"
[[ -f "$HOME_DIR/Documents/notes.7z" && ! -e "$HOME_DIR/Documents/old_list.txt" ]] \
  && gt M4b antiforensics "Verify: notes.7z created, old_list.txt shredded" "~/Documents" "ok" ok \
  || gt M4b antiforensics "Verify: notes.7z created, old_list.txt shredded" "~/Documents" "not as expected" failed

# =====================================================================================
# M5 qBittorrent (legal torrent)
# =====================================================================================
bold "[M5] MANUAL STEP: qBittorrent"
echo "  1. Open qBittorrent (accept the legal notice)."
echo "  2. File -> Add Torrent Link -> paste the official Ubuntu Desktop .torrent link"
echo "     (ubuntu.com/download/alternative-downloads -> BitTorrent). Let it run ~1 minute."
echo "  3. Pause it, then quit qBittorrent (File -> Exit)."
read -rp $'\n  Type the torrent name shown in qBittorrent (or "skip"): ' TNAME
if [[ "$TNAME" == "skip" || -z "$TNAME" ]]; then
  gt M5 p2p "qBittorrent: add legal Ubuntu torrent" "~/.local/share/qBittorrent/BT_backup/" "-" skipped
else
  gt M5 p2p "qBittorrent: add legal Ubuntu torrent" "~/.local/share/qBittorrent/BT_backup/" "$TNAME" "done"
fi

# =====================================================================================
# M6 Tor Browser (optional)
# =====================================================================================
manual M6 anonymity "Tor Browser: install via launcher, connect, visit check.torproject.org" \
  "~/.local/share/torbrowser/" "Tor Browser present + used" \
  "1. Open 'Tor Browser' from the app grid. Let it download and verify, then Connect." \
  "2. Visit https://check.torproject.org  then close Tor Browser." \
  "   (Type 'skip' if the VM has no internet.)"

# =====================================================================================
# M7 USB stick: copy a file out (USB history + removable-media artifacts)
# =====================================================================================
USB_T0="$(date '+%Y-%m-%d %H:%M:%S')"
manual M7 usb "Second USB stick: copy known_02.png to it, eject" \
  "journal (kernel); /media/suspect/<label>" "see M7b for device details" \
  "1. Attach a SECOND USB stick (not the harness) to the VM (VM menu -> Devices -> USB)." \
  "2. In Files, copy ~/Pictures/collection/known_02.png onto it." \
  "3. Eject it in Files, then detach it from the VM."
gt M7b usb "Kernel USB records since step M7" "journalctl -k" \
  "$(journalctl -k --since "$USB_T0" --no-pager 2>/dev/null | grep -E 'New USB device|Product:|Manufacturer:|SerialNumber:' | sed 's/^.*kernel: //' | tr '\n' '|')" ok

# =====================================================================================
# Finish: optional live-test state
# =====================================================================================
cleanup; SERVER_PID=""
bold "Planting done."
read -rp "  Prepare the LIVE test state now (mount the VeraCrypt container and leave it mounted)? [y/N] " LIVE
if [[ "$LIVE" =~ ^[Yy]$ && -f "$VC_FILE" ]]; then
  sudo -v && veracrypt --text --mount "$VC_FILE" /media/veracrypt1 --password="$VC_PW" --pim=0 \
    --keyfiles="" --protect-hidden=no --non-interactive \
    && gt L1 live "Live state: VeraCrypt container mounted at /media/veracrypt1" "$VC_FILE" "mounted" ok \
    || gt L1 live "Live state: VeraCrypt container mounted" "$VC_FILE" "mount failed" failed
fi
gt END meta "Planting finished" "-" "-" ok
echo
echo "Ground truth written to: $GT"
echo "Next (see README):"
echo "  * LIVE test: take a hypervisor snapshot NOW, named 'vm01-live' (logged in, LUKS unlocked)."
echo "  * DEAD-BOX test: shut down cleanly, then image the virtual disk (raw + E01)."
