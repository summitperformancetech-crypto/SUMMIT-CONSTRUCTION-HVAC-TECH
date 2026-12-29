// Synthetic unit tests for takeoff-first rules, open-porch exterior walls,
// stair-adjusted sheet totals, closet-vs-bedroom isolation, non-floor-plan
// filtering, and automatic floor stacking alignment.
import { describe, it, expect } from "vitest";
import { mergeMeasuredRooms, type MeasuredSpace, type MeasuredSheet } from "../roomArea";
import { compatibleRoomNames, findMeasuredRoomMatch, floorPlanSheetNamesFrom } from "../roomMatch";
import { measureExteriorWalls, type TraceResult } from "../exteriorWalls";
import { checkOutlineAgainstSheetTotals } from "../sheetTotalCheck";
import { computeFloorStacking } from "../floorStacking";
import { ceilingAndFloor, pendingFloors } from "../roomWalls";
import { settleMeasuredTakeoff } from "../sheetTakeoff";
import type { DrawingExtraction, ExtractedRoom } from "../drawingExtraction";

const ai = (name: string, extra: Partial<ExtractedRoom> = {}): ExtractedRoom =>
  ({ name, floor_area_sqft: null, ...extra }) as ExtractedRoom;

const build = (name: string, fields: Partial<ExtractedRoom>): ExtractedRoom =>
  ({ ...ai(name), ...fields });

const makeSpace = (name: string, sqft: number, poly: [number, number][], unheated = false): MeasuredSpace => ({
  name,
  labels: [name],
  polygonFt: poly,
  netAreaSqft: sqft,
  grossAreaSqft: sqft,
  perimeterFt: 40,
  pinNorm: [0.5, 0.5],
  sourceRegionLabelCount: 1,
  confidence: 0.95,
  reviewReason: null,
  walls: null,
  unheated,
  namedUnheated: unheated,
  ceilingFt: null,
});

describe("closet and category compatibility", () => {
  it("never matches a closet to a bedroom or bathroom", () => {
    expect(compatibleRoomNames("BEDROOM #2 Closet", "Bedroom 5")).toBe(false);
    expect(compatibleRoomNames("MASTER BATHROOM Closet", "Master Bathroom")).toBe(false);
    expect(compatibleRoomNames("HALLWAY Closet", "Master Bedroom")).toBe(false);
    expect(compatibleRoomNames("BATHROOM #3", "Bedroom 3")).toBe(false);
    expect(compatibleRoomNames("Master Closet", "MASTER CLOSET")).toBe(true);
  });

  it("refuses spatial fallback when a closet overlaps a bedroom vision box", () => {
    const rooms = [
      ai("Master Bedroom", {
        source_sheet: "A3.0",
        room_position: { x_norm: 0.1, y_norm: 0.1, width_norm: 0.3, height_norm: 0.3, unresolved: true, reason: null },
      }),
    ];
    const idx = findMeasuredRoomMatch({
      rooms,
      measuredName: "HALLWAY Closet",
      measuredLabels: ["HALLWAY Closet"],
      sheetName: "A3.0",
      sheetId: "s1",
      polygonFt: [[12, 12], [16, 12], [16, 16], [12, 16]],
      pageWidthFt: 100,
      pageHeightFt: 100,
    });
    expect(idx).toBe(-1);
  });
});

describe("takeoff-first merge & non-floor-plan filtering", () => {
  it("drops non-floor-plan rooms (e.g. A8.0 interior elevations) while keeping their ceiling annotations", () => {
    const sheetsMeta = [
      { name: "A3.0", classification: "floor_plan", page_number: 6 },
      { name: "A8.0", classification: "elevation", page_number: 14 },
    ] as DrawingExtraction["sheets"];
    const fpSet = floorPlanSheetNamesFrom(sheetsMeta);
    const aiRooms = [
      ai("Kitchen", { source_sheet: "A3.0", ceiling_height_ft: null }),
      ai("KITCHEN", { source_sheet: "A8.0", ceiling_height_ft: 10 }),
      ai("KITCHEN ISLAND", { source_sheet: "A8.0" }),
    ];
    const sheet: MeasuredSheet = {
      sheetId: "s1",
      sheetName: "A3.0",
      result: { rooms: [makeSpace("KITCHEN", 240, [[0, 0], [12, 0], [12, 20], [0, 20]])], unresolvedNotes: [], shellSqft: 240 },
    };
    const merged = mergeMeasuredRooms(aiRooms, [sheet], build, "unmeasured", fpSet);
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe("Kitchen");
    expect(merged[0].source_sheet).toBe("A3.0");
    expect(merged[0].floor_area_sqft).toBe(240);
    expect(merged[0].ceiling_height_ft).toBe(10);
  });

  it("flags an unmatched floor-plan vision room as 'named on plan but not traced'", () => {
    const fpSet = new Set(["A3.0"]);
    const aiRooms = [
      ai("Living Room", { source_sheet: "A3.0" }),
      ai("Sunroom", { source_sheet: "A3.0" }),
    ];
    const sheet: MeasuredSheet = {
      sheetId: "s1",
      sheetName: "A3.0",
      result: { rooms: [makeSpace("LIVING ROOM", 300, [[0, 0], [15, 0], [15, 20], [0, 20]])], unresolvedNotes: [], shellSqft: 300 },
    };
    const merged = mergeMeasuredRooms(aiRooms, [sheet], build, "unmeasured", fpSet);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ name: "Living Room", floor_area_sqft: 300 });
    expect(merged[1].name).toBe("Sunroom");
    expect(merged[1].floor_area_check).toMatchObject({ status: "review", reason: "named on plan but not traced" });
  });
});

describe("open-porch exterior wall detection", () => {
  it("counts a wall facing an open porch as an outside wall, not an interior wall", () => {
    // Living Room [0..20, 0..15], Back Porch [0..20, -10..0] (north/top of Living Room)
    const fpp = 1;
    const traced: Extract<TraceResult, { status: "traced" }> = {
      status: "traced",
      rooms: [
        { polygon: [[0, 0], [20, 0], [20, 15], [0, 15]], areaSqft: 300 },
        { polygon: [[0, -10], [20, -10], [20, 0], [0, 0]], areaSqft: 200 },
      ],
      walls: [],
      openings: [],
      shellSqft: 500,
      shell: [[[-0.5, -10.5], [20.5, -10.5], [20.5, 15.5], [-0.5, 15.5]]],
      untraced: [],
    };
    const res = measureExteriorWalls({
      traced,
      names: [["LIVING ROOM"], ["BACK PORCH"]],
      feetPerPoint: fpp,
    });
    expect(res.unheated.has(1)).toBe(true);
    expect(res.rooms[0]).not.toBeNull();
    // Top wall (facing Back Porch) must be counted as outside wall (~20 ft)
    expect(res.rooms[0]!.sides.top.outsideFt).toBeGreaterThan(18);
  });
});

describe("stair-adjusted sheet total check", () => {
  it("passes when an upper floor outline includes a traced stair opening excluded from printed A/C", () => {
    const check = checkOutlineAgainstSheetTotals(
      1100,
      [
        { names: ["Bedroom 1"], netAreaSqft: 130 },
        { names: ["Unfinished Attic"], netAreaSqft: 250 },
        { names: ["Stairs"], netAreaSqft: 90 },
      ],
      [
        { label: "A/C", sqft: 750 },
        { label: "ATTIC", sqft: 260 },
      ],
    );
    expect(check.status).toBe("pass");
    expect(check.reason).toMatch(/stair opening/i);
  });
});

describe("automatic floor stacking", () => {
  it("aligns 1st and 2nd floor plans on shared stairs and derives ceiling/floor exposure", () => {
    const firstFloor = {
      sheetName: "A3.0",
      sheetTitle: "1st Floor Plan",
      shellRingsFt: [[[0, 0], [40, 0], [40, 30], [0, 30]] as [number, number][]],
      rooms: [
        { name: "Living Room", polygonFt: [[0, 0], [20, 0], [20, 30], [0, 30]] as [number, number][], unheated: false },
        { name: "Kitchen", polygonFt: [[20, 0], [32, 0], [32, 20], [20, 20]] as [number, number][], unheated: false },
        { name: "Stairs", polygonFt: [[32, 0], [40, 0], [40, 10], [32, 10]] as [number, number][], unheated: false },
        { name: "2-Car Garage", polygonFt: [[20, 20], [40, 20], [40, 30], [20, 30]] as [number, number][], unheated: true },
      ],
    };
    // 2nd floor is shifted by (+10, +5) in sheet coordinates, sitting over Kitchen, Stairs, and Garage
    const shift = (poly: [number, number][]): [number, number][] => poly.map(([x, y]) => [x + 10, y + 5]);
    const secondFloor = {
      sheetName: "A3.1",
      sheetTitle: "2nd Floor Plan",
      shellRingsFt: [shift([[20, 0], [40, 0], [40, 30], [20, 30]])],
      rooms: [
        { name: "Bedroom 3", polygonFt: shift([[20, 0], [32, 0], [32, 20], [20, 20]]), unheated: false },
        { name: "Stairs, upper", polygonFt: shift([[32, 0], [40, 0], [40, 10], [32, 10]]), unheated: false },
        { name: "Bonus Room", polygonFt: shift([[20, 20], [40, 20], [40, 30], [20, 30]]), unheated: false },
      ],
    };

    const check = computeFloorStacking([firstFloor, secondFloor]);
    expect(check?.status).toBe("measured");
    if (check?.status === "measured") {
      expect(check.answer.underHeated).toContain("Kitchen");
      expect(check.answer.underHeated).not.toContain("Living Room");
      expect(check.answer.overUnheated).toContain("Bonus Room");
      expect(check.answer.overUnheated).not.toContain("Bedroom 3");
    }

    expect(ceilingAndFloor(check, undefined, "Living Room")).toEqual({ ceiling_exposed: true, floor_exposed: false });
    expect(ceilingAndFloor(check, undefined, "Kitchen")).toEqual({ ceiling_exposed: false, floor_exposed: false });
    expect(ceilingAndFloor(check, undefined, "Bonus Room")).toEqual({ ceiling_exposed: true, floor_exposed: true });
    expect(
      pendingFloors([{ id: "d1", extraction_status: "completed", extracted_data: { rooms: [ai("Living Room")], floors_check: check } }], () => false),
    ).toEqual([]);
  });

  it("integrates into settleMeasuredTakeoff without asking when floors align", () => {
    const ext = {
      sheets: [
        { name: "A3.0", sheetTitle: "1st Floor Plan", classification: "floor_plan", page_number: 6, frontAnchorPageEdge: "bottom" },
        { name: "A3.1", sheetTitle: "2nd Floor Plan", classification: "floor_plan", page_number: 7, frontAnchorPageEdge: "bottom" },
      ],
      rooms: [ai("Living Room", { source_sheet: "A3.0" })],
    } as unknown as DrawingExtraction;
    const s1: MeasuredSheet = {
      sheetId: "s1",
      sheetName: "A3.0",
      sheetTitle: "1st Floor Plan",
      pageNumber: 6,
      shellRingsFt: [[[0, 0], [20, 0], [20, 20], [0, 20]]],
      result: { rooms: [makeSpace("LIVING ROOM", 400, [[0, 0], [20, 0], [20, 20], [0, 20]])], unresolvedNotes: [], shellSqft: 400 },
    };
    const s2: MeasuredSheet = {
      sheetId: "s2",
      sheetName: "A3.1",
      sheetTitle: "2nd Floor Plan",
      pageNumber: 7,
      shellRingsFt: [[[0, 0], [20, 0], [20, 20], [0, 20]]],
      result: { rooms: [makeSpace("BEDROOM 2", 400, [[0, 0], [20, 0], [20, 20], [0, 20]])], unresolvedNotes: [], shellSqft: 400 },
    };
    const settled = settleMeasuredTakeoff({
      extraction: ext,
      aiRooms: ext.rooms,
      measuredSheets: [s1, s2],
      frontFaces: "S",
      floorPlanCount: 2,
      notMeasuredReason: "none",
      buildRoom: build,
    });
    expect(settled.floors_check?.status).toBe("measured");
  });
});
