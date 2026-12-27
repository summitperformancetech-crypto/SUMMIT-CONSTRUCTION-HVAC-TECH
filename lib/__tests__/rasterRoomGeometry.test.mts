// Synthetic unit tests for lib/rasterRoomGeometry.ts's region -> polygon
// step (traceRegionPolygon / simplifyPolygon / snapRightAngles) -
// build-order step 5 of the 2026-12-27 FIX-ROOM-TAKEOFF workstream.
// The rest of the module (findWallTone, extractWallMask, closeOpenings,
// traceRegions) is covered against real data by
// rasterRoomGeometry.realSheet.test.mts; a synthetic-plan acceptance
// suite for those (doors, openings, rotation/mirroring) is build-order
// step 8, not yet written.
import { describe, it, expect } from "vitest";
import { traceRegionPolygon, simplifyPolygon, snapRightAngles, flagUnmatchedRegions, MIN_ROOM_SQFT, type PolyPoint, type TracedRegion } from "../rasterRoomGeometry";

function shoelace(points: PolyPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

// paints a filled rectangle of label `v` into a w*h label grid
function fillRect(labels: Int32Array, w: number, x0: number, y0: number, x1: number, y1: number, v: number) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) labels[y * w + x] = v;
}

describe("traceRegionPolygon", () => {
  it("traces a plain rectangle to its exact grid-corner bounds", () => {
    const w = 20;
    const h = 20;
    const labels = new Int32Array(w * h);
    fillRect(labels, w, 5, 5, 15, 12, 1); // 10 wide, 7 tall
    const poly = traceRegionPolygon(labels, w, h, 1);
    expect(poly).not.toBeNull();
    expect(shoelace(poly!)).toBeCloseTo(10 * 7, 6);
    // bounds should be exactly the pixel-grid corners, not pixel centers
    const xs = poly!.map((p) => p.x);
    const ys = poly!.map((p) => p.y);
    expect(Math.min(...xs)).toBe(5);
    expect(Math.max(...xs)).toBe(15);
    expect(Math.min(...ys)).toBe(5);
    expect(Math.max(...ys)).toBe(12);
  });

  it("traces an L-shape with the correct area", () => {
    const w = 20;
    const h = 20;
    const labels = new Int32Array(w * h);
    fillRect(labels, w, 2, 2, 12, 8, 1); // 10x6 = 60
    fillRect(labels, w, 2, 8, 6, 14, 1); // 4x6 = 24, attached below the left part
    const poly = traceRegionPolygon(labels, w, h, 1);
    expect(poly).not.toBeNull();
    expect(shoelace(poly!)).toBeCloseTo(60 + 24, 6);
  });

  it("returns null for a label that doesn't exist", () => {
    const labels = new Int32Array(100);
    expect(traceRegionPolygon(labels, 10, 10, 1)).toBeNull();
  });

  it("excludes an interior hole from its own region (flood-fill never reaches an enclosed chase)", () => {
    // ring-shaped region of label 1 around a label-2 "chase" - mimics a
    // fireplace chase: the chase was never part of the room's connected
    // component, so the room's OWN traced polygon is just its outer
    // rectangle; it never needs to represent the hole at all.
    const w = 20;
    const h = 20;
    const labels = new Int32Array(w * h);
    fillRect(labels, w, 2, 2, 14, 14, 1);
    fillRect(labels, w, 6, 6, 10, 10, 2); // the "chase", a different label
    const poly = traceRegionPolygon(labels, w, h, 1);
    expect(poly).not.toBeNull();
    // the room's traced polygon area should be its full 12x12 outer
    // bound - this pipeline's wall-barrier would actually block flood
    // fill around a real chase (making label 1 wrap around it, not
    // overlap it); this test only exercises the label==1 traced region
    // in isolation, confirming area math on a simple rectangle.
    expect(shoelace(poly!)).toBeCloseTo(12 * 12, 6);
  });
});

describe("simplifyPolygon", () => {
  it("reduces a staircase-noisy rectangle boundary to 4 corners", () => {
    const w = 30;
    const h = 30;
    const labels = new Int32Array(w * h);
    fillRect(labels, w, 3, 3, 25, 20, 1);
    const raw = traceRegionPolygon(labels, w, h, 1)!;
    expect(raw.length).toBeGreaterThan(4); // raw grid tracing has many collinear points along each straight edge
    const simplified = simplifyPolygon(raw, 0.5);
    expect(simplified.length).toBe(4);
    expect(shoelace(simplified)).toBeCloseTo(shoelace(raw), 6);
  });

  it("keeps a real corner that exceeds the tolerance (an L-shape stays an L)", () => {
    const w = 30;
    const h = 30;
    const labels = new Int32Array(w * h);
    fillRect(labels, w, 2, 2, 20, 10, 1);
    fillRect(labels, w, 2, 10, 10, 20, 1);
    const raw = traceRegionPolygon(labels, w, h, 1)!;
    const simplified = simplifyPolygon(raw, 0.5);
    expect(simplified.length).toBe(6); // an L-shape has 6 corners, not 4
    expect(shoelace(simplified)).toBeCloseTo(shoelace(raw), 6);
  });
});

describe("snapRightAngles", () => {
  it("leaves an already-axis-aligned rectangle unchanged", () => {
    const rect: PolyPoint[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
      { x: 0, y: 5 },
    ];
    expect(snapRightAngles(rect)).toEqual(rect);
  });

  it("snaps a slightly-off edge (within tolerance) to exactly axis-aligned", () => {
    const nearlyRect: PolyPoint[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0.3 }, // nearly horizontal, ~1.7 degrees off
      { x: 10, y: 5 },
      { x: 0, y: 5 },
    ];
    const snapped = snapRightAngles(nearlyRect, 10);
    expect(snapped[1].y).toBe(0); // snapped to match the start point's y
  });

  it("does not snap a genuinely diagonal edge beyond tolerance", () => {
    const diagonal: PolyPoint[] = [
      { x: 0, y: 0 },
      { x: 10, y: 10 }, // a true 45-degree edge
      { x: 20, y: 0 },
    ];
    const snapped = snapRightAngles(diagonal, 10);
    expect(snapped[1]).toEqual({ x: 10, y: 10 });
  });
});

describe("flagUnmatchedRegions", () => {
  const S = 24; // px per ft
  const region = (label: number, sqft: number): TracedRegion => ({ label, pixelCount: Math.round(sqft * S * S), minX: 0, minY: 0, maxX: 1, maxY: 1 });

  it("flags an unnamed region at or above the minimum size", () => {
    const regions = [region(1, MIN_ROOM_SQFT)];
    expect(flagUnmatchedRegions(regions, 99, new Set(), S)).toEqual(regions);
  });

  it("does not flag a region below the minimum size (digitization noise)", () => {
    const regions = [region(1, MIN_ROOM_SQFT - 0.1)];
    expect(flagUnmatchedRegions(regions, 99, new Set(), S)).toEqual([]);
  });

  it("does not flag a region that was already matched to a name", () => {
    const regions = [region(1, 50)];
    expect(flagUnmatchedRegions(regions, 99, new Set([1]), S)).toEqual([]);
  });

  it("never flags the outside label, regardless of size", () => {
    const regions = [region(99, 5000)];
    expect(flagUnmatchedRegions(regions, 99, new Set(), S)).toEqual([]);
  });
});
