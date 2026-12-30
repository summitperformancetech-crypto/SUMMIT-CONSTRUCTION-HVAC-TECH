"""Read a plan PDF the way the drafter drew it: every line with its CAD layer.

Coordinates everywhere in this package are DISPLAY POINTS: origin top-left, x right, y down,
after the page's /Rotate is applied. 72 points = 1 inch of paper.
"""
from __future__ import annotations
from collections import Counter
from dataclasses import dataclass, field
import math
import pikepdf

PAINT = {"S", "s", "f", "F", "f*", "B", "B*", "b", "b*"}


@dataclass
class Path:
    layer: str                       # layer name without external-reference prefix ("X-PLAN|WALL" -> "WALL")
    op: str                          # PDF paint operator: S = stroke, f = fill, b/B = both
    width: float
    color: tuple | None
    segs: list = field(default_factory=list)   # ("l", p, q) or ("c", p, q, c1, c2)

    def lines(self):
        return [(s[1], s[2]) for s in self.segs if s[0] == "l"]


def _mul(a, b):
    return (a[0]*b[0]+a[1]*b[2], a[0]*b[1]+a[1]*b[3], a[2]*b[0]+a[3]*b[2], a[2]*b[1]+a[3]*b[3],
            a[4]*b[0]+a[5]*b[2]+b[4], a[4]*b[1]+a[5]*b[3]+b[5])


def page_geometry(page):
    """Return (display_width, display_height, matrix from PDF user space to display points)."""
    x0, y0, x1, y1 = [float(v) for v in page.mediabox]
    w, h, r = x1-x0, y1-y0, int(page.get("/Rotate", 0)) % 360
    m = {0: (1, 0, 0, -1, -x0, y1), 90: (0, 1, 1, 0, -y0, -x0),
         180: (-1, 0, 0, 1, x1, -y0), 270: (0, -1, -1, 0, y1, x1)}[r]
    return (h, w, m) if r in (90, 270) else (w, h, m)


def _layer_names(page):
    props = page.get("/Resources", {}).get("/Properties", {})
    out = {}
    for k, v in props.items():
        n = v.get("/Name")
        out[k] = str(n).split("|")[-1] if n is not None else "?"
    return out


def read_paths(pdf_path, page_no) -> list[Path]:
    """All painted paths on a 1-based page. Layer is '-' when the page carries no layer marks."""
    with pikepdf.open(pdf_path) as pdf:
        page = pdf.pages[page_no-1]
        names = _layer_names(page)
        _, _, disp = page_geometry(page)
        ctm, lw, col, stack = (1, 0, 0, 1, 0, 0), 1.0, None, []
        layer, marks, out, segs, pt, start = "-", [], [], [], None, None

        def T(x, y):
            m = _mul(ctm, disp)
            return (x*m[0]+y*m[2]+m[4], x*m[1]+y*m[3]+m[5])
        for ops, op in pikepdf.parse_content_stream(page):
            o = str(op)
            if o in ("BDC", "BMC"):
                marks.append(layer)
                if o == "BDC" and len(ops) > 1 and str(ops[0]) == "/OC":
                    layer = names.get(str(ops[1]), "?")
            elif o == "EMC":
                layer = marks.pop() if marks else "-"
            elif o == "q":
                stack.append((ctm, lw, col))
            elif o == "Q" and stack:
                ctm, lw, col = stack.pop()
            elif o == "cm":
                ctm = _mul(tuple(float(v) for v in ops), ctm)
            elif o == "w":
                lw = float(ops[0])*abs(ctm[0]*ctm[3]-ctm[1]*ctm[2])**.5
            elif o in ("RG", "G", "K", "rg", "g", "k"):
                col = tuple(round(float(v), 3) for v in ops)
            elif o == "m":
                pt = start = T(float(ops[0]), float(ops[1]))
            elif o == "l" and pt:
                q = T(float(ops[0]), float(ops[1])); segs.append(("l", pt, q)); pt = q
            elif o == "c" and pt:
                a, b, q = [T(float(ops[k]), float(ops[k+1])) for k in (0, 2, 4)]
                segs.append(("c", pt, q, a, b)); pt = q
            elif o == "re":
                x, y, w, h = [float(v) for v in ops]
                p = [T(x, y), T(x+w, y), T(x+w, y+h), T(x, y+h)]
                segs += [("l", p[k], p[(k+1) % 4]) for k in range(4)]
            elif o == "h" and start:
                segs.append(("l", pt, start)); pt = start
            elif o in PAINT or o == "n":
                if o != "n" and segs:
                    out.append(Path(layer, o, round(lw, 2), col, segs))
                segs = []
        return out


def layer_report(paths) -> dict:
    return dict(Counter(p.layer for p in paths).most_common())


def lines_on(paths, layers, min_len=0.0):
    want = {layers} if isinstance(layers, str) else set(layers)
    return [l for p in paths if p.layer in want for l in p.lines() if math.dist(*l) > min_len]


def read_annotations(pdf_path, page_no):
    """Text many CAD exports store as annotations. Returned verbatim as (text, x, y, bbox)."""
    out = []
    with pikepdf.open(pdf_path) as pdf:
        page = pdf.pages[page_no-1]
        _, _, m = page_geometry(page)
        for a in page.get("/Annots", []) or []:
            t = str(a.get("/Contents", "")).replace("\r", " ").replace("\n", " ").strip()
            if not t or "/Rect" not in a:
                continue
            r = [float(v) for v in a["/Rect"]]
            pts = [(x*m[0]+y*m[2]+m[4], x*m[1]+y*m[3]+m[5]) for x, y in ((r[0], r[1]), (r[2], r[3]))]
            bx = (min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts))
            out.append((t, (bx[0]+bx[2])/2, (bx[1]+bx[3])/2, bx))
    return out


def filter_sheet(pdf_path, page_no, style, out_path):
    """Write a clean vector copy of a sheet holding only the layers in `style`.

    style = {layer: (stroke_gray, fill_gray or None, width_scale)}. Everything else is dropped.
    The background is transparent so color can be drawn UNDER the linework.
    """
    src = pikepdf.open(pdf_path); page = src.pages[page_no-1]
    names = _layer_names(page); w, h, d = page_geometry(page)
    N = pikepdf.Operator; num = lambda v: pikepdf.Object.parse(f"{v:.4f}".encode())
    m = (d[0], -d[1], d[2], -d[3], d[4], h-d[5])      # user space -> unrotated page of display size
    res = [([], N("q")), ([num(v) for v in m], N("cm"))]
    layer, marks, in_path = "-", [], False
    drop = {"RG", "rg", "G", "g", "K", "k", "SC", "sc", "SCN", "scn", "CS", "cs", "Do", "Tj", "TJ", "'", '"',
            "sh", "gs", "BT", "ET", "Tf", "Td", "TD", "Tm", "T*", "Tc", "Tw", "Tz", "TL", "Tr", "Ts", "BI", "ID", "EI", "INLINE IMAGE"}
    for ops, op in pikepdf.parse_content_stream(page):
        o = str(op)
        if o in ("BDC", "BMC"):
            marks.append(layer)
            if o == "BDC" and len(ops) > 1 and str(ops[0]) == "/OC":
                layer = names.get(str(ops[1]), "?")
            continue
        if o == "EMC":
            layer = marks.pop() if marks else "-"; continue
        if o in drop:
            continue
        st = style.get(layer)
        if o in PAINT:
            in_path = False
            if st is None:
                res.append(([], N("n"))); continue
            if st[1] is None:
                if o in ("f", "F", "f*"):
                    res.append(([], N("n"))); continue
                o = {"B": "S", "B*": "S", "b": "s", "b*": "s"}.get(o, o)
            res.append(([], N(o))); continue
        if o == "n":
            in_path = False
        if o in ("m", "re") and not in_path:
            in_path = True
            if st is not None:
                res.append(([num(st[0])], N("G")))
                if st[1] is not None:
                    res.append(([num(st[1])], N("g")))
        if o == "w":
            res.append(([num(float(ops[0])*(st[2] if st else 1))], op)); continue
        res.append((ops, op))
    res.append(([], N("Q")))
    new = pikepdf.new(); new.add_blank_page(page_size=(w, h)); q = new.pages[0]
    q.Contents = new.make_stream(pikepdf.unparse_content_stream(res))
    new.save(out_path, compress_streams=True)
    return dict(path=str(out_path), width=w, height=h)
