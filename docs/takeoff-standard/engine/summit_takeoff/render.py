"""Draw a branded takeoff packet from a plain spec. No project data belongs in this file."""
from __future__ import annotations
import json, math
from pathlib import Path
from pdfrw import PdfReader
from pdfrw.buildxobj import pagexobj
from pdfrw.toreportlab import makerl
from PIL import Image
from reportlab.lib.colors import Color, HexColor as X, white
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, Table, TableStyle
from .geometry import label_point

W, H, M = 1224, 792, 28              # 17 x 11 in
TOP = H-64                           # content starts here
COL_X, COL_W = 822, W-M-822          # right-hand column
TILE_Y, TILE_H = 41, 58
sw = pdfmetrics.stringWidth


class Packet:
    def __init__(self, out, brand_dir, project, ledger, total, edition="internal"):
        self.dir = Path(brand_dir); self.b = json.loads((self.dir/"brand.json").read_text()); self.C = {k: X(v) for k, v in self.b["colors"].items()}
        for n, k in (("R", "body"), ("B", "bold"), ("O", "display"), ("OM", "displayLight")):
            pdfmetrics.registerFont(TTFont(n, str(self.dir/self.b["fonts"][k])))
        pdfmetrics.registerFontFamily("R", normal="R", bold="B", italic="R", boldItalic="B")
        self.c = canvas.Canvas(str(out), pagesize=(W, H), pageCompression=1); self.c.setTitle(project["title"]); self.c.setAuthor(self.b["company"])
        self.p, self.q, self.total, self.edition, self.n = project, ledger, total, edition, 0
        self.issues, self._x, self.floor, self.no, self.shown = [], {}, 34, "", {}; self.boxes = []

    # ---------- helpers
    def img(self, key): return str(self.dir/self.b["images"][key])
    def ratio(self, key):
        with Image.open(self.img(key)) as i: return i.height/i.width
    def bad(self, kind, msg): self.issues.append(dict(sheet=self.no, kind=kind, detail=msg))

    def P(self, text, z=8.8, bold=False, col=None):
        t = self.q.fill(text)
        for w in self.p.get("forbidden", []):
            if w.lower() in t.lower(): self.bad("forbidden-text", f"{w!r} in {t[:60]!r}")
        return Paragraph(t, ParagraphStyle("p", fontName="B" if bold else "R", fontSize=z, leading=z*1.25, textColor=col or self.C["ink"]))

    # ---------- page frame
    def sheet(self, no, title, source, tiles=()):
        c, C = self.c, self.C
        if self.n: c.showPage()
        self.n += 1; self.no = no; self.boxes = []; self.floor = TILE_Y+TILE_H+7 if tiles else 34
        w = 560; h = w*self.ratio("watermark"); y = (H-h)/2-10          # watermark FIRST, so it sits under everything
        c.drawImage(self.img("watermark"), (W-w)/2, y, w, h, mask="auto")
        c.setFillColor(Color(.13, .14, .16, alpha=.055)); c.setFont("OM", 20); c.drawCentredString(W/2, y-24, self.b["company"].upper())
        self.tiles(tiles)
        c.setFillColor(C["black"]); c.rect(0, H-50, W, 50, stroke=0, fill=1); c.setFillColor(C["gold"]); c.rect(0, H-52, W, 2, stroke=0, fill=1)
        c.drawImage(self.img("emblem"), M-4, H-48, 73, 46); c.drawImage(self.img("wordmark"), M+78, H-30, 150, 150*self.ratio("wordmark"))
        c.setFillColor(C["goldLight"]); c.setFont("OM", 6.9); c.drawCentredString(M+153, H-40, self.b["company"].upper())
        c.setStrokeColor(X("#4A4A4A")); c.setLineWidth(.7); c.line(M+246, H-41, M+246, H-10)
        c.setFillColor(white); c.setFont("O", 18); c.drawString(M+260, H-32, title)
        c.setFillColor(C["goldLight"]); c.setFont("O", 20); c.drawRightString(W-M, H-33, no)
        x = W-M-sw(no, "O", 20)-14; c.line(x, H-41, x, H-10)
        c.setFont("R", 8.5); c.setFillColor(X("#D5D8DB")); c.drawRightString(x-12, H-23, source)
        c.setFillColor(C["goldLight"]); c.drawRightString(x-12, H-37, f'{self.b["phone"]}   |   {self.b["web"]}')
        c.setStrokeColor(C["line"]); c.setLineWidth(.6); c.line(M, 30, W-M, 30)
        c.setFillColor(C["gray"]); c.setFont("B", 7.6); c.drawString(M, 19, self.b["company"]); c.setFont("R", 7.6)
        c.drawString(M+sw(self.b["company"], "B", 7.6), 19, f'  |  {self.b["phone"]}  |  {self.b["web"]}')
        c.drawString(M, 9, f'{self.p["line"]}  |  {self.p["date"]}  |  {self.p["disclaimer"]}'); c.drawRightString(W-M, 14, f"Sheet {no}   |   Page {self.n} of {self.total}")

    def tiles(self, tiles):
        if not tiles: return
        c, g = self.c, 12; w = (W-2*M-g*(len(tiles)-1))/len(tiles)
        for i, (v, u, l) in enumerate(tiles):
            v = self.q.fill(v); x = M+i*(w+g)
            c.setFillColor(self.C["tile"]); c.rect(x, TILE_Y, w, TILE_H, stroke=0, fill=1); c.setFillColor(self.C["gold"]); c.rect(x, TILE_Y, 3, TILE_H, stroke=0, fill=1)
            c.setFillColor(self.C["ink"]); c.setFont("O", 22); c.drawString(x+14, TILE_Y+28, v)
            a = x+20+sw(v, "O", 22); c.setFont("B", 9); c.setFillColor(self.C["gold"]); c.drawString(a, TILE_Y+29, u)
            c.setFillColor(self.C["gray"]); c.setFont("R", 9); c.drawString(x+14, TILE_Y+11, l)
            if max(sw(l, "R", 9)+18, sw(v, "O", 22)+sw(u, "B", 9)+26) > w: self.bad("tile-too-wide", f"{v} {u} / {l}")

    # ---------- text and tables; both return the y below what they drew
    def _low(self, y, what, x=0, top=0, w=0):
        if y < self.floor: self.bad("overflow", f"{what} ends at y={y:.0f}, floor is {self.floor}")
        if x+w > W-M+1: self.bad("off-page", f"{what} runs past the right margin")
        for a, b, d, e, k in self.boxes:
            if min(x+w, d)-max(x, a) > 1 and min(top, e)-max(y, b) > 1: self.bad("overlap", f"{what} covers {k}")
        self.boxes.append((x, y, x+w, top, what)); return y

    def text(self, s, x, top, w, z=9.2):
        p = self.P(s, z); _, h = p.wrap(w, 2000); p.drawOn(self.c, x, top-h); return self._low(top-h, "text", x, top, w)

    def table(self, head, rows, x, top, widths, z=8.6, pad=2.6):
        d = [[self.P(h, z, True, white) for h in head]]
        st = [("BACKGROUND", (0, 0), (-1, 0), self.C["ink"]), ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 1), (-1, -1), .4, self.C["line"]),
              ("TOPPADDING", (0, 0), (-1, -1), pad), ("BOTTOMPADDING", (0, 0), (-1, -1), pad+.5), ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4)]
        for i, r in enumerate(rows, 1):
            if len(r) == 1:
                d.append([self.P(r[0], z+.2, True)]+[""]*(len(head)-1)); st += [("SPAN", (0, i), (-1, i)), ("BACKGROUND", (0, i), (-1, i), self.C["band"])]; continue
            o = []
            for h, v in zip(head, r):
                v = str(v)
                if h == "Status":
                    if v not in self.b["status"]: self.bad("bad-status", v)
                    v = f'<font color="{self.b["status"].get(v, "#333333")}"><b>{v}</b></font>'
                elif h == "Qty": v = f"<b>{v}</b>"
                o.append(self.P(v, z))
            d.append(o)
        t = Table(d, colWidths=widths); t.setStyle(TableStyle(st)); _, h = t.wrap(sum(widths), 4000); t.drawOn(self.c, x, top-h)
        return self._low(top-h, "table", x, top, sum(widths))

    def key(self, items, x, y):
        for col, t in items:
            self.c.setFillColor(X(col)); self.c.setStrokeColor(X("#777777")); self.c.setLineWidth(.4); self.c.rect(x, y, 16, 9, stroke=1, fill=1)
            self.c.setFillColor(self.C["ink"]); self.c.setFont("R", 8.6); self.c.drawString(x+20, y+1.2, t); x += 34+sw(t, "R", 8.6)
        if x > W-M: self.bad("key-off-page", items[-1][1])

    def drawing_title(self, x, y, n, t, scale, w=300):
        c = self.c; c.setStrokeColor(self.C["ink"]); c.setLineWidth(1); c.setFillColor(white); c.circle(x+11, y+4, 11, stroke=1, fill=1)
        c.setFillColor(self.C["ink"]); c.setFont("B", 11); c.drawCentredString(x+11, y, str(n)); c.setLineWidth(1.1); c.line(x+22, y+4, x+w, y+4)
        c.drawString(x+28, y+8, t); c.setFont("R", 8.4); c.setFillColor(self.C["gray"]); c.drawString(x+28, y-6, scale)

    def view(self, base, crop, scale, x=M, top=TOP): return View(self, base, crop, scale, x, top)

    def save(self):
        self.c.save()
        if self.n != self.total: self.bad("page-count", f"{self.n} drawn, {self.total} declared")
        return self.issues


class View:
    """A window onto a filtered vector sheet. Draw fills, then base(), then outlines, tags and markers."""
    def __init__(self, pk, base, crop, k, x, top):
        self.pk, self.f, self.b, self.k, self.x, self.top = pk, str(base), crop, k, x, top
        self.w, self.h = (crop[2]-crop[0])*k, (crop[3]-crop[1])*k; self.areas = {}

    def X(self, x): return self.x+(x-self.b[0])*self.k
    def Y(self, y): return self.top-(y-self.b[1])*self.k

    def _path(self, g):
        p = self.pk.c.beginPath()
        for q in getattr(g, "geoms", [g]):
            if q.is_empty or q.geom_type != "Polygon": continue
            for r in [q.exterior, *q.interiors]:
                cs = list(r.coords); p.moveTo(self.X(cs[0][0]), self.Y(cs[0][1]))
                for a, b in cs[1:-1]: p.lineTo(self.X(a), self.Y(b))
                p.close()
        return p

    def fill(self, g, color, hatch=None, gap=4.2, quantity=None, measured=None):
        """Flat fill. Pass quantity + measured so the lint can prove the picture adds up to the ledger."""
        c = self.pk.c; c.saveState(); c.setFillColor(X(color)); c.drawPath(self._path(g), stroke=0, fill=1, fillMode=0)
        if hatch:
            c.clipPath(self._path(g), stroke=0, fill=0, fillMode=0); c.setStrokeColor(X(hatch)); c.setLineWidth(.45)
            a, b, d, e = g.bounds; x0, x1, y0, y1 = self.X(a), self.X(d), self.Y(e), self.Y(b); t = math.floor((x0-(y1-y0))/gap)*gap
            while t < x1: c.line(t, y0, t+(y1-y0), y1); t += gap
        c.restoreState()
        if quantity: self.pk.shown[quantity] = self.pk.shown.get(quantity, 0)+measured

    def base(self):
        c = self.pk.c; X_ = self.pk._x
        if self.f not in X_: X_[self.f] = pagexobj(PdfReader(self.f).pages[0])
        ph = float(X_[self.f].BBox[3]); c.saveState(); p = c.beginPath(); p.rect(self.x, self.top-self.h, self.w, self.h); c.clipPath(p, stroke=0, fill=0)
        c.translate(self.x-self.b[0]*self.k, self.top+self.b[1]*self.k-ph*self.k); c.scale(self.k, self.k); c.doForm(makerl(c, X_[self.f])); c.restoreState()

    def outline(self, g, color="#1B1F23", w=.7):
        c = self.pk.c; c.saveState(); c.setStrokeColor(X(color)); c.setLineWidth(w); c.drawPath(self._path(g), stroke=1, fill=0); c.restoreState()

    def line(self, a, b, color, w=2, dash=None):
        c = self.pk.c; c.saveState(); c.setStrokeColor(X(color)); c.setLineWidth(w); c.setLineCap(1)
        if dash: c.setDash(dash)
        c.line(self.X(a[0]), self.Y(a[1]), self.X(b[0]), self.Y(b[1])); c.restoreState()

    def marker(self, x, y, letter, color, r=5.4, z=6.6):
        c = self.pk.c; c.saveState(); c.setFillColor(X(color)); c.setStrokeColor(white); c.setLineWidth(.7); c.circle(self.X(x), self.Y(y), r, stroke=1, fill=1)
        c.setFillColor(white); c.setFont("B", z); c.drawCentredString(self.X(x), self.Y(y)-z*.36, letter); c.restoreState()

    def tag(self, g, text, sub=None, color="#1B1F23", z=6.4, small=None):
        """White label at the widest spot of a face. Falls back to `small` text when the face is too tight."""
        p = label_point(g); x, y = self.X(p.x), self.Y(p.y); c = self.pk.c
        w = max(sw(text, "B", z), sw(sub or "", "R", z-.4))+7; h = z+4.6+(z+.8 if sub else 0)
        c.saveState()
        if small and 2*p.distance(g.boundary)*self.k < h*.9:
            c.setFillColor(self.pk.C["ink"]); c.setFont("B", 5.4); c.drawCentredString(x, y-2, small); c.restoreState(); return
        c.setFillColor(white); c.setStrokeColor(X(color)); c.setLineWidth(.8); c.roundRect(x-w/2, y-h/2, w, h, 2, stroke=1, fill=1)
        c.setFillColor(X(color)); c.setFont("B", z); c.drawCentredString(x, y+h/2-z-1.4, text)
        if sub: c.setFillColor(self.pk.C["ink"]); c.setFont("R", z-.4); c.drawCentredString(x, y-h/2+2.8, sub)
        c.restoreState()
