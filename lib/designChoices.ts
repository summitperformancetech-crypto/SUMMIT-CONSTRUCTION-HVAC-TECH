// Design choices the drawings never give, moved out of Field Review
// (pipeline stage 6) to the stage that actually uses them:
//
// - Duct insulation spec and minimum duct diameter -> Manual D (stage 11)
// - HVAC equipment location -> Equipment / Manual S (stage 12)
//
// Same pattern as the project supply duct setting (lib/ductSystem.ts):
// one card per stage, pre-filled, answered only when a person presses
// Confirm. Stored on projects (migration
// 20261229020000_add_manual_d_and_equipment_design_choices.sql).
//
// Pure: no Supabase client, no I/O.

import { projectDuctSetting, type ProjectDuctSettingRow } from "./ductSystem";
import type { DrawingExtraction } from "./drawingExtraction";

export type DesignChoiceDrawingLike = {
  extraction_status: string;
  extracted_data: Pick<DrawingExtraction, "building_envelope"> | null;
};

export type ManualDDesignRow = ProjectDuctSettingRow & {
  duct_insulation_spec?: string | null;
  duct_minimum_diameter_in?: number | null;
  manual_d_design_confirmed_at?: string | null;
};

export type EquipmentLocationRow = {
  hvac_equipment_location?: string | null;
  hvac_equipment_location_confirmed_at?: string | null;
  attic_construction_type?: string | null;
};

/** What the drawings did say, if anything (a mechanical plan note). */
export type DrawingDesignHints = {
  ductInsulationSpec: string | null;
  ductMinimumDiameterIn: number | null;
  hvacEquipmentLocation: string | null;
};

export function drawingDesignHints(drawings: readonly DesignChoiceDrawingLike[]): DrawingDesignHints {
  const hints: DrawingDesignHints = { ductInsulationSpec: null, ductMinimumDiameterIn: null, hvacEquipmentLocation: null };
  for (const d of drawings) {
    if (d.extraction_status !== "completed" || !d.extracted_data?.building_envelope) continue;
    const env = d.extracted_data.building_envelope;
    const spec = env.duct_insulation_spec?.value;
    if (hints.ductInsulationSpec == null && typeof spec === "string" && spec.trim() !== "") hints.ductInsulationSpec = spec.trim();
    const min = env.duct_minimum_diameter_in?.value;
    if (hints.ductMinimumDiameterIn == null && typeof min === "number" && Number.isFinite(min) && min > 0) hints.ductMinimumDiameterIn = min;
    const loc = env.hvac_equipment_location?.value;
    if (hints.hvacEquipmentLocation == null && typeof loc === "string" && loc.trim() !== "") hints.hvacEquipmentLocation = loc.trim();
  }
  return hints;
}

export type ManualDDesign = {
  ductInsulationSpec: string;
  /** null = no project minimum (ducts sized by Manual D alone). */
  ductMinimumDiameterIn: number | null;
  confirmed: boolean;
  confirmedAt: string | null;
  specSource: "saved" | "drawing" | "supply_duct_setting";
  minimumSource: "saved" | "drawing" | "none";
};

export function manualDDesign(
  p: ManualDDesignRow | null | undefined,
  hints?: Partial<DrawingDesignHints> | null,
): ManualDDesign {
  const savedSpec = p?.duct_insulation_spec?.trim() || null;
  const drawingSpec = hints?.ductInsulationSpec?.trim() || null;
  const ductSetting = projectDuctSetting(p);
  const spec = savedSpec ?? drawingSpec ?? `R-${ductSetting.rValue} duct insulation`;
  const savedMin = p?.duct_minimum_diameter_in ?? null;
  const drawingMin = hints?.ductMinimumDiameterIn ?? null;
  const confirmedAt = p?.manual_d_design_confirmed_at ?? null;
  return {
    ductInsulationSpec: spec,
    ductMinimumDiameterIn: savedMin ?? drawingMin,
    confirmed: confirmedAt != null,
    confirmedAt,
    specSource: savedSpec ? "saved" : drawingSpec ? "drawing" : "supply_duct_setting",
    minimumSource: savedMin != null ? "saved" : drawingMin != null ? "drawing" : "none",
  };
}

/** Minimum diameter Manual D sizing enforces: only once confirmed. */
export function confirmedMinimumDuctDiameterIn(
  p: ManualDDesignRow | null | undefined,
  hints?: Partial<DrawingDesignHints> | null,
): number | null {
  const d = manualDDesign(p, hints);
  return d.confirmed ? d.ductMinimumDiameterIn : null;
}

export const EQUIPMENT_LOCATION_OPTIONS = [
  "Attic",
  "Garage",
  "Mechanical closet",
  "Crawlspace",
  "Basement",
  "Conditioned space",
  "Exterior / outdoor pad",
] as const;

export type EquipmentLocation = {
  location: string;
  confirmed: boolean;
  confirmedAt: string | null;
  source: "saved" | "drawing" | "attic_type" | "default";
};

export function prefillEquipmentLocation(atticConstructionType: string | null | undefined): string {
  // Vented or sealed attic -> air handler in the attic (the common Texas
  // layout). No attic type read -> same default.
  void atticConstructionType;
  return "Attic";
}

export function equipmentLocation(
  p: EquipmentLocationRow | null | undefined,
  hints?: Partial<DrawingDesignHints> | null,
): EquipmentLocation {
  const saved = p?.hvac_equipment_location?.trim() || null;
  const drawing = hints?.hvacEquipmentLocation?.trim() || null;
  const confirmedAt = p?.hvac_equipment_location_confirmed_at ?? null;
  const location = saved ?? drawing ?? prefillEquipmentLocation(p?.attic_construction_type);
  return {
    location,
    confirmed: confirmedAt != null && saved != null,
    confirmedAt,
    source: saved ? "saved" : drawing ? "drawing" : p?.attic_construction_type ? "attic_type" : "default",
  };
}
