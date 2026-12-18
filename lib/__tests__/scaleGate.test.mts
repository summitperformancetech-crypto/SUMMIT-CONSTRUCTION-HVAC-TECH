// Stage 2 (scale gate) of the takeoff-pipeline v2 rebuild. Covers the
// dimension-label parser, both geometric candidate detectors, and the
// three-way agreement/tolerance decision in computeScaleGate.
import { describe, it, expect } from "vitest";
import {
  parseDimensionLabelToFeet,
  ratioFromStatedScaleText,
  detectScaleBarCandidate,
  ratioFromScaleBarCandidate,
  detectDimensionCheckCandidate,
  ratioFromDimensionCheckCandidate,
  computeScaleGate,
  SCALE_AGREEMENT_TOLERANCE_PCT,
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

describe("detectDimensionCheckCandidate", () => {
  it("finds the longest run with a centred label", () => {
    const segments: NormSegment[] = [
      seg(0.05, 0.05, 0.95, 0.05), // long run, 0.9
      seg(0.3, 0.3, 0.5, 0.3), // shorter run, 0.2 - should lose to the longer one
    ];
    const textRuns: TextRun[] = [
      run("label", 0.5, 0.05, { x0: 0.47, y0: 0.045, x1: 0.53, y1: 0.055 }),
      run("other", 0.4, 0.3, { x0: 0.38, y0: 0.295, x1: 0.42, y1: 0.305 }),
    ];
    const candidate = detectDimensionCheckCandidate(segments, textRuns);
    expect(candidate).not.toBeNull();
    expect(candidate!.drawnLengthNorm).toBeCloseTo(0.9, 5);
    expect(candidate!.axis).toBe("h");
  });

  it("returns null when no run is long enough to be an overall dimension", () => {
    const segments: NormSegment[] = [seg(0.1, 0.1, 0.2, 0.1)];
    expect(detectDimensionCheckCandidate(segments, [])).toBeNull();
  });

  it("returns null when a long run exists but has no centred label", () => {
    const segments: NormSegment[] = [seg(0.05, 0.05, 0.95, 0.05)];
    expect(detectDimensionCheckCandidate(segments, [])).toBeNull();
  });
});

describe("ratioFromDimensionCheckCandidate", () => {
  const candidate = { drawnLengthNorm: 0.5, axis: "v" as const, labelCropNorm: { x0: 0, y0: 0, x1: 1, y1: 1 } };
  it("computes a ratio along the vertical axis", () => {
    const ratio = ratioFromDimensionCheckCandidate(candidate, "58'-10\"", 1000, 2000);
    // 58.833... ft over 0.5*2000 = 1000 page points
    expect(ratio).toBeCloseTo((58 + 10 / 12) / 1000, 6);
  });
  it("returns null when the label isn't a parseable dimension", () => {
    expect(ratioFromDimensionCheckCandidate(candidate, "BEDROOM", 1000, 2000)).toBeNull();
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
