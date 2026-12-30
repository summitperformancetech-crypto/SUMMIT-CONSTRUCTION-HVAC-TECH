"""Working end-to-end example: raw plan PDF -> traced roof planes -> ledger -> finished branded sheet.

Run from the engine folder:  python examples/roof_sheet.py examples/roof_job.json out/roof.pdf
"""
import json, re, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from shapely.affinity import translate
from shapely.geometry import Point
from summit_takeoff import pdf_layers as pl, geometry as g, lint
from summit_takeoff.ledger import Ledger
from summit_takeoff.render import COL_W, COL_X, M, TOP, Packet


def measure(job, base):
    pdf = str((base/job["pdf"]).resolve()); S = job["scale_points_per_foot"]**2; R, F = job["roof_plan"], job["roof_framing"]
    pr, pf = pl.read_paths(pdf, R["page"]), pl.read_paths(pdf, F["page"])
    lines = pl.lines_on(pf, F["layers"], .3)
    off = g.register(pl.lines_on(pf, F["layers"]), pl.lines_on(pr, R["layers"]))
    if off is None or off[3] < .3: raise SystemExit(f"UNRESOLVED: sheets {F['sheet']} and {R['sheet']} could not be aligned ({off})")
    planes = [translate(p, off[0], off[1]) for p in g.faces(lines, reach=4, min_area=60)]
    known = {d["label_as_read"]: d["pitch"] for d in job["pitch_decisions"]}; labels = []
    for t, x, y, _ in pl.read_annotations(pdf, R["page"]):
        if ":12" not in t: continue
        m = re.fullmatch(r"\s*(\d+(?:\.\d+)?):12\s*", t)
        labels.append((x, y, float(m[1]) if m else known.get(t.strip()), t))
    unread = [t for *_, p, t in labels if p is None]
    if unread: raise SystemExit(f"UNRESOLVED: pitch text could not be read: {unread}. Add a decision to the job file.")
    out = []
    for i, p in enumerate(planes, 1):
        inside = {q for x, y, q, _ in labels if p.contains(Point(x, y))}
        pitch = inside.pop() if len(inside) == 1 else job["default_pitch"]
        out.append(dict(id=f"R{i}", geom=p, pitch=pitch, flat=p.area/S, surface=p.area/S*g.slope_factor(pitch)))
    return pdf, out, off


def main(job_file, out_pdf):
    jf = Path(job_file); job = json.loads(jf.read_text()); out = Path(out_pdf); out.parent.mkdir(parents=True, exist_ok=True)
    pdf, planes, off = measure(job, jf.parent); R, F = job["roof_plan"], job["roof_framing"]; both = [R["sheet"], F["sheet"]]
    L = Ledger(); w = job["waste_pct"]
    L.add("roof.planes", len(planes), "planes", "Counted", "Closed faces in the roof linework", both)
    L.add("roof.flat", sum(p["flat"] for p in planes), "sq ft", "Measured", "Plan view, overhangs included", both)
    L.add("roof.surface", sum(p["surface"] for p in planes), "sq ft", "Measured", "Each plane at its own pitch", both)
    L.add("roof.squares", -(-L["roof.surface"].value*(1+w/100)//100), "squares", "Estimate", f"Surface + {w}% waste, rounded up", both, method="rule", formula=f"ceil(roof.surface*{1+w/100}/100)", inputs=["roof.surface"])
    base = out.with_suffix(".base.pdf"); pl.filter_sheet(pdf, R["page"], {l: (.86, None, .6) for l in R["texture_layers"]}, base)
    pk = Packet(out, Path(__file__).resolve().parents[1]/"brand", job["project"], L, total=1)
    pk.sheet("T1.1", "Roofing: roof planes", f"Plan sheets {R['sheet']}, {F['sheet']}", [("{q:roof.surface}", "SQ FT", "roof surface area"), ("{q:roof.squares}", "SQUARES", f"shingles, {w}% waste"), ("{q:roof.planes}", "PLANES", "each at its own pitch"), ("{q:roof.flat}", "SQ FT", "flat, plan view")])
    xs = [p["geom"].bounds for p in planes]; crop = (min(b[0] for b in xs)-6, min(b[1] for b in xs)-6, max(b[2] for b in xs)+6, max(b[3] for b in xs)+6)
    v = pk.view(base, crop, min(.5, (COL_X-M-16)/(crop[2]-crop[0]), (TOP-150)/(crop[3]-crop[1])))
    main_pitch = Counter(p["pitch"] for p in planes).most_common(1)[0][0]; blues = ["#DCE6F0", "#C9D8E7", "#B9CCDF", "#E6EDF4"]; warm = ["#F2A77E", "#F6C98A", "#E9C46A"]
    others = sorted({p["pitch"] for p in planes}-{main_pitch}, reverse=True); used = {}
    for p in planes:                                  # neighbours never share a shade
        near = {used[q["id"]] for q in planes if q["id"] in used and p["geom"].buffer(1).intersection(q["geom"]).area > 14}
        used[p["id"]] = next((i for i in range(4) if i not in near), 0)
        v.fill(p["geom"], blues[used[p["id"]]] if p["pitch"] == main_pitch else warm[others.index(p["pitch"]) % 3], quantity="roof.surface", measured=p["surface"])
    v.base()
    for p in planes: v.outline(p["geom"])
    for p in planes: v.tag(p["geom"], p["id"], f"{p['surface']:,.0f} SF", small=p["id"])
    pk.drawing_title(M, TOP-v.h-18, 1, "ROOF PLANE PLAN", "Every roof plane numbered, largest first. Areas are true sloped surface")
    pk.key([(blues[1], f"{main_pitch:g}:12 pitch")]+[(warm[i % 3], f"{q:g}:12 pitch") for i, q in enumerate(others)], M+440, TOP-v.h-14)
    half = -(-len(planes)//2); hw = (COL_W-10)/2; ws = (hw*.24, hw*.24, hw*.23, hw*.29); head = ("Plane", "Pitch", "Flat sf", "Surface sf")
    rows = [[p["id"], f"{p['pitch']:g}:12", f"{p['flat']:,.0f}", f"<b>{p['surface']:,.0f}</b>"] for p in planes]
    y = min(pk.table(head, rows[:half], COL_X, TOP, ws, pad=3.2), pk.table(head, rows[half:]+[["<b>Total</b>", "", "<b>{q:roof.flat}</b>", "<b>{q:roof.surface}</b>"]], COL_X+hw+10, TOP, ws, pad=3.2))
    pk.text("<b>How to read it.</b> Flat area is what the plan view shows. Surface area multiplies it by the pitch. Order from surface area.", COL_X, y-12, COL_W)
    pk.save(); problems = lint.check(pk, L)
    out.with_suffix(".ledger.json").write_text(json.dumps(L.dump(), indent=2))
    print(f"{len(planes)} planes, flat {L['roof.flat'].value:,.0f}, surface {L['roof.surface'].value:,.0f}, {L['roof.squares'].value:.0f} squares; sheet match {off[3]:.0%}")
    print("LINT:", problems or "clean"); return planes, L, problems


if __name__ == "__main__":
    sys.exit(1 if main(*sys.argv[1:3])[2] else 0)
