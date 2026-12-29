# TuxTriage reference corpus

Test systems with **known, planted activity**. The planting script for each VM writes **ground truth** (what was planted, where, its value, and when, in UTC). We run TuxTriage against each VM, live and as a dead-box image, and compare its output with the ground truth. These results become the regression tests and, later, the validation report.

**One VM at a time.** Build it, test it, fix what it finds, then move on.

| # | System | Status | Main purpose |
|---|---|---|---|
| **VM01** | Ubuntu 24.04 Desktop + LUKS (ext4, GNOME, snap Firefox) | **Scripts ready, not yet run** | Pipeline proof. Encryption, credentials, password-reuse cascade, hash hits, deleted files. |
| VM02 | CachyOS (KDE, Btrfs + snapshots, LUKS2) | Planned | Top target. Btrfs, custom kernel memory symbols, KDE artifacts, gaming. |
| VM03 | Fedora Workstation (Btrfs, LUKS2 + **virtual TPM** enrollment) | Planned | TPM-bound unlock assessment, dnf5 |
| VM04 | Bazzite (immutable, `/var/home`, Flatpak Steam/Discord) | Planned | Immutable layout, gaming artifacts |
| VM05 | Pop!_OS (COSMIC, LUKS default) | Planned | New desktop |

## Folder layout
```
corpus/
  media/          benign test images: known/ (hash-set hits) and decoy/ (non-hits), plus their generator
  hashsets/       simulated hash sets built from media/: Project VIC (VICS JSON v1 + v2) + custom sets
  vm01-ubuntu-24.04/   install + planting instructions, plant.sh, local test web pages
  downloads/      (git-ignored) third-party installers, e.g. the VeraCrypt .deb
  out/            (git-ignored) written on the harness stick during planting
  results/        ground truth files brought back from each VM run (committed)
```

## Hash sets
`hashsets/` simulates an uploaded hash set from **benign** images (see `hashsets/README.md`). TuxTriage supports **Project VIC (VICS JSON)** and **custom sets** (plain hash lists and CSV).
