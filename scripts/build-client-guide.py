#!/usr/bin/env python3
"""Render docs/client/ghid-achizitii-si-informatii-RO.md to a styled .docx.

Subset of Markdown used by the source file: # / ## / ### headings, paragraphs,
pipe tables, "- " bullets, "- [ ]" checkboxes, "N. " numbered lines, **bold**,
*italic*, "---" rules, [[PAGE]] page breaks.
"""
import re
import sys

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

SRC = sys.argv[1]
OUT = sys.argv[2]
RUNNING_HEAD = sys.argv[3] if len(sys.argv) > 3 else "FORMA · Ghidul cumpărăturilor și al informațiilor"

INK = RGBColor(0x16, 0x16, 0x13)
MUTED = RGBColor(0x66, 0x63, 0x5C)
ACCENT = RGBColor(0xA8, 0x43, 0x1F)  # accent-text: AA-safe on paper
FONT = "Liberation Sans"

PAPER_W = 21.0
MARGIN = 2.1
USABLE = PAPER_W - 2 * MARGIN


def shade(cell, hex_fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tcPr.append(shd)


def cell_margins(table, top=44, bottom=44, left=85, right=85):
    tblPr = table._tbl.tblPr
    mar = OxmlElement("w:tblCellMar")
    for tag, val in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        el = OxmlElement(f"w:{tag}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        mar.append(el)
    tblPr.append(mar)


def borders(table, color="DED9CE", size=4):
    tblPr = table._tbl.tblPr
    b = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), str(size))
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color)
        b.append(el)
    tblPr.append(b)


def keep_header_row(row):
    trPr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    trPr.append(el)


def no_split_row(row):
    trPr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:cantSplit")
    el.set(qn("w:val"), "true")
    trPr.append(el)


NBSP = "\u00a0"


def nb(text):
    """Keep a number glued to its unit and to a following + or range."""
    text = re.sub(r"(\d)\s+(%|€|\$|lei|RON|EUR)", lambda m: m.group(1) + NBSP + m.group(2), text)
    text = re.sub(r"(\d)\s*(%)\s*\+\s*(\d)", lambda m: m.group(1) + NBSP + m.group(2) + NBSP + "+" + NBSP + m.group(3), text)
    return text


def add_runs(par, text, size=None, color=None, bold_all=False):
    """Handle **bold**, *italic*, and `code` inline spans."""
    text = nb(text)
    tokens = re.split(r"(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)", text)
    for tok in tokens:
        if not tok:
            continue
        bold = italic = mono = False
        if tok.startswith("**") and tok.endswith("**") and len(tok) > 4:
            tok, bold = tok[2:-2], True
        elif tok.startswith("*") and tok.endswith("*") and len(tok) > 2:
            tok, italic = tok[1:-1], True
        elif tok.startswith("`") and tok.endswith("`") and len(tok) > 2:
            tok, mono = tok[1:-1], True
        run = par.add_run(tok)
        run.bold = bold or bold_all
        run.italic = italic
        if mono:
            run.font.name = "Liberation Mono"
            run.font.size = Pt((size or 10) - 0.7)
        else:
            run.font.name = FONT
            if size:
                run.font.size = Pt(size)
        if color is not None:
            run.font.color.rgb = color
    return par


def para(doc, text="", size=10, color=INK, space_before=0, space_after=4.5,
         indent=0.0, hanging=0.0, align=None, line=1.18):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing = line
    if indent:
        pf.left_indent = Cm(indent)
    if hanging:
        pf.first_line_indent = Cm(-hanging)
    if align is not None:
        p.alignment = align
    if text:
        add_runs(p, text, size=size, color=color)
    return p


def rule(doc, space_before=6, space_after=10, color="DED9CE", size=6):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(space_before)
    p.paragraph_format.space_after = Pt(space_after)
    pPr = p._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(size))
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), color)
    pbdr.append(bottom)
    pPr.append(pbdr)
    return p


def accent_rule(doc):
    rule(doc, space_before=2, space_after=12, color="DD5A2E", size=18)


def heading(doc, text, level):
    p = doc.add_paragraph(style="Heading 1" if level == 2 else "Heading 2")
    pf = p.paragraph_format
    pf.keep_with_next = True
    if level == 2:
        pf.space_before = Pt(17)
        pf.space_after = Pt(6)
        add_runs(p, text, size=15.5, color=INK, bold_all=True)
        r = rule(doc, space_before=0, space_after=8, color="DD5A2E", size=10)
        r.paragraph_format.keep_with_next = True
    else:
        pf.space_before = Pt(13)
        pf.space_after = Pt(3)
        add_runs(p, text, size=11.5, color=INK, bold_all=True)
    return p


def table(doc, rows):
    header, body = rows[0], rows[1:]
    ncols = len(header)
    table = doc.add_table(rows=0, cols=ncols)
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    table.autofit = False
    borders(table)
    cell_margins(table)

    short_tail = all(
        max((len(r[i]) if i < len(r) else 0) for r in body) <= 18
        for i in range(1, ncols)
    ) if body else False

    if ncols == 2:
        widths = [5.6, USABLE - 5.6]
    elif ncols == 3 and short_tail:
        widths = [USABLE - 8.4, 4.2, 4.2]
    elif ncols == 3:
        widths = [5.2, 6.4, USABLE - 11.6]
    elif ncols == 4 and short_tail:
        widths = [4.4, 5.2, 3.6, USABLE - 13.2]
    elif ncols == 4:
        widths = [4.2, 5.3, 3.5, USABLE - 13.0]
    else:
        widths = [USABLE / ncols] * ncols

    for idx, w in enumerate(widths):
        table.columns[idx].width = Cm(w)

    def fill(row_cells, values, bold, is_head):
        for i, cell in enumerate(row_cells):
            val = values[i] if i < len(values) else ""
            cell.width = Cm(widths[i])
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.line_spacing = 1.12
            add_runs(p, val, size=8.5, color=INK, bold_all=bold)
            if is_head:
                shade(cell, "F4F2ED")

    head_row = table.add_row()
    fill(head_row.cells, header, True, True)
    no_split_row(head_row)
    keep_header_row(head_row)
    for r in body:
        new_row = table.add_row()
        fill(new_row.cells, r, False, False)
        no_split_row(new_row)

    # a table of four rows or fewer is kept whole; longer ones may break,
    # and the header row repeats on the next page (w:tblHeader)
    if len(rows) <= 12:
        for row in table.rows[:-1]:
            for cell in row.cells:
                for par in cell.paragraphs:
                    par.paragraph_format.keep_with_next = True

    # spacer after the table
    para(doc, "", size=3, space_after=1)
    return table


def field(par, instr, size=8, color=MUTED):
    run = par.add_run()
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), instr)
    r = OxmlElement("w:r")
    rPr = OxmlElement("w:rPr")
    sz = OxmlElement("w:sz")
    sz.set(qn("w:val"), str(int(size * 2)))
    rPr.append(sz)
    r.append(rPr)
    t = OxmlElement("w:t")
    t.text = "1"
    r.append(t)
    fld.append(r)
    run._r.addnext(fld)


def setup(doc):
    sec = doc.sections[0]
    sec.page_width = Cm(PAPER_W)
    sec.page_height = Cm(29.7)
    sec.top_margin = Cm(2.0)
    sec.bottom_margin = Cm(2.0)
    sec.left_margin = Cm(MARGIN)
    sec.right_margin = Cm(MARGIN)
    sec.header_distance = Cm(1.0)
    sec.footer_distance = Cm(1.0)

    # Romanian language for spell-check and hyphenation
    defaults = doc.styles.element.find(qn("w:docDefaults"))
    rpr = defaults.find(qn("w:rPrDefault")).find(qn("w:rPr"))
    lang = OxmlElement("w:lang")
    lang.set(qn("w:val"), "ro-RO")
    lang.set(qn("w:eastAsia"), "ro-RO")
    lang.set(qn("w:bidi"), "ar-SA")
    rpr.append(lang)

    style = doc.styles["Normal"]
    style.font.name = FONT
    style.font.size = Pt(10)
    style.font.color.rgb = INK
    for name, size in (("Title", 25), ("Heading 1", 15.5), ("Heading 2", 11.5)):
        st = doc.styles[name]
        st.font.name = FONT
        st.font.size = Pt(size)
        st.font.bold = True
        st.font.color.rgb = INK
        st.font.italic = False
        # the stock Title style draws a blue rule under the line; FORMA uses
        # its own accent rule instead
        st_pPr = st.element.find(qn("w:pPr"))
        if st_pPr is not None:
            for b in st_pPr.findall(qn("w:pBdr")):
                st_pPr.remove(b)

    hp = sec.header.paragraphs[0]
    hp.paragraph_format.space_after = Pt(2)
    hp.paragraph_format.tab_stops.add_tab_stop(Cm(USABLE), 2)  # right tab
    add_runs(hp, RUNNING_HEAD, size=8, color=MUTED)
    rule_after_header(sec)

    fp = sec.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = fp.add_run("Pagina ")
    r.font.size = Pt(8)
    r.font.color.rgb = MUTED
    r.font.name = FONT
    field(fp, "PAGE")
    r2 = fp.add_run(" din ")
    r2.font.size = Pt(8)
    r2.font.color.rgb = MUTED
    r2.font.name = FONT
    field(fp, "NUMPAGES")


def rule_after_header(sec):
    p = sec.header.paragraphs[0]
    pPr = p._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "4")
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), "DED9CE")
    pbdr.append(bottom)
    pPr.append(pbdr)


def parse_table_row(line):
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    return cells


def main():
    text = open(SRC, encoding="utf-8").read()
    lines = text.splitlines()
    doc_title = next((l[2:].strip() for l in lines if l.startswith("# ")), RUNNING_HEAD)
    doc = Document()
    setup(doc)
    cp = doc.core_properties
    cp.title = doc_title
    cp.subject = "Ce cumperi, cât costă și ce ne trebuie pentru lansarea magazinului"
    cp.author = "FORMA"
    cp.language = "ro-RO"
    cp.comments = "Versiunea 1.0 — 5 decembrie 2026" 

    i = 0
    first_heading = True
    seen_rule = False
    while i < len(lines):
        line = lines[i]
        s = line.strip()

        if not s:
            i += 1
            continue

        if s == "[[PAGE]]":
            doc.add_page_break()
            i += 1
            continue

        if s == "---":
            rule(doc)
            i += 1
            continue

        if s.startswith("# "):
            title = s[2:].strip()
            p = doc.add_paragraph(style="Title")
            p.paragraph_format.space_before = Pt(26)
            p.paragraph_format.space_after = Pt(6)
            add_runs(p, title, size=25, color=INK, bold_all=True)
            p.paragraph_format.line_spacing = 1.05
            for el in p._p.get_or_add_pPr().findall(qn("w:pBdr")):
                p._p.get_or_add_pPr().remove(el)
            accent_rule(doc)
            first_heading = False
            i += 1
            continue

        if s.startswith("#### "):
            heading(doc, s[5:].strip(), 3)
            i += 1
            continue

        if s.startswith("## "):
            heading(doc, s[3:].strip(), 2)
            i += 1
            continue

        if s.startswith("### "):
            heading(doc, s[4:].strip(), 3)
            i += 1
            continue

        # table block
        if s.startswith("|") and i + 1 < len(lines) and set(lines[i + 1].strip()) <= set("|-: "):
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                raw = lines[i].strip()
                if set(raw) <= set("|-: "):
                    i += 1
                    continue
                rows.append(parse_table_row(raw))
                i += 1
            if rows:
                table(doc, rows)
            continue

        if s.startswith("- [ ]"):
            p = para(doc, "", size=10, space_after=2.5, indent=0.75, hanging=0.75)
            p.paragraph_format.tab_stops.add_tab_stop(Cm(0.75))
            add_runs(p, "\u2610\t", size=11, color=ACCENT)
            add_runs(p, s[5:].strip(), size=10)
            i += 1
            continue

        if s.startswith("- "):
            p = para(doc, "", size=10, space_after=2.5, indent=0.6, hanging=0.6)
            p.paragraph_format.tab_stops.add_tab_stop(Cm(0.6))
            add_runs(p, "•\t", size=10, color=ACCENT)
            add_runs(p, s[2:].strip(), size=10)
            i += 1
            continue

        m = re.match(r"^(\d+)\.\s+(.*)$", s)
        if m:
            p = para(doc, "", size=10, space_after=2.5, indent=0.75, hanging=0.75)
            p.paragraph_format.tab_stops.add_tab_stop(Cm(0.75))
            add_runs(p, m.group(1) + ".\t", size=10, color=ACCENT, bold_all=True)
            add_runs(p, m.group(2), size=10)
            i += 1
            continue

        if s.startswith("> "):
            p = para(doc, s[2:], size=10, space_before=4, space_after=6, indent=0.4)
            i += 1
            continue

        # a line that is entirely bold is its own paragraph (FAQ questions)
        if s.startswith("**") and s.endswith("**") and s.count("**") == 2:
            if s.startswith("**Versiunea"):
                para(doc, s, size=9, color=ACCENT, space_before=4, space_after=14)
            else:
                q = para(doc, s, size=10, space_before=4, space_after=1)
                q.paragraph_format.keep_with_next = True
            i += 1
            continue

        # a paragraph; merge consecutive non-empty plain lines
        buf = [s]
        i += 1
        while i < len(lines):
            nxt = lines[i].strip()
            if (not nxt or nxt.startswith(("#", "|", "-", "[[PAGE]]")) or nxt == "---"
                    or re.match(r"^\d+\.\s", nxt)
                    or (nxt.startswith("**") and nxt.endswith("**") and nxt.count("**") == 2)):
                break
            buf.append(nxt)
            i += 1
        text_par = " ".join(buf)

        # lead line (right after the title): slightly larger
        if first_heading is False and len(doc.paragraphs) <= 3 and len(text_par) < 260:
            p = para(doc, text_par, size=13, color=MUTED, space_after=10, line=1.3)
            continue

        if text_par.startswith("**Versiunea"):
            p = para(doc, text_par, size=9, color=ACCENT, space_before=4, space_after=14)
            continue

        if text_par.startswith("*") and text_par.endswith("*") and text_par.count("*") == 2:
            p = para(doc, text_par[1:-1], size=8.2, color=MUTED, space_before=8, line=1.25)
            continue

        para(doc, text_par, size=10)

    doc.save(OUT)
    print("wrote", OUT)


if __name__ == "__main__":
    main()
