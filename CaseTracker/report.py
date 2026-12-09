"""
Case reference output for DF Case Tracker: one list of simple blocks rendered three ways —
print-ready HTML, PDF (printed by Microsoft Edge / Chrome in headless mode) and Word .docx.
Standard library only.

Blocks (tuples):
    ("title", text, subtitle)          ("byline", [lines])
    ("h1", text)  ("h2", text, aside)  ("h3", text, aside)
    ("kv", [(label, value, mono), ...])
    ("table", headers, rows, {"mono": {col, ...}, "widths": [fractions]})
    ("p", text, "muted"|"")            ("pre", text)
"""
import html
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

E = lambda v: html.escape(str(v if v is not None else ""))  # noqa: E731


# ----------------------------------------------------------------------------- HTML
CSS = """
@page { size: letter; margin: 0.6in 0.6in 0.75in;
  @bottom-left { content: "%(foot)s"; font: 8.5px Segoe UI, Arial, sans-serif; color: #6b7685; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8.5px Segoe UI, Arial, sans-serif; color: #6b7685; } }
* { box-sizing: border-box; }
body { font: 10.5px/1.45 "Segoe UI", Calibri, Arial, sans-serif; color: #1b2230; margin: 0; }
.wrap { max-width: 7.3in; margin: 0 auto; padding: 24px 0 40px; }
.title { border-left: 5px solid #2f6fdf; padding: 2px 0 2px 14px; margin-bottom: 6px; }
.title h1 { font-size: 21px; margin: 0; letter-spacing: .2px; }
.title .sub { font-size: 12.5px; color: #4a5566; margin-top: 2px; }
.byline { color: #5d6878; font-size: 9.5px; margin: 0 0 14px 19px; }
h2.h1 { font-size: 13px; text-transform: uppercase; letter-spacing: 1.2px; color: #1f4fae; border-bottom: 1.5px solid #c9d6ec;
  padding-bottom: 3px; margin: 20px 0 8px; break-after: avoid; }
h3.h2 { font-size: 13px; margin: 18px 0 6px; padding: 6px 10px; background: #eef3fb; border-radius: 4px; display: flex;
  justify-content: space-between; align-items: baseline; break-after: avoid; }
h4.h3 { font-size: 11px; margin: 10px 0 4px; display: flex; gap: 10px; align-items: baseline; break-after: avoid; }
.aside { font-weight: 600; font-size: 9.5px; color: #1f4fae; background: #fff; border: 1px solid #c9d6ec; border-radius: 10px; padding: 1px 8px; }
h4 .aside { color: #5d6878; border-color: #dde3ea; }
table { border-collapse: collapse; width: 100%; margin: 2px 0 6px; break-inside: auto; }
tr { break-inside: avoid; }
th, td { text-align: left; vertical-align: top; padding: 3.5px 7px; border-bottom: 1px solid #e2e7ee; }
thead th { background: #f1f4f8; color: #3b4656; font-weight: 600; font-size: 9.5px; text-transform: uppercase; letter-spacing: .4px; }
table.kv th { width: 27%; color: #4a5566; font-weight: 600; background: #fafbfd; }
.mono { font-family: Consolas, "Cascadia Mono", Menlo, monospace; font-size: 9.5px; word-break: break-all; }
p.muted { color: #6b7685; } p { margin: 4px 0; }
pre { white-space: pre-wrap; font: inherit; background: #fafbfd; border: 1px solid #e2e7ee; border-radius: 4px; padding: 8px 10px; margin: 4px 0; }
.indent { margin-left: 22px; border-left: 2px solid #c9d6ec; padding-left: 10px; }
@media screen { body { background: #e9edf2; } .wrap { background: #fff; padding: 36px 44px 48px; margin: 18px auto; max-width: 8.3in;
  box-shadow: 0 2px 14px rgba(0,0,0,.12); } }
"""


def blocks_to_html(blocks, title, foot):
    out = []
    for b in blocks:
        k = b[0]
        if k == "title":
            out.append(f'<div class="title"><h1>{E(b[1])}</h1>' + (f'<div class="sub">{E(b[2])}</div>' if b[2] else "") + "</div>")
        elif k == "byline":
            out.append('<div class="byline">' + "<br>".join(E(x) for x in b[1] if x) + "</div>")
        elif k == "h1":
            out.append(f'<h2 class="h1">{E(b[1])}</h2>')
        elif k in ("h2", "h3"):
            tag, cls = ("h3", "h2") if k == "h2" else ("h4", "h3")
            aside = f'<span class="aside">{E(b[2])}</span>' if len(b) > 2 and b[2] else ""
            out.append(f'<{tag} class="{cls}"><span>{E(b[1])}</span>{aside}</{tag}>')
        elif k == "kv":
            rows = "".join(f'<tr><th>{E(lab)}</th><td class="{"mono" if mono else ""}">{E(val)}</td></tr>'
                           for lab, val, mono in b[1] if val not in (None, ""))
            if rows:
                out.append(f'<table class="kv">{rows}</table>')
        elif k == "table":
            heads, rows, opt = b[1], b[2], (b[3] if len(b) > 3 else {}) or {}
            mono, widths = opt.get("mono") or set(), opt.get("widths")
            cg = "<colgroup>" + "".join(f'<col style="width:{w * 100:.0f}%">' for w in widths) + "</colgroup>" if widths else ""
            th = "".join(f"<th>{E(h)}</th>" for h in heads)
            body = "".join("<tr>" + "".join(f'<td class="{"mono" if i in mono else ""}">{E(c)}</td>' for i, c in enumerate(r)) + "</tr>"
                           for r in rows)
            out.append(f'<table class="{opt.get("cls", "")}">{cg}<thead><tr>{th}</tr></thead><tbody>{body}</tbody></table>')
        elif k == "p":
            out.append(f'<p class="{b[2] if len(b) > 2 else ""}">{E(b[1])}</p>')
        elif k == "pre":
            out.append(f"<pre>{E(b[1])}</pre>")
        elif k == "indent":
            out.append('<div class="indent">' if b[1] else "</div>")
    css = CSS.replace("%(foot)s", foot.replace("\\", "\\\\").replace('"', '\\"'))
    return (f'<!DOCTYPE html><html><head><meta charset="utf-8"><title>{E(title)}</title><style>{css}</style></head>'
            f'<body><div class="wrap">{"".join(out)}</div></body></html>')


# ----------------------------------------------------------------------------- PDF (Edge / Chrome headless)
def find_pdf_browser():
    """Microsoft Edge ships with Windows 10/11, so this normally finds it. CASETRACKER_PDF_BROWSER overrides."""
    env = os.environ.get("CASETRACKER_PDF_BROWSER")
    if env and Path(env).exists():
        return env
    cands = []
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
        if base:
            cands += [Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
                      Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe"]
    cands += [Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
              Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")]
    for c in cands:
        if c.exists():
            return str(c)
    for n in ("msedge", "microsoft-edge", "google-chrome", "chromium", "chromium-browser"):
        w = shutil.which(n)
        if w:
            return w
    return None


def html_to_pdf(html_text, pdf_path):
    """Print HTML to a PDF with a headless browser. Returns True if the PDF was written."""
    browser = find_pdf_browser()
    if not browser:
        return False
    tmp = Path(tempfile.mkdtemp(prefix="dfct-pdf-"))
    try:
        src, out = tmp / "case.html", tmp / "case.pdf"
        src.write_text(html_text, encoding="utf-8")
        flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW: no console flash
        for headless in ("--headless=new", "--headless"):
            cmd = [browser, headless, "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                   "--disable-extensions", f"--user-data-dir={tmp / 'profile'}",
                   "--no-pdf-header-footer", "--print-to-pdf-no-header", f"--print-to-pdf={out}", src.as_uri()]
            if sys.platform != "win32" and hasattr(os, "geteuid") and os.geteuid() == 0:
                cmd.insert(2, "--no-sandbox")
            try:
                subprocess.run(cmd, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
            except (OSError, subprocess.TimeoutExpired):
                continue
            if out.exists() and out.stat().st_size > 1000:
                shutil.copyfile(out, pdf_path)
                return True
        return False
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ----------------------------------------------------------------------------- Word (.docx)
CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")  # Word refuses files containing control characters
X = lambda v: html.escape(CTRL.sub("", str(v if v is not None else "")), quote=False)  # noqa: E731
W_NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')
TEXT_W = 10368  # 7.2in usable width in twips (letter, 0.65in margins)
BORDER = '<w:top w:val="single" w:sz="4" w:color="D5DCE6"/><w:bottom w:val="single" w:sz="4" w:color="D5DCE6"/>' \
         '<w:insideH w:val="single" w:sz="4" w:color="D5DCE6"/>'


def _run(text, mono=False, bold=False, color=None, size=None):
    rpr = ""
    if mono:
        rpr += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>'
    if bold:
        rpr += "<w:b/>"
    if color:
        rpr += f'<w:color w:val="{color}"/>'
    if size or mono:
        rpr += f'<w:sz w:val="{size or 17}"/>'
    parts = str(text if text is not None else "").split("\n")
    body = "<w:br/>".join(f'<w:t xml:space="preserve">{X(p)}</w:t>' for p in parts)
    return f"<w:r>{'<w:rPr>' + rpr + '</w:rPr>' if rpr else ''}{body}</w:r>"


def _p(text="", style=None, **kw):
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    return f"<w:p>{ppr}{_run(text, **kw) if text != '' else ''}</w:p>"


def _cell(content_xml, width, fill=None):
    shd = f'<w:shd w:val="clear" w:color="auto" w:fill="{fill}"/>' if fill else ""
    return f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{shd}</w:tcPr>{content_xml}</w:tc>'


def _cellp(text, **kw):
    return f'<w:p><w:pPr><w:pStyle w:val="Cell"/></w:pPr>{_run(text, **kw)}</w:p>'


def _table(rows_xml, widths, indent=0):
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    ind = f'<w:tblInd w:w="{indent * 360}" w:type="dxa"/>' if indent else ""
    return (f'<w:tbl><w:tblPr><w:tblW w:w="{sum(widths)}" w:type="dxa"/>{ind}'
            f'<w:tblBorders>{BORDER}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="30" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>'
            f'<w:bottom w:w="30" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>'
            f'<w:tblGrid>{grid}</w:tblGrid>{rows_xml}</w:tbl>' + _p("", "Gap"))


def blocks_to_docx(blocks, path, title, foot):
    body = []
    indent = 0
    for b in blocks:
        k = b[0]
        if k == "title":
            body.append(_p(b[1], "Title"))
            if b[2]:
                body.append(_p(b[2], "Subtitle"))
        elif k == "byline":
            body.append(_p("\n".join(x for x in b[1] if x), "Byline"))
        elif k == "h1":
            body.append(_p(b[1], "Heading1"))
        elif k in ("h2", "h3"):
            aside = b[2] if len(b) > 2 and b[2] else ""
            style = "Heading2" if k == "h2" else "Heading3"
            body.append(f'<w:p><w:pPr><w:pStyle w:val="{style}"/>'
                        + (f'<w:ind w:left="{indent * 360}"/>' if indent else "") + f"</w:pPr>{_run(b[1])}"
                        + (_run("    " + aside, color="1F4FAE" if k == "h2" else "6B7685", size=18) if aside else "") + "</w:p>")
        elif k == "kv":
            rows = [(lab, val, mono) for lab, val, mono in b[1] if val not in (None, "")]
            if rows:
                w0 = 2700 - indent * 360
                xml = "".join("<w:tr><w:trPr><w:cantSplit/></w:trPr>" + _cell(_cellp(lab, bold=True, color="4A5566"), w0, "F6F8FB")
                              + _cell(_cellp(val, mono=mono), TEXT_W - 2700) + "</w:tr>" for lab, val, mono in rows)
                body.append(_table(xml, [w0, TEXT_W - 2700], indent))
        elif k == "table":
            heads, rows, opt = b[1], b[2], (b[3] if len(b) > 3 else {}) or {}
            mono = opt.get("mono") or set()
            fr = opt.get("widths") or [1 / len(heads)] * len(heads)
            total = TEXT_W - indent * 360
            widths = [int(total * f / sum(fr)) for f in fr]
            xml = ('<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>'
                   + "".join(_cell(_cellp(h, bold=True, color="3B4656", size=17), widths[i], "EEF2F7") for i, h in enumerate(heads)) + "</w:tr>")
            xml += "".join("<w:tr><w:trPr><w:cantSplit/></w:trPr>" + "".join(_cell(_cellp(c, mono=i in mono), widths[i]) for i, c in enumerate(r)) + "</w:tr>"
                           for r in rows)
            body.append(_table(xml, widths, indent))
        elif k == "p":
            body.append(_p(b[1], "Muted" if len(b) > 2 and b[2] == "muted" else None))
        elif k == "pre":
            body.append(_p(b[1], "Notes"))
        elif k == "indent":
            indent = indent + 1 if b[1] else max(0, indent - 1)

    sect = ('<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="12240" w:h="15840"/>'
            '<w:pgMar w:top="936" w:right="936" w:bottom="1008" w:left="936" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr>')
    document = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W_NS}><w:body>{"".join(body)}{sect}</w:body></w:document>'
    fld = lambda code: (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {code} </w:instrText></w:r>'  # noqa: E731
                        f'<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')
    footer = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr {W_NS}><w:p><w:pPr><w:pStyle w:val="Footer"/>'
              f'<w:tabs><w:tab w:val="right" w:pos="{TEXT_W}"/></w:tabs></w:pPr>{_run(foot)}<w:r><w:tab/></w:r>'
              f'{_run("Page ")}{fld("PAGE")}{_run(" of ")}{fld("NUMPAGES")}</w:p></w:ftr>')

    def style(sid, name, ppr="", rpr="", based="Normal", kind="paragraph"):
        return (f'<w:style w:type="{kind}" w:styleId="{sid}"><w:name w:val="{name}"/>'
                + (f'<w:basedOn w:val="{based}"/>' if based else "") + f'<w:qFormat/><w:pPr>{ppr}</w:pPr><w:rPr>{rpr}</w:rPr></w:style>')
    styles = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles {W_NS}>'
              '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/>'
              '<w:color w:val="1B2230"/><w:sz w:val="20"/></w:rPr></w:rPrDefault>'
              '<w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
              + style("Normal", "Normal", based=None)
              + style("Title", "Title", '<w:pBdr><w:left w:val="single" w:sz="36" w:space="8" w:color="2F6FDF"/></w:pBdr><w:spacing w:after="20"/>',
                      '<w:b/><w:sz w:val="40"/>')
              + style("Subtitle", "Subtitle", '<w:spacing w:after="40"/><w:ind w:left="180"/>', '<w:color w:val="4A5566"/><w:sz w:val="24"/>')
              + style("Byline", "Byline", '<w:spacing w:after="200"/><w:ind w:left="180"/>', '<w:color w:val="5D6878"/><w:sz w:val="18"/>')
              + style("Heading1", "heading 1", '<w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="2" w:color="C9D6EC"/></w:pBdr><w:spacing w:before="320" w:after="100"/><w:outlineLvl w:val="0"/>',
                      '<w:b/><w:caps/><w:color w:val="1F4FAE"/><w:spacing w:val="20"/><w:sz w:val="24"/>')
              + style("Heading2", "heading 2", '<w:keepNext/><w:shd w:val="clear" w:color="auto" w:fill="EEF3FB"/><w:spacing w:before="280" w:after="80"/><w:outlineLvl w:val="1"/>',
                      '<w:b/><w:sz w:val="24"/>')
              + style("Heading3", "heading 3", '<w:keepNext/><w:spacing w:before="160" w:after="40"/><w:outlineLvl w:val="2"/>', '<w:b/><w:sz w:val="21"/>')
              + style("Cell", "Table text", '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>', '<w:sz w:val="18"/>')
              + style("Gap", "Table gap", '<w:spacing w:after="0" w:line="120" w:lineRule="exact"/>', '<w:sz w:val="8"/>')
              + style("Muted", "Muted", "", '<w:color w:val="6B7685"/>')
              + style("Notes", "Notes", '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="C9D6EC"/></w:pBdr><w:ind w:left="200"/>', "")
              + style("Footer", "footer", "", '<w:color w:val="6B7685"/><w:sz w:val="16"/>')
              + "</w:styles>")
    ct = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
          '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
          '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
          '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            '</Relationships>')
    doc_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
                '</Relationships>')
    core = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties '
            'xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">'
            f'<dc:title>{X(title)}</dc:title><dc:creator>DF Case Tracker</dc:creator></cp:coreProperties>')
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/_rels/document.xml.rels", doc_rels)
        z.writestr("word/document.xml", document)
        z.writestr("word/styles.xml", styles)
        z.writestr("word/footer1.xml", footer)
        z.writestr("docProps/core.xml", core)
