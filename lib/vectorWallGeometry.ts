// True-vector room geometry - supersedes lib/rasterRoomGeometry.ts as the
// primary method (2026-12-27, per the Summit Takeoff Output Standard's
// Rule 1: "Trace, never paint. Areas are closed shapes built from the
// drafter's lines. Pixel fills are banned."). The raster module rendered
// the PDF to a bitmap and re-derived wall shapes from pixel color
// analysis; even though its FINAL output was a true polygon, the
// INTERMEDIATE process was pixel-based. This module never rasterizes at
// all - it reads the PDF's own content stream directly.
//
// Confirmed against the real Schneider sheets (A3.0 and A3.1, scored
// room-by-room against both golden takeoffs) - never assumed. The model:
// walls are the gray (#a4a4a4) FILLED shapes, traced straight from the
// PDF's own fill rings, and every black line is only ever EVIDENCE for
// closing an opening, never wall. That is exactly the raster module's
// model (only wall tone was wall), just traced instead of painted.
//
// Dead ends worth recording so they aren't re-walked:
//
// - Exterior walls looked like they were drawn differently - the gray
//   network alone falls into ~50 disconnected pieces - so black double
//   lines (two parallel strokes a wall-thickness apart) were added as a
//   second wall type. Wrong diagnosis: every real wall on both sheets,
//   exterior included, has a gray core (exterior walls are gray piers
//   between windows plus a separate black veneer band outside), and the
//   "fragmentation" was simply unclosed doors and windows. Treating black
//   double lines as walls turned shower curbs, glass enclosures and
//   cabinet faces into walls (Master Bath came out at 81% of golden, upper
//   Bath #3 at 56%); gray-only put every bathroom within 0.1%.
// - A house's wall network is NOT one connected loop - it is split at
//   every door and open passage. Keeping only the "largest connected
//   component" and bridging endpoint gaps under 2ft only appeared to work
//   because dimension lines and the bridges stitched straight across real
//   doorways, arbitrarily. Openings are closed only on drawn evidence
//   (findOpenings). Genuine CAD noise at junctions (measured: almost every
//   gap is 0 or under 0.1ft) is sealed by a 0.1ft morphological close in
//   vector space, the analog of the raster module's dilate/erode.
// - Dashed headers use no native PDF dash operator (zero setDash calls on
//   the page): a dashed header is a run of 0.5ft gray fragments with
//   0.25ft gaps, drawn on BOTH faces of the wall band (confirmed on the
//   Foyer/Hallway header, y=51.79 and 52.08ft, exactly the adjoining
//   0.29ft wall). They share the gray fill color as STROKES, so only fill
//   rings - never gray strokes - may be read as wall.
// - Wall thickness cannot be taken from stroke width on this exporter
//   (neither raw width nor width scaled by the tracked CTM reproduced the
//   validated wall thickness - off ~17x and ~9x, in opposite directions).
//   Nothing here needs it: fill rings carry their own real shape.
// - The parser originally did not flush on moveTo or close on closePath,
//   so any multi-subpath fill (e.g. a sheet border frame) was corrupted
//   into one self-intersecting ring. Fixed to match lib/pdfRoomGeometry.ts.
// - The union of these shapes (hundreds of exactly-touching axis-aligned
//   rectangles meeting at T-junctions) crashed the `polygon-clipping`
//   package (0.15.7, the latest release) on both real sheets through 6
//   different mitigations - its sweep line loses track of a segment on
//   this kind of geometry because the noise comes from its OWN internal
//   arithmetic. Replaced with `clipper-lib` (a JS port of Angus Johnson's
//   Clipper, integer coordinates internally), which handles the same
//   input without failing; its PolyTree gives the building outline with
//   every enclosed room as a hole in one pass.
//
// Pure (no network/DB/OCR) except `parseWallGeometry`, which reads the
// PDF's own operator list (pdfjs) - matching lib/pdfRoomGeometry.ts's
// existing "server-only, never import from a 'use client' module" rule.
import ClipperLib from "clipper-lib";

export type Ring = [number, number][];
export type Polygon = Ring[];
export type MultiPolygon = Polygon[];
export type Box = { x0: number; y0: number; x1: number; y1: number };

// -----------------------------------------------------------------------
// 1. Parse the PDF's own vector content: fill paths (for wall-color
//    detection) and stroke segments (color + device-space width +
//    endpoints), all in page POINTS. toFeet converts once, at the point a
//    caller supplies lib/scaleGate.ts's confirmed feet-per-point ratio.
// -----------------------------------------------------------------------

export type FillPath = { color: string; rings: [number, number][][] };
export type StrokeSegment = { x1: number; y1: number; x2: number; y2: number; color: string; widthPt: number };

export type ParsedWallGeometry = {
  fillPaths: FillPath[];
  strokeSegments: StrokeSegment[];
  widthPt: number;
  heightPt: number;
};

type Mat = [number, number, number, number, number, number];
const matMul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const matApply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// Same literal-specifier lazy import as lib/pdfRoomGeometry.ts (see its
// comment for why Turbopack needs exactly this form).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pdfjsPromise: Promise<any> | null = null;
function loadPdfjs() {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

// Paint-type codes from pdfjs's own OPS enum (constructPath's first arg) -
// not exported by pdfjs-dist's public types, so named here explicitly.
// Confirmed against the installed pdfjs-dist version's own source.
const PAINT = { stroke: 20, closeStroke: 21, fill: 22, eoFill: 23, fillStroke: 24, eoFillStroke: 25, closeFillStroke: 26, closeEOFillStroke: 27 };
const STROKE_PAINTS = new Set([PAINT.stroke, PAINT.closeStroke, PAINT.fillStroke, PAINT.eoFillStroke, PAINT.closeFillStroke, PAINT.closeEOFillStroke]);
const FILL_PAINTS = new Set([PAINT.fill, PAINT.eoFill, PAINT.fillStroke, PAINT.eoFillStroke, PAINT.closeFillStroke, PAINT.closeEOFillStroke]);

export async function parseWallGeometry(pdfBuffer: Buffer, pageNumber: number): Promise<ParsedWallGeometry> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBuffer) }).promise;
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const widthPt = viewport.width;
    const heightPt = viewport.height;

    const ops = await page.getOperatorList();
    const OPS = pdfjs.OPS;

    let ctm: Mat = [...(viewport.transform as Mat)];
    const stack: Mat[] = [];
    let strokeColor = "#000000";
    let fillColor = "#000000";
    let lineWidth = 1;

    const fillPaths: FillPath[] = [];
    const strokeSegments: StrokeSegment[] = [];

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = stack.pop() ?? ctm;
      } else if (fn === OPS.transform) {
        ctm = matMul(ctm, args as Mat);
      } else if (fn === OPS.setLineWidth) {
        lineWidth = args[0] as number;
      } else if (fn === OPS.setStrokeRGBColor) {
        strokeColor = String(args[0]);
      } else if (fn === OPS.setFillRGBColor) {
        fillColor = String(args[0]);
      } else if (fn === OPS.constructPath) {
        const paintOp = args[0] as number;
        const packedList = args[1] as Array<Record<number, number>>;
        const scale = Math.hypot(ctm[0], ctm[1]);
        const widthPt = Math.max(0, lineWidth * scale);
        const doStroke = STROKE_PAINTS.has(paintOp);
        const doFill = FILL_PAINTS.has(paintOp);
        if (!doStroke && !doFill) continue;

        for (const packed of packedList) {
          const keys = Object.keys(packed).map(Number).sort((a, b) => a - b);
          const buf = keys.map((k) => packed[k]);
          let j = 0;
          let start: [number, number] | null = null;
          let pts: [number, number][] = [];

          const flush = () => {
            if (pts.length >= 2) {
              if (doFill) fillPaths.push({ color: fillColor, rings: [pts] });
              if (doStroke) {
                for (let k = 0; k + 1 < pts.length; k++) {
                  strokeSegments.push({ x1: pts[k][0], y1: pts[k][1], x2: pts[k + 1][0], y2: pts[k + 1][1], color: strokeColor, widthPt });
                }
              }
            }
            pts = [];
          };

          while (j < buf.length) {
            const cmd = buf[j++];
            if (cmd === 0) {
              // moveTo starts a new subpath - one constructPath call can
              // draw several disjoint shapes, and treating them as one ring
              // corrupts both area and bbox.
              flush();
              const p = matApply(ctm, buf[j], buf[j + 1]);
              j += 2;
              start = p;
              pts.push(p);
            } else if (cmd === 1) {
              pts.push(matApply(ctm, buf[j], buf[j + 1]));
              j += 2;
            } else if (cmd === 2) {
              j += 4;
              pts.push(matApply(ctm, buf[j], buf[j + 1]));
              j += 2;
            } else if (cmd === 3) {
              if (start) pts.push(start);
            } else {
              j++;
            }
          }
          flush();
        }
      }
    }

    return { fillPaths, strokeSegments, widthPt, heightPt };
  } finally {
    await doc.destroy();
  }
}

export type FtSegment = { x1: number; y1: number; x2: number; y2: number; color: string; widthFt: number };

export function toFeet(segments: StrokeSegment[], feetPerPoint: number): FtSegment[] {
  return segments.map((s) => ({
    x1: s.x1 * feetPerPoint,
    y1: s.y1 * feetPerPoint,
    x2: s.x2 * feetPerPoint,
    y2: s.y2 * feetPerPoint,
    color: s.color,
    widthFt: s.widthPt * feetPerPoint,
  }));
}

// -----------------------------------------------------------------------
// 2. Find the wall color from FILL paths (a cleaner signal than stroke
//    color: fills on an architectural sheet are almost always either a
//    structural fill or a masking/background rectangle - not dimension
//    strings, hatching, or text). Found from the sheet's own data, never
//    hardcoded.
// -----------------------------------------------------------------------

function shoelaceArea(ring: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}

export function findWallFillColor(fillPaths: FillPath[], pageWidthPt: number, pageHeightPt: number): string | null {
  const pageArea = pageWidthPt * pageHeightPt;
  const areasByColor = new Map<string, number[]>();
  for (const f of fillPaths) {
    const area = f.rings.reduce((s, r) => s + shoelaceArea(r), 0);
    // exclude a near-page-covering background/border fill and degenerate
    // zero-area paths
    if (area <= 0 || area >= pageArea * 0.5) continue;
    if (!areasByColor.has(f.color)) areasByColor.set(f.color, []);
    areasByColor.get(f.color)!.push(area);
  }

  // The wall color is used in MANY separate places with a fairly
  // CONSISTENT typical size - unlike a background/legend-box masking
  // color (used only a handful of times) or an incidental large one-off
  // fill (a logo, a title-block graphic), which would otherwise dominate
  // a simple area-sum. median*count is robust to one outlier-sized shape;
  // the count floor (>=20% of the highest count for any color) excludes a
  // color used only a few times (a masking rectangle behind a schedule,
  // confirmed on the real sheet at just 15 instances) even if large.
  let maxCount = 0;
  for (const areas of areasByColor.values()) maxCount = Math.max(maxCount, areas.length);

  let bestColor: string | null = null;
  let bestScore = -1;
  for (const [color, areas] of areasByColor) {
    if (areas.length < maxCount * 0.2) continue;
    const sorted = [...areas].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const score = median * areas.length;
    if (score > bestScore) {
      bestScore = score;
      bestColor = color;
    }
  }
  return bestColor;
}

// -----------------------------------------------------------------------
// 3. Wall model: the wall-color fill rings, exactly as drawn. `pieces`
//    are their axis-aligned bounding boxes, which opening analysis runs
//    along. Black lines are never walls here - only evidence (section 4).
// -----------------------------------------------------------------------

const AXIS_TOL_FT = 0.05;
const isHorizontal = (s: { y1: number; y2: number }) => Math.abs(s.y2 - s.y1) < AXIS_TOL_FT;
const isVertical = (s: { x1: number; x2: number }) => Math.abs(s.x2 - s.x1) < AXIS_TOL_FT;

function boxRing(b: Box): Ring {
  return [
    [b.x0, b.y0],
    [b.x1, b.y0],
    [b.x1, b.y1],
    [b.x0, b.y1],
  ];
}

export type WallModel = { rings: Ring[]; pieces: Box[] };

export function buildWallModel(fillPaths: FillPath[], wallColor: string, feetPerPoint: number): WallModel {
  const rings: Ring[] = [];
  const pieces: Box[] = [];
  for (const f of fillPaths) {
    if (f.color !== wallColor) continue;
    for (const r of f.rings) {
      const ring: Ring = r.map(([x, y]) => [x * feetPerPoint, y * feetPerPoint]);
      if (ring.length < 3 || shoelaceArea(ring) <= 1e-6) continue;
      rings.push(ring);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of ring) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      pieces.push({ x0, y0, x1, y1 });
    }
  }
  return { rings, pieces };
}

// -----------------------------------------------------------------------
// 4. Close openings - a port of lib/rasterRoomGeometry.ts's closeOpenings
//    rules (which delivered all 18 A3.0 rooms within 5% of the golden
//    takeoff) from pixel masks to real geometry. From every free end of a
//    wall run, shoot along the wall's own line to the next wall; close the
//    gap only when the drawing shows real evidence in it - a dashed
//    header, lines spanning the gap, a door leaf at a jamb, or (new here)
//    a stair flight on one side. Never a blanket "close any gap under X".
// -----------------------------------------------------------------------

export type OpeningEvidence = "header" | "glass line" | "header/window" | "window/door line" | "door leaf" | "stair edge";
export type Opening = { box: Box; why: OpeningEvidence; widthFt: number };

// The raster module's 0.55ft was a morphological-opening size for
// suppressing pixel slivers. Here a piece already runs along an axis when
// it is longer than it is thick, and real door jambs flanked by sidelights
// are 0.5ft (confirmed: the A3.0 front door), so the floor is lower.
const MIN_RUN_LENGTH_FT = 0.3;
const MAX_RUN_THICKNESS_FT = 0.75;
const MAX_OPENING_FT = 20;
const MAX_DOOR_LEAF_OPENING_FT = 6.6;
const FREE_END_PROBE_FT = 0.1;
const CORNER_PROBE_FT = 0.25;
const EVIDENCE_BAND_PAD_FT = 0.15;
const DASH_MAX_LENGTH_FT = 1;
const LEAF_MIN_LENGTH_FT = 0.8;
const LEAF_JAMB_REACH_FT = 0.6;
// Measured on both real floors: treads 0.83-0.84ft apart.
const STAIR_TREAD_MIN_SPACING_FT = 0.7;
const STAIR_TREAD_MAX_SPACING_FT = 1.1;
const STAIR_SPACING_TOLERANCE_FT = 0.1;
const STAIR_MIN_TREADS = 3;
const STAIR_FIRST_TREAD_REACH_FT = 1.5;

// Everything below runs in an axis frame: `a` is along the run, `c` is
// across it - horizontal runs are (x, y), vertical runs are (y, x).
type AxisBox = { a0: number; a1: number; c0: number; c1: number };
type AxisSeg = { a0: number; a1: number; c: number; src: FtSegment };

const toAxisBox = (b: Box, ax: 0 | 1): AxisBox => (ax === 0 ? { a0: b.x0, a1: b.x1, c0: b.y0, c1: b.y1 } : { a0: b.y0, a1: b.y1, c0: b.x0, c1: b.x1 });
const fromAxisBox = (b: AxisBox, ax: 0 | 1): Box => (ax === 0 ? { x0: b.a0, x1: b.a1, y0: b.c0, y1: b.c1 } : { x0: b.c0, x1: b.c1, y0: b.a0, y1: b.a1 });

function strictlyOverlaps(p: AxisBox, q: AxisBox): boolean {
  const eps = 1e-6;
  return p.a0 < q.a1 - eps && q.a0 < p.a1 - eps && p.c0 < q.c1 - eps && q.c0 < p.c1 - eps;
}

// Fraction of [p, q] covered by the union of the given along-axis intervals.
function coverage(intervals: { a0: number; a1: number }[], p: number, q: number): number {
  const clipped = intervals
    .map((iv) => ({ a0: Math.max(p, iv.a0), a1: Math.min(q, iv.a1) }))
    .filter((iv) => iv.a1 > iv.a0)
    .sort((m, n) => m.a0 - n.a0);
  let covered = 0;
  let cursor = p;
  for (const iv of clipped) {
    if (iv.a1 <= cursor) continue;
    covered += iv.a1 - Math.max(cursor, iv.a0);
    cursor = iv.a1;
  }
  return q > p ? covered / (q - p) : 0;
}

// Group along-axis segments by their cross position: one drawn line traced
// as several pieces lands within 0.03ft. Measured from each group's FIRST
// member, never the last - chaining off the last member let a column of
// unrelated text-glyph fragments (~0.008ft apart) bridge two real glass
// lines 0.04ft apart into one group (confirmed: the A3.0 fish-tank wall's
// foyer face read as 1 line instead of 2 and stayed open).
function groupByCross(segs: AxisSeg[]): AxisSeg[][] {
  const sorted = [...segs].sort((m, n) => m.c - n.c);
  const groups: AxisSeg[][] = [];
  for (const s of sorted) {
    const current = groups[groups.length - 1];
    if (current && s.c - current[0].c <= 0.03) current.push(s);
    else groups.push([s]);
  }
  return groups;
}

export function findOpenings(model: WallModel, strokes: FtSegment[], wallColor: string): Opening[] {
  const openings: Opening[] = [];

  const diagonals = strokes.filter((s) => {
    if (s.color !== "#000000") return false;
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    if (len < LEAF_MIN_LENGTH_FT) return false;
    const angle = Math.abs((Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180) / Math.PI) % 90;
    return angle > 20 && angle < 70;
  });

  for (const ax of [0, 1] as const) {
    const pieces = model.pieces.map((b) => toAxisBox(b, ax));
    const alongAxis = (s: FtSegment) => (ax === 0 ? isHorizontal(s) : isVertical(s));
    const toAxisSeg = (s: FtSegment): AxisSeg =>
      ax === 0
        ? { a0: Math.min(s.x1, s.x2), a1: Math.max(s.x1, s.x2), c: (s.y1 + s.y2) / 2, src: s }
        : { a0: Math.min(s.y1, s.y2), a1: Math.max(s.y1, s.y2), c: (s.x1 + s.x2) / 2, src: s };
    const dashes = strokes
      .filter((s) => s.color === wallColor && s.widthFt > 0 && alongAxis(s) && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) <= DASH_MAX_LENGTH_FT)
      .map(toAxisSeg);
    const darks = strokes.filter((s) => s.color === "#000000" && alongAxis(s)).map(toAxisSeg);

    for (const r of pieces) {
      const length = r.a1 - r.a0;
      const thickness = r.c1 - r.c0;
      // A square piece is a post or column - it carries beams both ways, so
      // it runs along both axes (confirmed: the A3.0 back porch's beam jog
      // spans between two 0.46ft square columns and nothing else). The
      // tolerance matters: a drawn square's two sides differ by ~1e-15ft
      // after unit conversion, which silently dropped it from one axis.
      if (length < MIN_RUN_LENGTH_FT || length < thickness - 0.01 || thickness > MAX_RUN_THICKNESS_FT) continue;
      const inset = thickness * 0.25;
      const bandLo = r.c0 + inset;
      const bandHi = r.c1 - inset;

      for (const d of [1, -1] as const) {
        const e = d === 1 ? r.a1 : r.a0;

        const beyond: AxisBox = d === 1 ? { a0: e, a1: e + FREE_END_PROBE_FT, c0: bandLo, c1: bandHi } : { a0: e - FREE_END_PROBE_FT, a1: e, c0: bandLo, c1: bandHi };
        if (pieces.some((p) => p !== r && strictlyOverlaps(p, beyond))) continue; // the wall continues - not a free end

        // A corner: wall right beside this run's end, on either face.
        const tail: [number, number] = d === 1 ? [e - CORNER_PROBE_FT, e] : [e, e + CORNER_PROBE_FT];
        const corner = pieces.some(
          (p) =>
            p !== r &&
            (strictlyOverlaps(p, { a0: tail[0], a1: tail[1], c0: r.c0 - CORNER_PROBE_FT, c1: r.c0 }) ||
              strictlyOverlaps(p, { a0: tail[0], a1: tail[1], c0: r.c1, c1: r.c1 + CORNER_PROBE_FT })),
        );

        let gap = Infinity;
        for (const p of pieces) {
          if (p === r || p.c1 <= bandLo || p.c0 >= bandHi) continue;
          const dist = d === 1 ? p.a0 - e : e - p.a1;
          if (dist > 0.01 && dist < gap) gap = dist;
        }
        if (gap > MAX_OPENING_FT) continue;
        const p = d === 1 ? e : e - gap;
        const q = d === 1 ? e + gap : e;

        const padLo = r.c0 - EVIDENCE_BAND_PAD_FT;
        const padHi = r.c1 + EVIDENCE_BAND_PAD_FT;
        const hdr = coverage(
          dashes.filter((s) => s.c >= padLo && s.c <= padHi),
          p,
          q,
        );

        let lines = 0;
        let part = 0;
        for (const group of groupByCross(darks.filter((s) => s.c >= padLo && s.c <= padHi && s.a1 > p && s.a0 < q))) {
          const cov = coverage(group, p, q);
          part = Math.max(part, cov);
          const c = group[0].c;
          if (cov > 0.8 && c >= r.c0 - 0.05 && c <= r.c1 + 0.05) lines++;
        }

        let why: OpeningEvidence | null = null;
        if (corner) {
          if (hdr > 0.45 && hdr < 0.9 && lines === 0 && !(part > 0.3 && part < 0.7)) why = "header";
          else if (lines >= 2) why = "glass line";
        } else {
          if (hdr > 0.45) why = "header/window";
          else if (lines >= 2 || (lines >= 1 && gap > 2)) why = "window/door line";
          else if (gap <= MAX_DOOR_LEAF_OPENING_FT && hasDoorLeaf(diagonals, ax, p, q, r.c0, r.c1)) why = "door leaf";
        }
        if (!why && isStairEdge(darks, p, q, r.c0, r.c1)) why = "stair edge";

        if (why) openings.push({ box: fromAxisBox({ a0: p, a1: q, c0: r.c0, c1: r.c1 }, ax), why, widthFt: gap });
      }
    }
  }

  return openings;
}

// A stair flight is a run of evenly spaced parallel treads. When one side of
// a gap is the top or bottom of a flight, the gap is the stair's edge - the
// golden takeoffs split Stairs from the hall exactly there on both floors.
// The raster module only closed these by accident: the thin top-nosing
// line rasterized into its "dash" tone range and read as a header.
function isStairEdge(darks: AxisSeg[], p: number, q: number, c0: number, c1: number): boolean {
  const reach = STAIR_FIRST_TREAD_REACH_FT + STAIR_TREAD_MAX_SPACING_FT * STAIR_MIN_TREADS;
  const treads = groupByCross(darks.filter((s) => s.a1 > p && s.a0 < q && s.c > c0 - reach && s.c < c1 + reach))
    .filter((group) => coverage(group, p, q) >= 0.8)
    .map((group) => group[0].c);
  for (const side of [-1, 1] as const) {
    const distances = treads
      .filter((c) => (side === 1 ? c > c1 : c < c0))
      .map((c) => (side === 1 ? c - c1 : c0 - c))
      .sort((m, n) => m - n);
    if (distances.length < STAIR_MIN_TREADS || distances[0] > STAIR_FIRST_TREAD_REACH_FT) continue;
    const spacing = distances[1] - distances[0];
    if (spacing < STAIR_TREAD_MIN_SPACING_FT || spacing > STAIR_TREAD_MAX_SPACING_FT) continue;
    let treadCount = 2;
    for (let i = 2; i < distances.length && Math.abs(distances[i] - distances[i - 1] - spacing) <= STAIR_SPACING_TOLERANCE_FT; i++) treadCount++;
    if (treadCount >= STAIR_MIN_TREADS) return true;
  }
  return false;
}

// A door leaf is a diagonal stroke hinged at either jamb (confirmed on the
// real sheet: plain black diagonals, no arcs used for the leaf itself). A
// single door's leaf is about as long as the opening; each leaf of a
// double door is about half (confirmed: the A3.0 closet doors are two
// 2.00ft leaves across a 4.00ft opening) - the raster module's ray test
// accepted anything covering ~0.3 of the width for the same reason.
function hasDoorLeaf(diagonals: FtSegment[], ax: 0 | 1, p: number, q: number, c0: number, c1: number): boolean {
  const width = q - p;
  for (const s of diagonals) {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    if (len < width * 0.4 || len > width * 1.3) continue;
    for (const [x, y] of [
      [s.x1, s.y1],
      [s.x2, s.y2],
    ]) {
      const a = ax === 0 ? x : y;
      const c = ax === 0 ? y : x;
      const nearJamb = Math.abs(a - p) <= LEAF_JAMB_REACH_FT || Math.abs(a - q) <= LEAF_JAMB_REACH_FT;
      if (nearJamb && c >= c0 - LEAF_JAMB_REACH_FT && c <= c1 + LEAF_JAMB_REACH_FT) return true;
    }
  }
  return false;
}

// -----------------------------------------------------------------------
// 5. Trace rooms: union every wall ring and every closed opening, close
//    the tiny junction gaps CAD drafting leaves behind, and read each
//    enclosed room straight off the union's holes.
// -----------------------------------------------------------------------

// clipper-lib requires integer coordinates (that's the source of its
// robustness); 1/1000 ft is roughly 1/80in, far finer than any real
// measurement here.
const CLIPPER_SCALE = 1000;
// Measured on the real sheet: nearly every wall junction gap is exactly 0
// or under 0.1ft. A close of this radius seals those (gaps under 0.2ft)
// while staying an order of magnitude below the narrowest real opening.
const JUNCTION_CLOSE_FT = 0.1;

const toClipperPath = (ring: Ring): ClipperLib.IntPoint[] => ring.map(([x, y]) => ({ X: Math.round(x * CLIPPER_SCALE), Y: Math.round(y * CLIPPER_SCALE) }));
const fromClipperPath = (path: ClipperLib.IntPoint[]): Ring => path.map((p) => [p.X / CLIPPER_SCALE, p.Y / CLIPPER_SCALE] as [number, number]);

function offsetPaths(paths: ClipperLib.Paths, deltaFt: number): ClipperLib.Paths {
  const co = new ClipperLib.ClipperOffset(2, 0.25);
  co.AddPaths(paths, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const out: ClipperLib.Paths = [];
  co.Execute(out, deltaFt * CLIPPER_SCALE);
  return out;
}

export type TracedRoom = { ring: Ring; areaSqft: number };
export type RoomTrace = { wallPolygon: MultiPolygon; rooms: TracedRoom[] };

export function traceRooms(model: WallModel, openings: Opening[]): RoomTrace {
  const input = [...model.rings, ...openings.map((o) => boxRing(o.box))].map(toClipperPath);
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(input, ClipperLib.PolyType.ptSubject, true);
  const unioned: ClipperLib.Paths = [];
  clipper.Execute(ClipperLib.ClipType.ctUnion, unioned, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);

  const closed = offsetPaths(offsetPaths(unioned, JUNCTION_CLOSE_FT), -JUNCTION_CLOSE_FT);
  const cleaner = new ClipperLib.Clipper();
  cleaner.AddPaths(closed, ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  cleaner.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);

  const wallPolygon: MultiPolygon = [];
  const rooms: TracedRoom[] = [];
  // Only holes directly in a top-level outline are rooms. A hole inside an
  // island (a tub or appliance outline sitting within a room) is not.
  const walk = (node: ClipperLib.PolyNode, topLevel: boolean) => {
    if (!node.IsHole() && node.Contour().length > 0) {
      const polygon: Polygon = [fromClipperPath(node.Contour())];
      for (const child of node.Childs()) {
        if (!child.IsHole() || child.Contour().length === 0) continue;
        const ring = fromClipperPath(child.Contour());
        polygon.push(ring);
        if (topLevel) rooms.push({ ring, areaSqft: shoelaceArea(ring) });
      }
      wallPolygon.push(polygon);
    }
    for (const child of node.Childs()) walk(child, false);
  };
  for (const child of tree.Childs()) walk(child, true);

  return { wallPolygon, rooms };
}

export function traceVectorRooms(parsed: ParsedWallGeometry, feetPerPoint: number): { wallColor: string; model: WallModel; openings: Opening[]; trace: RoomTrace } | null {
  const wallColor = findWallFillColor(parsed.fillPaths, parsed.widthPt, parsed.heightPt);
  if (!wallColor) return null;
  const strokes = toFeet(parsed.strokeSegments, feetPerPoint);
  const model = buildWallModel(parsed.fillPaths, wallColor, feetPerPoint);
  const openings = findOpenings(model, strokes, wallColor);
  return { wallColor, model, openings, trace: traceRooms(model, openings) };
}

// -----------------------------------------------------------------------
// 6. Open-sided porches. A porch has no enclosing walls: one side is the
//    house, the others are a slab-edge line (and often a beam between
//    columns). Wall flood-fill either leaks the porch into the page
//    background or, when a beam closes as a header, measures to the beam
//    instead of the slab. FIX-ROOM-TAKEOFF: trace the slab edge and mark
//    the region UNRESOLVED. Never invent a wall that is not drawn.
// -----------------------------------------------------------------------

export type TracedPorch = { ring: Ring; areaSqft: number };

const SLAB_MIN_LENGTH_FT = 2;
const SLAB_CONNECT_FT = 0.35;
const SLAB_THICKNESS_FT = 0.08;
const TICK_MAX_LEN_FT = 0.6;
const PORCH_MIN_SQFT = 6;

function ringBox(ring: Ring): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
}

function pointNearBox(x: number, y: number, b: Box, pad: number): boolean {
  return x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
}

function segmentLength(s: FtSegment): number {
  return Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
}

function isAxisAligned(s: FtSegment): boolean {
  return isHorizontal(s) || isVertical(s);
}

// A dimension line carries a tick (short stroke) at each end. Slab edges
// do not. Exclude ticked lines so a dimension string cannot become a
// porch boundary.
function hasTickAt(strokes: FtSegment[], x: number, y: number): boolean {
  return strokes.some((s) => {
    if (s.color !== "#000000") return false;
    const len = segmentLength(s);
    if (len > TICK_MAX_LEN_FT || len < 0.05) return false;
    const d1 = Math.hypot(s.x1 - x, s.y1 - y);
    const d2 = Math.hypot(s.x2 - x, s.y2 - y);
    return Math.min(d1, d2) <= 0.25;
  });
}

function isDimensionLike(s: FtSegment, strokes: FtSegment[]): boolean {
  return hasTickAt(strokes, s.x1, s.y1) && hasTickAt(strokes, s.x2, s.y2);
}

function strokeBox(s: FtSegment, thickness: number): Box {
  if (isHorizontal(s)) {
    const y = (s.y1 + s.y2) / 2;
    return { x0: Math.min(s.x1, s.x2), x1: Math.max(s.x1, s.x2), y0: y - thickness / 2, y1: y + thickness / 2 };
  }
  const x = (s.x1 + s.x2) / 2;
  return { x0: x - thickness / 2, x1: x + thickness / 2, y0: Math.min(s.y1, s.y2), y1: Math.max(s.y1, s.y2) };
}

function endpointsTouchBuilding(s: FtSegment, building: Box[], pad: number): boolean {
  return building.some((b) => pointNearBox(s.x1, s.y1, b, pad) || pointNearBox(s.x2, s.y2, b, pad));
}

function endpointsTouchStroke(s: FtSegment, others: FtSegment[], pad: number): boolean {
  return others.some((o) => {
    if (o === s) return false;
    return (
      Math.hypot(s.x1 - o.x1, s.y1 - o.y1) <= pad ||
      Math.hypot(s.x1 - o.x2, s.y1 - o.y2) <= pad ||
      Math.hypot(s.x2 - o.x1, s.y2 - o.y1) <= pad ||
      Math.hypot(s.x2 - o.x2, s.y2 - o.y2) <= pad
    );
  });
}

function buildingBoxes(model: WallModel, openings: Opening[], rooms: TracedRoom[]): Box[] {
  return [...model.pieces, ...openings.map((o) => o.box), ...rooms.map((r) => ringBox(r.ring))];
}

function interiorPoint(ring: Ring): [number, number] {
  let x = 0, y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  const cx = x / ring.length;
  const cy = y / ring.length;
  if (pointInRing(cx, cy, ring)) return [cx, cy];
  const box = ringBox(ring);
  for (const steps of [6, 12]) {
    for (let i = 1; i < steps; i++) {
      for (let j = 1; j < steps; j++) {
        const gx = box.x0 + ((box.x1 - box.x0) * i) / steps;
        const gy = box.y0 + ((box.y1 - box.y0) * j) / steps;
        if (pointInRing(gx, gy, ring)) return [gx, gy];
      }
    }
  }
  return [cx, cy];
}

function pointInRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function slabEdgeCandidates(strokes: FtSegment[], building: Box[]): FtSegment[] {
  const raw = strokes.filter((s) => {
    if (s.color !== "#000000" || !isAxisAligned(s)) return false;
    if (segmentLength(s) < SLAB_MIN_LENGTH_FT) return false;
    if (isDimensionLike(s, strokes)) return false;
    // Must sit outside the wall pieces (a slab edge is not a wall face).
    const midX = (s.x1 + s.x2) / 2;
    const midY = (s.y1 + s.y2) / 2;
    const insideWall = building.some((b) => pointNearBox(midX, midY, b, -0.02));
    return !insideWall;
  });
  // Keep a stroke only if it touches the building or another kept stroke,
  // grown to a fixed point so a three-sided slab loop stays together.
  const kept = raw.filter((s) => endpointsTouchBuilding(s, building, SLAB_CONNECT_FT));
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of raw) {
      if (kept.includes(s)) continue;
      if (endpointsTouchStroke(s, kept, SLAB_CONNECT_FT) || endpointsTouchBuilding(s, building, SLAB_CONNECT_FT)) {
        kept.push(s);
        grew = true;
      }
    }
  }
  return kept;
}

function allHoles(model: WallModel, openings: Opening[], extraRings: Ring[]): TracedRoom[] {
  const input = [...model.rings, ...openings.map((o) => boxRing(o.box)), ...extraRings].map(toClipperPath);
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(input, ClipperLib.PolyType.ptSubject, true);
  const unioned: ClipperLib.Paths = [];
  clipper.Execute(ClipperLib.ClipType.ctUnion, unioned, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const closed = offsetPaths(offsetPaths(unioned, JUNCTION_CLOSE_FT), -JUNCTION_CLOSE_FT);
  const cleaner = new ClipperLib.Clipper();
  cleaner.AddPaths(closed, ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  cleaner.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const holes: TracedRoom[] = [];
  const walk = (node: ClipperLib.PolyNode, topLevel: boolean) => {
    if (!node.IsHole() && node.Contour().length > 0) {
      for (const child of node.Childs()) {
        if (!child.IsHole() || child.Contour().length === 0) continue;
        if (!topLevel) continue;
        const ring = fromClipperPath(child.Contour());
        holes.push({ ring, areaSqft: shoelaceArea(ring) });
      }
    }
    for (const child of node.Childs()) walk(child, false);
  };
  for (const child of tree.Childs()) walk(child, true);
  return holes.filter((h) => h.areaSqft >= PORCH_MIN_SQFT);
}

function porchAbutsBuilding(ring: Ring, building: Box[]): number {
  const b = ringBox(ring);
  let best = 0;
  for (const wall of building) {
    const overlapX = Math.min(b.x1, wall.x1) - Math.max(b.x0, wall.x0);
    const overlapY = Math.min(b.y1, wall.y1) - Math.max(b.y0, wall.y0);
    const touchesX = Math.abs(b.x0 - wall.x1) <= 0.4 || Math.abs(b.x1 - wall.x0) <= 0.4 || (b.x0 <= wall.x1 && wall.x0 <= b.x1);
    const touchesY = Math.abs(b.y0 - wall.y1) <= 0.4 || Math.abs(b.y1 - wall.y0) <= 0.4 || (b.y0 <= wall.y1 && wall.y0 <= b.y1);
    if (touchesY && overlapX > best) best = overlapX;
    if (touchesX && overlapY > best) best = overlapY;
  }
  return best;
}

function isPlausiblePorchRing(ring: Ring, building: Box[]): boolean {
  const b = ringBox(ring);
  const width = b.x1 - b.x0;
  const height = b.y1 - b.y0;
  const depth = Math.min(width, height);
  const span = Math.max(width, height);
  if (depth < 2.5) return false;
  if (span / Math.max(depth, 1e-6) > 8) return false;
  if (porchAbutsBuilding(ring, building) < 3) return false;
  return true;
}

export function traceOpenPorches(
  model: WallModel,
  openings: Opening[],
  strokes: FtSegment[],
  enclosed: RoomTrace,
): { rooms: TracedRoom[]; porches: TracedPorch[] } {
  const building = buildingBoxes(model, openings, enclosed.rooms);
  const slabs = slabEdgeCandidates(strokes, building);
  const extraRings = slabs.map((s) => boxRing(strokeBox(s, Math.max(SLAB_THICKNESS_FT, JUNCTION_CLOSE_FT * 2))));
  // A porch closed at its beam is a hole INSIDE that beam. Adding more
  // solid outside the beam only thickens the wall; the hole stays put.
  // Drop beam closures that have a slab edge outside them and retrace
  // with the slab as the outer barrier instead.
  const beamOpenings = new Set<Opening>();
  for (const opening of openings) {
    if (opening.why !== "header" && opening.why !== "header/window") continue;
    // Interior door headers sit between two enclosed rooms. Dropping
    // those merges master bed/bath/closet and turns stairs into a
    // "porch". Only an outer-perimeter header with a slab line outside
    // it may be opened.
    if (!headerOnOuterPerimeter(opening, enclosed.rooms)) continue;
    if (!openingOnOuterWallBox(opening, model.pieces)) continue;
    const horizontal = opening.box.x1 - opening.box.x0 >= opening.box.y1 - opening.box.y0;
    const hasSlab = slabs.some((s) => {
      if (horizontal !== isHorizontal(s)) return false;
      if (horizontal) {
        const y = (s.y1 + s.y2) / 2;
        if (y >= opening.box.y0 - 0.05 && y <= opening.box.y1 + 0.05) return false;
        const overlap = Math.min(Math.max(s.x1, s.x2), opening.box.x1) - Math.max(Math.min(s.x1, s.x2), opening.box.x0);
        return overlap >= 0.5 * (opening.box.x1 - opening.box.x0);
      }
      const x = (s.x1 + s.x2) / 2;
      if (x >= opening.box.x0 - 0.05 && x <= opening.box.x1 + 0.05) return false;
      const overlap = Math.min(Math.max(s.y1, s.y2), opening.box.y1) - Math.max(Math.min(s.y1, s.y2), opening.box.y0);
      return overlap >= 0.5 * (opening.box.y1 - opening.box.y0);
    });
    if (hasSlab) beamOpenings.add(opening);
  }
  if (extraRings.length === 0) return { rooms: dedupeRooms(enclosed.rooms), porches: [] };

  const openingsForPorch = openings.filter((o) => !beamOpenings.has(o));
  const retraced = allHoles(model, openingsForPorch, extraRings);
  // Interior rooms stay exactly as traced. A porch may ADD a new exterior
  // region, or grow a beam-line porch hole out to the slab. It may never
  // swallow, merge, or reclassify an interior room.
  const rooms: TracedRoom[] = [];
  const porches: TracedPorch[] = [];
  const replaced = new Set<TracedRoom>();
  for (const hole of retraced) {
    const covered = enclosed.rooms.filter((r) => {
      const [cx, cy] = interiorPoint(r.ring);
      return pointInRing(cx, cy, hole.ring);
    });
    if (covered.length === 0) {
      if (!isPlausiblePorchRing(hole.ring, building)) continue;
      if (ringFullyInsideShell(hole.ring, model.pieces)) continue;
      if (porches.some((p) => Math.abs(p.areaSqft - hole.areaSqft) < 0.5 && ringsOverlap(p.ring, hole.ring))) continue;
      rooms.push(hole);
      porches.push({ ring: hole.ring, areaSqft: hole.areaSqft });
      continue;
    }
    if (covered.length === 1 && hole.areaSqft > covered[0].areaSqft + 0.5 && isPlausiblePorchRing(hole.ring, building) && !ringFullyInsideShell(hole.ring, model.pieces)) {
      // Beam-line porch growing to the slab: the original hole is the
      // only room inside the new outline, and the grown ring reaches
      // outside the building shell.
      rooms.push(hole);
      porches.push({ ring: hole.ring, areaSqft: hole.areaSqft });
      replaced.add(covered[0]);
      continue;
    }
    for (const prior of covered) {
      if (!replaced.has(prior) && !rooms.includes(prior)) rooms.push(prior);
    }
  }
  for (const prior of enclosed.rooms) {
    if (replaced.has(prior)) continue;
    const [cx, cy] = interiorPoint(prior.ring);
    if (!rooms.some((r) => pointInRing(cx, cy, r.ring))) rooms.push(prior);
  }
  return { rooms: dedupeRooms(rooms), porches };
}

function openingOnOuterWallBox(opening: Opening, pieces: Box[]): boolean {
  if (pieces.length === 0) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pieces) {
    x0 = Math.min(x0, p.x0);
    y0 = Math.min(y0, p.y0);
    x1 = Math.max(x1, p.x1);
    y1 = Math.max(y1, p.y1);
  }
  const pad = 0.6;
  return opening.box.x0 <= x0 + pad || opening.box.y0 <= y0 + pad || opening.box.x1 >= x1 - pad || opening.box.y1 >= y1 - pad;
}

function ringFullyInsideShell(ring: Ring, pieces: Box[]): boolean {
  if (pieces.length === 0) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pieces) {
    x0 = Math.min(x0, p.x0);
    y0 = Math.min(y0, p.y0);
    x1 = Math.max(x1, p.x1);
    y1 = Math.max(y1, p.y1);
  }
  return ring.every(([x, y]) => x >= x0 - 0.05 && x <= x1 + 0.05 && y >= y0 - 0.05 && y <= y1 + 0.05);
}

function headerOnOuterPerimeter(opening: Opening, rooms: TracedRoom[]): boolean {
  const horizontal = opening.box.x1 - opening.box.x0 >= opening.box.y1 - opening.box.y0;
  const cx = (opening.box.x0 + opening.box.x1) / 2;
  const cy = (opening.box.y0 + opening.box.y1) / 2;
  const pad = 0.4;
  const sideA = horizontal ? rooms.some((r) => pointInRing(cx, opening.box.y0 - pad, r.ring)) : rooms.some((r) => pointInRing(opening.box.x0 - pad, cy, r.ring));
  const sideB = horizontal ? rooms.some((r) => pointInRing(cx, opening.box.y1 + pad, r.ring)) : rooms.some((r) => pointInRing(opening.box.x1 + pad, cy, r.ring));
  return sideA !== sideB;
}

function ringsOverlap(a: Ring, b: Ring): boolean {
  const [ax, ay] = interiorPoint(a);
  const [bx, by] = interiorPoint(b);
  return pointInRing(ax, ay, b) || pointInRing(bx, by, a);
}

function dedupeRooms(rooms: TracedRoom[]): TracedRoom[] {
  const kept: TracedRoom[] = [];
  for (const room of rooms) {
    const [cx, cy] = interiorPoint(room.ring);
    if (kept.some((k) => Math.abs(k.areaSqft - room.areaSqft) < 0.5 && (pointInRing(cx, cy, k.ring) || ringsOverlap(k.ring, room.ring)))) continue;
    kept.push(room);
  }
  return kept;
}

export function clipParsedWallGeometry(parsed: ParsedWallGeometry, bboxNorm: { x0: number; y0: number; x1: number; y1: number }): ParsedWallGeometry {
  const x0 = bboxNorm.x0 * parsed.widthPt;
  const y0 = bboxNorm.y0 * parsed.heightPt;
  const x1 = bboxNorm.x1 * parsed.widthPt;
  const y1 = bboxNorm.y1 * parsed.heightPt;
  const hits = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const fillPaths = parsed.fillPaths.filter((f) => f.rings.some((r) => r.some(([x, y]) => hits(x, y))));
  const strokeSegments = parsed.strokeSegments.filter((s) => hits(s.x1, s.y1) || hits(s.x2, s.y2) || hits((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2));
  return { fillPaths, strokeSegments, widthPt: parsed.widthPt, heightPt: parsed.heightPt };
}
