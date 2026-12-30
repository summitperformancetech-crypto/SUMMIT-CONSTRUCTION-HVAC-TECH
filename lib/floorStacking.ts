// Derives floor stacking (which rooms have a heated floor above, and which
// rooms sit over a garage or open air) by aligning consecutive floor-plan
// sheets in real feet using shared vertical shafts (stairs) or outer
// building outlines. Pure - no I/O.
import type { FloorsCheck } from "./roomWalls";

export type StackingRoom = {
  name: string;
  polygonFt: [number, number][];
  unheated: boolean;
};

export type StackingFloorSheet = {
  sheetName?: string | null;
  sheetTitle?: string | null;
  pageNumber?: number;
  shellRingsFt?: [number, number][][];
  rooms: StackingRoom[];
};

const STAIR_NAME = /\b(?:stairs?|stairwell)\b/i;

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function bboxOf(polys: [number, number][][]): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polys) {
    for (const [x, y] of poly) {
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

function sampleInterior(poly: [number, number][], grid = 7): [number, number][] {
  const b = bboxOf([poly]);
  if (!b) return [];
  const pts: [number, number][] = [];
  for (let i = 1; i <= grid; i++) {
    for (let j = 1; j <= grid; j++) {
      const x = b.x0 + ((b.x1 - b.x0) * i) / (grid + 1);
      const y = b.y0 + ((b.y1 - b.y0) * j) / (grid + 1);
      if (pointInPoly(x, y, poly)) pts.push([x, y]);
    }
  }
  if (pts.length === 0 && poly.length > 0) {
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    pts.push([cx, cy]);
  }
  return pts;
}

function floorRank(sheet: StackingFloorSheet, index: number): number {
  const text = `${sheet.sheetTitle ?? ""} ${sheet.sheetName ?? ""}`;
  if (/\b(?:basement|bsmt|lower|cellar)\b/i.test(text)) return 0;
  if (/\b(?:1st|first|ground|main)\b/i.test(text)) return 1;
  if (/\b(?:2nd|second|upper)\b/i.test(text)) return 2;
  if (/\b(?:3rd|third)\b/i.test(text)) return 3;
  if (/\b(?:4th|fourth)\b/i.test(text)) return 4;
  if (/\b(?:5th|fifth)\b/i.test(text)) return 5;
  // Architectural sheet numbering like A3.0, A3.1, A3.2
  const m = sheet.sheetName?.match(/(\d+)\.(\d+)$/);
  if (m) return 1 + Number(m[2]);
  return sheet.pageNumber ?? index + 1;
}

function pointInAny(x: number, y: number, polys: [number, number][][]): boolean {
  return polys.some((p) => p.length >= 3 && pointInPoly(x, y, p));
}

function containmentScore(
  upperRooms: StackingRoom[],
  lowerFootprint: [number, number][][],
  dx: number,
  dy: number,
): number {
  let total = 0;
  let inside = 0;
  for (const room of upperRooms) {
    for (const [x, y] of sampleInterior(room.polygonFt, 5)) {
      total++;
      if (pointInAny(x + dx, y + dy, lowerFootprint)) inside++;
    }
  }
  return total > 0 ? inside / total : 0;
}

function findAlignment(
  lower: StackingFloorSheet,
  upper: StackingFloorSheet,
): { dx: number; dy: number; score: number } | null {
  const lowerFootprint =
    lower.shellRingsFt && lower.shellRingsFt.length > 0
      ? lower.shellRingsFt
      : lower.rooms.map((r) => r.polygonFt).filter((p) => p.length >= 3);
  const upperFootprint =
    upper.shellRingsFt && upper.shellRingsFt.length > 0
      ? upper.shellRingsFt
      : upper.rooms.map((r) => r.polygonFt).filter((p) => p.length >= 3);

  if (lowerFootprint.length === 0 || upperFootprint.length === 0 || upper.rooms.length === 0) return null;

  const candidates: { dx: number; dy: number; priority: number }[] = [];

  // Primary anchor: shared vertical shaft (stairs) stacks identically between floors.
  const lowerStair = lower.rooms.find((r) => STAIR_NAME.test(r.name) && r.polygonFt.length >= 3);
  const upperStair = upper.rooms.find((r) => STAIR_NAME.test(r.name) && r.polygonFt.length >= 3);
  if (lowerStair && upperStair) {
    const lb = bboxOf([lowerStair.polygonFt]);
    const ub = bboxOf([upperStair.polygonFt]);
    if (lb && ub) {
      candidates.push({
        dx: (lb.x0 + lb.x1) / 2 - (ub.x0 + ub.x1) / 2,
        dy: (lb.y0 + lb.y1) / 2 - (ub.y0 + ub.y1) / 2,
        priority: 2,
      });
    }
  }

  // Fallback anchors: outer building shell bbox (zero-offset, centroid, and corners).
  const lb = bboxOf(lowerFootprint);
  const ub = bboxOf(upperFootprint);
  if (lb && ub) {
    candidates.push({ dx: 0, dy: 0, priority: 1 });
    candidates.push({
      dx: (lb.x0 + lb.x1) / 2 - (ub.x0 + ub.x1) / 2,
      dy: (lb.y0 + lb.y1) / 2 - (ub.y0 + ub.y1) / 2,
      priority: 1,
    });
    candidates.push({ dx: lb.x0 - ub.x0, dy: lb.y0 - ub.y0, priority: 1 });
    candidates.push({ dx: lb.x1 - ub.x1, dy: lb.y0 - ub.y0, priority: 1 });
    candidates.push({ dx: lb.x0 - ub.x0, dy: lb.y1 - ub.y1, priority: 1 });
    candidates.push({ dx: lb.x1 - ub.x1, dy: lb.y1 - ub.y1, priority: 1 });
  }

  // Check primary stair anchor first; accept if >= 0.70 of upper floor sits over lower footprint.
  let best: { dx: number; dy: number; score: number } | null = null;
  for (const c of candidates) {
    const score = containmentScore(upper.rooms, lowerFootprint, c.dx, c.dy);
    if (c.priority === 2 && score >= 0.6) return { dx: c.dx, dy: c.dy, score };
    if (!best || score > best.score) best = { dx: c.dx, dy: c.dy, score };
  }
  return best && best.score >= 0.65 ? best : null;
}

/** Computes which rooms have a heated floor above and which sit over a garage
 *  or open air. Returns "ask" only when the floors cannot be aligned. */
export function computeFloorStacking(sheets: StackingFloorSheet[]): FloorsCheck | null {
  if (sheets.length === 0) return null;
  if (sheets.length === 1) return { status: "one_floor" };

  const ordered = sheets
    .map((sheet, index) => ({ sheet, rank: floorRank(sheet, index) }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.sheet);

  const underHeated = new Set<string>();
  const overUnheated = new Set<string>();

  for (let level = 0; level < ordered.length - 1; level++) {
    const lower = ordered[level];
    const upper = ordered[level + 1];
    const align = findAlignment(lower, upper);
    if (!align) {
      return { status: "ask" };
    }
    const { dx, dy } = align;

    const upperConditionedPolys = upper.rooms
      .filter((r) => !r.unheated && r.polygonFt.length >= 3)
      .map((r) => r.polygonFt);
    const lowerConditionedPolys = lower.rooms
      .filter((r) => !r.unheated && r.polygonFt.length >= 3)
      .map((r) => r.polygonFt);

    // Lower-floor rooms under upper-floor conditioned space -> heated floor above.
    for (const room of lower.rooms) {
      if (room.unheated || room.polygonFt.length < 3) continue;
      const pts = sampleInterior(room.polygonFt, 7);
      if (pts.length === 0) continue;
      const covered = pts.filter(([x, y]) => pointInAny(x - dx, y - dy, upperConditionedPolys)).length / pts.length;
      if (covered >= 0.3) underHeated.add(room.name);
    }

    // Upper-floor conditioned rooms over lower-floor garage/porch/open air -> floor exposed.
    for (const room of upper.rooms) {
      if (room.unheated || room.polygonFt.length < 3) continue;
      const pts = sampleInterior(room.polygonFt, 7);
      if (pts.length === 0) continue;
      const overConditioned = pts.filter(([x, y]) => pointInAny(x + dx, y + dy, lowerConditionedPolys)).length / pts.length;
      if (overConditioned < 0.7) overUnheated.add(room.name);
    }
  }

  return {
    status: "measured",
    answer: {
      underHeated: [...underHeated],
      overUnheated: [...overUnheated],
    },
  };
}
