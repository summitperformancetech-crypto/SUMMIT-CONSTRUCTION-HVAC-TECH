// Takeoff-pipeline v2, Stages 3-6 (REFERENCE-DOCS/summit-takeoff-pipeline-
// claude-code-prompt.md): orchestrates lib/pdfRoomGeometry.ts's already-
// validated wall/polygon primitives (classifyWallSegments/isolateStructure
// for line classification, buildBarrierGrid/discoverRooms for the wall
// graph and room polygons, splitRegionByLabels for an open-plan merge) on
// a floor-plan sheet whose scale Stage 2 has already CONFIRMED (converting
// normalized page coordinates to real feet needs a real ratio - this
// module never runs on a sheet without one), and resolves each
// discovered room's label via an injected OCR callback rather than
// importing the Anthropic client directly (matching
// lib/pdfRoomGeometry.ts's own "must not import" rule for the same
// reason - app/api/drawings/extract/route.ts supplies the real
// ocrCropText implementation).
//
// Pure except for the injected `ocr` callback - everything else here is
// plain geometry, unit-testable without mocking any network call.
import {
  discoverRooms,
  splitRegionByLabels,
  type ParsedPage,
  type TextRun,
} from "./pdfRoomGeometry";

// Diagnosed against a real drawing set (Schneider, benchmarked in
// docs/extraction-benchmark-results.md): an earlier version of this file
// filtered textRuns by height before label attachment, on the theory
// that findTextRuns's own glyph-clustering was merging a room's name
// with nearby dimension strings into one oversized run. A second real
// benchmark run after that fix proved it wrong - the garbling was
// identical. The actual cause was below, at the two OCR call sites: the
// crop box sent to the vision OCR was `run.bbox` padded by a FIXED 0.02
// (normalized page fraction) margin on every side, regardless of the
// run's own size. A correctly-clustered, correctly-sized single-line
// label run is tiny relative to a full sheet (its own bbox height is a
// fraction of a percent of the page) - padding it by a flat 2% of the
// page on every side doesn't "give OCR a little margin," it expands a
// one-line label into a crop several times its own size, which on a
// dense architectural sheet reliably swallows whatever dimension
// string, ceiling-height callout, or detail tag happens to sit within
// that same 2%-of-page radius. Fixed by making the pad proportional to
// the run's own bbox (cropBoxForRun below) so a small label gets a
// small, scale-appropriate margin instead of a page-sized one.
export function cropBoxForRun(
  run: TextRun,
  padFrac = 0.3,
  minPad = 0.002,
): { x0: number; y0: number; x1: number; y1: number } {
  const padX = Math.max(minPad, (run.bbox.x1 - run.bbox.x0) * padFrac);
  const padY = Math.max(minPad, (run.bbox.y1 - run.bbox.y0) * padFrac);
  return {
    x0: run.bbox.x0 - padX,
    y0: run.bbox.y0 - padY,
    x1: run.bbox.x1 + padX,
    y1: run.bbox.y1 + padY,
  };
}

// Second, separate real-sheet defect (same Schneider benchmark, found
// after the crop-padding fix above already made individual label TEXT
// clean): the room *count* was still wildly inflated - 92 reported
// "rooms" on a sheet with ~18 real ones. Confirmed with a geometry-only
// diagnostic (no OCR): discoverRooms's own flood fill finds 27 raw
// regions on this sheet - already close to correct - but
// region.labelRuns (pdfRoomGeometry.ts) attaches EVERY nearby text run
// with no filtering, so one open region sitting near 10 dimension
// strings/ceiling-height callouts/sheet-detail tags ("6A/A8.0") gets
// treated as 10 candidate room names and split into 10 bogus sub-rooms
// below; summed across the sheet, 27 real regions inflate to 92.
//
// FIRST attempted fix (REMOVED - confirmed wrong on real data, not a
// guess): a per-region filter comparing each candidate's geometry
// (width*segCount) to the region's own largest candidate, on the theory
// that a dimension string is reliably smaller than a room name even
// where height alone isn't. A real end-to-end run exposed the real
// flaw: this scores by raw text LENGTH, which also favors a long room
// name over a legitimately real but SHORTER one in the same open
// region - "MASTER BEDROOM" outscored a nearby real "KITCHEN"/"BACK
// PORCH" label and they were discarded before OCR ever ran, silently
// merging three real rooms into one 478 sqft "Master Bedroom" (true
// size ~300 sqft) instead of flagging the region for a split. No
// PRE-OCR geometric proxy can reliably tell "a short real room name"
// from "a dimension string" apart - both are short - so this fix
// removed that whole pre-OCR filtering step rather than keep guessing
// at a geometric threshold.
//
// Fixed instead by filtering AFTER OCR, on the actual text (reliable,
// not a proxy): OCR every raw candidate in a region, then drop results
// that are a sheet-detail reference tag ("6A/A8.0") or contain no
// letters at all (a pure dimension/measurement string - a real room
// name always has a real word in it, "Bedroom #2" and "2-Car Garage"
// included). More OCR calls per region than the removed geometric
// filter made, but correctness comes first - an extra legitimately-
// flagged split costs a human one confirmation click; a silent wrong
// merge of two real rooms costs a wrong Manual D load calculation.
// Universal AIA/construction-drafting abbreviations AND fixture-note
// words (not project-specific data - the same closed set appears on any
// US residential sheet) that are real words/phrases by the >=3-letter
// test below but are never themselves a room name when they're a
// candidate's entire text - "CLG" (ceiling) was observed passing a
// naive "has a real word" check and getting treated as its own extra
// room on the real Schneider sheet (a crop that caught only a ceiling-
// height callout, no name, next to a real room). "HDR"/"LINEN"/
// "SHLVS"/"SHELVES"/"KNEE"+"SPACE" are the FIX-ROOM-TAKEOFF build
// order's own explicit list of fixture/door-header callouts that read
// as real words but are never a room's own name on either real sheet
// (confirmed: no "Linen"/"Shelves"/etc. room exists in either sheet's
// hand-measured golden data - every occurrence is a built-in shelf or
// door-header callout sitting inside some OTHER named room). "KNEE" and
// "SPACE" are listed as separate words, not the phrase "KNEE SPACE", so
// this still only rejects when EVERY word in the candidate is in this
// set - a hypothetical "Crawl Space" would still pass, since "Crawl"
// isn't in it.
const DRAFTING_ABBREVIATIONS = new Set([
  "CLG", "DRY", "REF", "DW", "TYP", "EQ", "DN", "MIN", "MAX", "ABV", "BLW", "FP", "WASH", "CL",
  "HDR", "LINEN", "SHLVS", "SHELVES", "KNEE", "SPACE",
]);

export function looksLikeRealRoomName(text: string): boolean {
  const t = text.trim();
  if (t.length < 3) return false;
  // sheet-detail reference tag: starts with a number (optional letter),
  // a slash, then another sheet reference - e.g. "6A/A8.0", "1/A8.0".
  if (/^\d+[A-Za-z]?\s*\/\s*[A-Za-z]?\d/.test(t)) return false;
  // Real test: at least one token of 3+ consecutive letters that isn't
  // itself a bare drafting abbreviation or fixture-note word. A single
  // letter ("N", "A", "D" - grid/compass references) or a short
  // symbol+letter mix ("C.O.", "FP") never qualifies, and neither does a
  // bare "LINEN" or "KNEE SPACE" - but "LINEN CLOSET" does ("CLOSET"
  // isn't in the set), same as "UTILITY", "BEDROOM", "CUSTOM FISH TANK",
  // whether they're the whole candidate or merged with a ceiling-
  // height/tag suffix the way a correctly-clustered compound label
  // already is.
  const words = t.match(/[A-Za-z]{3,}/g) ?? [];
  return words.some((w) => !DRAFTING_ABBREVIATIONS.has(w.toUpperCase()));
}

// Multiple raw candidates near the same physical printed text can all
// independently OCR to the identical string (their padded crops
// overlap enough to each read the whole label, not just their own
// fragment) - without this, the real text printed once ("2-CAR
// GARAGE") was being counted as 3-4 separate "labels" and the region
// Voronoi-split into that many slivers of the same room. Collapse by
// normalized text before deciding how many real names a region has.
export function dedupeByText<T extends { text: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = item.text.trim().toUpperCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export type GeometryRoomResult = {
  /** the label exactly as OCR'd - Stage 6's verbatim requirement. */
  name: string;
  /** closed ring, real feet (page-relative origin, not geo-referenced). */
  polygonFt: [number, number][];
  netAreaSqft: number;
  grossAreaSqft: number;
  perimeterFt: number;
  pinNorm: [number, number];
  /** 1 = a clean, unambiguous room. >1 = this room came out of a
   *  compound/open-plan region Stage 6 flags as a possible merge - the
   *  ORIGINAL region's label count, not this one room's (every sub-room
   *  split from the same region carries the same flag). */
  sourceRegionLabelCount: number;
  confidence: number;
};

export type WallSegmentResult = {
  startXNorm: number;
  startYNorm: number;
  endXNorm: number;
  endYNorm: number;
  startXFt: number;
  startYFt: number;
  endXFt: number;
  endYFt: number;
  /** inches, when a parallel partner face was found to measure against;
   *  null otherwise - never guessed. */
  thicknessIn: number | null;
  wallType: "exterior" | "interior" | "unknown";
  orientationDeg: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
};

export type RoomGeometryStageResult = {
  rooms: GeometryRoomResult[];
  wallSegments: WallSegmentResult[];
  /** human-readable notes for cases Stage 6 says must be UNRESOLVED (no
   *  label found on a real room-shaped region; a compound region split
   *  and flagged as a possible merge) - the caller surfaces these the
   *  same way every other unresolved reason in this app is surfaced. */
  unresolvedNotes: string[];
};

// Exported (not just used internally) so these can be unit-tested in
// isolation, independent of the end-to-end regression fixture in
// roomGeometryPipeline.test.mts - see lib/__tests__/roomGeometryMath.test.mts.
export function polygonAreaFt(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  }
  return Math.abs(a) / 2;
}

export function perimeterFt(poly: [number, number][]): number {
  let p = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    p += Math.hypot(poly[i][0] - poly[j][0], poly[i][1] - poly[j][1]);
  }
  return p;
}

export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Standard 2x4 wall w/ sheathing + half-inch drywall both faces, feet.
// Used only as the gross-area approximation's half-thickness term when
// no measured double-line partner thickness applies to a given room's
// specific boundary (see runRoomGeometryStage's own comment) - a
// documented approximation, never presented as a measurement. Exported
// so lib/rasterRoomLabeling.ts's gross-area approximation uses the same
// convention instead of a second, independently-chosen constant.
export const DEFAULT_WALL_THICKNESS_FT = 0.42;

type Axis = "h" | "v";
type Run = { axis: Axis; pos: number; lo: number; hi: number };

function segmentToRun(s: { x1: number; y1: number; x2: number; y2: number }): Run | null {
  const dx = Math.abs(s.x2 - s.x1);
  const dy = Math.abs(s.y2 - s.y1);
  const tol = 0.0016;
  if (dy <= tol && dx > dy) return { axis: "h", pos: (s.y1 + s.y2) / 2, lo: Math.min(s.x1, s.x2), hi: Math.max(s.x1, s.x2) };
  if (dx <= tol && dy >= dx) return { axis: "v", pos: (s.x1 + s.x2) / 2, lo: Math.min(s.y1, s.y2), hi: Math.max(s.y1, s.y2) };
  return null;
}

// A Voronoi split of a genuinely compound region can produce a cell so
// small it's an artifact of the split grid (a sliver along the seam
// between two real labels), not a real distinct room - these were
// showing up as separate 0-5 sqft "rooms" on the real Schneider sheet.
// A name that itself says the room is meant to be small (a closet, a
// water closet, a linen nook) is kept regardless of size; everything
// else below the threshold gets folded into its largest sibling from
// the SAME split (area added, name/shape kept) instead of listed on
// its own - approximate (the sibling's polygon shape isn't re-unioned
// with the sliver's), but a bounded, flagged approximation is better
// than reporting a 0.1 sqft "room."
const SMALL_ROOM_EXCEPTIONS = ["CLOSET", "WC", "LINEN", "NOOK", "PANTRY"];
export function foldTinySlivers(subRooms: GeometryRoomResult[], minRealRoomSqft = 15): GeometryRoomResult[] {
  if (subRooms.length <= 1) return subRooms;
  const isExpectedSmall = (name: string) => SMALL_ROOM_EXCEPTIONS.some((kw) => name.toUpperCase().includes(kw));
  const kept = subRooms.filter((r) => r.netAreaSqft >= minRealRoomSqft || isExpectedSmall(r.name));
  const slivers = subRooms.filter((r) => r.netAreaSqft < minRealRoomSqft && !isExpectedSmall(r.name));
  if (kept.length === 0) return subRooms; // every sub-room is tiny - nothing bigger to fold into, keep as-is
  for (const sliver of slivers) {
    const biggest = kept.reduce((a, b) => (b.netAreaSqft > a.netAreaSqft ? b : a));
    biggest.netAreaSqft += sliver.netAreaSqft;
    biggest.grossAreaSqft += sliver.grossAreaSqft;
  }
  return kept;
}

export async function runRoomGeometryStage(params: {
  parsed: ParsedPage;
  textRuns: TextRun[];
  /** Stage 2's confirmed sheet_scale_calibrations.agreed_ratio - feet
   *  per PDF page point. Required; this module has no "estimate a
   *  scale" fallback (that's exactly the single-pass vision estimate
   *  this whole rebuild replaces). */
  agreedRatioFeetPerPoint: number;
  /** renders+reads one cropped page region (normalized bbox, already
   *  padded by the caller's own convention) - app/api/drawings/extract/
   *  route.ts's ocrCropText. Returns "" for an unreadable/blank crop,
   *  never throws (same contract ocrCropText already has). */
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
}): Promise<RoomGeometryStageResult> {
  const { parsed, textRuns, agreedRatioFeetPerPoint, ocr } = params;
  const feetPerNormX = agreedRatioFeetPerPoint * parsed.widthPt;
  const feetPerNormY = agreedRatioFeetPerPoint * parsed.heightPt;
  const toFt = ([x, y]: [number, number]): [number, number] => [x * feetPerNormX, y * feetPerNormY];

  const discovered = discoverRooms(parsed, textRuns, { cellPx: 2, wallDilateCells: 2, seedGrid: 90 });

  const rooms: GeometryRoomResult[] = [];
  const unresolvedNotes: string[] = [];

  for (const region of discovered.regions) {
    const polyFt = region.polygon.map(toFt);
    const net = polygonAreaFt(polyFt);
    const perim = perimeterFt(polyFt);
    // Gross-area approximation (see rooms.gross_area_sqft's migration
    // comment): net + half the standard wall thickness around the
    // perimeter. A true outer-face-to-outer-face figure would offset
    // this room's own polygon outward by each bounding wall's actually-
    // measured thickness (a real per-wall spatial join, not built in
    // this pass - flagged, not silently treated as exact) - net_area_sqft
    // above is the real, precisely-measured figure; this is explicitly
    // an approximation layered on top of it.
    const grossApprox = net + perim * (DEFAULT_WALL_THICKNESS_FT / 2);

    if (region.labelRuns.length === 0) {
      unresolvedNotes.push(
        `room polygon at (${region.pin[0].toFixed(3)}, ${region.pin[1].toFixed(3)}) has no legible label - a human must assign a name (Stage 6: a polygon with zero labels is UNRESOLVED, not silently skipped)`,
      );
      continue;
    }

    // OCR every raw candidate in this region (see looksLikeRealRoomName's
    // comment above for why this no longer pre-filters by geometry
    // before OCR), then keep only results that both read something and
    // look like an actual room name, not dimension/tag noise.
    const ocrResults = await Promise.all(
      region.labelRuns.map(async (run, i) => ({
        key: `label-${i}`,
        text: await ocr(cropBoxForRun(run)),
        xNorm: run.xNorm,
        yNorm: run.yNorm,
      })),
    );
    let validLabels = dedupeByText(ocrResults.filter((r) => r.text.length > 0 && looksLikeRealRoomName(r.text)));
    if (validLabels.length === 0) {
      // Zero valid labels out of N candidates is the signature of real
      // OCR non-determinism on an individual crop, not a geometry
      // failure, for exactly the regions where it matters most: this
      // was observed concretely on the real Schneider sheet's biggest
      // open-concept region (3.5% of the page, 21 candidates) - its
      // polygon is correctly found every run, but an unlucky run where
      // every one of its room-name candidates happens to misread drops
      // the ENTIRE region (however large) with nothing shown, which
      // looks exactly like a missing polygon even though the geometry
      // was never the problem. One retry pass gives non-determinism a
      // second independent chance before giving up - bounded (exactly
      // once, only when the first pass found nothing at all).
      const retryResults = await Promise.all(
        region.labelRuns.map(async (run, i) => ({
          key: `label-${i}`,
          text: await ocr(cropBoxForRun(run)),
          xNorm: run.xNorm,
          yNorm: run.yNorm,
        })),
      );
      validLabels = dedupeByText(retryResults.filter((r) => r.text.length > 0 && looksLikeRealRoomName(r.text)));
    }
    if (validLabels.length === 0) {
      unresolvedNotes.push(
        `room polygon at (${region.pin[0].toFixed(3)}, ${region.pin[1].toFixed(3)}) has ${region.labelRuns.length} label run(s) but none OCR'd to a real room name on 2 attempts - needs a human name`,
      );
      continue;
    }

    if (validLabels.length === 1) {
      rooms.push({
        name: validLabels[0].text,
        polygonFt: polyFt,
        netAreaSqft: net,
        grossAreaSqft: grossApprox,
        perimeterFt: perim,
        pinNorm: region.pin,
        sourceRegionLabelCount: 1,
        confidence: 0.9,
      });
      continue;
    }

    // Stage 6: "If a polygon contains two or more room-name labels, mark
    // it UNRESOLVED as a possible merge." Still split it into real
    // sub-rooms (the existing, already-proven splitRegionByLabels), but
    // every sub-room keeps the original region's label count so the
    // caller can flag all of them, not silently trust the split.
    const split = splitRegionByLabels(
      discovered.grid,
      region.pin,
      validLabels.map((l) => ({ key: l.key, xNorm: l.xNorm, yNorm: l.yNorm })),
    );
    const subRooms: GeometryRoomResult[] = [];
    for (const label of validLabels) {
      const sub = split.get(label.key);
      if (!sub) continue;
      const subPolyFt = sub.polygon.map(toFt);
      const subNet = polygonAreaFt(subPolyFt);
      const subPerim = perimeterFt(subPolyFt);
      subRooms.push({
        name: label.text,
        polygonFt: subPolyFt,
        netAreaSqft: subNet,
        grossAreaSqft: subNet + subPerim * (DEFAULT_WALL_THICKNESS_FT / 2),
        perimeterFt: subPerim,
        pinNorm: sub.pin,
        sourceRegionLabelCount: validLabels.length,
        confidence: 0.7,
      });
    }
    rooms.push(...foldTinySlivers(subRooms));
    unresolvedNotes.push(
      `compound open-plan region split into ${validLabels.length} rooms (${validLabels.map((l) => l.text).join(", ")}) - flagged as a possible merge per Stage 6, confirm the split is correct`,
    );
  }

  // Stage 4: wall_type (exterior/interior) via room adjacency - a wall
  // bordering 2 distinct discovered rooms (one on each side) is
  // interior; bordering <=1 is exterior. Conservative default toward
  // "exterior" whenever adjacency can't prove otherwise (a wall whose
  // far side didn't resolve to its own clean room - e.g. it borders a
  // rejected/leaked region - is treated the same as a real exterior
  // wall, never silently assumed interior).
  const wallRuns = discovered.structure.wallSegments.map((s) => ({ seg: s, run: segmentToRun(s) }));
  const wallSegments: WallSegmentResult[] = discovered.structure.wallSegments.map((seg, idx) => {
    const midX = (seg.x1 + seg.x2) / 2;
    const midY = (seg.y1 + seg.y2) / 2;
    const dx = seg.x2 - seg.x1;
    const dy = seg.y2 - seg.y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    // Try increasing probe distances rather than one fixed offset: the
    // probe has to clear both this wall's own double-line thickness and
    // buildBarrierGrid's dilation inset (which shrinks a room's flooded
    // boundary inward from the wall's drawn centerline) before it lands
    // inside a real room - but a too-large offset would overshoot a
    // genuinely small room (a closet) onto its far side. Smallest-first
    // avoids hardcoding one constant that can't be right for every wall
    // thickness and room size at once.
    const probeOffsets = [0.006, 0.012, 0.02, 0.035];
    const sideHasRoom = (sign: 1 | -1): boolean =>
      probeOffsets.some((off) =>
        discovered.regions.some((r) => pointInPolygon(midX + sign * nx * off, midY + sign * ny * off, r.polygon)),
      );
    const sideA = sideHasRoom(1);
    const sideB = sideHasRoom(-1);
    const wallType: WallSegmentResult["wallType"] = sideA && sideB ? "interior" : "exterior";

    // Thickness: find the nearest PARALLEL partner run a plausible
    // wall-thickness away with substantial overlap (mirrors
    // isolateStructure's own doubleLineWalls pairing test) and measure
    // the real separation - null when no such partner is found rather
    // than guessing a thickness.
    const myRun = wallRuns[idx].run;
    let thicknessIn: number | null = null;
    if (myRun) {
      const pageAxisPt = myRun.axis === "h" ? parsed.heightPt : parsed.widthPt;
      let bestSep = Infinity;
      for (let j = 0; j < wallRuns.length; j++) {
        if (j === idx) continue;
        const other = wallRuns[j].run;
        if (!other || other.axis !== myRun.axis) continue;
        const sep = Math.abs(other.pos - myRun.pos);
        if (sep < 0.0016 || sep > 0.012) continue;
        const ov = Math.min(myRun.hi, other.hi) - Math.max(myRun.lo, other.lo);
        if (ov < 0.5 * Math.min(myRun.hi - myRun.lo, other.hi - other.lo)) continue;
        if (sep < bestSep) bestSep = sep;
      }
      if (bestSep < Infinity) {
        thicknessIn = bestSep * pageAxisPt * agreedRatioFeetPerPoint * 12;
      }
    }

    return {
      startXNorm: seg.x1,
      startYNorm: seg.y1,
      endXNorm: seg.x2,
      endYNorm: seg.y2,
      startXFt: toFt([seg.x1, seg.y1])[0],
      startYFt: toFt([seg.x1, seg.y1])[1],
      endXFt: toFt([seg.x2, seg.y2])[0],
      endYFt: toFt([seg.x2, seg.y2])[1],
      thicknessIn,
      wallType,
      orientationDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
      bbox: { x0: Math.min(seg.x1, seg.x2), y0: Math.min(seg.y1, seg.y2), x1: Math.max(seg.x1, seg.x2), y1: Math.max(seg.y1, seg.y2) },
    };
  });

  return { rooms, wallSegments, unresolvedNotes };
}
