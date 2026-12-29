#!/usr/bin/env python3
"""
Build the SIMULATED hash sets for the TuxTriage corpus from the benign test images.

Outputs (in this folder):
  tuxcorpus_vics_v2.json    Project VIC-style VICS JSON, 2.0 shape (Cases -> Media)
  tuxcorpus_vics_v1.json    Project VIC-style VICS JSON, 1.x shape (flat Media list)
  custom_md5.txt            Custom set: plain list of MD5s, one per line
  custom_watchlist.csv      Custom set: CSV (hash, hash_type, category, name, comment)
  categories.json           Category number -> label mapping (edit to match your unit)
  expected_matches.csv      GROUND TRUTH: every test file, its hashes, and which sets it should hit

The two VICS files follow the VICS shape as closely as we know it. TuxTriage's importer
is built to be tolerant (both shapes, any key case, upper/lower-case hex). Before field
use, validate the importer against a REAL VICS export from your unit.
"""
import csv
import hashlib
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
MEDIA = HERE.parent / "media"

# Known images -> VIC category numbers (labels come from categories.json)
CATEGORY = {**{n: 1 for n in range(1, 9)}, **{n: 2 for n in range(9, 13)}, **{n: 3 for n in range(13, 17)}}
WATCHLIST_DECOYS = {3, 7}  # decoys that only the custom watchlist should hit


def hashes(path):
    data = path.read_bytes()
    return {
        "md5": hashlib.md5(data).hexdigest(),
        "sha1": hashlib.sha1(data).hexdigest(),
        "sha256": hashlib.sha256(data).hexdigest(),
        "size": len(data),
    }


def main():
    known = sorted((MEDIA / "known").iterdir())
    decoys = sorted((MEDIA / "decoy").iterdir())

    media = []
    rows = []
    for i, f in enumerate(known, start=1):
        n = int(f.stem.split("_")[1])
        h = hashes(f)
        media.append({
            "MediaID": i,
            "Category": CATEGORY[n],
            "MD5": h["md5"].upper(),
            "SHA1": h["sha1"].upper(),
            "MediaSize": h["size"],
            "Name": f.name,
            "RelativeFilePath": f"known\\{f.name}",
            "IsPrecategorized": True,
            "Comments": "BENIGN TEST IMAGE - TuxTriage corpus (simulated VIC entry)",
        })
        rows.append([f"known/{f.name}", h["md5"], h["sha1"], h["sha256"], h["size"],
                     "yes", CATEGORY[n], "yes", "no"])

    watch = []
    for f in decoys:
        n = int(f.stem.split("_")[1])
        h = hashes(f)
        on_watch = n in WATCHLIST_DECOYS
        if on_watch:
            watch.append([h["sha1"], "sha1", "watchlist", f.name, "Agency watchlist test entry"])
        rows.append([f"decoy/{f.name}", h["md5"], h["sha1"], h["sha256"], h["size"],
                     "no", "", "no", "yes" if on_watch else "no"])

    v2 = {
        "@odata.context": "http://github.com/VICSDATAMODEL/ProjectVic/DataModels/2.0.xml/CUSTOM/$metadata#Cases",
        "value": [{
            "CaseNumber": "TUXCORPUS-TEST",
            "SourceApplicationName": "TuxTriage corpus builder",
            "SourceApplicationVersion": "0.1",
            "Media": media,
        }],
    }
    v1 = {
        "odata.metadata": "http://github.com/ICMEC/ProjectVic/DataModels/1.3.xml#Media",
        "value": media,
    }
    (HERE / "tuxcorpus_vics_v2.json").write_text(json.dumps(v2, indent=2) + "\n")
    (HERE / "tuxcorpus_vics_v1.json").write_text(json.dumps(v1, indent=2) + "\n")

    with open(HERE / "custom_md5.txt", "w", newline="\n") as fh:
        fh.write("# TuxTriage corpus - custom hash set (plain MD5 list)\n")
        fh.write("# Same files as the VIC set; tests plain-list import\n")
        for m in media:
            fh.write(m["MD5"].lower() + "\n")

    with open(HERE / "custom_watchlist.csv", "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["hash", "hash_type", "category", "name", "comment"])
        w.writerows(watch)

    cats = {
        "_note": "Placeholder labels. Replace with your unit's Project VIC category names.",
        "0": "Category 0",
        "1": "Category 1",
        "2": "Category 2",
        "3": "Category 3",
        "watchlist": "Agency watchlist (custom set)",
    }
    (HERE / "categories.json").write_text(json.dumps(cats, indent=2) + "\n")

    with open(HERE / "expected_matches.csv", "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["file", "md5", "sha1", "sha256", "size", "in_vics", "vic_category",
                    "in_custom_md5", "in_custom_watchlist"])
        w.writerows(rows)

    print(f"VICS: {len(media)} media entries | watchlist: {len(watch)} | ground truth: {len(rows)} files")


if __name__ == "__main__":
    main()
