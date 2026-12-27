// Outside walls, windows and doors: measuring them (lib/exteriorWalls.ts)
// and the rules for who decides (lib/roomWalls.ts).
import { describe, it, expect } from "vitest";
import { buildOpeningSchedule, ceilingFromText, measureExteriorWalls, parseScheduleSize, sizesOnPlan, tagSymbols, tagsFromText } from "../exteriorWalls";
import {
  MEASURED_BY_APP, ROOM_WALLS_FIELD, attachRoomWalls, ceilingAndFloor, decideWalls, describeFloors, describeTakeoff, emptyTakeoff, floorsCheckFor,
  floorsReviewField, pageToHouse, parseFloors, parseTakeoff, pendingFloors, pendingWalls, sameWalls, shouldReplaceWalls, unappliedWalls, wallColumns,
  wallReviewField, type WallTakeoff,
} from "../roomWalls";
import { mergeMeasuredRooms } from "../roomArea";
import { runRoomGeometryStage } from "../roomGeometryPipeline";
import { traceRooms } from "../vectorRoomTracer";
import { computeManualJ } from "../manualJ";
import type { DrawingExtraction, ExtractedRoom } from "../drawingExtraction";
import { latestResolutions, resolutionKey, type FieldResolution } from "../fieldResolutions";
import type { PlanLine, PlanVectors } from "../planVectors";
import { FPP, PT, housePlan } from "./planFixture";

const row = (mark: string, size: string, description = "") => ({ mark, size, description });
const SCHEDULE = buildOpeningSchedule([row("A", `3'-0" X 5'-0"`), row("B", "4030")], [row("1", `3'-0" x 6'-8"`, "EXT. WOOD")]);
const PRINTED = [{ label: "LIVING AREA", sqft: 1600 }, { label: "GARAGE", sqft: 800 }];
const noOcr = async () => "";
const measure = (plan: PlanVectors, extra = {}) =>
  runRoomGeometryStage({ plan, agreedRatioFeetPerPoint: FPP, ocr: noOcr, schedule: SCHEDULE, printedAreas: PRINTED, ...extra });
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

async function house(aiRooms: ExtractedRoom[] = [], plan = housePlan({ windows: true }), front: "N" | "W" | null = "N") {
  const result = await measure(plan);
  const sheets = [{ sheetId: "s1", result, frontEdge: "bottom" as const }];
  const rooms = attachRoomWalls(mergeMeasuredRooms(aiRooms, sheets, build), sheets, front);
  return { result, rooms, get: (n: string) => rooms.find((r) => r.name === n)! };
}

describe("measuring outside walls", () => {
  it("gives each room only the walls that face outside, and adds up to the house", async () => {
    const { result } = await house();
    const walls = (n: string) => result.rooms.find((r) => r.name === n)!.walls!;
    const near = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThan(0.3);
    // bedroom: top and left outside; its other two walls are inside
    near(walls("BEDROOM #2").sides.top.outsideFt, 20.25);
    near(walls("BEDROOM #2").sides.left.outsideFt, 20.25);
    expect(walls("BEDROOM #2").sides.right).toEqual({ outsideFt: 0, bufferFt: 0, glassSqft: 0 });
    expect(walls("BEDROOM #2").sides.bottom.outsideFt).toBe(0);
    // study: the garage is on its right, which is not the outdoors
    near(walls("STUDY").sides.right.bufferFt, 20.25);
    expect(walls("STUDY").sides.right.outsideFt).toBe(0);
    // whole house: 40.25 ft of heated wall at top and bottom, 40 at the left
    const sum = (side: "top" | "bottom" | "left") => result.rooms.reduce((s, r) => s + (r.walls?.sides[side].outsideFt ?? 0), 0);
    near(sum("top"), 40.25);
    near(sum("bottom"), 40.25);
    near(sum("left"), 40);
    expect(result.rooms.find((r) => r.name === "2-CAR GARAGE")).toMatchObject({ unheated: true, walls: null });
  });

  it("sizes windows and doors from the schedule, including windows drawn in front of a wall strip", async () => {
    const { result } = await house();
    const w = (n: string) => result.rooms.find((r) => r.name === n)!.walls!;
    expect(w("LIVING ROOM").sides.bottom.glassSqft).toBeCloseTo(30); // two 3x5 units, one tag
    expect(w("LIVING ROOM").solidDoors).toBe(2); // front door, garage door
    expect(w("BEDROOM #2").sides.top.glassSqft).toBeCloseTo(12);
    expect(w("LIVING ROOM").problems).toEqual([]);
    expect(result.rooms.find((r) => r.name === "BEDROOM #2")!.ceilingFt).toBe(11);
  });

  it("never drops a window quietly", async () => {
    const wrongSize = await measure(housePlan({ windows: true }), { schedule: buildOpeningSchedule([row("A", "4050"), row("B", "4030")], [row("1", "3068")]) });
    expect(wrongSize.rooms.find((r) => r.name === "LIVING ROOM")!.walls!.problems[0]).toMatch(/tagged A, but the schedule says 4'-0" wide/);
    const noSchedule = await measure(housePlan({ windows: true }), { schedule: [] });
    expect(noSchedule.rooms.find((r) => r.name === "LIVING ROOM")!.walls!.unsized).toBe(2);
    // a tag with no opening beside it
    const plan = housePlan({ windows: true });
    const tag = plan.texts.find((t) => t.text === "A")!;
    const shift = 28 * PT;
    plan.texts.push({ ...tag, y0: tag.y0 - shift - PT * 3, y1: tag.y1 - shift - PT * 3, x0: 7 * PT, x1: 7.4 * PT });
    const res = await measure(plan);
    expect(res.rooms.find((r) => r.name === "BEDROOM #2")!.walls!.problems[0]).toMatch(/window A is tagged at this wall, but its opening was not found/);
  });

  it("finds tags drawn as strokes, and reads them as pictures", async () => {
    const plan = housePlan({ windows: true });
    const draw = (cx: number, cy: number): PlanLine[] =>
      Array.from({ length: 6 }, (_, i) => {
        const p = (k: number) => [cx + 10 * Math.cos((k * Math.PI) / 3), cy + 10 * Math.sin((k * Math.PI) / 3)];
        return { x1: p(i)[0], y1: p(i)[1], x2: p(i + 1)[0], y2: p(i + 1)[1], tone: 0, layer: "NOTES", curved: false };
      });
    const tags = plan.texts.filter((t) => /^[AB1]$/.test(t.text));
    for (const t of tags) plan.lines.push(...draw((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2));
    plan.texts = plan.texts.filter((t) => !tags.includes(t));
    const traced = traceRooms(plan, FPP);
    if (traced.status !== "traced") throw new Error(traced.reason);
    expect(tagSymbols(plan, traced.shell, FPP)).toHaveLength(3);
    // every picture read as "A": the pair, plus the 3 ft door as one unit
    const res = await measure(plan, { ocr: async () => "A" });
    expect(res.rooms.find((r) => r.name === "LIVING ROOM")!.walls!.marks).toEqual(["A", "A", "A"]);
  });

  it("does not take stair numbers for door tags, and lists high windows apart", () => {
    const at = (text: string, x: number, y: number) => ({ text, size: 8, x0: x, x1: x + 5, y0: y, y1: y + 8 });
    const plan = { ...housePlan(), texts: [at("1", 0, 0), at("2", 18, 0), at("1", 500, 0), at("A", 0, 300), at("ABOVE", 0, 310)] };
    const { tags, high } = tagsFromText(plan, new Set(["1", "2", "A"]));
    expect(tags.map((t) => t.x)).toEqual([502.5]);
    expect(high.map((t) => t.text)).toEqual(["A"]);
  });

  it("treats a storage room with no door to the house as unheated, but not a garage entry closet", () => {
    const traced = traceRooms(housePlan(), FPP);
    if (traced.status !== "traced") throw new Error(traced.reason);
    const names = traced.rooms.map((r) => [r.areaSqft > 738 ? "2-CAR GARAGE" : r.areaSqft > 700 ? "LIVING ROOM" : "GARAGE ENTRY CLOSET"]);
    const { unheated } = measureExteriorWalls({ traced, names, feetPerPoint: FPP });
    expect([...unheated].map((i) => names[i][0])).toEqual(["2-CAR GARAGE"]);
  });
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
  it("reads sizes written on the plan, but leaves wide door sizes to a person", () => {
    const plan = { ...housePlan(), texts: ["3060 S.H.", "6068", "2868", "2026", "BEDROOM"].map((text, i) => ({ text, size: 8, x0: i * 50, x1: i * 50 + 20, y0: 0, y1: 8 })) };
    expect(sizesOnPlan(plan).schedule.map((s) => [s.mark, s.kind])).toEqual([["3060 S.H.", "window"], ["2868", "door"], ["2026", "window"]]);
  });
  it("reads flat ceiling heights only", () => {
    expect(ceilingFromText([`10'-0" CLG.`])).toBe(10);
    expect(ceilingFromText(["11' CEILING", "TRAY 12' CEILING"])).toBe(11);
    expect(ceilingFromText([`VAULTED 14'-0" CLG.`])).toBeNull();
    expect(ceilingFromText(["BEDROOM"])).toBeNull();
  });
});

describe("who decides a room's walls", () => {
  it("uses measured walls automatically when every check passes, not the AI's", async () => {
    const { rooms, get } = await house([ai("Bedroom 2", { wall_north_len_ft: 20, wall_south_len_ft: 20, wall_east_len_ft: 20, wall_west_len_ft: 20 })]);
    const r = get("Bedroom 2");
    expect(r.wall_check).toMatchObject({ status: "measured", reason: null });
    expect(r.wall_check!.ai!.sides.right.outside_ft).toBe(20);
    expect(r.ceiling_height_ft).toBe(11);
    const d = decideWalls(rooms, rooms.indexOf(r), undefined);
    expect(d).toMatchObject({ source: "measured", pending: false });
    // front faces north and is at the bottom of the page: rear = south, left = east
    const cols = wallColumns(d.takeoff!, "N");
    expect(cols.wall_north_len_ft).toBe(0);
    expect(cols.wall_west_len_ft).toBe(0);
    expect(cols.wall_south_len_ft).toBeGreaterThan(20);
    expect(cols.window_south_area_sqft).toBe(12);
    expect(cols.wall_front_len_ft).toBeNull();
  });

  it("marks a garage as not heated without asking", async () => {
    const { rooms, get } = await house();
    expect(get("2-CAR GARAGE").wall_check).toMatchObject({ status: "measured", measured: { heated: false } });
    expect(decideWalls(rooms, rooms.indexOf(get("2-CAR GARAGE")), undefined).takeoff!.heated).toBe(false);
  });

  it("asks a person when the sheet total is off, and when nothing was measured", async () => {
    const result = await measure(housePlan({ windows: true }), { printedAreas: [{ label: "LIVING", sqft: 2000 }, { label: "GARAGE", sqft: 800 }] });
    const sheets = [{ sheetId: "s1", result, frontEdge: "bottom" as const }];
    const flagged = attachRoomWalls(mergeMeasuredRooms([], sheets, build), sheets, "N");
    expect(flagged.every((r) => r.wall_check!.status === "review" && r.wall_check!.measured)).toBe(true);
    expect(pendingWalls([drawing(flagged)], () => false)).toHaveLength(flagged.length);

    const blind = attachRoomWalls(mergeMeasuredRooms([ai("Kitchen", { wall_north_len_ft: 12 })], [], build, "this sheet has no CAD linework"), [], "N");
    expect(blind[0].wall_check).toMatchObject({ status: "review", measured: null, reason: "this sheet has no CAD linework" });
    expect(decideWalls(blind, 0, undefined)).toMatchObject({ pending: true, takeoff: null });
    const picked = record("drawings", "d1", wallReviewField(blind, 0), "front 12 ft outside, 15 sf glass; 1 solid door");
    expect(decideWalls(blind, 0, picked)).toMatchObject({ pending: false, source: "person", takeoff: { doors: 1 } });
  });

  it("flags a stair window that is drawn on both floor plans", async () => {
    const result = await measure(housePlan({ windows: true }));
    const upper = { ...result, rooms: result.rooms.filter((r) => r.name === "LIVING ROOM").map((r) => ({ ...r, name: "STAIRS", labels: ["STAIRS"], polygonFt: [...r.polygonFt] })) };
    const lower = { ...result, rooms: result.rooms.map((r) => (r.name === "LIVING ROOM" ? { ...r, name: "HALL", labels: ["HALL"] } : r)) };
    const sheets = [{ sheetId: "s1", result: lower, frontEdge: "bottom" as const }, { sheetId: "s2", result: upper, frontEdge: "bottom" as const }];
    const rooms = attachRoomWalls(mergeMeasuredRooms([], sheets, build), sheets, "N");
    expect(rooms.find((r) => r.name === "STAIRS")!.wall_check!.reason).toMatch(/same one already counted in HALL/);
  });

  it("keeps an answer only while the measurement is the same", async () => {
    const { rooms } = await house();
    const before = wallReviewField(rooms, 0);
    const changed = structuredClone(rooms);
    changed[0].wall_check!.measured!.sides.rear.outside_ft += 3;
    expect(wallReviewField(changed, 0)).not.toBe(before);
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
    // no confirmed direction, or one between the compass points: no guessing
    for (const f of [null, "NE"] as const) expect(wallColumns(t, f)).toMatchObject({ wall_west_len_ft: null, wall_front_len_ft: 10, window_front_area_sqft: 5 });
  });

  it("keeps garage walls at the reduced load, on a side the room does not use if needed", () => {
    expect(wallColumns(takeoff({ right: [0, 12, 0] }), "S")).toMatchObject({ wall_east_len_ft: 12, wall_east_exposure_type: "adjacent_unconditioned" });
    const mixed = wallColumns(takeoff({ front: [10, 0, 0], right: [4, 11, 0] }), "S");
    const dirs = ["north", "south", "east", "west"] as const;
    const total = (e: string) => dirs.filter((d) => mixed[`wall_${d}_exposure_type`] === e).reduce((s, d) => s + mixed[`wall_${d}_len_ft`]!, 0);
    expect(total("exterior")).toBe(14);
    expect(total("adjacent_unconditioned")).toBe(11);
    // two mixed sides share the last free one; with none free, count it as outdoors
    const full = wallColumns(takeoff({ front: [10, 5, 0], rear: [10, 0, 0], left: [10, 0, 0], right: [10, 0, 0] }), "S");
    expect(dirs.reduce((s, d) => s + full[`wall_${d}_len_ft`]!, 0)).toBe(45);
  });

  it("replaces the app's own walls, never a person's", async () => {
    const aiWalls = { wall_north_len_ft: 20, wall_south_len_ft: 20, wall_east_len_ft: 20, wall_west_len_ft: 20 };
    const { rooms, get } = await house([ai("Bedroom 2", aiWalls)]);
    const i = rooms.indexOf(get("Bedroom 2"));
    const check = rooms[i].wall_check;
    const auto = decideWalls(rooms, i, undefined);
    const byApp = record("rooms", "r1", ROOM_WALLS_FIELD, "x", undefined, MEASURED_BY_APP);
    const byPerson = record("rooms", "r1", ROOM_WALLS_FIELD, "x", undefined, "Entered by hand on the room");
    const typed = { ...aiWalls, wall_north_len_ft: 13 };
    expect(shouldReplaceWalls({}, auto, check, "N", undefined)).toBe(true); // empty
    expect(shouldReplaceWalls(aiWalls, auto, check, "N", undefined)).toBe(true); // the AI's old reading
    expect(shouldReplaceWalls(typed, auto, check, "N", undefined)).toBe(false); // unknown source: leave it
    expect(shouldReplaceWalls(typed, auto, check, "N", byApp)).toBe(true);
    expect(shouldReplaceWalls({}, auto, check, "N", byPerson)).toBe(false);
    expect(shouldReplaceWalls(aiWalls, { ...auto, decidedAt: "2026-02-01T00:00:00Z" }, check, "N", byPerson)).toBe(true); // newer choice
    expect(shouldReplaceWalls(aiWalls, auto, undefined, "N", undefined)).toBe(false); // older drawing

    const saved = wallColumns(auto.takeoff!, "N");
    expect(sameWalls(saved, saved)).toBe(true);
    expect(shouldReplaceWalls(saved, auto, check, "N", byApp)).toBe(false);
    const d = [drawing(rooms)];
    expect(unappliedWalls(d, [{ id: "r1", name: "Bedroom #2", ...aiWalls }], "N", lookup([]))).toEqual(["Bedroom #2"]);
    expect(unappliedWalls(d, [{ id: "r1", name: "Bedroom #2", ...saved }], "N", lookup([]))).toEqual([]);
  });

  it("knows what is above a room, or asks", () => {
    const rooms = [ai("Kitchen"), ai("Hall")];
    const one = [drawing(rooms, "d1", "one_floor")];
    expect(ceilingAndFloor(floorsCheckFor("d1", one), undefined, "Kitchen")).toEqual({ ceiling_exposed: true, floor_exposed: false });
    // a second floor uploaded as its own file
    const two = [...one, drawing([ai("Loft")], "d2", "one_floor")];
    expect(pendingFloors(two, () => false)).toEqual(["d1", "d2"]);
    expect(ceilingAndFloor(floorsCheckFor("d1", two), undefined, "Kitchen")).toBeNull();
    const a = record("drawings", "d1", floorsReviewField(rooms), describeFloors({ underHeated: ["Kitchen"], overUnheated: ["Hall"] }));
    expect(ceilingAndFloor(floorsCheckFor("d1", two), a, "Kitchen")).toEqual({ ceiling_exposed: false, floor_exposed: false });
    expect(ceilingAndFloor(floorsCheckFor("d1", two), a, "Hall")).toEqual({ ceiling_exposed: true, floor_exposed: true });
    expect(pendingFloors([drawing(rooms)], () => false)).toEqual([]); // older drawing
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
