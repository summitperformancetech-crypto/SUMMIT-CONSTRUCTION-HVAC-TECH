// Build-order step 6 (names) of the 2026-12-27 FIX-ROOM-TAKEOFF
// workstream: matches each traced raster region (lib/rasterRoomGeometry.ts)
// to its printed room name(s) via OCR, reusing the vector pipeline's
// already-proven text classification (looksLikeRealRoomName,
// dedupeByText, cropBoxForRun, the bounded exactly-once OCR retry -
// lib/roomGeometryPipeline.ts) rather than reimplementing it.
//
// Deliberately DIFFERENT from the vector pipeline's compound-region
// handling: when one region holds >=2 real room-name labels (an
// open-plan "Kitchen + Dining Room" with no wall between them), this
// keeps it as ONE room entry with BOTH names and the full combined
// area - never splits it by nearest label (the vector pipeline's
// splitRegionByLabels does split, via a Voronoi partition - that's
// exactly what golden-rooms.json's own hand-measurement note for the
// real Schneider sheet says NOT to do: "Kitchen+Dining split at rear
// wall line, do not split by nearest label"). The build order makes
// this explicit project-wide, not just for this one sheet.
//
// Pure except for the injected `ocr` callback, same contract as
// runRoomGeometryStage's own `ocr` param.
import { looksLikeRealRoomName, dedupeByText, cropBoxForRun, DEFAULT_WALL_THICKNESS_FT } from "./roomGeometryPipeline";
import { normalizeRoomNameForMatch } from "./fieldResolutions";
import type { TextRun } from "./pdfRoomGeometry";
import { flagUnmatchedRegions, MIN_ROOM_SQFT, type TracedRegion, type PolyPoint } from "./rasterRoomGeometry";

// A single OCR'd crop often reads back several unrelated printed lines
// at once - not a bug to filter out beforehand (step 6's own "group
// name+ceiling-height as one OCR'd crop" expects exactly this), but a
// real sheet-tag/dimension/ceiling-height line sitting in the SAME crop
// as the real name (confirmed against the real Schneider sheet: a
// Living Room crop read back as "7/AB0\n6'-0\"\nLIVING ROOM\n12'-0\"
// CLG." - a sheet-detail tag, a stray dimension, the real name, and the
// ceiling height, all in one response). looksLikeRealRoomName already
// accepts the whole blob (it has a real word somewhere), but using the
// raw blob AS the room name would be wrong. This re-applies the same
// per-line test to isolate just the real name line(s) - joined with a
// space if more than one passes (a name that word-wrapped across two
// lines, e.g. "UTILITY\nROOM" -> "UTILITY ROOM" - two truly DIFFERENT
// room names are never this close: each is its own separate
// findTextRuns cluster/candidate to begin with, not two lines of one
// OCR response, which is how this module's compound-region case above
// is reached instead). Falls back to the whole text (newlines replaced
// with spaces) only if, oddly, no individual line passes despite the
// whole blob passing - a safety net, not the expected path.
export function extractRoomNameLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const real = lines.filter((l) => looksLikeRealRoomName(l));
  if (real.length > 0) return real.join(" ");
  return lines.join(" ");
}

export type RasterRoomResult = {
  /** every real name found in this region, OCR'd verbatim - length 1
   *  for an ordinary room, >1 only for the open-plan "keep as one
   *  region" case above. */
  names: string[];
  /** names.join(" + ") - convenient for a caller that just wants a
   *  single display string / extraction.rooms[].name value. */
  name: string;
  polygonFt: [number, number][];
  netAreaSqft: number;
  /** net + half the standard wall thickness around the perimeter - the
   *  same documented approximation runRoomGeometryStage's own gross
   *  area uses (DEFAULT_WALL_THICKNESS_FT), not a true outer-face
   *  measurement (this module has no per-wall thickness data). */
  grossAreaSqft: number;
  perimeterFt: number;
  pinNorm: [number, number];
  sourceRegionLabel: number;
  confidence: number;
};

export type RasterLabelingResult = {
  rooms: RasterRoomResult[];
  unresolvedNotes: string[];
};

function pointInPolygon(x: number, y: number, poly: PolyPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function shoelaceAreaFt(poly: PolyPoint[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function perimeterFtOf(poly: PolyPoint[]): number {
  let p = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    p += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return p;
}

// Collapses OCR-noise variants of the SAME intended room name (e.g.
// "BEDROOM #2" vs "Bedroom 2" - different enough that dedupeByText's
// exact-text check doesn't catch them, but the same room by
// normalizeRoomNameForMatch) into one entry before this module decides
// whether a region is a genuine multi-name open-plan case. Per step 6's
// "prefer exact match to whole-document vision pass's names": when a
// group of same-normalized-key variants includes one that matches a
// name the whole-sheet vision pass already extracted, that one wins;
// otherwise the first one found is kept (arbitrary but deterministic).
// Genuinely different rooms ("Kitchen" vs "Dining Room") normalize to
// different keys and are never touched by this.
function preferExactWholeDocumentMatch<T extends { text: string }>(items: T[], wholeDocumentRoomNames: string[]): T[] {
  const knownExact = new Set(wholeDocumentRoomNames.map((n) => n.trim().toLowerCase()));
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = normalizeRoomNameForMatch(item.text);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const out: T[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(group[0]);
      continue;
    }
    const exact = group.find((g) => knownExact.has(g.text.trim().toLowerCase()));
    out.push(exact ?? group[0]);
  }
  return out;
}

export async function labelRasterRegions(params: {
  regions: TracedRegion[];
  outsideLabel: number;
  /** region.label -> its simplified/snapped polygon, already converted
   *  to real FEET by the caller (this module does no geometry of its
   *  own beyond point-in-polygon/area/perimeter on what it's given). */
  polygonsFt: Map<number, PolyPoint[]>;
  pxPerFt: number;
  /** rendered page size in PIXELS, matching the raster pipeline's own
   *  grid (lib/floorPlanRender.ts's 96 DPI convention) - used only to
   *  convert textRuns' normalized [0,1] page coordinates into the same
   *  feet space as polygonsFt. */
  pageWidthPx: number;
  pageHeightPx: number;
  textRuns: TextRun[];
  /** renders+reads one cropped page region (normalized bbox) - same
   *  contract as runRoomGeometryStage's own `ocr` param. */
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  /** the whole-document vision pass's own room names
   *  (extraction.rooms[].name) - see preferExactWholeDocumentMatch. */
  wholeDocumentRoomNames?: string[];
}): Promise<RasterLabelingResult> {
  const { regions, outsideLabel, polygonsFt, pxPerFt, pageWidthPx, pageHeightPx, textRuns, ocr, wholeDocumentRoomNames = [] } = params;
  const feetPerNormX = pageWidthPx / pxPerFt;
  const feetPerNormY = pageHeightPx / pxPerFt;

  const rooms: RasterRoomResult[] = [];
  const unresolvedNotes: string[] = [];
  const matchedLabels = new Set<number>();
  const noteForLabel = new Set<number>();

  for (const region of regions) {
    if (region.label === outsideLabel) continue;
    const sqft = region.pixelCount / pxPerFt / pxPerFt;
    if (sqft < MIN_ROOM_SQFT) continue; // digitization noise, not a room - not flagged either

    const polygon = polygonsFt.get(region.label);
    if (!polygon) {
      unresolvedNotes.push(`region ${region.label} (${sqft.toFixed(1)} sf) has no traced polygon - needs investigation`);
      noteForLabel.add(region.label);
      continue;
    }

    // step 6: "label center must be inside outline."
    const candidates = textRuns.filter((t) => pointInPolygon(t.xNorm * feetPerNormX, t.yNorm * feetPerNormY, polygon));
    if (candidates.length === 0) {
      unresolvedNotes.push(`region ${region.label} (${sqft.toFixed(1)} sf) has no text label inside its outline - needs a human name`);
      noteForLabel.add(region.label);
      continue;
    }

    const readOnce = async () => {
      const read = await Promise.all(candidates.map(async (c) => ({ text: await ocr(cropBoxForRun(c)) })));
      return dedupeByText(
        read
          .filter((r) => r.text.length > 0 && looksLikeRealRoomName(r.text))
          .map((r) => ({ text: extractRoomNameLine(r.text) })),
      );
    };

    // Real OCR non-determinism on one unlucky pass is not a geometry
    // failure - same bounded, exactly-once retry as the vector pipeline
    // (roomGeometryPipeline.ts's own comment has the real-sheet case
    // this was diagnosed against).
    let validLabels = await readOnce();
    if (validLabels.length === 0) validLabels = await readOnce();
    if (validLabels.length === 0) {
      unresolvedNotes.push(
        `region ${region.label} (${sqft.toFixed(1)} sf) has ${candidates.length} label candidate(s) but none OCR'd to a real room name on 2 attempts - needs a human name`,
      );
      noteForLabel.add(region.label);
      continue;
    }

    validLabels = preferExactWholeDocumentMatch(validLabels, wholeDocumentRoomNames);
    matchedLabels.add(region.label);
    const net = shoelaceAreaFt(polygon);
    const perim = perimeterFtOf(polygon);
    const pin: [number, number] = [polygon[0].x / feetPerNormX, polygon[0].y / feetPerNormY];
    const names = validLabels.map((l) => l.text);

    rooms.push({
      names,
      name: names.join(" + "),
      polygonFt: polygon.map((p) => [p.x, p.y]),
      netAreaSqft: net,
      grossAreaSqft: net + perim * (DEFAULT_WALL_THICKNESS_FT / 2),
      perimeterFt: perim,
      pinNorm: pin,
      sourceRegionLabel: region.label,
      confidence: names.length === 1 ? 0.9 : 0.6,
    });
    if (names.length > 1) {
      unresolvedNotes.push(
        `region ${region.label} (${sqft.toFixed(1)} sf) holds ${names.length} real room names (${names.join(", ")}) with no wall between them - kept as one region with the combined area; a human must place the split`,
      );
    }
  }

  // anything real-room-sized that the loop above never even reached
  // (shouldn't happen given the loop walks every region, but this is
  // the same "don't drop silently" backstop flagUnmatchedRegions exists
  // for, kept independent of this loop's own bookkeeping).
  for (const r of flagUnmatchedRegions(regions, outsideLabel, matchedLabels, pxPerFt)) {
    if (noteForLabel.has(r.label)) continue;
    unresolvedNotes.push(`region ${r.label} (${(r.pixelCount / pxPerFt / pxPerFt).toFixed(1)} sf) was never matched to a name - needs a human name`);
  }

  return { rooms, unresolvedNotes };
}
