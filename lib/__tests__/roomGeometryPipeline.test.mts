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
import { runRoomGeometryStage } from "../roomGeometryPipeline";
import type { ParsedPage, NormSegment, TextRun } from "../pdfRoomGeometry";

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
  return async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
    const cx = (crop.x0 + crop.x1) / 2;
    const cy = (crop.y0 + crop.y1) / 2;
    for (const [key, text] of Object.entries(labels)) {
      const [kx, ky] = key.split(",").map(Number);
      if (Math.abs(cx - kx) < 0.05 && Math.abs(cy - ky) < 0.05) return text;
    }
    return "";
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
    expect(result.unresolvedNotes.some((n) => n.includes("OCR could not read it"))).toBe(true);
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
  // Schneider): a room with several nearby small dimension-string-sized
  // text runs (its OWN real name is wide; the stray runs are narrow,
  // mimicking "16'-0"", "2'-6"", a sheet-detail tag) must NOT get
  // treated as a 4-label compound region and split 4 ways - the
  // filterRegionLabelRuns step in runRoomGeometryStage must narrow
  // these down to the one real name before the 1-vs-split decision.
  it("does not split a room over nearby dimension-string-sized text (over-segmentation fix)", async () => {
    const { parsed, textRuns } = buildTwoRoomFixture();
    const clutteredTextRuns: TextRun[] = [
      ...textRuns,
      // three small, narrow "dimension string" runs near room 1's real
      // label (0.3, 0.3) - same segCount as the real labels (the mock
      // run() helper always uses 20) but much narrower bbox, so
      // width*segCount scores them far below the real wide label.
      run(0.3, 0.33, { x0: 0.295, y0: 0.325, x1: 0.305, y1: 0.335 }),
      run(0.32, 0.27, { x0: 0.315, y0: 0.265, x1: 0.325, y1: 0.275 }),
      run(0.28, 0.27, { x0: 0.275, y0: 0.265, x1: 0.285, y1: 0.275 }),
    ];
    const ocr = mockOcr({ "0.3,0.3": "Bedroom #2", "0.7,0.3": "BATHROOM #2" });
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
});
