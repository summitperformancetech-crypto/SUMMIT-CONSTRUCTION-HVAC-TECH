// Synthetic unit tests for vector schedule extraction, SHX ceiling decoding,
// unlabeled architectural room naming (toilet rooms, Jack-and-Jill vanities,
// upstairs halls), and vision-hallucination filtering when vector plan texts exist.
import { describe, it, expect } from "vitest";
import { decodeScheduleDescription, extractSchedulesFromTexts } from "../scheduleFromVectors";
import { ceilingFromText } from "../exteriorWalls";
import { nameUnlabeledRegions } from "../vectorRoomGeometryStage";
import { mergeMeasuredRooms, type MeasuredSheet, type MeasuredSpace } from "../roomArea";
import type { ExtractedRoom } from "../drawingExtraction";
import type { PlanText } from "../planVectors";

describe("vector schedule decoding and extraction", () => {
  it("decodes AutoCAD SHX superscript size strings and standard sizes", () => {
    expect(
      decodeScheduleDescription(`3 6  S.H. @ 8'-0" HDR.06  S.H. @ 8'-0" HDR.0 S.H. @ 8'-0" HDR.`),
    ).toEqual({ size: `3'-0" x 6'-0"`, description: `S.H. @ 8'-0" HDR.` });

    expect(
      decodeScheduleDescription(`2-3 4  S.H. MULL'D @ 17'-8" HDR.04  S.H. MULL'D @ 17'-8" HDR.0 S.H. MULL'D @ 17'-8" HDR.`),
    ).toEqual({ size: `2-3'-0" x 4'-0"`, description: `S.H. MULL'D @ 17'-8" HDR.` });

    expect(
      decodeScheduleDescription(`3'-0" x 5'-0" CASEMENT`),
    ).toEqual({ size: `3'-0" x 5'-0"`, description: "CASEMENT" });
  });

  it("extracts window and door schedules from PlanText tables", () => {
    const texts: PlanText[] = [
      { text: "NO.", size: 10, x0: 100, y0: 50, x1: 120, y1: 60 },
      { text: "QTY.", size: 10, x0: 130, y0: 50, x1: 155, y1: 60 },
      { text: "WINDOW DESCRIPTION", size: 10, x0: 165, y0: 50, x1: 290, y1: 60 },
      { text: "A", size: 10, x0: 105, y0: 80, x1: 115, y1: 90 },
      { text: "4", size: 10, x0: 138, y0: 80, x1: 146, y1: 90 },
      { text: `3'-0" x 6'-0" SINGLE HUNG`, size: 10, x0: 165, y0: 80, x1: 310, y1: 90 },
      { text: "NO.", size: 10, x0: 100, y0: 200, x1: 120, y1: 210 },
      { text: "QTY.", size: 10, x0: 130, y0: 200, x1: 155, y1: 210 },
      { text: "DOOR DESCRIPTION", size: 10, x0: 165, y0: 200, x1: 290, y1: 210 },
      { text: "1", size: 10, x0: 105, y0: 230, x1: 115, y1: 240 },
      { text: "2", size: 10, x0: 138, y0: 230, x1: 146, y1: 240 },
      { text: `3'-0" x 8'-0" EXT. DOOR`, size: 10, x0: 165, y0: 230, x1: 300, y1: 240 },
    ];
    const res = extractSchedulesFromTexts(texts);
    expect(res.windows).toHaveLength(1);
    expect(res.windows[0]).toMatchObject({ mark: "A", quantity: 4, size: `3'-0" x 6'-0"`, unresolved: false });
    expect(res.doors).toHaveLength(1);
    expect(res.doors[0]).toMatchObject({ mark: "1", quantity: 2, size: `3'-0" x 8'-0"`, unresolved: false });
  });
});

describe("SHX ceiling height decoding", () => {
  it("parses AutoCAD SHX backslash half-inch ceiling callouts", () => {
    const h = ceilingFromText([`10'-5\\" CLG.`]);
    expect(h).toBeCloseTo(10 + 5.5 / 12, 4);
  });
});

describe("architectural unlabeled room naming", () => {
  it("names a small bathroom-hosted room as Toilet Room, bath+bed as Vanity, and multi-host circulation as Upstairs Hall", async () => {
    const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
      [x0, y0], [x1, y0], [x1, y1], [x0, y1],
    ];
    const mkRoom = (name: string, poly: [number, number][]) => ({
      name,
      names: [name],
      polygonFt: poly,
      netAreaSqft: (poly[2][0] - poly[0][0]) * (poly[2][1] - poly[0][1]),
      grossAreaSqft: (poly[2][0] - poly[0][0]) * (poly[2][1] - poly[0][1]),
      perimeterFt: 40,
      pinNorm: [0.5, 0.5] as [number, number],
      sourceRegionLabel: 1,
      confidence: 0.95,
    });

    const labeled = [
      mkRoom("MASTER BATHROOM", rect(0, 0, 10, 10)),
      mkRoom("BATHROOM #3", rect(20, 0, 26, 8)),
      mkRoom("BEDROOM #3", rect(26, 0, 36, 10)),
      mkRoom("BEDROOM #4", rect(20, 14, 30, 24)),
    ];
    const toilet = rect(10, 0, 15, 3.5); // 17.5 sf, opens into Master Bathroom
    const vanity = rect(20, 8, 26, 11.5); // 21 sf, between Bathroom #3 and Bedroom #3
    const hall = rect(12, 10, 20, 24); // 112 sf, opens into Bedroom #4 and Bathroom #3/Bedroom #3
    const openings = [
      { box: { x0: 9.8, y0: 1, x1: 10.2, y1: 3 }, widthFt: 2.5, why: "header" as const },
      { box: { x0: 22, y0: 7.8, x1: 24, y1: 8.2 }, widthFt: 2.0, why: "header" as const },
      { box: { x0: 25.8, y0: 8.5, x1: 26.2, y1: 10.5 }, widthFt: 2.5, why: "header" as const },
      { box: { x0: 19.8, y0: 16, x1: 20.2, y1: 19 }, widthFt: 2.7, why: "header" as const },
      { box: { x0: 19.8, y0: 10, x1: 20.2, y1: 11.2 }, widthFt: 2.7, why: "header" as const },
    ];
    const notes: string[] = [];
    const out = await nameUnlabeledRegions({
      labeled,
      traced: [
        { ring: toilet, areaSqft: 17.5 },
        { ring: vanity, areaSqft: 21 },
        { ring: hall, areaSqft: 112 },
      ],
      openings,
      strokes: [],
      pageWidthFt: 60,
      pageHeightFt: 40,
      notes,
    });
    const names = out.map((r) => r.name);
    expect(names).toContain("Master Toilet Room");
    expect(names).toContain("BATHROOM #3 Vanity, BEDROOM #3 side");
    expect(names).toContain("Upstairs Hall");
  });
});

describe("vision-only junk room filtering with vector planTexts", () => {
  it("drops hallucinated AI rooms not printed on the plan when exact planTexts are present", () => {
    const ai = (name: string): ExtractedRoom => ({ name, floor_area_sqft: null, source_sheet: "A3.0" }) as ExtractedRoom;
    const build = (name: string, fields: Partial<ExtractedRoom>): ExtractedRoom => ({ ...ai(name), ...fields });
    const sp: MeasuredSpace = {
      name: "LIVING ROOM",
      labels: ["LIVING ROOM"],
      polygonFt: [[0, 0], [20, 0], [20, 15], [0, 15]],
      netAreaSqft: 300,
      grossAreaSqft: 300,
      perimeterFt: 70,
      pinNorm: [0.5, 0.5],
      sourceRegionLabelCount: 1,
      confidence: 0.95,
      reviewReason: null,
      walls: null,
      unheated: false,
      namedUnheated: false,
      ceilingFt: 10,
    };
    const sheet: MeasuredSheet = {
      sheetId: "s1",
      sheetName: "A3.0",
      planTexts: [{ text: "LIVING ROOM" }, { text: `10'-0" CLG.` }],
      result: { rooms: [sp], unresolvedNotes: [], shellSqft: 300 },
    };
    const merged = mergeMeasuredRooms([ai("Living Room"), ai("Two Room"), ai("Finished Attic")], [sheet], build, "unmeasured", new Set(["A3.0"]));
    expect(merged.map((r) => r.name)).toEqual(["Living Room"]);
  });
});
