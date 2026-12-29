// True-vector room geometry as the primary takeoff path (Summit Takeoff
// Output Standard Rule 1: trace the drafter's lines, never paint).
// lib/vectorWallGeometry.ts already splits a hall from a stair at the
// flight's own tread evidence and encloses rooms from wall fill rings.
// This stage adds open-sided porch tracing to the slab edge, names the
// regions with the same OCR labeling the raster path uses, and runs the
// sheet-total check. Returns null when the sheet has no wall-fill color,
// so the caller can fall back to raster then to line-pair geometry.
import { findTextRuns } from "./pdfRoomGeometry";
import { parsePlanVectors, type PlanText } from "./planVectors";
import { labelRasterRegions, type RasterLabelingResult, type RasterRoomResult } from "./rasterRoomLabeling";
import { findPrintedAreaTotals, checkOutlineAgainstSheetTotals, applySheetTotalConfidence } from "./sheetTotalCheck";
import { MIN_ROOM_SQFT, type TracedRegion, type PolyPoint } from "./rasterRoomGeometry";
import {
  parseWallGeometry,
  traceVectorRooms,
  traceOpenPorches,
  clipParsedWallGeometry,
  toFeet,
  type Opening,
  type ParsedWallGeometry,
  type Ring,
} from "./vectorWallGeometry";

export type TracedSheetRegion = {
  polygonFt: [number, number][];
  areaSqft: number;
  kind?: "porch";
};

export type VectorSheetGeometry = RasterLabelingResult & {
  porchCount: number;
  outlineSqft: number;
  feetPerPoint?: number;
  parsed?: ParsedWallGeometry;
  openings?: Opening[];
  wallPieces?: { x0: number; y0: number; x1: number; y1: number }[];
  shellRingsFt?: [number, number][][];
  /** every region the porch step kept, including unlabeled ones. */
  tracedRegions?: TracedSheetRegion[];
  /** exact vector/annotation text items read from the PDF page. */
  planTexts?: PlanText[];
};

const FIXTURE_NICHE = /\b(FISH TANK|FIREPLACE|CHASE|NICHE|BUILT[- ]?IN)\b/i;

function foldFixtureNiches(rooms: RasterRoomResult[]): RasterRoomResult[] {
  // Fixture niches (fish tank niche, fireplace chase, etc.) are architectural
  // voids excluded from room floor area per standard takeoff practice.
  return rooms.filter((r) => !FIXTURE_NICHE.test(r.name) && !r.names.some((n) => FIXTURE_NICHE.test(n)));
}

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function roomResult(name: string, polygonFt: [number, number][], pageWidthFt: number, pageHeightFt: number, confidence: number): RasterRoomResult {
  const net = polygonArea(polygonFt);
  let perim = 0;
  for (let i = 0; i < polygonFt.length; i++) {
    const a = polygonFt[i];
    const b = polygonFt[(i + 1) % polygonFt.length];
    perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return {
    names: [name],
    name,
    polygonFt,
    netAreaSqft: net,
    grossAreaSqft: net + perim * 0.25,
    perimeterFt: perim,
    pinNorm: [polygonFt[0][0] / pageWidthFt, polygonFt[0][1] / pageHeightFt],
    sourceRegionLabel: 0,
    confidence,
  };
}

function sharesDoor(a: [number, number][], b: [number, number][], openings: Opening[]): boolean {
  const nearPoly = (poly: [number, number][], x: number, y: number) => {
    if (pointInPoly(x, y, poly)) return true;
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % poly.length];
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2));
      if (Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)) <= 0.8) return true;
    }
    return false;
  };
  return openings.some((o) => {
    const cx = (o.box.x0 + o.box.x1) / 2;
    const cy = (o.box.y0 + o.box.y1) / 2;
    return nearPoly(a, cx, cy) && nearPoly(b, cx, cy);
  });
}

function sharesWall(a: [number, number][], b: [number, number][], maxDistFt = 1.0): boolean {
  const segDist = (px: number, py: number, poly: [number, number][]) => {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % poly.length];
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2));
      const d = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
      if (d < best) best = d;
    }
    return best;
  };
  let closePts = 0;
  for (let i = 0; i < a.length; i++) {
    const [x0, y0] = a[i];
    const [x1, y1] = a[(i + 1) % a.length];
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    if (segDist(mx, my, b) <= maxDistFt) closePts += 1;
  }
  return closePts >= 1;
}

function toiletRoomName(bathName: string): string {
  if (/MASTER/i.test(bathName)) return "Master Toilet Room";
  return `${bathName} Toilet Room`;
}

function closetRoomName(hostName: string): string {
  if (/^HALLWAY$/i.test(hostName.trim())) return "Hall Closet";
  return `${hostName} Closet`;
}

function hasStairTreads(poly: [number, number][], strokes: { x1: number; y1: number; x2: number; y2: number; color: string }[]): boolean {
  const treads = strokes.filter((s) => {
    if (s.color !== "#000000") return false;
    const horiz = Math.abs(s.y2 - s.y1) < 0.15;
    const vert = Math.abs(s.x2 - s.x1) < 0.15;
    if (!horiz && !vert) return false;
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    if (len < 2 || len > 6) return false;
    const mx = (s.x1 + s.x2) / 2;
    const my = (s.y1 + s.y2) / 2;
    return pointInPoly(mx, my, poly);
  });
  const axis = (s: { x1: number; y1: number; x2: number; y2: number }) => (Math.abs(s.y2 - s.y1) < 0.15 ? (s.y1 + s.y2) / 2 : (s.x1 + s.x2) / 2);
  const positions = [...new Set(treads.map((s) => Math.round(axis(s) * 20) / 20))].sort((a, b) => a - b);
  if (positions.length < 4) return false;
  let run = 1;
  for (let i = 1; i < positions.length; i++) {
    const gap = positions[i] - positions[i - 1];
    if (gap >= 0.7 && gap <= 1.1) run += 1;
    else run = 1;
    if (run >= 4) return true;
  }
  return false;
}

function interiorPoint(poly: [number, number][]): [number, number] {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  if (pointInPoly(cx, cy, poly)) return [cx, cy];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const px = mx + (cx - mx) * 0.2;
    const py = my + (cy - my) * 0.2;
    if (pointInPoly(px, py, poly)) return [px, py];
  }
  return [poly[0][0], poly[0][1]];
}

function regionAlreadyLabeled(poly: [number, number][], rooms: RasterRoomResult[]): boolean {
  const [cx, cy] = interiorPoint(poly);
  return rooms.some((r) => pointInPoly(cx, cy, r.polygonFt));
}

export async function nameUnlabeledRegions(params: {
  labeled: RasterRoomResult[];
  traced: { ring: Ring; areaSqft: number }[];
  openings: Opening[];
  strokes: { x1: number; y1: number; x2: number; y2: number; color: string }[];
  pageWidthFt: number;
  pageHeightFt: number;
  notes: string[];
  textRuns?: { xNorm: number; yNorm: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[];
  ocr?: (crop: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
}): Promise<RasterRoomResult[]> {
  const { labeled, traced, openings, strokes, pageWidthFt, pageHeightFt, textRuns = [], ocr } = params;
  const rooms = [...labeled];
  const isUpperFloor = rooms.some((r) => /UNFINISHED ATTIC|BEDROOM\s*#?[345]|2ND\s*FLOOR|UPPER/i.test(r.name));
  // First pass: identify stairs and halls before closets/vanities so a hall
  // closet can attach to the hall if needed.
  const remaining: { region: { ring: Ring; areaSqft: number }; poly: [number, number][] }[] = [];
  for (const region of traced) {
    if (region.areaSqft < MIN_ROOM_SQFT) continue;
    const poly = region.ring.map(([x, y]) => [x, y] as [number, number]);
    if (regionAlreadyLabeled(poly, rooms)) continue;
    let stairText = false;
    if (ocr) {
      for (const run of textRuns) {
        const x = run.xNorm * pageWidthFt;
        const y = run.yNorm * pageHeightFt;
        if (!pointInPoly(x, y, poly)) continue;
        const text = (await ocr(run.bbox)).toUpperCase();
        if (/\bSTAIRS?\b|\bUP\b|\bDN\b|\bDOWN\b/.test(text)) stairText = true;
      }
    }
    if (stairText || hasStairTreads(poly, strokes)) {
      rooms.push(roomResult("Stairs", poly, pageWidthFt, pageHeightFt, 0.5));
      continue;
    }
    remaining.push({ region, poly });
  }

  for (const { region, poly } of remaining) {
    if (regionAlreadyLabeled(poly, rooms)) continue;
    const doorHosts = rooms.filter((r) => r.kind !== "porch" && sharesDoor(poly, r.polygonFt, openings));
    if (region.areaSqft <= 40) {
      // Check Jack-and-Jill vanity: connects a Bathroom and a Bedroom (via door or cased opening)
      const bathHost = doorHosts.find((h) => /\bBATH/i.test(h.name));
      const bedHost =
        doorHosts.find((h) => /\bBED/i.test(h.name)) ??
        (bathHost
          ? rooms.find((r) => r !== bathHost && r.kind !== "porch" && /\bBED/i.test(r.name) && sharesWall(poly, r.polygonFt, 1.0))
          : undefined);
      if (bathHost && bedHost) {
        const name = `${bathHost.name} Vanity, ${bedHost.name} side`;
        rooms.push(roomResult(name, poly, pageWidthFt, pageHeightFt, 0.5));
        continue;
      }
      if (doorHosts.length === 1) {
        const host = doorHosts[0];
        const name = /\bBATH/i.test(host.name) ? toiletRoomName(host.name) : closetRoomName(host.name);
        rooms.push(roomResult(name, poly, pageWidthFt, pageHeightFt, 0.5));
        continue;
      }
    }
    // Larger unlabeled interior circulation space connecting >= 2 rooms -> Hallway / Upstairs Hall
    if (region.areaSqft > 20 && doorHosts.length >= 2) {
      const hasHall = rooms.some((r) => /\bHALL/i.test(r.name));
      if (!hasHall) {
        const name = isUpperFloor ? "Upstairs Hall" : "Hallway";
        rooms.push(roomResult(name, poly, pageWidthFt, pageHeightFt, 0.5));
        continue;
      }
    }
  }
  return rooms;
}

function clipHalf(poly: [number, number][], keep: (p: [number, number]) => boolean, intersect: (a: [number, number], b: [number, number]) => [number, number]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ain = keep(a);
    const bin = keep(b);
    if (ain && bin) out.push(b);
    else if (ain && !bin) out.push(intersect(a, b));
    else if (!ain && bin) {
      out.push(intersect(a, b));
      out.push(b);
    }
  }
  return out;
}

export function splitCompoundRooms(
  rooms: RasterRoomResult[],
  wallPieces: { x0: number; y0: number; x1: number; y1: number }[],
  textRuns: { xNorm: number; yNorm: number }[],
  pageWidthFt: number,
  pageHeightFt: number,
  notes: string[],
): RasterRoomResult[] {
  const out: RasterRoomResult[] = [];
  for (const room of rooms) {
    if (room.names.length < 2) {
      out.push(room);
      continue;
    }
    const anchors = (room.nameAnchors ?? [])
      .map((a) => ({ name: a.name, x: a.xNorm * pageWidthFt, y: a.yNorm * pageHeightFt }))
      .filter((a) => pointInPoly(a.x, a.y, room.polygonFt));
    const points: [number, number][] =
      anchors.length >= 2
        ? anchors.map((a) => [a.x, a.y] as [number, number])
        : textRuns
            .map((t) => [t.xNorm * pageWidthFt, t.yNorm * pageHeightFt] as [number, number])
            .filter(([x, y]) => pointInPoly(x, y, room.polygonFt));
    const nearRoom = (x: number, y: number) => {
      if (pointInPoly(x, y, room.polygonFt)) return true;
      for (let i = 0; i < room.polygonFt.length; i++) {
        const [x0, y0] = room.polygonFt[i];
        const [x1, y1] = room.polygonFt[(i + 1) % room.polygonFt.length];
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2));
        if (Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)) <= 1.2) return true;
      }
      return false;
    };
    const wall = wallPieces.find((w) => {
      const horizontal = w.x1 - w.x0 >= w.y1 - w.y0;
      const mx = (w.x0 + w.x1) / 2;
      const my = (w.y0 + w.y1) / 2;
      if (!nearRoom(mx, my) && !nearRoom(w.x0, w.y0) && !nearRoom(w.x1, w.y1)) return false;
      if (points.length < 2) return false;
      const side = (p: [number, number]) => (horizontal ? p[1] - my : p[0] - mx);
      return points.some((p) => side(p) > 0.4) && points.some((p) => side(p) < -0.4);
    });
    if (!wall) {
      out.push(room);
      continue;
    }
    const horizontal = wall.x1 - wall.x0 >= wall.y1 - wall.y0;
    const cut = horizontal ? (wall.y0 + wall.y1) / 2 : (wall.x0 + wall.x1) / 2;
    const intersect = (a: [number, number], b: [number, number]): [number, number] => {
      if (horizontal) {
        const t = (cut - a[1]) / ((b[1] - a[1]) || 1e-9);
        return [a[0] + t * (b[0] - a[0]), cut];
      }
      const t = (cut - a[0]) / ((b[0] - a[0]) || 1e-9);
      return [cut, a[1] + t * (b[1] - a[1])];
    };
    const left = clipHalf(room.polygonFt, (p) => (horizontal ? p[1] <= cut : p[0] <= cut), intersect);
    const right = clipHalf(room.polygonFt, (p) => (horizontal ? p[1] >= cut : p[0] >= cut), intersect);
    if (left.length < 3 || right.length < 3) {
      out.push(room);
      continue;
    }
    const sideName = (poly: [number, number][], isLeft: boolean, fallback: string) => {
      if (anchors.length >= 2) {
        const inside = anchors.filter((a) => pointInPoly(a.x, a.y, poly));
        if (inside.length > 0) return inside.map((a) => a.name).join(" + ");
        const onSide = anchors.filter((a) => ((horizontal ? a.y : a.x) <= cut) === isLeft);
        if (onSide.length > 0) return onSide.map((a) => a.name).join(" + ");
      }
      return fallback;
    };
    const leftName = sideName(left, true, room.names[0]);
    const rightName = sideName(right, false, room.names[1] ?? room.names[0]);
    out.push(roomResult(leftName, left, pageWidthFt, pageHeightFt, 0.5));
    out.push(roomResult(rightName, right, pageWidthFt, pageHeightFt, 0.5));
    notes.push(`room:${room.name} - split along the wall line between ${leftName} and ${rightName}; UNRESOLVED until a person confirms the split`);
  }
  return out;
}

function ringToPoly(ring: Ring): PolyPoint[] {
  return ring.map(([x, y]) => ({ x, y }));
}

function polygonArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}

export async function tryVectorRoomGeometry(params: {
  fileBuffer: Buffer;
  pageNumber: number;
  feetPerPoint: number;
  textRuns: ReturnType<typeof findTextRuns>;
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  ocrLabel?: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  wholeDocumentRoomNames: string[];
  /** when set, only geometry inside this normalized viewport is traced,
   *  using this viewport's own feetPerPoint - never a neighbour's scale. */
  viewportBboxNorm?: { x0: number; y0: number; x1: number; y1: number };
}): Promise<VectorSheetGeometry | null> {
  const { fileBuffer, pageNumber, feetPerPoint, textRuns, ocr, ocrLabel = ocr, wholeDocumentRoomNames, viewportBboxNorm } = params;
  let parsed = await parseWallGeometry(fileBuffer, pageNumber);
  if (viewportBboxNorm) parsed = clipParsedWallGeometry(parsed, viewportBboxNorm);

  const traced = traceVectorRooms(parsed, feetPerPoint);
  if (!traced) return null;

  const strokes = toFeet(parsed.strokeSegments, feetPerPoint);
  const withPorches = traceOpenPorches(traced.model, traced.openings, strokes, traced.trace);

  const pageWidthFt = parsed.widthPt * feetPerPoint;
  const pageHeightFt = parsed.heightPt * feetPerPoint;
  const pxPerFt = 1; // polygons are already in feet; labeling only needs a consistent px/ft with page size in "px"
  const pageWidthPx = pageWidthFt;
  const pageHeightPx = pageHeightFt;

  const porchKeys = new Set(withPorches.porches.map((p) => `${p.areaSqft.toFixed(3)}:${p.ring[0]?.[0].toFixed(3)}:${p.ring[0]?.[1].toFixed(3)}`));
  const isPorch = (area: number, ring: Ring) => porchKeys.has(`${area.toFixed(3)}:${ring[0]?.[0].toFixed(3)}:${ring[0]?.[1].toFixed(3)}`);

  const regions: TracedRegion[] = [];
  const polygonsFt = new Map<number, PolyPoint[]>();
  withPorches.rooms.forEach((room, i) => {
    if (room.areaSqft < MIN_ROOM_SQFT) return;
    const label = i + 1;
    regions.push({
      label,
      pixelCount: room.areaSqft, // pxPerFt = 1, so pixelCount/pxPerFt^2 = area
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
    });
    polygonsFt.set(label, ringToPoly(room.ring));
  });

  // Read exact PDF vector/annotation texts (including AutoCAD SHX annotations)
  // so room labels and printed area captions come straight from the PDF when
  // present, falling back to vision OCR only for crops without vector text.
  let planTexts: PlanText[] = [];
  try {
    const pv = await parsePlanVectors(fileBuffer, pageNumber);
    planTexts = pv.texts;
  } catch {
    planTexts = [];
  }

  const NON_ROOM_ANNOT = /^(?:\d+'-.*CLG\.?|.*C\.O\..*|\d+[A-Z]?\/A\d+\.\d|WASH\.?|DRY\.?|SHLVS\.?|LINEN|SHELVES|KNEE|SPACE|REF\.?|DW|60"?\s*F\.?P\.?|[A-Z0-9]{1,2}|NO\.?|QTY\.?|.*DESCRIPTION|.*HDR\.?.*|.*DOOR.*|.*S\.H\..*|.*FIX'D.*|.*CASEMENT.*|Brass|Faucets|Antique|K-110-4|Kohler)$/i;
  const vectorTextInCrop = (crop: { x0: number; y0: number; x1: number; y1: number }, forCaption: boolean): string | null => {
    if (planTexts.length === 0) return null;
    const wPt = parsed.widthPt;
    const hPt = parsed.heightPt;
    const x0 = crop.x0 * wPt;
    const y0 = crop.y0 * hPt;
    const x1 = crop.x1 * wPt;
    const y1 = crop.y1 * hPt;
    const hits = planTexts
      .filter((t) => {
        if (!forCaption && NON_ROOM_ANNOT.test(t.text.trim())) return false;
        const cx = (t.x0 + t.x1) / 2;
        const cy = (t.y0 + t.y1) / 2;
        if (forCaption) {
          return t.x1 >= x0 - 4 && t.x0 <= x1 + 4 && t.y1 >= y0 - 4 && t.y0 <= y1 + 4;
        }
        return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
      })
      .map((t) => {
        const ox = Math.max(0, Math.min(x1, t.x1) - Math.max(x0, t.x0));
        const oy = Math.max(0, Math.min(y1, t.y1) - Math.max(y0, t.y0));
        return { t, area: ox * oy };
      })
      .sort((a, b) => b.area - a.area);
    if (hits.length === 0) return null;
    if (forCaption) return hits.map((h) => h.t.text.trim()).join(" ");
    return hits[0].t.text.trim();
  };

  const smartOcrLabel = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
    const vec = vectorTextInCrop(crop, false);
    if (vec) return vec;
    return ocrLabel(crop);
  };
  const smartOcrCaption = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
    const vec = vectorTextInCrop(crop, true);
    if (vec) return vec;
    return ocr(crop);
  };

  const labeled = await labelRasterRegions({
    regions,
    outsideLabel: 0,
    polygonsFt,
    pxPerFt,
    pageWidthPx,
    pageHeightPx,
    textRuns,
    ocr: smartOcrLabel,
    wholeDocumentRoomNames,
  });

  const labeledRooms: RasterRoomResult[] = labeled.rooms.map((r) => {
    const ring = withPorches.rooms[r.sourceRegionLabel - 1]?.ring;
    const porch = ring ? isPorch(withPorches.rooms[r.sourceRegionLabel - 1].areaSqft, ring) : false;
    if (!porch) return r;
    return {
      ...r,
      kind: "porch",
      confidence: Math.min(r.confidence, 0.5),
    };
  });
  const unresolvedNotes = [...labeled.unresolvedNotes];
  const named = await nameUnlabeledRegions({
    labeled: foldFixtureNiches(labeledRooms),
    traced: withPorches.rooms,
    openings: traced.openings,
    strokes,
    pageWidthFt,
    pageHeightFt,
    notes: unresolvedNotes,
    textRuns,
    ocr: smartOcrLabel,
  });
  // Remove stale "region N (X sf) ... needs a human name" notes for regions
  // that nameUnlabeledRegions just named cleanly (closets, toilet rooms,
  // Jack-and-Jill vanities, upstairs hall).
  const namedAreas = named.map((r) => r.netAreaSqft);
  for (let i = unresolvedNotes.length - 1; i >= 0; i--) {
    const m = unresolvedNotes[i].match(/^region \d+ \(([\d.]+) sf\).*needs a human name$/);
    if (m && namedAreas.some((a) => Math.abs(a - Number(m[1])) < 0.2)) {
      unresolvedNotes.splice(i, 1);
    }
  }
  const rooms = splitCompoundRooms(named, traced.model.pieces, textRuns, pageWidthFt, pageHeightFt, unresolvedNotes);
  for (const r of rooms) {
    if (r.kind === "porch") {
      unresolvedNotes.push(`room:${r.name} - open-sided porch traced to the slab edge; UNRESOLVED until a person confirms the outline`);
    }
  }
  // Unnamed porch holes never made it into labeled.rooms (no name). Flag
  // them in unresolvedNotes; do not emit a nameless room. Empty OCR must
  // leave rooms[] empty, same contract as tryRasterRoomGeometry.
  for (const porch of withPorches.porches) {
    const already = rooms.some((r) => Math.abs(r.netAreaSqft - porch.areaSqft) < 0.5);
    if (already) continue;
    unresolvedNotes.push(`open-sided porch of ${porch.areaSqft.toFixed(1)} sf traced to the slab edge with no readable name - UNRESOLVED`);
  }

  // Envelope for the sheet-total check: the wall union's outer rings
  // (rooms, walls and closets together), excluding porch holes which sit
  // outside the conditioned/garage outline.
  const outlineSqft = traced.trace.wallPolygon.reduce((s, polygon) => s + polygonArea(polygon[0]), 0);

  const printedTotals = await findPrintedAreaTotals(textRuns, smartOcrCaption);
  const sheetCheck = checkOutlineAgainstSheetTotals(outlineSqft, rooms, printedTotals);
  const { rooms: gated, notes } = applySheetTotalConfidence(rooms, sheetCheck);

  const shellRingsFt = traced.trace.wallPolygon.map((polygon) => polygon[0] ?? []);

  const tracedRegions: TracedSheetRegion[] = withPorches.rooms.map((room) => ({
    polygonFt: room.ring.map(([x, y]) => [x, y] as [number, number]),
    areaSqft: room.areaSqft,
    ...(isPorch(room.areaSqft, room.ring) ? { kind: "porch" as const } : {}),
  }));

  return {
    rooms: gated,
    unresolvedNotes: [...unresolvedNotes, ...notes],
    porchCount: withPorches.porches.length,
    outlineSqft,
    feetPerPoint,
    parsed,
    openings: traced.openings,
    wallPieces: traced.model.pieces,
    shellRingsFt,
    tracedRegions,
    planTexts,
  };
}
