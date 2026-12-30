// Measures each room's outside walls, and the windows and doors in them,
// from a traced floor plan (lib/vectorRoomTracer.ts).
//
// Before this, wall lengths came from the AI copying a room's printed width
// onto BOTH its north and south walls and its depth onto both east and west,
// whether or not those walls were outside. An inside hallway got four
// outside walls.
//
//   walls      walk each room's outline and look straight out through the
//              wall: another room = inside wall, garage or attic = buffer
//              wall, nothing = outside wall
//   openings   every opening in an outside wall is matched to a schedule mark
//              by its tag, and the schedule size is accepted only if it fits
//              the width actually drawn. That check catches both a misread
//              schedule and a schedule that disagrees with the plan.
//
// Lengths run to the outside of framing, with partitions shared half and
// half, so the rooms on one side add up to the length of the house. Pure.
import type { PlanLine, PlanVectors, Pt } from "./planVectors";

/** axis = direction of the wall the opening is in: h across, v up-down. */
export type ClosedOpening = { box: [number, number, number, number]; axis: "h" | "v"; evidence: string; widthFt: number };
export type TraceResult =
  | {
      status: "traced";
      rooms: { polygon: Pt[]; areaSqft: number }[];
      walls: [number, number, number, number][];
      openings: ClosedOpening[];
      shellSqft: number;
      shell: Pt[][];
      untraced: [number, number, number, number][];
    }
  | { status: "unresolved"; reason: string };

export type PageSide = "top" | "bottom" | "left" | "right";
export const PAGE_SIDES: PageSide[] = ["top", "bottom", "left", "right"];
const NORMAL: Record<PageSide, Pt> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

export type SideMeasure = {
  /** feet of wall with the outdoors on the other side. */
  outsideFt: number;
  /** feet of wall with a garage, attic or other unheated space behind it. */
  bufferFt: number;
  /** window area plus full-glass doors, sf. */
  glassSqft: number;
};
export type RoomWalls = {
  sides: Record<PageSide, SideMeasure>;
  /** doors without full glass in outside or buffer walls. */
  solidDoors: number;
  /** openings a person has to check, with why. */
  problems: string[];
  /** how many of those have no size at all, so the glass total is short. */
  unsized: number;
  /** marks matched, for the reviewer: "A x2". */
  marks: string[];
};

export type OpeningSchedule = { mark: string; kind: "window" | "door"; widthFt: number; heightFt: number; transomFt: number; glass: boolean }[];
export type OutsideOpening = { opening: ClosedOpening; room: number; side: PageSide; toBuffer: boolean };
export type PlanTag = { text: string; x: number; y: number };

const HEATED_ANYWAY = /\b(ENTRY|HALL|CLOSET|MUD)\b/i; // "garage entry", "attic closet"
const OPEN_AIR_SPACE = /\b(PORCH|PATIO|LANAI|BREEZEWAY|DECK|BALCONY|TERRACE)\b/i;
const SPACE_WITHOUT_HEAT = /\b(GARAGE|CARPORT|ATTIC|UNFINISHED|WORKSHOP|SHOP)\b/i;
const MAYBE_WITHOUT_HEAT = /\b(STORAGE|MECH(ANICAL)?|EQUIPMENT)\b/i;

function inside(x: number, y: number, p: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}

/** Distance along a ray to a polygon outline, or Infinity. */
function rayHit(x: number, y: number, dx: number, dy: number, p: Pt[]): number {
  let best = Infinity;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [ax, ay] = p[j];
    const [ex, ey] = [p[i][0] - ax, p[i][1] - ay];
    const det = ex * dy - ey * dx;
    if (Math.abs(det) < 1e-9) continue;
    const t = (ex * (ay - y) - ey * (ax - x)) / det;
    const u = (dx * (ay - y) - dy * (ax - x)) / det;
    if (t > 0.01 && u >= 0 && u <= 1) best = Math.min(best, t);
  }
  return best;
}

/** Distance from a point to an outline. */
function edgeDistance(x: number, y: number, p: Pt[]): number {
  let best = Infinity;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [ax, ay, bx, by] = [...p[j], ...p[i]];
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)));
  }
  return best;
}

const signedArea = (p: Pt[]) => p.reduce((s, [x, y], i) => s + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2;

/** Drops points that do not turn a corner, so one wall is one edge. */
function straighten(p: Pt[]): Pt[] {
  let out = p.filter((q, i) => Math.hypot(q[0] - p[(i + 1) % p.length][0], q[1] - p[(i + 1) % p.length][1]) > 0.3);
  for (let changed = true; changed && out.length > 3; ) {
    changed = false;
    out = out.filter((b, i, all) => {
      if (changed) return true;
      const a = all[(i + all.length - 1) % all.length];
      const c = all[(i + 1) % all.length];
      const off = Math.abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / (Math.hypot(c[0] - a[0], c[1] - a[1]) || 1);
      if (off < 0.3) changed = true;
      return off >= 0.3;
    });
  }
  return out;
}

/** Which traced rooms are not heated or cooled, from their names. A storage
 *  or mechanical room counts only if no door joins it to a heated room. */
export function unheatedRooms(names: string[][], polys: Pt[][], openings: ClosedOpening[], feetPerPoint: number): Set<number> {
  const out = new Set<number>();
  names.forEach((n, i) => n.some((x) => (SPACE_WITHOUT_HEAT.test(x) || OPEN_AIR_SPACE.test(x)) && !HEATED_ANYWAY.test(x)) && out.add(i));
  names.forEach((n, i) => {
    if (out.has(i) || !n.some((x) => MAYBE_WITHOUT_HEAT.test(x)) || n.some((x) => /CLOSET|CLO\b/i.test(x) && !/MECH/i.test(x))) return;
    const joined = openings.some((o) => {
      const [a, b] = bothSides(o, polys, feetPerPoint);
      const other = a === i ? b : b === i ? a : -1;
      return other >= 0 && !out.has(other);
    });
    if (!joined) out.add(i);
  });
  return out;
}

function bothSides(o: ClosedOpening, polys: Pt[][], feetPerPoint: number): [number, number] {
  const [x0, y0, x1, y1] = o.box;
  const [cx, cy, d] = [(x0 + x1) / 2, (y0 + y1) / 2, 0.35 / feetPerPoint];
  const at = (x: number, y: number) => polys.findIndex((p) => inside(x, y, p));
  return o.axis === "h" ? [at(cx, y0 - d), at(cx, y1 + d)] : [at(x0 - d, cy), at(x1 + d, cy)];
}

type Beyond = { kind: "outside" | "buffer" | "inside" };

export function measureExteriorWalls(params: {
  traced: Extract<TraceResult, { status: "traced" }>;
  names: string[][];
  feetPerPoint: number;
  /** the sheet's lines, to find windows drawn in front of a strip of wall. */
  lines?: PlanLine[];
}): { rooms: (RoomWalls | null)[]; unheated: Set<number>; openings: OutsideOpening[]; notes: string[] } {
  const { traced, names, feetPerPoint: fpp, lines = [] } = params;
  const F = 1 / fpp;
  const polys = traced.rooms.map((r) => straighten(signedArea(r.polygon) > 0 ? r.polygon : [...r.polygon].reverse()));
  const openAir = new Set<number>();
  names.forEach((n, i) => n.some((x) => OPEN_AIR_SPACE.test(x)) && openAir.add(i));
  const unheated = unheatedRooms(names, polys, traced.openings, fpp);
  const notes: string[] = [];

  // An unnamed space that no opening joins to the rest of the house is a
  // chase or a fireplace, not a room.
  const real = names.map((n) => n.length > 0);
  for (let grew = true; grew; ) {
    grew = false;
    for (const o of traced.openings) {
      const [a, b] = bothSides(o, polys, fpp);
      if (a < 0 || b < 0 || real[a] === real[b]) continue;
      real[a] = real[b] = grew = true;
    }
  }

  const rooms: (RoomWalls | null)[] = traced.rooms.map((_, i) =>
    real[i] && !unheated.has(i)
      ? {
          sides: Object.fromEntries(PAGE_SIDES.map((s) => [s, { outsideFt: 0, bufferFt: 0, glassSqft: 0 }])) as RoomWalls["sides"],
          solidDoors: 0, problems: [], unsized: 0, marks: [],
        }
      : null,
  );

  /** What is on the far side of room i's wall, looking out from (x, y). */
  const beyond = (i: number, x: number, y: number, dx: number, dy: number): Beyond => {
    const out = Math.min(Infinity, ...traced.shell.map((s) => rayHit(x, y, dx, dy, s)));
    let near = { d: Infinity, k: -1 };
    polys.forEach((p, k) => {
      if (k === i || !real[k]) return;
      const d = rayHit(x, y, dx, dy, p);
      if (d < near.d) near = { d, k };
    });
    // the same room again, around a corner or behind built-ins
    const own = rayHit(x + dx, y + dy, dx, dy, polys[i]);
    if (Math.min(own, near.d) < out) {
      if (own < near.d) return { kind: "inside" };
      if (openAir.has(near.k)) return { kind: "outside" };
      return { kind: unheated.has(near.k) ? "buffer" : "inside" };
    }
    // Outdoors is one wall away, or a few feet through a chimney. Farther
    // than that, the line is running lengthwise through a partition.
    return { kind: out < 4 * F ? "outside" : "inside" };
  };

  /** Half the partition past a wall's end, or the full wall at a corner. */
  const past = (i: number, x: number, y: number, dx: number, dy: number): number => {
    const out = Math.min(Infinity, ...traced.shell.map((s) => rayHit(x, y, dx, dy, s)));
    const room = Math.min(Infinity, ...polys.map((p, k) => (k === i || !real[k] ? Infinity : rayHit(x, y, dx, dy, p))));
    if (room < out && room < 1.2 * F) return room / 2;
    return out < 1.2 * F ? out : 0.2 * F;
  };

  polys.forEach((poly, i) => {
    const walls = rooms[i];
    if (!walls) return;
    const n = poly.length;
    const corner = (j: number) => {
      const [a, b, c] = [poly[(j + n - 1) % n], poly[j % n], poly[(j + 1) % n]];
      return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0; // true = ordinary inside corner
    };
    for (let j = 0; j < n; j++) {
      const [a, b] = [poly[j], poly[(j + 1) % n]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.1 * F) continue;
      const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const [nx, ny] = [uy, -ux]; // outward, for this winding
      const side = PAGE_SIDES.reduce((best, s) => (NORMAL[s][0] * nx + NORMAL[s][1] * ny > NORMAL[best][0] * nx + NORMAL[best][1] * ny ? s : best), "top");
      const steps = Math.max(4, Math.round(len / (0.1 * F)));
      const kinds = Array.from({ length: steps }, (_, k) => {
        const t = ((k + 0.5) / steps) * len;
        return beyond(i, a[0] + ux * t - nx * 0.5, a[1] + uy * t - ny * 0.5, nx, ny).kind;
      });
      kinds.forEach((kind) => {
        if (kind === "outside") walls.sides[side].outsideFt += (len / steps) * fpp;
        if (kind === "buffer") walls.sides[side].bufferFt += (len / steps) * fpp;
      });
      const extend = (kind: Beyond["kind"], ok: boolean, x: number, y: number, dx: number, dy: number) => {
        if (kind === "inside" || !ok) return;
        // stand just inside the room, looking along the wall
        const extra = past(i, x - nx * 1.5 - dx * 0.5, y - ny * 1.5 - dy * 0.5, dx, dy) * fpp;
        walls.sides[side][kind === "outside" ? "outsideFt" : "bufferFt"] += Math.max(0, extra - 0.5 * fpp);
      };
      extend(kinds[0], corner(j), a[0], a[1], -ux, -uy);
      extend(kinds[steps - 1], corner(j + 1), b[0], b[1], ux, uy);
    }
  });

  // ---- openings -------------------------------------------------------
  const seen: ClosedOpening[] = [];
  const openings: OutsideOpening[] = [];
  for (const o of [...traced.openings, ...shallowWindows(traced.walls, lines, F)]) {
    // the same opening is found from both of its jambs
    if (seen.some((s) => s.axis === o.axis && s.box.every((v, k) => Math.abs(v - o.box[k]) < 4))) continue;
    seen.push(o);
    const [p, q] = bothSides(o, polys, fpp);
    const live = (k: number) => k >= 0 && rooms[k] != null;
    const dead = (k: number) => k < 0 || !real[k];
    const open = (k: number) => dead(k) || openAir.has(k);
    let i = -1;
    let toBuffer = false;
    let side: PageSide = "top";
    for (const [mine, other, s] of [[p, q, o.axis === "h" ? "bottom" : "right"], [q, p, o.axis === "h" ? "top" : "left"]] as [number, number, PageSide][]) {
      if (!live(mine) || !(open(other) || unheated.has(other))) continue;
      i = mine;
      side = s;
      toBuffer = !open(other);
    }
    if (i < 0) continue;
    if (!toBuffer) {
      // an unlabeled chase behind the wall is not outdoors
      const [cx, cy] = [(o.box[0] + o.box[2]) / 2, (o.box[1] + o.box[3]) / 2];
      if (beyond(i, cx, cy, NORMAL[side][0], NORMAL[side][1]).kind === "inside") continue;
    }
    openings.push({ opening: o, room: i, side, toBuffer });
  }

  // slivers at wall ends are rounding, not walls
  for (const w of rooms) {
    for (const k of PAGE_SIDES) {
      if (w && w.sides[k].outsideFt < 0.6) w.sides[k].outsideFt = 0;
      if (w && w.sides[k].bufferFt < 0.6) w.sides[k].bufferFt = 0;
    }
  }
  const blank = traced.rooms.flatMap((r, i) => {
    const w = rooms[i];
    const ft = w ? PAGE_SIDES.reduce((s, k) => s + w.sides[k].outsideFt, 0) : 0;
    return !names[i].length && ft > 1 ? [`${r.areaSqft.toFixed(0)} sf with ${ft.toFixed(0)} ft of outside wall`] : [];
  });
  if (blank.length) notes.push(`outside walls of unnamed spaces are not in any room yet: ${blank.join(", ")} - add each one to the room it belongs to`);
  return { rooms, unheated, openings, notes };
}

/** Some drafters set a window into the outer part of a wall and leave a thin
 *  strip of wall behind it, so the wall never shows a gap. Such a strip has
 *  at least three lines running along its whole length beside it. */
function shallowWindows(walls: [number, number, number, number][], lines: PlanLine[], F: number): ClosedOpening[] {
  return walls.flatMap(([x0, y0, x1, y1]): ClosedOpening[] => {
    const flat = x1 - x0 > y1 - y0;
    const [lo, hi, near, far] = flat ? [x0, x1, y0, y1] : [y0, y1, x0, x1];
    const width = hi - lo;
    if (far - near > 0.2 * F || width < 1.4 * F || width > 12 * F) return [];
    const levels = new Set<number>();
    for (const l of lines) {
      if (/DIM|HATCH|FILL|HIDDEN|SILL/.test(l.layer) || l.tone > 0.3) continue;
      const [a, b, c, d] = flat ? [l.x1, l.x2, l.y1, l.y2] : [l.y1, l.y2, l.x1, l.x2];
      if (Math.abs(c - d) > 0.15 || Math.min(a, b) < lo - 0.3 * F || Math.max(a, b) > hi + 0.3 * F || Math.abs(a - b) < 0.85 * width) continue;
      if (c > near - 0.5 * F && c < far + 0.5 * F) levels.add(Math.round(c * 2));
    }
    return levels.size >= 3 ? [{ box: [x0, y0, x1, y1], axis: flat ? "h" : "v", evidence: "window in front of wall", widthFt: width / F }] : [];
  });
}

/** How far a tag is from an opening, or Infinity when it cannot be its tag. */
function tagDistance(t: PlanTag, o: ClosedOpening, F: number): number {
  const [x0, y0, x1, y1] = o.box;
  const [lo, hi, along, across] =
    o.axis === "h" ? [x0, x1, t.x, Math.abs(t.y - (y0 + y1) / 2)] : [y0, y1, t.y, Math.abs(t.x - (x0 + x1) / 2)];
  const over = Math.max(0, lo - along, along - hi);
  return across < 6 * F && over < 2.5 * F ? across + 2 * over : Infinity;
}

/** Adds window and door sizes to measured walls, in place. */
export function fitOpenings(rooms: (RoomWalls | null)[], openings: OutsideOpening[], schedule: OpeningSchedule, tags: PlanTag[], feetPerPoint: number, traced: Extract<TraceResult, { status: "traced" }>): void {
  const F = 1 / feetPerPoint;
  const facing = openings.filter((o) => !o.toBuffer).map((o) => o.opening);
  // a tag belongs to the opening it is nearest to
  const listed = tags.filter((t) => schedule.some((s) => s.mark === t.text));
  const owner = listed.map((t) => {
    const d = facing.map((o) => tagDistance(t, o, F));
    const best = Math.min(...d);
    return Number.isFinite(best) ? facing[d.indexOf(best)] : null;
  });

  // A window tag beside an outside wall with no opening near it means a
  // window was missed. Say so on the room, never leave it out quietly.
  listed.forEach((t, k) => {
    if (owner[k] || schedule.find((s) => s.mark === t.text)!.kind !== "window") return;
    if (Math.min(...traced.shell.map((s) => edgeDistance(t.x, t.y, s))) > 5 * F) return;
    const d = traced.rooms.map((r, i) => (rooms[i] ? edgeDistance(t.x, t.y, r.polygon) : Infinity));
    const i = d.indexOf(Math.min(...d));
    if (!(d[i] < 6 * F)) return;
    rooms[i]!.problems.push(`window ${t.text} is tagged at this wall, but its opening was not found, so its glass is not counted`);
    rooms[i]!.unsized += 1;
  });

  for (const { opening, room, side, toBuffer } of openings) {
    const walls = rooms[room]!;
    if (toBuffer) {
      walls.solidDoors += 1; // sun never reaches it, so its size is standard
      continue;
    }
    const found = sizeOpening(opening, side, schedule, listed.filter((_, k) => owner[k] === opening), listed, F);
    walls.sides[side].glassSqft += found.glassSqft;
    walls.solidDoors += found.solidDoors;
    walls.marks.push(...found.marks);
    if (found.problem) walls.problems.push(found.problem);
    if (found.problem && !found.marks.length) walls.unsized += 1;
  }
}

const feet = (n: number) => {
  const inches = Math.round(n * 12);
  return `${Math.floor(inches / 12)}'-${inches % 12}"`;
};

/** Finds the schedule mark for one opening and checks its size against the
 *  width drawn. Frames and mullions add up to 0.4 ft per unit. */
export function sizeOpening(
  o: ClosedOpening, side: PageSide, schedule: OpeningSchedule, own: PlanTag[], all: PlanTag[], F: number,
): { glassSqft: number; solidDoors: number; marks: string[]; problem: string | null } {
  const [x0, y0, x1, y1] = o.box;
  const along = (t: PlanTag) => (o.axis === "h" ? t.x : t.y);
  const [lo, hi] = o.axis === "h" ? [x0, x1] : [y0, y1];
  const width = o.widthFt;
  const row = (t: PlanTag) => schedule.find((s) => s.mark.toUpperCase() === t.text.toUpperCase());
  const fits = (sum: number, units: number) => width >= sum - 0.15 && width <= sum + 0.4 * units;
  const byDistance = (list: PlanTag[]) =>
    list.filter((t) => row(t) && tagDistance(t, o, F) < Infinity).sort((a, b) => tagDistance(a, o, F) - tagDistance(b, o, F));
  // with no tag of its own, a neighbor's tag may stand for both
  const near = byDistance(own).length ? byDistance(own) : byDistance(all);
  const done = (parts: OpeningSchedule, problem: string | null = null, scale = 1) => ({
    glassSqft: parts.filter((r) => r.glass).reduce((s, r) => s + r.widthFt * scale * (r.heightFt + r.transomFt), 0),
    solidDoors: parts.filter((r) => !r.glass).length,
    marks: parts.map((r) => r.mark),
    problem,
  });

  // a door with sidelights: several different marks in one opening
  const within = near.filter((t) => along(t) > lo - 0.8 * F && along(t) < hi + 0.8 * F).map((t) => row(t)!);
  if (new Set(within.map((r) => r.mark)).size > 1 && within.length <= 4 && fits(within.reduce((s, r) => s + r.widthFt, 0), within.length)) return done(within);
  for (const t of near) {
    const r = row(t)!;
    for (let units = 1; units <= 6; units++) {
      if (fits(r.widthFt * units, units)) return done(Array(units).fill(r));
    }
  }
  const where = `${feet(width)} opening on the ${side} of the page`;
  if (byDistance(own).length) {
    const r = row(near[0])!;
    return done([r], `${where}: tagged ${r.mark}, but the schedule says ${feet(r.widthFt)} wide. Used the width drawn`, width / r.widthFt);
  }
  // Fallback when no tag is printed near the opening: if schedule entries
  // matching the drawn width all agree on height and glass flag, use them.
  const byWidth = schedule.filter((r) => fits(r.widthFt, 1));
  if (byWidth.length > 0) {
    const first = byWidth[0];
    const consistent = byWidth.every(
      (r) => Math.abs(r.heightFt + r.transomFt - (first.heightFt + first.transomFt)) < 0.05 && r.glass === first.glass,
    );
    if (consistent) return done([first]);
  }
  return { glassSqft: 0, solidDoors: 0, marks: [], problem: `${where}: no schedule mark could be matched, so its size is not counted` };
}

// ---- schedule ------------------------------------------------------------

/** "3'-0\" x 7'-0\"", "2'8\" X 8'6\"", drafter's shorthand "3060" (3'-0" x
 *  6'-0") and "2-3040" (a pair). Width is for one unit. */
export function parseScheduleSize(text: string | null): { widthFt: number; heightFt: number } | null {
  if (!text) return null;
  const t = text.replace(/[′’]/g, "'").replace(/[″”]/g, '"').replace(/[Øø⁰°]/g, "0").replace(/[¹]/g, "1").replace(/[⁴]/g, "4").replace(/[⁶]/g, "6").replace(/[⁸]/g, "8").trim();
  const side = String.raw`(\d+)\s*'\s*-?\s*(?:(\d+)(?:\s+(\d)\/(\d+))?\s*"?)?`;
  const m = t.match(new RegExp(`${side}\\s*[xX×]\\s*${side}`));
  if (m) {
    const ft = (a: string, b?: string, c?: string, d?: string) => Number(a) + (Number(b ?? 0) + (c ? Number(c) / Number(d) : 0)) / 12;
    return { widthFt: ft(m[1], m[2], m[3], m[4]), heightFt: ft(m[5], m[6], m[7], m[8]) };
  }
  const short = t.match(/(?:^|[-\s(])(\d{1,2})(\d)(\d)(\d)(?=\D|$)/);
  if (short) {
    const [w, wi, h, hi] = short.slice(1).map(Number);
    if (w > 0 && h > 0) return { widthFt: w + wi / 12, heightFt: h + hi / 12 };
  }
  const plain = t.match(/^(\d{2,3})\s*"?\s*[xX×]\s*(\d{2,3})\s*"?$/); // inches
  return plain ? { widthFt: Number(plain[1]) / 12, heightFt: Number(plain[2]) / 12 } : null;
}

type ScheduleRow = { mark: string; size: string | null; description: string | null };

export function buildOpeningSchedule(windows: ScheduleRow[], doors: ScheduleRow[]): OpeningSchedule {
  const read = (rows: ScheduleRow[], kind: "window" | "door"): OpeningSchedule =>
    rows.flatMap((r) => {
      const text = `${r.size ?? ""} ${r.description ?? ""}`;
      const size = parseScheduleSize(r.size) ?? parseScheduleSize(r.description);
      if (!size || !r.mark?.trim()) return [];
      const transom = kind === "door" ? text.match(/(\d+)\s*(?:"|”|″|IN\b)?\s*TRANSOM/i) : null; // window sizes include theirs
      const partGlass = /HALF|1\/2|3\/4|QUARTER|SOLID CORE|GARAGE/i.test(text);
      const glass = kind === "window" || (!partGlass && /GLASS|\bLITE\b|FRENCH|SLID/i.test(text));
      return [{ mark: r.mark.trim().toUpperCase(), kind, ...size, transomFt: transom ? Number(transom[1]) / 12 : 0, glass }];
    });
  return [...read(windows, "window"), ...read(doors, "door")];
}

// ---- tags ----------------------------------------------------------------

/** Tags printed as real text. One marked ABOVE is a high window over a roof
 *  or porch, not an opening in this floor's wall, so it is listed apart. */
export function tagsFromText(plan: PlanVectors, marks: Set<string>): { tags: PlanTag[]; high: PlanTag[] } {
  const mid = (t: { x0: number; x1: number; y0: number; y1: number }) => ({ x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2 });
  const above = plan.texts.filter((t) => /^ABOVE$/i.test(t.text)).map(mid);
  // stair treads are numbered 1, 2, 3... a foot apart: not door marks
  const numbers = plan.texts.filter((t) => /^\d{1,2}$/.test(t.text)).map((t) => ({ n: Number(t.text), ...mid(t) }));
  const tread = (t: { text: string; x: number; y: number }) =>
    /^\d+$/.test(t.text) && numbers.some((o) => Math.abs(o.n - Number(t.text)) === 1 && Math.hypot(o.x - t.x, o.y - t.y) < 30);
  const isHigh = (t: PlanTag) => above.some((a) => Math.hypot(a.x - t.x, a.y - t.y) < 34);
  const found = plan.texts
    .filter((t) => marks.has(t.text.toUpperCase()))
    .map((t) => ({ text: t.text.toUpperCase(), ...mid(t) }))
    .filter((t) => !tread(t));
  return { tags: found.filter((t) => !isHigh(t)), high: found.filter(isHigh) };
}

/** Sizes written straight on the plan next to the opening ("3060 S.H.")
 *  instead of a schedule mark. Wide ones as tall as a door could be glass or
 *  solid, so those are left for a person. */
export function sizesOnPlan(plan: PlanVectors): { schedule: OpeningSchedule; tags: PlanTag[] } {
  const schedule: OpeningSchedule = [];
  const tags: PlanTag[] = [];
  for (const t of plan.texts) {
    if (!/^(?:\(?\d\)?\s*-\s*)?[1-9]\d[2-9]\d(?:\s*[A-Z.]+)*$/i.test(t.text)) continue;
    const size = parseScheduleSize(t.text);
    if (!size) continue;
    const door = size.heightFt >= 6.5;
    if (door && size.widthFt > 4) continue;
    const mark = t.text.toUpperCase();
    if (!schedule.some((s) => s.mark === mark)) schedule.push({ mark, kind: door ? "door" : "window", ...size, transomFt: 0, glass: !door });
    tags.push({ text: mark, x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2 });
  }
  return { schedule, tags };
}

/** Tags drawn as line strokes: a small closed outline (hexagon, circle, box)
 *  near an outside wall, to be read as a picture. Found by following
 *  the outline end to end, so other lines touching it do not matter.
 *  Returns boxes in page points. */
export function tagSymbols(plan: PlanVectors, shell: Pt[][], feetPerPoint: number): [number, number, number, number][] {
  const F = 1 / feetPerPoint;
  const short = plan.lines.filter(
    (l) => !/DIM|WALL|HATCH|TITLE|PLUMB|FIXT|CABINET|STAIR|BRICK|ROOM.?NAME/.test(l.layer) && Math.hypot(l.x2 - l.x1, l.y2 - l.y1) < 1.2 * F && Math.hypot(l.x2 - l.x1, l.y2 - l.y1) > 0.05,
  );
  const key = (x: number, y: number) => `${Math.round(x * 5)},${Math.round(y * 5)}`;
  const nodes = new Map<string, { x: number; y: number; to: Set<string> }>();
  const link = (x1: number, y1: number, x2: number, y2: number) => {
    const [a, b] = [key(x1, y1), key(x2, y2)];
    if (a === b) return;
    for (const [k, x, y, o] of [[a, x1, y1, b], [b, x2, y2, a]] as [string, number, number, string][]) {
      if (!nodes.has(k)) nodes.set(k, { x, y, to: new Set() });
      nodes.get(k)!.to.add(o);
    }
  };
  short.forEach((l) => link(l.x1, l.y1, l.x2, l.y2));

  const found: [number, number, number, number][] = [];
  const used = new Set<string>();
  for (const [start, node] of nodes) {
    if (used.has(start) || node.to.size !== 2) continue;
    // walk the loop
    const loop = [start];
    let prev = start;
    let at = [...node.to][0];
    while (at !== start && loop.length < 80) {
      const next = nodes.get(at)!;
      if (next.to.size !== 2) break;
      loop.push(at);
      const onward = [...next.to].find((k) => k !== prev)!;
      prev = at;
      at = onward;
    }
    loop.forEach((k) => used.add(k));
    if (at !== start || loop.length < 4) continue;
    const xs = loop.map((k) => nodes.get(k)!.x);
    const ys = loop.map((k) => nodes.get(k)!.y);
    const box: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const [w, h] = [box[2] - box[0], box[3] - box[1]];
    if (Math.min(w, h) < 0.5 * F || Math.max(w, h) > 2 * F || Math.max(w / h, h / w) > 1.6) continue;
    const [x, y] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const nearWall = shell.some((p) => edgeDistance(x, y, p) < 6 * F);
    if (nearWall && !found.some((f) => Math.abs(f[0] - box[0]) < 4 && Math.abs(f[1] - box[1]) < 4)) found.push(box);
  }
  return found;
}

/** The ceiling height printed in a room, feet. Null when it is vaulted,
 *  sloped or not given. The lowest flat height wins over a tray. */
export function ceilingFromText(lines: string[]): number | null {
  const text = lines.join("\n").replace(/[′’]/g, "'").replace(/[″”]/g, '"').replace(/[Øø]/g, "0").replace(/½/g, " 1/2").replace(/(\d)\\(?=")/g, "$1 1/2");
  if (/VAULT|SLOP|CATHEDRAL|BARREL|TWO.?STORY|2.?STORY/i.test(text)) return null;
  const found = [...text.matchAll(/(\d{1,2})\s*'\s*-?\s*(?:(\d{1,2})(?:\s*-?\s*(\d)\/(\d))?\s*"?)?\s*(?:CLG|CEIL)/gi)]
    .map((m) => Number(m[1]) + (Number(m[2] ?? 0) + (m[3] ? Number(m[3]) / Number(m[4]) : 0)) / 12)
    .filter((h) => h >= 6 && h <= 30);
  return found.length ? Math.min(...found) : null;
}
