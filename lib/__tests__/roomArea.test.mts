// The rules for which floor area the load calculation uses (lib/roomArea.ts).
import { describe, it, expect } from "vitest";
import {
  ROOM_AREA_FIELD, decideFloorArea, floorAreaOrigin, floorAreaReviewField, mergeMeasuredRooms, pendingFloorAreas,
  shouldReplaceFloorArea, unappliedFloorAreas, type FloorAreaDecision,
} from "../roomArea";
import { resolveRoomForApply } from "../extractionApply";
import { collectUnresolvedItems, type DrawingExtraction, type ExtractedRoom } from "../drawingExtraction";
import { countUnresolvedFields, latestResolutions, resolutionKey, type FieldResolution } from "../fieldResolutions";
import { runRoomGeometryStage, type GeometryRoomResult, type RoomGeometryStageResult } from "../roomGeometryPipeline";
import { FPP, HOUSE_ROOMS, housePlan } from "./planFixture";

const ai = (name: string, sqft: number | null): ExtractedRoom => ({ name, floor_area_sqft: sqft }) as ExtractedRoom;
const build = (name: string, fields: Partial<ExtractedRoom>) => ({ ...ai(name, null), ...fields });
const space = (labels: string[], sqft: number, reviewReason: string | null = null): GeometryRoomResult => ({
  name: labels.join(" / "), labels, polygonFt: [[0, 0], [1, 0], [1, 1]], netAreaSqft: sqft, grossAreaSqft: sqft, perimeterFt: 4,
  pinNorm: [0, 0], sourceRegionLabelCount: labels.length, confidence: reviewReason || labels.length > 1 ? 0.6 : 0.9, reviewReason,
  walls: null, unheated: false, namedUnheated: false, ceilingFt: null,
});
const sheet = (rooms: GeometryRoomResult[], sheetId = "s1") => ({
  sheetId,
  result: { rooms, wallSegments: [], unresolvedNotes: [], shellSqft: 1000, sheetCheck: { status: "pass", printedSqft: 1000, differencePct: 0 } } as RoomGeometryStageResult,
});
const answer = (table: string, id: string, field: string, value: number, at = "2026-01-02T00:00:00Z"): FieldResolution => ({
  id: "x", project_id: "p", table_name: table, record_id: id, field_name: field, ai_extracted_value: null, final_value: String(value),
  resolution_type: "overridden", override_reason: "x", resolved_by: "u", resolved_at: at,
});
const drawing = (rooms: ExtractedRoom[], id = "d1") => ({
  id, extraction_status: "completed", extracted_data: { rooms, building_envelope: {} } as unknown as DrawingExtraction,
});
const lookup = (rows: FieldResolution[]) => (t: string, id: string, f: string) => latestResolutions(rows).get(resolutionKey(t, id, f));

describe("rule 1: a room that passes every check uses the measured size", () => {
  const rooms = mergeMeasuredRooms([ai("Bedroom 2", 150)], [sheet([space(["BEDROOM #2"], 131.13), space(["PANTRY"], 58)])], build);
  it("replaces the AI's number and keeps it for the record", () => {
    expect(rooms[0].floor_area_sqft).toBe(131.1);
    expect(rooms[0].floor_area_check).toEqual({ status: "measured", measured_sqft: 131.1, ai_sqft: 150, reason: null });
    expect(decideFloorArea(rooms, 0, undefined)).toMatchObject({ sqft: 131.1, source: "measured", pending: false });
  });
  it("adds a room the AI missed", () => expect(rooms[1]).toMatchObject({ name: "PANTRY", floor_area_sqft: 58 }));
  it("needs no answer", () => expect(countUnresolvedFields([drawing(rooms)], new Set(), "p")).toBe(0));
});

describe("rule 2: a doubtful measurement waits for a person", () => {
  const cases: [string, ExtractedRoom[], GeometryRoomResult[], RegExp][] = [
    ["may be cut in two", [ai("Mud Room", 200)], [space(["MUD ROOM"], 193, "it opens into an unnamed space of 20 sf")], /unnamed space/],
    ["one open space, two names", [ai("Kitchen", 180), ai("Dining", 170)], [space(["KITCHEN", "DINING"], 349)], /shares one open space of 349 sf/],
    ["two spaces, one name", [ai("Closet", 25), ai("Closet", 10)], [space(["CLOSET"], 30), space(["CLOSET"], 12)], /30 sf and 12 sf/],
    ["AI listed the name twice", [ai("Hall", 40), ai("Hall", 60)], [space(["HALL"], 44)], /more than once/],
  ];
  it.each(cases)("%s", (_, aiRooms, spaces, reason) => {
    const rooms = mergeMeasuredRooms(aiRooms, [sheet(spaces)], build);
    expect(rooms).toHaveLength(aiRooms.length);
    rooms.forEach((r, i) => {
      expect(r.floor_area_check!.status).toBe("review");
      expect(r.floor_area_check!.reason).toMatch(reason);
      // never hands an unconfirmed number to the load calculation
      expect(resolveRoomForApply(rooms, i, "d1", new Map()).floor_area_sqft).toBeNull();
    });
    expect(countUnresolvedFields([drawing(rooms)], new Set(), "p")).toBe(aiRooms.length);
  });

  it("keeps every room of an open space, even one the AI missed", () => {
    const rooms = mergeMeasuredRooms([ai("Kitchen", 180)], [sheet([space(["KITCHEN", "NOOK"], 349)])], build);
    expect(rooms.map((r) => r.name)).toEqual(["Kitchen", "NOOK"]);
    expect(rooms.every((r) => r.floor_area_check!.status === "review" && r.net_area_sqft == null)).toBe(true);
  });

  it("never loses a space when two share a name", () => {
    const two = [sheet([space(["CLOSET"], 30), space(["CLOSET"], 12)])];
    const missed = mergeMeasuredRooms([], two, build);
    expect(missed.map((r) => [r.name, r.floor_area_sqft])).toEqual([["CLOSET", 30], ["CLOSET (2)", 12]]);
    const partly = mergeMeasuredRooms([ai("Closet", 25)], two, build);
    expect(partly.map((r) => r.name)).toEqual(["Closet", "CLOSET (2)"]);
    expect(partly.every((r) => r.floor_area_check!.status === "review")).toBe(true);
  });

  it("the same name on two floors is not guessed", () => {
    const rooms = mergeMeasuredRooms([ai("Hallway", 100)], [sheet([space(["HALLWAY"], 90)]), sheet([space(["HALLWAY"], 45)], "s2")], build);
    expect(rooms[0].floor_area_check).toMatchObject({ status: "review", ai_sqft: 100 });
  });

  it("uses the number the person picks, and unblocks", () => {
    const rooms = mergeMeasuredRooms([ai("Mud Room", 200)], [sheet([space(["MUD ROOM"], 193, "doubt")])], build);
    const field = floorAreaReviewField(rooms, 0);
    const rows = [answer("drawings", "d1", field, 212)];
    expect(resolveRoomForApply(rooms, 0, "d1", latestResolutions(rows))).toMatchObject({ floor_area_sqft: 212, floor_area_decision: { source: "person" } });
    expect(countUnresolvedFields([drawing(rooms)], new Set([resolutionKey("drawings", "d1", field)]), "p")).toBe(0);
  });

  it("asks again when a new reading measures something different", () => {
    const at = (sqft: number) => floorAreaReviewField(mergeMeasuredRooms([ai("Mud Room", 200)], [sheet([space(["MUD ROOM"], sqft, "doubt")])], build), 0);
    expect(at(193)).toBe(at(193.2));
    expect(at(193)).not.toBe(at(230));
  });
});

describe("rule 3: an unreadable sheet never uses the AI's number on its own", () => {
  const rooms = mergeMeasuredRooms([ai("Den", 140), ai("Bath", null)], [], build, "this sheet is a scan");
  it("asks for both rooms and says why", () => {
    expect(rooms[0].floor_area_check).toEqual({ status: "review", measured_sqft: null, ai_sqft: 140, reason: "this sheet is a scan" });
    expect(resolveRoomForApply(rooms, 0, "d1", new Map()).floor_area_sqft).toBeNull();
    expect(countUnresolvedFields([drawing(rooms)], new Set(), "p")).toBe(2);
    const listed = collectUnresolvedItems({ building_envelope: {}, rooms } as unknown as DrawingExtraction);
    expect(listed.filter((x) => x.includes("floor_area"))).toHaveLength(2);
  });
  it("does not ask twice when another drawing measured the room", () => {
    const plan = drawing(mergeMeasuredRooms([ai("Den", 140)], [sheet([space(["DEN"], 131)])], build), "plan");
    expect(pendingFloorAreas([plan, drawing(rooms, "hvac")], () => false).map((p) => p.name)).toEqual(["Bath"]);
  });
});

describe("rule 4: a size a person set is never replaced by the app", () => {
  const check = { status: "measured" as const, measured_sqft: 230, ai_sqft: 215, reason: null };
  const auto: FloorAreaDecision = { sqft: 230, source: "measured", pending: false, decidedAt: null };
  const saved = (sqft: number | null, net: number | null = null) => ({ floor_area_sqft: sqft, net_area_sqft: net });
  it("replaces only the app's own numbers", () => {
    expect(shouldReplaceFloorArea(saved(null), auto, check, null)).toBe(true);
    expect(shouldReplaceFloorArea(saved(215), auto, check, null)).toBe(true); // the AI's reading
    expect(shouldReplaceFloorArea(saved(228, 228.2), auto, check, null)).toBe(true); // an earlier measurement
    expect(shouldReplaceFloorArea(saved(240), auto, check, null)).toBe(false); // unknown, maybe typed
    expect(shouldReplaceFloorArea(saved(215), auto, check, "2026-01-01T00:00:00Z")).toBe(false); // typed
  });
  it("the person's latest choice wins", () => {
    const picked: FloorAreaDecision = { sqft: 222, source: "person", pending: false, decidedAt: "2026-02-01T00:00:00Z" };
    expect(shouldReplaceFloorArea(saved(240), picked, check, "2026-01-01T00:00:00Z")).toBe(true);
    expect(shouldReplaceFloorArea(saved(240), picked, check, "2026-03-01T00:00:00Z")).toBe(false);
  });
  it("a room still waiting for an answer is left alone", () => {
    expect(shouldReplaceFloorArea(saved(215), { sqft: null, source: "unchecked", pending: true, decidedAt: null }, check, null)).toBe(false);
  });
});

describe("rule 5: drawings read before this existed do not change", () => {
  const old = [ai("Den", 140), ai("Bath", null)];
  it("keeps the saved behavior", () => {
    expect(resolveRoomForApply(old, 0, "d1", new Map()).floor_area_sqft).toBe(140);
    expect(countUnresolvedFields([drawing(old)], new Set(), "p")).toBe(0);
    expect(shouldReplaceFloorArea({ floor_area_sqft: 150, net_area_sqft: null }, decideFloorArea(old, 0, undefined), undefined, null)).toBe(false);
    expect(unappliedFloorAreas([drawing(old)], [{ id: "r", name: "Den", floor_area_sqft: 150 }], () => undefined)).toEqual([]);
  });
});

describe("settled sizes that never reached the load", () => {
  const rooms = mergeMeasuredRooms([ai("Den", 140)], [sheet([space(["DEN"], 131)])], build);
  const room = (sqft: number) => [{ id: "r1", name: "DEN", floor_area_sqft: sqft, net_area_sqft: null }];
  it("are reported until applied", () => {
    expect(unappliedFloorAreas([drawing(rooms)], room(140), () => undefined)).toEqual([{ name: "DEN", from: 140, to: 131 }]);
    expect(unappliedFloorAreas([drawing(rooms)], room(131), () => undefined)).toEqual([]);
  });
  it("respect a hand-typed size, and never deadlock on two drawings", () => {
    expect(unappliedFloorAreas([drawing(rooms)], room(140), lookup([answer("rooms", "r1", ROOM_AREA_FIELD, 140)]))).toEqual([]);
    const other = mergeMeasuredRooms([ai("Den", 131)], [sheet([space(["DEN"], 150)])], build);
    expect(unappliedFloorAreas([drawing(rooms), drawing(other, "d2")], room(131), () => undefined)).toEqual([]);
  });
});

it("labels where a saved size came from", () => {
  expect(floorAreaOrigin({ floor_area_sqft: 131.1, net_area_sqft: 131.13 }, undefined)).toBe("Measured from plan");
  expect(floorAreaOrigin({ floor_area_sqft: 140, net_area_sqft: 131.13 }, undefined)).toBe("Not measured");
  expect(floorAreaOrigin({ floor_area_sqft: 140, net_area_sqft: 131.13 }, answer("rooms", "r", ROOM_AREA_FIELD, 140))).toBe("Set by hand");
});

it("runs from drawing to load input", async () => {
  const run = (living: number) =>
    runRoomGeometryStage({
      plan: housePlan(), agreedRatioFeetPerPoint: FPP, ocr: async () => "",
      printedAreas: [{ label: "LIVING", sqft: living }, { label: "GARAGE", sqft: 800 }],
    });
  const names = Object.keys(HOUSE_ROOMS);
  const good = mergeMeasuredRooms(names.map((n) => ai(n, 1)), [{ sheetId: "s", result: await run(1600) }], build);
  for (const r of good) expect(r.floor_area_sqft! / HOUSE_ROOMS[r.name]).toBeCloseTo(1, 2);
  // printed total 2% off: every room waits for a person
  const off = mergeMeasuredRooms(names.map((n) => ai(n, 1)), [{ sheetId: "s", result: await run(1648) }], build);
  expect(off.every((r) => /% off the printed area/.test(r.floor_area_check!.reason!))).toBe(true);
});
