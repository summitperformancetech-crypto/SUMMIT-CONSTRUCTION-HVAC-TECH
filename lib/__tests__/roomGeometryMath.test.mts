// Low-level, isolated unit tests for the pure primitives STEP 3 of
// REFERENCE-DOCS/summit-takeoff-pipeline-claude-code-prompt.md calls out
// by name (shoelace/perimeter/point-in-polygon, wall-pair detection,
// "a dimension line must not be a wall" fixture) - distinct from
// roomGeometryPipeline.test.mts, which exercises the same underlying
// code but only indirectly, through the full Stage 3-6 orchestration.
import { describe, it, expect } from "vitest";
import { polygonAreaFt, perimeterFt, pointInPolygon } from "../roomGeometryPipeline";
import { isolateStructure } from "../pdfRoomGeometry";
import type { ParsedPage, NormSegment } from "../pdfRoomGeometry";

describe("polygonAreaFt (shoelace)", () => {
  it("computes a unit square's area as 1", () => {
    const square: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    expect(polygonAreaFt(square)).toBeCloseTo(1, 10);
  });

  it("computes a right triangle's area correctly", () => {
    const triangle: [number, number][] = [
      [0, 0],
      [4, 0],
      [0, 3],
    ];
    expect(polygonAreaFt(triangle)).toBeCloseTo(6, 10);
  });

  it("is winding-order independent (CW and CCW give the same positive area)", () => {
    const ccw: [number, number][] = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ];
    const cw = [...ccw].reverse() as [number, number][];
    expect(polygonAreaFt(cw)).toBeCloseTo(polygonAreaFt(ccw), 10);
    expect(polygonAreaFt(ccw)).toBeCloseTo(4, 10);
  });

  it("returns 0 for a degenerate (<3 vertex) polygon", () => {
    expect(polygonAreaFt([])).toBe(0);
    expect(polygonAreaFt([[0, 0]])).toBe(0);
    expect(
      polygonAreaFt([
        [0, 0],
        [1, 1],
      ]),
    ).toBe(0);
  });
});

describe("perimeterFt", () => {
  it("computes a unit square's perimeter as 4", () => {
    const square: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    expect(perimeterFt(square)).toBeCloseTo(4, 10);
  });

  it("computes a 3-4-5 right triangle's perimeter as 12", () => {
    const triangle: [number, number][] = [
      [0, 0],
      [4, 0],
      [4, 3],
    ];
    expect(perimeterFt(triangle)).toBeCloseTo(12, 10);
  });
});

describe("pointInPolygon", () => {
  const square: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];

  it("reports a centered point as inside", () => {
    expect(pointInPolygon(5, 5, square)).toBe(true);
  });

  it("reports a point well outside the bounds as outside", () => {
    expect(pointInPolygon(20, 20, square)).toBe(false);
    expect(pointInPolygon(-5, 5, square)).toBe(false);
  });

  it("reports a point just inside each edge as inside", () => {
    expect(pointInPolygon(0.5, 5, square)).toBe(true);
    expect(pointInPolygon(9.5, 5, square)).toBe(true);
    expect(pointInPolygon(5, 0.5, square)).toBe(true);
    expect(pointInPolygon(5, 9.5, square)).toBe(true);
  });
});

function wallPair(axis: "h" | "v", pos: number, lo: number, hi: number, thickness = 0.004): NormSegment[] {
  const p2 = pos + thickness;
  return axis === "h"
    ? [
        { x1: lo, y1: pos, x2: hi, y2: pos, widthPx: 2, gray: 0 },
        { x1: lo, y1: p2, x2: hi, y2: p2, widthPx: 2, gray: 0 },
      ]
    : [
        { x1: pos, y1: lo, x2: pos, y2: hi, widthPx: 2, gray: 0 },
        { x1: p2, y1: lo, x2: p2, y2: hi, widthPx: 2, gray: 0 },
      ];
}

function emptyPage(segments: NormSegment[]): ParsedPage {
  return { segments, widthPt: 792, heightPt: 792, renderWidthPx: 1000, renderHeightPx: 1000 };
}

describe("isolateStructure - wall-pair detection", () => {
  it("recognizes a real double-line wall pair as wall material", () => {
    const segments = wallPair("h", 0.2, 0.1, 0.9);
    const structure = isolateStructure(emptyPage(segments), []);
    expect(structure.wallSegments.length).toBeGreaterThan(0);
  });

  it("Bug 3 regression: a lone, unpaired single-stroke line is NOT treated as a wall", () => {
    // Same scenario as roomGeometryPipeline.test.mts's Bug 3 fixture, but
    // isolated to isolateStructure's own contract rather than the full
    // pipeline: a real wall pair plus one stray single-stroke line with
    // no parallel partner (the signature of a dimension/extension line,
    // never a wall in this drawing convention).
    const wall = wallPair("h", 0.2, 0.1, 0.9);
    const dimensionLine: NormSegment = { x1: 0.15, y1: 0.5, x2: 0.85, y2: 0.5, widthPx: 1, gray: 0 };
    const structure = isolateStructure(emptyPage([...wall, dimensionLine]), []);

    // The lone stroke must not appear among the recognized wall faces:
    // every wall-face segment's y should sit on the real pair (0.2 or
    // 0.204), never on the stray line's y=0.5.
    for (const s of structure.wallSegments) {
      expect(Math.abs(s.y1 - 0.5)).toBeGreaterThan(0.01);
    }
  });
});

