// Build-order step 8 of the 2026-12-27 FIX-ROOM-TAKEOFF workstream:
// synthetic-plan acceptance tests for the raster wall/opening/region
// pipeline (lib/rasterRoomGeometry.ts), independent of any real
// drawing. Each fixture uses lib/__tests__/syntheticPlan.ts's drawing
// primitives, which reproduce the exact visual conventions this
// pipeline was reverse-engineered from on the real Schneider sheet
// (solid-fill wall tone, a dashed header in the 183-215 gray range, a
// dark door-leaf swing line). Every fixture here was visually and
// numerically verified against a throwaway script before being written
// as an assertion - see this file's git history for that process, not
// repeated here.
import { describe, it, expect } from "vitest";
import {
  makeCanvas,
  toGrayscale,
  drawRoomWalls,
  drawWallWithGaps,
  drawDoorLeaf,
  drawDashedHeader,
  drawDimensionLine,
  drawStairTreads,
  rotate90,
  mirrorHorizontal,
  type Canvas,
} from "./syntheticPlan";
import { findWallTone, extractWallMask, closeOpenings, traceRegions, graySelect } from "../rasterRoomGeometry";
import { checkOutlineAgainstSheetTotals, applySheetTotalConfidence } from "../sheetTotalCheck";
import type { RasterRoomResult } from "../rasterRoomLabeling";

const PX_PER_FT = 24;

type Traced = { outsideLabel: number; regions: { label: number; sqft: number }[]; openings: string[] };

function trace(c: Canvas): Traced {
  const gray = toGrayscale(c);
  const { tone, solidMask } = findWallTone(gray);
  const wall = extractWallMask(solidMask, c.width, c.height, PX_PER_FT);
  const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
  const dark = graySelect(gray, (v) => v < 150);
  const { barrier, openings } = closeOpenings(wall, dash, dark, c.width, c.height, PX_PER_FT);
  const { regions, outsideLabel } = traceRegions(barrier, c.width, c.height);
  return {
    outsideLabel,
    openings,
    regions: regions.map((r) => ({ label: r.label, sqft: r.pixelCount / PX_PER_FT / PX_PER_FT })),
  };
}

function nonOutside(t: Traced) {
  return t.regions.filter((r) => r.label !== t.outsideLabel).sort((a, b) => b.sqft - a.sqft);
}

describe("synthetic acceptance suite", () => {
  it("3ft door in a horizontal wall (ax=0) closes and separates two rooms, no merge with outside", () => {
    const c = makeCanvas(20, 16, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 20, 16, 0.4);
    drawWallWithGaps(c, 0, 8, 20, 8, 0.4, [{ atFt: 8, lengthFt: 3 }]);
    drawDoorLeaf(c, "top", 8, 8, 3);
    const t = trace(c);
    expect(t.openings.filter((o) => o === "door leaf")).toHaveLength(2);
    const rooms = nonOutside(t);
    expect(rooms).toHaveLength(2);
    for (const r of rooms) expect(r.sqft).toBeCloseTo(146.25, 0);
  });

  it("3ft door in a vertical wall (ax=1) closes and separates two rooms, no merge with outside", () => {
    // this is the exact axis the real root-cause bug lived in (see
    // lib/rasterRoomGeometry.ts's own closeOpenings comment) - a
    // regression here would mean the whole vertical-opening pass is
    // broken again.
    const c = makeCanvas(20, 10, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 20, 10, 0.4);
    drawWallWithGaps(c, 10, 0, 10, 10, 0.4, [{ atFt: 3.5, lengthFt: 3 }]);
    drawDoorLeaf(c, "left", 10, 3.5, 3);
    const t = trace(c);
    expect(t.openings.filter((o) => o === "door leaf")).toHaveLength(2);
    const rooms = nonOutside(t);
    expect(rooms).toHaveLength(2);
    for (const r of rooms) expect(r.sqft).toBeCloseTo(90.25, 0);
  });

  it("16ft dashed opening (no door leaf) closes via header evidence, no merge with outside", () => {
    const c = makeCanvas(40, 24, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 40, 24, 0.4);
    drawWallWithGaps(c, 20, 0, 20, 24, 0.4, [{ atFt: 4, lengthFt: 16 }]);
    drawDashedHeader(c, 20, 4, 20, 20);
    const t = trace(c);
    expect(t.openings.every((o) => o === "header/window" || o === "header")).toBe(true);
    expect(t.openings.length).toBeGreaterThanOrEqual(1);
    const rooms = nonOutside(t);
    expect(rooms).toHaveLength(2);
    for (const r of rooms) expect(r.sqft).toBeCloseTo(458.25, 0);
  });

  it("18ft garage door opening on an exterior wall closes, garage doesn't leak to outside", () => {
    const c = makeCanvas(30, 22, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 30, 22, 0.4, [{ side: "bottom", atFt: 4, lengthFt: 18 }]);
    drawDashedHeader(c, 4, 22, 22, 22);
    const t = trace(c);
    expect(t.openings.every((o) => o === "header/window" || o === "header")).toBe(true);
    const rooms = nonOutside(t);
    expect(rooms).toHaveLength(1);
    expect(rooms[0].sqft).toBeCloseTo(634.25, 0);
  });

  it("12sf closet attached via a 2ft door traces as its own small room, not merged or dropped", () => {
    const c = makeCanvas(20, 14, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 20, 14, 0.4);
    drawRoomWalls(c, 14, 0, 17, 4, 0.3, [{ side: "bottom", atFt: 0.5, lengthFt: 2 }]);
    drawDoorLeaf(c, "bottom", 4, 14.5, 2);
    const rooms = nonOutside(trace(c));
    expect(rooms).toHaveLength(2);
    const closet = rooms.find((r) => r.sqft < 15);
    expect(closet).toBeDefined();
    expect(closet!.sqft).toBeGreaterThanOrEqual(6); // comfortably above MIN_ROOM_SQFT, never silently dropped
    expect(closet!.sqft).toBeCloseTo(9.15, 0);
  });

  it("stair treads inside a room never fragment it or get mistaken for a wall", () => {
    const c = makeCanvas(10, 20, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 10, 20, 0.4);
    drawStairTreads(c, 1, 9, 2, 14, 1.2);
    const t = trace(c);
    expect(t.openings).toEqual([]); // no real opening in this fixture - treads aren't one
    const rooms = nonOutside(t);
    expect(rooms).toHaveLength(1); // one room, not fragmented by the tread lines
    expect(rooms[0].sqft).toBeCloseTo(185.25, 0);
  });

  it("a dimension line crossing an open hallway's interior doesn't split it", () => {
    const c = makeCanvas(30, 8, PX_PER_FT);
    drawRoomWalls(c, 0, 0, 30, 8, 0.4);
    drawDimensionLine(c, 3, 4, 27, 4);
    const rooms = nonOutside(trace(c));
    expect(rooms).toHaveLength(1);
    expect(rooms[0].sqft).toBeCloseTo(221.25, 0);
  });

  it("the same plan rotated 90 degrees and mirrored traces the identical set of room areas (within 0.5%)", () => {
    const build = () => {
      const c = makeCanvas(20, 14, PX_PER_FT);
      drawRoomWalls(c, 0, 0, 20, 14, 0.4);
      drawRoomWalls(c, 14, 0, 17, 4, 0.3, [{ side: "bottom", atFt: 0.5, lengthFt: 2 }]);
      drawDoorLeaf(c, "bottom", 4, 14.5, 2);
      return c;
    };
    const baseAreas = nonOutside(trace(build())).map((r) => r.sqft);
    const rotatedAreas = nonOutside(trace(rotate90(build()))).map((r) => r.sqft);
    const mirroredAreas = nonOutside(trace(mirrorHorizontal(build()))).map((r) => r.sqft);

    expect(rotatedAreas).toHaveLength(baseAreas.length);
    expect(mirroredAreas).toHaveLength(baseAreas.length);
    for (let i = 0; i < baseAreas.length; i++) {
      expect(rotatedAreas[i]).toBeGreaterThan(baseAreas[i] * 0.995);
      expect(rotatedAreas[i]).toBeLessThan(baseAreas[i] * 1.005);
      expect(mirroredAreas[i]).toBeGreaterThan(baseAreas[i] * 0.995);
      expect(mirroredAreas[i]).toBeLessThan(baseAreas[i] * 1.005);
    }
  });

  it("a plan 10% off its printed total produces zero confirmed rooms", () => {
    // real, correctly-measured geometry (two clean single-named
    // conditioned rooms summing to 300 sf) against a printed total
    // that's 10% off (330, not 300) - per the build order, this must
    // never be "fixed" by adjusting the geometry; every room instead
    // drops out of the confirmed tier.
    const room = (name: string, sqft: number): RasterRoomResult => ({
      names: [name],
      name,
      polygonFt: [],
      netAreaSqft: sqft,
      grossAreaSqft: sqft + 10,
      perimeterFt: 40,
      pinNorm: [0, 0],
      sourceRegionLabel: 1,
      confidence: 0.9, // the old flat constant this mechanism replaces
    });
    const rooms = [room("Living Room", 180), room("Bedroom", 120)];
    // the traced outline (300 sf here) against a printed A/C 10% larger
    const sheetCheck = checkOutlineAgainstSheetTotals(300, rooms, [{ label: "A/C", sqft: 330 }]);
    expect(sheetCheck.status).toBe("unresolved");
    expect(sheetCheck.diffPct).toBeCloseTo(9.1, 1);

    const { rooms: revised } = applySheetTotalConfidence(rooms, sheetCheck);
    expect(revised.every((r) => r.confidence < 0.95)).toBe(true); // zero rooms reach "confirmed"
    // and the geometry itself was never touched to try to match 330
    expect(revised[0].netAreaSqft).toBe(180);
    expect(revised[1].netAreaSqft).toBe(120);
  });
});
