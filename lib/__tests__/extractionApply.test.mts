// orderDrawingsForApply - decides which completed drawings' extracted data
// gets applied to a project's rooms/envelope, and in what order. Every
// completed drawing with real data should be applied, not just one (the
// bug it fixes: autoApplyExtractionImpl used to pick a single drawing and
// silently discard every other one's already-extracted data).
// Run via `npm test` (Vitest).
import { describe, it, expect } from "vitest";
import { orderDrawingsForApply } from "../extractionApply";

type TestDrawing = {
  id: string;
  extraction_status: string;
  extracted_data: unknown;
  floor_plan_page_number: number | null;
};

const completed = (id: string, floorPlanPageNumber: number | null = null): TestDrawing => ({
  id,
  extraction_status: "completed",
  extracted_data: { building_envelope: {}, rooms: [] },
  floor_plan_page_number: floorPlanPageNumber,
});

describe("orderDrawingsForApply", () => {
  it("returns an empty list when there are no drawings", () => {
    expect(orderDrawingsForApply([])).toEqual([]);
  });

  it("excludes a drawing whose extraction hasn't completed", () => {
    const pending: TestDrawing = {
      id: "d1",
      extraction_status: "pending",
      extracted_data: null,
      floor_plan_page_number: null,
    };
    expect(orderDrawingsForApply([pending, completed("d2")])).toEqual([completed("d2")]);
  });

  it("excludes a completed drawing with no extracted data", () => {
    const noData: TestDrawing = {
      id: "d1",
      extraction_status: "completed",
      extracted_data: null,
      floor_plan_page_number: null,
    };
    expect(orderDrawingsForApply([noData, completed("d2")])).toEqual([completed("d2")]);
  });

  it("keeps a single applicable drawing as-is", () => {
    const d = completed("d1");
    expect(orderDrawingsForApply([d])).toEqual([d]);
  });

  it("preserves upload order when no drawing is marked as the floor plan", () => {
    const a = completed("a");
    const b = completed("b");
    const c = completed("c");
    expect(orderDrawingsForApply([a, b, c])).toEqual([a, b, c]);
  });

  it("moves the floor-plan-marked drawing to the front, keeping the rest in order", () => {
    const site = completed("site");
    const floorPlan = completed("floor-plan", 2);
    const duct = completed("duct");
    expect(orderDrawingsForApply([site, floorPlan, duct])).toEqual([floorPlan, site, duct]);
  });

  it("is a no-op when the floor-plan-marked drawing is already first", () => {
    const floorPlan = completed("floor-plan", 1);
    const other = completed("other");
    expect(orderDrawingsForApply([floorPlan, other])).toEqual([floorPlan, other]);
  });
});
