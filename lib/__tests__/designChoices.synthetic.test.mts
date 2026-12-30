// Duct insulation spec, minimum duct diameter and HVAC equipment location
// moved out of Field Review (stage 6) to Manual D (stage 11) and
// Equipment / Manual S (stage 12).
import { describe, it, expect } from "vitest";
import { countUnresolvedFields, resolutionKey } from "../fieldResolutions";
import { collectUnresolvedItems, type DrawingExtraction } from "../drawingExtraction";
import { applyEnvelopeFromVectors } from "../envelopeFromVectors";
import {
  computePipelineState,
  equipmentExitGate,
  manualDExitGate,
  type PipelineInput,
} from "../pipeline";
import {
  confirmedMinimumDuctDiameterIn,
  drawingDesignHints,
  equipmentLocation,
  manualDDesign,
} from "../designChoices";
import { computeManualD, type DuctRunInput, type DuctSizingTableRow } from "../manualD";

const flagged = (value: unknown = null) => ({ value, unresolved: true, reason: "not on the plans" });
const ok = (value: unknown = null) => ({ value, unresolved: false });

function oldExtraction(extraEnvelope: Record<string, unknown> = {}): DrawingExtraction {
  return {
    building_envelope: {
      wall_insulation_r_value: ok(13),
      duct_insulation_spec: flagged(),
      duct_minimum_diameter_in: flagged(),
      hvac_equipment_location: flagged(),
      ...extraEnvelope,
    },
    rooms: [],
  } as unknown as DrawingExtraction;
}

const drawing = (extraction: DrawingExtraction) => ({
  id: "d1",
  extraction_status: "completed",
  extracted_data: extraction,
});

describe("Field Review no longer counts the three design choices", () => {
  it("an older stored extraction with all three flagged counts as zero", () => {
    expect(countUnresolvedFields([drawing(oldExtraction())], new Set(), "p1")).toBe(0);
  });

  it("other unresolved envelope fields still count", () => {
    const d = drawing(oldExtraction({ window_type: flagged() }));
    expect(countUnresolvedFields([d], new Set(), "p1")).toBe(1);
    expect(
      countUnresolvedFields([d], new Set([resolutionKey("projects", "p1", "window_type")]), "p1"),
    ).toBe(0);
  });

  it("collectUnresolvedItems skips them but keeps real envelope items", () => {
    const items = collectUnresolvedItems(oldExtraction({ window_type: flagged() }));
    expect(items.filter((i) => /duct_insulation_spec|duct_minimum_diameter_in|hvac_equipment_location/.test(i))).toEqual([]);
    expect(items).toContain("building_envelope.window_type");
  });

  it("the vector envelope pass clears their flags but keeps any read value", () => {
    const out = applyEnvelopeFromVectors(oldExtraction({ duct_minimum_diameter_in: flagged(6) }), []);
    const env = out.building_envelope;
    expect(env.duct_insulation_spec.unresolved).toBe(false);
    expect(env.duct_minimum_diameter_in.unresolved).toBe(false);
    expect(env.duct_minimum_diameter_in.value).toBe(6);
    expect(env.hvac_equipment_location.unresolved).toBe(false);
  });
});

describe("pre-fill and confirmation", () => {
  it("insulation spec pre-fills from the project supply duct R-value", () => {
    const d = manualDDesign({ supply_duct_insulation_r_value: 8, supply_duct_location: "Attic-Unconditioned" });
    expect(d.ductInsulationSpec).toBe("R-8 duct insulation");
    expect(d.ductMinimumDiameterIn).toBeNull();
    expect(d.confirmed).toBe(false);
  });

  it("a drawing note pre-fills ahead of the default", () => {
    const hints = drawingDesignHints([
      drawing(oldExtraction({ duct_insulation_spec: flagged("2 in fiberglass"), duct_minimum_diameter_in: flagged(6), hvac_equipment_location: flagged("attic-routed") })),
    ]);
    expect(manualDDesign({}, hints)).toMatchObject({ ductInsulationSpec: "2 in fiberglass", ductMinimumDiameterIn: 6 });
    expect(equipmentLocation({}, hints)).toMatchObject({ location: "attic-routed", confirmed: false });
  });

  it("equipment location pre-fills Attic from a vented attic", () => {
    expect(equipmentLocation({ attic_construction_type: "vented_unconditioned" })).toMatchObject({
      location: "Attic",
      confirmed: false,
      source: "attic_type",
    });
  });

  it("saved values only count once confirmed", () => {
    expect(manualDDesign({ duct_insulation_spec: "R-8" }).confirmed).toBe(false);
    expect(manualDDesign({ duct_insulation_spec: "R-8", manual_d_design_confirmed_at: "2026-12-29T00:00:00Z" }).confirmed).toBe(true);
    expect(equipmentLocation({ hvac_equipment_location: "Garage" }).confirmed).toBe(false);
    expect(
      equipmentLocation({ hvac_equipment_location: "Garage", hvac_equipment_location_confirmed_at: "2026-12-29T00:00:00Z" }),
    ).toMatchObject({ location: "Garage", confirmed: true });
  });

  it("a minimum diameter is applied only once confirmed", () => {
    expect(confirmedMinimumDuctDiameterIn({ duct_minimum_diameter_in: 6 })).toBeNull();
    expect(
      confirmedMinimumDuctDiameterIn({ duct_minimum_diameter_in: 6, manual_d_design_confirmed_at: "2026-12-29T00:00:00Z" }),
    ).toBe(6);
  });
});

describe("Manual D minimum duct diameter", () => {
  const table: DuctSizingTableRow[] = [
    { frictionRate: 0.1, diameterIn: 4, cfm: 30, velocityFpm: 340 },
    { frictionRate: 0.1, diameterIn: 5, cfm: 55, velocityFpm: 400 },
    { frictionRate: 0.1, diameterIn: 6, cfm: 90, velocityFpm: 460 },
    { frictionRate: 0.1, diameterIn: 7, cfm: 140, velocityFpm: 520 },
  ];
  const runs: DuctRunInput[] = [
    { id: "b1", zoneId: "z1", runType: "branch", roomId: "r1", lengthFt: 10, fittingEquivalentLengthFt: 0, ductShape: "round", targetHeightIn: null },
  ];
  const cfm = new Map<string, number | null>([["r1", 25]]);

  it("existing projects (no confirmed minimum) size exactly as before", () => {
    const before = computeManualD(runs, cfm, 0.1, table);
    expect(computeManualD(runs, cfm, 0.1, table, null)).toEqual(before);
    expect(before[0].diameterIn).toBe(4);
  });

  it("a confirmed minimum raises a smaller round duct", () => {
    const out = computeManualD(runs, cfm, 0.1, table, 6);
    expect(out[0].diameterIn).toBe(6);
    expect(out[0].velocityFpm).toBeLessThan(computeManualD(runs, cfm, 0.1, table)[0].velocityFpm);
  });

  it("a duct already at or above the minimum is unchanged", () => {
    const big = new Map<string, number | null>([["r1", 120]]);
    expect(computeManualD(runs, big, 0.1, table, 6)).toEqual(computeManualD(runs, big, 0.1, table));
  });
});

function gateInput(project: Partial<PipelineInput["project"]>): PipelineInput {
  return {
    project: {
      id: "p1",
      project_type: "residential",
      climate_confirmed: true,
      building_front_faces: "N",
      hvac_system_configuration: "single_system",
      finalized_at: null,
      ...project,
    },
    climateZone: null,
    rooms: [],
    zones: [],
    drawings: [],
    fieldResolutions: [],
    ductRuns: [],
    exhaustSources: [],
    zoneEquipment: [],
    manualJ: null,
    makeupAirRequired: false,
    latestSnapshotVersion: null,
  };
}

describe("the gates move to Manual D and Equipment", () => {
  it("Manual D blocks until the duct spec and minimum are confirmed", () => {
    const g = manualDExitGate(gateInput({}), new Set());
    expect(g.blockers.join(" ")).toMatch(/duct insulation spec and minimum duct diameter have not been confirmed/);
    const ok = manualDExitGate(gateInput({ manual_d_design_confirmed_at: "2026-12-29T00:00:00Z" }), new Set());
    expect(ok.blockers.join(" ")).not.toMatch(/duct insulation spec/);
  });

  it("Equipment blocks until the equipment location is confirmed", () => {
    const g = equipmentExitGate(gateInput({}));
    expect(g.blockers.join(" ")).toMatch(/HVAC equipment location has not been confirmed/);
    const ok = equipmentExitGate(
      gateInput({ hvac_equipment_location: "Attic", hvac_equipment_location_confirmed_at: "2026-12-29T00:00:00Z" }),
    );
    expect(ok.blockers.join(" ")).not.toMatch(/equipment location/);
  });

  it("Field Review is not blocked by the three flagged design choices", () => {
    const i = gateInput({});
    i.drawings = [{ ...drawing(oldExtraction()), floor_plan_page_number: 1 }];
    expect(computePipelineState(i).stages.field_review.exitGateMet).toBe(true);
  });

  it("an already-Finalized existing project is not sent back", () => {
    const i = gateInput({ finalized_at: "2026-12-01T00:00:00Z" });
    expect(manualDExitGate(i, new Set()).blockers.join(" ")).not.toMatch(/duct insulation spec/);
    expect(equipmentExitGate(i).blockers.join(" ")).not.toMatch(/equipment location/);
  });

  it("an existing project without the new columns reads as not confirmed, without error", () => {
    const i = gateInput({});
    expect(() => computePipelineState(i)).not.toThrow();
    expect(manualDDesign(i.project).confirmed).toBe(false);
  });
});
