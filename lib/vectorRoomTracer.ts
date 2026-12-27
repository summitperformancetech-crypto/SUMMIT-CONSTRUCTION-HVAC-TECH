// Traces rooms from the wall shapes in a CAD-exported PDF sheet. No pixels
// and no page-fraction limits: every limit is in FEET, converted with the
// sheet's confirmed scale.
//
//   1. find the wall fill (a WALL layer, else the gray with the most
//      wall-like shapes) and join it into one true wall shape
//   2. from each free wall end follow the wall's line to the next wall, and
//      close that opening ONLY if the drawing shows something there (a
//      header, a door/window layer line, glass, a door leaf or swing)
//   3. rooms are the holes left in walls + closed openings
//
// If the walls cannot be found it says so. It never reports areas from a
// sheet it could not read. Tested against hand-measured rooms on two CAD
// exports, and tuned on both, so accuracy on a new drafter is unproven.
// Pure - no I/O.
import {
  area, inflatePaths, union, booleanOpWithPolyTree, ClipType, EndType, FillRule, JoinType, PolyTree64,
  type Path64, type Paths64, type PolyPath64,
} from "clipper2-ts";
import type { PlanVectors, Pt } from "./planVectors";

type Box = [number, number, number, number]; // x0, y0, x1, y1

export type TracedRoom = { polygon: Pt[]; areaSqft: number };
/** axis = direction of the wall the opening is in: h across, v up-down. */
export type ClosedOpening = { box: Box; axis: "h" | "v"; evidence: string; widthFt: number };
export type TraceResult =
  | {
      status: "traced";
      rooms: TracedRoom[];
      walls: Box[];
      openings: ClosedOpening[];
      /** area inside the outside face of framing. */
      shellSqft: number;
      shell: Pt[][];
      /** wall groups on the sheet that were NOT traced (a second plan or
       *  a detached part) - must be shown to a person. */
      untraced: Box[];
    }
  | { status: "unresolved"; reason: string };

const S = 1000; // clipper works in integers: 1/1000 point
const toPath = (p: Pt[]): Path64 => p.map(([x, y]) => ({ x: Math.round(x * S), y: Math.round(y * S) }));
const toPts = (p: Path64): Pt[] => p.map((v) => [v.x / S, v.y / S]);
const boxPath = ([a, b, c, d]: Box, grow = 0): Path64 =>
  toPath([[a - grow, b - grow], [c + grow, b - grow], [c + grow, d + grow], [a - grow, d + grow]]);
const grow = (p: Paths64, d: number, join = JoinType.Miter) => inflatePaths(p, d * S, join, EndType.Polygon, 5);

type Shape = { outer: Path64; holes: Path64[]; nested: boolean };

/** Union, returned as separate pieces, each with its own holes. */
function pieces(paths: Paths64): Shape[] {
  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Union, paths, null, tree, FillRule.NonZero);
  const out: Shape[] = [];
  const visit = (outer: PolyPath64, nested: boolean) => {
    const holes: Path64[] = [];
    for (let i = 0; i < outer.count; i++) {
      const h = outer.child(i);
      if (h.poly) holes.push(h.poly);
      for (let j = 0; j < h.count; j++) visit(h.child(j), true);
    }
    if (outer.poly) out.push({ outer: outer.poly, holes, nested });
  };
  for (let i = 0; i < tree.count; i++) visit(tree.child(i), false);
  return out;
}

function boundsOf(p: Path64): Box {
  let [a, b, c, d] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of p) {
    a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y);
  }
  return [a / S, b / S, c / S, d / S];
}

function insidePath(x: number, y: number, p: Path64): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i].y > y !== p[j].y > y && x < ((p[j].x - p[i].x) * (y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) inside = !inside;
  }
  return inside;
}

function hullArea(paths: Paths64): number {
  const pts = paths.flat().sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: typeof pts) => {
    const h: typeof pts = [];
    for (const p of list) {
      while (h.length > 1) {
        const [a, b] = [h[h.length - 2], h[h.length - 1]];
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        h.pop();
      }
      h.push(p);
    }
    return h.slice(0, -1);
  };
  return Math.abs(area([...half(pts), ...half([...pts].reverse())])) / (S * S);
}

/** Cuts the wall shape into straight strips (across, up-down) and the
 *  junction blocks between them. */
function strips(net: Paths64, maxThick: number): { across: Box[]; upDown: Box[]; junctions: Box[] } {
  const cuts = (key: "x" | "y") => {
    const v = [...new Set(net.flat().map((p) => Math.round(p[key] / 10) / 100))].sort((a, b) => a - b);
    const out = v.slice(0, 1);
    for (const x of v) if (x - out[out.length - 1] > 0.4) out.push(x);
    return out;
  };
  const X = cuts("x");
  const Y = cuts("y");
  const nx = X.length - 1;
  const ny = Y.length - 1;
  const solid: Uint8Array[] = [];
  for (let j = 0; j < ny; j++) {
    const row = new Uint8Array(nx);
    const y = ((Y[j] + Y[j + 1]) / 2) * S;
    const hits: number[] = [];
    for (const p of net) {
      for (let i = 0, k = p.length - 1; i < p.length; k = i++) {
        if (p[i].y > y !== p[k].y > y) hits.push(((p[k].x - p[i].x) * (y - p[i].y)) / (p[k].y - p[i].y) + p[i].x);
      }
    }
    hits.sort((a, b) => a - b);
    let h = 0;
    for (let i = 0; i < nx; i++) {
      const x = ((X[i] + X[i + 1]) / 2) * S;
      while (h < hits.length && hits[h] < x) h++;
      row[i] = h % 2;
    }
    solid.push(row);
  }

  type Span = [number, number, number, number]; // start and end along, start and end across
  const run = (A: number[], B: number[], isSolid: (i: number, j: number) => number): Span[] => {
    const done: Span[] = [];
    const live = new Map<string, Span>();
    for (let i = 0; i < A.length - 1; i++) {
      const now = new Map<string, [number, number]>();
      for (let j = 0; j < B.length - 1; ) {
        if (!isSolid(i, j)) { j++; continue; }
        let k = j;
        while (k < B.length - 1 && isSolid(i, k)) k++;
        if (B[k] - B[j] <= maxThick) now.set(`${j},${k}`, [j, k]);
        j = k;
      }
      for (const [key, span] of live) {
        if (!now.has(key)) { span[1] = i; done.push(span); live.delete(key); }
      }
      for (const [key, [j, k]] of now) if (!live.has(key)) live.set(key, [i, -1, j, k]);
    }
    for (const span of live.values()) { span[1] = A.length - 1; done.push(span); }
    return done;
  };
  const h = run(X, Y, (i, j) => solid[j][i]);
  const v = run(Y, X, (j, i) => solid[j][i]);

  const free = solid.map((r) => Uint8Array.from(r));
  for (const [a, b, c, e] of h) for (let i = a; i < b; i++) for (let j = c; j < e; j++) free[j][i] = 0;
  for (const [a, b, c, e] of v) for (let j = a; j < b; j++) for (let i = c; i < e; i++) free[j][i] = 0;
  const junctions: Box[] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!free[j][i]) continue;
      const stack = [[i, j]];
      free[j][i] = 0;
      const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
      while (stack.length) {
        const [p, q] = stack.pop()!;
        b[0] = Math.min(b[0], X[p]); b[1] = Math.min(b[1], Y[q]);
        b[2] = Math.max(b[2], X[p + 1]); b[3] = Math.max(b[3], Y[q + 1]);
        for (let dq = -1; dq <= 1; dq++) for (let dp = -1; dp <= 1; dp++) {
          if (free[q + dq]?.[p + dp]) { free[q + dq][p + dp] = 0; stack.push([p + dp, q + dq]); }
        }
      }
      junctions.push(b);
    }
  }
  return {
    across: h.map(([a, b, c, e]) => [X[a], Y[c], X[b], Y[e]]),
    upDown: v.map(([a, b, c, e]) => [X[c], Y[a], X[e], Y[b]]),
    junctions,
  };
}

type Kind = "open" | "beam" | "";
type Ln = { x1: number; y1: number; x2: number; y2: number; tone: number; kind: Kind; curved: boolean };

export function traceRooms(plan: PlanVectors, feetPerPoint: number): TraceResult {
  const fail = (reason: string): TraceResult => ({
    status: "unresolved",
    reason: plan.imageCoverage > 0.2 ? `${reason}; most of this sheet is a picture or scan, not CAD linework` : reason,
  });
  if (!(feetPerPoint > 0)) return fail("no confirmed scale");
  const F = 1 / feetPerPoint; // points per foot
  const sqft = feetPerPoint * feetPerPoint;

  // ---- 1. walls -------------------------------------------------------
  let cand = plan.fills
    .filter((f) => f.tone > 0.2 && f.tone < 0.92 && f.rings.reduce((n, r) => n + r.length, 0) < 200)
    .map((f) => {
      const xs = f.rings.flat().map((p) => p[0]);
      const ys = f.rings.flat().map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      return { ...f, thin: Math.min(w, h), long: Math.max(w, h) };
    })
    .filter((f) => f.rings.some((r) => r.length >= 3));
  const isWallLike = (f: { thin: number }) => f.thin >= 0.1 * F && f.thin <= 1.2 * F;
  const onWallLayer = cand.filter((f) => f.layer.includes("WALL"));
  if (onWallLayer.reduce((s, f) => s + f.long, 0) > 100 * F) cand = onWallLayer;
  const runByTone = new Map<number, number>();
  for (const f of cand) if (isWallLike(f)) runByTone.set(f.tone, (runByTone.get(f.tone) ?? 0) + f.long);
  const [tone, run] = [...runByTone].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  if (run < 100 * F) return fail("fewer than 100 ft of filled walls found");

  const wallPaths = cand
    .filter((f) => f.tone === tone && f.thin <= 1.2 * F)
    // each fill is resolved on its own first, so opposite windings add up
    .flatMap((f) => grow(union(f.rings.map(toPath), f.evenOdd ? FillRule.EvenOdd : FillRule.NonZero).filter((r) => r.length >= 3), 0.06));
  // drop loose posts and window mullions
  const loose = pieces(wallPaths).filter((s) => {
    const [a, b, c, d] = boundsOf(s.outer);
    return Math.max(c - a, d - b) > 0.75 * F;
  });
  if (!loose.length) return fail("no wall-sized shapes found");
  // the building is the largest group of walls less than 10 ft apart
  const groups = pieces(loose.flatMap((s) => grow([s.outer], 5 * F, JoinType.Round)))
    .filter((g) => !g.nested)
    .sort((a, b) => solidArea(b) - solidArea(a));
  const inGroup = (s: Shape, g: Shape) =>
    insidePath(s.outer[0].x, s.outer[0].y, g.outer) && !g.holes.some((h) => insidePath(s.outer[0].x, s.outer[0].y, h));
  const building = loose.filter((s) => inGroup(s, groups[0]));
  const untraced = groups.slice(1).filter((g) => solidArea(g) / (S * S) > 100 * F * F).map((g) => boundsOf(g.outer));
  const net = building.flatMap((s) => [s.outer, ...s.holes]);

  // ---- 2. openings ----------------------------------------------------
  const { across, upDown, junctions } = strips(net, 1.1 * F);
  const allWalls = [...across, ...upDown, ...junctions];
  const lines: Ln[] = plan.lines
    .filter((l) => !/DIM|TEXT|NOTE/.test(l.layer))
    .map((l) => ({
      x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, tone: l.tone, curved: l.curved,
      kind: /DOOR|WIND|GLAZ|OPENING/.test(l.layer) ? "open" : l.layer.includes("BEAM") ? "beam" : "",
    }));
  const flip = (r: Box): Box => [r[1], r[0], r[3], r[2]];
  const openings = [
    ...findOpenings(across, junctions, allWalls, lines, F),
    ...findOpenings(
      upDown.map(flip), junctions.map(flip), allWalls.map(flip),
      lines.map((l) => ({ ...l, x1: l.y1, y1: l.x1, x2: l.y2, y2: l.x2 })), F,
    ).map((o) => ({ ...o, axis: "v" as const, box: flip(o.box) })),
  ];
  if (!openings.length) return fail("no doors, windows or cased openings could be matched to the walls");

  // ---- 3. rooms -------------------------------------------------------
  const solid = pieces([...net, ...openings.map((o) => boxPath(o.box, 0.08))]);
  const rooms: TracedRoom[] = [];
  for (const part of solid) {
    for (const hole of part.holes) {
      // a separate walled island (a closet block) inside this room is not
      // part of its floor; a loose wall stub is left in, as measured by hand
      const islands = solid.filter((s) => s !== part && s.holes.length && insidePath(s.outer[0].x, s.outer[0].y, hole));
      const direct = islands.filter((s) => !islands.some((o) => o !== s && insidePath(s.outer[0].x, s.outer[0].y, o.outer)));
      const a = (Math.abs(area(hole)) - direct.reduce((t, s) => t + Math.abs(area(s.outer)), 0)) / (S * S) * sqft;
      if (a > 1) rooms.push({ polygon: toPts(hole), areaSqft: a });
    }
  }
  const outside = solid.filter((s) => !s.nested);
  const shellSqft = (outside.reduce((t, s) => t + Math.abs(area(s.outer)), 0) / (S * S)) * sqft;
  if (shellSqft < 300) return fail(`only ${Math.round(shellSqft)} sf closed up`);
  if (shellSqft < 0.4 * hullArea(net) * sqft) return fail("walls were found but most of the plan did not close up");

  return { status: "traced", rooms, walls: allWalls, openings, shellSqft, shell: outside.map((s) => toPts(s.outer)), untraced };
}

function solidArea(s: Shape): number {
  return Math.abs(area(s.outer)) - s.holes.reduce((t, h) => t + Math.abs(area(h)), 0);
}

/** Openings in walls that run along x. Callers flip x/y for the others. */
function findOpenings(walls: Box[], junctions: Box[], all: Box[], lines: Ln[], F: number): ClosedOpening[] {
  const out: ClosedOpening[] = [];
  const m = 0.3;
  [...walls, ...junctions].forEach(([a, y0, b, y1], idx) => {
    const corner = idx >= walls.length;
    if (Math.min(b - a, y1 - y0) < 0.05 * F || y1 - y0 < 0.2 * F) return;
    for (const [dir, x] of [[1, b], [-1, a]]) {
      const [s0, s1] = [x + dir * m, x + dir * 2 * m].sort((p, q) => p - q);
      const inLine = (r: Box) => r[1] < y1 - m && r[3] > y0 + m;
      if (all.some((r) => r[0] < s1 && r[2] > s0 && inLine(r))) continue; // wall carries on
      const face = (r: Box) => (dir === 1 ? r[0] : r[2]);
      let k = Infinity;
      for (const r of all) if (inLine(r) && (face(r) - x) * dir > m && Math.abs(face(r) - x) < Math.abs(k - x)) k = face(r);
      if (!Number.isFinite(k)) continue;
      const [p, q] = x < k ? [x, k] : [k, x];
      const w = q - p;
      if (w > 20 * F) continue;

      type Iv = [number, number];
      const rows = new Map<number, Iv[]>();
      const beams = new Map<number, Iv[]>();
      const gray: Iv[] = [];
      const tagged: Iv[] = [];
      const add = (map: Map<number, Iv[]>, y: number, iv: Iv) => {
        const key = Math.round(y * 2);
        map.set(key, [...(map.get(key) ?? []), iv]);
      };
      for (const l of lines) {
        const lo = Math.max(Math.min(l.x1, l.x2), p);
        const hi = Math.min(Math.max(l.x1, l.x2), q);
        if (Math.abs(l.y1 - l.y2) >= 0.15 || hi <= lo || l.y1 < y0 - 0.1 * F || l.y1 > y1 + 0.1 * F) continue;
        if (l.kind === "open") tagged.push([lo, hi]);
        if (l.kind === "beam") add(beams, l.y1, [lo, hi]);
        else if (l.tone < 0.3) add(rows, l.y1, [lo, hi]);
        else gray.push([lo, hi]);
      }
      const cover = (iv: Iv[]) => {
        let t = 0;
        let end = p;
        for (const [lo, hi] of [...iv].sort((u, v) => u[0] - v[0] || u[1] - v[1])) {
          if (hi > end) { t += hi - Math.max(lo, end); end = hi; }
        }
        return t / w;
      };
      // several short dashes spread across the whole gap
      const dashed = (iv: Iv[]) => {
        const s = [...iv].sort((u, v) => u[0] - v[0] || u[1] - v[1]);
        if (s.length < 3 || cover(s) <= 0.4) return false;
        return s[0][0] - p < 0.8 * F && q - s[s.length - 1][1] < 0.8 * F && s.slice(1).every((v, i) => v[0] - s[i][1] < 0.8 * F);
      };
      const fullLines = [...rows.values()].filter((v) => cover(v) > 0.85).length;
      let header = cover(gray) > 0.4 || [...rows.values()].some((v) => cover(v) <= 0.85 && dashed(v));
      // a ceiling beam counts only between two matching wall ends
      const matching = () => walls.some((r) => Math.abs(face(r) - k) < 1 && Math.abs(r[1] - y0) < 1.5 && Math.abs(r[3] - y1) < 1.5);
      if (!header && [...beams.values()].some((v) => dashed(v) || cover(v) > 0.85) && matching()) header = true;
      const onLayer = cover(tagged) > 0.2;

      let evidence: string | null = null;
      if (header) evidence = "header";
      else if (onLayer) evidence = "door/window layer";
      else if (corner) evidence = fullLines >= 2 ? "glass" : null; // a corner or tee is not a free end
      else if (fullLines) evidence = "window/door line";
      else if (w <= 6.6 * F && hasLeaf(lines, p, q, y0, y1, F)) evidence = "door leaf";
      if (evidence) out.push({ box: [p - 0.6, y0, q + 0.6, y1], axis: "h", evidence, widthFt: w / F });
    }
  });
  return out;
}

/** A door leaf or swing arc that starts at either jamb and leaves the wall. */
function hasLeaf(lines: Ln[], p: number, q: number, y0: number, y1: number, F: number): boolean {
  const w = q - p;
  return lines.some((l) => {
    if (l.tone > 0.3) return false;
    const len = Math.hypot(l.x2 - l.x1, l.y2 - l.y1);
    const ends = [[l.x1, l.y1, l.x2, l.y2], [l.x2, l.y2, l.x1, l.y1]];
    if (l.curved) {
      if (len <= 0.2 * w || len >= 1.5 * w) return false;
      return ends.some(([hx, hy, , ty]) =>
        Math.min(Math.abs(hx - p), Math.abs(hx - q)) < 0.35 * F && hy > y0 - 0.35 * F && hy < y1 + 0.35 * F && !(ty > y0 - 0.3 * F && ty < y1 + 0.3 * F));
    }
    if (len <= 0.38 * w || len >= 1.1 * w || len < 0.8 * F) return false;
    if (Math.min(Math.abs(l.x2 - l.x1), Math.abs(l.y2 - l.y1)) < 0.25 * len) return false; // a wall line, not a swung door
    return ends.some(([hx, hy, tx]) =>
      hy > y0 - 0.3 * F && hy < y1 + 0.3 * F && ((Math.abs(hx - p) < 0.3 * F && tx > hx) || (Math.abs(hx - q) < 0.3 * F && tx < hx)));
  });
}
