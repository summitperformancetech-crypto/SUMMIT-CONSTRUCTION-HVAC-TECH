import { describe, it, expect } from "vitest";
import { findWallFillColor, findOpenings, traceRooms, type FillPath, type FtSegment, type WallModel, type Box } from "../vectorWallGeometry";

const WALL = "#a4a4a4";
const T = 0.29; // a real interior wall thickness on the Schneider sheets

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

const line = (x1: number, y1: number, x2: number, y2: number, color = "#000000", widthFt = 0.032): FtSegment => ({ x1, y1, x2, y2, color, widthFt });

// A run of 0.5ft dash fragments with 0.25ft gaps, like the real sheet's headers.
function dashes(x0: number, x1: number, y: number): FtSegment[] {
  const out: FtSegment[] = [];
  for (let x = x0; x + 0.5 <= x1; x += 0.75) out.push(line(x, y, x + 0.5, y, WALL));
  return out;
}

// Two collinear horizontal wall pieces with a gap from x=5 to x=8 (3ft).
const straightWallWithGap = (): WallModel => model([
  { x0: 0, y0: 10, x1: 5, y1: 10 + T },
  { x0: 8, y0: 10, x1: 13, y1: 10 + T },
]);

describe("findWallFillColor", () => {
  const rect = (color: string, w: number, h: number): FillPath => ({
    color,
    rings: [
      [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ],
    ],
  });

  it("picks the many-times-repeated wall color over one huge logo fill and a rarely used masking color", () => {
    const fills: FillPath[] = [
      ...Array.from({ length: 40 }, () => rect(WALL, 60, 5)),
      rect("#000000", 400, 300), // one-off title-block graphic
      ...Array.from({ length: 4 }, () => rect("#ffffff", 200, 150)), // masking boxes
    ];
    expect(findWallFillColor(fills, 2592, 1728)).toBe(WALL);
  });
});

describe("findOpenings - evidence rules ported from the raster module", () => {
  it("closes a door when a leaf is hinged at a jamb", () => {
    const leaf = line(8, 10 + T, 5.9, 10 + T + 2.1); // 3ft leaf swinging off the right jamb
    const openings = findOpenings(straightWallWithGap(), [leaf], WALL);
    expect(openings.map((o) => o.why)).toContain("door leaf");
    expect(openings[0].widthFt).toBeCloseTo(3, 6);
  });

  it("closes a double door whose two leaves are each half the opening wide", () => {
    const m = model([
      { x0: 0, y0: 10, x1: 5, y1: 10 + T },
      { x0: 9, y0: 10, x1: 14, y1: 10 + T },
    ]);
    const leaves = [line(5, 10 + T, 6.41, 10 + T + 1.41), line(9, 10 + T, 7.59, 10 + T + 1.41)]; // 2.0ft each, 4.0ft opening
    expect(findOpenings(m, leaves, WALL).map((o) => o.why)).toContain("door leaf");
  });

  it("closes a dashed header", () => {
    const openings = findOpenings(straightWallWithGap(), [...dashes(5, 8, 10), ...dashes(5, 8, 10 + T)], WALL);
    expect(openings.map((o) => o.why)).toContain("header/window");
  });

  it("closes a window drawn as two glass lines spanning the gap", () => {
    const glass = [line(5, 10.1, 8, 10.1), line(5, 10.2, 8, 10.2)];
    expect(findOpenings(straightWallWithGap(), glass, WALL).map((o) => o.why)).toContain("window/door line");
  });

  it("leaves a gap open when the drawing shows no evidence at all", () => {
    expect(findOpenings(straightWallWithGap(), [], WALL)).toEqual([]);
  });

  it("does not treat a short gray stroke's color as a header unless it covers the gap", () => {
    const oneDash = [line(5.5, 10, 6, 10, WALL)]; // 0.5 of 3ft = 17%
    expect(findOpenings(straightWallWithGap(), oneDash, WALL)).toEqual([]);
  });

  it("closes a door between two short 0.5ft jambs (front door flanked by sidelights)", () => {
    const m = model([
      { x0: 0, y0: 10, x1: 3, y1: 10 + T },
      { x0: 4.5, y0: 10, x1: 5, y1: 10 + T }, // jamb
      { x0: 8, y0: 10, x1: 8.5, y1: 10 + T }, // jamb
      { x0: 10, y0: 10, x1: 13, y1: 10 + T },
    ]);
    const threshold = line(5, 10 + T, 8, 10 + T, "#000000", 0.047);
    const leaf = line(8, 10, 5.88, 7.88);
    expect(findOpenings(m, [threshold, leaf], WALL).some((o) => o.box.x0 === 5 && o.box.x1 === 8)).toBe(true);
  });

  it("at a corner, does not let unrelated strokes elsewhere on the sheet chain two glass lines into one", () => {
    // Vertical run ending at a corner (a perpendicular wall beside its end),
    // gap 54.17 -> 61.17, two glass lines 0.04ft apart spanning it, and a
    // column of tiny text-glyph strokes ~0.008ft apart far away along the
    // same axis - the exact A3.0 fish-tank configuration.
    const m = model([
      { x0: 58.3, y0: 51.79, x1: 58.59, y1: 54.17 },
      { x0: 56.59, y0: 53.88, x1: 58.59, y1: 54.17 }, // perpendicular wall at the run's end
      { x0: 56.59, y0: 61.17, x1: 58.59, y1: 61.46 },
    ]);
    const glass = [line(58.55, 54.25, 58.55, 61.08), line(58.59, 54.25, 58.59, 61.08)];
    const glyphs = Array.from({ length: 12 }, (_, i) => line(58.5 + i * 0.008, 37.3, 58.5 + i * 0.008, 37.4));
    const openings = findOpenings(m, [...glass, ...glyphs], WALL);
    expect(openings.some((o) => o.why === "glass line" && o.box.y0 === 54.17 && o.box.y1 === 61.17)).toBe(true);
  });

  it("does not chain two glass lines together through text fragments lying between them inside the gap", () => {
    const m = model([
      { x0: 58.3, y0: 51.79, x1: 58.59, y1: 54.17 },
      { x0: 56.59, y0: 53.88, x1: 58.59, y1: 54.17 },
      { x0: 56.59, y0: 61.17, x1: 58.59, y1: 61.46 },
    ]);
    const glass = [line(58.55, 54.25, 58.55, 61.08), line(58.59, 54.25, 58.59, 61.08)];
    const glyphs = [58.555, 58.563, 58.571, 58.579, 58.587].map((x) => line(x, 57.0, x, 57.1));
    const openings = findOpenings(m, [...glass, ...glyphs], WALL);
    expect(openings.some((o) => o.why === "glass line" && o.box.y0 === 54.17 && o.box.y1 === 61.17)).toBe(true);
  });

  it("lets a square column carry a dashed beam in either direction (porch beam jog)", () => {
    const col = 0.4583333333333357; // a drawn 0.46ft square: sides differ by ~1e-15 after unit conversion
    const m = model([
      { x0: 53.63, y0: 20.0, x1: 53.63 + col, y1: 20.0 + 0.45833333333333215 },
      { x0: 53.63, y0: 17.63, x1: 53.63 + col, y1: 17.63 + 0.45833333333333215 },
    ]);
    const beam: FtSegment[] = [];
    for (const x of [53.63, 54.09]) for (const [a, b] of [[18.08, 18.54], [18.79, 19.29], [19.54, 20.0]]) beam.push(line(x, a, x, b, WALL));
    expect(findOpenings(m, beam, WALL).some((o) => o.why === "header/window")).toBe(true);
  });
});

describe("findOpenings - stair edge", () => {
  // Corner run at the top of a 4ft flight: a perpendicular wall at the
  // run's end makes the raster rules demand a header or 2 lines, which a
  // stair top doesn't have - the flight itself is the evidence.
  const stairTop = (): WallModel => model([
    { x0: 90.34, y0: 51.79, x1: 91.47, y1: 52.08 },
    { x0: 91.17, y0: 51.79, x1: 91.47, y1: 59.5 }, // center wall between flights
    { x0: 95.47, y0: 51.29, x1: 95.76, y1: 74.46 }, // far wall
  ]);
  const treads = (ys: number[]) => ys.map((y) => line(91.47, y, 95.47, y));

  it("closes the top of a flight of evenly spaced treads", () => {
    const openings = findOpenings(stairTop(), treads([52.83, 53.67, 54.5, 55.34]), WALL);
    expect(openings.some((o) => o.why === "stair edge" && o.widthFt === 4)).toBe(true);
  });

  it("does not close with only two parallel lines", () => {
    expect(findOpenings(stairTop(), treads([52.83, 53.67]), WALL).some((o) => o.why === "stair edge")).toBe(false);
  });

  it("does not close for unevenly spaced lines (not a flight)", () => {
    expect(findOpenings(stairTop(), treads([52.83, 53.67, 55.6]), WALL).some((o) => o.why === "stair edge")).toBe(false);
  });

  it("does not close for lines spaced like decking or cabinetry rather than treads", () => {
    expect(findOpenings(stairTop(), treads([52.4, 52.85, 53.3, 53.75]), WALL).some((o) => o.why === "stair edge")).toBe(false);
  });
});

describe("traceRooms", () => {
  // Two 10x10 rooms (inside faces) sharing a wall with a 3ft door in it.
  const twoRooms = (): WallModel => model([
    { x0: 0, y0: 0, x1: 20 + 3 * T, y1: T }, // bottom
    { x0: 0, y0: 10 + T, x1: 20 + 3 * T, y1: 10 + 2 * T }, // top
    { x0: 0, y0: T, x1: T, y1: 10 + T }, // left
    { x0: 20 + 2 * T, y0: T, x1: 20 + 3 * T, y1: 10 + T }, // right
    { x0: 10 + T, y0: T, x1: 10 + 2 * T, y1: 4 + T }, // shared wall, below the door
    { x0: 10 + T, y0: 7 + T, x1: 10 + 2 * T, y1: 10 + T }, // shared wall, above the door
  ]);

  it("merges two rooms through an unclosed door, and splits them once the door is closed", () => {
    const merged = traceRooms(twoRooms(), []);
    expect(merged.rooms.map((r) => Math.round(r.areaSqft))).toEqual([201]);

    const door = { box: { x0: 10 + T, y0: 4 + T, x1: 10 + 2 * T, y1: 7 + T }, why: "door leaf" as const, widthFt: 3 };
    const split = traceRooms(twoRooms(), [door]);
    expect(split.rooms.map((r) => r.areaSqft).sort((a, b) => a - b)).toEqual([
      expect.closeTo(100, 1),
      expect.closeTo(100, 1),
    ]);
  });

  it("seals a CAD junction gap under 0.2ft but not a real opening", () => {
    const m = twoRooms();
    m.rings[3] = [
      [20 + 2 * T, T + 0.08],
      [20 + 3 * T, T + 0.08],
      [20 + 3 * T, 10 + T],
      [20 + 2 * T, 10 + T],
    ]; // right wall stops 0.08ft short of the bottom wall
    const door = { box: { x0: 10 + T, y0: 4 + T, x1: 10 + 2 * T, y1: 7 + T }, why: "door leaf" as const, widthFt: 3 };
    expect(traceRooms(m, [door]).rooms).toHaveLength(2);
  });

  it("does not shrink a room for a fixture island standing inside it", () => {
    const m = twoRooms();
    const door = { box: { x0: 10 + T, y0: 4 + T, x1: 10 + 2 * T, y1: 7 + T }, why: "door leaf" as const, widthFt: 3 };
    m.rings.push([
      [3, 3],
      [5, 3],
      [5, 5],
      [3, 5],
    ]); // a 2x2 island in the left room, touching nothing
    const areas = traceRooms(m, [door]).rooms.map((r) => r.areaSqft).sort((a, b) => a - b);
    expect(areas).toEqual([expect.closeTo(100, 1), expect.closeTo(100, 1)]);
  });
});
