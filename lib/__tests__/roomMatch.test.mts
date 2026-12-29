import { describe, it, expect } from "vitest";
import { findMeasuredRoomMatch, roomNameKey } from "../roomMatch";
import { applyDuctFallbackDefaults, type ExtractedRoom } from "../drawingExtraction";
import { tileGrid } from "../sheetVisionTiles";

describe("room matching", () => {
  it("strips floor suffixes", () => {
    expect(roomNameKey("STAIRS 1st floor")).toBe("stairs");
    expect(roomNameKey("Bedroom #2")).toBe("bedroom 2");
    expect(roomNameKey("Stairs upper")).toBe("stairs");
  });

  it("does not let page-7 STAIRS overwrite page-6 STAIRS", () => {
    const rooms = [
      { name: "STAIRS", source_sheet: "A3.0", room_label_text: "STAIRS" },
      { name: "STAIRS", source_sheet: "A3.1", room_label_text: "STAIRS" },
    ] as ExtractedRoom[];
    expect(findMeasuredRoomMatch({ rooms, measuredName: "STAIRS", measuredLabels: ["STAIRS"], sheetName: "A3.1", sheetId: null })).toBe(1);
  });

  it("matches room_label_text and compound parts", () => {
    const rooms = [{ name: "Kitchen", room_label_text: "KITCHEN", source_sheet: "A3.0" }] as ExtractedRoom[];
    expect(findMeasuredRoomMatch({ rooms, measuredName: "KITCHEN + DINING", measuredLabels: ["KITCHEN", "DINING"], sheetName: "A3.0", sheetId: null })).toBe(0);
  });
});

describe("duct fallback exclusions", () => {
  it("leaves garage, porch, attic and stair rooms without a default", () => {
    const extraction = applyDuctFallbackDefaults({
      rooms: [
        { name: "Garage", duct_location: { value: null, unresolved: true } },
        { name: "Porch", duct_location: { value: null, unresolved: true } },
        { name: "Attic", duct_location: { value: null, unresolved: true } },
        { name: "STAIRS", duct_location: { value: null, unresolved: true } },
        { name: "Kitchen", duct_location: { value: null, unresolved: true } },
      ],
    } as never);
    expect(extraction.rooms[0].duct_source).toBeUndefined();
    expect(extraction.rooms[4].duct_source).toBe("default");
  });
});

describe("vision tiling", () => {
  it("tiles a sheet that exceeds the max edge", () => {
    expect(tileGrid(5400, 3600, 4000)).toEqual({ cols: 2, rows: 1 });
  });
});
