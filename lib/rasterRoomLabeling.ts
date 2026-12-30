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
import { looksLikeRealRoomName, dedupeByText, DEFAULT_WALL_THICKNESS_FT } from "./roomGeometryPipeline";
import { exactRoomNameForMatch, normalizeRoomNameForMatch } from "./fieldResolutions";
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
  /** geometric kind when the tracer already knows it (open-sided porch).
   *  Absent means classify from the printed name. */
  kind?: "conditioned" | "garage" | "porch" | "attic";
  /** normalized [0,1] label-block anchor per name in `names`, when known,
   *  so open-plan splitters assign each name to the side holding its label. */
  nameAnchors?: { name: string; xNorm: number; yNorm: number }[];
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
    let key = normalizeRoomNameForMatch(item.text);
    // Two different, explicitly named floors are different rooms. Keep
    // them separate when the whole-document pass knows both; formatting
    // variants ("BEDROOM #2" / "Bedroom 2") still collapse together.
    const qualified = (n: string) => {
      const plain = exactRoomNameForMatch(n).replace(/[()[\],]/g, " ").replace(/\s+/g, " ").trim();
      return plain !== normalizeRoomNameForMatch(n);
    };
    const exactKey = exactRoomNameForMatch(item.text);
    if (qualified(item.text)) {
      const knownFloors = new Set(
        wholeDocumentRoomNames
          .filter((n) => normalizeRoomNameForMatch(n) === key && qualified(n))
          .map(exactRoomNameForMatch),
      );
      if (knownFloors.size > 1 && knownFloors.has(exactKey)) {
        key = JSON.stringify([key, exactKey]);
      }
    }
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

// findTextRuns clusters glyph strokes, and one printed label often comes
// out as several clusters (a long word split in two, a two-line
// "MASTER / BATHROOM", a name and its ceiling-height line). OCR-ing each
// cluster's own tight crop then reads word FRAGMENTS - on real Schneider
// A3.0 (2026-12-27): "PANTR" and "TRY" beside "PANTRY", "BATHRO" and
// "ROOM #2" beside "BATHROOM #2", "NEE ACE" for "KNEE SPACE" - and every
// fragment counted as its own room name, so ordinary rooms looked like
// open-plan merges. This joins clusters whose boxes sit within half a
// glyph height of each other into one label block, so each OCR crop
// holds the whole printed label. The gap is relative to glyph size, not
// a page constant, so it holds at any drawing scale. Two different room
// names in one open region are far more than half a glyph apart, so
// they stay separate (and the region is still flagged as a merge).
export function groupRunsIntoLabelBlocks(runs: TextRun[], gapAlongFrac = 0.6, gapAcrossFrac = 0.9): TextRun[] {
  const parent = runs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const glyph = (r: TextRun) => Math.min(r.bbox.x1 - r.bbox.x0, r.bbox.y1 - r.bbox.y0);
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const a = runs[i].bbox;
      const b = runs[j].bbox;
      const h = Math.min(glyph(runs[i]), glyph(runs[j]));
      // along the line: the space between two words; across: line spacing
      // of a two-line label ("MASTER" over "BATHROOM")
      const gapX = gapAlongFrac * h;
      const gapY = gapAcrossFrac * h;
      const overlapX = a.x0 - gapX <= b.x1 && b.x0 - gapX <= a.x1;
      const overlapY = a.y0 - gapY <= b.y1 && b.y0 - gapY <= a.y1;
      if (overlapX && overlapY) parent[find(i)] = find(j);
    }
  }
  const blocks = new Map<number, TextRun[]>();
  runs.forEach((r, i) => {
    const root = find(i);
    if (!blocks.has(root)) blocks.set(root, []);
    blocks.get(root)!.push(r);
  });
  return [...blocks.values()].map((members) => {
    const bbox = {
      x0: Math.min(...members.map((m) => m.bbox.x0)),
      y0: Math.min(...members.map((m) => m.bbox.y0)),
      x1: Math.max(...members.map((m) => m.bbox.x1)),
      y1: Math.max(...members.map((m) => m.bbox.y1)),
    };
    return {
      xNorm: (bbox.x0 + bbox.x1) / 2,
      yNorm: (bbox.y0 + bbox.y1) / 2,
      bbox,
      segCount: members.reduce((s, m) => s + m.segCount, 0),
    };
  });
}

// The OCR crop for one label block. Glyph clusters do not always cover
// every letter of a word (a stroke longer than the glyph-length cutoff is
// left out), so a crop drawn tight around the cluster clipped the first
// or last letters: "LINE" for LINEN, "SHELVE", "MUD RC". Pad by glyph
// height, wider along the line than across it, so the whole word is in
// the crop at any scale. Same normalized-box contract as cropBoxForRun.
export function labelBlockCrop(block: TextRun): { x0: number; y0: number; x1: number; y1: number } {
  const w = block.bbox.x1 - block.bbox.x0;
  const h = block.bbox.y1 - block.bbox.y0;
  const glyph = Math.min(w, h);
  const horizontal = w >= h;
  const along = Math.max(0.002, 1.0 * glyph);
  const across = Math.max(0.002, 0.6 * glyph);
  const padX = horizontal ? along : across;
  const padY = horizontal ? across : along;
  return { x0: block.bbox.x0 - padX, y0: block.bbox.y0 - padY, x1: block.bbox.x1 + padX, y1: block.bbox.y1 + padY };
}

// Backstop for any fragment the grouping above still misses (a crop
// that caught only part of a word): drop a name whose letters are wholly
// contained in another name found in the SAME region ("PANTR" inside
// "PANTRY", "BATH" inside "BATHROOM #2"). Two genuinely different room
// names are never one inside the other ("KITCHEN" vs "DINING ROOM").
export function dropFragmentNames<T extends { text: string }>(items: T[]): T[] {
  const letters = (s: string) => s.toUpperCase().replace(/[^A-Z0-9#]/g, "");
  return items.filter((item, i) => {
    const mine = letters(item.text);
    return !items.some((other, j) => {
      if (j === i) return false;
      const theirs = letters(other.text);
      // strictly longer, or an exact tie broken by position so one copy survives
      return theirs.includes(mine) && (theirs.length > mine.length || j < i);
    });
  });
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
    const insideRuns = textRuns.filter((t) => pointInPolygon(t.xNorm * feetPerNormX, t.yNorm * feetPerNormY, polygon));
    // One OCR crop per whole printed label, not per glyph cluster (see
    // groupRunsIntoLabelBlocks). Grouped only among this region's own
    // runs, so a block never reaches across a wall into the next room.
    const candidates = groupRunsIntoLabelBlocks(insideRuns);
    if (candidates.length === 0) {
      unresolvedNotes.push(`region ${region.label} (${sqft.toFixed(1)} sf) has no text label inside its outline - needs a human name`);
      noteForLabel.add(region.label);
      continue;
    }

    const readOnce = async () => {
      const read = await Promise.all(
        candidates.map(async (c) => ({ text: await ocr(labelBlockCrop(c)), xNorm: c.xNorm, yNorm: c.yNorm })),
      );
      return dropFragmentNames(
        dedupeByText(
          read
            .filter((r) => r.text.length > 0 && looksLikeRealRoomName(r.text))
            .map((r) => ({ text: extractRoomNameLine(r.text), xNorm: r.xNorm, yNorm: r.yNorm }))
            // a block can hold a name plus a fixture note on its own line;
            // the note alone ("KNEE SPACE") is not a second room name
            .filter((r) => looksLikeRealRoomName(r.text)),
        ),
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
    const nameAnchors = validLabels.map((l) => ({ name: l.text, xNorm: l.xNorm, yNorm: l.yNorm }));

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
      nameAnchors,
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
