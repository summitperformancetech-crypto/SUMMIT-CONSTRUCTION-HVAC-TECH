// Full takeoff path on the git-ignored real sheet: tracing, porch step,
// labeling, merge into a recorded vision room list, measured-area rules.
// Skips cleanly when the fixture is absent.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import { findTextRuns, parsePageSegments } from "../pdfRoomGeometry";
import { tryVectorRoomGeometry } from "../vectorRoomGeometryStage";
import { spacesFromLabeledRooms } from "../sheetTakeoff";
import { mergeMeasuredRooms } from "../roomArea";
import type { ExtractedRoom } from "../drawingExtraction";

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");
const haveFixtures = existsSync(PDF);
const skipReason = haveFixtures ? undefined : `real-sheet PDF missing at ${PDF} - this test only runs locally with that git-ignored file present`;

describe("stage path vs a real sheet", () => {
  it.skipIf(!haveFixtures)(
    skipReason ?? "traces, labels, merges and applies measured-area rules without turning enclosed rooms into a porch",
    async () => {
      const fileBuffer = readFileSync(PDF);
      const parsed = await parsePageSegments(fileBuffer, 6);
      const textRuns = findTextRuns(parsed.segments);
      const geometry = await tryVectorRoomGeometry({
        fileBuffer,
        pageNumber: 6,
        feetPerPoint: 1 / 18,
        textRuns,
        ocr: async () => "",
        wholeDocumentRoomNames: ["MASTER BEDROOM", "MASTER BATH", "STAIRS", "DINING ROOM"],
      });
      expect(geometry).not.toBeNull();
      const porches = geometry!.rooms.filter((r) => r.kind === "porch");
      expect(porches.every((p) => p.netAreaSqft < 200)).toBe(true);
      expect(geometry!.rooms.filter((r) => r.kind !== "porch").length).toBeGreaterThan(5);
      const names = geometry!.rooms.map((r) => r.name.toUpperCase());
      expect(names.filter((n) => n.includes("MASTER")).length).toBeLessThan(4);

      const spaces = await spacesFromLabeledRooms({
        fileBuffer,
        pageNumber: 6,
        feetPerPoint: 1 / 18,
        rooms: geometry!.rooms,
        textRuns,
        extraction: { rooms: [], building_envelope: {} } as never,
        openings: geometry!.openings,
        wallPieces: geometry!.wallPieces,
        shellRingsFt: geometry!.shellRingsFt,
        outlineSqft: geometry!.outlineSqft,
      });
      const vision: ExtractedRoom[] = [
        { name: "Master Bedroom", floor_area_sqft: 180, source_sheet: "A3.0", room_label_text: "MASTER BEDROOM" } as ExtractedRoom,
        { name: "STAIRS", floor_area_sqft: 40, source_sheet: "A3.0", room_label_text: "STAIRS" } as ExtractedRoom,
        { name: "STAIRS", floor_area_sqft: 38, source_sheet: "A3.1", room_label_text: "STAIRS" } as ExtractedRoom,
      ];
      const merged = mergeMeasuredRooms(
        vision,
        [{ sheetId: "a30", sheetName: "A3.0", result: { rooms: spaces, unresolvedNotes: geometry!.unresolvedNotes, shellSqft: geometry!.outlineSqft } }],
        (name, fields) => ({ name, floor_area_sqft: null, ...fields }) as ExtractedRoom,
      );
      const upstairs = merged.find((r) => r.source_sheet === "A3.1");
      expect(upstairs?.net_area_sqft ?? null).toBeNull();
      expect(merged.some((r) => r.floor_area_check?.status === "measured" || r.floor_area_check?.status === "review")).toBe(true);
    },
    120000,
  );
});
