// Shared drawing primitives for the build-order step 8 synthetic
// acceptance suite (rasterRoomGeometry.synthetic.test.mts). Paints a
// grayscale canvas using the exact visual conventions this pipeline was
// reverse-engineered from on the real Schneider sheet:
//  - walls: solid fill at a consistent mid-gray tone (findWallTone finds
//    whichever tone survives a 3x3 binary opening best - not hardcoded
//    in the pipeline, but this helper paints one specific tone so a
//    test's expectations are deterministic).
//  - dashed headers: short alternating strokes at a LIGHTER gray
//    (183-215 range, differing from the wall tone by >8 - closeOpenings'
//    own `dash` mask definition).
//  - dark lines (door/window glass lines, dimension lines): gray <150
//    (closeOpenings' own `dark` mask definition).
//  - a door leaf: a straight ~45-degree dark line from one jamb toward
//    the opposite jamb, matching leafEvidence's own diagonal-ray scan.
// Not a copy of the production pipeline's logic - a test fixture that
// happens to use the same tone/threshold conventions the real pipeline
// already derives for itself (it still finds its own wall tone from the
// histogram; this just makes sure one specific tone wins clearly).
import type { Grayscale } from "../rasterRoomGeometry";

export const WALL_TONE = 160;
export const DASH_TONE = 200; // inside closeOpenings' dash range (183-215), >8 from WALL_TONE
export const DARK_TONE = 0; // door/glass lines, dimension lines
export const BACKGROUND = 255;

export type Canvas = { data: Uint8Array; width: number; height: number; pxPerFt: number; marginFt: number };

// Real sheets always have open page margin around the building - a
// canvas with NO margin puts the exterior wall right at pixel (0,0),
// which makes the "outside" label degenerate (the corner pixel is
// barrier, not open space) and can't exercise the one failure mode
// this whole pipeline was built to catch: the building's interior
// leaking into the literal page background. Every synthetic plan gets
// a real margin by default so that check is always meaningful. All
// draw functions take BUILDING-LOCAL feet coordinates (0,0 = the
// building's own top-left corner) - the margin offset is applied here,
// once, transparently.
export function makeCanvas(widthFt: number, heightFt: number, pxPerFt: number, marginFt = 4): Canvas {
  const width = Math.round((widthFt + 2 * marginFt) * pxPerFt);
  const height = Math.round((heightFt + 2 * marginFt) * pxPerFt);
  const data = new Uint8Array(width * height).fill(BACKGROUND);
  return { data, width, height, pxPerFt, marginFt };
}

export function toGrayscale(c: Canvas): Grayscale {
  return { data: c.data, width: c.width, height: c.height };
}

function ftToPx(c: Canvas, ft: number): number {
  return Math.round((ft + c.marginFt) * c.pxPerFt);
}

function setPx(c: Canvas, x: number, y: number, tone: number) {
  if (x < 0 || x >= c.width || y < 0 || y >= c.height) return;
  c.data[y * c.width + x] = tone;
}

function fillRectPx(c: Canvas, x0: number, y0: number, x1: number, y1: number, tone: number) {
  for (let y = Math.max(0, y0); y < Math.min(c.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(c.width, x1); x++) {
      c.data[y * c.width + x] = tone;
    }
  }
}

// Draws one straight wall segment (in FEET, axis-aligned) as a filled
// band of WALL_TONE, `thicknessFt` wide, centered on the given line.
export function drawWall(c: Canvas, x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number, thicknessFt = 0.4) {
  const halfPx = Math.round((thicknessFt / 2) * c.pxPerFt);
  if (Math.abs(y1Ft - y0Ft) < 1e-6) {
    // horizontal wall
    const y = ftToPx(c, y0Ft);
    fillRectPx(c, ftToPx(c, Math.min(x0Ft, x1Ft)), y - halfPx, ftToPx(c, Math.max(x0Ft, x1Ft)), y + halfPx, WALL_TONE);
  } else if (Math.abs(x1Ft - x0Ft) < 1e-6) {
    // vertical wall
    const x = ftToPx(c, x0Ft);
    fillRectPx(c, x - halfPx, ftToPx(c, Math.min(y0Ft, y1Ft)), x + halfPx, ftToPx(c, Math.max(y0Ft, y1Ft)), WALL_TONE);
  } else {
    throw new Error("drawWall only supports axis-aligned walls");
  }
}

// Draws one straight axis-aligned wall line with zero or more GAPS left
// as background along it (to be closed by evidence drawn separately,
// or left open on purpose for a test). Each gap's `atFt` is measured
// from (x0Ft,y0Ft) along the line.
export function drawWallWithGaps(c: Canvas, x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number, thicknessFt: number, gaps: { atFt: number; lengthFt: number }[]) {
  const horiz = Math.abs(y1Ft - y0Ft) < 1e-6;
  const lineLen = horiz ? x1Ft - x0Ft : y1Ft - y0Ft;
  const sorted = [...gaps].sort((a, b) => a.atFt - b.atFt);
  let cursor = 0;
  for (const g of sorted) {
    if (g.atFt > cursor) {
      if (horiz) drawWall(c, x0Ft + cursor, y0Ft, x0Ft + g.atFt, y0Ft, thicknessFt);
      else drawWall(c, x0Ft, y0Ft + cursor, x0Ft, y0Ft + g.atFt, thicknessFt);
    }
    cursor = g.atFt + g.lengthFt;
  }
  if (cursor < lineLen) {
    if (horiz) drawWall(c, x0Ft + cursor, y0Ft, x0Ft + lineLen, y0Ft, thicknessFt);
    else drawWall(c, x0Ft, y0Ft + cursor, x0Ft, y0Ft + lineLen, thicknessFt);
  }
}

// Draws the 4 walls of a rectangle, in feet, with door/opening GAPS
// left as background (to be closed by evidence drawn separately, or
// left open on purpose for a test). `gaps` is a list of
// {side, atFt, lengthFt} describing where to leave a gap instead of
// solid wall, `atFt` measured from the rect's own x0/y0 origin along
// that side.
export type WallGap = { side: "top" | "bottom" | "left" | "right"; atFt: number; lengthFt: number };

export function drawRoomWalls(c: Canvas, x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number, thicknessFt = 0.4, gaps: WallGap[] = []) {
  const sides: { side: WallGap["side"]; x0: number; y0: number; x1: number; y1: number }[] = [
    { side: "top", x0: x0Ft, y0: y0Ft, x1: x1Ft, y1: y0Ft },
    { side: "bottom", x0: x0Ft, y0: y1Ft, x1: x1Ft, y1: y1Ft },
    { side: "left", x0: x0Ft, y0: y0Ft, x1: x0Ft, y1: y1Ft },
    { side: "right", x0: x1Ft, y0: y0Ft, x1: x1Ft, y1: y1Ft },
  ];
  for (const s of sides) {
    const sideGaps = gaps.filter((g) => g.side === s.side).map((g) => ({ atFt: g.atFt, lengthFt: g.lengthFt }));
    drawWallWithGaps(c, s.x0, s.y0, s.x1, s.y1, thicknessFt, sideGaps);
  }
}

// Draws a dashed header line across a gap (e.g. a wide opening/garage
// door) - alternating DASH_TONE strokes with background gaps, centered
// on the given axis-aligned line.
export function drawDashedHeader(c: Canvas, x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number) {
  const dashFt = 0.3;
  const gapFt = 0.2;
  const horiz = Math.abs(y1Ft - y0Ft) < 1e-6;
  const lo = horiz ? Math.min(x0Ft, x1Ft) : Math.min(y0Ft, y1Ft);
  const hi = horiz ? Math.max(x0Ft, x1Ft) : Math.max(y0Ft, y1Ft);
  let pos = lo;
  let on = true;
  while (pos < hi) {
    const segEnd = Math.min(hi, pos + (on ? dashFt : gapFt));
    if (on) {
      if (horiz) fillRectPx(c, ftToPx(c, pos), ftToPx(c, y0Ft) - 1, ftToPx(c, segEnd), ftToPx(c, y0Ft) + 1, DASH_TONE);
      else fillRectPx(c, ftToPx(c, x0Ft) - 1, ftToPx(c, pos), ftToPx(c, x0Ft) + 1, ftToPx(c, segEnd), DASH_TONE);
    }
    pos = segEnd;
    on = !on;
  }
}

// Draws a straight dark line (door/window glass line, or a dimension
// line) between two points in feet.
export function drawDarkLine(c: Canvas, x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number) {
  const x0 = ftToPx(c, x0Ft);
  const y0 = ftToPx(c, y0Ft);
  const x1 = ftToPx(c, x1Ft);
  const y1 = ftToPx(c, y1Ft);
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    setPx(c, Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), DARK_TONE);
  }
}

// Draws a door-leaf swing mark: a dark line from the jamb at
// (hingeFt) swinging out to roughly 0.6x the gap's own length,
// matching leafEvidence's own scan geometry (rays of length up to
// 0.6*(q-p) steps from each end).
export function drawDoorLeaf(c: Canvas, side: "top" | "bottom" | "left" | "right", wallAtFt: number, hingeFt: number, gapLengthFt: number) {
  const swing = gapLengthFt * 0.6;
  if (side === "top" || side === "bottom") {
    const dy = side === "top" ? swing : -swing;
    drawDarkLine(c, hingeFt, wallAtFt, hingeFt + swing, wallAtFt + dy);
  } else {
    const dx = side === "left" ? swing : -swing;
    drawDarkLine(c, wallAtFt, hingeFt, wallAtFt + dx, hingeFt + swing);
  }
}

// Draws a dimension line WITH tick marks at both ends (a short diagonal
// stroke, matching lib/scaleGate.ts's hasTickMarkNear convention) -
// used by the "dimension line crossing a room" synthetic tests.
export function drawDimensionLine(c: Canvas, x0Ft: number, y0Ft: number, x1Ft: number, y1Ft: number) {
  drawDarkLine(c, x0Ft, y0Ft, x1Ft, y1Ft);
  const tick = 0.15;
  for (const [tx, ty] of [
    [x0Ft, y0Ft],
    [x1Ft, y1Ft],
  ]) {
    drawDarkLine(c, tx - tick / 2, ty - tick / 2, tx + tick / 2, ty + tick / 2);
  }
}

// Draws N thin stair-tread lines (NOT wall-tone, NOT thick enough to
// survive findWallTone's 3x3-opening test) across a room - confirms
// treads never get mistaken for a wall.
export function drawStairTreads(c: Canvas, x0Ft: number, x1Ft: number, startYFt: number, count: number, spacingFt: number) {
  for (let i = 0; i < count; i++) {
    drawDarkLine(c, x0Ft, startYFt + i * spacingFt, x1Ft, startYFt + i * spacingFt);
  }
}

export function rotate90(c: Canvas): Canvas {
  const out: Canvas = { data: new Uint8Array(c.width * c.height), width: c.height, height: c.width, pxPerFt: c.pxPerFt, marginFt: c.marginFt };
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      // (x,y) -> (y, width-1-x) - standard 90deg rotation
      out.data[x * out.width + (c.height - 1 - y)] = c.data[y * c.width + x];
    }
  }
  return out;
}

export function mirrorHorizontal(c: Canvas): Canvas {
  const out: Canvas = { data: new Uint8Array(c.width * c.height), width: c.width, height: c.height, pxPerFt: c.pxPerFt, marginFt: c.marginFt };
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      out.data[y * out.width + (c.width - 1 - x)] = c.data[y * c.width + x];
    }
  }
  return out;
}
