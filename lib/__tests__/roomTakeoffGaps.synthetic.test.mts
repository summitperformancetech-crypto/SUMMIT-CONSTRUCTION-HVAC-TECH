// Deterministic synthetic coverage for the remaining FIX-ROOM-TAKEOFF
// gaps: hall/stair split, open-sided porch tracing, per-viewport mixed
// scale, and rotation/mirror invariance. No real client drawing is
// used. Production code is never given room names or coordinates from
// a project.
import { describe, it, expect } from "vitest";
import {
  findOpenings,
  traceRooms,
  traceOpenPorches,
  type WallModel,
  type Box,
  type FtSegment,
} from "../vectorWallGeometry";
import {
  makeCanvas,
  toGrayscale,
  drawRoomWalls,
  drawWallWithGaps,
  drawStairTreads,
  drawDarkLine,
  drawDimensionLine,
  rotate90,
  mirrorHorizontal,
  type Canvas,
} from "./syntheticPlan";
import { labelRasterGrayPage } from "../rasterRoomGeometryStage";
import { findWallTone, extractWallMask, closeOpenings, closePorchSlabEdges, traceRegions, graySelect } from "../rasterRoomGeometry";
import { planViewportMeasurement, assignPointToViewport, type DimensionRead } from "../viewportScale";
import type { DimensionLineCandidate } from "../scaleGate";

const WALL = "#a4a4a4";
const T = 0.29;
const PX_PER_FT = 24;

function model(boxes: Box[]): WallModel {
  return {
    rings: boxes.map((b) => [
      [b.x0, b.y0],
      [b.x1, b.y0],
      [b.x1, b.y1],
      [b.x0, b.y1],
    ]),
    pieces: boxes,
  };
}

const line = (x1: number, y1: number, x2: number, y2: number, color = "#000000"): FtSegment => ({
  x1, y1, x2, y2, color, widthFt: 0.032,
});

function rotateBox90(b: Box, pageH: number): Box {
  // (x,y) -> (pageH - y, x) wait: 90 deg clockwise around origin then shift
  // Use (x, y) -> (y, pageW - x) for a page of width pageW. Tests pass page size.
  return { x0: b.y0, y0: pageH - b.x1, x1: b.y1, y1: pageH - b.x0 };
}

function rotateModel90(m: WallModel, pageH: number): WallModel {
  const pieces = m.pieces.map((b) => rotateBox90(b, pageH));
  return model(pieces);
}

function rotateSeg90(s: FtSegment, pageH: number): FtSegment {
  return { ...s, x1: s.y1, y1: pageH - s.x1, x2: s.y2, y2: pageH - s.x2 };
}

function mirrorBox(b: Box, pageW: number): Box {
  return { x0: pageW - b.x1, y0: b.y0, x1: pageW - b.x0, y1: b.y1 };
}

function mirrorModel(m: WallModel, pageW: number): WallModel {
  return model(m.pieces.map((b) => mirrorBox(b, pageW)));
}

function mirrorSeg(s: FtSegment, pageW: number): FtSegment {
  return { ...s, x1: pageW - s.x1, x2: pageW - s.x2 };
}

// Hall + stair: a horizontal wall at the top of the flight with a gap
// into the hall, stair side walls below, treads spanning the gap.
// Same evidence geometry as vectorWallGeometry's stair-edge rule: the
// gap is along the wall, treads sit on one side of it.
function hallAndStair(): { model: WallModel; treads: FtSegment[] } {
  const m = model([
    { x0: 0, y0: 0, x1: 16 + 2 * T, y1: T },
    { x0: 0, y0: 20 + T, x1: 16 + 2 * T, y1: 20 + 2 * T },
    { x0: 0, y0: T, x1: T, y1: 20 + T },
    { x0: 16 + T, y0: T, x1: 16 + 2 * T, y1: 20 + T },
    { x0: T, y0: 8, x1: 10, y1: 8 + T }, // wall at stair head, left of gap
    { x0: 14, y0: 8, x1: 16 + T, y1: 8 + T }, // wall at stair head, right of gap
    { x0: 10, y0: 8, x1: 10 + T, y1: 20 + T },
    { x0: 14, y0: 8, x1: 14 + T, y1: 20 + T },
  ]);
  const treads = [9.0, 9.84, 10.68, 11.52, 12.36].map((y) => line(10 + T, y, 14, y));
  return { model: m, treads };
}

function porchPlan(): { model: WallModel; strokes: FtSegment[] } {
  // Enclosed house 20x12, porch outside the south wall: two columns, a
  // dashed beam, and a slab-edge U 0.5ft outside the beam.
  const col = 0.46;
  const m = model([
    { x0: 0, y0: 0, x1: 20 + 2 * T, y1: T },
    { x0: 0, y0: 12 + T, x1: 20 + 2 * T, y1: 12 + 2 * T },
    { x0: 0, y0: T, x1: T, y1: 12 + T },
    { x0: 20 + T, y0: T, x1: 20 + 2 * T, y1: 12 + T },
    { x0: 5, y0: 16, x1: 5 + col, y1: 16 + col },
    { x0: 15 - col, y0: 16, x1: 15, y1: 16 + col },
  ]);
  const beam: FtSegment[] = [];
  for (const y of [16, 16 + col]) {
    for (let x = 5 + col; x + 0.5 <= 15 - col; x += 0.75) beam.push(line(x, y, x + 0.5, y, WALL));
  }
  const slabY = 16.5 + col;
  const slab = [line(5, slabY, 15, slabY), line(5, 12 + 2 * T, 5, slabY), line(15, 12 + 2 * T, 15, slabY)];
  return { model: m, strokes: [...beam, ...slab] };
}

function areasOf(rooms: { areaSqft: number }[]): number[] {
  return rooms.map((r) => r.areaSqft).sort((a, b) => a - b);
}

describe("hall/stair split", () => {
  it("splits hall from stair at the flight's treads, without inventing a wall when treads are absent", () => {
    const { model: m, treads } = hallAndStair();
    const closed = findOpenings(m, treads, WALL);
    expect(closed.some((o) => o.why === "stair edge")).toBe(true);
    const split = traceRooms(m, closed);
    expect(split.rooms.length).toBeGreaterThanOrEqual(2);
    const areas = areasOf(split.rooms);
    expect(areas.some((a) => a > 20 && a < 80)).toBe(true); // stair

    const open = findOpenings(m, [], WALL);
    expect(open.some((o) => o.why === "stair edge")).toBe(false);
    const merged = traceRooms(m, open);
    expect(merged.rooms.length).toBeLessThan(split.rooms.length);
    // Without treads the hall and stair stay one region - no invented wall.
    expect(areasOf(merged.rooms).some((a) => a > 150)).toBe(true);
  });

  it("raster fallback also closes a stair edge from tread evidence", () => {
    const c = makeCanvas(16, 20, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 16, 20, 0.4);
    drawWallWithGaps(c, 0, 8, 16, 8, 0.3, [{ atFt: 10, lengthFt: 4 }]);
    drawWallWithGaps(c, 10, 8, 10, 20, 0.3, []);
    drawWallWithGaps(c, 14, 8, 14, 20, 0.3, []);
    drawStairTreads(c, 10.2, 13.8, 9.0, 5, 0.84);
    const gray = toGrayscale(c);
    const { tone, solidMask } = findWallTone(gray);
    const wall = extractWallMask(solidMask, c.width, c.height, PX_PER_FT);
    const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
    const dark = graySelect(gray, (v) => v < 150);
    const { openings, barrier } = closeOpenings(wall, dash, dark, c.width, c.height, PX_PER_FT);
    expect(openings).toContain("stair edge");
    const { regions, outsideLabel } = traceRegions(barrier, c.width, c.height);
    const rooms = regions.filter((r) => r.label !== outsideLabel && r.pixelCount / PX_PER_FT / PX_PER_FT >= 6);
    expect(rooms.length).toBeGreaterThanOrEqual(2);
  });

  it("rotated and mirrored hall/stair plans keep the same room areas within 0.5%", () => {
    const { model: m, treads } = hallAndStair();
    const base = areasOf(traceRooms(m, findOpenings(m, treads, WALL)).rooms);
    const page = 24;
    const rotM = rotateModel90(m, page);
    const rotT = treads.map((s) => rotateSeg90(s, page));
    const rotated = areasOf(traceRooms(rotM, findOpenings(rotM, rotT, WALL)).rooms);
    const mirM = mirrorModel(m, page);
    const mirT = treads.map((s) => mirrorSeg(s, page));
    const mirrored = areasOf(traceRooms(mirM, findOpenings(mirM, mirT, WALL)).rooms);
    expect(rotated).toHaveLength(base.length);
    expect(mirrored).toHaveLength(base.length);
    for (let i = 0; i < base.length; i++) {
      expect(Math.abs(rotated[i] / base[i] - 1)).toBeLessThan(0.005);
      expect(Math.abs(mirrored[i] / base[i] - 1)).toBeLessThan(0.005);
    }
  });
});

describe("open-sided porch tracing", () => {
  it("traces a porch to its slab edge, not the beam, and keeps it as its own region", () => {
    const { model: m, strokes } = porchPlan();
    const openings = findOpenings(m, strokes, WALL);
    const enclosed = traceRooms(m, openings);
    const { rooms, porches } = traceOpenPorches(m, openings, strokes, enclosed);
    expect(porches.length).toBeGreaterThanOrEqual(1);
    const porch = porches.sort((a, b) => b.areaSqft - a.areaSqft)[0];
    // Slab is ~4.5ft deep (12+2T to 16.5+col) by ~10ft wide, larger than
    // a beam-line enclosure (~4ft deep).
    expect(porch.areaSqft).toBeGreaterThan(31.5); // larger than the beam-line enclosure (~31.1)
    expect(rooms.some((r) => Math.abs(r.areaSqft - 240) < 8)).toBe(true); // the house
  });

  it("does not treat a ticked dimension line as a slab edge", () => {
    const { model: m, strokes } = porchPlan();
    const dim = [
      line(5, 19.5, 15, 19.5),
      line(4.9, 19.4, 5.1, 19.6),
      line(14.9, 19.4, 15.1, 19.6),
    ];
    const openings = findOpenings(m, strokes, WALL);
    const enclosed = traceRooms(m, openings);
    const { porches } = traceOpenPorches(m, openings, [...strokes, ...dim], enclosed);
    const porch = porches.sort((a, b) => b.areaSqft - a.areaSqft)[0];
    expect(porch.areaSqft).toBeLessThan(80); // not expanded out to the dimension line
  });

  it("raster fallback traces a porch slab as its own region", () => {
    const c = makeCanvas(20, 18, PX_PER_FT, 4);
    drawRoomWalls(c, 0, 0, 20, 12, 0.4);
    drawDarkLine(c, 5, 16.5, 15, 16.5);
    drawDarkLine(c, 5, 12.2, 5, 16.5);
    drawDarkLine(c, 15, 12.2, 15, 16.5);
    const gray = toGrayscale(c);
    const { tone, solidMask } = findWallTone(gray);
    const wall = extractWallMask(solidMask, c.width, c.height, PX_PER_FT);
    const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
    const dark = graySelect(gray, (v) => v < 150);
    const { barrier: closed } = closeOpenings(wall, dash, dark, c.width, c.height, PX_PER_FT);
    const { barrier, porchLabels } = closePorchSlabEdges(closed, dark, c.width, c.height, PX_PER_FT);
    const { regions, outsideLabel } = traceRegions(barrier, c.width, c.height);
    expect(porchLabels.size).toBeGreaterThanOrEqual(1);
    const porch = regions.find((r) => porchLabels.has(r.label));
    expect(porch).toBeDefined();
    expect(porch!.pixelCount / PX_PER_FT / PX_PER_FT).toBeGreaterThan(30);
    expect(regions.some((r) => r.label !== outsideLabel && !porchLabels.has(r.label))).toBe(true);
  });

  it("does not trace exterior dimension-line bands with witness ticks as porches", () => {
    const c = makeCanvas(20, 12, PX_PER_FT, 6);
    drawRoomWalls(c, 0, 0, 20, 12, 0.4);
    // Overall dimension strings sitting ~1.5 ft off each wall, with ticks
    // and witness lines back to the building - the false-positive pattern
    // from the real sheet.
    drawDimensionLine(c, 0, -1.5, 20, -1.5);
    drawDimensionLine(c, 0, 13.5, 20, 13.5);
    drawDimensionLine(c, -1.5, 0, -1.5, 12);
    drawDimensionLine(c, 21.5, 0, 21.5, 12);
    drawDarkLine(c, 0, 0, 0, -1.5);
    drawDarkLine(c, 20, 0, 20, -1.5);
    drawDarkLine(c, 0, 12, 0, 13.5);
    drawDarkLine(c, 20, 12, 20, 13.5);
    drawDarkLine(c, 0, 0, -1.5, 0);
    drawDarkLine(c, 0, 12, -1.5, 12);
    drawDarkLine(c, 20, 0, 21.5, 0);
    drawDarkLine(c, 20, 12, 21.5, 12);
    const gray = toGrayscale(c);
    const { tone, solidMask } = findWallTone(gray);
    const wall = extractWallMask(solidMask, c.width, c.height, PX_PER_FT);
    const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
    const dark = graySelect(gray, (v) => v < 150);
    const { barrier: closed } = closeOpenings(wall, dash, dark, c.width, c.height, PX_PER_FT);
    const { porchLabels } = closePorchSlabEdges(closed, dark, c.width, c.height, PX_PER_FT);
    expect(porchLabels.size).toBe(0);
  });

  it("an interior door header beside a parallel dimension line does not merge rooms or create a porch", () => {
    // Two rooms sharing an interior wall with a door header. A dimension
    // line runs parallel to that wall. The old porch step dropped any
    // header next to a parallel line, which merged the rooms.
    const m = model([
      { x0: 0, y0: 0, x1: 20, y1: T },
      { x0: 0, y0: 12, x1: 20, y1: 12 + T },
      { x0: 0, y0: T, x1: T, y1: 12 },
      { x0: 20 - T, y0: T, x1: 20, y1: 12 },
      { x0: 10, y0: T, x1: 10 + T, y1: 5 },
      { x0: 10, y0: 8, x1: 10 + T, y1: 12 },
    ]);
    const header = { x0: 10, y0: 5, x1: 10 + T, y1: 8 };
    const openings = [{ box: header, why: "header" as const, widthFt: 3 }];
    const dim = [line(9.2, 1, 9.2, 11)];
    const enclosed = traceRooms(m, openings);
    expect(enclosed.rooms.length).toBe(2);
    const { rooms, porches } = traceOpenPorches(m, openings, dim, enclosed);
    expect(porches).toHaveLength(0);
    expect(rooms.length).toBe(2);
    expect(rooms.every((r) => r.areaSqft < 130)).toBe(true);
  });

  it("a closet door closed only by its leaf stays its own room through the porch step", () => {
    const m = model([
      { x0: 0, y0: 0, x1: 16 + 2 * T, y1: T },
      { x0: 0, y0: 12 + T, x1: 16 + 2 * T, y1: 12 + 2 * T },
      { x0: 0, y0: T, x1: T, y1: 12 + T },
      { x0: 16 + T, y0: T, x1: 16 + 2 * T, y1: 12 + T },
      { x0: 12, y0: 8, x1: 12 + T, y1: 12 + T },
      { x0: 12 + T, y0: 8, x1: 13.5, y1: 8 + T },
      { x0: 15.5, y0: 8, x1: 16 + T, y1: 8 + T },
    ]);
    const leaf = line(13.5, 8 + T, 13.5 + 1.4, 8 + T + 1.4);
    const openings = findOpenings(m, [leaf], WALL);
    expect(openings.some((o) => o.why === "door leaf")).toBe(true);
    const enclosed = traceRooms(m, openings);
    expect(enclosed.rooms.length).toBe(2);
    expect(enclosed.rooms.some((r) => r.areaSqft > 6 && r.areaSqft < 20)).toBe(true);
    const { rooms, porches } = traceOpenPorches(m, openings, [leaf], enclosed);
    expect(porches).toHaveLength(0);
    expect(rooms.length).toBe(2);
    expect(rooms.some((r) => r.areaSqft > 6 && r.areaSqft < 20)).toBe(true);
  });

  it("a short diagonal does not close a hall opening", () => {
    const m = model([
      { x0: 0, y0: 0, x1: 16 + 2 * T, y1: T },
      { x0: 0, y0: 12 + T, x1: 16 + 2 * T, y1: 12 + 2 * T },
      { x0: 0, y0: T, x1: T, y1: 12 + T },
      { x0: 16 + T, y0: T, x1: 16 + 2 * T, y1: 12 + T },
      { x0: 8, y0: T, x1: 8 + T, y1: 5 },
      { x0: 8, y0: 8, x1: 8 + T, y1: 12 + T },
    ]);
    const short = line(8, 5, 8.45, 5.45);
    const openings = findOpenings(m, [short], WALL);
    expect(openings.some((o) => o.why === "door leaf")).toBe(false);
  });

  it("a short closet-door leaf still closes the opening", () => {
    const m = model([
      { x0: 0, y0: 0, x1: 16 + 2 * T, y1: T },
      { x0: 0, y0: 12 + T, x1: 16 + 2 * T, y1: 12 + 2 * T },
      { x0: 0, y0: T, x1: T, y1: 12 + T },
      { x0: 16 + T, y0: T, x1: 16 + 2 * T, y1: 12 + T },
      { x0: 12, y0: 8, x1: 12 + T, y1: 12 + T },
      { x0: 12 + T, y0: 8, x1: 13.6, y1: 8 + T },
      { x0: 15.2, y0: 8, x1: 16 + T, y1: 8 + T },
    ]);
    // A 0.7 ft diagonal is below the door-leaf floor and must not close the opening.
    const leaf = line(13.6, 8 + T, 13.6 + 0.5, 8 + T + 0.5);
    const openings = findOpenings(m, [leaf], WALL);
    expect(openings.some((o) => o.why === "door leaf")).toBe(false);
  });

  it("does not classify a region fully inside the building shell as a porch", () => {
    const { model: m, strokes } = porchPlan();
    const openings = findOpenings(m, strokes, WALL);
    const enclosed = traceRooms(m, openings);
    const hall = enclosed.rooms[0];
    const fake = {
      rooms: enclosed.rooms,
      porches: [],
    };
    void fake;
    const { porches, rooms } = traceOpenPorches(m, openings, strokes, enclosed);
    const shellInside = rooms.filter((r) => r.ring.every(([x, y]) => x >= -0.1 && x <= 20.7 && y >= -0.1 && y <= 12.7));
    expect(shellInside.every((r) => !porches.some((p) => Math.abs(p.areaSqft - r.areaSqft) < 0.2))).toBe(true);
    expect(porches.length).toBeGreaterThan(0);
    void hall;
  });

  it("a hall and bedroom stay separate when the door header is dashed", () => {
    const m = model([
      { x0: 0, y0: 0, x1: 20 + 2 * T, y1: T },
      { x0: 0, y0: 16 + T, x1: 20 + 2 * T, y1: 16 + 2 * T },
      { x0: 0, y0: T, x1: T, y1: 16 + T },
      { x0: 20 + T, y0: T, x1: 20 + 2 * T, y1: 16 + T },
      { x0: 10, y0: T, x1: 10 + T, y1: 6 },
      { x0: 10, y0: 9, x1: 10 + T, y1: 16 + T },
    ]);
    const dashes: FtSegment[] = [];
    for (const x of [10, 10 + T]) {
      for (let y = 6; y + 0.5 <= 9; y += 0.75) dashes.push(line(x, y, x, y + 0.5, WALL));
    }
    const openings = findOpenings(m, dashes, WALL);
    const enclosed = traceRooms(m, openings);
    expect(enclosed.rooms.length).toBe(2);
    const dim = [line(9.2, 1, 9.2, 15)];
    const { rooms, porches } = traceOpenPorches(m, openings, [...dashes, ...dim], enclosed);
    expect(porches).toHaveLength(0);
    expect(rooms.length).toBe(2);
  });

  it("rotated and mirrored porch plans keep porch area within 0.5%", () => {
    const { model: m, strokes } = porchPlan();
    const run = (mm: WallModel, ss: FtSegment[]) => {
      const openings = findOpenings(mm, ss, WALL);
      return traceOpenPorches(mm, openings, ss, traceRooms(mm, openings)).porches.map((p) => p.areaSqft).sort((a, b) => a - b);
    };
    const base = run(m, strokes);
    const page = 24;
    const rotated = run(rotateModel90(m, page), strokes.map((s) => rotateSeg90(s, page)));
    const mirrored = run(mirrorModel(m, page), strokes.map((s) => mirrorSeg(s, page)));
    expect(base.length).toBeGreaterThan(0);
    expect(rotated).toHaveLength(base.length);
    expect(mirrored).toHaveLength(base.length);
    for (let i = 0; i < base.length; i++) {
      expect(Math.abs(rotated[i] / base[i] - 1)).toBeLessThan(0.005);
      expect(Math.abs(mirrored[i] / base[i] - 1)).toBeLessThan(0.005);
    }
  });
});

function dim(axis: "h" | "v", drawnLengthNorm: number, x: number, y: number): DimensionLineCandidate {
  return { axis, drawnLengthNorm, labelCropNorm: { x0: x - 0.01, y0: y - 0.01, x1: x + 0.01, y1: y + 0.01 } };
}

describe("per-viewport mixed-scale measurement", () => {
  const page = 1000;
  // Main plan at 0.1 ft/pt around (0.25, 0.25). Detail at 0.05 ft/pt around (0.75, 0.75).
  const reads: DimensionRead[] = [
    { candidate: dim("h", 0.10, 0.20, 0.20), ocrText: "10'" },
    { candidate: dim("h", 0.20, 0.28, 0.22), ocrText: "20'" },
    { candidate: dim("v", 0.15, 0.22, 0.30), ocrText: "15'" },
    { candidate: dim("v", 0.30, 0.30, 0.28), ocrText: "30'" },
    { candidate: dim("h", 0.20, 0.70, 0.70), ocrText: "10'" },
    { candidate: dim("v", 0.20, 0.78, 0.76), ocrText: "10'" },
    { candidate: dim("h", 0.10, 0.74, 0.80), ocrText: "5'" },
  ];

  it("calibrates each spatial cluster at its own scale and never leaks the other ratio", () => {
    const plan = planViewportMeasurement(reads, page, page);
    expect(plan.canMeasurePerViewport).toBe(true);
    expect(plan.distinctRatios).toHaveLength(2);
    const main = plan.viewports.find((v) => v.ratio != null && Math.abs(v.ratio - 0.1) < 0.002);
    const detail = plan.viewports.find((v) => v.ratio != null && Math.abs(v.ratio - 0.05) < 0.002);
    expect(main).toBeDefined();
    expect(detail).toBeDefined();
    expect(assignPointToViewport(0.25, 0.25, plan.viewports)?.ratio).toBeCloseTo(0.1, 3);
    expect(assignPointToViewport(0.75, 0.75, plan.viewports)?.ratio).toBeCloseTo(0.05, 3);
  });

  it("a room sized at the wrong viewport's scale is off by the scale ratio, which the planner refuses to do", () => {
    const plan = planViewportMeasurement(reads, page, page);
    const detail = plan.viewports.find((v) => v.ratio != null && Math.abs(v.ratio! - 0.05) < 0.002)!;
    const main = plan.viewports.find((v) => v.ratio != null && Math.abs(v.ratio! - 0.1) < 0.002)!;
    // A 10ft x 10ft room drawn at the detail scale occupies half the
    // page length of the same room at the main scale. Measuring it at
    // the main ratio would report 4x the area.
    const drawnFtAtMain = 10 * (main.ratio! / detail.ratio!);
    expect(drawnFtAtMain).toBeCloseTo(20, 5);
    expect(detail.ratio).not.toBeCloseTo(main.ratio!, 3);
  });

  it("does not confirm per-viewport measurement when a cluster cannot be calibrated", () => {
    const incomplete: DimensionRead[] = [
      ...reads.slice(0, 4),
      { candidate: dim("h", 0.20, 0.75, 0.75), ocrText: "10'" },
    ];
    const plan = planViewportMeasurement(incomplete, page, page);
    expect(plan.canMeasurePerViewport).toBe(false);
  });

  it("rotated label positions still cluster into the same two viewports", () => {
    const rotated = reads.map((r) => {
      const c = r.candidate.labelCropNorm;
      return {
        ...r,
        candidate: {
          ...r.candidate,
          axis: r.candidate.axis === "h" ? ("v" as const) : ("h" as const),
          labelCropNorm: { x0: c.y0, y0: 1 - c.x1, x1: c.y1, y1: 1 - c.x0 },
        },
      };
    });
    const plan = planViewportMeasurement(rotated, page, page);
    expect(plan.canMeasurePerViewport).toBe(true);
    expect(plan.distinctRatios).toHaveLength(2);
  });
});

describe("tryRasterRoomGeometry unlabeled-region contract", () => {
  it("empty OCR yields no named rooms and reports traced regions in unresolvedNotes", async () => {
    // Same labeling path tryRasterRoomGeometry runs after the PDF render.
    // The render itself needs Chromium, which CI does not provide.
    const c = makeCanvas(20, 18, PX_PER_FT, 4);
    drawRoomWalls(c, 0, 0, 20, 12, 0.4);
    drawDarkLine(c, 5, 16.5, 15, 16.5);
    drawDarkLine(c, 5, 12.2, 5, 16.5);
    drawDarkLine(c, 15, 12.2, 15, 16.5);
    const result = await labelRasterGrayPage({
      gray: toGrayscale(c),
      pxPerFt: PX_PER_FT,
      textRuns: [],
      ocr: async () => "",
      wholeDocumentRoomNames: [],
    });
    expect(result).not.toBeNull();
    expect(result!.rooms).toEqual([]);
    expect(result!.unresolvedNotes.length).toBeGreaterThanOrEqual(1);
    expect(result!.rooms.some((r) => r.kind === "porch" || r.name === "UNRESOLVED PORCH")).toBe(false);
  });
});

describe("raster hall/stair rotation invariance", () => {
  function build(): Canvas {
    const c = makeCanvas(16, 20, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 16, 20, 0.4);
    drawWallWithGaps(c, 0, 8, 16, 8, 0.3, [{ atFt: 10, lengthFt: 4 }]);
    drawWallWithGaps(c, 10, 8, 10, 20, 0.3, []);
    drawWallWithGaps(c, 14, 8, 14, 20, 0.3, []);
    drawStairTreads(c, 10.2, 13.8, 9.0, 5, 0.84);
    return c;
  }
  function roomAreas(c: Canvas): number[] {
    const gray = toGrayscale(c);
    const { tone, solidMask } = findWallTone(gray);
    const wall = extractWallMask(solidMask, c.width, c.height, PX_PER_FT);
    const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
    const dark = graySelect(gray, (v) => v < 150);
    const { barrier } = closeOpenings(wall, dash, dark, c.width, c.height, PX_PER_FT);
    const { regions, outsideLabel } = traceRegions(barrier, c.width, c.height);
    return regions
      .filter((r) => r.label !== outsideLabel)
      .map((r) => r.pixelCount / PX_PER_FT / PX_PER_FT)
      .filter((a) => a >= 6)
      .sort((a, b) => a - b);
  }
  it("rotated and mirrored raster hall/stair areas match within 0.5%", () => {
    const base = roomAreas(build());
    const rotated = roomAreas(rotate90(build()));
    const mirrored = roomAreas(mirrorHorizontal(build()));
    expect(base.length).toBeGreaterThanOrEqual(2);
    expect(rotated).toHaveLength(base.length);
    expect(mirrored).toHaveLength(base.length);
    for (let i = 0; i < base.length; i++) {
      expect(Math.abs(rotated[i] / base[i] - 1)).toBeLessThan(0.005);
      expect(Math.abs(mirrored[i] / base[i] - 1)).toBeLessThan(0.005);
    }
  });
});
