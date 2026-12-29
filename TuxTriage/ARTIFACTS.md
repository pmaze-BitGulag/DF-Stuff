# TuxTriage: Artifact Catalog (draft v0.3)

The working list of what the tool should collect and parse, grouped by investigative question. It feeds directly into the YAML artifact definitions (see [PLANNING.md](PLANNING.md) §11.4).

**On-scene priority order:** encryption → encryption software → credentials → artifacts of interest. The sections most directly about "can we get back in?" are **§11 (encryption)** and **§22 (credentials and access recovery)**.

**Conventions**
- `~` = each user's home directory (we iterate over every home, including `/root`). On **immutable distros (Bazzite, Fedora Atomic)** homes are under **`/var/home`**, and `/home` is a symlink to it.
- **[snap]** / **[flatpak]**: the app commonly runs sandboxed, so we also check `~/snap/<app>/…` and `~/.var/app/<app-id>/…`.
- **[rot]**: rotated/compressed copies exist (`.1`, `.2.gz`…). Collect and parse them all.
- **[live]**: live mode only.
- **Q** marks an item for the **Quick** on-scene profile.
- **Btrfs snapshots:** for key user files (shell history, browser DBs, recents), also check earlier versions inside Snapper (`/.snapshots/*/snapshot/`, `/home/.snapshots/`) and Timeshift (`/timeshift-btrfs/snapshots/`, `/timeshift/snapshots/`) snapshots. See §1.
- Paths vary by distro and version. Each item still has to be confirmed against the reference corpus before release.

---

## 1. System identity and configuration
| Artifact | Location(s) | Why it matters |
|---|---|---|
| Hostname **Q** | `/etc/hostname`, `/etc/hosts` | Identifies the box |
| OS / distro / version **Q** | `/etc/os-release`, `/etc/lsb-release`, `/etc/*-release`, `/etc/debian_version` | Drives which definitions apply |
| Time zone **Q** | `/etc/timezone`, `/etc/localtime` (symlink target or TZif data) | Every timestamp interpretation |
| Install date | Root FS creation time (superblock), `/var/log/installer/`, earliest dpkg/dnf log, `/etc/machine-id` file times, `lost+found` crtime | Ownership timeline |
| Kernel versions | `/boot/vmlinuz-*`, `/boot/config-*`, `/boot/System.map-*`, `/lib/modules/` | Memory analysis symbols, update history |
| Machine ID | `/etc/machine-id` (also appears in journal file names) | Correlation |
| **Every disk and partition Q** | `/sys/block/*`, partition tables, filesystem/encryption signatures (mounted or not) | Gaming rigs: several drives, dual-boot Windows, Steam libraries on other disks |
| **Btrfs snapshots Q** | Snapper `/.snapshots/` (+ `info.xml` with dates), `/home/.snapshots/`, Timeshift `/timeshift-btrfs/`, `/timeshift/`, `btrfs subvolume list` [live] | **Earlier versions of files and files deleted since.** Common on CachyOS, Garuda, openSUSE. Flag count and date range on scene. |
| Disks / mounts config **Q** | `/etc/fstab`, `/etc/crypttab`, `/etc/mdadm/mdadm.conf`, LVM metadata | Finding other volumes and encryption |
| Boot / shutdown history | `wtmp` reboot records, journal boot IDs, `/var/log/boot.log` | Activity windows |
| Display / monitor config | `/var/log/Xorg.0.log`, `~/.local/share/xorg/Xorg.0.log`, `~/.config/monitors.xml` | Attached displays and projectors |
| Locale / keyboard | `/etc/default/locale`, `/etc/default/keyboard`, `/etc/vconsole.conf` | User language |

## 2. Users and accounts
| Artifact | Location(s) | Why it matters |
|---|---|---|
| Local accounts **Q** | `/etc/passwd`, `/etc/shadow` (hash type, last change, lock state; **not** cracking), `/etc/group` | Who exists |
| Admin rights **Q** | `sudo`/`wheel`/`admin` groups, `/etc/sudoers`, `/etc/sudoers.d/*` | Who controls the box |
| Account metadata | `/var/lib/AccountsService/users/*` (GNOME: real name, icon, last session), `/var/lib/AccountsService/icons/` | User photos and identity |
| Last-used login (display manager) | LightDM `/var/lib/lightdm/.cache/…`, GDM `/var/lib/gdm3/…`, SDDM `/var/lib/sddm/state.conf` | Who used it last |
| Home directory inventory **Q** | `/home/*`, `/root`, plus homes defined in `passwd` that live elsewhere | Scope |
| Encrypted homes | `/home/.ecryptfs/*`, `~/.ecryptfs/`, fscrypt policies, systemd-homed `*.home` images | Locked data |

## 3. Logins and authentication
| Artifact | Location(s) | Why it matters |
|---|---|---|
| Successful logins **Q** | `/var/log/wtmp` [rot], newer: `/var/lib/wtmpdb/wtmp.db` (SQLite) | Who was on, when |
| Failed logins | `/var/log/btmp` [rot] | Brute-force, wrong passwords |
| Last login per user | `/var/log/lastlog` (sparse), newer: `/var/lib/lastlog/lastlog2.db` | Quick summary |
| Current sessions | `/run/utmp` [live], `loginctl` data from `/run/systemd/sessions/` [live] | Who's on right now |
| Auth log **Q** | `/var/log/auth.log` (Debian family) / `/var/log/secure` (RHEL family) [rot] | sudo, su, ssh, polkit, screen unlocks |
| systemd journal **Q** | `/var/log/journal/<machine-id>/*.journal` (persistent), `/run/log/journal/` [live] | Everything. Binary format, needs a parser. |
| SSH server logins | auth log / journal (`sshd`) | Remote access, source IPs |
| sudo usage | auth log / journal, `/var/log/sudo.log` if configured, `/var/lib/sudo/ts/` | Privileged commands, with the command line |

## 4. Command history
| Artifact | Location(s) | Why it matters |
|---|---|---|
| Bash **Q** | `~/.bash_history`. If `HISTTIMEFORMAT` was set, `#<epoch>` lines give timestamps | Typed commands |
| Zsh **Q** | `~/.zsh_history`, `~/.histfile` (extended format has timestamps and durations) | Typed commands |
| Fish | `~/.local/share/fish/fish_history` (YAML-like, with timestamps) | Typed commands |
| Other REPLs | `~/.python_history`, `~/.node_repl_history`, `~/.mysql_history`, `~/.psql_history`, `~/.sqlite_history`, `~/.rediscli_history` | Tool usage |
| Vim | `~/.viminfo` (file marks, edited-file list, search and command history) | Files edited, including deleted ones |
| less | `~/.lesshst` | Search terms |
| wget | `~/.wget-hsts` | Hosts downloaded from |
| **Unsaved history in open shells** [live] | List of running shells per user from `/proc/*/` | History in memory, not on disk. Flag it and capture memory. |
| History tampering indicators | `HISTFILE=/dev/null`, `unset HISTFILE`, history symlinked to `/dev/null`, zero-byte history with old mtime | Anti-forensics flag |

## 5. Desktop user activity (files opened, viewed, deleted)
| Artifact | Location(s) | Why it matters |
|---|---|---|
| GTK recent files **Q** | `~/.local/share/recently-used.xbel` (XML: URI, app, added/modified/visited times) | Files opened. Persists after the file is deleted. |
| KDE recent documents | `~/.local/share/RecentDocuments/*.desktop`, app-specific `*rc` `[Recent Files]` sections | Files opened |
| KDE activity database | `~/.local/share/kactivitymanagerd/resources/database` (SQLite: ResourceEvent, ResourceScoreCache) | File/app usage with timestamps |
| GNOME app usage | `~/.local/share/gnome-shell/application_state` | Which apps were used, and how often |
| GNOME search index (Tracker/LocalSearch) | `~/.cache/tracker3/files/` (SQLite) | Index of files, possibly including deleted ones |
| Zeitgeist | `~/.local/share/zeitgeist/activity.sqlite` | Activity log (older Ubuntu/Unity, some distros) |
| **Thumbnail cache Q** | `~/.cache/thumbnails/{normal,large,x-large,xx-large,fail}/*.png` (PNG text chunks `Thumb::URI`, `Thumb::MTime`). Older: `~/.thumbnails/` | **Images and videos the user viewed, including deleted originals and removable media.** Huge for CSAM cases. |
| **Trash Q** | `~/.local/share/Trash/{files,info}/` (`.trashinfo` gives the original `Path=` and `DeletionDate=`). Removable/other volumes: `<mount>/.Trash-<uid>/` | Deleted files, with original location and deletion time |
| File manager bookmarks | `~/.config/gtk-3.0/bookmarks`, `~/.local/share/user-places.xbel` (KDE) | Folders of interest, network locations |
| GVfs metadata | `~/.local/share/gvfs-metadata/` | Per-file metadata, including files on removable media |
| dconf settings | `~/.config/dconf/user` (GVariant database) | Recent searches, app settings, wallpaper path, etc. |
| Clipboard history | KDE Klipper `~/.local/share/klipper/history2.lst`, GPaste `~/.local/share/gpaste/` | Copied text and URLs |
| Autostart | `~/.config/autostart/*.desktop`, `/etc/xdg/autostart/` | Apps launched at login |
| Screenshots | `~/Pictures/Screenshots/` and others, by name pattern | Captured content |
| Office recents | LibreOffice `~/.config/libreoffice/4/user/registrymodifications.xcu` (RecentDocuments) | Documents opened |
| Image viewers / managers | Shotwell `~/.local/share/shotwell/data/photo.db`, digiKam `digikam4.db` (+ thumbnail DB), gThumb, Eye of GNOME (via recently-used), Gwenview (KDE recents) | Photo libraries and viewed images |
| Media players **Q** | VLC `~/.config/vlc/vlc-qt-interface.conf` `[RecentsMRL]`, mpv `watch_later/`, SMPlayer `~/.config/smplayer/`, Totem (recently-used / Grilo), Celluloid | **Video file names played, including deleted or external files** |
| Archive tools | File Roller/Ark recents, `~/.config/ark/` | Archives opened |

## 6. Media and CSAM indicators
| Artifact | Approach | Why it matters |
|---|---|---|
| Media file enumeration **Q** | Signature-based (not extension-based) detection of images and video in user dirs, `/tmp`, `/var/tmp`, `/media`, `/mnt`, `/srv`, removable mounts | Inventory |
| Hash matching **Q** | MD5/SHA-1 against VICS JSON, CAID and agency lists. Perceptual-hash plug-in slot (PDQ open source, PhotoDNA if licensed) | Known-contraband identification |
| Thumbnail cache images | Hash the thumbnails too, and show the original URI | Evidence of files that are gone |
| Browser cache images | Chromium `Cache_Data`, Firefox `cache2` | Viewed online |
| EXIF | Camera make/model, serial, GPS, dates | Production/location evidence |
| Keyword hits in file names and paths | Agency CSAM keyword lists (age terms, known series names) | Quick indicators, including from history and recents |
| Video keyframes | Generate frames for the gallery (in memory, no writes to the target) | Fast review |

## 7. Browsers
All Chromium-family browsers share formats. Check native, **[snap]** and **[flatpak]** paths for each.
| Browser | Profile location(s) | Key files |
|---|---|---|
| Firefox **Q** | `~/.mozilla/firefox/`, `~/snap/firefox/common/.mozilla/firefox/` (Ubuntu default), `~/.var/app/org.mozilla.firefox/.mozilla/firefox/` | `places.sqlite` (history, bookmarks, downloads), `formhistory.sqlite`, `cookies.sqlite`, `sessionstore.jsonlz4` + `sessionstore-backups/` (mozlz4: **open tabs**), `logins.json` (encrypted; flag only), `extensions.json`, `cache2/` |
| Chrome / Chromium **Q** | `~/.config/google-chrome/`, `~/.config/chromium/`, `~/snap/chromium/common/chromium/` | `History` (URLs, visits, downloads, search terms), `Cookies`, `Web Data` (autofill), `Login Data` (flag only), `Bookmarks`, `Preferences`, `Sessions/`, `Local Extension Settings/` (wallets!), `Cache/` |
| Brave / Edge / Vivaldi / Opera | `~/.config/BraveSoftware/Brave-Browser/`, `~/.config/microsoft-edge/`, `~/.config/vivaldi/`, `~/.config/opera/` | Same as Chromium |
| **Tor Browser Q** | Wherever extracted: often `~/tor-browser*/`, `~/.local/share/torbrowser/` (torbrowser-launcher), Flatpak `com.github.micahflee.torbrowser-launcher` | **Presence and use are the main artifacts** (history is off by default). Check `Browser/TorBrowser/Data/`, bookmarks, downloads folder, and file times. |
| Other | Epiphany (GNOME Web) `~/.local/share/epiphany/`, Falkon, qutebrowser, LibreWolf, Mullvad Browser | Same idea |

## 8. Communications
| App | Location(s) | Notes |
|---|---|---|
| Thunderbird | `~/.thunderbird/` (+ [snap]/[flatpak]) | mbox/maildir, `global-messages-db.sqlite` (index), address books, account prefs |
| Evolution | `~/.local/share/evolution/`, `~/.config/evolution/` | Mail, contacts, calendar |
| Pidgin / Finch | `~/.purple/logs/` (plain text/HTML), `accounts.xml` | Chat logs in the clear |
| HexChat / IRC clients | `~/.config/hexchat/logs/`, `~/.weechat/logs/`, `~/.irssi/` | Chat logs in the clear |
| Telegram Desktop | `~/.local/share/TelegramDesktop/tdata/` | Encrypted. Flag presence, account count, media cache. |
| Signal Desktop | `~/.config/Signal/` (`sql/db.sqlite` is SQLCipher; key handling varies by version) | Flag presence. Attachments folder. Live: possible key access (later phase). |
| Discord | `~/.config/discord/`, Vesktop `~/.config/vesktop/` [flatpak] | Cache, local storage. **See §21** (gaming). |
| Element / Matrix | `~/.config/Element/` | Local DB |
| Slack, Teams, Zoom, Skype | `~/.config/Slack/`, `~/.config/teams-for-linux/`, `~/.zoom/`, `~/.config/skypeforlinux/` | Presence, caches |
| Session / Wire / Threema / others | App config dirs | Presence flags |
| Email via web | Browser history | (Covered in §7) |

## 9. P2P and file sharing
| App | Location(s) | Why it matters |
|---|---|---|
| **qBittorrent Q** | `~/.local/share/qBittorrent/BT_backup/` (`*.torrent` + `*.fastresume`: save path, file names, progress, added/completed times), `~/.config/qBittorrent/qBittorrent.conf`, `~/.local/share/qBittorrent/logs/` (+ [flatpak]) | **Torrent names, file lists, save paths and timestamps**, including for deleted downloads |
| **Transmission Q** | `~/.config/transmission/{torrents,resume}/`, daemon: `/var/lib/transmission-daemon/.config/transmission-daemon/` | Same |
| Deluge | `~/.config/deluge/state/` (`torrents.state`, `*.torrent`) | Same |
| KTorrent, Fragments, Tixati, Frostwire, aMule | App config dirs (`~/.local/share/ktorrent/`, `~/.aMule/`…) | Same |
| Soulseek (Nicotine+) | `~/.local/share/nicotine/` | Shares, transfers |
| Freenet/Hyphanet, I2P, RetroShare, GNUnet | Install dirs, `~/.i2p/`, `~/.retroshare/` | Anonymity networks used for CSAM distribution |
| Shared-folder config | Per-app share and download dirs | Where the content is |

## 10. Cloud and sync
| Service | Location(s) | Why it matters |
|---|---|---|
| Dropbox | `~/.dropbox/` (info.json, instance DBs) | Account, sync folder path |
| Nextcloud / ownCloud | `~/.config/Nextcloud/nextcloud.cfg`, sync journal `.sync_*.db` in the sync folder | Server URL, account, synced file list |
| MEGA (MEGAsync, megacmd) | `~/.local/share/data/Mega Limited/MEGAsync/`, `~/.megaCmd/` | Account, sync pairs |
| **rclone** | `~/.config/rclone/rclone.conf` | **Every configured remote.** Passwords are only "obscured", so they're decoded and shown (§22). |
| Syncthing | `~/.config/syncthing/` or `~/.local/state/syncthing/` (`config.xml`: device IDs, folders) | Other devices holding copies |
| Google Drive (Insync, GNOME Online Accounts) | `~/.config/Insync/`, `~/.config/goa-1.0/accounts.conf` | Linked accounts |
| OneDrive (abraunegg client) | `~/.config/onedrive/` | Account, sync DB |
| Mounted remotes [live] | `/proc/mounts` (nfs, cifs, fuse.sshfs, fuse.rclone…) | Live access to off-device data. **Flag, don't collect by default.** |

## 11. Encryption, anonymity and anti-forensics
| Artifact | Location(s) | Why it matters |
|---|---|---|
| **Unlocked encrypted volumes Q** [live] | `/sys/block/dm-*/dm/uuid` (CRYPT-*), `/proc/mounts`, `/dev/mapper/` | **Image live before power-off** |
| **LUKS / dm-crypt Q** | Partition headers (LUKS1/LUKS2), `/etc/crypttab`, keyfiles referenced there | FDE detection, key locations. **Always save a copy of each LUKS header.** |
| **LUKS2 unlock methods Q** | LUKS2 header JSON metadata: keyslots and **tokens** (`systemd-tpm2`, `systemd-fido2`, `systemd-recovery`, `systemd-pkcs11`, `clevis`) | **How it can be unlocked later.** Feeds the Access Assessment (PLANNING §7). |
| **TPM-bound unlock Q** | LUKS2 `systemd-tpm2` token (PCRs, PIN yes/no), `/etc/crypttab` `tpm2-device=`, Ubuntu TPM-FDE (snapd state under `/var/lib/snapd/`) | No PIN → **may unlock on boot. Keep the disk with this motherboard and don't change firmware settings.** |
| **FIDO2 / security key** | LUKS2 `systemd-fido2` token, `/etc/pam.d/*` with `pam_u2f`, `~/.config/Yubico/u2f_keys` | **Seize the key** |
| Network-bound (Clevis/Tang) | LUKS2 `clevis` token (Tang URL), `/etc/clevis/` | Unlocks only on the suspect's network |
| Keyfiles in initramfs | `/boot/initramfs-*.img`, `/boot/initrd.img-*` (only matters if `/boot` is **unencrypted**) | A keyfile here can unlock the disk offline |
| **BitLocker (dual-boot Windows) Q** | `-FVE-FS-` volume signature on NTFS-type partitions | Locked Windows side. Recovery key possibly in the user's Microsoft account. |
| **Unidentified high-entropy partitions** | Partitions with no filesystem signature and random-looking content | Possible VeraCrypt (no header signature) or plain dm-crypt |
| Plasma Vaults (KDE) | `~/.config/plasmavaultrc`, vault folders (CryFS/gocryptfs backends) | KDE's built-in encrypted folders, and KDE is the most common desktop on our targets |
| Auto-login | GDM `/etc/gdm*/custom.conf` (`AutomaticLoginEnable`), SDDM `/etc/sddm.conf*` (`[Autologin]`), LightDM `autologin-user` | With TPM unlock, **the box may boot straight to the desktop** |
| Screen-lock settings [live] | GNOME dconf `org.gnome.desktop.screensaver` / `session idle-delay`, KDE `~/.config/kscreenlockerrc` | How long until the live session locks |
| VeraCrypt / TrueCrypt **Q** | `~/.config/VeraCrypt/` or `~/.VeraCrypt/` (`Configuration.xml`, `Favorite Volumes.xml`, `History.xml`), loop/dm mappings [live], high-entropy containers, large files with no signature | Hidden containers, mount history. **Mounted right now?** Image the mounted volume live. |
| eCryptfs / fscrypt / systemd-homed | `~/.ecryptfs/`, `/home/.ecryptfs/`, `.fscrypt/`, `/home/*.home` | Encrypted homes |
| gocryptfs / CryFS / EncFS / Cryptomator | `gocryptfs.conf`, `cryfs.config`, `.encfs6.xml`, `masterkey.cryptomator` (found by search) | Encrypted folders, possibly cloud-synced |
| Password managers, keyrings, keys | (Moved to **§22**) | |
| **Tor Q** | `/etc/tor/torrc`, `/var/lib/tor/`. **HiddenServiceDir → `hostname` file = .onion address**. Plus Tor Browser (§7), `torsocks`/`proxychains` configs | Hosting or using hidden services |
| Anonymity OS indicators | Tails persistent volume, Whonix markers, VM images of these | Deliberate anonymity |
| VPN clients | `/etc/NetworkManager/system-connections/` (vpn type), `/etc/openvpn/`, `/etc/wireguard/*.conf`, Mullvad/Proton/NordVPN config dirs | Hiding origin, provider for legal process |
| Wiping / cleaning | BleachBit config + logs (`~/.config/bleachbit/`), `shred`/`srm`/`wipe` in history, installed packages | Anti-forensics flag |
| Timestamp manipulation | `touch -d`/`-t` in history; crtime later than mtime on many files | Anti-forensics flag |
| Steganography tools | steghide, outguess, openstego installed or used | Hidden content |

## 12. Cryptocurrency
| Wallet | Location(s) | Notes |
|---|---|---|
| Bitcoin Core | `~/.bitcoin/` (`wallet.dat`, `wallets/`) | Wallet files |
| Electrum (+ forks) | `~/.electrum/wallets/` | Wallet files |
| Monero | `~/Monero/wallets/`, `~/.bitmonero/` | |
| Exodus, Atomic, Ledger Live, Trezor Suite | `~/.config/Exodus/`, `~/.config/atomic/`, `~/.config/Ledger Live/`, `~/.config/@trezor/suite-desktop/` | Software + hardware wallet use |
| Wasabi / Sparrow | `~/.walletwasabi/`, `~/.sparrow/` | Privacy-focused wallets |
| Browser extension wallets **Q** | Chromium `Local Extension Settings/<ext-id>/` (e.g. MetaMask `nkbihfbeogaeaoehlefnkodbefgpgknn`), Firefox `storage/` | Most common wallet type |
| Seed phrase hunting | Keyword/regex search for BIP-39 word sequences, `seed`, `mnemonic`, `recovery phrase` in text files and notes | **Time-critical:** seize before funds move |
| Exchange use | Browser history for exchanges, 2FA apps (e.g. Authenticator desktop) | Legal process targets |

## 13. External devices
| Artifact | Location(s) | Why it matters |
|---|---|---|
| **USB device history Q** | Kernel messages in `kern.log`/`syslog`/`messages` [rot] and the journal: "New USB device found, idVendor/idProduct", "Product:", "Manufacturer:", "SerialNumber:" | Linux has no registry: **logs are the only record**, and they rotate |
| Mount history | journal (udisks2), `/media/<user>/<label>` folders left behind, GVfs metadata, thumbnails/recents pointing to `/media/...` | What was opened from removable media |
| udisks2 state | `/var/lib/udisks2/` | Device records |
| **iPhone/iPad pairing** | `/var/lib/lockdown/*.plist` (libimobiledevice) | **Paired iOS devices by UDID.** Seize the phone too. **Save the pairing records for the mobile examiner**, since they can give trusted access to that phone (PLANNING §8.3). |
| Android | `~/.android/adbkey*` (ADB used), `~/.config/android-file-transfer/`, MTP mounts in journal | Phone data transfer. The ADB key may already be trusted by the suspect's phone, so **save it** (PLANNING §8.3). |
| KDE Connect / GSConnect | `~/.config/kdeconnect/`, `~/.config/gsconnect/` (paired phones: names, IDs) | Linked phones |
| Bluetooth | `/var/lib/bluetooth/<adapter>/<device>/info` (name, class, link key, last seen) | Paired devices |
| Printers | `/etc/cups/printers.conf` | (See §17) |
| Cameras | gphoto2 / Shotwell import records | Photo source |

## 14. Network
| Artifact | Location(s) | Why it matters |
|---|---|---|
| **Wi-Fi networks Q** | `/etc/NetworkManager/system-connections/*.nmconnection` (SSID, **PSK often in plaintext**, timestamps), `/etc/wpa_supplicant/*.conf`, `/var/lib/iwd/`, `/var/lib/NetworkManager/` (`timestamps`, `seen-bssids`) | Locations, networks joined |
| Interfaces / IPs | `/etc/netplan/`, `/etc/network/interfaces`, `/etc/sysconfig/network-scripts/`, DHCP leases (`/var/lib/NetworkManager/*.lease`, `/var/lib/dhcp/`) | Network identity |
| Hosts / DNS | `/etc/hosts`, `/etc/resolv.conf`, systemd-resolved config | Blocked or redirected hosts |
| SSH client | `~/.ssh/known_hosts` (may be hashed), `~/.ssh/config`, `~/.ssh/authorized_keys` | Servers accessed, who can log in |
| Remote access | Remmina `~/.local/share/remmina/`, AnyDesk `~/.anydesk/`, TeamViewer, RustDesk configs and logs | Remote control in or out |
| Firewall | `/etc/ufw/`, nftables/iptables rules | Services exposed |
| Live network state [live] | `/proc/net/{tcp,tcp6,udp,udp6,unix}`, `/proc/net/arp`, routes, sockets mapped to PIDs via `/proc/*/fd` | Connections right now |
| Listening services / servers | Web server configs and logs (`/etc/nginx`, `/etc/apache2`, `/var/www`), Samba shares `/etc/samba/smb.conf`, NFS `/etc/exports` | Hosting content |

## 15. Installed software and execution
| Artifact | Location(s) | Why it matters |
|---|---|---|
| **APT history Q** | `/var/log/apt/history.log` [rot] (with **`Requested-By: user (uid)`**), `term.log` | What was installed, when, and **by whom** |
| dpkg | `/var/lib/dpkg/status`, `/var/log/dpkg.log` [rot] | Installed packages with timestamps |
| RPM / DNF / YUM | rpmdb (`/var/lib/rpm/`, SQLite on newer systems), `/var/log/dnf.log`, `/var/log/dnf.rpm.log`, `/var/log/yum.log`, `dnf history` DB `/var/lib/dnf/history.sqlite` | Same for RHEL/Fedora |
| **Pacman Q** | `/var/log/pacman.log`, `/var/lib/pacman/local/` | Arch family (CachyOS, Garuda, EndeavourOS, SteamOS) |
| AUR helpers | `~/.cache/paru/clone/`, `~/.cache/yay/` (build dirs of AUR packages) | AUR software that may not show clearly elsewhere |
| **DNF5** | Newer Fedora: history moved to a libdnf5 database (e.g. under `/usr/lib/sysimage/libdnf5/`; verify per release) | Fedora 41+ install history |
| **rpm-ostree / bootc** (Bazzite, Fedora Atomic) | `/ostree/deploy/`, deployment metadata, `rpm-ostree` history in the journal, layered packages | Immutable systems: packages layered on top of the image |
| Distrobox / Toolbx | `~/.local/share/containers/` (podman storage), `~/.config/distrobox/` | **A whole other distro inside the user's account**, with its own artifacts |
| Snap | `/var/lib/snapd/state.json`, `/var/lib/snapd/snaps/` | Sandboxed apps |
| Flatpak | `/var/lib/flatpak/`, `~/.local/share/flatpak/` | Sandboxed apps |
| AppImages | Search for `*.AppImage` and ELF+squashfs signatures, `~/Applications/`, `~/.local/bin/` | Portable apps, often used to avoid the package manager |
| Manually installed | `/opt/`, `/usr/local/`, `~/.local/bin/`, `~/bin/` | Things outside the package manager |
| Language package managers | `~/.local/lib/python*/site-packages`, `~/.npm`, `~/.cargo/bin` | Tools |
| Execution traces | journal `_EXE`/`_CMDLINE`, auditd `/var/log/audit/audit.log` (if enabled), process accounting `/var/log/account/pacct` (if installed), shell history, desktop activity DBs (§5) | Linux has no Prefetch/Amcache. Combine these sources and **state the limits honestly**. |
| Scheduled tasks | `/etc/crontab`, `/etc/cron.*`, `/var/spool/cron/`, systemd timers, `at` jobs `/var/spool/cron/atjobs/` | Automation, persistence |

## 16. VMs and containers
| Artifact | Location(s) | Why it matters |
|---|---|---|
| VirtualBox | `~/.config/VirtualBox/VirtualBox.xml` (registered VMs + media), `~/VirtualBox VMs/` (`*.vbox`, logs) | A second computer inside this one |
| libvirt / QEMU / GNOME Boxes / virt-manager | `/etc/libvirt/qemu/*.xml`, `/var/lib/libvirt/images/`, `~/.local/share/gnome-boxes/`, `~/.config/libvirt/` | Same |
| VMware | `~/.vmware/`, `*.vmx` | Same |
| Docker / Podman / LXC | `/var/lib/docker/`, `~/.local/share/containers/`, `/var/lib/lxc/` | Hidden services or data |
| Running VMs [live] | Processes (qemu, VBoxHeadless) | **Running VMs may hold an unlocked encrypted OS.** Flag it. |

## 17. Printing
| Artifact | Location(s) | Why it matters |
|---|---|---|
| CUPS page log | `/var/log/cups/page_log` [rot] | What was printed, by whom, and when (job title is often the file name) |
| Spool | `/var/spool/cups/` (`c*` control files, `d*` data files if retained) | Possibly the printed document itself |
| Printers configured | `/etc/cups/printers.conf` | Printer identities |

## 18. General logs
| Artifact | Location(s) | Why it matters |
|---|---|---|
| syslog / messages | `/var/log/syslog`, `/var/log/messages` [rot] | General timeline |
| Kernel | `/var/log/kern.log` [rot], `dmesg` [live] | Devices, errors |
| Journal | (See §3) | Main source on systemd-only distros |
| App logs | `/var/log/*` sweep, `~/.local/share/xorg/`, `~/.xsession-errors` | Supporting evidence |

## 19. Persistence and compromise (IR-style; the "Trojan defense")
| Artifact | Location(s) | Why it matters |
|---|---|---|
| Startup mechanisms | systemd units (system and user `~/.config/systemd/user/`), rc.local, cron, shell rc files (`.bashrc`, `.profile`), autostart `.desktop`, udev rules | Rebut or support "someone else did it" |
| Preload / rootkit indicators | `/etc/ld.so.preload`, unknown kernel modules, hidden processes (comparing `/proc` against what the target's tools show) | Same |
| SUID / unusual binaries | SUID/SGID files outside package-manager lists, executables in `/tmp`, `/dev/shm` | Same |
| Web shells | Recently modified scripts in web roots | Server compromise |
| Remote-access software | (See §14) | Same |

## 20. Volatile (live only)
| Artifact | Source | Why it matters |
|---|---|---|
| Processes **Q** | `/proc/<pid>/{cmdline,exe,cwd,environ,status,maps}` | What's running. Includes **deleted executables** (`exe → (deleted)`), which we can recover from `/proc/<pid>/exe`. |
| Open files | `/proc/<pid>/fd/` | What's open now, including deleted-but-open files (recoverable) |
| Network | (See §14 live) | Connections |
| Logged-in users | `/run/utmp`, `/run/systemd/sessions/` | Who's on |
| Mounts **Q** | `/proc/self/mountinfo` | Encrypted, network and cloud mounts |
| Kernel modules | `/proc/modules`, `/sys/module/` | Rootkits, unusual drivers |
| dm-crypt key check | `dmsetup table --showkeys` (automatic as root) | LUKS1 master key. LUKS2 is usually keyring-only (rely on memory capture instead). |
| **Memory (FIRST collection step when root is available)** | AVML, streamed to the destination + `uname -a`, `/proc/version`, `/proc/kallsyms`, `/boot/System.map-*`, `/boot/config-*` or `/proc/config.gz`, **`/sys/kernel/btf/vmlinux`** | Full RAM for Volatility 3, plus what's needed to build symbols for custom kernels (CachyOS). On failure: sidelined, reason logged (PLANNING §5.2). |
| Kernel lockdown state | `/sys/kernel/security/lockdown` | Predicts whether memory capture will work |
| Unlocked password managers / vaults [live] | Processes (keepassxc, bitwarden, 1password), Plasma Vault / gocryptfs / CryFS mounts | **Open right now:** examine the screen/photograph before shutdown |
| Clipboard / screen [live] | X11: possible. Wayland: restricted | Best effort only |
| System clock | Compare to examiner-entered trusted time | Timestamp accuracy |

## 21. Gaming platforms and gamer communities
Gaming machines are a large share of our targets (CachyOS, Bazzite, Nobara, SteamOS). Game platforms carry **account identities**, **chat with other users** (grooming investigations), **recordings**, and **Windows software running under Wine/Proton**.

| Artifact | Location(s) | Why it matters |
|---|---|---|
| **Steam accounts Q** | `~/.local/share/Steam/` (also `~/.steam/steam`), [flatpak] `~/.var/app/com.valvesoftware.Steam/…`. **`config/loginusers.vdf`**: account names, persona names, **SteamID64**, "most recent", timestamps. | **Account identity for legal process to Valve** |
| Steam user data | `userdata/<accountid>/` (`config/localconfig.vdf`), screenshots `userdata/<id>/760/remote/<appid>/screenshots/` | Settings, friends data, screenshots |
| Steam libraries | `steamapps/libraryfolders.vdf`, `steamapps/*.acf` | **Points to libraries on other drives** (more disks to seize). Installed games. |
| Steam embedded browser | Chromium cache/cookies under the Steam config folder (location varies by client version) | Web activity inside the Steam overlay/client |
| Steam logs | `logs/` (connection, content, etc.) | Activity timeline |
| **Discord Q** | `~/.config/discord/` (`Cache/Cache_Data` = **images and attachments viewed in chats**, `Local Storage/leveldb` = account info), Vesktop `~/.config/vesktop/`, [flatpak] `com.discordapp.Discord` | Main gamer comms platform. Cached images and video from chats. **Token: flag only.** |
| **Wine prefixes Q** | `~/.wine/`, any `WINEPREFIX` (search for `system.reg`/`user.reg`), Lutris/Bottles/Heroic prefixes, **Proton** `steamapps/compatdata/<appid>/pfx/` | **A Windows system inside Linux.** The registry hives are text files (`user.reg`, `system.reg`). Windows apps run here (e.g. Windows torrent clients), with Windows artifacts under `drive_c/users/<user>/AppData/`. |
| Lutris | `~/.local/share/lutris/pga.db` (SQLite: installed games), `~/.config/lutris/` | Installed games and their prefixes |
| Heroic (Epic / GOG / Amazon) | `~/.config/heroic/`, `~/.config/legendary/user.json` (Epic account) | Account identities |
| Bottles | `~/.local/share/bottles/bottles/` [flatpak] | Wine prefixes |
| **OBS Studio Q** | `~/.config/obs-studio/` (`basic/profiles/*/basic.ini` → **recording path**, `logs/` → recording start/stop and file names), [flatpak] `com.obsproject.Studio` | **Screen and webcam recordings.** Recording file names and locations. |
| **Minecraft chat** | `~/.minecraft/logs/` (`latest.log`, `*.log.gz`), Prism Launcher `~/.local/share/PrismLauncher/instances/*/.minecraft/logs/` [flatpak], launcher `accounts.json` | **Logs contain in-game chat**: grooming evidence and usernames |
| Roblox (Sober) | [flatpak] `~/.var/app/org.vinegarhq.Sober/` (logs) | Roblox on Linux. Usage and account traces. |
| VRChat (via Proton) | `steamapps/compatdata/438100/pfx/drive_c/users/steamuser/AppData/LocalLow/VRChat/VRChat/output_log_*.txt` | Worlds visited and players encountered, with timestamps |
| Voice / chat | TeamSpeak `~/.ts3client/` (chat logs), Mumble `~/.local/share/Mumble/`, Guilded, Revolt, Element | Comms |
| Game streaming / remote play | Sunshine `~/.config/sunshine/` (paired clients), Moonlight, Parsec, Steam Remote Play | **Remote access into this machine** (relevant to "someone else did it") |
| Steam Deck specifics | User `deck`, `/home/deck/`, SD-card libraries `/run/media/…` | Often no sudo password (memory sidelined) |

## 22. Credentials and access recovery
The answer to "can we get back in?" See PLANNING §7–§8. **Like OSTriage: it runs and displays, with no extra steps.** Everything recoverable is decrypted and shown in plain text during triage, then saved at close in the scan report and the case credential pool, ready for the next device at the scene (PLANNING §8.3).

| Artifact | Location(s) | Live | Dead box / lab |
|---|---|---|---|
| **Login password hashes Q** | `/etc/shadow` (yescrypt / SHA-512 crypt) | Collect | Crack in the lab. **Often reused as the LUKS passphrase.** |
| **LUKS headers Q** | First few MB of each LUKS partition (LUKS2 header + keyslot area) | Save copy | Offline attack. Unlock methods from tokens (§11). |
| VeraCrypt volume headers | First 512 bytes (+ backup header) of suspected containers | Save copy | Offline attack |
| **Firefox saved logins Q** | `logins.json` + `key4.db` (all path variants, §7) | Decrypted and shown (no primary password needed in most cases) | Same |
| **Chromium-family saved logins Q** | `Login Data` (Chrome, Brave, Edge, Vivaldi, Opera, also Steam/Discord Chromium) | Key from the user's unlocked keyring ("Chrome Safe Storage" etc.) via Secret Service, run **as the user**, then decrypted and shown | Fixed fallback key if no keyring was used. Otherwise needs the login password. |
| **GNOME Keyring Q** | `~/.local/share/keyrings/*.keyring` | Unlocked in session: **all entries dumped in plain text** | Needs the login password |
| **KWallet Q** | `~/.local/share/kwalletd/*.kwl` | Same, via the KWallet D-Bus API | Needs the wallet password |
| **Wi-Fi PSKs Q** | NetworkManager `system-connections/*.nmconnection`, `wpa_supplicant.conf`, iwd `/var/lib/iwd/*.psk` | Plaintext | Plaintext |
| **Password managers Q** | KeePassXC (`keepassxc.ini` config + cache: recent databases and keyfiles, `*.kdbx`), Bitwarden desktop, 1Password, Proton Pass, `pass` (`~/.password-store/`, GPG-encrypted) | **Running and unlocked?** Flag it for screen examination before shutdown | Vault files for the lab |
| Plaintext credential files | `~/.git-credentials`, `~/.netrc`, `~/.pgpass`, `~/.docker/config.json`, `~/.aws/credentials`, `~/.smbcredentials`, `/etc/*credentials*`, `rclone.conf` (reversible "obscured" passwords), VPN configs | Collect | Same |
| **Passwords in shell history Q** | Patterns: `cryptsetup`, `veracrypt -p/--password`, `7z -p`, `zip -P`, `openssl … pass:`, `gpg --passphrase`, `sshpass -p`, `mysql -p`, `curl -u`, `echo … \| sudo -S` | Parse | Same |
| Notes / "passwords.txt" | File-name and content keywords (`password`, `passphrase`, `luks`, `veracrypt`, `seed`, `recovery`, `pin`), sticky-notes apps (KNotes, Xpad, GNOME Notes), Obsidian/Joplin vaults | Search | Same |
| SSH / GPG private keys | `~/.ssh/id_*` (often unencrypted), `~/.gnupg/private-keys-v1.d/` | Collect | Same |
| Security keys enrolled | `~/.config/Yubico/u2f_keys`, LUKS2 FIDO2 tokens | **Seize the key** | — |
| Session tokens / cookies | Browser cookies, Discord/Steam tokens | Extracted and shown | Same, where not keyring-protected |
| Memory-resident keys | Memory image (PLANNING §5) | Captured first | LUKS/VeraCrypt master keys, unlocked vault contents |

---

## Starter "Quick profile" (triage target ≤10 minutes after memory capture)
Run order (matches PLANNING §4):
1. **Privilege check → instant snapshot** (encryption banner, disks, RAM, lockdown)
2. **Memory capture** (root only. Sidelined on failure.)
3. Volatile: processes, network, mounts, **unlocked vaults/password managers**, open shells
4. **Access Assessment:** every disk/partition, LUKS2 tokens (TPM/FIDO2/Clevis/recovery), BitLocker, VeraCrypt, keyfiles, auto-login, LUKS header copies
5. **Credentials (decrypted, plain text) + wordlist:** shadow, browser saved logins, keyring/KWallet contents, Wi-Fi PSKs, password-manager databases, credential files, shell-history passwords
6. System identity, time zone, users, admins, Btrfs snapshot summary
7. Shell histories, recent files, Trash, thumbnail cache, media player recents
8. Project VIC hashing (user folders first, game/system folders skipped), gallery
9. Browsers (all path variants), Tor, P2P, cloud/sync/rclone, crypto wallets
10. Gaming: Steam accounts, Discord, Wine/Proton prefixes, OBS, Minecraft chat
11. USB history, iOS pairing, KDE Connect, Bluetooth
12. Package install history (apt / dnf5 / pacman / rpm-ostree / flatpak)
