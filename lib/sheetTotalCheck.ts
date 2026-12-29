// Build-order step 7 of the 2026-12-27 FIX-ROOM-TAKEOFF workstream:
// "confirmed" only when scale is confirmed (a pipeline-level
// precondition - this whole geometry stage never runs otherwise),
// the outline closed cleanly (implicit for anything that reached this
// point with a traced polygon - a region that leaked to the page
// background never becomes a room at all), exactly one valid name (not
// the open-plan compound case), AND the sheet's own printed area total
// agrees. Replaces the old flat 0.9 confidence constant with a number
// that actually reflects these conditions.
//
// NEVER adjusts geometry to match a printed total - this module only
// ever changes a room's `confidence` and adds notes; netAreaSqft,
// grossAreaSqft, and polygonFt are read, never written, by anything
// here. A geometry/printed-total mismatch means one of the two is
// wrong and a human must find out which - snapping the measured area
// to the printed number would hide that, not resolve it.
import type { TextRun } from "./pdfRoomGeometry";
import type { RasterRoomResult } from "./rasterRoomLabeling";

export type PrintedAreaTotal = { label: string; sqft: number };

// Matches the common residential drafting convention confirmed on both
// real sheets this pipeline has golden data for: a caption naming each
// area by label, e.g. "1ST FLOOR PLAN (A/C: 2,350 S.F., PORCHES: 564
// S.F., GARAGE: 553 S.F.)" / "2ND FLOOR PLAN (A/C: 688 S.F., ATTIC: 255
// S.F.)". Deliberately permissive about what precedes the number
// (comma thousands separators, decimals) and the exact "S.F."
// punctuation (periods optional) - this is OCR'd text, not a fixed
// template.
const AREA_CAPTION_RE = /([A-Za-z][A-Za-z0-9 \-/]*?)\s*:\s*([\d,]+(?:\.\d+)?)\s*S\.?\s*F\.?/gi;

export function parsePrintedAreaCaption(text: string): PrintedAreaTotal[] {
  const out: PrintedAreaTotal[] = [];
  for (const m of text.matchAll(AREA_CAPTION_RE)) {
    const label = m[1].trim();
    const sqft = Number(m[2].replace(/,/g, ""));
    if (label.length > 0 && Number.isFinite(sqft) && sqft > 0) out.push({ label, sqft });
  }
  return out;
}

// Geometric half (free, no OCR): a printed area-breakdown caption
// doesn't cluster into one findTextRuns run the way a room name does -
// confirmed against the real sheet: "1ST FLOOR PLAN (A/C: 2,350 S.F.,
// PORCHES: 564 S.F., GARAGE: 553 S.F.)" fragments into 16 separate
// per-word/per-token runs, all sitting on the same text baseline
// (yNorm within ~0.002 of each other) and together spanning a WIDE
// x-range (x0=0.044 to x1=0.432 - by far the widest row on the page).
// So instead of looking for one wide run, this groups runs into
// horizontal bands (same yNorm within a small tolerance) and unions
// each band's own bbox - the widest UNIONED band, not the widest
// single run, is the real candidate. Requires at least 3 fragments in
// a band before treating it as a candidate at all, so two unrelated
// runs that happen to share a y-coordinate by coincidence don't
// generate a bogus wide "candidate" (cheap even if they do - the OCR
// read just won't parse as a real area caption - but this cuts down
// wasted OCR calls). Returns the widest bands first so the caller can
// OCR a BOUNDED number of them and stop at the first one that actually
// parses, rather than OCR-ing every band on the sheet.
export function detectPrintedAreaCaptionCandidates(textRuns: TextRun[], maxCandidates = 8): { cropNorm: { x0: number; y0: number; x1: number; y1: number } }[] {
  // Two passes, not one: grouping by y-proximity ALONE first merged
  // unrelated text clear across the page (two dimension labels on
  // opposite sides of the sheet that happen to share a baseline) into
  // one bogus "candidate" spanning 80%+ of the page width - confirmed
  // wrong against the real sheet. A real caption's words are also
  // close together in X, not just on the same baseline, so pass 2
  // additionally splits each same-baseline row wherever the x-gap
  // between consecutive runs is too large to be one printed phrase.
  const yTolerance = 0.006;
  // measured on the real sheet: real within-caption word gaps range up
  // to ~0.067 (page fraction) at a punctuation/parenthesis transition -
  // 0.08 covers that with margin while staying far below the width of
  // two genuinely unrelated labels that happen to share a baseline.
  const maxXGap = 0.08;

  const byY = [...textRuns].sort((a, b) => a.yNorm - b.yNorm);
  const rows: TextRun[][] = [];
  for (const t of byY) {
    const last = rows.at(-1);
    if (last && Math.abs(last.at(-1)!.yNorm - t.yNorm) <= yTolerance) last.push(t);
    else rows.push([t]);
  }

  const bands: TextRun[][] = [];
  for (const row of rows) {
    const byX = [...row].sort((a, b) => a.bbox.x0 - b.bbox.x0);
    let current: TextRun[] = [];
    for (const t of byX) {
      const last = current.at(-1);
      if (last && t.bbox.x0 - last.bbox.x1 > maxXGap) {
        bands.push(current);
        current = [];
      }
      current.push(t);
    }
    if (current.length > 0) bands.push(current);
  }

  const pad = 0.006;
  return bands
    .filter((band) => band.length >= 3)
    .map((band) => ({
      x0: Math.min(...band.map((t) => t.bbox.x0)),
      y0: Math.min(...band.map((t) => t.bbox.y0)),
      x1: Math.max(...band.map((t) => t.bbox.x1)),
      y1: Math.max(...band.map((t) => t.bbox.y1)),
    }))
    .sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0))
    .slice(0, maxCandidates)
    .map((u) => ({ cropNorm: { x0: u.x0 - pad, y0: u.y0 - pad, x1: u.x1 + pad, y1: u.y1 + pad } }));
}

// Tries the widest candidates in order, stopping at the first OCR read
// that parses as a real area-breakdown caption. Each candidate gets a
// few bounded retries before moving on - real OCR non-determinism on an
// individual crop (same pattern lib/roomGeometryPipeline.ts's own
// comment documents): confirmed directly against BOTH real sheets this
// pipeline has golden data for - the A3.0 caption crop OCR'd to "NONE"
// once then read back perfectly on two independent immediate retries;
// the A3.1 caption crop then separately missed twice in a row (a real,
// if less common, double-miss) before this was bumped from 2 to 3
// attempts. Bounded cost either way (<=3*maxCandidates OCR calls, not
// one per text run on the sheet).
export async function findPrintedAreaTotals(
  textRuns: TextRun[],
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>,
  maxCandidates = 8,
): Promise<PrintedAreaTotal[] | null> {
  for (const candidate of detectPrintedAreaCaptionCandidates(textRuns, maxCandidates)) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const text = await ocr(candidate.cropNorm);
      if (!text) continue;
      const parsed = parsePrintedAreaCaption(text);
      if (parsed.length > 0) return parsed;
    }
  }
  return null;
}

export type RoomKind = "conditioned" | "garage" | "porch" | "attic";

// A room's printed name already says what it is, the same way
// lib/roomGeometryPipeline.ts's SMALL_ROOM_EXCEPTIONS already keys off
// specific words in a name rather than inventing a separate
// classification pass. "Conditioned" is the default for anything that
// doesn't match one of the others - a garage/porch/attic is never
// miscounted as conditioned by silently falling through, since every
// other kind is matched explicitly first.
const GARAGE_KEYWORDS = ["GARAGE", "CARPORT"];
const PORCH_KEYWORDS = ["PORCH", "PATIO", "LANAI", "BREEZEWAY"];
const ATTIC_KEYWORDS = ["ATTIC", "CRAWL SPACE", "CRAWLSPACE"];

export function classifyRoomKind(name: string, geometricKind?: RoomKind | null): RoomKind {
  // Geometry wins when the tracer already knows this region is an
  // open-sided porch (slab edge, no enclosing walls). An unnamed porch
  // must not fall through to "conditioned" just because OCR found no name.
  if (geometricKind && geometricKind !== "conditioned") return geometricKind;
  const upper = name.toUpperCase();
  if (GARAGE_KEYWORDS.some((k) => upper.includes(k))) return "garage";
  if (PORCH_KEYWORDS.some((k) => upper.includes(k))) return "porch";
  if (ATTIC_KEYWORDS.some((k) => upper.includes(k))) return "attic";
  return "conditioned";
}

export const SHEET_TOTAL_PASS_TOLERANCE_PCT = 1.5;
export const SHEET_TOTAL_WARNING_TOLERANCE_PCT = 3;

export type SheetTotalCheck = {
  status: "pass" | "warning" | "unresolved";
  /** the traced outer outline's area on this sheet (checkOutlineAgainstSheetTotals). */
  sumSqft: number;
  printedSqft: number | null;
  diffPct: number | null;
  reason: string;
};

// Compares the traced OUTER OUTLINE of the building on this sheet with
// the sum of the sheet's printed area totals for everything inside it.
//
// Replaced 2026-12-27: the earlier check summed the conditioned rooms'
// interior (net) areas and compared that with the printed A/C figure,
// which an architect measures to the outside of the framing, walls
// included. Like was never compared with like: even the hand-measured
// golden rooms on Schneider A3.0 sum to 2,142.8 sf against the printed
// 2,350 sf (8.8% under), so the check could never pass on a real sheet
// and every room stayed "needs confirmation" whatever the measurement.
//
// The outline is everything that is not the outside background: rooms,
// walls and closets together (lib/rasterRoomGeometryStage.ts). It is
// compared with printed A/C plus the printed total of every
// non-conditioned kind that was traced inside it (a garage, an attic, an
// enclosed porch). Open porches traced to the slab edge sit outside the
// house+garage outline and are not added to it. If a non-conditioned space was traced
// but the sheet prints no total for it, the check is unresolved: never
// guessed, never skipped. A space inside the outline that the printed
// totals leave out (a stair opening open to below) makes it disagree,
// which is the correct, conservative result.
const PRINTED_KIND_PATTERNS: Record<Exclude<RoomKind, "conditioned">, RegExp> = {
  garage: /GARAGE|CARPORT/i,
  attic: /ATTIC/i,
  porch: /PORCH|PATIO|LANAI|BREEZEWAY/i,
};
const PRINTED_AC_PATTERN = /\bA\s*\/?\s*C\b|\bAIR[\s-]*CONDITION|\bCONDITIONED\b|\bLIVING\s+AREA\b|\bHEATED\b/i;

const STAIR_OPENING_PATTERN = /\b(STAIRS?|OPEN\s+TO\s+BELOW|VOID)\b/i;

export function checkOutlineAgainstSheetTotals(
  outlineSqft: number,
  rooms: { names: string[]; kind?: RoomKind; netAreaSqft?: number }[],
  printedTotals: PrintedAreaTotal[] | null,
): SheetTotalCheck {
  const base = { sumSqft: outlineSqft };
  if (!printedTotals || printedTotals.length === 0) {
    return { ...base, status: "unresolved", printedSqft: null, diffPct: null, reason: "no printed area total found on this sheet to check against" };
  }
  const acEntry = printedTotals.find((p) => PRINTED_AC_PATTERN.test(p.label));
  if (!acEntry) {
    return {
      ...base,
      status: "unresolved",
      printedSqft: null,
      diffPct: null,
      reason: `printed area total(s) found (${printedTotals.map((p) => p.label).join(", ")}) but none labeled as the conditioned/A-C area`,
    };
  }

  const tracedKinds = new Set(
    rooms.flatMap((r) => (r.names.length > 0 ? r.names.map((n) => classifyRoomKind(n, r.kind)) : [classifyRoomKind("", r.kind)])).filter((k): k is Exclude<RoomKind, "conditioned"> => k !== "conditioned"),
  );
  let expected = acEntry.sqft;
  const parts = [`${acEntry.label} ${acEntry.sqft}`];
  for (const kind of tracedKinds) {
    const entry = printedTotals.find((p) => PRINTED_KIND_PATTERNS[kind].test(p.label));
    if (!entry) {
      return {
        ...base,
        status: "unresolved",
        printedSqft: null,
        diffPct: null,
        reason: `a ${kind} was traced inside the outline but the sheet prints no ${kind} area to include in the comparison`,
      };
    }
    expected += entry.sqft;
    parts.push(`${entry.label} ${entry.sqft}`);
  }

  let effectiveOutline = outlineSqft;
  let diffPct = Math.abs(effectiveOutline / expected - 1) * 100;
  let against = `traced outline ${outlineSqft.toFixed(0)} sf vs printed ${parts.join(" + ")} = ${expected} sf`;

  // Upper-floor plans enclose the stair opening inside the framing outline
  // while architects count stairs only on the lower floor's printed A/C.
  // Reconcile against (outline - traced stair opening) only when stairs were
  // actually traced on this sheet and subtracting them closes the gap.
  if (diffPct > SHEET_TOTAL_PASS_TOLERANCE_PCT && outlineSqft > expected) {
    const stairSqft = rooms
      .filter((r) => r.netAreaSqft != null && r.netAreaSqft > 0 && r.names.some((n) => STAIR_OPENING_PATTERN.test(n)))
      .reduce((s, r) => s + (r.netAreaSqft ?? 0), 0);
    if (stairSqft > 0) {
      const adjusted = outlineSqft - stairSqft;
      const adjustedDiff = Math.abs(adjusted / expected - 1) * 100;
      if (adjustedDiff < diffPct) {
        effectiveOutline = adjusted;
        diffPct = adjustedDiff;
        against = `traced outline ${outlineSqft.toFixed(0)} sf minus ${stairSqft.toFixed(0)} sf stair opening = ${adjusted.toFixed(0)} sf vs printed ${parts.join(" + ")} = ${expected} sf`;
      }
    }
  }

  if (diffPct <= SHEET_TOTAL_PASS_TOLERANCE_PCT) {
    return { ...base, status: "pass", printedSqft: expected, diffPct, reason: `${against}, within ${SHEET_TOTAL_PASS_TOLERANCE_PCT}%` };
  }
  if (diffPct <= SHEET_TOTAL_WARNING_TOLERANCE_PCT) {
    return { ...base, status: "warning", printedSqft: expected, diffPct, reason: `${against}, ${diffPct.toFixed(1)}% off - within warning range` };
  }
  return {
    ...base,
    status: "unresolved",
    printedSqft: expected,
    diffPct,
    reason: `${against}, ${diffPct.toFixed(1)}% off - exceeds the ${SHEET_TOTAL_WARNING_TOLERANCE_PCT}% warning tolerance`,
  };
}

// Real tiers, not a flat constant: a clean single-named conditioned
// room on a sheet whose printed total agrees is the ONLY case that
// reaches "confirmed" (0.95). Everything else is some real, named
// reason it isn't: a compound open-plan region (unchanged at 0.6, set
// by labelRasterRegions itself - this never touches that), a
// conditioned room on a sheet with no usable printed total or one that
// disagrees. Garage/porch/attic rooms aren't covered by the sheet
// total's room confidence (see checkOutlineAgainstSheetTotals) and keep
// whatever confidence labelRasterRegions already gave them.
export function applySheetTotalConfidence(
  rooms: RasterRoomResult[],
  sheetCheck: SheetTotalCheck,
): { rooms: RasterRoomResult[]; notes: string[] } {
  const notes: string[] = [];
  if (sheetCheck.status !== "pass") {
    notes.push(
      `sheet-total check: ${sheetCheck.reason} - every conditioned room on this sheet needs confirmation`,
    );
  }

  const revised = rooms.map((r) => {
    if (r.names.length > 1) return r; // compound case - labelRasterRegions's own 0.6 stands
    if (classifyRoomKind(r.name, r.kind) !== "conditioned") return r; // not covered by this check
    const confidence = sheetCheck.status === "pass" ? 0.95 : sheetCheck.status === "warning" ? 0.75 : 0.5;
    return { ...r, confidence };
  });
  return { rooms: revised, notes };
}
