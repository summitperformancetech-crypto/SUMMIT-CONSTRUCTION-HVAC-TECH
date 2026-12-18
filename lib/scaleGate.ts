// Stage 2 of the takeoff-pipeline v2 rebuild (STEP 2, Stage 2 in
// REFERENCE-DOCS/summit-takeoff-pipeline-claude-code-prompt.md): confirm
// a floor-plan sheet's real-world scale, independently, before any
// wall/room geometry (Stage 3 onward) is trusted against it. "NTS" or an
// unconfirmed scale blocks the sheet for stages 3-8 - this module never
// assumes a default scale, per the task's own explicit instruction.
//
// Ratio convention: every *Ratio value below is FEET PER PDF PAGE POINT
// (72pt = 1 printed inch) - the exact unit lib/ductRouting.ts's
// resolveSheetScale/pageScaleFromArchitecturalScale already use. Reused
// here rather than inventing a second unit; a normalized [0,1]
// NormSegment coordinate converts to feet via ratio * pageWidthPt (x) or
// ratio * pageHeightPt (y).
//
// Kept pure/IO-free on purpose, matching this codebase's existing
// layering (lib/drawingExtraction.ts, lib/pdfRoomGeometry.ts stay pure;
// app/api/drawings/extract/route.ts does the actual Anthropic/pdfjs/
// Puppeteer orchestration). Methods 2 and 3 both need a real OCR read of
// a small cropped page region (the printed scale-bar end label, or a
// dimension string's own text) - that I/O happens in the route; this
// module only takes the already-OCR'd text as a plain string input, so
// the agreement/tolerance logic stays unit-testable without a mocked
// Anthropic client. See detectScaleBarCandidate / detectDimensionCheckCandidate
// below for the geometry-only half of each method (what region to crop
// and OCR), and computeScaleGate for the actual three-way decision.

import { parseArchitecturalScaleText, pageScaleFromArchitecturalScale } from "./ductRouting";
import type { NormSegment, TextRun } from "./pdfRoomGeometry";

// -----------------------------------------------------------------------
// Dimension-label parsing (plain printed dimensions, not scale notation)
// -----------------------------------------------------------------------

// Parses a plain printed dimension LABEL (not a scale notation - e.g.
// "24'-6"", "24' 6"", "10'-0"", "24'-6 1/2"", or a bare "24'") into real
// feet. Distinct from parseArchitecturalScaleText (lib/ductRouting.ts),
// which only matches scale notation ("1/4" = 1'-0""), never a plain
// dimension string. Requires a feet component - a bare inches-only
// label like `6"` is never the "long ... overall exterior dimension"
// Stage 2 wants, and accepting one risks matching unrelated short
// numeric text (a room number, a detail tag) - returns null rather than
// guess when the text doesn't fit the pattern.
export function parseDimensionLabelToFeet(text: string): number | null {
  const normalized = text.replace(/[′’]/g, "'").replace(/[″”]/g, '"').trim();
  const match = normalized.match(/^(\d+(?:\.\d+)?)\s*'(?:[\s-]*(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?\s*"?)?$/);
  if (!match) return null;
  const feet = Number(match[1]);
  const wholeInches = match[2] ? Number(match[2]) : 0;
  let fracInches = 0;
  if (match[3] && match[4]) {
    const num = Number(match[3]);
    const den = Number(match[4]);
    if (den > 0) fracInches = num / den;
  }
  const totalInches = wholeInches + fracInches;
  if (totalInches < 0 || totalInches >= 12) return null;
  const result = feet + totalInches / 12;
  return result > 0 ? result : null;
}

// -----------------------------------------------------------------------
// Method 1 - stated scale text (exact; see lib/ductRouting.ts's own
// diagnosis note on why this is preferred over any estimate).
// -----------------------------------------------------------------------

export function ratioFromStatedScaleText(printedScaleText: string | null | undefined): number | null {
  if (!printedScaleText) return null;
  const parsed = parseArchitecturalScaleText(printedScaleText);
  if (!parsed) return null;
  return pageScaleFromArchitecturalScale(parsed.numeratorInches, parsed.denominatorFeet);
}

// -----------------------------------------------------------------------
// Method 2 - graphic scale bar (geometry-only half: find the CANDIDATE
// bar + its end-label crop region; the caller OCRs that crop and passes
// the result to ratioFromScaleBarCandidate below).
// -----------------------------------------------------------------------

export type ScaleBarCandidate = {
  /** the bar's own drawn length, normalized [0,1] page space. */
  barLengthNorm: number;
  axis: "h" | "v";
  /** crop region (normalized, with padding already applied) around the
   *  bar's far-end numeral label, for the caller to OCR. */
  endLabelCropNorm: { x0: number; y0: number; x1: number; y1: number };
};

// Deliberately conservative: a graphic scale bar is a short ruled run
// with >=3 regularly-spaced perpendicular tick marks, with no other
// semantic meaning this classifier can mistake it for (a wall has no
// perpendicular ticks; a dimension line's ticks/arrows sit only at its
// two ends, not regularly along its whole length). Returns null - not a
// guess - whenever this pattern isn't unambiguous: most real
// architectural sheets print only a stated scale notation (method 1)
// and no graphic bar at all, which is the ordinary case, not a
// detection failure.
export function detectScaleBarCandidate(segments: NormSegment[], textRuns: TextRun[]): ScaleBarCandidate | null {
  const dark = segments.filter((s) => s.gray <= 0.4);

  type Run = { axis: "h" | "v"; pos: number; lo: number; hi: number };
  const axisTol = 0.0016;
  const toRun = (s: NormSegment): Run | null => {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dy <= axisTol && dx > dy) return { axis: "h", pos: (s.y1 + s.y2) / 2, lo: Math.min(s.x1, s.x2), hi: Math.max(s.x1, s.x2) };
    if (dx <= axisTol && dy >= dx) return { axis: "v", pos: (s.x1 + s.x2) / 2, lo: Math.min(s.y1, s.y2), hi: Math.max(s.y1, s.y2) };
    return null;
  };

  // candidate long "spine" runs: short-ish (a scale bar is small, well
  // under a typical overall building dimension) but not tiny.
  const spines = dark.map(toRun).filter((r): r is Run => r != null && r.hi - r.lo >= 0.02 && r.hi - r.lo <= 0.12);

  for (const spine of spines) {
    // ticks: short perpendicular strokes. A tick's own constant
    // coordinate (`pos`) is its position ALONG the spine's axis - that
    // must fall within the spine's span. The spine's constant
    // coordinate (`spine.pos`) must fall within the tick's own short
    // extent (`lo`/`hi`) - that's what "crosses the spine line" means.
    const ticks = dark
      .map(toRun)
      .filter((r): r is Run => r != null && r.axis !== spine.axis && r.hi - r.lo <= 0.02)
      .filter(
        (t) =>
          t.pos >= spine.lo - 0.002 &&
          t.pos <= spine.hi + 0.002 &&
          t.lo - 0.01 <= spine.pos &&
          t.hi + 0.01 >= spine.pos,
      );
    if (ticks.length < 3) continue;

    // regular spacing along the spine, strictly increasing.
    const positions = [...new Set(ticks.map((t) => t.pos))].sort((a, b) => a - b);
    if (positions.length < 3) continue;
    const gaps: number[] = [];
    for (let i = 1; i < positions.length; i++) gaps.push(positions[i] - positions[i - 1]);
    const meanGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
    const regular = gaps.every((g) => Math.abs(g - meanGap) <= meanGap * 0.25);
    if (!regular || meanGap <= 0) continue;

    // a numeral label should sit just past the far end of the spine
    // (the end a scale bar is always labelled at), roughly centred on
    // the perpendicular axis.
    const farEnd = spine.hi;
    const nearbyLabel = textRuns.find((t) => {
      const alongAxis = spine.axis === "h" ? t.xNorm : t.yNorm;
      const crossAxis = spine.axis === "h" ? t.yNorm : t.xNorm;
      return alongAxis >= farEnd - 0.01 && alongAxis <= farEnd + 0.03 && Math.abs(crossAxis - spine.pos) <= 0.02;
    });
    if (!nearbyLabel) continue;

    const pad = 0.006;
    return {
      barLengthNorm: spine.hi - spine.lo,
      axis: spine.axis,
      endLabelCropNorm: {
        x0: nearbyLabel.bbox.x0 - pad,
        y0: nearbyLabel.bbox.y0 - pad,
        x1: nearbyLabel.bbox.x1 + pad,
        y1: nearbyLabel.bbox.y1 + pad,
      },
    };
  }
  return null;
}

// Combines the geometric candidate above with the caller's OCR read of
// its end-label crop (e.g. "20'" or "20 FT") into an actual ratio.
// pageWidthPt/pageHeightPt convert the bar's normalized length to real
// page points along whichever axis it runs.
export function ratioFromScaleBarCandidate(
  candidate: ScaleBarCandidate,
  endLabelOcrText: string,
  pageWidthPt: number,
  pageHeightPt: number,
): number | null {
  const feet = parseDimensionLabelToFeet(endLabelOcrText) ?? (() => {
    // a bar's end label is often a bare integer with no feet mark
    // ("20", not "20'") - accept a plain positive number too, but only
    // here (not in parseDimensionLabelToFeet generally, where a bare
    // number is too easily something else, e.g. a room number).
    const n = Number(endLabelOcrText.trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  })();
  if (feet == null) return null;
  const pagePoints = candidate.barLengthNorm * (candidate.axis === "h" ? pageWidthPt : pageHeightPt);
  if (pagePoints <= 0) return null;
  return feet / pagePoints;
}

// -----------------------------------------------------------------------
// Method 3 - a long dimension string vs. its own drawn length
// (geometry-only half, mirrors Method 2's split).
// -----------------------------------------------------------------------

export type DimensionCheckCandidate = {
  /** the drawn extent of the dimension line this label sits on,
   *  normalized [0,1] page space. */
  drawnLengthNorm: number;
  axis: "h" | "v";
  /** crop region around the label itself, for the caller to OCR. */
  labelCropNorm: { x0: number; y0: number; x1: number; y1: number };
};

// Finds the LONGEST axis-aligned run on the sheet that has a text run
// sitting on/near its midpoint (the standard convention for a dimension
// string - the label sits centred on its own dimension line) and is
// long enough to plausibly be an overall exterior dimension, not a
// single room's width. Prefers the longest such candidate, per the
// task's own "prefer an overall exterior dimension" guidance - the
// longest run on a sheet is the one likeliest to span the whole
// building, which is also the one most sensitive to (and therefore most
// diagnostic of) a wrong scale.
export function detectDimensionCheckCandidate(
  segments: NormSegment[],
  textRuns: TextRun[],
): DimensionCheckCandidate | null {
  const dark = segments.filter((s) => s.gray <= 0.4);
  type Run = { axis: "h" | "v"; pos: number; lo: number; hi: number };
  const axisTol = 0.0016;
  const toRun = (s: NormSegment): Run | null => {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dy <= axisTol && dx > dy) return { axis: "h", pos: (s.y1 + s.y2) / 2, lo: Math.min(s.x1, s.x2), hi: Math.max(s.x1, s.x2) };
    if (dx <= axisTol && dy >= dx) return { axis: "v", pos: (s.x1 + s.x2) / 2, lo: Math.min(s.y1, s.y2), hi: Math.max(s.y1, s.y2) };
    return null;
  };
  const runs = dark.map(toRun).filter((r): r is Run => r != null && r.hi - r.lo >= 0.15);
  runs.sort((a, b) => b.hi - b.lo - (a.hi - a.lo));

  for (const run of runs) {
    const mid = (run.lo + run.hi) / 2;
    const label = textRuns.find((t) => {
      const alongAxis = run.axis === "h" ? t.xNorm : t.yNorm;
      const crossAxis = run.axis === "h" ? t.yNorm : t.xNorm;
      return Math.abs(alongAxis - mid) <= (run.hi - run.lo) * 0.15 && Math.abs(crossAxis - run.pos) <= 0.015;
    });
    if (!label) continue;
    const pad = 0.008;
    return {
      drawnLengthNorm: run.hi - run.lo,
      axis: run.axis,
      labelCropNorm: {
        x0: label.bbox.x0 - pad,
        y0: label.bbox.y0 - pad,
        x1: label.bbox.x1 + pad,
        y1: label.bbox.y1 + pad,
      },
    };
  }
  return null;
}

export function ratioFromDimensionCheckCandidate(
  candidate: DimensionCheckCandidate,
  labelOcrText: string,
  pageWidthPt: number,
  pageHeightPt: number,
): number | null {
  const feet = parseDimensionLabelToFeet(labelOcrText);
  if (feet == null) return null;
  const pagePoints = candidate.drawnLengthNorm * (candidate.axis === "h" ? pageWidthPt : pageHeightPt);
  if (pagePoints <= 0) return null;
  return feet / pagePoints;
}

// -----------------------------------------------------------------------
// The gate itself - combine whichever methods produced a ratio.
// -----------------------------------------------------------------------

export type ScaleGateResult = {
  status: "confirmed" | "unresolved";
  agreedRatio: number | null;
  maxDisagreementPct: number | null;
  blockers: string[];
};

// Tolerance target per the task spec ("around 1% is the target").
export const SCALE_AGREEMENT_TOLERANCE_PCT = 1;

// Requires at least TWO independently-sourced ratios to agree before
// confirming - a single source (even an exact one like stated scale
// text) is never enough on its own. This is a real, autonomous
// threshold decision, recorded here: the whole point of a three-way
// cross-check is to catch a misprint/misread in any ONE source; trusting
// a lone value defeats that, and the task's own emphasis ("Never assume
// a default scale") reads as skepticism of single-source trust in
// general, not just of having zero sources.
export function computeScaleGate(ratios: {
  stated: number | null;
  scaleBar: number | null;
  dimensionCheck: number | null;
  /** true if the sheet's own stated-scale text literally reads "NTS" /
   *  "not to scale" - always unresolved regardless of any other method,
   *  per the task's explicit instruction. */
  statedTextIsNts?: boolean;
}): ScaleGateResult {
  if (ratios.statedTextIsNts) {
    return {
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: null,
      blockers: ['Sheet is marked "NTS" (not to scale) - a real scale can never be assumed.'],
    };
  }

  const sources: { name: string; ratio: number }[] = [];
  if (ratios.stated != null) sources.push({ name: "stated scale text", ratio: ratios.stated });
  if (ratios.scaleBar != null) sources.push({ name: "graphic scale bar", ratio: ratios.scaleBar });
  if (ratios.dimensionCheck != null) sources.push({ name: "dimension check", ratio: ratios.dimensionCheck });

  if (sources.length === 0) {
    return {
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: null,
      blockers: ["No scale could be confirmed by any method (no stated scale text, no graphic scale bar, no measurable dimension string)."],
    };
  }
  if (sources.length === 1) {
    return {
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: null,
      blockers: [`Only one scale-confirmation method available (${sources[0].name}) - a second independent method or a human confirmation is required before this sheet's scale can be trusted.`],
    };
  }

  let maxDisagreementPct = 0;
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i].ratio;
      const b = sources[j].ratio;
      const pct = (Math.abs(a - b) / Math.max(a, b)) * 100;
      maxDisagreementPct = Math.max(maxDisagreementPct, pct);
    }
  }

  if (maxDisagreementPct > SCALE_AGREEMENT_TOLERANCE_PCT) {
    return {
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct,
      blockers: [
        `Scale-confirmation methods disagree by ${maxDisagreementPct.toFixed(1)}% (${sources.map((s) => `${s.name}: ${s.ratio.toPrecision(4)}`).join(", ")}) - exceeds the ${SCALE_AGREEMENT_TOLERANCE_PCT}% tolerance.`,
      ],
    };
  }

  const agreedRatio = sources.reduce((sum, s) => sum + s.ratio, 0) / sources.length;
  return { status: "confirmed", agreedRatio, maxDisagreementPct, blockers: [] };
}
