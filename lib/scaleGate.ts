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
// Anthropic client. See detectScaleBarCandidate / detectDimensionLineCandidates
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
const VULGAR_FRACTIONS: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };

export function parseDimensionLabelToFeet(text: string): number | null {
  // Ø/ø ("slashed zero") is a common architectural-font rendering of a
  // plain 0 (seen literally on real sheets, e.g. "2'-Ø 1/2""/"3Ø8Ø" door
  // tags) - an OCR read of it as the symbol, not a digit, would
  // otherwise silently fail to parse as a dimension at all.
  // Fonts print fractions as single glyphs ("4'-5½\"") - found 2026-12-28
  // on real Schneider dimensions that failed to parse at all. Spell each
  // one out as " n/d" so the pattern below reads it.
  const normalized = text
    .replace(/[Øø]/g, "0")
    .replace(/[′’]/g, "'")
    .replace(/[″”]/g, '"')
    .replace(/[½¼¾⅛⅜⅝⅞]/g, (g) => ` ${VULGAR_FRACTIONS[g]}`)
    .trim();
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
// Method 3 (rewritten, build-order step 2 of the 2026-12-27
// FIX-ROOM-TAKEOFF workstream) - many independently tick-validated
// dimension lines, cross-checked directly against EACH OTHER instead of
// trusting a single OCR read of one "overall" dimension. The old
// single-candidate version (pick the longest labelled run) had no way
// to catch a misread digit on that one label - a wrong read there was
// silently taken as truth. Requiring >=8 real candidates and >=3 of
// them to mutually agree within 1%, with at least one from each axis,
// means one bad OCR read is just an outlier, not the whole method's
// answer.
// -----------------------------------------------------------------------

export type DimensionLineCandidate = {
  axis: "h" | "v";
  /** the drawn extent of this dimension line, normalized [0,1] page space. */
  drawnLengthNorm: number;
  /** crop region around the label itself, for the caller to OCR. */
  labelCropNorm: { x0: number; y0: number; x1: number; y1: number };
};

// A real dimension line on these sheets has a small diagonal tick mark
// (two short strokes crossing it, forming a shallow "X") where each
// measured span starts and ends - distinct from a plain wall or leader
// line, which has none. Measured on a real sheet: the tick strokes run
// ~0.0005 to ~0.005 of the page diagonal, at roughly 45-60 degrees off
// the line's own axis - never within ~20 degrees of parallel or
// perpendicular to it (that is a crossing wall or the line's own
// continuation instead).
//
// Rewritten 2026-12-28 after the live test showed the method almost never
// agreed on real sheets (1 of 12 readings on Schneider A3.0, 0 on A3.1):
// - A continuous dimension line often carries a CHAIN of dimensions, one
//   tick per break. Treating the whole stroke as one dimension paired a
//   59.6 ft line with a 6'-1 1/2" label from the middle of the chain. Each
//   tick-to-tick span is now its own candidate.
// - Drafters run the line a little past the outer ticks, so measuring the
//   stroke end to end overstated it (23.4 ft drawn vs 22'-8" printed).
//   Spans are measured tick to tick.
// - A tick's midpoint must sit ON the line (crossing it), not just within
//   0.015 of an end: diagonal letter strokes in title-block tables
//   ("REVISIONS", the drafter's address) passed the old test.
// - The label must sit tight against its own span, within a few text
//   heights, so a label from the next row of dimensions is never taken.
const TICK_ON_LINE_TOL = 0.003;
// strokes of one tick touch end to end; allow for rounding in the PDF
const TICK_TOUCH_EPS = 0.0003;
const MIN_SPAN_NORM = 0.008;

function isTickStroke(s: NormSegment): boolean {
  const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
  if (len <= 0 || len > 0.01) return false;
  const angleDeg = (Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180) / Math.PI;
  const a = ((angleDeg % 180) + 180) % 180; // 0-180, direction doesn't matter
  return !(a < 20 || a > 160 || Math.abs(a - 90) < 20);
}

// Along-axis centers of every tick mark crossing this line. One tick is
// often several strokes: an "X" is two, and a filled slash is the outline
// of a small parallelogram (Schneider A3.0's vertical dimensions, about
// 7.5 pt long). Strokes whose along-axis extents overlap are one tick, and
// its center is the middle of their combined extent. Grouping by midpoint
// with a fixed tolerance instead split a filled slash into three "ticks"
// and measured every vertical span from the far edge of one to the near
// edge of the next - exactly 0.375 ft short at 1/4" on every vertical
// dimension (found 2026-12-28).
function ticksOnRun(tickStrokes: NormSegment[], axis: "h" | "v", pos: number, lo: number, hi: number): number[] {
  const extents: [number, number][] = [];
  for (const s of tickStrokes) {
    const midAlong = axis === "h" ? (s.x1 + s.x2) / 2 : (s.y1 + s.y2) / 2;
    const midCross = axis === "h" ? (s.y1 + s.y2) / 2 : (s.x1 + s.x2) / 2;
    if (Math.abs(midCross - pos) > TICK_ON_LINE_TOL) continue;
    if (midAlong < lo - TICK_ON_LINE_TOL || midAlong > hi + TICK_ON_LINE_TOL) continue;
    const a1 = axis === "h" ? s.x1 : s.y1;
    const a2 = axis === "h" ? s.x2 : s.y2;
    extents.push([Math.min(a1, a2), Math.max(a1, a2)]);
  }
  extents.sort((p, q) => p[0] - q[0]);
  const centers: number[] = [];
  let cur: [number, number] | null = null;
  for (const e of extents) {
    if (cur && e[0] <= cur[1] + TICK_TOUCH_EPS) {
      cur[1] = Math.max(cur[1], e[1]);
    } else {
      if (cur) centers.push((cur[0] + cur[1]) / 2);
      cur = [e[0], e[1]];
    }
  }
  if (cur) centers.push((cur[0] + cur[1]) / 2);
  return centers;
}

export const MIN_DIMENSION_LINE_CANDIDATES = 8;
export const MIN_AGREEING_DIMENSION_CANDIDATES = 3;

// Every tick-to-tick span on an axis-aligned line that (a) is long enough
// to be a real dimension, (b) sits on a line short enough not to be the
// sheet's own border/frame (a real frame runs ~0.86-0.97 of the page;
// even the longest overall-building dimension measured well under that),
// and (c) has its own text label tight against it, inside the span.
// Returned longest first: the most measurement-sensitive spans get read
// before short ones.
export function detectDimensionLineCandidates(segments: NormSegment[], textRuns: TextRun[]): DimensionLineCandidate[] {
  const dark = segments.filter((s) => s.gray <= 0.4);
  const tickStrokes = segments.filter(isTickStroke);
  type Run = { axis: "h" | "v"; pos: number; lo: number; hi: number };
  const axisTol = 0.0016;
  const toRun = (s: NormSegment): Run | null => {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dy <= axisTol && dx > dy) return { axis: "h", pos: (s.y1 + s.y2) / 2, lo: Math.min(s.x1, s.x2), hi: Math.max(s.x1, s.x2) };
    if (dx <= axisTol && dy >= dx) return { axis: "v", pos: (s.x1 + s.x2) / 2, lo: Math.min(s.y1, s.y2), hi: Math.max(s.y1, s.y2) };
    return null;
  };
  const runs = dark.map(toRun).filter((r): r is Run => r != null && r.hi - r.lo >= 0.015 && r.hi - r.lo <= 0.7);

  const seen = new Set<string>();
  const candidates: DimensionLineCandidate[] = [];
  for (const run of runs) {
    const ticks = ticksOnRun(tickStrokes, run.axis, run.pos, run.lo, run.hi);
    for (let i = 1; i < ticks.length; i++) {
      const a = ticks[i - 1];
      const b = ticks[i];
      const span = b - a;
      if (span < MIN_SPAN_NORM) continue;
      // the same physical span is often re-traced by overlapping strokes
      const key = `${run.axis}:${run.pos.toFixed(3)}:${a.toFixed(3)}:${b.toFixed(3)}`;
      if (seen.has(key)) continue;

      let best: { label: TextRun; cross: number } | null = null;
      for (const t of textRuns) {
        const alongAxis = run.axis === "h" ? t.xNorm : t.yNorm;
        const crossAxis = run.axis === "h" ? t.yNorm : t.xNorm;
        if (alongAxis < a + span * 0.1 || alongAxis > b - span * 0.1) continue;
        const textHeight = run.axis === "h" ? t.bbox.y1 - t.bbox.y0 : t.bbox.x1 - t.bbox.x0;
        const cross = Math.abs(crossAxis - run.pos);
        if (cross > Math.max(2.5 * textHeight, 0.004)) continue;
        if (!best || cross < best.cross) best = { label: t, cross };
      }
      if (!best) continue;

      seen.add(key);
      // Pad by text height, more along the text than across it: a glyph
      // cluster does not always cover the first or last characters, and a
      // clipped "16'-7 1/2" reads as "-7 1/2" (seen on vertical dimensions).
      const { bbox } = best.label;
      const h = run.axis === "h" ? bbox.y1 - bbox.y0 : bbox.x1 - bbox.x0;
      const along = Math.max(0.003, 2 * h);
      const across = Math.max(0.002, 0.5 * h);
      const padX = run.axis === "h" ? along : across;
      const padY = run.axis === "h" ? across : along;
      candidates.push({
        axis: run.axis,
        drawnLengthNorm: span,
        labelCropNorm: { x0: bbox.x0 - padX, y0: bbox.y0 - padY, x1: bbox.x1 + padX, y1: bbox.y1 + padY },
      });
    }
  }
  // A table grid (title block, revision block, schedules) is many spans of
  // exactly the same length on parallel lines; real dimensions rarely
  // repeat that often. Read those last so they don't use up the OCR
  // budget - deprioritized, never dropped. Measured 2026-12-28: 8 of 20
  // reads on Schneider A3.1 went to identical 11.50 ft "No."/"Description"
  // cells.
  const sameLength = (x: DimensionLineCandidate) =>
    candidates.filter((y) => y.axis === x.axis && Math.abs(y.drawnLengthNorm - x.drawnLengthNorm) < 0.0005).length;
  const repeated = (x: DimensionLineCandidate) => sameLength(x) >= 4;
  candidates.sort((x, y) => Number(repeated(x)) - Number(repeated(y)) || y.drawnLengthNorm - x.drawnLengthNorm);
  return candidates;
}

// One dimension per OCR read. A crop can still catch a neighbouring
// dimension on its own line ("16'-4\"\n10'-0 1/2\""); a read counts only when
// exactly one of its lines parses, so it is never guessed which one.
export function parseSingleDimension(text: string): number | null {
  const parsed = normalizeDimensionOcrText(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isJunkDimensionOcrText(l))
    .map((l) => parseDimensionLabelToFeet(l))
    .filter((f): f is number => f != null);
  return parsed.length === 1 ? parsed[0] : null;
}

// Ø/ø ("slashed zero") is a common architectural-font rendering of a
// plain 0 - see parseDimensionLabelToFeet's own note. Exported
// separately so a caller can normalize text before ALSO checking
// isJunkDimensionOcrText below (normalizing can't turn real dimension
// text into junk text or vice versa, so order between the two doesn't
// matter, but callers should do both before parsing).
export function normalizeDimensionOcrText(text: string): string {
  return text.replace(/[Øø]/g, "0");
}

// Rejects OCR text that reads as some OTHER sheet annotation that
// happened to sit near a dimension line's midpoint - a room area call-out
// ("350 S.F."), a note tag ("SQ", short for square), a ceiling height
// ("9'-0\" CLG."), or a door/window header height ("8'-0\" HDR.") - per
// the task's explicit instruction never to treat one of these as a
// measurable dimension. parseDimensionLabelToFeet's strict whole-string
// pattern already can't match most of these (they have trailing words
// after the dimension-like part), but this check makes the rejection
// explicit and independent of that pattern happening to stay strict.
export function isJunkDimensionOcrText(text: string): boolean {
  return /\b(S\.?\s*F\.?|SQ|CLG|HDR)\b/i.test(text);
}

export type MultiDimensionResult = {
  ratio: number | null;
  /** how many of the readable candidates ended up in the winning
   *  agreement cluster (0 if no cluster reached the required size). */
  agreeingCount: number;
  /** ratios of every OTHER cluster of >= MIN_AGREEING_DIMENSION_CANDIDATES
   *  mutually-agreeing reads, disjoint from the winning one and outside
   *  tolerance of it. Non-empty means the sheet's dimension strings
   *  themselves show a second drawing scale (an enlarged plan or detail
   *  beside the main plan) - computeScaleGate blocks on it. Before
   *  2026-12-27 these reads were silently dropped as outliers. */
  secondaryRatios: number[];
  blockers: string[];
};

// Cross-checks many independently-read dimension lines against EACH
// OTHER rather than trusting any single one: finds the largest cluster
// of candidate ratios that mutually agree within
// SCALE_AGREEMENT_TOLERANCE_PCT, and requires that cluster to have at
// least MIN_AGREEING_DIMENSION_CANDIDATES members with at least one
// from each axis (a sheet scanned/printed with non-uniform x/y scaling
// would otherwise still "pass" on an h-only or v-only cluster). Reads
// that fail to parse, or that read as junk sheet text, are dropped
// before clustering - they're treated as unreadable, not as a vote
// against agreement.
export function computeMultiDimensionRatio(
  reads: { candidate: DimensionLineCandidate; ocrText: string }[],
  pageWidthPt: number,
  pageHeightPt: number,
): MultiDimensionResult {
  if (reads.length < MIN_DIMENSION_LINE_CANDIDATES) {
    return {
      ratio: null,
      agreeingCount: 0,
      secondaryRatios: [],
      blockers: [`Only ${reads.length} tick-validated dimension-line candidate(s) found - need at least ${MIN_DIMENSION_LINE_CANDIDATES} before this method can be trusted.`],
    };
  }

  const parsed: { ratio: number; axis: "h" | "v" }[] = [];
  for (const { candidate, ocrText } of reads) {
    const feet = parseSingleDimension(ocrText);
    if (feet == null) continue;
    const pagePoints = candidate.drawnLengthNorm * (candidate.axis === "h" ? pageWidthPt : pageHeightPt);
    if (pagePoints <= 0) continue;
    parsed.push({ ratio: feet / pagePoints, axis: candidate.axis });
  }

  if (parsed.length === 0) {
    return { ratio: null, agreeingCount: 0, secondaryRatios: [], blockers: ["No candidate's OCR text parsed as a usable dimension."] };
  }

  const agrees = (a: number, b: number) => (Math.abs(a - b) / Math.max(a, b)) * 100 <= SCALE_AGREEMENT_TOLERANCE_PCT;
  const largestCluster = (pool: typeof parsed) => {
    let found: { members: typeof parsed } | null = null;
    for (const seed of pool) {
      const members = pool.filter((p) => agrees(p.ratio, seed.ratio));
      if (!found || members.length > found.members.length) found = { members };
    }
    return found;
  };
  const best = largestCluster(parsed);

  // Keep looking after the winner: every further disjoint cluster big
  // enough to count is a second scale on the sheet, not noise.
  const secondaryRatios: number[] = [];
  if (best && best.members.length >= MIN_AGREEING_DIMENSION_CANDIDATES) {
    const mainRatio = best.members.reduce((sum, m) => sum + m.ratio, 0) / best.members.length;
    let rest = parsed.filter((p) => !best.members.includes(p));
    for (;;) {
      const next = largestCluster(rest);
      if (!next || next.members.length < MIN_AGREEING_DIMENSION_CANDIDATES) break;
      const r = next.members.reduce((sum, m) => sum + m.ratio, 0) / next.members.length;
      if (!agrees(r, mainRatio)) secondaryRatios.push(r);
      rest = rest.filter((p) => !next.members.includes(p));
    }
  }

  if (!best || best.members.length < MIN_AGREEING_DIMENSION_CANDIDATES) {
    return {
      ratio: null,
      agreeingCount: best?.members.length ?? 0,
      secondaryRatios,
      blockers: [`Only ${best?.members.length ?? 0} of ${parsed.length} readable candidates agree within ${SCALE_AGREEMENT_TOLERANCE_PCT}% - need at least ${MIN_AGREEING_DIMENSION_CANDIDATES}.`],
    };
  }
  const hasH = best.members.some((m) => m.axis === "h");
  const hasV = best.members.some((m) => m.axis === "v");
  if (!hasH || !hasV) {
    return {
      ratio: null,
      agreeingCount: best.members.length,
      secondaryRatios,
      blockers: [`Agreeing candidates are all ${hasH ? "horizontal" : "vertical"} - need at least one from each direction to rule out a non-uniform scale.`],
    };
  }

  const ratio = best.members.reduce((s, m) => s + m.ratio, 0) / best.members.length;
  return { ratio, agreeingCount: best.members.length, secondaryRatios, blockers: [] };
}

// -----------------------------------------------------------------------
// The gate itself - combine whichever methods produced a ratio.
// -----------------------------------------------------------------------

// -----------------------------------------------------------------------
// One sheet, more than one drawing scale (takeoff standard v4, 2B: the
// scale gate runs per sheet AND viewport). The room stages apply ONE
// ratio to the whole page, so a sheet that also carries an enlarged plan
// or detail at another scale would have that drawing's rooms measured
// at the wrong size. Until drawings on a sheet can be bounded and
// calibrated one by one, a sheet with more than one distinct scale is
// blocked - never measured at its main scale.
// -----------------------------------------------------------------------

const NTS_PATTERN = /\bN\.?T\.?S\.?\b|not\s+to\s+scale/i;
// "SCALE: AS NOTED" points at the scales printed under each drawing; it
// is not a scale itself and is not evidence of a second one.
const AS_NOTED_PATTERN = /\bAS\s+(NOTED|SHOWN|INDICATED)\b|\bVARIES\b/i;

export function isNtsScaleText(text: string | null | undefined): boolean {
  return text != null && NTS_PATTERN.test(text);
}

// Standard architectural and engineering scales, for labelling a
// measured ratio in words ("about 1/4" = 1'-0"") on the screen.
const STANDARD_SCALES: string[] = [
  '1/16" = 1\'-0"',
  '3/32" = 1\'-0"',
  '1/8" = 1\'-0"',
  '3/16" = 1\'-0"',
  '1/4" = 1\'-0"',
  '3/8" = 1\'-0"',
  '1/2" = 1\'-0"',
  '3/4" = 1\'-0"',
  '1" = 1\'-0"',
  '1-1/2" = 1\'-0"',
  '3" = 1\'-0"',
  '1" = 10\'-0"',
  '1" = 20\'-0"',
  '1" = 30\'-0"',
  '1" = 40\'-0"',
];

export function nearestStandardScale(ratio: number): { text: string; offPct: number } | null {
  let best: { text: string; offPct: number } | null = null;
  for (const text of STANDARD_SCALES) {
    const r = ratioFromStatedScaleText(text);
    if (r == null) continue;
    const offPct = (Math.abs(r - ratio) / Math.max(r, ratio)) * 100;
    if (!best || offPct < best.offPct) best = { text, offPct };
  }
  return best && best.offPct <= SCALE_AGREEMENT_TOLERANCE_PCT ? best : null;
}

export type SheetScaleSummary = {
  /** distinct readable scales, grouped within SCALE_AGREEMENT_TOLERANCE_PCT. */
  scales: { ratio: number; texts: string[] }[];
  ntsTexts: string[];
  /** printed scale notations that are neither a readable scale, NTS, nor
   *  "as noted" - a drawing whose scale cannot be read. */
  unreadable: string[];
};

export function summarizeSheetScales(notations: string[]): SheetScaleSummary {
  const summary: SheetScaleSummary = { scales: [], ntsTexts: [], unreadable: [] };
  for (const raw of notations) {
    const text = raw.trim();
    if (!text) continue;
    if (isNtsScaleText(text)) {
      summary.ntsTexts.push(text);
      continue;
    }
    const ratio = ratioFromStatedScaleText(text);
    if (ratio == null) {
      if (!AS_NOTED_PATTERN.test(text)) summary.unreadable.push(text);
      continue;
    }
    const group = summary.scales.find((g) => (Math.abs(g.ratio - ratio) / Math.max(g.ratio, ratio)) * 100 <= SCALE_AGREEMENT_TOLERANCE_PCT);
    if (group) group.texts.push(text);
    else summary.scales.push({ ratio, texts: [text] });
  }
  return summary;
}

// Returns the blockers for a sheet that mixes scales, or [] when nothing
// on the sheet shows a second scale. `notations` undefined/null means the
// extraction predates the field (not read) - only the geometric signal
// is checked then, and that is a known gap, not a pass.
export function mixedScaleBlockers(input: {
  statedScaleText: string | null;
  notations: string[] | null | undefined;
  secondaryDimensionRatios: number[];
}): string[] {
  const all = [...(input.statedScaleText ? [input.statedScaleText] : []), ...(input.notations ?? [])];
  const summary = summarizeSheetScales(all);
  const blockers: string[] = [];
  if (summary.scales.length > 1) {
    blockers.push(
      `Sheet carries ${summary.scales.length} drawings at different scales (${summary.scales.map((g) => g.texts[0]).join(", ")}). Each drawing needs its own confirmed scale and boundary before anything on this sheet is measured.`,
    );
  }
  if (summary.ntsTexts.length > 0) {
    blockers.push(`A drawing on this sheet is marked "${summary.ntsTexts[0]}" - it cannot be measured, and the room stages cannot yet keep it apart from the rest of the sheet.`);
  }
  if (summary.unreadable.length > 0) {
    blockers.push(`Scale notation(s) on this sheet could not be read: ${summary.unreadable.map((t) => `"${t}"`).join(", ")}.`);
  }
  for (const r of input.secondaryDimensionRatios) {
    blockers.push(
      `Dimension strings on this sheet agree on a second scale (${nearestStandardScale(r) ? `about ${nearestStandardScale(r)!.text}` : `${r.toPrecision(4)} ft per point, not a standard scale`}) beside the main one - likely an enlarged plan or detail drawn at another scale.`,
    );
  }
  return blockers;
}

export type ScaleGateResult = {
  status: "confirmed" | "unresolved";
  agreedRatio: number | null;
  maxDisagreementPct: number | null;
  blockers: string[];
  /** "person" when a recorded human decision (lib/scaleDecision.ts)
   *  settled the sheet, "methods" otherwise. */
  decidedBy: "methods" | "person";
  /** what the methods alone would have blocked on, kept when a person
   *  overrides them so the record still shows what was overridden. */
  overriddenBlockers: string[];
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
  /** blockers from mixedScaleBlockers - any one blocks the sheet even
   *  when the main scale's methods agree. */
  mixedScaleBlockers?: string[];
  /** a person's recorded decision for this sheet, if any. Applied after
   *  the methods run, so their blockers are kept as overriddenBlockers. */
  personDecision?: { kind: "confirmed"; ratio: number } | { kind: "do_not_measure" } | null;
}): ScaleGateResult {
  const byMethods = computeScaleGateFromMethods(ratios);
  const d = ratios.personDecision;
  if (!d) return byMethods;
  if (d.kind === "do_not_measure") {
    return {
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: byMethods.maxDisagreementPct,
      blockers: ["A person marked this sheet not to be measured."],
      decidedBy: "person",
      overriddenBlockers: byMethods.blockers,
    };
  }
  return {
    status: "confirmed",
    agreedRatio: d.ratio,
    maxDisagreementPct: byMethods.maxDisagreementPct,
    blockers: [],
    decidedBy: "person",
    overriddenBlockers: byMethods.blockers,
  };
}

function computeScaleGateFromMethods(ratios: Parameters<typeof computeScaleGate>[0]): ScaleGateResult {
  const result = (r: Omit<ScaleGateResult, "decidedBy" | "overriddenBlockers">): ScaleGateResult => ({ ...r, decidedBy: "methods", overriddenBlockers: [] });
  if (ratios.statedTextIsNts) {
    return result({
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: null,
      blockers: ['Sheet is marked "NTS" (not to scale) - a real scale can never be assumed.'],
    });
  }

  if (ratios.mixedScaleBlockers && ratios.mixedScaleBlockers.length > 0) {
    return result({ status: "unresolved", agreedRatio: null, maxDisagreementPct: null, blockers: ratios.mixedScaleBlockers });
  }

  const sources: { name: string; ratio: number }[] = [];
  if (ratios.stated != null) sources.push({ name: "stated scale text", ratio: ratios.stated });
  if (ratios.scaleBar != null) sources.push({ name: "graphic scale bar", ratio: ratios.scaleBar });
  if (ratios.dimensionCheck != null) sources.push({ name: "dimension check", ratio: ratios.dimensionCheck });

  if (sources.length === 0) {
    return result({
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: null,
      blockers: ["No scale could be confirmed by any method (no stated scale text, no graphic scale bar, no measurable dimension string)."],
    });
  }
  if (sources.length === 1) {
    return result({
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct: null,
      blockers: [`Only one scale-confirmation method available (${sources[0].name}) - a second independent method or a human confirmation is required before this sheet's scale can be trusted.`],
    });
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
    return result({
      status: "unresolved",
      agreedRatio: null,
      maxDisagreementPct,
      blockers: [
        `Scale-confirmation methods disagree by ${maxDisagreementPct.toFixed(1)}% (${sources.map((s) => `${s.name}: ${s.ratio.toPrecision(4)}`).join(", ")}) - exceeds the ${SCALE_AGREEMENT_TOLERANCE_PCT}% tolerance.`,
      ],
    });
  }

  const agreedRatio = sources.reduce((sum, s) => sum + s.ratio, 0) / sources.length;
  return result({ status: "confirmed", agreedRatio, maxDisagreementPct, blockers: [] });
}
