# Simulated hash sets (benign)

Built by `build_hashsets.py` from the benign images in `../media/`. **No real case data.**

| File | Format | Contents |
|---|---|---|
| `tuxcorpus_vics_v2.json` | Project VIC VICS JSON, 2.0 shape (`value[] → Cases → Media[]`) | known_01–16 with MD5, SHA-1, size, category |
| `tuxcorpus_vics_v1.json` | Project VIC VICS JSON, 1.x shape (flat `value[]` of Media) | Same entries |
| `custom_md5.txt` | Custom: plain list, one hash per line, `#` comments | known_01–16 (MD5) |
| `custom_watchlist.csv` | Custom: CSV `hash,hash_type,category,name,comment` | decoy_03, decoy_07 (SHA-1). **Only** the custom set should hit these. |
| `categories.json` | Category number → label | Placeholder labels: **replace with your unit's category names** |
| `expected_matches.csv` | **Ground truth** | Every test file, its MD5/SHA-1/SHA-256, and which sets it should hit |

Categories used: known_01–08 → 1, known_09–12 → 2, known_13–16 → 3. Decoys: no VIC category.

**Validation note:** the VICS files follow the VICS shape as far as we know it. Before field use, test TuxTriage's importer against a **real VICS export** from your unit (on a lab machine). Field names or nesting may differ by tool and version.

**Rebuild:** `python3 build_hashsets.py`. Only regenerate `../media/` if you rebuild the hash sets too, because image bytes (and so hashes) can change between zlib versions.
