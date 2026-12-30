// Outside walls, windows and doors: schedule reading and the rules for who decides.
import { describe, it, expect } from "vitest";
import { buildOpeningSchedule, ceilingFromText, parseScheduleSize } from "../exteriorWalls";
import {
  MEASURED_BY_APP, ROOM_WALLS_FIELD, attachRoomWalls, ceilingAndFloor, decideWalls, describeFloors, describeTakeoff, emptyTakeoff, floorsCheckFor,
  floorsReviewField, pageToHouse, parseFloors, parseTakeoff, pendingFloors, pendingWalls, sameWalls, shouldReplaceWalls, unappliedWalls, wallColumns,
  wallReviewField, type WallTakeoff,
} from "../roomWalls";
import { mergeMeasuredRooms, type MeasuredSpace } from "../roomArea";
import { computeManualJ } from "../manualJ";
import type { DrawingExtraction, ExtractedRoom } from "../drawingExtraction";
import { latestResolutions, resolutionKey, type FieldResolution } from "../fieldResolutions";

const row = (mark: string, size: string, description = "") => ({ mark, size, description });
const ai = (name: string, fields: Partial<ExtractedRoom> = {}) => ({ name, floor_area_sqft: 100, door_count: null, ...fields }) as ExtractedRoom;
const build = (name: string, fields: Partial<ExtractedRoom>) => ({ ...ai(name), floor_area_sqft: null, ...fields });
const takeoff = (sides: Partial<Record<"front" | "rear" | "left" | "right", [number, number, number]>>, doors = 0): WallTakeoff => {
  const t = emptyTakeoff();
  for (const [s, v] of Object.entries(sides)) t.sides[s as "front"] = { outside_ft: v[0], unheated_ft: v[1], glass_sqft: v[2] };
  return { ...t, doors };
};
const record = (table: string, id: string, field: string, value: string, at = "2026-01-02T00:00:00Z", reason = "x"): FieldResolution => ({
  id: "x", project_id: "p", table_name: table, record_id: id, field_name: field, ai_extracted_value: null, final_value: value,
  resolution_type: "overridden", override_reason: reason, resolved_by: "u", resolved_at: at,
});
const drawing = (rooms: ExtractedRoom[], id = "d1", floors: "one_floor" | "ask" | null = null) => ({
  id, extraction_status: "completed", extracted_data: { rooms, floors_check: floors && { status: floors } } as unknown as DrawingExtraction,
});
const lookup = (rows: FieldResolution[]) => (t: string, id: string, f: string) => latestResolutions(rows).get(resolutionKey(t, id, f));
const space = (name: string, walls: MeasuredSpace["walls"], extra: Partial<MeasuredSpace> = {}): MeasuredSpace => ({
  name, labels: [name], polygonFt: [[0, 0], [10, 0], [10, 10], [0, 10]], netAreaSqft: 100, grossAreaSqft: 110, perimeterFt: 40,
  pinNorm: [0.5, 0.5], sourceRegionLabelCount: 1, confidence: 0.95, reviewReason: null, walls, unheated: false, namedUnheated: false, ceilingFt: 10, ...extra,
});

describe("reading schedules and ceiling notes", () => {
  it.each([
    [`3'-0" x 7'-0"`, 3, 7], [`2'8" X 8'6"`, 2 + 8 / 12, 8.5], ["3060 S.H.", 3, 6], ["2-3040", 3, 4], [`36" x 60"`, 3, 5], ["(2) 2868", 2 + 8 / 12, 6 + 8 / 12],
  ])("reads %s", (text, w, h) => {
    const size = parseScheduleSize(text)!;
    expect(size.widthFt).toBeCloseTo(w);
    expect(size.heightFt).toBeCloseTo(h);
  });
  it("does not make up a size", () => {
    for (const t of ["SEE PLAN", "A", "", null]) expect(parseScheduleSize(t)).toBeNull();
  });
  it("counts only full-glass doors as glass, with their transoms", () => {
    const s = buildOpeningSchedule([], [row("1", "3080", "EXT. DOOR (FULL GLASS)"), row("2", "3080", "HALF LITE"), row("3", "3080", `1 LITE FRENCH DOOR + 16" TRANSOM`)]);
    expect(s.map((r) => r.glass)).toEqual([true, false, true]);
    expect(s[2].transomFt).toBeCloseTo(16 / 12);
  });
  it("reads flat ceiling heights only", () => {
    expect(ceilingFromText([`10'-0" CLG.`])).toBe(10);
    expect(ceilingFromText(["11' CEILING", "TRAY 12' CEILING"])).toBe(11);
    expect(ceilingFromText([`VAULTED 14'-0" CLG.`])).toBeNull();
    expect(ceilingFromText(["BEDROOM"])).toBeNull();
  });
});

describe("who decides a room's walls", () => {
  const measuredWalls = {
    sides: {
      top: { outsideFt: 20.2, bufferFt: 0, glassSqft: 12 },
      bottom: { outsideFt: 0, bufferFt: 0, glassSqft: 0 },
      left: { outsideFt: 20.2, bufferFt: 0, glassSqft: 0 },
      right: { outsideFt: 0, bufferFt: 0, glassSqft: 0 },
    },
    solidDoors: 0, problems: [], unsized: 0, marks: ["B"],
  };

  it("uses measured walls automatically when every check passes, not the AI's", () => {
    const sheets = [{ sheetId: "s1", result: { rooms: [space("BEDROOM #2", measuredWalls)], unresolvedNotes: [], shellSqft: 1000 }, frontEdge: "bottom" as const }];
    const rooms = attachRoomWalls(mergeMeasuredRooms([ai("Bedroom 2", { wall_north_len_ft: 20, wall_south_len_ft: 20, wall_east_len_ft: 20, wall_west_len_ft: 20 })], sheets, build), sheets, "N");
    const r = rooms.find((x) => x.name === "Bedroom 2")!;
    expect(r.wall_check).toMatchObject({ status: "measured", reason: null });
    expect(r.wall_check!.ai!.sides.right.outside_ft).toBe(20);
    const d = decideWalls(rooms, rooms.indexOf(r), undefined);
    expect(d).toMatchObject({ source: "measured", pending: false });
    const cols = wallColumns(d.takeoff!, "N");
    expect(cols.wall_north_len_ft).toBe(0);
    expect(cols.wall_west_len_ft).toBe(0);
    expect(cols.wall_south_len_ft).toBeGreaterThan(20);
    expect(cols.window_south_area_sqft).toBe(12);
    expect(cols.wall_front_len_ft).toBeNull();
  });

  it("asks a person when nothing was measured", () => {
    const blind = attachRoomWalls(mergeMeasuredRooms([ai("Kitchen", { wall_north_len_ft: 12 })], [], build, "this sheet has no CAD linework"), [], "N");
    expect(blind[0].wall_check).toMatchObject({ status: "review", measured: null, reason: "this sheet has no CAD linework" });
    expect(decideWalls(blind, 0, undefined)).toMatchObject({ pending: true, takeoff: null });
    const picked = record("drawings", "d1", wallReviewField(blind, 0), "front 12 ft outside, 15 sf glass; 1 solid door");
    expect(decideWalls(blind, 0, picked)).toMatchObject({ pending: false, source: "person", takeoff: { doors: 1 } });
    expect(pendingWalls([drawing(blind)], () => false)).toHaveLength(1);
  });
});

describe("saving walls on a room", () => {
  it("writes an answer as text a person can read, and reads it back", () => {
    for (const t of [takeoff({ front: [12.5, 0, 42], left: [0, 7.3, 0], right: [3, 11, 8.5] }, 2), emptyTakeoff(), emptyTakeoff(false)]) {
      expect(parseTakeoff(describeTakeoff(t))).toEqual(t);
    }
    expect(describeTakeoff(takeoff({ front: [12.5, 0, 42] }, 1))).toBe("front 12.5 ft outside, 42 sf glass; 1 solid door");
    expect(parseTakeoff("whatever")).toBeNull();
    const floors = { underHeated: ["Bedroom 3, vanity", "Hall"], overUnheated: [] };
    expect(parseFloors(describeFloors(floors))).toEqual(floors);
  });

  it("turns page sides into house sides as seen from the front", () => {
    expect(pageToHouse("bottom")).toEqual({ bottom: "front", top: "rear", left: "left", right: "right" });
    expect(pageToHouse("top")).toEqual({ top: "front", bottom: "rear", right: "left", left: "right" });
    expect(pageToHouse("left")).toEqual({ left: "front", right: "rear", top: "left", bottom: "right" });
  });

  it("puts each side on the right compass direction", () => {
    const t = takeoff({ front: [10, 0, 5], left: [20, 0, 0] });
    expect(wallColumns(t, "W")).toMatchObject({ wall_west_len_ft: 10, window_west_area_sqft: 5, wall_north_len_ft: 20, wall_east_len_ft: 0 });
    for (const f of [null, "NE"] as const) expect(wallColumns(t, f)).toMatchObject({ wall_west_len_ft: null, wall_front_len_ft: 10, window_front_area_sqft: 5 });
  });

  it("keeps garage walls at the reduced load, on a side the room does not use if needed", () => {
    expect(wallColumns(takeoff({ right: [0, 12, 0] }), "S")).toMatchObject({ wall_east_len_ft: 12, wall_east_exposure_type: "adjacent_unconditioned" });
    const mixed = wallColumns(takeoff({ front: [10, 0, 0], right: [4, 11, 0] }), "S");
    const dirs = ["north", "south", "east", "west"] as const;
    const total = (e: string) => dirs.filter((d) => mixed[`wall_${d}_exposure_type`] === e).reduce((s, d) => s + mixed[`wall_${d}_len_ft`]!, 0);
    expect(total("exterior")).toBe(14);
    expect(total("adjacent_unconditioned")).toBe(11);
  });

  it("replaces the app's own walls, never a person's", () => {
    const aiWalls = { wall_north_len_ft: 20, wall_south_len_ft: 20, wall_east_len_ft: 20, wall_west_len_ft: 20 };
    const sheets = [{
      sheetId: "s1",
      result: { rooms: [space("BEDROOM #2", {
        sides: { top: { outsideFt: 20, bufferFt: 0, glassSqft: 0 }, bottom: { outsideFt: 0, bufferFt: 0, glassSqft: 0 }, left: { outsideFt: 20, bufferFt: 0, glassSqft: 0 }, right: { outsideFt: 0, bufferFt: 0, glassSqft: 0 } },
        solidDoors: 0, problems: [], unsized: 0, marks: [],
      })], unresolvedNotes: [], shellSqft: 1000 },
      frontEdge: "bottom" as const,
    }];
    const rooms = attachRoomWalls(mergeMeasuredRooms([ai("Bedroom 2", aiWalls)], sheets, build), sheets, "N");
    const i = rooms.findIndex((r) => r.name === "Bedroom 2");
    const check = rooms[i].wall_check;
    const auto = decideWalls(rooms, i, undefined);
    const byApp = record("rooms", "r1", ROOM_WALLS_FIELD, "x", undefined, MEASURED_BY_APP);
    const byPerson = record("rooms", "r1", ROOM_WALLS_FIELD, "x", undefined, "Entered by hand on the room");
    const typed = { ...aiWalls, wall_north_len_ft: 13 };
    expect(shouldReplaceWalls({}, auto, check, "N", undefined)).toBe(true);
    expect(shouldReplaceWalls(aiWalls, auto, check, "N", undefined)).toBe(true);
    expect(shouldReplaceWalls(typed, auto, check, "N", undefined)).toBe(false);
    expect(shouldReplaceWalls(typed, auto, check, "N", byApp)).toBe(true);
    expect(shouldReplaceWalls({}, auto, check, "N", byPerson)).toBe(false);
    expect(shouldReplaceWalls(aiWalls, { ...auto, decidedAt: "2026-02-01T00:00:00Z" }, check, "N", byPerson)).toBe(true);
    expect(shouldReplaceWalls(aiWalls, auto, undefined, "N", undefined)).toBe(false);
    const saved = wallColumns(auto.takeoff!, "N");
    expect(sameWalls(saved, saved)).toBe(true);
    expect(unappliedWalls([drawing(rooms)], [{ id: "r1", name: "Bedroom #2", ...aiWalls }], "N", lookup([]))).toEqual(["Bedroom #2"]);
    expect(unappliedWalls([drawing(rooms)], [{ id: "r1", name: "Bedroom #2", ...saved }], "N", lookup([]))).toEqual([]);
  });

  it("knows what is above a room, or asks", () => {
    const rooms = [ai("Kitchen"), ai("Hall")];
    const one = [drawing(rooms, "d1", "one_floor")];
    expect(ceilingAndFloor(floorsCheckFor("d1", one), undefined, "Kitchen")).toEqual({ ceiling_exposed: true, floor_exposed: false });
    const two = [...one, drawing([ai("Loft")], "d2", "one_floor")];
    expect(pendingFloors(two, () => false)).toEqual(["d1", "d2"]);
    expect(ceilingAndFloor(floorsCheckFor("d1", two), undefined, "Kitchen")).toBeNull();
    const a = record("drawings", "d1", floorsReviewField(rooms), describeFloors({ underHeated: ["Kitchen"], overUnheated: ["Hall"] }));
    expect(ceilingAndFloor(floorsCheckFor("d1", two), a, "Kitchen")).toEqual({ ceiling_exposed: false, floor_exposed: false });
    expect(ceilingAndFloor(floorsCheckFor("d1", two), a, "Hall")).toEqual({ ceiling_exposed: true, floor_exposed: true });
    expect(pendingFloors([drawing(rooms)], () => false)).toEqual([]);
  });
});

describe("effect on the load", () => {
  it("an inside hallway has no wall load, and a garage wall half", () => {
    const envelope = {
      wall_insulation_r_value: 13, ceiling_insulation_r_value: 38, floor_insulation_r_value: 19, window_u_value: 0.35, window_shgc: 0.25, ach50: 5,
      indoor_design_temp_heating_f: 70, indoor_design_temp_cooling_f: 75, occupants: 4, attic_construction_type: "vented_unconditioned" as const, door_u_value: 0.35,
    };
    const load = (t: WallTakeoff) => {
      const room = {
        id: "r", name: "Hall", floor_area_sqft: 100, ceiling_height_ft: 10, ceiling_exposed: false, floor_exposed: false, is_conditioned: true, is_bedroom: false,
        room_type: null, occupant_count: null, sensible_gain_override: null, latent_gain_override: null, duct_location: null, duct_insulation_r_value: null, zone_id: null,
        ...wallColumns(t, "S"),
      };
      return computeManualJ([room], envelope, 25, 98, [], [], new Map()).rooms[0].wallsHeatingBtuh;
    };
    expect(load(emptyTakeoff())).toBe(0);
    expect(load(takeoff({ left: [0, 10, 0] }))).toBeCloseTo(load(takeoff({ left: [10, 0, 0] })) / 2);
  });
});
