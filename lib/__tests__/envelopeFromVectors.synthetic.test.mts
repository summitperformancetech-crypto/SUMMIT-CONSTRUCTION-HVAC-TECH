// Synthetic tests (made-up numbers) for the building-envelope rules that read
// the PDF's vector text: insulation callout attachment, window count vs. tag
// counts, slab floor insulation, glazing spec, attic vents, exterior finish.
import { describe, it, expect } from "vitest";
import {
  applyEnvelopeFromVectors,
  checkWindowCount,
  findInsulationCallouts,
  WINDOW_TYPE_NO_GLAZING_REASON,
  SLAB_FLOOR_INSULATION_REASON,
  type EnvelopeSheetText,
} from "../envelopeFromVectors";
import type { DrawingExtraction, ExtractedField } from "../drawingExtraction";
import type { PlanText } from "../planVectors";

const t = (text: string, x0: number, y0: number, w = 40, h = 10): PlanText => ({ text, size: h, x0, y0, x1: x0 + w, y1: y0 + h });
const f = <T,>(value: T | null, unresolved = true): ExtractedField<T> => ({ value, unresolved, reason: null });

function extraction(over: Partial<DrawingExtraction["building_envelope"]> = {}): DrawingExtraction {
  return {
    orientation: { detected: true },
    sheets: [
      { name: "S2.0", page_number: 1, classification: "other", sheetTitle: "Foundation Plan" },
      { name: "S3.0", page_number: 2, classification: "floor_plan", sheetTitle: "Floor Plan" },
      { name: "S4.0", page_number: 3, classification: "elevation", sheetTitle: "Elevations & Wall Section" },
    ],
    building_envelope: {
      wall_insulation_r_value: f<number>(null),
      ceiling_insulation_r_value: f<number>(null),
      floor_insulation_r_value: f<number>(null),
      window_type: f<string>(null),
      window_count: f<number>(null),
      foundation_type: f<string>(null),
      ceiling_height_ft: f<number>(null),
      attic_construction_type: f("vented_unconditioned"),
      exterior_wall_stud_size: f<string>(null),
      exterior_wall_stud_spacing_in: f<number>(null),
      exterior_wall_sheathing: f<string>(null),
      exterior_wall_exterior_finish: f<string>(null),
      duct_insulation_spec: f<string>(null),
      duct_minimum_diameter_in: f<number>(null),
      hvac_equipment_location: f<string>(null),
      ...over,
    },
    rooms: [
      { name: "Living", ceiling_height_ft: 9 },
      { name: "Bedroom", ceiling_height_ft: 8 },
    ],
  } as unknown as DrawingExtraction;
}

function scheduleTexts(rows: [string, number][]): PlanText[] {
  const out: PlanText[] = [t("NO.", 100, 50, 20), t("QTY.", 130, 50, 25), t("WINDOW DESCRIPTION", 160, 50, 120)];
  rows.forEach(([mark, qty], i) => {
    const y = 70 + i * 20;
    out.push(t(mark, 105, y, 10), t(String(qty), 135, y, 10), t(`3'-0" x 4'-0" S.H.`, 160, y, 100));
  });
  return out;
}

const foundation: EnvelopeSheetText = { pageNumber: 1, sheetName: "S2.0", texts: [t('4" CONC. SLAB ON VAPOR BARRIER ON COMPACTED FILL', 300, 300, 300)] };

describe("insulation callouts", () => {
  it("attaches R-values to the ceiling or the wall by their own wording or nearby studs", () => {
    const sheets: EnvelopeSheetText[] = [{
      pageNumber: 3,
      sheetName: "S4.0",
      texts: [t("R-30 BATT INSULATION IN CEILING", 100, 50, 150), t("R21 BATT INSULATION", 100, 200), t('2x6 STUDS @ 16" O.C.', 100, 230), t("R-11 BATT INSULATION IN WALL", 400, 400)],
    }];
    const c = findInsulationCallouts(sheets);
    expect(c.map((x) => [x.r, x.target])).toEqual([[30, "ceiling"], [21, "wall"], [11, "wall"]]);
  });

  it("does not take a wall R-value as the ceiling value", () => {
    const sheets: EnvelopeSheetText[] = [foundation, {
      pageNumber: 3,
      sheetName: "S4.0",
      texts: [t("R-21 BATT INSULATION", 100, 200), t('2x6 STUDS @ 16" O.C.', 100, 230)],
    }];
    const out = applyEnvelopeFromVectors(extraction(), sheets);
    expect(out.building_envelope.ceiling_insulation_r_value.value).toBeNull();
    expect(out.building_envelope.wall_insulation_r_value.value).toBe(21);
  });

  it("pre-fills the ceiling R-value and keeps one confirm item with the code note", () => {
    const sheets: EnvelopeSheetText[] = [foundation, {
      pageNumber: 3,
      sheetName: "S4.0",
      texts: [t("R-30 BLOWN INSULATION IN ATTIC", 100, 50, 150), t("R-13 BATT INSULATION", 100, 200), t('2x4 STUDS @ 16" O.C.', 100, 230)],
    }];
    const out = applyEnvelopeFromVectors(extraction({ ceiling_insulation_r_value: f<number>(null), wall_insulation_r_value: f(30, false) }), sheets);
    const ceil = out.building_envelope.ceiling_insulation_r_value;
    expect(ceil.value).toBe(30);
    expect(ceil.unresolved).toBe(true);
    expect(ceil.reason).toContain("Confirm what will be installed");
    expect(out.building_envelope.wall_insulation_r_value.value).toBe(13);
    expect(out.building_envelope.exterior_wall_stud_size.value).toBe("2x4");
  });

  it("leaves the ceiling value alone when ceiling callouts disagree", () => {
    const sheets: EnvelopeSheetText[] = [{
      pageNumber: 3,
      sheetName: "S4.0",
      texts: [t("R-30 INSULATION IN CEILING", 100, 50), t("R-38 INSULATION IN ATTIC", 100, 90)],
    }];
    const out = applyEnvelopeFromVectors(extraction({ ceiling_insulation_r_value: f<number>(38) }), sheets);
    expect(out.building_envelope.ceiling_insulation_r_value.value).toBe(38);
  });
});

describe("window count", () => {
  const plan = (tags: string[]) => tags.map((m, i) => t(m, 500 + i * 30, 600, 10));
  it("sums schedule quantities when elevation tags match every mark", () => {
    const sheets: EnvelopeSheetText[] = [
      { pageNumber: 2, sheetName: "S3.0", texts: [...scheduleTexts([["A", 5], ["B", 2], ["C", 1]]), ...plan(["A", "A", "A", "B", "B", "C"])] },
      { pageNumber: 3, sheetName: "S4.0", texts: plan(["A", "A", "A", "A", "A", "B", "B", "C"]) },
    ];
    const wc = checkWindowCount(sheets, new Set([2]), new Set([3]));
    expect(wc.total).toBe(8);
    expect(wc.agreesWith).toBe("elevation");
    const out = applyEnvelopeFromVectors(extraction(), sheets);
    expect(out.building_envelope.window_count.value).toBe(8);
    expect(out.building_envelope.window_count.unresolved).toBe(false);
  });

  it("allows a window tagged on two floor plans when the elevations agree", () => {
    const sheets: EnvelopeSheetText[] = [
      { pageNumber: 2, sheetName: "S3.0", texts: [...scheduleTexts([["A", 3], ["D", 1]]), ...plan(["A", "A", "A", "D"])] },
      { pageNumber: 4, sheetName: "S3.1", texts: plan(["D"]) },
      { pageNumber: 3, sheetName: "S4.0", texts: plan(["A", "A", "A", "D"]) },
    ];
    const e = extraction();
    e.sheets!.push({ name: "S3.1", page_number: 4, classification: "floor_plan", sheetTitle: "2nd Floor Plan" } as never);
    const wc = checkWindowCount(sheets, new Set([2, 4]), new Set([3]));
    expect(wc.plan.D).toBe(2);
    expect(wc.total).toBe(4);
  });

  it("does not fill the count when the tags disagree with the schedule", () => {
    const sheets: EnvelopeSheetText[] = [
      { pageNumber: 2, sheetName: "S3.0", texts: [...scheduleTexts([["A", 5], ["B", 2]]), ...plan(["A", "A", "B"])] },
      { pageNumber: 3, sheetName: "S4.0", texts: plan(["A", "A", "A", "A", "B"]) },
    ];
    const wc = checkWindowCount(sheets, new Set([2]), new Set([3]));
    expect(wc.total).toBeNull();
    const out = applyEnvelopeFromVectors(extraction(), sheets);
    expect(out.building_envelope.window_count.value).toBeNull();
    expect(out.building_envelope.window_count.unresolved).toBe(true);
  });
});

describe("slab, glazing, attic and finish", () => {
  it("marks floor insulation not applicable on a slab with no slab insulation", () => {
    const out = applyEnvelopeFromVectors(extraction({ foundation_type: f("Slab-on-grade", true) }), [foundation]);
    expect(out.building_envelope.floor_insulation_r_value.value).toBeNull();
    expect(out.building_envelope.floor_insulation_r_value.unresolved).toBe(false);
    expect(out.building_envelope.floor_insulation_r_value.reason).toBe(SLAB_FLOOR_INSULATION_REASON);
    expect(out.building_envelope.foundation_type.unresolved).toBe(false);
  });

  it("leaves floor insulation for a person when the slab calls out insulation or the house has a crawlspace", () => {
    const insulated = applyEnvelopeFromVectors(extraction(), [{ ...foundation, texts: [...foundation.texts, t("R-10 SLAB EDGE INSULATION", 300, 400)] }]);
    expect(insulated.building_envelope.floor_insulation_r_value.unresolved).toBe(true);
    const crawl = applyEnvelopeFromVectors(extraction(), [foundation, { pageNumber: 3, sheetName: "S4.0", texts: [t("CRAWLSPACE", 10, 10)] }]);
    expect(crawl.building_envelope.floor_insulation_r_value.unresolved).toBe(true);
  });

  it("keeps window type unresolved with the short reason unless a glazing spec is written", () => {
    const none = applyEnvelopeFromVectors(extraction(), [foundation]);
    expect(none.building_envelope.window_type.unresolved).toBe(true);
    expect(none.building_envelope.window_type.reason).toBe(WINDOW_TYPE_NO_GLAZING_REASON);
    const spec = applyEnvelopeFromVectors(extraction({ window_type: f<string>("Low-E double pane") }), [foundation, { pageNumber: 3, sheetName: "S4.0", texts: [t("WINDOWS: LOW-E INSULATED GLASS", 10, 10)] }]);
    expect(spec.building_envelope.window_type.reason).toBeNull();
  });

  it("resolves a vented attic from vent callouts and flags a siding conflict", () => {
    const out = applyEnvelopeFromVectors(extraction(), [
      foundation,
      { pageNumber: 3, sheetName: "S4.0", texts: [t("RIDGE VENT", 800, 100), t("BOARD & BATT. SIDING", 900, 300), t("STONE VENEER", 950, 500), t('8" LAP SIDING', 100, 400)] },
    ]);
    expect(out.building_envelope.attic_construction_type.value).toBe("vented_unconditioned");
    expect(out.building_envelope.attic_construction_type.unresolved).toBe(false);
  });

  it("fills the exterior finish from the elevations and flags a Hardi plank conflict", () => {
    const out = applyEnvelopeFromVectors(extraction(), [
      foundation,
      { pageNumber: 3, sheetName: "S4.0", texts: [t("BOARD & BATT. SIDING", 900, 300), t("STONE VENEER", 950, 500), t('6" HARDI-PLANK (TYP.)', 100, 400)] },
    ]);
    const fin = out.building_envelope.exterior_wall_exterior_finish;
    expect(fin.value).toBe("Board and batten and stone veneer");
    expect(fin.unresolved).toBe(true);
    expect(fin.reason).toContain('6" Hardi plank');
  });

  it("resolves the building ceiling height as per-room when rooms differ", () => {
    const out = applyEnvelopeFromVectors(extraction(), [foundation]);
    expect(out.building_envelope.ceiling_height_ft.unresolved).toBe(false);
    expect(out.building_envelope.ceiling_height_ft.value).toBeNull();
    expect(out.building_envelope.ceiling_height_ft.reason).toContain("vary by room");
  });
});
