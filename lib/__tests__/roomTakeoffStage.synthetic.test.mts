// Stage-level path that always runs: tracing, porch step, labeling merge
// into a recorded vision room list, then measured-area rules. The live
// bug this locks is an interior door header beside a parallel dimension
// line merging rooms into a porch.
import { describe, it, expect } from "vitest";
import { findOpenings, traceRooms, traceOpenPorches, type WallModel, type Box, type FtSegment } from "../vectorWallGeometry";
import { mergeMeasuredRooms, type MeasuredSpace } from "../roomArea";
import { findMeasuredRoomMatch, roomNameKey } from "../roomMatch";
import { nameUnlabeledRegions, splitCompoundRooms } from "../vectorRoomGeometryStage";
import type { ExtractedRoom } from "../drawingExtraction";

const T = 0.29;
const WALL = "#a4a4a4";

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

const line = (x1: number, y1: number, x2: number, y2: number): FtSegment => ({
  x1, y1, x2, y2, color: "#000000", widthFt: 0.032,
});

describe("stage path: interior header beside a dimension line", () => {
  it("keeps the two rooms separate and applies measured areas by sheet", async () => {
    const m = model([
      { x0: 0, y0: 0, x1: 20, y1: T },
      { x0: 0, y0: 12, x1: 20, y1: 12 + T },
      { x0: 0, y0: T, x1: T, y1: 12 },
      { x0: 20 - T, y0: T, x1: 20, y1: 12 },
      { x0: 10, y0: T, x1: 10 + T, y1: 5 },
      { x0: 10, y0: 8, x1: 10 + T, y1: 12 },
    ]);
    const openings = findOpenings(m, [line(10, 5, 10 + T, 5), line(10, 8, 10 + T, 8)], WALL);
    const closed = openings.length ? openings : [{ box: { x0: 10, y0: 5, x1: 10 + T, y1: 8 }, why: "header" as const, widthFt: 3 }];
    const enclosed = traceRooms(m, closed);
    const dim = [line(9.2, 1, 9.2, 11)];
    const { rooms, porches } = traceOpenPorches(m, closed, dim, enclosed);
    expect(porches).toHaveLength(0);
    expect(rooms.length).toBe(2);
    expect(rooms.every((r) => r.areaSqft < 130)).toBe(true);

    const vision: ExtractedRoom[] = [
      { name: "Master Bedroom", floor_area_sqft: 200, source_sheet: "A3.0", room_label_text: "MASTER BEDROOM" } as ExtractedRoom,
      { name: "STAIRS 1st floor", floor_area_sqft: 40, source_sheet: "A3.0", room_label_text: "STAIRS" } as ExtractedRoom,
      { name: "STAIRS 2nd floor", floor_area_sqft: 38, source_sheet: "A3.1", room_label_text: "STAIRS" } as ExtractedRoom,
    ];
    const space = (name: string, sqft: number): MeasuredSpace => ({
      name, labels: [name], polygonFt: [[0, 0], [10, 0], [10, 8], [0, 8]], netAreaSqft: sqft, grossAreaSqft: sqft,
      perimeterFt: 36, pinNorm: [0.2, 0.2], sourceRegionLabelCount: 1, confidence: 0.95, reviewReason: null,
      walls: null, unheated: false, namedUnheated: false, ceilingFt: null,
    });
    const merged = mergeMeasuredRooms(
      vision,
      [
        { sheetId: "s6", sheetName: "A3.0", result: { rooms: [space("STAIRS", rooms[0].areaSqft)], unresolvedNotes: [], shellSqft: 200 } },
        { sheetId: "s7", sheetName: "A3.1", result: { rooms: [space("STAIRS", rooms[1].areaSqft)], unresolvedNotes: [], shellSqft: 200 } },
      ],
      (name, fields) => ({ name, floor_area_sqft: null, ...fields }) as ExtractedRoom,
    );
    const first = merged.find((r) => r.source_sheet === "A3.0" && /stair/i.test(r.name));
    const second = merged.find((r) => r.source_sheet === "A3.1" && /stair/i.test(r.name));
    expect(first?.net_area_sqft).toBeCloseTo(rooms[0].areaSqft, 0);
    expect(second?.net_area_sqft).toBeCloseTo(rooms[1].areaSqft, 0);
    expect(first?.net_area_sqft).not.toBe(second?.net_area_sqft);

    expect(roomNameKey("Stairs upper")).toBe("stairs");
    const closet = await nameUnlabeledRegions({
      labeled: [{
        names: ["Bedroom 2"], name: "Bedroom 2", polygonFt: [[0, 0], [10, 0], [10, 8], [0, 8]],
        netAreaSqft: 80, grossAreaSqft: 80, perimeterFt: 36, pinNorm: [0.2, 0.2], sourceRegionLabel: 1, confidence: 0.9,
      }],
      traced: [
        { ring: [[0, 0], [10, 0], [10, 8], [0, 8]], areaSqft: 80 },
        { ring: [[10, 0], [13, 0], [13, 3], [10, 3]], areaSqft: 9 },
      ],
      openings: [{ box: { x0: 9.8, y0: 1, x1: 10.2, y1: 2.5 }, why: "door leaf", widthFt: 1.5 }],
      strokes: [],
      pageWidthFt: 20,
      pageHeightFt: 20,
      notes: [],
    });
    expect(closet.some((r) => r.name === "Bedroom 2 Closet" && r.confidence < 0.85)).toBe(true);
    const shelved = await nameUnlabeledRegions({
      labeled: [{
        names: ["Bedroom 4"], name: "Bedroom 4", polygonFt: [[0, 0], [10, 0], [10, 8], [0, 8]],
        netAreaSqft: 80, grossAreaSqft: 80, perimeterFt: 36, pinNorm: [0.2, 0.2], sourceRegionLabel: 1, confidence: 0.9,
      }],
      traced: [
        { ring: [[0, 0], [10, 0], [10, 8], [0, 8]], areaSqft: 80 },
        { ring: [[10, 0], [13, 0], [13, 3], [10, 3]], areaSqft: 9 },
      ],
      openings: [{ box: { x0: 9.8, y0: 1, x1: 10.2, y1: 2.5 }, why: "door leaf", widthFt: 1.5 }],
      strokes: [0.4, 0.8, 1.2, 1.6, 2.0, 2.4].map((y) => ({ x1: 10.2, y1: y, x2: 12.8, y2: y, color: "#000000" })),
      pageWidthFt: 20,
      pageHeightFt: 20,
      notes: [],
    });
    expect(shelved.some((r) => r.name === "Bedroom 4 Closet")).toBe(true);
    expect(shelved.some((r) => r.name === "Stairs")).toBe(false);

    const stairs = await nameUnlabeledRegions({
      labeled: [],
      traced: [{ ring: [[0, 0], [4, 0], [4, 10], [0, 10]], areaSqft: 40 }],
      openings: [],
      strokes: [1.2, 2.05, 2.9, 3.75].map((y) => ({ x1: 0.2, y1: y, x2: 3.8, y2: y, color: "#000000" })),
      pageWidthFt: 20,
      pageHeightFt: 20,
      notes: [],
    });
    expect(stairs.some((r) => r.name === "Stairs")).toBe(true);

    const split = splitCompoundRooms(
      [{
        names: ["Kitchen", "Dining Room"], name: "Kitchen + Dining Room",
        polygonFt: [[0, 0], [20, 0], [20, 16], [0, 16]], netAreaSqft: 320, grossAreaSqft: 320, perimeterFt: 72,
        pinNorm: [0.5, 0.5], sourceRegionLabel: 1, confidence: 0.6,
        nameAnchors: [
          { name: "Kitchen", xNorm: 0.3, yNorm: 0.7 },
          { name: "Dining Room", xNorm: 0.3, yNorm: 0.25 },
        ],
      }],
      [{ x0: -0.3, y0: 9.8, x1: 6, y1: 10.2 }],
      [{ xNorm: 0.3, yNorm: 0.7 }, { xNorm: 0.3, yNorm: 0.25 }],
      20,
      20,
      [],
    );
    expect(split).toHaveLength(2);
    expect(split.every((r) => r.confidence < 0.85)).toBe(true);
    const dining = split.find((r) => r.name === "Dining Room");
    const kitchen = split.find((r) => r.name === "Kitchen");
    expect(dining?.netAreaSqft).toBeCloseTo(200, 0);
    expect(kitchen?.netAreaSqft).toBeCloseTo(120, 0);

    expect(
      findMeasuredRoomMatch({
        rooms: vision,
        measuredName: "KITCHEN + DINING",
        measuredLabels: ["KITCHEN", "DINING"],
        sheetName: "A3.0",
        sheetId: "s6",
      }),
    ).toBe(-1);
  });

  it("keeps an L-shaped room whose vertex average sits in an adjacent room intact through traceOpenPorches", () => {
    // Outer 16x16 box divided into a 10x10 square (x: 6..16, y: 0..10) and an
    // L-shaped hall wrapping its left and bottom sides. The L-shape's vertex
    // average lies inside the 10x10 square, so interiorPoint must be used.
    const m = model([
      { x0: 0, y0: 0, x1: 16, y1: T },
      { x0: 0, y0: 16 - T, x1: 16, y1: 16 },
      { x0: 0, y0: T, x1: T, y1: 16 - T },
      { x0: 16 - T, y0: T, x1: 16, y1: 16 - T },
      { x0: 6, y0: T, x1: 6 + T, y1: 10 },
      { x0: 6, y0: 10, x1: 16 - T, y1: 10 + T },
    ]);
    const enclosed = traceRooms(m, []);
    expect(enclosed.rooms).toHaveLength(2);
    const { rooms, porches } = traceOpenPorches(m, [], [], enclosed);
    expect(porches).toHaveLength(0);
    expect(rooms).toHaveLength(2);
  });
});
