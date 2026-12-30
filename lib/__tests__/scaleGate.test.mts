// Stage 2 (scale gate) of the takeoff-pipeline v2 rebuild. Covers the
// dimension-label parser, the geometric candidate detectors (including
// the rewritten multi-candidate dimension-line method - build-order
// step 2 of the 2026-12-27 FIX-ROOM-TAKEOFF workstream), and the
// agreement/tolerance decisions in computeMultiDimensionRatio and
// computeScaleGate.
import { describe, it, expect } from "vitest";
import {
  parseDimensionLabelToFeet,
  ratioFromStatedScaleText,
  detectScaleBarCandidate,
  ratioFromScaleBarCandidate,
  detectDimensionLineCandidates,
  normalizeDimensionOcrText,
  isJunkDimensionOcrText,
  computeMultiDimensionRatio,
  MIN_DIMENSION_LINE_CANDIDATES,
  computeScaleGate,
  SCALE_AGREEMENT_TOLERANCE_PCT,
  summarizeSheetScales,
  mixedScaleBlockers,
  parseSingleDimension,
} from "../scaleGate";
import type { NormSegment, TextRun } from "../pdfRoomGeometry";

function seg(x1: number, y1: number, x2: number, y2: number, gray = 0): NormSegment {
  return { x1, y1, x2, y2, widthPx: 1, gray };
}

function run(key: string, xNorm: number, yNorm: number, bbox: { x0: number; y0: number; x1: number; y1: number }): TextRun {
  return { xNorm, yNorm, bbox, segCount: 20 };
}

describe("parseDimensionLabelToFeet", () => {
  it("parses feet-and-inches with a dash", () => {
    expect(parseDimensionLabelToFeet("24'-6\"")).toBeCloseTo(24.5, 5);
  });
  it("parses feet-and-inches with a space, no dash", () => {
    expect(parseDimensionLabelToFeet("24' 6\"")).toBeCloseTo(24.5, 5);
  });
  it("parses feet-and-inches with no separator at all", () => {
    expect(parseDimensionLabelToFeet("24'6\"")).toBeCloseTo(24.5, 5);
  });
  it("parses zero inches", () => {
    expect(parseDimensionLabelToFeet("10'-0\"")).toBeCloseTo(10, 5);
  });
  it("parses a bare whole-foot label", () => {
    expect(parseDimensionLabelToFeet("24'")).toBeCloseTo(24, 5);
  });
  it("parses a fractional-inch label", () => {
    expect(parseDimensionLabelToFeet("24'-6 1/2\"")).toBeCloseTo(24 + 6.5 / 12, 5);
  });
  it("normalizes curly prime/double-prime marks", () => {
    expect(parseDimensionLabelToFeet("24′-6″")).toBeCloseTo(24.5, 5);
  });
  it("rejects a bare inches-only label", () => {
    expect(parseDimensionLabelToFeet("6\"")).toBeNull();
  });
  it("rejects a plain number with no feet mark", () => {
    expect(parseDimensionLabelToFeet("24")).toBeNull();
  });
  it("rejects inches >= 12 as malformed", () => {
    expect(parseDimensionLabelToFeet("24'-14\"")).toBeNull();
  });
  it("normalizes the architectural slashed-zero in the feet position", () => {
    expect(parseDimensionLabelToFeet("1Ø'-6\"")).toBeCloseTo(10.5, 5);
  });
  it("normalizes the architectural slashed-zero in the inches position", () => {
    expect(parseDimensionLabelToFeet("24'-Ø\"")).toBeCloseTo(24, 5);
  });
  it("normalizes a lowercase slashed-zero", () => {
    expect(parseDimensionLabelToFeet("1ø'-6\"")).toBeCloseTo(10.5, 5);
  });
  it("normalizes a slashed-zero combined with a fraction", () => {
    expect(parseDimensionLabelToFeet("2'-Ø 1/2\"")).toBeCloseTo(2 + 0.5 / 12, 5);
  });
  it("rejects a dimension-shaped label with a trailing sheet-note word", () => {
    expect(parseDimensionLabelToFeet("9'-0\" CLG.")).toBeNull();
  });
  it("rejects garbage text", () => {
    expect(parseDimensionLabelToFeet("BEDROOM #2")).toBeNull();
  });
});

describe("ratioFromStatedScaleText", () => {
  it("resolves a standard architectural scale", () => {
    const ratio = ratioFromStatedScaleText('1/4" = 1\'-0"');
    expect(ratio).toBeCloseTo(1 / (0.25 * 72), 6);
  });
  it("returns null for unparseable text", () => {
    expect(ratioFromStatedScaleText("NTS")).toBeNull();
  });
  it("returns null for no text", () => {
    expect(ratioFromStatedScaleText(null)).toBeNull();
  });
});

describe("detectScaleBarCandidate", () => {
  it("finds a horizontal bar with >=3 regular ticks and a nearby label", () => {
    const segments: NormSegment[] = [
      seg(0.1, 0.9, 0.2, 0.9), // spine, length 0.1
      seg(0.1, 0.895, 0.1, 0.905), // tick at 0.1
      seg(0.1333, 0.895, 0.1333, 0.905), // tick
      seg(0.1667, 0.895, 0.1667, 0.905), // tick
      seg(0.2, 0.895, 0.2, 0.905), // tick at far end
    ];
    const textRuns: TextRun[] = [run("20", 0.21, 0.9, { x0: 0.205, y0: 0.895, x1: 0.215, y1: 0.905 })];
    const candidate = detectScaleBarCandidate(segments, textRuns);
    expect(candidate).not.toBeNull();
    expect(candidate!.axis).toBe("h");
    expect(candidate!.barLengthNorm).toBeCloseTo(0.1, 5);
  });

  it("returns null when there is no regularly-ticked spine (ordinary sheet)", () => {
    const segments: NormSegment[] = [seg(0.1, 0.1, 0.9, 0.1), seg(0.1, 0.1, 0.1, 0.9)];
    expect(detectScaleBarCandidate(segments, [])).toBeNull();
  });

  it("returns null when ticks are present but no label sits near the far end", () => {
    const segments: NormSegment[] = [
      seg(0.1, 0.9, 0.2, 0.9),
      seg(0.1, 0.895, 0.1, 0.905),
      seg(0.1333, 0.895, 0.1333, 0.905),
      seg(0.1667, 0.895, 0.1667, 0.905),
      seg(0.2, 0.895, 0.2, 0.905),
    ];
    expect(detectScaleBarCandidate(segments, [])).toBeNull();
  });
});

describe("ratioFromScaleBarCandidate", () => {
  const candidate = { barLengthNorm: 0.1, axis: "h" as const, endLabelCropNorm: { x0: 0, y0: 0, x1: 1, y1: 1 } };
  it("computes a ratio from a feet-marked end label", () => {
    const ratio = ratioFromScaleBarCandidate(candidate, "20'", 1000, 800);
    // 20 ft over 0.1*1000 = 100 page points
    expect(ratio).toBeCloseTo(20 / 100, 6);
  });
  it("accepts a bare integer end label (no feet mark)", () => {
    const ratio = ratioFromScaleBarCandidate(candidate, "20", 1000, 800);
    expect(ratio).toBeCloseTo(20 / 100, 6);
  });
  it("returns null for unreadable OCR text", () => {
    expect(ratioFromScaleBarCandidate(candidate, "???", 1000, 800)).toBeNull();
  });
});

// A tick mark per hasTickMarkNear's real-sheet-measured convention: a
// short (0.0005-0.005 norm) diagonal (not near 0/90/180 degrees) stroke
// whose midpoint sits within ~0.015 of the dimension line's endpoint.
function tick(atX: number, atY: number): NormSegment {
  return seg(atX - 0.003, atY - 0.003, atX + 0.003, atY + 0.003); // 45 degrees, length ~0.0042
}

describe("detectDimensionLineCandidates", () => {
  it("finds a run with tick marks at both ends and a centred label", () => {
    const segments: NormSegment[] = [
      seg(0.2, 0.1, 0.6, 0.1), // real dimension line, length 0.4
      tick(0.2, 0.1),
      tick(0.6, 0.1),
    ];
    const textRuns: TextRun[] = [run("label", 0.4, 0.1, { x0: 0.37, y0: 0.095, x1: 0.43, y1: 0.105 })];
    const candidates = detectDimensionLineCandidates(segments, textRuns);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].axis).toBe("h");
    expect(candidates[0].drawnLengthNorm).toBeCloseTo(0.4, 5);
  });

  it("rejects a run with a label but no tick marks (an ordinary wall, not a dimension line)", () => {
    const segments: NormSegment[] = [seg(0.2, 0.1, 0.6, 0.1)];
    const textRuns: TextRun[] = [run("label", 0.4, 0.1, { x0: 0.37, y0: 0.095, x1: 0.43, y1: 0.105 })];
    expect(detectDimensionLineCandidates(segments, textRuns)).toHaveLength(0);
  });

  it("rejects a run with only one end ticked", () => {
    const segments: NormSegment[] = [seg(0.2, 0.1, 0.6, 0.1), tick(0.2, 0.1)];
    const textRuns: TextRun[] = [run("label", 0.4, 0.1, { x0: 0.37, y0: 0.095, x1: 0.43, y1: 0.105 })];
    expect(detectDimensionLineCandidates(segments, textRuns)).toHaveLength(0);
  });

  it("rejects a too-short run (noise)", () => {
    const segments: NormSegment[] = [seg(0.2, 0.1, 0.21, 0.1), tick(0.2, 0.1), tick(0.21, 0.1)];
    expect(detectDimensionLineCandidates(segments, [])).toHaveLength(0);
  });

  it("rejects a run spanning nearly the whole page (the sheet's own border/frame, not a dimension line)", () => {
    const segments: NormSegment[] = [seg(0.02, 0.1, 0.98, 0.1), tick(0.02, 0.1), tick(0.98, 0.1)];
    const textRuns: TextRun[] = [run("label", 0.5, 0.1, { x0: 0.47, y0: 0.095, x1: 0.53, y1: 0.105 })];
    expect(detectDimensionLineCandidates(segments, textRuns)).toHaveLength(0);
  });

  it("finds multiple independent candidates, longest first", () => {
    const segments: NormSegment[] = [
      seg(0.1, 0.1, 0.7, 0.1), // 0.6 - long, but still well under the border-rejection cutoff
      tick(0.1, 0.1),
      tick(0.7, 0.1),
      seg(0.1, 0.5, 0.3, 0.5), // 0.2
      tick(0.1, 0.5),
      tick(0.3, 0.5),
    ];
    const textRuns: TextRun[] = [
      run("a", 0.4, 0.1, { x0: 0.37, y0: 0.095, x1: 0.43, y1: 0.105 }),
      run("b", 0.2, 0.5, { x0: 0.17, y0: 0.495, x1: 0.23, y1: 0.505 }),
    ];
    const candidates = detectDimensionLineCandidates(segments, textRuns);
    expect(candidates).toHaveLength(2);
    expect(candidates[0].drawnLengthNorm).toBeCloseTo(0.6, 5);
    expect(candidates[1].drawnLengthNorm).toBeCloseTo(0.2, 5);
  });
});

describe("normalizeDimensionOcrText", () => {
  it("replaces the architectural slashed-zero with a plain 0", () => {
    expect(normalizeDimensionOcrText("2'-Ø 1/2\"")).toBe("2'-0 1/2\"");
    expect(normalizeDimensionOcrText("3ø8ø")).toBe("3080");
  });
});

describe("isJunkDimensionOcrText", () => {
  it.each(["350 S.F.", "120 SQ", "9'-0\" CLG.", "8'-0\" HDR."])("flags %s as junk", (text) => {
    expect(isJunkDimensionOcrText(text)).toBe(true);
  });
  it("does not flag a genuine dimension", () => {
    expect(isJunkDimensionOcrText("24'-6\"")).toBe(false);
  });
});

describe("computeMultiDimensionRatio", () => {
  const h = (n: number): ReturnType<typeof detectDimensionLineCandidates>[number] => ({
    axis: "h",
    drawnLengthNorm: n,
    labelCropNorm: { x0: 0, y0: 0, x1: 1, y1: 1 },
  });
  const v = (n: number): ReturnType<typeof detectDimensionLineCandidates>[number] => ({
    axis: "v",
    drawnLengthNorm: n,
    labelCropNorm: { x0: 0, y0: 0, x1: 1, y1: 1 },
  });
  const PAGE_W = 1000;
  const PAGE_H = 1000;

  it("unresolved: fewer than MIN_DIMENSION_LINE_CANDIDATES reads", () => {
    const reads = Array.from({ length: MIN_DIMENSION_LINE_CANDIDATES - 1 }, () => ({ candidate: h(0.1), ocrText: "10'" }));
    const result = computeMultiDimensionRatio(reads, PAGE_W, PAGE_H);
    expect(result.ratio).toBeNull();
    expect(result.blockers[0]).toMatch(/need at least/);
  });

  it("confirmed: >=3 agreeing reads within tolerance, with both axes represented", () => {
    // each reads back as 10ft per 0.1 norm-length on a 1000pt page -> ratio 0.1
    const reads = [
      { candidate: h(0.1), ocrText: "10'" },
      { candidate: h(0.2), ocrText: "20'" },
      { candidate: v(0.3), ocrText: "30'" },
      { candidate: h(0.05), ocrText: "5'" },
      // padding reads to reach the minimum candidate pool, all junk/unreadable
      ...Array.from({ length: MIN_DIMENSION_LINE_CANDIDATES - 4 }, () => ({ candidate: h(0.07), ocrText: "???" })),
    ];
    const result = computeMultiDimensionRatio(reads, PAGE_W, PAGE_H);
    expect(result.ratio).toBeCloseTo(0.1, 6);
    expect(result.agreeingCount).toBe(4);
  });

  it("unresolved: agreeing cluster is all one axis", () => {
    const reads = [
      { candidate: h(0.1), ocrText: "10'" },
      { candidate: h(0.2), ocrText: "20'" },
      { candidate: h(0.3), ocrText: "30'" },
      ...Array.from({ length: MIN_DIMENSION_LINE_CANDIDATES - 3 }, () => ({ candidate: h(0.07), ocrText: "???" })),
    ];
    const result = computeMultiDimensionRatio(reads, PAGE_W, PAGE_H);
    expect(result.ratio).toBeNull();
    expect(result.blockers[0]).toMatch(/one from each direction/);
  });

  it("unresolved: too few reads agree", () => {
    const reads = [
      { candidate: h(0.1), ocrText: "10'" },
      { candidate: h(0.2), ocrText: "25'" }, // disagrees
      { candidate: v(0.3), ocrText: "45'" }, // disagrees
      ...Array.from({ length: MIN_DIMENSION_LINE_CANDIDATES - 3 }, () => ({ candidate: h(0.07), ocrText: "???" })),
    ];
    const result = computeMultiDimensionRatio(reads, PAGE_W, PAGE_H);
    expect(result.ratio).toBeNull();
    expect(result.blockers[0]).toMatch(/agree within/);
  });

  it("ignores junk sheet text and normalizes the slashed zero before parsing, not as a vote against agreement", () => {
    const reads = [
      { candidate: h(0.1), ocrText: "1Ø'" }, // 10' with a slashed zero
      { candidate: h(0.2), ocrText: "20'" },
      { candidate: v(0.3), ocrText: "30'" },
      { candidate: h(0.4), ocrText: "350 S.F." }, // junk - dropped, not a disagreement
      ...Array.from({ length: MIN_DIMENSION_LINE_CANDIDATES - 4 }, () => ({ candidate: h(0.07), ocrText: "???" })),
    ];
    const result = computeMultiDimensionRatio(reads, PAGE_W, PAGE_H);
    expect(result.ratio).toBeCloseTo(0.1, 6);
    expect(result.agreeingCount).toBe(3);
  });
});

describe("computeScaleGate", () => {
  it("unresolved: zero methods available", () => {
    const result = computeScaleGate({ stated: null, scaleBar: null, dimensionCheck: null });
    expect(result.status).toBe("unresolved");
    expect(result.agreedRatio).toBeNull();
  });

  it("unresolved: exactly one method available, even if it's the exact stated-text one", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: null, dimensionCheck: null });
    expect(result.status).toBe("unresolved");
    expect(result.blockers[0]).toMatch(/one scale-confirmation method/);
  });

  it("unresolved: NTS always wins regardless of other methods", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: 0.01, dimensionCheck: 0.01, statedTextIsNts: true });
    expect(result.status).toBe("unresolved");
    expect(result.blockers[0]).toMatch(/NTS/);
  });

  it("confirmed: two methods agree within tolerance", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: null, dimensionCheck: 0.0101 });
    expect(result.status).toBe("confirmed");
    expect(result.agreedRatio).toBeCloseTo((0.01 + 0.0101) / 2, 6);
    expect(result.maxDisagreementPct).toBeLessThanOrEqual(SCALE_AGREEMENT_TOLERANCE_PCT);
  });

  it("unresolved: two methods disagree beyond tolerance", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: null, dimensionCheck: 0.013 });
    expect(result.status).toBe("unresolved");
    expect(result.agreedRatio).toBeNull();
    expect(result.maxDisagreementPct).toBeGreaterThan(SCALE_AGREEMENT_TOLERANCE_PCT);
  });

  it("confirmed: all three methods agree, averages across all three", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: 0.01002, dimensionCheck: 0.00998 });
    expect(result.status).toBe("confirmed");
    expect(result.agreedRatio).toBeCloseTo((0.01 + 0.01002 + 0.00998) / 3, 6);
  });

  it("unresolved: three methods present but the worst pair disagrees beyond tolerance", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: 0.01001, dimensionCheck: 0.02 });
    expect(result.status).toBe("unresolved");
  });
});

describe("computeMultiDimensionRatio: second scale on the same sheet (takeoff standard v4, per viewport)", () => {
  const c = (axis: "h" | "v", n: number) => ({ axis, drawnLengthNorm: n, labelCropNorm: { x0: 0, y0: 0, x1: 1, y1: 1 } });
  it("reports a second agreeing cluster instead of dropping it as outliers", () => {
    // main plan: 0.1 ft/pt (5 reads, both axes). Enlarged detail: 0.05 ft/pt (3 reads).
    const reads = [
      { candidate: c("h", 0.1), ocrText: "10'" },
      { candidate: c("h", 0.2), ocrText: "20'" },
      { candidate: c("v", 0.3), ocrText: "30'" },
      { candidate: c("v", 0.15), ocrText: "15'" },
      { candidate: c("h", 0.4), ocrText: "40'" },
      { candidate: c("h", 0.1), ocrText: "5'" },
      { candidate: c("v", 0.2), ocrText: "10'" },
      { candidate: c("h", 0.3), ocrText: "15'" },
    ];
    const result = computeMultiDimensionRatio(reads, 1000, 1000);
    expect(result.ratio).toBeCloseTo(0.1, 6);
    expect(result.agreeingCount).toBe(5);
    expect(result.secondaryRatios).toHaveLength(1);
    expect(result.secondaryRatios[0]).toBeCloseTo(0.05, 6);
  });
  it("two stray disagreeing reads are not a second scale", () => {
    const reads = [
      { candidate: c("h", 0.1), ocrText: "10'" },
      { candidate: c("h", 0.2), ocrText: "20'" },
      { candidate: c("v", 0.3), ocrText: "30'" },
      { candidate: c("v", 0.15), ocrText: "15'" },
      { candidate: c("h", 0.1), ocrText: "5'" },
      { candidate: c("v", 0.2), ocrText: "10'" },
      ...Array.from({ length: 2 }, () => ({ candidate: c("h", 0.07), ocrText: "???" })),
    ];
    expect(computeMultiDimensionRatio(reads, 1000, 1000).secondaryRatios).toEqual([]);
  });
});

describe("summarizeSheetScales", () => {
  it("groups the same scale written two ways and keeps different scales apart", () => {
    const s = summarizeSheetScales(['1/4" = 1\'-0"', '1/4"=1\'-0"', '1/2" = 1\'-0"']);
    expect(s.scales).toHaveLength(2);
    expect(s.scales[0].texts).toHaveLength(2);
  });
  it("separates NTS, ignores AS NOTED, and flags unreadable notations", () => {
    const s = summarizeSheetScales(["SCALE: AS NOTED", "N.T.S.", "1:50", '1/4" = 1\'-0"']);
    expect(s.scales).toHaveLength(1);
    expect(s.ntsTexts).toEqual(["N.T.S."]);
    expect(s.unreadable).toEqual(["1:50"]);
  });
});

describe("mixedScaleBlockers", () => {
  const main = '1/4" = 1\'-0"';
  it("no blocker for a single-scale sheet (main scale repeated in the list)", () => {
    expect(mixedScaleBlockers({ statedScaleText: main, notations: [main], secondaryDimensionRatios: [] })).toEqual([]);
  });
  it("no blocker when the title block says AS NOTED and one drawing scale is printed", () => {
    expect(mixedScaleBlockers({ statedScaleText: main, notations: ["AS NOTED", main], secondaryDimensionRatios: [] })).toEqual([]);
  });
  it("blocks a plan with an enlarged detail at another scale, naming both", () => {
    const b = mixedScaleBlockers({ statedScaleText: main, notations: [main, '1-1/2" = 1\'-0"'], secondaryDimensionRatios: [] });
    expect(b).toHaveLength(1);
    expect(b[0]).toMatch(/2 drawings at different scales/);
    expect(b[0]).toContain('1-1/2"');
  });
  it("blocks when any drawing on the sheet is NTS", () => {
    expect(mixedScaleBlockers({ statedScaleText: main, notations: [main, "NTS"], secondaryDimensionRatios: [] })[0]).toMatch(/NTS/);
  });
  it("blocks on the geometric signal alone when notations were not read", () => {
    const b = mixedScaleBlockers({ statedScaleText: main, notations: null, secondaryDimensionRatios: [0.05] });
    expect(b[0]).toMatch(/second scale/);
  });
});

describe("computeScaleGate: mixed scales", () => {
  it("unresolved even when the main scale's methods agree", () => {
    const result = computeScaleGate({ stated: 0.01, scaleBar: null, dimensionCheck: 0.01, mixedScaleBlockers: ["two scales"] });
    expect(result.status).toBe("unresolved");
    expect(result.agreedRatio).toBeNull();
    expect(result.blockers).toEqual(["two scales"]);
  });
  it("an empty blocker list leaves the ordinary decision unchanged", () => {
    expect(computeScaleGate({ stated: 0.01, scaleBar: null, dimensionCheck: 0.0101, mixedScaleBlockers: [] }).status).toBe("confirmed");
  });
});

// 2026-12-28 rewrite of the dimension check, after it agreed on 1 of 12
// readings on real Schneider A3.0 and 0 on A3.1.
describe("dimension check on real-sheet drawing conventions", () => {
  const label = (x: number, y: number) => run("l", x, y, { x0: x - 0.01, y0: y - 0.003, x1: x + 0.01, y1: y + 0.003 });

  it("splits a chained dimension line into one span per pair of ticks, each with its own label", () => {
    const segments: NormSegment[] = [seg(0.1, 0.2, 0.5, 0.2), tick(0.1, 0.2), tick(0.25, 0.2), tick(0.5, 0.2)];
    const c = detectDimensionLineCandidates(segments, [label(0.175, 0.2), label(0.375, 0.2)]);
    expect(c.map((x) => x.drawnLengthNorm).sort()).toEqual([expect.closeTo(0.15, 6), expect.closeTo(0.25, 6)]);
  });

  it("measures tick to tick, not the line's overshoot past the outer ticks", () => {
    const segments: NormSegment[] = [seg(0.09, 0.2, 0.51, 0.2), tick(0.1, 0.2), tick(0.5, 0.2)];
    const c = detectDimensionLineCandidates(segments, [label(0.3, 0.2)]);
    expect(c).toHaveLength(1);
    expect(c[0].drawnLengthNorm).toBeCloseTo(0.4, 6);
  });

  it("counts a filled slash tick (several outline strokes) as ONE tick at its center", () => {
    // vertical line at x=0.5; each tick is a thin parallelogram outlined by 4 strokes
    const slash = (y: number): NormSegment[] => [
      seg(0.4985, y - 0.0022, 0.5015, y + 0.0018),
      seg(0.5015, y + 0.0018, 0.5012, y + 0.0022),
      seg(0.5012, y + 0.0022, 0.4982, y - 0.0018),
      seg(0.4982, y - 0.0018, 0.4985, y - 0.0022),
    ];
    const segments: NormSegment[] = [seg(0.5, 0.2, 0.5, 0.6), ...slash(0.2), ...slash(0.6)];
    const c = detectDimensionLineCandidates(segments, [run("l", 0.5, 0.4, { x0: 0.497, y0: 0.39, x1: 0.503, y1: 0.41 })]);
    expect(c).toHaveLength(1);
    expect(c[0].drawnLengthNorm).toBeCloseTo(0.4, 4);
  });

  it("ignores a label that sits on the next row of dimensions, not against this span", () => {
    const segments: NormSegment[] = [seg(0.1, 0.2, 0.5, 0.2), tick(0.1, 0.2), tick(0.5, 0.2)];
    expect(detectDimensionLineCandidates(segments, [label(0.3, 0.225)])).toHaveLength(0);
  });

  it("does not take a diagonal letter stroke near a table rule as a tick (it is not on the line)", () => {
    const segments: NormSegment[] = [seg(0.1, 0.2, 0.5, 0.2), seg(0.097, 0.206, 0.103, 0.212), tick(0.5, 0.2)];
    expect(detectDimensionLineCandidates(segments, [label(0.3, 0.2)])).toHaveLength(0);
  });

  it("reads table-grid spans (many identical lengths) after real dimensions", () => {
    const segments: NormSegment[] = [];
    const labels: TextRun[] = [];
    for (let i = 0; i < 5; i++) {
      const y = 0.7 + i * 0.03; // a 5-row table, every cell 0.3 wide
      segments.push(seg(0.1, y, 0.4, y), tick(0.1, y), tick(0.4, y));
      labels.push(label(0.25, y));
    }
    segments.push(seg(0.1, 0.2, 0.3, 0.2), tick(0.1, 0.2), tick(0.3, 0.2)); // one real, shorter dimension
    labels.push(label(0.2, 0.2));
    const c = detectDimensionLineCandidates(segments, labels);
    expect(c[0].drawnLengthNorm).toBeCloseTo(0.2, 6);
  });
});

describe("dimension text the OCR returns on real sheets", () => {
  it("reads fraction glyphs", () => {
    expect(parseDimensionLabelToFeet(`4'-5½"`)).toBeCloseTo(4 + 5.5 / 12, 6);
    expect(parseDimensionLabelToFeet(`12' - 3½"`)).toBeCloseTo(12 + 3.5 / 12, 6);
    expect(parseDimensionLabelToFeet(`10'-Ø½"`)).toBeCloseTo(10 + 0.5 / 12, 6);
    expect(parseDimensionLabelToFeet(`9'-3¾"`)).toBeCloseTo(9 + 3.75 / 12, 6);
  });
  it("uses a read only when exactly one line is a dimension", () => {
    expect(parseSingleDimension(`85'-0"`)).toBe(85);
    expect(parseSingleDimension(`BATHROOM #3\n9'-0" CLG.`)).toBeNull(); // the CLG line is junk, nothing else parses
    expect(parseSingleDimension(`16'-4"\n10'-0½"`)).toBeNull(); // two dimensions: never guess which
    expect(parseSingleDimension(`MASTER CLOSET\n4'-3½"`)).toBeCloseTo(4 + 3.5 / 12, 6);
  });
});
