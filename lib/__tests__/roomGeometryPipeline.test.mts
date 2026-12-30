// Takeoff-pipeline v2, Stages 3-6. A synthetic two-room "building" with
// real double-line walls, exercised through the actual pdfRoomGeometry.ts
// primitives (isolateStructure/discoverRooms/splitRegionByLabels) - not
// mocked - so these are real regression tests for the 3 original bugs,
// not just unit tests of new glue code:
//   Bug 1 (room name misassignment): OCR text passes through verbatim,
//     "#" and all.
//   Bug 2 (bounding rectangles instead of true polygons): asserts a real
//     polygon with >=4 vertices and a shoelace area close to the known
//     rectangle, not a single bounding-box estimate.
//   Bug 3 (dimension lines treated as walls / room merging): a stray
//     single-stroke line drawn straight across both rooms must not
//     create a third wall and must not merge or split either room.
import { describe, it, expect } from "vitest";
import { runRoomGeometryStage, looksLikeRealRoomName } from "../roomGeometryPipeline";
import type { ParsedPage, NormSegment, TextRun } from "../pdfRoomGeometry";

describe("looksLikeRealRoomName", () => {
  it.each(["LINEN", "SHLVS", "SHELVES", "HDR", "KNEE SPACE", "CLG", "C.O.", "6A/A8.0", "N"])(
    "rejects the fixture/tag/abbreviation-only candidate %s",
    (text) => {
      expect(looksLikeRealRoomName(text)).toBe(false);
    },
  );
  it.each(["LINEN CLOSET", "BEDROOM #2", "2-Car Garage", "CUSTOM FISH TANK", "Master Bathroom"])(
    "accepts the real room name %s",
    (text) => {
      expect(looksLikeRealRoomName(text)).toBe(true);
    },
  );
});

const RENDER_W = 1000;
const RENDER_H = 600;
// Equal on purpose: the fixture building spans 0.8 norm-x by 0.4 norm-y
// and is meant to come out to an exact 40ft x 20ft real building (each
// room a clean 20ft x 20ft = 400 sqft) - that requires
// agreedRatio*WIDTH_PT == agreedRatio*HEIGHT_PT (both axes imply the
// same ft-per-norm-unit scale here), which only holds when WIDTH_PT ==
// HEIGHT_PT given a single scalar agreedRatio (feet per PDF point is
// uniform in both axes - a real physical fact, see lib/scaleGate.ts's
// own ratio-convention comment). A real page's width/height points
// normally differ; this fixture doesn't need to model that to exercise
// the geometry pipeline.
const WIDTH_PT = 792;
const HEIGHT_PT = 792;

function wallPair(axis: "h" | "v", pos: number, lo: number, hi: number, thickness = 0.004): NormSegment[] {
  const p2 = pos + thickness;
  return axis === "h"
    ? [
        { x1: lo, y1: pos, x2: hi, y2: pos, widthPx: 2, gray: 0 },
        { x1: lo, y1: p2, x2: hi, y2: p2, widthPx: 2, gray: 0 },
      ]
    : [
        { x1: pos, y1: lo, x2: pos, y2: hi, widthPx: 2, gray: 0 },
        { x1: p2, y1: lo, x2: p2, y2: hi, widthPx: 2, gray: 0 },
      ];
}

function run(xNorm: number, yNorm: number, bbox: { x0: number; y0: number; x1: number; y1: number }): TextRun {
  return { xNorm, yNorm, bbox, segCount: 20 };
}

// Two 0.4 x 0.4 (normalized) rooms side by side, sharing a middle wall at
// x=0.5, inside an overall building footprint x:[0.1,0.9] y:[0.1,0.5].
function buildTwoRoomFixture(): { parsed: ParsedPage; textRuns: TextRun[] } {
  const segments: NormSegment[] = [
    ...wallPair("h", 0.1, 0.1, 0.9), // top
    ...wallPair("h", 0.496, 0.1, 0.9), // bottom (pos is the lower-y face; thickness extends to 0.5)
    ...wallPair("v", 0.1, 0.1, 0.5), // left
    ...wallPair("v", 0.896, 0.1, 0.5), // right
    ...wallPair("v", 0.498, 0.1, 0.5), // middle, shared wall between the two rooms
    // Bug 3 regression: a single-stroke dimension/extension line drawn
    // straight across BOTH rooms - no parallel partner, so doubleLineWalls
    // must reject it; it must never act as a wall or split/merge a room.
    { x1: 0.15, y1: 0.3, x2: 0.85, y2: 0.3, widthPx: 1, gray: 0 },
  ];
  const textRuns: TextRun[] = [
    // Bug 1 regression: label text preserved verbatim by the pipeline -
    // this fixture's OCR mock returns exactly what's fed to it, but the
    // room-discovery/label-containment logic must still correctly find
    // and attach ONE label run per room for that verbatim text to reach.
    run(0.3, 0.3, { x0: 0.27, y0: 0.29, x1: 0.33, y1: 0.31 }),
    run(0.7, 0.3, { x0: 0.67, y0: 0.29, x1: 0.73, y1: 0.31 }),
  ];
  return {
    parsed: { segments, widthPt: WIDTH_PT, heightPt: HEIGHT_PT, renderWidthPx: RENDER_W, renderHeightPx: RENDER_H },
    textRuns,
  };
}

function mockOcr(labels: Record<string, string>) {
  // Nearest-key match (not first-within-radius): fixtures with several
  // labels close together (a real room name plus nearby dimension-
  // string/tag noise, all within the same 0.05 fuzzy radius of each
  // other) need the CLOSEST key to win, not whichever key happens to be
  // declared first in the object.
  return async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
    const cx = (crop.x0 + crop.x1) / 2;
    const cy = (crop.y0 + crop.y1) / 2;
    let best: { text: string; dist: number } | null = null;
    for (const [key, text] of Object.entries(labels)) {
      const [kx, ky] = key.split(",").map(Number);
      const dist = Math.hypot(cx - kx, cy - ky);
      if (dist < 0.05 && (!best || dist < best.dist)) best = { text, dist };
    }
    return best?.text ?? "";
  };
}

// agreedRatio chosen so the overall building (0.8 norm wide x 0.4 norm
// tall) comes out to exactly 40ft x 20ft: each room a clean 20x20=400
// sqft square.
const AGREED_RATIO = 50 / WIDTH_PT;

describe("runRoomGeometryStage - two-room fixture (real geometry, not mocked)", () => {
  it("recovers two real room polygons with verbatim OCR'd names (Bugs 1 & 2)", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2" });
    const result = await runRoomGeometryStage({ parsed, textRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });

    expect(result.rooms).toHaveLength(2);
    const names = result.rooms.map((r) => r.name).sort();
    // Bug 1: "#" preserved exactly, no renumbering/normalization.
    expect(names).toEqual(["BATHROOM #2", "Bedroom #2"]);

    for (const room of result.rooms) {
      // Bug 2: a TRUE polygon, not a 4-vertex rectangle estimate stand-in
      // for an axis-aligned bounding box computed a different way -
      // assert real shoelace-derived area close to the known 20ft x 20ft
      // room (400 sqft), allowing for real raster-grid quantization
      // (cellPx/dilation) slop, not just "some positive number."
      expect(room.polygonFt.length).toBeGreaterThanOrEqual(4);
      expect(room.netAreaSqft).toBeGreaterThan(340);
      expect(room.netAreaSqft).toBeLessThan(420);
      expect(room.grossAreaSqft).toBeGreaterThanOrEqual(room.netAreaSqft);
      expect(room.perimeterFt).toBeGreaterThan(50);
      expect(room.sourceRegionLabelCount).toBe(1);
    }
  });

  it("does not treat the stray dimension line as a wall (Bug 3): exactly 2 rooms, no 3rd/split region", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2" });
    const result = await runRoomGeometryStage({ parsed, textRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });
    // If the stray single-stroke line had been accepted as a wall, the
    // flood fill would have produced 4 smaller regions (each room cut in
    // half) instead of 2 - this is the direct, observable signature of
    // Bug 3 being fixed, not just an absence-of-crash check.
    expect(result.rooms).toHaveLength(2);
  });

  it("classifies the shared middle wall as interior and the outer walls as exterior (Stage 4)", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2" });
    const result = await runRoomGeometryStage({ parsed, textRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });

    const interior = result.wallSegments.filter((w) => w.wallType === "interior");
    const exterior = result.wallSegments.filter((w) => w.wallType === "exterior");
    expect(interior.length).toBeGreaterThan(0);
    expect(exterior.length).toBeGreaterThan(0);
    // every interior wall face should sit near x=0.498/0.502 (the shared
    // middle wall), not on the building's outer perimeter.
    for (const w of interior) {
      expect(Math.abs(w.startXNorm - 0.5)).toBeLessThan(0.01);
    }
  });

  it("flags a room whose label run OCR can't read as unresolved, never invents a name (the real documented STAIRS failure mode)", async () => {
    // Both rooms have a real geometric label run (discoverRooms itself
    // silently excludes a region with literally zero label runs at all
    // as non-room noise - a deliberate, already-validated heuristic this
    // module doesn't override, see pdfRoomGeometry.ts's own comment).
    // The real documented gap (pdfRoomGeometry.ts's file header: "Only
    // 'STAIRS' is missed... its label run OCRs empty") is a label run
    // that EXISTS geometrically but OCR fails to read - exercised here
    // by making the mock OCR return "" for one room specifically.
    const { parsed, textRuns } = buildTwoRoomFixture();
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2" }); // 0.7,0.3 (the other room) intentionally has no entry -> mockOcr returns ""
    const result = await runRoomGeometryStage({ parsed, textRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0].name).toBe("Bedroom #2");
    expect(result.unresolvedNotes.some((n) => n.includes("none OCR'd to a real room name"))).toBe(true);
  });

  it("measures a plausible wall thickness from the double-line pairing", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2" });
    const result = await runRoomGeometryStage({ parsed, textRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });
    const measured = result.wallSegments.filter((w) => w.thicknessIn != null);
    expect(measured.length).toBeGreaterThan(0);
    for (const w of measured) {
      // fixture wall gap is 0.004 norm - should resolve to a small, real
      // number of inches, not zero and not wildly large.
      expect(w.thicknessIn!).toBeGreaterThan(0);
      expect(w.thicknessIn!).toBeLessThan(24);
    }
  });

  // Real-sheet regression (docs/extraction-benchmark-results.md,
  // Schneider): a room with several nearby dimension-string/sheet-detail-
  // tag text runs must NOT get treated as a 4-label compound region and
  // split 4 ways. Every raw candidate gets OCR'd (an earlier, REMOVED
  // fix tried to geometrically pre-filter these before OCR by size, but
  // that silently discarded real-but-short room names sharing a region
  // with a longer one - a worse bug, found on real data); the fix is
  // looksLikeRealRoomName filtering the OCR'd TEXT afterward - a pure
  // dimension string or a sheet-detail tag never has a real word in it.
  it("does not split a room over nearby dimension-string/detail-tag noise (over-segmentation fix)", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const clutteredTextRuns: TextRun[] = [
      ...textRuns,
      // three stray runs near room 1's real label (0.3, 0.3) - geometric
      // size no longer matters, only what they OCR to (set via mockOcr
      // below) - mimicking a dimension string, another dimension string,
      // and a sheet-detail reference tag.
      run(0.3, 0.33, { x0: 0.295, y0: 0.325, x1: 0.305, y1: 0.335 }),
      run(0.32, 0.27, { x0: 0.315, y0: 0.265, x1: 0.325, y1: 0.275 }),
      run(0.28, 0.27, { x0: 0.275, y0: 0.265, x1: 0.285, y1: 0.275 }),
    ];
    const ocr = mockOcr({
      "0.3,0.3": "Bedroom #2",
      "0.7,0.3": "BATHROOM #2",
      "0.3,0.33": "16'-0\"",
      "0.32,0.27": "2'-6\"",
      "0.28,0.27": "6A/A8.0",
    });
    const result = await runRoomGeometryStage({
      parsed,
      textRuns: clutteredTextRuns,
      agreedRatioFeetPerPoint: AGREED_RATIO,
      ocr,
    });

    expect(result.rooms).toHaveLength(2);
    const names = result.rooms.map((r) => r.name).sort();
    expect(names).toEqual(["BATHROOM #2", "Bedroom #2"]);
    const bedroom = result.rooms.find((r) => r.name === "Bedroom #2")!;
    expect(bedroom.sourceRegionLabelCount).toBe(1);
  });

  // The failure mode the removed geometric pre-filter actually caused on
  // real data: a legitimately SHORT real room name sharing a region with
  // a longer one must still survive and cause a real split, not get
  // discarded for scoring lower than its neighbor.
  it("keeps a short real room name alongside a longer one in the same open region (regression for the 478 sqft merged-room bug)", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const clutteredTextRuns: TextRun[] = [
      ...textRuns,
      // a short, real second room name sharing room 1's region - must
      // NOT be discarded just because "Bedroom #2" is a longer run.
      run(0.33, 0.33, { x0: 0.325, y0: 0.325, x1: 0.335, y1: 0.335 }),
    ];
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2", "0.33,0.33": "Den" });
    const result = await runRoomGeometryStage({
      parsed,
      textRuns: clutteredTextRuns,
      agreedRatioFeetPerPoint: AGREED_RATIO,
      ocr,
    });

    const names = result.rooms.map((r) => r.name).sort();
    expect(names).toContain("Den");
    expect(names).toContain("Bedroom #2");
  });

  // Real-sheet regression: the text filter's first version accepted
  // anything containing a single letter, so grid/compass references
  // ("N", "A", "D", "E", "F") and bare drafting abbreviations ("CLG")
  // OCR'd on their own were wrongly treated as additional real room
  // names and the region got split around them - not what Stage 6's
  // "possible merge" split is for.
  it("rejects single-letter grid references and bare drafting abbreviations as room names", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const clutteredTextRuns: TextRun[] = [
      ...textRuns,
      run(0.33, 0.33, { x0: 0.325, y0: 0.325, x1: 0.335, y1: 0.335 }),
      run(0.34, 0.34, { x0: 0.335, y0: 0.335, x1: 0.345, y1: 0.345 }),
    ];
    const ocr = mockOcr({
      "0.3,0.3": "Bedroom #2",
      "0.7,0.3": "BATHROOM #2",
      "0.33,0.33": "N", // a grid/compass reference, not a room
      "0.34,0.34": "10'-0\" CLG.", // a ceiling callout with no room name attached
    });
    const result = await runRoomGeometryStage({ parsed, textRuns: clutteredTextRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });

    expect(result.rooms).toHaveLength(2);
    const names = result.rooms.map((r) => r.name).sort();
    expect(names).toEqual(["BATHROOM #2", "Bedroom #2"]);
  });

  // Real-sheet regression: multiple raw candidates near the SAME printed
  // text (their padded crops overlap enough to each read the whole
  // label) all OCR to the identical string - without de-duplication,
  // the one real room name printed once was counted as 2+ labels and
  // the room got needlessly split into slivers of itself.
  it("does not split a room when multiple nearby candidates OCR to the identical text", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const clutteredTextRuns: TextRun[] = [
      ...textRuns,
      // a second raw candidate near room 1's label whose padded crop
      // happens to re-read the same physical "Bedroom #2" text.
      run(0.31, 0.31, { x0: 0.305, y0: 0.305, x1: 0.315, y1: 0.315 }),
    ];
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2", "0.31,0.31": "Bedroom #2" });
    const result = await runRoomGeometryStage({ parsed, textRuns: clutteredTextRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });

    expect(result.rooms).toHaveLength(2);
    const bedroom = result.rooms.find((r) => r.name === "Bedroom #2")!;
    expect(bedroom.sourceRegionLabelCount).toBe(1);
    expect(bedroom.confidence).toBe(0.9);
  });

  // Real-sheet finding: a correctly-found region (confirmed via a free
  // geometry-only diagnostic - no flood-fill/wall bug) can still show up
  // as entirely missing from the result if every one of its label
  // candidates happens to misread on a given run - real OCR non-
  // determinism, not a geometry failure. One retry pass gives it a
  // second independent chance before giving up.
  it("retries once when every label candidate fails to OCR to a real name on the first pass", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    let attempt = 0;
    const ocr = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
      const cx = (crop.x0 + crop.x1) / 2;
      const cy = (crop.y0 + crop.y1) / 2;
      if (Math.abs(cx - 0.7) < 0.05 && Math.abs(cy - 0.3) < 0.05) return "BATHROOM #2";
      if (Math.abs(cx - 0.3) < 0.05 && Math.abs(cy - 0.3) < 0.05) {
        attempt++;
        // misreads as noise on the first pass, reads correctly on retry
        return attempt === 1 ? "6A/A8.0" : "Bedroom #2";
      }
      return "";
    };
    const result = await runRoomGeometryStage({ parsed, textRuns, agreedRatioFeetPerPoint: AGREED_RATIO, ocr });

    expect(result.rooms).toHaveLength(2);
    expect(result.rooms.map((r) => r.name).sort()).toEqual(["BATHROOM #2", "Bedroom #2"]);
    expect(attempt).toBe(2); // confirms the retry actually happened, not a lucky first pass
  });
});
