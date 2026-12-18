// detectUnambiguousFloorPlanPage - auto-detects which page is "the floor
// plan" (for the report image / duct-pin canvas default) when it's
// genuinely unambiguous across every completed drawing in a project, so a
// technician isn't asked to pick when there's only one sensible answer
// (a single-page upload, or a multi-sheet set with exactly one room-
// bearing sheet). Run via `npm test` (Vitest).
import { describe, it, expect } from "vitest";
import { detectUnambiguousFloorPlanPage, type DrawingExtraction } from "../drawingExtraction";

function extraction(rooms: { source_sheet: string | null }[], sheets?: { name: string; page_number: number | null }[]): DrawingExtraction {
  return { rooms, sheets } as unknown as DrawingExtraction;
}

describe("detectUnambiguousFloorPlanPage", () => {
  it("auto-detects a single-page upload with rooms and no sheet metadata as page 1", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId: "d1", extractedData: extraction([{ source_sheet: null }]) },
      [],
    );
    expect(candidate).toEqual({ drawingId: "d1", pageNumber: 1 });
  });

  it("returns null when the extraction has no rooms at all (e.g. a site plan)", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId: "d1", extractedData: extraction([]) },
      [],
    );
    expect(candidate).toBeNull();
  });

  it("resolves the room-bearing sheet in a multi-sheet document", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      {
        drawingId: "d1",
        extractedData: extraction(
          [{ source_sheet: "A-3" }, { source_sheet: "A-3" }],
          [
            { name: "A-1", page_number: 1 },
            { name: "A-3", page_number: 3 },
          ],
        ),
      },
      [],
    );
    expect(candidate).toEqual({ drawingId: "d1", pageNumber: 3 });
  });

  it("picks the sibling drawing's page when the current drawing has no rooms", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId: "site-plan", extractedData: extraction([]) },
      [
        {
          id: "floor-plan",
          extracted_data: extraction([{ source_sheet: null }]),
          floor_plan_page_number: null,
        },
      ],
    );
    expect(candidate).toEqual({ drawingId: "floor-plan", pageNumber: 1 });
  });

  it("returns null when more than one page anywhere has room data (genuinely ambiguous)", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId: "floor-plan", extractedData: extraction([{ source_sheet: null }]) },
      [
        {
          id: "detail-sheet",
          extracted_data: extraction([{ source_sheet: null }]),
          floor_plan_page_number: null,
        },
      ],
    );
    expect(candidate).toBeNull();
  });

  it("never overrides an already-marked floor plan", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId: "new-upload", extractedData: extraction([{ source_sheet: null }]) },
      [
        {
          id: "already-marked",
          extracted_data: extraction([{ source_sheet: null }]),
          floor_plan_page_number: 1,
        },
      ],
    );
    expect(candidate).toBeNull();
  });

  it("skips a sibling with a null extraction (still processing or failed)", () => {
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId: "d1", extractedData: extraction([{ source_sheet: null }]) },
      [{ id: "d2", extracted_data: null, floor_plan_page_number: null }],
    );
    expect(candidate).toEqual({ drawingId: "d1", pageNumber: 1 });
  });
});
