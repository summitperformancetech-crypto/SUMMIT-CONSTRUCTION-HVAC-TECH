// Build-order step 7 of the 2026-12-27 FIX-ROOM-TAKEOFF workstream.
import { describe, it, expect } from "vitest";
import {
  parsePrintedAreaCaption,
  detectPrintedAreaCaptionCandidates,
  findPrintedAreaTotals,
  classifyRoomKind,
  checkOutlineAgainstSheetTotals,
  applySheetTotalConfidence,
  SHEET_TOTAL_PASS_TOLERANCE_PCT,
  SHEET_TOTAL_WARNING_TOLERANCE_PCT,
} from "../sheetTotalCheck";
import type { RasterRoomResult } from "../rasterRoomLabeling";
import type { TextRun } from "../pdfRoomGeometry";

describe("parsePrintedAreaCaption", () => {
  // both strings below are the real printed captions on the real
  // Schneider sheets this pipeline has golden data for (A3.0, A3.1).
  it("parses the real A3.0 caption", () => {
    expect(parsePrintedAreaCaption("1ST FLOOR PLAN (A/C: 2,350 S.F., PORCHES: 564 S.F., GARAGE: 553 S.F.)")).toEqual([
      { label: "A/C", sqft: 2350 },
      { label: "PORCHES", sqft: 564 },
      { label: "GARAGE", sqft: 553 },
    ]);
  });
  it("parses the real A3.1 caption", () => {
    expect(parsePrintedAreaCaption("2ND FLOOR PLAN (A/C: 688 S.F., ATTIC: 255 S.F.)")).toEqual([
      { label: "A/C", sqft: 688 },
      { label: "ATTIC", sqft: 255 },
    ]);
  });
  it("returns an empty list for text with no area breakdown", () => {
    expect(parsePrintedAreaCaption("MASTER BEDROOM")).toEqual([]);
  });
  it("handles S.F. without periods and without a comma thousands separator", () => {
    expect(parsePrintedAreaCaption("TOTAL: 2903 SF")).toEqual([{ label: "TOTAL", sqft: 2903 }]);
  });
});

describe("detectPrintedAreaCaptionCandidates", () => {
  // a real printed caption fragments into several small per-word runs
  // sharing one text baseline (confirmed against the real Schneider
  // sheet) rather than clustering into one wide run - so candidates are
  // built from the union of each same-baseline BAND, not from any
  // single run's own width.
  function run(x0: number, x1: number, yNorm: number): TextRun {
    return { xNorm: (x0 + x1) / 2, yNorm, bbox: { x0, y0: yNorm - 0.005, x1, y1: yNorm + 0.005 }, segCount: 50 };
  }
  it("unions a row of >=3 same-baseline fragments into one wide candidate", () => {
    const caption = [run(0.05, 0.1, 0.96), run(0.12, 0.2, 0.961), run(0.25, 0.4, 0.959)];
    const candidates = detectPrintedAreaCaptionCandidates(caption, 5);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].cropNorm.x1 - candidates[0].cropNorm.x0).toBeGreaterThan(0.3);
  });
  it("ignores a band with fewer than 3 fragments", () => {
    const twoFragments = [run(0.05, 0.1, 0.96), run(0.3, 0.5, 0.961)];
    expect(detectPrintedAreaCaptionCandidates(twoFragments, 5)).toHaveLength(0);
  });
  it("returns the widest band first when multiple qualify", () => {
    const narrowBand = [run(0.05, 0.08, 0.5), run(0.09, 0.11, 0.501), run(0.12, 0.14, 0.499)];
    const wideBand = [run(0.5, 0.6, 0.8), run(0.65, 0.8, 0.801), run(0.85, 0.95, 0.799)];
    const candidates = detectPrintedAreaCaptionCandidates([...narrowBand, ...wideBand], 2);
    expect(candidates).toHaveLength(2);
    const widths = candidates.map((c) => c.cropNorm.x1 - c.cropNorm.x0);
    expect(widths[0]).toBeGreaterThan(widths[1]);
  });
});

describe("findPrintedAreaTotals", () => {
  function run(x0: number, x1: number, yNorm: number): TextRun {
    return { xNorm: (x0 + x1) / 2, yNorm, bbox: { x0, y0: yNorm - 0.005, x1, y1: yNorm + 0.005 }, segCount: 50 };
  }
  const caption = [run(0.05, 0.1, 0.96), run(0.12, 0.2, 0.961), run(0.25, 0.4, 0.959)];

  it("retries a candidate once before moving on - real OCR non-determinism on one legible crop, not a detection failure (confirmed against the real sheet: this exact scenario happened)", async () => {
    let calls = 0;
    const ocr = async () => {
      calls++;
      return calls === 1 ? "NONE" : "TOTAL: 500 S.F.";
    };
    const result = await findPrintedAreaTotals(caption, ocr, 5);
    expect(result).toEqual([{ label: "TOTAL", sqft: 500 }]);
    expect(calls).toBe(2);
  });

  it("moves to the next candidate after both attempts on one fail", async () => {
    const twoCandidates = [...caption, run(0.5, 0.6, 0.5), run(0.62, 0.7, 0.501), run(0.72, 0.9, 0.499)];
    let calls = 0;
    const ocr = async () => {
      calls++;
      return calls <= 2 ? "NONE" : "TOTAL: 500 S.F.";
    };
    const result = await findPrintedAreaTotals(twoCandidates, ocr, 5);
    expect(result).toEqual([{ label: "TOTAL", sqft: 500 }]);
  });

  it("returns null when nothing parses after exhausting all candidates", async () => {
    const result = await findPrintedAreaTotals(caption, async () => "NONE", 5);
    expect(result).toBeNull();
  });
});

describe("classifyRoomKind", () => {
  it.each([
    ["2-Car Garage", "garage"],
    ["Carport", "garage"],
    ["Back Porch", "porch"],
    ["Front Porch", "porch"],
    ["Unfinished Attic", "attic"],
    ["Living Room", "conditioned"],
    ["Master Bedroom", "conditioned"],
  ])("classifies %s as %s", (name, expected) => {
    expect(classifyRoomKind(name)).toBe(expected);
  });
});

describe("checkOutlineAgainstSheetTotals", () => {
  const house = [{ names: ["Living Room"] }, { names: ["Master Bedroom"] }];
  const withGarage = [...house, { names: ["2-Car Garage"] }];

  it("passes when the outline matches printed A/C plus the printed total of a traced garage (Schneider A3.0: 2,902 vs 2,350 + 553)", () => {
    const result = checkOutlineAgainstSheetTotals(2902, withGarage, [
      { label: "A/C", sqft: 2350 },
      { label: "GARAGE", sqft: 553 },
      { label: "PORCHES", sqft: 564 },
    ]);
    expect(result.status).toBe("pass");
    expect(result.printedSqft).toBe(2903);
    expect(result.reason).toMatch(/A\/C 2350 \+ GARAGE 553 = 2903/);
  });

  it("does not add porches that were not traced inside the outline (open porches merge into the outside)", () => {
    const result = checkOutlineAgainstSheetTotals(2350, house, [
      { label: "A/C", sqft: 2350 },
      { label: "PORCHES", sqft: 564 },
    ]);
    expect(result.status).toBe("pass");
    expect(result.printedSqft).toBe(2350);
  });

  it("warns between 1% and 3%", () => {
    const result = checkOutlineAgainstSheetTotals(2350 * 1.02, house, [{ label: "A/C", sqft: 2350 }]);
    expect(result.status).toBe("warning");
    expect(result.diffPct).toBeGreaterThan(SHEET_TOTAL_PASS_TOLERANCE_PCT);
    expect(result.diffPct).toBeLessThanOrEqual(SHEET_TOTAL_WARNING_TOLERANCE_PCT);
  });

  it("is unresolved beyond 3%, e.g. a stair opening inside the outline that A/C leaves out (Schneider A3.1: 1,027 vs 688 + 255)", () => {
    const result = checkOutlineAgainstSheetTotals(1027, [...house, { names: ["Unfinished Attic"] }], [
      { label: "A/C", sqft: 688 },
      { label: "ATTIC", sqft: 255 },
    ]);
    expect(result.status).toBe("unresolved");
    expect(result.printedSqft).toBe(943);
    expect(result.diffPct).toBeGreaterThan(SHEET_TOTAL_WARNING_TOLERANCE_PCT);
  });

  it("is unresolved when a garage was traced but the sheet prints no garage area - never guessed or skipped", () => {
    const result = checkOutlineAgainstSheetTotals(2902, withGarage, [{ label: "A/C", sqft: 2350 }]);
    expect(result.status).toBe("unresolved");
    expect(result.reason).toMatch(/garage was traced inside the outline but the sheet prints no garage area/);
  });

  it("is unresolved with no printed total at all", () => {
    const result = checkOutlineAgainstSheetTotals(2902, house, null);
    expect(result.status).toBe("unresolved");
    expect(result.reason).toMatch(/no printed area total/);
  });

  it("is unresolved when printed totals exist but none is labeled as the conditioned area", () => {
    const result = checkOutlineAgainstSheetTotals(2902, house, [{ label: "PORCHES", sqft: 564 }]);
    expect(result.status).toBe("unresolved");
    expect(result.reason).toMatch(/none labeled as the conditioned/);
  });

  it("would never pass the old way: hand-measured room interiors alone fall 8.8% short of the printed A/C", () => {
    // golden A3.0 conditioned interiors sum to 2,142.8 sf; the outline is what matches the printed figures
    expect(checkOutlineAgainstSheetTotals(2142.8, house, [{ label: "A/C", sqft: 2350 }]).status).toBe("unresolved");
  });
});

describe("applySheetTotalConfidence", () => {
  const room = (names: string[], confidence: number): RasterRoomResult => ({
    names,
    name: names.join(" + "),
    polygonFt: [],
    netAreaSqft: 100,
    grossAreaSqft: 110,
    perimeterFt: 40,
    pinNorm: [0, 0],
    sourceRegionLabel: 1,
    confidence,
  });

  it("confirms a clean single-named conditioned room when the sheet total passes", () => {
    const { rooms, notes } = applySheetTotalConfidence(
      [room(["Living Room"], 0.9)],
      { status: "pass", sumSqft: 100, printedSqft: 100, diffPct: 0, reason: "within tolerance" },
    );
    expect(rooms[0].confidence).toBe(0.95);
    expect(notes).toEqual([]);
  });

  it("lowers confidence and adds a note when the sheet total is a warning", () => {
    const { rooms, notes } = applySheetTotalConfidence(
      [room(["Living Room"], 0.9)],
      { status: "warning", sumSqft: 110, printedSqft: 100, diffPct: 2, reason: "2.0% off the sheet's printed 100 sf - within warning range" },
    );
    expect(rooms[0].confidence).toBe(0.75);
    expect(notes).toHaveLength(1);
  });

  it("lowers confidence further and adds a note when the sheet total is unresolved", () => {
    const { rooms } = applySheetTotalConfidence(
      [room(["Living Room"], 0.9)],
      { status: "unresolved", sumSqft: 100, printedSqft: null, diffPct: null, reason: "no printed area total found on this sheet to check against" },
    );
    expect(rooms[0].confidence).toBe(0.5);
  });

  it("never touches a compound (multi-name) room's confidence", () => {
    const { rooms } = applySheetTotalConfidence(
      [room(["Kitchen", "Dining Room"], 0.6)],
      { status: "unresolved", sumSqft: 100, printedSqft: null, diffPct: null, reason: "no printed area total found on this sheet to check against" },
    );
    expect(rooms[0].confidence).toBe(0.6);
  });

  it("never touches a garage/porch/attic room's confidence", () => {
    const { rooms } = applySheetTotalConfidence(
      [room(["2-Car Garage"], 0.9)],
      { status: "unresolved", sumSqft: 0, printedSqft: null, diffPct: null, reason: "no printed area total found on this sheet to check against" },
    );
    expect(rooms[0].confidence).toBe(0.9);
  });

  it("never modifies area or polygon data, only confidence", () => {
    const original = room(["Living Room"], 0.9);
    const { rooms } = applySheetTotalConfidence(
      [original],
      { status: "pass", sumSqft: 100, printedSqft: 100, diffPct: 0, reason: "within tolerance" },
    );
    expect(rooms[0].netAreaSqft).toBe(original.netAreaSqft);
    expect(rooms[0].grossAreaSqft).toBe(original.grossAreaSqft);
    expect(rooms[0].polygonFt).toBe(original.polygonFt);
  });
});
