import json, sys
from pathlib import Path
import pikepdf, pytest
from shapely.geometry import box
ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT/"examples")]
from summit_takeoff import geometry as g, lint, pdf_layers as pl
from summit_takeoff.ledger import Ledger
from summit_takeoff.render import Packet, TOP, COL_X, COL_W

PROJECT = dict(title="t", line="Test", date="d", disclaimer="AI-measured.", forbidden=["draft"])


def make_pdf(path, rotate=0):
    """A 2-room plan: walls on XREF|WALL, a dimension line on DIM that must never split or merge rooms."""
    pdf = pikepdf.new(); pdf.add_blank_page(page_size=(400, 300)); p = pdf.pages[0]
    D = pikepdf.Dictionary
    mk = lambda n: pdf.make_indirect(D(Type=pikepdf.Name.OCG, Name=n))
    p.Resources = D(Properties=D(W=mk("XREF|WALL"), M=mk("DIM")))
    walls = "/OC /W BDC 1 w 50 50 m 250 50 l S 250 50 m 250 148 l S 250 150 m 50 150 l S 50 150 m 50 50 l S 150 50 m 150 149 l S EMC "
    dim = "/OC /M BDC 40 100 m 260 100 l S EMC"
    p.Contents = pdf.make_stream((walls+dim).encode())
    if rotate: p.Rotate = rotate
    pdf.save(path); return path


@pytest.mark.parametrize("rot", [0, 90, 180, 270])
def test_layers_and_areas_do_not_depend_on_page_rotation(tmp_path, rot):
    f = make_pdf(tmp_path/"a.pdf", rot); paths = pl.read_paths(f, 1)
    assert pl.layer_report(paths) == {"WALL": 5, "DIM": 1}
    rooms = g.faces(pl.lines_on(paths, "WALL"), reach=4)
    assert [round(r.area) for r in rooms] == pytest.approx([10000, 10000], abs=60)      # the 1-2 pt gaps were closed


def test_filtered_sheet_keeps_only_the_layers_asked_for(tmp_path):
    f = make_pdf(tmp_path/"a.pdf", 270); out = tmp_path/"b.pdf"; pl.filter_sheet(f, 1, {"WALL": (.2, None, 1)}, out)
    got = {tuple(round(v) for q in l for v in q) for p in pl.read_paths(out, 1) for l in p.lines()}
    want = {tuple(round(v) for q in l for v in q) for l in pl.lines_on(pl.read_paths(f, 1), "WALL")}
    assert got == want


def test_loose_end_that_meets_nothing_is_left_alone():
    assert round(g.close_gaps([((0, 0), (50, 0))], reach=10)[0].length) == 50


def test_register_finds_the_offset():
    a = [((0, 0), (100, 0)), ((0, 0), (0, 80)), ((20, 5), (90, 5))]; b = [((x+12, y-7), (u+12, v-7)) for (x, y), (u, v) in a]
    dx, dy, n, share = g.register(a, b); assert (round(dx), round(dy), n, share) == (12, -7, 3, 1)


def test_ledger_refuses_unsupported_numbers():
    L = Ledger()
    with pytest.raises(ValueError): L.add("a", None, "sq ft", "Measured", "x", ["A1"])
    with pytest.raises(ValueError): L.add("a", 1, "sq ft", "Confirmed", "x", ["A1"])
    with pytest.raises(ValueError): L.add("a", 1, "sq ft", "Estimate", "x", ["A1"], inputs=["missing"])


def packet(tmp_path, L, tiles=()):
    p = Packet(tmp_path/"o.pdf", ROOT/"brand", PROJECT, L, 1); p.sheet("T1.1", "Test", "A1.0", tiles); return p


def test_lint_catches_overflow_overlap_forbidden_text_and_bad_picture(tmp_path):
    L = Ledger(); L.add("wall.net", 100, "sq ft", "Measured", "traced", ["A4.0"]); f = make_pdf(tmp_path/"a.pdf"); b = tmp_path/"b.pdf"; pl.filter_sheet(f, 1, {"WALL": (.2, None, 1)}, b)
    p = packet(tmp_path, L); v = p.view(b, (0, 0, 400, 300), .5); v.fill(box(50, 50, 100, 100), "#FFE08A", quantity="wall.net", measured=80); v.base()
    p.text("A draft note", COL_X, TOP, COL_W); p.text("Second block", COL_X, TOP-2, COL_W); p.table(["Item"], [["x"]]*60, 28, TOP, [200]); p.save()
    assert {"picture-disagrees", "forbidden-text", "overlap", "overflow"} <= {i["kind"] for i in lint.check(p, L)}


def test_tokens_put_the_same_number_everywhere(tmp_path):
    L = Ledger(); L.add("roof.surface", 4700.6, "sq ft", "Measured", "traced", ["A7.0"])
    assert L.fill("{q:roof.surface} sq ft") == "4,701 sq ft"; assert L.fill("{q:roof.surface:1}") == "4,700.6"


FIX = ROOT.parent/"local-fixtures"/"schneider-22-13-construction-set.pdf"


@pytest.mark.skipif(not FIX.exists(), reason="local plan set not present")
def test_real_plan_set_end_to_end(tmp_path):
    import roof_sheet
    planes, L, problems = roof_sheet.main(ROOT/"examples"/"roof_job.json", tmp_path/"r.pdf")
    assert problems == [] and len(planes) == 37
    assert L["roof.flat"].value == pytest.approx(3917, rel=.003) and L["roof.surface"].value == pytest.approx(4701, rel=.003)
