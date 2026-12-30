// Build-order step 6 (names) of the 2026-12-27 FIX-ROOM-TAKEOFF
// workstream. Synthetic unit tests for labelRasterRegions - a real
// region's actual polygon/wall-tracing is covered by
// rasterRoomGeometry.realSheet.test.mts; this exercises the naming
// policy on its own with a mocked ocr() callback.
import { describe, it, expect } from "vitest";
import { labelRasterRegions, extractRoomNameLine } from "../rasterRoomLabeling";
import type { TracedRegion, PolyPoint } from "../rasterRoomGeometry";
import type { TextRun } from "../pdfRoomGeometry";

describe("extractRoomNameLine", () => {
  // all four real strings below are verbatim real OCR reads captured
  // against the real Schneider sheet (zzz_scratch_region4_debug.test.mts),
  // not invented - a single crop near an open floor-plan area reading
  // back a sheet-detail tag, a dimension, the room name, AND the
  // ceiling height all at once is the real, confirmed failure mode this
  // exists to fix.
  it("isolates the real name from a sheet-tag + dimension + ceiling-height blob", () => {
    expect(extractRoomNameLine('7/AB0\n6\'-0"\nLIVING ROOM\n12\'-0" CLG.')).toBe("LIVING ROOM");
  });
  it("isolates the real name from a trailing ceiling-height line", () => {
    expect(extractRoomNameLine('DINING ROOM\n10\'-0" CLG.')).toBe("DINING ROOM");
  });
  it("joins a name that word-wrapped across two lines", () => {
    expect(extractRoomNameLine('UTILITY\nROOM\n10\'-0" CLG.')).toBe("UTILITY ROOM");
  });
  it("passes through a clean single-line name unchanged", () => {
    expect(extractRoomNameLine("Master Bedroom")).toBe("Master Bedroom");
  });
});

const PX_PER_FT = 24;
const PAGE_W = 2400; // 100ft wide page
const PAGE_H = 2400;

function rectFt(x0: number, y0: number, x1: number, y1: number): PolyPoint[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function region(label: number, sqft: number): TracedRegion {
  return { label, pixelCount: Math.round(sqft * PX_PER_FT * PX_PER_FT), minX: 0, minY: 0, maxX: 1, maxY: 1 };
}

// a text run at feet-position (xFt, yFt), expressed as the normalized
// coordinate labelRasterRegions expects (xNorm * PAGE_W/PX_PER_FT == xFt)
function textAt(xFt: number, yFt: number): TextRun {
  const xNorm = (xFt * PX_PER_FT) / PAGE_W;
  const yNorm = (yFt * PX_PER_FT) / PAGE_H;
  return { xNorm, yNorm, bbox: { x0: xNorm - 0.005, y0: yNorm - 0.005, x1: xNorm + 0.005, y1: yNorm + 0.005 }, segCount: 20 };
}

describe("labelRasterRegions", () => {
  it("names a single clean room from its one real label", async () => {
    const regions = [region(1, 200)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 20, 10)]]);
    const textRuns = [textAt(10, 5)];
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns,
      ocr: async () => "Living Room",
    });
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0].names).toEqual(["Living Room"]);
    expect(result.rooms[0].name).toBe("Living Room");
    expect(result.rooms[0].netAreaSqft).toBeCloseTo(200, 5);
    expect(result.unresolvedNotes).toEqual([]);
  });

  it("keeps a 2-name open-plan region as ONE room with the combined area, never splitting it", async () => {
    const regions = [region(1, 349)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 20, 17.45)]]); // 349 sqft
    const textRuns = [textAt(5, 5), textAt(15, 12)];
    const names = ["Kitchen", "Dining Room"];
    let i = 0;
    const ocr = async () => names[i++];
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns,
      ocr,
    });
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0].names.sort()).toEqual(["Dining Room", "Kitchen"]);
    expect(result.rooms[0].netAreaSqft).toBeCloseTo(349, 5);
    expect(result.unresolvedNotes.some((n) => n.includes("must place the split"))).toBe(true);
  });

  it("ignores a fixture-note label (LINEN) sitting alongside a real name - not treated as a second room", async () => {
    const regions = [region(1, 50)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 10, 5)]]);
    const textRuns = [textAt(2, 2), textAt(8, 4)];
    const readings = ["Master Bathroom", "LINEN"];
    let i = 0;
    const ocr = async () => readings[i++];
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns,
      ocr,
    });
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0].names).toEqual(["Master Bathroom"]);
  });

  it("retries exactly once when every candidate misreads on the first pass", async () => {
    const regions = [region(1, 100)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 10, 10)]]);
    const textRuns = [textAt(5, 5)];
    let attempt = 0;
    const ocr = async () => {
      attempt++;
      return attempt === 1 ? "6A/A8.0" : "Bedroom #2";
    };
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns,
      ocr,
    });
    expect(attempt).toBe(2);
    expect(result.rooms[0].names).toEqual(["Bedroom #2"]);
  });

  it("flags a real-room-sized region with no legible label instead of dropping it", async () => {
    const regions = [region(1, 50)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 10, 5)]]);
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns: [],
      ocr: async () => "",
    });
    expect(result.rooms).toEqual([]);
    expect(result.unresolvedNotes[0]).toMatch(/no text label inside its outline/);
  });

  it("silently skips a region below the minimum room size (no label needed, no note)", async () => {
    const regions = [region(1, 2)]; // below MIN_ROOM_SQFT (6)
    const polygonsFt = new Map([[1, rectFt(0, 0, 2, 1)]]);
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns: [],
      ocr: async () => "",
    });
    expect(result.rooms).toEqual([]);
    expect(result.unresolvedNotes).toEqual([]);
  });

  it("never treats the outside label as a room, however large", async () => {
    const regions = [region(99, 10000)];
    const polygonsFt = new Map([[99, rectFt(0, 0, 100, 100)]]);
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns: [textAt(50, 50)],
      ocr: async () => "Garage",
    });
    expect(result.rooms).toEqual([]);
    expect(result.unresolvedNotes).toEqual([]);
  });

  it("prefers the candidate that exactly matches a whole-document vision name over a noisier OCR variant of the same room", async () => {
    const regions = [region(1, 130)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 13, 10)]]);
    // two separate reads of the same room name that came back spelled
    // differently. (Overlapping clusters of ONE printed label are now
    // grouped into a single block and read once - groupRunsIntoLabelBlocks -
    // so the two runs here sit apart and stay two reads.)
    const textRuns = [textAt(3, 3), textAt(10, 8)];
    const variants = ["Bedroom 2", "BEDROOM #2"];
    let i = 0;
    const ocr = async () => variants[i++];
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns,
      ocr,
      wholeDocumentRoomNames: ["BEDROOM #2"],
    });
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0].names).toEqual(["BEDROOM #2"]);
  });

  it("cleans a real multi-line OCR response down to just the room name", async () => {
    const regions = [region(1, 379.7)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 20, 18.985)]]);
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns: [textAt(10, 9)],
      ocr: async () => '7/AB0\n6\'-0"\nLIVING ROOM\n12\'-0" CLG.',
    });
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0].names).toEqual(["LIVING ROOM"]);
  });
});

// 2026-12-27 live test on Schneider A3.0: one printed label split into
// several glyph clusters, each OCR'd on its own, so word fragments
// ("PANTR", "TRY", "BATHRO") became extra room names.
describe("groupRunsIntoLabelBlocks", () => {
  const run = (x0: number, y0: number, x1: number, y1: number): TextRun => ({ xNorm: (x0 + x1) / 2, yNorm: (y0 + y1) / 2, bbox: { x0, y0, x1, y1 }, segCount: 10 });
  it("joins clusters of one word and a second line of the same label", async () => {
    const { groupRunsIntoLabelBlocks } = await import("../rasterRoomLabeling");
    // "PAN" + "TRY" side by side (gap 0.001, glyph 0.004), and a line below (gap 0.002)
    const blocks = groupRunsIntoLabelBlocks([run(0.1, 0.1, 0.11, 0.104), run(0.111, 0.1, 0.12, 0.104), run(0.1, 0.106, 0.118, 0.11)]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].bbox).toEqual({ x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.11 });
  });
  it("keeps two labels far apart in the same room as two blocks", async () => {
    const { groupRunsIntoLabelBlocks } = await import("../rasterRoomLabeling");
    const blocks = groupRunsIntoLabelBlocks([run(0.1, 0.1, 0.12, 0.104), run(0.2, 0.15, 0.22, 0.154)]);
    expect(blocks).toHaveLength(2);
  });
});

describe("dropFragmentNames", () => {
  it("drops a name wholly contained in a longer one, keeps genuinely different names", async () => {
    const { dropFragmentNames } = await import("../rasterRoomLabeling");
    const names = (xs: string[]) => dropFragmentNames(xs.map((text) => ({ text }))).map((x) => x.text);
    expect(names(["PANTRY", "PANTR", "TRY"])).toEqual(["PANTRY"]);
    expect(names(["BATHROOM #2", "BATHRO", "ROOM #2", "BATH"])).toEqual(["BATHROOM #2"]);
    expect(names(["KITCHEN", "DINING ROOM"])).toEqual(["KITCHEN", "DINING ROOM"]);
    expect(names(["STUDY", "STUDY"])).toEqual(["STUDY"]);
  });
});

describe("labelBlockCrop", () => {
  it("pads by glyph height, wider along the line than across it, so edge letters stay in the crop", async () => {
    const { labelBlockCrop } = await import("../rasterRoomLabeling");
    const c = labelBlockCrop({ xNorm: 0.11, yNorm: 0.102, bbox: { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.104 }, segCount: 10 });
    expect(0.1 - c.x0).toBeCloseTo(0.004, 6); // 1.0 x glyph height along the line
    expect(0.1 - c.y0).toBeCloseTo(0.0024, 6); // 0.6 x glyph height across it
  });
});

describe("labelRasterRegions with split clusters", () => {
  it("names a room once when its label came out as several clusters", async () => {
    const regions = [region(1, 50)];
    const polygonsFt = new Map([[1, rectFt(0, 0, 10, 5)]]);
    // two clusters of one word, touching: "PANT" + "RY"
    const a = textAt(4, 2);
    const b: TextRun = { ...a, xNorm: a.xNorm + (a.bbox.x1 - a.bbox.x0), bbox: { ...a.bbox, x0: a.bbox.x1, x1: a.bbox.x1 + (a.bbox.x1 - a.bbox.x0) } };
    let calls = 0;
    const result = await labelRasterRegions({
      regions,
      outsideLabel: 99,
      polygonsFt,
      pxPerFt: PX_PER_FT,
      pageWidthPx: PAGE_W,
      pageHeightPx: PAGE_H,
      textRuns: [a, b],
      ocr: async () => {
        calls++;
        return "PANTRY";
      },
    });
    expect(calls).toBe(1); // one crop for the whole label
    expect(result.rooms[0].names).toEqual(["PANTRY"]);
  });
});
