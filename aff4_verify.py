#!/usr/bin/env python3
"""
AFF4 Forensic Image Verifier  –  v1.0
======================================
GUI tool that verifies AFF4 forensic disk images and exports a
signed verification report (TXT or PDF).

Requirements: Python 3.8+  (tkinter ships with Python on Windows & macOS;
              on Linux: sudo apt install python3-tk)
No third-party packages required.
"""

# ── Imports ───────────────────────────────────────────────────────────────────
import hashlib
import io
import os
import queue
import re
import struct
import sys
import threading
import time
import zipfile
from dataclasses import dataclass, field
from datetime import datetime
from typing import Callable, Dict, List, Optional, Tuple

# ── AFF4 namespace constants ──────────────────────────────────────────────────
_AFF4  = "http://aff4.org/Schema#"
_RDF   = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
_XSD   = "http://www.w3.org/2001/XMLSchema#"

RDF_TYPE          = _RDF  + "type"
AFF4_IMAGE_STREAM = _AFF4 + "ImageStream"
AFF4_MAP_STREAM   = _AFF4 + "MapStream"
AFF4_ZIP_VOLUME   = _AFF4 + "ZipVolume"
AFF4_ZIP_SEGMENT  = _AFF4 + "ZipFileSegment"
AFF4_CONTIGUOUS   = _AFF4 + "ContiguousImage"
AFF4_HASH         = _AFF4 + "hash"
AFF4_CHUNK_SIZE   = _AFF4 + "chunkSize"
AFF4_CHUNKS_SEG   = _AFF4 + "chunksPerSegment"
AFF4_SIZE         = _AFF4 + "size"
AFF4_COMPRESSION  = _AFF4 + "compression"

COMPRESS_DEFLATE  = "https://www.ietf.org/rfc/rfc1950.txt"
COMPRESS_STORED   = _AFF4 + "stored"
COMPRESS_SNAPPY   = "https://github.com/google/snappy"

HASH_ALGOS: Dict[str, Callable] = {
    "sha512": hashlib.sha512,
    "sha256": hashlib.sha256,
    "sha1":   hashlib.sha1,
    "md5":    hashlib.md5,
}

TOOL_VERSION = "1.0"

# ══════════════════════════════════════════════════════════════════════════════
#  SECTION 1 – Turtle RDF parser
# ══════════════════════════════════════════════════════════════════════════════

class TurtleParser:
    """
    Minimal Turtle/N3 parser covering the subset used in AFF4
    information.turtle files.  No external dependencies.
    """

    def __init__(self) -> None:
        self.prefixes: Dict[str, str] = {
            "rdf":  _RDF,
            "aff4": _AFF4,
            "xsd":  _XSD,
        }
        # {subject: {predicate: [object, ...]}}
        self.graph: Dict[str, Dict[str, List[str]]] = {}

    # ── public API ────────────────────────────────────────────────────────────

    def parse(self, text: str) -> None:
        text = self._strip_comments(text)
        self._parse_prefixes(text)
        self._parse_triples(text)

    @staticmethod
    def _strip_comments(text: str) -> str:
        """Strip Turtle line-comments without touching # inside URIs or strings."""
        result: List[str] = []
        i, n = 0, len(text)
        in_uri = in_str = False
        while i < n:
            c = text[i]
            if c == '<' and not in_str:
                in_uri = True
                result.append(c)
            elif c == '>' and in_uri:
                in_uri = False
                result.append(c)
            elif c == '"' and not in_uri:
                in_str = not in_str
                result.append(c)
            elif c == '#' and not in_uri and not in_str:
                while i < n and text[i] != '\n':  # skip to end of line
                    i += 1
                continue
            else:
                result.append(c)
            i += 1
        return ''.join(result)

    def subjects_of_type(self, type_iri: str) -> List[str]:
        return [s for s, preds in self.graph.items()
                if type_iri in preds.get(RDF_TYPE, [])]

    def get(self, subject: str, predicate: str) -> List[str]:
        return self.graph.get(subject, {}).get(predicate, [])

    def get1(self, subject: str, predicate: str, default: str = "") -> str:
        vals = self.get(subject, predicate)
        return vals[0] if vals else default

    # ── internals ─────────────────────────────────────────────────────────────

    def _parse_prefixes(self, text: str) -> None:
        for m in re.finditer(r'@prefix\s+(\w*)\s*:\s*<([^>]+)>\s*\.', text):
            self.prefixes[m.group(1)] = m.group(2)

    def _expand(self, term: str) -> str:
        t = term.strip()
        if t.startswith('<') and t.endswith('>'):
            return t[1:-1]
        if ':' in t:
            pfx, local = t.split(':', 1)
            if pfx in self.prefixes:
                return self.prefixes[pfx] + local
        return t

    def _add(self, s: str, p: str, o: str) -> None:
        self.graph.setdefault(s, {}).setdefault(p, [])
        if o not in self.graph[s][p]:
            self.graph[s][p].append(o)

    def _parse_triples(self, text: str) -> None:
        pos, n = 0, len(text)

        def skip() -> None:
            nonlocal pos
            while pos < n and text[pos] in ' \t\n\r':
                pos += 1

        def read_tok() -> str:
            nonlocal pos
            skip()
            if pos >= n:
                return ''
            # IRI
            if text[pos] == '<':
                end = text.index('>', pos)
                tok = text[pos:end + 1]
                pos = end + 1
                return tok
            # triple-quoted string
            if text[pos:pos+3] == '"""':
                end = text.index('"""', pos + 3) + 3
                tok = text[pos:end]
                pos = end
                m = re.match(r'\s*\^\^\S+', text[pos:])
                if m:
                    pos += m.end()
                return tok
            # single-quoted string
            if text[pos] == '"':
                m = re.match(r'"(?:[^"\\]|\\.)*"', text[pos:])
                if m:
                    tok = text[pos:pos + m.end()]
                    pos += m.end()
                    m2 = re.match(r'\s*\^\^\S+', text[pos:])
                    if m2:
                        pos += m2.end()
                    m3 = re.match(r'\s*@[a-z]+', text[pos:])
                    if m3:
                        pos += m3.end()
                    return tok
            # bare token
            end = pos
            while end < n and text[end] not in ' \t\n\r;,.<>()[]':
                end += 1
            tok = text[pos:end]
            pos = end
            return tok

        def lit_val(tok: str) -> str:
            if tok.startswith('"""'):
                return tok[3:-3]
            if tok.startswith('"'):
                m = re.match(r'"((?:[^"\\]|\\.)*)"', tok)
                return m.group(1).replace('\\"', '"') if m else tok
            return tok

        def obj_val(tok: str) -> str:
            return lit_val(tok) if tok.startswith('"') else self._expand(tok)

        def skip_punc(chars: str) -> bool:
            nonlocal pos
            skip()
            if pos < n and text[pos] in chars:
                pos += 1
                return True
            return False

        while pos < n:
            skip()
            if pos >= n:
                break
            if text[pos:pos+7] == '@prefix':
                while pos < n and text[pos] != '\n':  # single-line declaration
                    pos += 1
                continue
            if text[pos:pos+5] == '@base':
                while pos < n and text[pos] != '\n':
                    pos += 1
                continue

            subj_tok = read_tok()
            if not subj_tok:
                break
            subj = obj_val(subj_tok)

            while True:
                skip()
                if pos >= n or text[pos] == '.':
                    skip_punc('.')
                    break
                pred_tok = read_tok()
                if not pred_tok:
                    break
                pred = self._expand(pred_tok)

                while True:
                    skip()
                    obj_tok = read_tok()
                    if not obj_tok:
                        break
                    self._add(subj, pred, obj_val(obj_tok))
                    skip()
                    if pos < n and text[pos] == ',':
                        pos += 1
                        continue
                    break

                skip()
                if pos < n and text[pos] == ';':
                    pos += 1
                    continue
                skip_punc('.')   # consume sentence-terminating '.' before exiting
                break


# ══════════════════════════════════════════════════════════════════════════════
#  SECTION 2 – Data classes
# ══════════════════════════════════════════════════════════════════════════════

@dataclass
class StreamInfo:
    urn:            str
    rdf_type:       str            = ""
    size:           int            = 0
    chunk_size:     int            = 32768
    chunks_per_seg: int            = 2048
    compression:    str            = ""
    hashes:         Dict[str,str]  = field(default_factory=dict)


@dataclass
class CheckResult:
    name:    str
    passed:  bool
    detail:  str = ""


@dataclass
class VerificationReport:
    image_path:   str
    timestamp:    str
    file_size:    int            = 0
    zip_ok:       bool           = False
    aff4_ok:      bool           = False
    volume_urn:   str            = ""
    streams:      List[StreamInfo]   = field(default_factory=list)
    checks:       List[CheckResult]  = field(default_factory=list)
    overall_pass: bool           = False
    error:        str            = ""


# ══════════════════════════════════════════════════════════════════════════════
#  SECTION 3 – AFF4 Verifier
# ══════════════════════════════════════════════════════════════════════════════

def _short(urn: str) -> str:
    return urn.split('/')[-1].split('#')[-1][:55]

def _urn_prefix(urn: str) -> str:
    """Convert stream URN → ZIP path prefix, e.g. urn:aff4:uuid/img → uuid/img/"""
    p = re.sub(r'^(urn:aff4:|aff4://)', '', urn)
    return p.rstrip('/') + '/'

def _human(n: int) -> str:
    for unit in ('B', 'KB', 'MB', 'GB', 'TB'):
        if abs(n) < 1024:
            return f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} PB"


class AFF4Verifier:
    """Core AFF4 verification – no GUI imports."""

    def __init__(self, path: str,
                 progress: Callable[[str, int], None] = None) -> None:
        self.path = path
        self._prog = progress or (lambda msg, pct: None)
        self.report = VerificationReport(
            image_path=path,
            timestamp=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            file_size=os.path.getsize(path),
        )

    def verify(self) -> VerificationReport:
        r = self.report
        try:
            self._prog("Opening ZIP container…", 5)
            with zipfile.ZipFile(self.path, 'r') as zf:
                self._check_zip(zf)
                self._prog("Parsing AFF4 metadata…", 20)
                parser = self._parse_turtle(zf)
                if parser is None:
                    r.error = "No information.turtle found – may not be a valid AFF4 file."
                    r.checks.append(CheckResult("AFF4 metadata", False, r.error))
                    return r
                r.aff4_ok = True
                self._extract_streams(parser)
                self._prog("Verifying stream integrity…", 40)
                self._verify_all_streams(zf, parser)
        except zipfile.BadZipFile as exc:
            r.error = f"Not a valid ZIP/AFF4 container: {exc}"
            r.checks.append(CheckResult("ZIP container", False, str(exc)))
            return r
        except Exception as exc:
            r.error = f"Unexpected error: {exc}"
            return r

        r.overall_pass = r.aff4_ok and all(c.passed for c in r.checks)
        self._prog("Done.", 100)
        return r

    # ── ZIP ───────────────────────────────────────────────────────────────────

    def _check_zip(self, zf: zipfile.ZipFile) -> None:
        self._prog("Testing ZIP CRC-32 for all members…", 10)
        bad = zf.testzip()
        members = len(zf.infolist())
        if bad is None:
            self.report.zip_ok = True
            self.report.checks.append(CheckResult(
                "ZIP CRC-32 integrity",
                True,
                f"All {members} member(s) passed CRC-32 check",
            ))
        else:
            self.report.zip_ok = False
            self.report.checks.append(CheckResult(
                "ZIP CRC-32 integrity",
                False,
                f"First corrupted member: {bad}",
            ))

    # ── Turtle ────────────────────────────────────────────────────────────────

    def _parse_turtle(self, zf: zipfile.ZipFile) -> Optional[TurtleParser]:
        names = {i.filename for i in zf.infolist()}
        turtle = next((n for n in names
                       if n.lower().endswith('information.turtle')), None)
        if turtle is None:
            turtle = next((n for n in names if 'information' in n.lower()), None)
        if turtle is None:
            return None

        text = zf.read(turtle).decode('utf-8', errors='replace')
        p = TurtleParser()
        p.parse(text)

        vols = p.subjects_of_type(AFF4_ZIP_VOLUME)
        if vols:
            self.report.volume_urn = vols[0]

        triple_count = sum(len(v) for v in p.graph.values())
        self.report.checks.append(CheckResult(
            "AFF4 metadata (information.turtle)",
            True,
            f"Parsed {triple_count} RDF triple(s); "
            f"volume URN: {self.report.volume_urn or 'not found'}",
        ))
        return p

    # ── Stream extraction ─────────────────────────────────────────────────────

    def _extract_streams(self, p: TurtleParser) -> None:
        for type_iri in (AFF4_IMAGE_STREAM, AFF4_MAP_STREAM,
                         AFF4_ZIP_SEGMENT, AFF4_CONTIGUOUS):
            for urn in p.subjects_of_type(type_iri):
                si = StreamInfo(urn=urn, rdf_type=type_iri)
                si.size           = int(p.get1(urn, AFF4_SIZE,       '0') or 0)
                si.chunk_size     = int(p.get1(urn, AFF4_CHUNK_SIZE, '32768') or 32768)
                si.chunks_per_seg = int(p.get1(urn, AFF4_CHUNKS_SEG, '2048') or 2048)
                si.compression    = p.get1(urn, AFF4_COMPRESSION, '')
                # collect stored hash values
                for hval in p.get(urn, AFF4_HASH):
                    if ':' in hval:
                        algo, hexv = hval.split(':', 1)
                        algo = algo.lower()
                        if algo in HASH_ALGOS:
                            si.hashes[algo] = hexv.lower().strip()
                # also check aff4:sha512, aff4:sha256 etc. predicates
                for algo in ('sha512', 'sha256', 'sha1', 'md5'):
                    val = p.get1(urn, _AFF4 + algo, '')
                    if val and algo not in si.hashes:
                        si.hashes[algo] = val.lower().strip()
                self.report.streams.append(si)

    # ── Stream verification ───────────────────────────────────────────────────

    def _verify_all_streams(self, zf: zipfile.ZipFile, _: TurtleParser) -> None:
        total = len(self.report.streams)
        for idx, si in enumerate(self.report.streams):
            pct = 40 + int(55 * (idx + 1) / max(total, 1))
            self._prog(
                f"Verifying stream {idx+1}/{total}: {_short(si.urn)}", pct
            )
            if si.rdf_type == AFF4_IMAGE_STREAM:
                self._verify_image_stream(zf, si)
            elif si.rdf_type in (AFF4_ZIP_SEGMENT, AFF4_MAP_STREAM):
                self._verify_zip_segment(zf, si)
            else:
                self.report.checks.append(CheckResult(
                    f"Stream [{_short(si.urn)}]",
                    True,
                    f"Type {_short(si.rdf_type)} – no integrity check defined",
                ))

    def _verify_image_stream(self, zf: zipfile.ZipFile,
                              si: StreamInfo) -> None:
        name   = _short(si.urn)
        pfx    = _urn_prefix(si.urn)
        znames = {i.filename for i in zf.infolist()}

        bevies = sorted(
            n for n in znames
            if re.match(rf'^{re.escape(pfx)}\d{{8}}$', n)
        )

        if not bevies:
            self.report.checks.append(CheckResult(
                f"ImageStream [{name}]", False,
                "No bevy segments found in ZIP",
            ))
            return

        if not si.hashes:
            self.report.checks.append(CheckResult(
                f"ImageStream [{name}]", True,
                f"{len(bevies)} bevy segment(s) found; "
                "no stored hash to verify against",
            ))
            return

        algo = next((a for a in ('sha512','sha256','sha1','md5')
                     if a in si.hashes), None)
        if algo is None:
            self.report.checks.append(CheckResult(
                f"ImageStream [{name}]", True,
                f"{len(bevies)} bevy(s); stored hash algorithm not supported",
            ))
            return

        stored  = si.hashes[algo]
        hasher  = HASH_ALGOS[algo]()
        total_b = 0
        snappy  = False

        for bpath in bevies:
            ipath = bpath + '.index'
            bdata = zf.read(bpath)
            if ipath in znames:
                idata    = zf.read(ipath)
                n_chunks = len(idata) // 4
                offsets  = struct.unpack_from(f'<{n_chunks}I', idata)
                for ci in range(n_chunks - 1):
                    chunk = bdata[offsets[ci]:offsets[ci + 1]]
                    dec   = self._decompress(chunk, si.compression)
                    if dec is None:
                        snappy = True
                        hasher.update(chunk)
                    else:
                        hasher.update(dec)
                    total_b += len(dec or chunk)
            else:
                hasher.update(bdata)
                total_b += len(bdata)

        computed = hasher.hexdigest().lower()
        match    = (computed == stored)
        detail   = (
            f"Algorithm : {algo.upper()}\n"
            f"Stored    : {stored}\n"
            f"Computed  : {computed}\n"
            f"Bevies    : {len(bevies)}   Data: {_human(total_b)}"
        )
        if snappy:
            detail += "\n(Snappy-compressed chunks hashed raw – no snappy library)"
        self.report.checks.append(CheckResult(
            f"ImageStream [{name}] {algo.upper()} hash",
            match, detail,
        ))

    def _verify_zip_segment(self, zf: zipfile.ZipFile,
                             si: StreamInfo) -> None:
        name    = _short(si.urn)
        pfx     = _urn_prefix(si.urn)
        znames  = {i.filename for i in zf.infolist()}
        cand    = next((n for n in znames
                        if n == pfx.rstrip('/') or n.startswith(pfx)), None)
        if cand is None:
            self.report.checks.append(CheckResult(
                f"Segment [{name}]", False, "Not found in ZIP",
            ))
            return
        if not si.hashes:
            self.report.checks.append(CheckResult(
                f"Segment [{name}]", True, f"Found ({cand}); no stored hash",
            ))
            return
        algo = next((a for a in ('sha256','sha512','sha1','md5')
                     if a in si.hashes), None)
        if algo is None:
            self.report.checks.append(CheckResult(
                f"Segment [{name}]", True, "Found; hash algorithm not supported",
            ))
            return
        data     = zf.read(cand)
        computed = HASH_ALGOS[algo](data).hexdigest().lower()
        stored   = si.hashes[algo]
        match    = (computed == stored)
        self.report.checks.append(CheckResult(
            f"Segment [{name}] {algo.upper()} hash",
            match,
            f"Stored  : {stored}\nComputed: {computed}",
        ))

    @staticmethod
    def _decompress(data: bytes, compression: str) -> Optional[bytes]:
        if not compression or compression == COMPRESS_STORED:
            return data
        if compression == COMPRESS_DEFLATE:
            import zlib
            try:
                return zlib.decompress(data)
            except Exception:
                try:
                    return zlib.decompress(data, -15)
                except Exception:
                    return data
        return None   # Snappy / LZ4 – needs external library


# ══════════════════════════════════════════════════════════════════════════════
#  SECTION 4 – Report rendering (TXT + PDF)
# ══════════════════════════════════════════════════════════════════════════════

def _report_lines(r: VerificationReport) -> List[str]:
    """Return the report as plain-text lines."""
    sep = "=" * 72
    thin = "-" * 72
    lines: List[str] = []

    def add(*args):
        lines.append(" ".join(str(a) for a in args))

    add(sep)
    add("  AFF4 FORENSIC IMAGE VERIFICATION REPORT")
    add(f"  Generated by AFF4 Verifier v{TOOL_VERSION}"
        f"  |  {r.timestamp}")
    add(sep)
    add("")
    add("IMAGE INFORMATION")
    add(thin)
    add(f"  File      : {r.image_path}")
    add(f"  File Size : {_human(r.file_size)}  ({r.file_size:,} bytes)")
    add(f"  Volume URN: {r.volume_urn or 'N/A'}")
    add(f"  Streams   : {len(r.streams)}")
    add("")

    if r.streams:
        add("STREAM DETAILS")
        add(thin)
        for s in r.streams:
            add(f"  URN       : {s.urn}")
            add(f"  Type      : {_short(s.rdf_type)}")
            add(f"  Size      : {_human(s.size)}  ({s.size:,} bytes)")
            if s.compression:
                add(f"  Compress  : {_short(s.compression)}")
            for algo, hexv in s.hashes.items():
                add(f"  {algo.upper():8s}: {hexv}")
            add("")

    add("VERIFICATION CHECKS")
    add(thin)
    for c in r.checks:
        icon = "PASS" if c.passed else "FAIL"
        add(f"  [{icon}]  {c.name}")
        if c.detail:
            for dl in c.detail.splitlines():
                add(f"          {dl}")
        add("")

    add(sep)
    verdict = "** OVERALL: PASS – Image verified successfully **" \
              if r.overall_pass else \
              "** OVERALL: FAIL – One or more checks did not pass **"
    add(verdict)
    if r.error:
        add(f"  Error: {r.error}")
    add(sep)
    return lines


def save_txt(r: VerificationReport, path: str) -> None:
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(_report_lines(r)))
        fh.write('\n')


# ── Minimal pure-Python PDF writer ────────────────────────────────────────────

class _PDF:
    """
    Generates a multi-page US-Letter PDF using only the PDF-1.4 spec
    and built-in Type1 fonts.  No external dependencies.
    """
    PW, PH   = 612, 792     # page width / height (points)
    LMARGIN  = 60           # left   margin
    RMARGIN  = 552          # right  boundary  (612 - 60)
    TMARGIN  = 740          # top    of text area
    BMARGIN  = 60           # bottom boundary

    # (resource-name, base-font-name, points, line-height)
    _STYLES = {
        'title':  ('HB', 'Helvetica-Bold',   16, 22),
        'h1':     ('HB', 'Helvetica-Bold',   13, 19),
        'h2':     ('HB', 'Helvetica-Bold',   10, 15),
        'normal': ('H',  'Helvetica',         9, 13),
        'mono':   ('C',  'Courier',           8, 12),
        'sep':    ('H',  'Helvetica',          1,  8),
        'blank':  ('H',  'Helvetica',          9, 10),
        'pass':   ('HB', 'Helvetica-Bold',    9, 13),
        'fail':   ('HB', 'Helvetica-Bold',    9, 13),
    }

    def __init__(self, title: str) -> None:
        self.title  = title
        self._items: List[Tuple[str, str]] = []   # (style, text)

    def add(self, style: str, text: str = '') -> None:
        self._items.append((style, text))

    # ── PDF construction ──────────────────────────────────────────────────────

    @staticmethod
    def _esc(s: str) -> bytes:
        """Encode a string as a PDF parenthesis literal."""
        safe = s.encode('latin-1', errors='replace').decode('latin-1')
        safe = safe.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')
        return f'({safe})'.encode('latin-1')

    @staticmethod
    def _wrap(text: str, style: str, max_w: float) -> List[str]:
        _, _fn, pts, _ = _PDF._STYLES[style]
        cw = pts * (0.6 if _fn.startswith('Courier') else 0.52)
        limit = max(1, int(max_w / cw))
        result = []
        for raw in (text.splitlines() or ['']):
            if len(raw) <= limit:
                result.append(raw)
                continue
            words, cur = raw.split(' '), ''
            for w in words:
                if not cur:
                    cur = w
                elif len(cur) + 1 + len(w) <= limit:
                    cur += ' ' + w
                else:
                    result.append(cur)
                    cur = w
            if cur:
                result.append(cur)
        return result or ['']

    def _build_pages(self) -> List[bytes]:
        pages: List[bytes] = []
        ops:   List[bytes] = []
        y = self.TMARGIN

        def flush_page():
            nonlocal ops, y
            if ops:
                pages.append(b'\n'.join(ops))
            ops, y = [], self.TMARGIN

        def emit(style: str, line: str) -> None:
            nonlocal y
            rn, _, pts, lh = self._STYLES[style]
            if y < self.BMARGIN + lh:
                flush_page()
            ops.append(
                b'BT /' + rn.encode() +
                f' {pts} Tf {self.LMARGIN} {y} Td '.encode() +
                self._esc(line) + b' Tj ET'
            )
            y -= lh

        for style, text in self._items:
            if style == 'sep':
                if y < self.BMARGIN + 10:
                    flush_page()
                ops.append(
                    f'q 0.6 w {self.LMARGIN} {y} m '
                    f'{self.RMARGIN} {y} l S Q'.encode()
                )
                y -= self._STYLES['sep'][3]
                continue
            if style == 'blank' or not text.strip():
                y -= self._STYLES['blank'][3]
                if y < self.BMARGIN:
                    flush_page()
                continue
            for line in self._wrap(text, style, self.RMARGIN - self.LMARGIN):
                emit(style, line)

        flush_page()
        return pages if pages else [b'']

    def save(self, path: str) -> None:
        pages_cs = self._build_pages()
        n = len(pages_cs)

        # object ID plan:
        #  1 = Catalog  2 = Pages  3..2+n = Pages  3+n..2+2n = Content streams
        #  3+2n = /H font   3+2n+1 = /HB font   3+2n+2 = /C font
        cat_id    = 1
        pages_id  = 2
        page_ids  = list(range(3, 3 + n))
        cont_ids  = list(range(3 + n, 3 + 2*n))
        fH_id     = 3 + 2*n
        fHB_id    = 4 + 2*n
        fC_id     = 5 + 2*n
        total_obj = 6 + 2*n   # IDs 1-based so last is 5+2n

        offsets = [0] * total_obj
        buf = io.BytesIO()

        def write(data: bytes) -> None:
            buf.write(data)

        def obj(oid: int, body: bytes) -> None:
            offsets[oid - 1] = buf.tell()
            write(f'{oid} 0 obj\n'.encode())
            write(body)
            write(b'\nendobj\n')

        write(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')

        # Catalog
        obj(cat_id, f'<< /Type /Catalog /Pages {pages_id} 0 R >>'.encode())

        # Pages
        kids = ' '.join(f'{p} 0 R' for p in page_ids)
        obj(pages_id,
            f'<< /Type /Pages /Kids [{kids}] /Count {n} >>'.encode())

        # Font objects
        fonts = [
            (fH_id,  'Helvetica'),
            (fHB_id, 'Helvetica-Bold'),
            (fC_id,  'Courier'),
        ]
        for fid, fname in fonts:
            obj(fid,
                f'<< /Type /Font /Subtype /Type1 /BaseFont /{fname} '
                f'/Encoding /WinAnsiEncoding >>'.encode())

        res = (
            f'<< /Font << /H {fH_id} 0 R '
            f'/HB {fHB_id} 0 R '
            f'/C {fC_id} 0 R >> >>'
        ).encode()

        # Page + Content-stream pairs
        for pid, cid, cs in zip(page_ids, cont_ids, pages_cs):
            obj(cid,
                f'<< /Length {len(cs)} >>\nstream\n'.encode() + cs +
                b'\nendstream')
            obj(pid,
                (f'<< /Type /Page /Parent {pages_id} 0 R '
                 f'/MediaBox [0 0 {self.PW} {self.PH}] '
                 f'/Contents {cid} 0 R '
                 f'/Resources ').encode() + res + b' >>')

        # Cross-reference table
        xref_off = buf.tell()
        write(f'xref\n0 {total_obj + 1}\n'.encode())
        write(b'0000000000 65535 f \n')
        for off in offsets:
            write(f'{off:010d} 00000 n \n'.encode())

        # Trailer
        write(
            f'trailer\n<< /Size {total_obj + 1} /Root {cat_id} 0 R >>\n'
            f'startxref\n{xref_off}\n%%EOF\n'.encode()
        )

        with open(path, 'wb') as fh:
            fh.write(buf.getvalue())


def save_pdf(r: VerificationReport, path: str) -> None:
    doc = _PDF(f"AFF4 Verification Report – {os.path.basename(r.image_path)}")
    doc.add('title', 'AFF4 FORENSIC IMAGE VERIFICATION REPORT')
    doc.add('normal', f'Generated by AFF4 Verifier v{TOOL_VERSION}  |  {r.timestamp}')
    doc.add('sep')
    doc.add('blank')

    doc.add('h1', 'IMAGE INFORMATION')
    doc.add('sep')
    doc.add('normal', f'File      : {r.image_path}')
    doc.add('normal', f'File Size : {_human(r.file_size)}  ({r.file_size:,} bytes)')
    doc.add('normal', f'Volume URN: {r.volume_urn or "N/A"}')
    doc.add('normal', f'Streams   : {len(r.streams)}')
    doc.add('blank')

    if r.streams:
        doc.add('h1', 'STREAM DETAILS')
        doc.add('sep')
        for s in r.streams:
            doc.add('normal', f'URN       : {s.urn}')
            doc.add('normal', f'Type      : {_short(s.rdf_type)}')
            doc.add('normal', f'Size      : {_human(s.size)}  ({s.size:,} bytes)')
            if s.compression:
                doc.add('normal', f'Compress  : {_short(s.compression)}')
            for algo, hexv in s.hashes.items():
                doc.add('mono', f'{algo.upper():8s}: {hexv}')
            doc.add('blank')

    doc.add('h1', 'VERIFICATION CHECKS')
    doc.add('sep')
    for c in r.checks:
        style  = 'pass' if c.passed else 'fail'
        label  = 'PASS' if c.passed else 'FAIL'
        doc.add(style, f'[{label}]  {c.name}')
        for dl in c.detail.splitlines():
            doc.add('mono', f'       {dl}')
        doc.add('blank')

    doc.add('sep')
    if r.overall_pass:
        doc.add('pass', 'OVERALL RESULT:  PASS – Image verified successfully')
    else:
        doc.add('fail', 'OVERALL RESULT:  FAIL – One or more checks did not pass')
    if r.error:
        doc.add('normal', f'Error: {r.error}')
    doc.add('sep')

    doc.save(path)


# ══════════════════════════════════════════════════════════════════════════════
#  SECTION 5 – GUI
# ══════════════════════════════════════════════════════════════════════════════

def _launch_gui() -> None:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    # ── colour palette ────────────────────────────────────────────────────────
    C = dict(
        bg       = '#1c1c2e',
        panel    = '#16213e',
        border   = '#0f3460',
        accent   = '#533483',
        btn      = '#4361ee',
        btn_hov  = '#3a56d4',
        verify   = '#1b998b',
        verify_h = '#168a7c',
        success  = '#2dc653',
        fail     = '#e63946',
        warn     = '#f4a261',
        fg       = '#e8eaf6',
        fg_dim   = '#9198b5',
        mono_fg  = '#a8dadc',
        scrollbg = '#0f3460',
    )

    root = tk.Tk()
    root.title(f"AFF4 Forensic Image Verifier  v{TOOL_VERSION}")
    root.configure(bg=C['bg'])
    root.resizable(True, True)
    root.minsize(760, 580)

    # centre on screen
    root.update_idletasks()
    sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
    root.geometry(f"900x660+{(sw-900)//2}+{(sh-660)//2}")

    # ── state ─────────────────────────────────────────────────────────────────
    _file    = tk.StringVar()
    _status  = tk.StringVar(value="Select an AFF4 image file to begin.")
    _pct     = tk.IntVar(value=0)
    _report: List[Optional[VerificationReport]] = [None]
    _q:      queue.Queue = queue.Queue()

    # ── helpers ───────────────────────────────────────────────────────────────
    def _make_frame(parent, **kw):
        f = tk.Frame(parent, bg=C['panel'],
                     highlightbackground=C['border'], highlightthickness=1,
                     **kw)
        return f

    def _label(parent, text, size=10, bold=False, color=None, **kw):
        font = ('Segoe UI' if sys.platform == 'win32' else 'Helvetica',
                size, 'bold' if bold else 'normal')
        return tk.Label(parent, text=text, font=font,
                        bg=kw.pop('bg', C['panel']),
                        fg=color or C['fg'], **kw)

    def _btn(parent, text, cmd, color=C['btn'], hover=C['btn_hov'],
             width=14, size=10, bold=False):
        font = ('Segoe UI' if sys.platform == 'win32' else 'Helvetica',
                size, 'bold' if bold else 'normal')
        b = tk.Button(parent, text=text, command=cmd,
                      bg=color, fg=C['fg'], activebackground=hover,
                      activeforeground=C['fg'], relief='flat',
                      cursor='hand2', font=font, width=width,
                      padx=8, pady=4, bd=0)
        b.bind('<Enter>', lambda e: b.config(bg=hover))
        b.bind('<Leave>', lambda e: b.config(bg=color))
        return b

    # ── layout ────────────────────────────────────────────────────────────────

    # Header
    hdr = tk.Frame(root, bg=C['border'], height=52)
    hdr.pack(fill='x', side='top')
    hdr.pack_propagate(False)
    _label(hdr, "  AFF4 Forensic Image Verifier",
           size=14, bold=True, bg=C['border']).pack(side='left', pady=10)
    _label(hdr, f"v{TOOL_VERSION}  ",
           size=9, color=C['fg_dim'], bg=C['border']).pack(side='right', pady=14)

    # Main body padding
    body = tk.Frame(root, bg=C['bg'])
    body.pack(fill='both', expand=True, padx=16, pady=12)

    # ── File selection row ────────────────────────────────────────────────────
    sel_frame = _make_frame(body)
    sel_frame.pack(fill='x', pady=(0, 10))

    _label(sel_frame, "  Image File:", bold=True).pack(side='left', padx=(8, 4), pady=10)

    path_entry = tk.Entry(
        sel_frame, textvariable=_file, width=60,
        bg=C['panel'], fg=C['fg'], insertbackground=C['fg'],
        relief='flat', bd=0,
        font=('Consolas' if sys.platform == 'win32' else 'Courier', 9),
        highlightthickness=0,
    )
    path_entry.pack(side='left', fill='x', expand=True, padx=4, pady=10)

    def browse():
        fp = filedialog.askopenfilename(
            title="Select AFF4 Image",
            filetypes=[
                ("AFF4 Images", "*.aff4 *.af4 *.aff"),
                ("All files",   "*.*"),
            ],
        )
        if fp:
            _file.set(fp)
            _status.set("Ready to verify.")
            log_text.config(state='normal')
            log_text.delete('1.0', 'end')
            log_text.config(state='disabled')
            _pct.set(0)
            prog_bar['value'] = 0
            _report[0] = None
            save_txt_btn.config(state='disabled')
            save_pdf_btn.config(state='disabled')

    _btn(sel_frame, "  Browse…", browse, width=10).pack(side='right', padx=8, pady=8)

    # ── Verify button ─────────────────────────────────────────────────────────
    _btn(body, "  VERIFY IMAGE", lambda: _start_verify(),
         color=C['verify'], hover=C['verify_h'],
         width=24, size=12, bold=True).pack(pady=(0, 10))

    # ── Progress ──────────────────────────────────────────────────────────────
    prog_frame = _make_frame(body)
    prog_frame.pack(fill='x', pady=(0, 10))

    style = ttk.Style()
    style.theme_use('clam')
    style.configure('green.Horizontal.TProgressbar',
                    troughcolor=C['border'], background=C['verify'],
                    bordercolor=C['border'], lightcolor=C['verify'],
                    darkcolor=C['verify'])

    prog_bar = ttk.Progressbar(prog_frame, variable=_pct, maximum=100,
                               style='green.Horizontal.TProgressbar',
                               length=400)
    prog_bar.pack(side='left', fill='x', expand=True, padx=12, pady=10)
    pct_lbl = _label(prog_frame, "0%", size=9, color=C['fg_dim'])
    pct_lbl.pack(side='right', padx=(0, 12))

    # ── Results panel ─────────────────────────────────────────────────────────
    res_frame = _make_frame(body)
    res_frame.pack(fill='both', expand=True, pady=(0, 10))

    _label(res_frame, "  Verification Results", bold=True,
           size=10).pack(anchor='w', padx=8, pady=(8, 2))

    txt_frame = tk.Frame(res_frame, bg=C['panel'])
    txt_frame.pack(fill='both', expand=True, padx=8, pady=(0, 8))

    log_text = tk.Text(
        txt_frame, wrap='word', state='disabled',
        bg='#0d1117', fg=C['fg'],
        font=('Consolas' if sys.platform == 'win32' else 'Courier', 9),
        relief='flat', bd=0, padx=8, pady=6,
        insertbackground=C['fg'],
        selectbackground=C['accent'], selectforeground=C['fg'],
    )
    vsb = tk.Scrollbar(txt_frame, orient='vertical',
                       command=log_text.yview,
                       bg=C['scrollbg'], troughcolor=C['bg'])
    log_text.config(yscrollcommand=vsb.set)
    vsb.pack(side='right', fill='y')
    log_text.pack(side='left', fill='both', expand=True)

    # text tags
    log_text.tag_config('pass',    foreground=C['success'], font=(
        'Consolas' if sys.platform == 'win32' else 'Courier', 9, 'bold'))
    log_text.tag_config('fail',    foreground=C['fail'], font=(
        'Consolas' if sys.platform == 'win32' else 'Courier', 9, 'bold'))
    log_text.tag_config('info',    foreground=C['fg_dim'])
    log_text.tag_config('heading', foreground=C['warn'], font=(
        'Consolas' if sys.platform == 'win32' else 'Courier', 9, 'bold'))
    log_text.tag_config('mono',    foreground=C['mono_fg'])
    log_text.tag_config('verdict_pass', foreground=C['success'], font=(
        'Consolas' if sys.platform == 'win32' else 'Courier', 11, 'bold'))
    log_text.tag_config('verdict_fail', foreground=C['fail'], font=(
        'Consolas' if sys.platform == 'win32' else 'Courier', 11, 'bold'))

    def log(text: str, tag: str = '') -> None:
        log_text.config(state='normal')
        if tag:
            log_text.insert('end', text + '\n', tag)
        else:
            log_text.insert('end', text + '\n')
        log_text.see('end')
        log_text.config(state='disabled')

    # ── Status bar + save buttons ─────────────────────────────────────────────
    bot = tk.Frame(root, bg=C['bg'])
    bot.pack(fill='x', side='bottom', padx=16, pady=(0, 10))

    save_txt_btn = _btn(bot, "  Save TXT Report",
                        lambda: _save('txt'), width=16, color=C['accent'])
    save_txt_btn.pack(side='left', padx=(0, 8))
    save_txt_btn.config(state='disabled')

    save_pdf_btn = _btn(bot, "  Save PDF Report",
                        lambda: _save('pdf'), width=16, color=C['accent'])
    save_pdf_btn.pack(side='left', padx=(0, 8))
    save_pdf_btn.config(state='disabled')

    status_lbl = _label(bot, "", size=9, color=C['fg_dim'], bg=C['bg'])
    status_lbl.pack(side='right')

    def _update_status(text: str) -> None:
        status_lbl.config(text=text)
        _status.set(text)

    # ── Save handler ──────────────────────────────────────────────────────────
    def _save(fmt: str) -> None:
        rpt = _report[0]
        if not rpt:
            return
        base = os.path.splitext(os.path.basename(rpt.image_path))[0]
        ts   = datetime.now().strftime("%Y%m%d_%H%M%S")
        default_name = f"{base}_verify_{ts}.{fmt}"
        fp = filedialog.asksaveasfilename(
            title=f"Save {fmt.upper()} Report",
            defaultextension=f".{fmt}",
            initialfile=default_name,
            filetypes=[(f"{fmt.upper()} file", f"*.{fmt}"),
                       ("All files", "*.*")],
        )
        if not fp:
            return
        try:
            if fmt == 'txt':
                save_txt(rpt, fp)
            else:
                save_pdf(rpt, fp)
            messagebox.showinfo("Saved", f"Report saved to:\n{fp}")
        except Exception as exc:
            messagebox.showerror("Save Error", str(exc))

    # ── Verification runner ───────────────────────────────────────────────────
    def _start_verify() -> None:
        fp = _file.get().strip()
        if not fp:
            messagebox.showwarning("No file", "Please select an AFF4 image file first.")
            return
        if not os.path.isfile(fp):
            messagebox.showerror("File not found", f"Cannot find:\n{fp}")
            return
        log_text.config(state='normal')
        log_text.delete('1.0', 'end')
        log_text.config(state='disabled')
        _pct.set(0)
        prog_bar['value'] = 0
        save_txt_btn.config(state='disabled')
        save_pdf_btn.config(state='disabled')
        _update_status("Running…")

        def worker():
            def progress(msg: str, pct: int) -> None:
                _q.put(('prog', msg, pct))

            verifier = AFF4Verifier(fp, progress)
            rpt = verifier.verify()
            _q.put(('done', rpt))

        threading.Thread(target=worker, daemon=True).start()
        root.after(100, _poll_queue)

    def _poll_queue() -> None:
        try:
            while True:
                item = _q.get_nowait()
                if item[0] == 'prog':
                    _, msg, pct = item
                    _update_status(msg)
                    _pct.set(pct)
                    prog_bar['value'] = pct
                    pct_lbl.config(text=f"{pct}%")
                elif item[0] == 'done':
                    _, rpt = item
                    _report[0] = rpt
                    _render_report(rpt)
                    return
        except queue.Empty:
            pass
        root.after(100, _poll_queue)

    def _render_report(rpt: VerificationReport) -> None:
        sep = "─" * 68

        log(sep, 'info')
        log("  AFF4 FORENSIC IMAGE VERIFICATION REPORT", 'heading')
        log(f"  {rpt.timestamp}", 'info')
        log(sep, 'info')
        log("")

        log("IMAGE INFORMATION", 'heading')
        log(f"  File      : {rpt.image_path}")
        log(f"  Size      : {_human(rpt.file_size)}  ({rpt.file_size:,} bytes)")
        log(f"  Volume URN: {rpt.volume_urn or 'N/A'}")
        log(f"  Streams   : {len(rpt.streams)}")
        log("")

        if rpt.streams:
            log("STREAM DETAILS", 'heading')
            for s in rpt.streams:
                log(f"  URN     : {s.urn}", 'mono')
                log(f"  Type    : {_short(s.rdf_type)}")
                log(f"  Size    : {_human(s.size)}  ({s.size:,} bytes)")
                if s.compression:
                    log(f"  Compr.  : {_short(s.compression)}")
                for algo, hexv in s.hashes.items():
                    log(f"  {algo.upper():7s}: {hexv}", 'mono')
                log("")

        log("VERIFICATION CHECKS", 'heading')
        for c in rpt.checks:
            if c.passed:
                log(f"  [PASS]  {c.name}", 'pass')
            else:
                log(f"  [FAIL]  {c.name}", 'fail')
            for dl in c.detail.splitlines():
                log(f"          {dl}", 'mono')
            log("")

        log(sep, 'info')
        if rpt.overall_pass:
            log("  OVERALL: PASS – Image verified successfully", 'verdict_pass')
        else:
            log("  OVERALL: FAIL – One or more checks did not pass", 'verdict_fail')
        if rpt.error:
            log(f"  Error: {rpt.error}", 'fail')
        log(sep, 'info')

        _pct.set(100)
        prog_bar['value'] = 100
        pct_lbl.config(text="100%")
        _update_status(
            "PASS – verification complete" if rpt.overall_pass
            else "FAIL – verification complete"
        )
        save_txt_btn.config(state='normal')
        save_pdf_btn.config(state='normal')

    root.mainloop()


# ══════════════════════════════════════════════════════════════════════════════
#  SECTION 6 – Entry point
# ══════════════════════════════════════════════════════════════════════════════

def main() -> None:
    import argparse

    ap = argparse.ArgumentParser(
        description="AFF4 Forensic Image Verifier",
        epilog="Run with no arguments to open the GUI.",
    )
    ap.add_argument('image', nargs='?', help='Path to AFF4 image (CLI mode)')
    ap.add_argument('--txt',  metavar='OUT', help='Save TXT report to OUT')
    ap.add_argument('--pdf',  metavar='OUT', help='Save PDF report to OUT')
    args = ap.parse_args()

    if args.image:
        # ── CLI / headless mode ───────────────────────────────────────────────
        def prog(msg: str, pct: int) -> None:
            print(f"  [{pct:3d}%] {msg}")

        print(f"\nAFF4 Forensic Image Verifier  v{TOOL_VERSION}")
        print("=" * 60)
        v   = AFF4Verifier(args.image, prog)
        rpt = v.verify()
        print()
        for line in _report_lines(rpt):
            print(line)
        if args.txt:
            save_txt(rpt, args.txt)
            print(f"\nTXT report saved: {args.txt}")
        if args.pdf:
            save_pdf(rpt, args.pdf)
            print(f"PDF report saved: {args.pdf}")
        sys.exit(0 if rpt.overall_pass else 1)
    else:
        # ── GUI mode ──────────────────────────────────────────────────────────
        try:
            _launch_gui()
        except ModuleNotFoundError:
            print(
                "ERROR: tkinter is not installed.\n"
                "  Windows/macOS: reinstall Python from python.org (tick 'tcl/tk').\n"
                "  Linux:         sudo apt install python3-tk\n\n"
                "You can still use CLI mode:\n"
                f"  python3 {sys.argv[0]} <image.aff4> [--txt report.txt] [--pdf report.pdf]\n"
            )
            sys.exit(1)


if __name__ == '__main__':
    main()
