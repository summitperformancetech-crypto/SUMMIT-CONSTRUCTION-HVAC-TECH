// The Summit residential pipeline - single source of truth.
//
// This module is the executable form of /SUMMIT-BUILD-SEQUENCE.md. The doc
// and this file must not drift: every stage below has an entry gate ("what
// must be true to unlock it" = every prior stage's exit gate) and an exit
// gate ("what must be true to leave it / unlock the next"). Exactly one
// function - `computePipelineState` - decides stage status, and every
// consumer (the stepper nav, each stage component's disabled state, the
// header badge, /api/reports/*, the Finalize route, lib/reportGate.ts)
// reads from it. No component computes its own readiness.
//
// It is pure: input is a plain data bundle (see PipelineInput), no Supabase
// client, no I/O. `buildPipelineInput` (lib/pipelineInput.ts) assembles the
// bundle server-side; tests drive `computePipelineState` directly.

import { isCardinalCompass, type Compass8 } from "./constants/compass";
import { unappliedFloorAreas } from "./roomArea";
import { floorsCheckFor, unappliedWalls, type WallColumns } from "./roomWalls";
import { countUnresolvedFields, latestResolutions, resolutionKey, type FieldResolution } from "./fieldResolutions";
import { checkDataCompleteness } from "./dataCompleteness";
import {
  listOutstandingProposals,
  proposalKey,
  proposalResolved,
  PROPOSAL_NAMES,
  type OutstandingProposal,
} from "./aiProposals";
import type { DrawingExtraction } from "./drawingExtraction";
import type { ManualJResult } from "./manualJ";
import { projectDuctSetting } from "./ductSystem";
import { equipmentLocation, manualDDesign, type EquipmentLocationRow, type ManualDDesignRow } from "./designChoices";

export const PIPELINE_STAGES = [
  "project",
  "climate",
  "drawings",
  "orientation",
  "takeoff",
  "field_review",
  "rooms_envelope",
  "zones",
  "manual_j",
  "duct_pins",
  "manual_d",
  "equipment",
  "ventilation",
  "finalize",
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const PIPELINE_STAGE_LABEL: Record<PipelineStage, string> = {
  project: "Project",
  climate: "Climate",
  drawings: "Drawings",
  orientation: "Orientation",
  takeoff: "Takeoff",
  field_review: "Field Review",
  rooms_envelope: "Rooms & Envelope",
  zones: "Zones",
  manual_j: "Manual J",
  duct_pins: "Duct Routing Pins",
  manual_d: "Manual D",
  equipment: "Equipment (Manual S)",
  ventilation: "Ventilation & Dehumidification",
  finalize: "Review & Finalize",
};

export type StageStatus = "locked" | "available" | "in_progress" | "complete";

export type StageState = {
  stage: PipelineStage;
  status: StageStatus;
  // Human-readable and specific ("Kitchen has no floor area"), ordered
  // most-actionable first. Empty when the stage's exit gate is met.
  blockers: string[];
  entryGateMet: boolean;
  exitGateMet: boolean;
};

export type PipelineState = {
  stages: Record<PipelineStage, StageState>;
  // First stage whose exit gate is not yet met. "finalize" when every
  // prior stage is complete (the project is ready to Finalize, or already
  // Finalized).
  currentStage: PipelineStage;
  canFinalize: boolean;
  finalized: boolean;
  outstandingProposals: number;
  outstandingProposalList: OutstandingProposal[];
};

// ---------------------------------------------------------------------------
// PipelineInput - the plain bundle. Deliberately its own minimal row types
// (not the heavy component/report types) so this stays a pure lib.
// ---------------------------------------------------------------------------

export type PipelineProjectInput = {
  id: string;
  project_type: string;
  climate_confirmed: boolean;
  building_front_faces: Compass8 | null;
  hvac_system_configuration: string;
  finalized_at: string | null;
  // Project-level supply duct setting (Rooms & Envelope, stage 7). Optional
  // so older callers/tests that don't supply them still type-check; absent
  // means "not confirmed".
  supply_duct_location?: string | null;
  supply_duct_insulation_r_value?: number | null;
  supply_duct_confirmed_at?: string | null;
  attic_construction_type?: string | null;
} & ManualDDesignRow & EquipmentLocationRow;

export type PipelineClimateInput = {
  winter_design_temp_f: number | null;
  summer_design_temp_f: number | null;
  summer_coincident_wetbulb_f: number | null;
} | null;

export type PipelineRoomInput = {
  id: string;
  name: string;
  is_conditioned: boolean;
  floor_area_sqft: number | null;
  net_area_sqft?: number | null;
  zone_id: string | null;
  position_x_norm: number | null;
  position_y_norm: number | null;
  wall_north_len_ft: number | null;
  wall_south_len_ft: number | null;
  wall_east_len_ft: number | null;
  wall_west_len_ft: number | null;
  window_north_area_sqft: number | null;
  window_south_area_sqft: number | null;
  window_east_area_sqft: number | null;
  window_west_area_sqft: number | null;
  ceiling_exposed?: boolean;
  ceiling_height_ft?: number | null;
} & Partial<WallColumns>;

export type PipelineZoneInput = {
  id: string;
  name: string;
  selected_equipment_id: string | null;
  // 'ai_proposed' | 'human_confirmed' | 'human_override' | null
  equipment_selection_source: string | null;
  ahu_position_x_norm: number | null;
  ahu_position_y_norm: number | null;
  return_position_x_norm: number | null;
  return_position_y_norm: number | null;
  condenser_position_x_norm: number | null;
  condenser_position_y_norm: number | null;
};

export type PipelineDrawingInput = {
  id: string;
  extraction_status: string;
  extracted_data: DrawingExtraction | null;
  floor_plan_page_number: number | null;
};

export type PipelineDuctRunInput = {
  id: string;
  run_type: string;
  room_id: string | null;
  zone_id: string | null;
  cfm: number | null;
};

export type PipelineExhaustSourceInput = {
  id: string;
  review_status: string;
};

export type PipelineZoneEquipmentInput = {
  zoneId: string;
  selectedEquipment: {
    equipmentId: string;
    manufacturer: string | null;
    modelNumber: string | null;
    ratedCfm: number | null;
    coolingCapacityAtDesignBtuh: number | null;
  } | null;
};

export type PipelineInput = {
  project: PipelineProjectInput;
  climateZone: PipelineClimateInput;
  rooms: PipelineRoomInput[];
  zones: PipelineZoneInput[];
  drawings: PipelineDrawingInput[];
  fieldResolutions: FieldResolution[];
  ductRuns: PipelineDuctRunInput[];
  exhaustSources: PipelineExhaustSourceInput[];
  zoneEquipment: PipelineZoneEquipmentInput[];
  manualJ: ManualJResult | null;
  // True when the project's real exhaust load crosses the residential
  // makeup-air trigger (lib/makeupAir.ts) - drives whether the ventilation
  // stage must also show a makeup-air draft to review.
  makeupAirRequired: boolean;
  latestSnapshotVersion: number | null;
};

// ---------------------------------------------------------------------------
// Per-stage exit gates. Each is a small named predicate over PipelineInput
// so tests can target it directly. `rk` is the resolved-key Set (built once
// in computePipelineState).
// ---------------------------------------------------------------------------

type GateResult = { met: boolean; blockers: string[]; progressed: boolean };

const CFM_COMPATIBILITY_TOLERANCE = 0.15;

function conditionedRooms(i: PipelineInput): PipelineRoomInput[] {
  return i.rooms.filter((r) => r.is_conditioned);
}

function zonesWithConditionedRooms(i: PipelineInput): PipelineZoneInput[] {
  return i.zones.filter((z) => i.rooms.some((r) => r.zone_id === z.id && r.is_conditioned));
}

export function projectExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [];
  if (!i.project?.id) blockers.push("Project has not been created.");
  else if (i.project.project_type !== "residential")
    blockers.push("The guided pipeline currently supports residential projects only.");
  return { met: blockers.length === 0, blockers, progressed: !!i.project?.id };
}

export function climateExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [];
  if (!i.project.climate_confirmed) blockers.push("Climate data has not been confirmed.");
  const cz = i.climateZone;
  if (!cz || cz.winter_design_temp_f == null || cz.summer_design_temp_f == null)
    blockers.push("No NOAA/ASHRAE winter and summer design temperatures resolved for this address yet.");
  if (cz && cz.summer_coincident_wetbulb_f == null)
    blockers.push("Summer coincident wet-bulb design temperature is missing for this location (Manual S needs it).");
  return { met: blockers.length === 0, blockers, progressed: i.project.climate_confirmed || i.climateZone != null };
}

export function orientationExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const blockers: string[] = [];
  const f = i.project.building_front_faces;
  if (!f) {
    blockers.push("Building front-facing compass direction has not been confirmed.");
  } else if (!isCardinalCompass(f)) {
    const ack = resolutionKey("projects", i.project.id, "orientation_intercardinal_ack");
    if (!rk.has(ack))
      blockers.push(
        `Front faces ${f} (intercardinal). Acknowledge that per-room compass wall data will be entered by hand for this building to proceed.`,
      );
  }
  return { met: blockers.length === 0, blockers, progressed: f != null };
}

export function drawingsExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [];
  if (i.drawings.length === 0) {
    blockers.push("No drawings uploaded.");
    return { met: false, blockers, progressed: false };
  }
  const notDone = i.drawings.filter((d) => d.extraction_status !== "completed");
  if (notDone.length > 0)
    blockers.push(`${notDone.length} drawing(s) are still extracting or have failed extraction.`);
  // Which page renders as "the floor plan" in the report (and defaults the
  // duct-pin canvas's sheet) isn't needed to populate rooms/envelope data -
  // every completed drawing gets applied regardless (see
  // lib/extractionApply.ts's orderDrawingsForApply). That choice only
  // matters for the report image itself, so it's required at Finalize
  // (finalizeExitGate below), not here - a project with several uploaded
  // sheets shouldn't be stuck on this pick before it can even see its
  // rooms.
  return { met: blockers.length === 0, blockers, progressed: true };
}

const WORD_TO_COMPASS: Record<string, Compass8> = {
  north: "N", n: "N",
  northeast: "NE", "north-east": "NE", ne: "NE",
  east: "E", e: "E",
  southeast: "SE", "south-east": "SE", se: "SE",
  south: "S", s: "S",
  southwest: "SW", "south-west": "SW", sw: "SW",
  west: "W", w: "W",
  northwest: "NW", "north-west": "NW", nw: "NW",
};

/** Pre-fills Stage 4 (Orientation) from a completed drawing's detected
 *  north arrow / site plan orientation note (e.g. "front elevation faces W").
 *  Returns null if no drawing detected true compass orientation. */
export function suggestedFrontFacesFromDrawings(
  drawings: Pick<PipelineDrawingInput, "extraction_status" | "extracted_data">[],
): { direction: Compass8; source: string } | null {
  for (const d of drawings) {
    if (d.extraction_status !== "completed" || !d.extracted_data?.orientation?.detected) continue;
    const desc = d.extracted_data.orientation.description;
    if (!desc) continue;
    const m = desc.match(
      /front(?:\s+(?:elevation|entry|door|facade|of\s+house))?\s+(?:faces|facing)\s+(north-?east|north-?west|south-?east|south-?west|north|south|east|west|ne|nw|se|sw|n|s|e|w)\b/i,
    );
    if (m) {
      const dir = WORD_TO_COMPASS[m[1].toLowerCase()];
      if (dir) return { direction: dir, source: desc };
    }
  }
  return null;
}

/** Stage 5 (Takeoff): runs right after Drawings and Orientation, auto-populating
 *  Rooms & Envelope and Zones from the traced floor-plan takeoff. */
export function takeoffExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [];
  const cond = conditionedRooms(i);
  if (cond.length === 0) {
    blockers.push("Takeoff has not populated conditioned rooms from the drawings yet.");
  }
  const unzoned = cond.filter((r) => !r.zone_id);
  if (cond.length > 0 && (i.zones.length === 0 || unzoned.length > 0)) {
    blockers.push(
      `Takeoff has not populated initial zones for ${unzoned.length || cond.length} conditioned room(s) yet.`,
    );
  }
  return { met: blockers.length === 0, blockers, progressed: i.rooms.length > 0 || i.zones.length > 0 };
}

export function fieldReviewExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const count = countUnresolvedFields(i.drawings, rk as Set<string>, i.project.id);
  return {
    met: count === 0,
    blockers:
      count > 0
        ? [`${count} AI-extracted field${count === 1 ? "" : "s"} still need${count === 1 ? "s" : ""} to be Accepted or Overridden.`]
        : [],
    progressed: true,
  };
}

/** The project supply duct setting counts as answered only once a person
 *  confirmed it (a pre-fill from the attic type is not an answer). */
export function projectDuctSettingConfirmed(p: PipelineProjectInput): boolean {
  return projectDuctSetting(p).confirmed;
}

export function roomsEnvelopeExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const blockers: string[] = [];
  const cond = conditionedRooms(i);
  if (cond.length === 0) blockers.push("No conditioned rooms have been created yet.");
  for (const w of checkDataCompleteness(i.rooms)) {
    blockers.push(w.roomName ? `${w.roomName}: ${w.reason}` : w.reason);
  }
  // Reading a drawing again does not update rooms that already exist until
  // someone applies it, so a settled size could sit unused.
  const latest = latestResolutions(i.fieldResolutions);
  for (const a of unappliedFloorAreas(i.drawings, i.rooms, (t, id, f) => latest.get(resolutionKey(t, id, f)))) {
    blockers.push(
      `${a.name}: the drawing now gives ${a.to.toFixed(0)} sf but the load still uses ${a.from == null ? "no size" : `${a.from.toFixed(0)} sf`}. Open the drawing under Drawings and click "Re-Apply / Update Form".`,
    );
  }
  for (const name of unappliedWalls(i.drawings, i.rooms, i.project.building_front_faces, (t, id, f) => latest.get(resolutionKey(t, id, f)))) {
    blockers.push(`${name}: the load does not use the latest outside walls and windows yet. Open the drawing under Drawings and click "Re-Apply / Update Form".`);
  }
  const wallsMeasured = i.drawings.some((d) => d.extracted_data?.rooms.some((r) => r.wall_check));
  // Wall area is length times height, so with no height the walls count as zero.
  for (const r of wallsMeasured ? cond : []) {
    const ft = (r.wall_north_len_ft ?? 0) + (r.wall_south_len_ft ?? 0) + (r.wall_east_len_ft ?? 0) + (r.wall_west_len_ft ?? 0);
    if (ft > 0 && r.ceiling_height_ft === null) blockers.push(`${r.name}: no ceiling height, so its outside walls count as zero. Edit the room and enter one.`);
  }
  // Every house has some ceiling under an attic or roof.
  if (cond.length > 0 && cond.every((r) => r.ceiling_exposed === false) && i.drawings.some((d) => floorsCheckFor(d.id, i.drawings))) {
    blockers.push("No room is marked as having an attic or roof above it, so the ceiling load is zero. Edit the rooms on the top floor and turn on the exposed ceiling.");
  }
  const proposalPending = !proposalResolved(rk, proposalKey(i.project.id, PROPOSAL_NAMES.rooms));
  if (proposalPending) blockers.push("The AI-proposed room set has not been Accepted or Overridden.");
  // Duct location and insulation are confirmed once here, for the whole
  // project, before Manual J (stage 9) uses them for duct gains/losses.
  // A project that is already Finalized is left alone.
  if (!projectDuctSettingConfirmed(i.project) && i.project.finalized_at == null) {
    blockers.push('The supply duct location and insulation have not been confirmed. Answer "Where do the supply ducts run?" at the top of Rooms & Envelope and press Confirm.');
  }
  return {
    met: blockers.length === 0,
    blockers,
    progressed: cond.length > 0,
  };
}

export function zonesExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const blockers: string[] = [];
  const cond = conditionedRooms(i);
  if (i.zones.length === 0) blockers.push("No zones have been defined.");
  const zoneIds = new Set(i.zones.map((z) => z.id));
  const unzoned = cond.filter((r) => !r.zone_id || !zoneIds.has(r.zone_id));
  if (unzoned.length > 0)
    blockers.push(
      `${unzoned.length} conditioned room(s) are not assigned to a zone: ${unzoned.map((r) => r.name).join(", ")}.`,
    );
  const proposalPending = !proposalResolved(rk, proposalKey(i.project.id, PROPOSAL_NAMES.zoning));
  if (cond.length > 0 && proposalPending)
    blockers.push("The AI-proposed zoning has not been Accepted or Overridden.");
  return { met: blockers.length === 0, blockers, progressed: i.zones.length > 0 };
}

export function manualJExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [];
  if (!i.manualJ) {
    blockers.push("Manual J has not produced a result yet (needs confirmed climate and at least one room).");
    return { met: false, blockers, progressed: false };
  }
  for (const z of zonesWithConditionedRooms(i)) {
    const zl = i.manualJ.zones.find((zz) => zz.zoneId === z.id);
    if (!zl || zl.coolingTotalBtuh <= 0)
      blockers.push(`${z.name}: Manual J cooling load is computing as zero - check this zone's room inputs.`);
  }
  return { met: blockers.length === 0, blockers, progressed: true };
}

export function ductPinsExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const blockers: string[] = [];
  const pinRooms = conditionedRooms(i).filter((r) => r.zone_id != null && (r.floor_area_sqft ?? 0) > 0);
  if (pinRooms.length === 0) {
    blockers.push("No conditioned rooms with a zone and a floor area to place duct-routing pins for.");
    return { met: false, blockers, progressed: false };
  }
  let placed = 0;
  for (const r of pinRooms) {
    const hasPos = r.position_x_norm != null && r.position_y_norm != null;
    const resolved = rk.has(resolutionKey("rooms", r.id, "position"));
    if (hasPos || resolved) placed += 1;
    else blockers.push(`${r.name}: duct-routing pin not confirmed.`);
  }
  const zonesInUse = i.zones.filter((z) => pinRooms.some((r) => r.zone_id === z.id));
  for (const z of zonesInUse) {
    if (z.ahu_position_x_norm == null && !rk.has(resolutionKey("zones", z.id, "ahu_position")))
      blockers.push(`${z.name}: AHU pin not confirmed.`);
    if (z.return_position_x_norm == null && !rk.has(resolutionKey("zones", z.id, "return_position")))
      blockers.push(`${z.name}: return-air pin not confirmed.`);
    if (z.condenser_position_x_norm == null && !rk.has(resolutionKey("zones", z.id, "condenser_position")))
      blockers.push(`${z.name}: condenser pin not confirmed.`);
  }
  return { met: blockers.length === 0, blockers, progressed: placed > 0 };
}

export function manualDExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const blockers: string[] = [];
  const cond = conditionedRooms(i);
  const branchByRoom = new Map(
    i.ductRuns.filter((r) => r.run_type === "branch" && r.room_id).map((r) => [r.room_id as string, r]),
  );
  const missing = cond.filter((r) => !branchByRoom.has(r.id));
  if (cond.length > 0 && missing.length > 0)
    blockers.push(
      `${missing.length} conditioned room(s) have no branch duct run: ${missing.map((r) => r.name).join(", ")}.`,
    );

  const cfmById = new Map(i.ductRuns.map((r) => [r.id, r.cfm ?? 0]));
  const branchCfmForZone = (zoneId: string) =>
    i.ductRuns
      .filter((r) => r.run_type === "branch" && r.zone_id === zoneId)
      .reduce((sum, r) => sum + (cfmById.get(r.id) ?? 0), 0);

  const zwr = zonesWithConditionedRooms(i);
  if (i.project.hvac_system_configuration === "single_system_zoned") {
    const groups = new Map<string, { ratedCfm: number; names: string[]; total: number }>();
    for (const z of zwr) {
      const sel = i.zoneEquipment.find((e) => e.zoneId === z.id)?.selectedEquipment;
      if (!sel?.equipmentId || sel.ratedCfm == null) continue;
      const g = groups.get(sel.equipmentId) ?? { ratedCfm: sel.ratedCfm, names: [], total: 0 };
      g.names.push(z.name);
      g.total += branchCfmForZone(z.id);
      groups.set(sel.equipmentId, g);
    }
    for (const g of groups.values()) {
      if (Math.abs(g.total - g.ratedCfm) / g.ratedCfm > CFM_COMPATIBILITY_TOLERANCE)
        blockers.push(
          `${g.names.join(" + ")}: combined branch duct CFM (${Math.round(g.total)}) differs from the shared unit's rated airflow (${g.ratedCfm}) by more than ${Math.round(CFM_COMPATIBILITY_TOLERANCE * 100)}%.`,
        );
    }
  } else {
    for (const z of zwr) {
      const rated = i.zoneEquipment.find((e) => e.zoneId === z.id)?.selectedEquipment?.ratedCfm;
      if (rated == null) continue;
      const total = branchCfmForZone(z.id);
      if (Math.abs(total - rated) / rated > CFM_COMPATIBILITY_TOLERANCE)
        blockers.push(
          `${z.name}: total branch duct CFM (${Math.round(total)}) differs from its selected equipment's rated airflow (${rated}) by more than ${Math.round(CFM_COMPATIBILITY_TOLERANCE * 100)}%.`,
        );
    }
  }

  const proposalPending = !proposalResolved(rk, proposalKey(i.project.id, PROPOSAL_NAMES.ductDesign));
  if (cond.length > 0 && proposalPending)
    blockers.push("The Manual D duct-design proposal has not been Accepted or Overridden.");
  // Duct insulation spec and minimum duct diameter are design choices
  // confirmed here, not Field Review items. Already-Finalized projects
  // are left alone.
  if (i.project.finalized_at == null && !manualDDesign(i.project).confirmed) {
    blockers.push('The duct insulation spec and minimum duct diameter have not been confirmed. Check "Duct insulation spec and minimum duct size" at the top of Manual D and press Confirm.');
  }
  return {
    met: blockers.length === 0,
    blockers,
    progressed: branchByRoom.size > 0,
  };
}

export function equipmentExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [];
  const zwr = zonesWithConditionedRooms(i);
  let confirmed = 0;
  for (const z of zwr) {
    const sel = i.zoneEquipment.find((e) => e.zoneId === z.id)?.selectedEquipment ?? null;
    if (!sel) {
      blockers.push(`${z.name}: no equipment selected (Manual S).`);
      continue;
    }
    if (!sel.manufacturer || !sel.modelNumber || sel.coolingCapacityAtDesignBtuh == null) {
      blockers.push(
        `${z.name}: selected equipment is missing make/model, or has no interpolated capacity at this project's design conditions.`,
      );
    }
    if (z.equipment_selection_source == null || z.equipment_selection_source === "ai_proposed") {
      blockers.push(`${z.name}: the AI equipment pick has not been confirmed or overridden.`);
    } else {
      confirmed += 1;
    }
  }
  // Equipment location is a design choice confirmed here, not a Field
  // Review item. Already-Finalized projects are left alone.
  if (i.project.finalized_at == null && !equipmentLocation(i.project).confirmed) {
    blockers.push('The HVAC equipment location has not been confirmed. Check "Where is the HVAC equipment located?" at the top of Equipment and press Confirm.');
  }
  return { met: blockers.length === 0, blockers, progressed: confirmed > 0 };
}

export function ventilationExitGate(i: PipelineInput, rk: ReadonlySet<string>): GateResult {
  const blockers: string[] = [];
  const pending = i.exhaustSources.filter((s) => s.review_status === "pending_review");
  if (pending.length > 0)
    blockers.push(`${pending.length} draft exhaust source(s) are still pending review.`);
  const proposalPending = !proposalResolved(rk, proposalKey(i.project.id, PROPOSAL_NAMES.ventilation));
  if (conditionedRooms(i).length > 0 && proposalPending)
    blockers.push(
      i.makeupAirRequired
        ? "Ventilation, makeup-air, and dehumidification drafts have not been reviewed (Accept or Override)."
        : "Ventilation and dehumidification review has not been confirmed (Accept or Override).",
    );
  return { met: blockers.length === 0, blockers, progressed: true };
}

// Moved here from drawingsExitGate (stage 4) - which page renders as "the
// floor plan" in the report only matters for the report itself, never for
// populating rooms/envelope data (every completed drawing gets applied
// regardless of this pick - see lib/extractionApply.ts's
// orderDrawingsForApply). Requiring it as early as stage 4 blocked a
// project with several uploaded sheets from even seeing its rooms.
//
// A standalone function (not inlined into finalizeExitGate) because it has
// to be checked in two places that can't share one GateResult: it's part
// of finalizeExitGate's own blockers (so stage 13 shows it, and
// app/api/projects/[id]/finalize's collectBlockers surfaces it), but it
// also has to be folded directly into computePipelineState's canFinalize
// below - finalizeExitGate's own exitGateMet can't gate canFinalize (see
// that computation's comment: it excludes the "finalize" stage entirely to
// avoid the circularity of finalized_at gating whether you're allowed to
// finalize). This is the one real precondition Finalize has that isn't
// finalized_at/latestSnapshotVersion (which are outcomes of finalizing, not
// preconditions for it), so it needs to reach canFinalize independently.
export function floorPlanPageBlockers(i: PipelineInput): string[] {
  const floorPlans = i.drawings.filter((d) => d.floor_plan_page_number != null);
  if (floorPlans.length === 0) return ["No drawing has been marked as the floor-plan page."];
  if (floorPlans.length > 1)
    return ["More than one drawing is marked as the floor-plan page - exactly one is required."];
  return [];
}

export function finalizeExitGate(i: PipelineInput): GateResult {
  const blockers: string[] = [...floorPlanPageBlockers(i)];
  if (i.project.finalized_at == null) blockers.push("The project has not been Finalized.");
  if (i.latestSnapshotVersion == null) blockers.push("No calculation snapshot has been frozen.");
  return { met: blockers.length === 0, blockers, progressed: i.project.finalized_at != null };
}

const STAGE_GATES: Record<
  PipelineStage,
  (i: PipelineInput, rk: ReadonlySet<string>) => GateResult
> = {
  project: (i) => projectExitGate(i),
  climate: (i) => climateExitGate(i),
  drawings: (i) => drawingsExitGate(i),
  orientation: (i, rk) => orientationExitGate(i, rk),
  takeoff: (i) => takeoffExitGate(i),
  field_review: (i, rk) => fieldReviewExitGate(i, rk),
  rooms_envelope: (i, rk) => roomsEnvelopeExitGate(i, rk),
  zones: (i, rk) => zonesExitGate(i, rk),
  manual_j: (i) => manualJExitGate(i),
  duct_pins: (i, rk) => ductPinsExitGate(i, rk),
  manual_d: (i, rk) => manualDExitGate(i, rk),
  equipment: (i) => equipmentExitGate(i),
  ventilation: (i, rk) => ventilationExitGate(i, rk),
  finalize: (i) => finalizeExitGate(i),
};

// ---------------------------------------------------------------------------
// The one function.
// ---------------------------------------------------------------------------

export function computePipelineState(input: PipelineInput): PipelineState {
  const resolvedKeys = new Set(
    input.fieldResolutions.map((r) => resolutionKey(r.table_name, r.record_id, r.field_name)),
  );

  const stages = {} as Record<PipelineStage, StageState>;
  let priorExitMet = true;
  let currentStage: PipelineStage = "finalize";
  let currentFound = false;

  for (const stage of PIPELINE_STAGES) {
    const gate = STAGE_GATES[stage](input, resolvedKeys);
    const entryGateMet = priorExitMet;

    let status: StageStatus;
    if (!entryGateMet) status = "locked";
    else if (gate.met) status = "complete";
    else status = gate.progressed ? "in_progress" : "available";

    stages[stage] = {
      stage,
      status,
      blockers: entryGateMet ? gate.blockers : ["Finish the previous stage first."],
      entryGateMet,
      exitGateMet: gate.met,
    };

    if (entryGateMet && !gate.met && !currentFound) {
      currentStage = stage;
      currentFound = true;
    }
    priorExitMet = priorExitMet && gate.met;
  }

  const outstandingProposalList = listOutstandingProposals({
    project: { id: input.project.id },
    rooms: input.rooms,
    zones: input.zones,
    drawings: input.drawings,
    resolvedKeys,
  });

  const nonFinalize = PIPELINE_STAGES.filter((s) => s !== "finalize");
  const allPriorComplete = nonFinalize.every((s) => stages[s].exitGateMet);
  const canFinalize =
    allPriorComplete && outstandingProposalList.length === 0 && floorPlanPageBlockers(input).length === 0;

  return {
    stages,
    currentStage: currentFound ? currentStage : "finalize",
    canFinalize,
    finalized: input.project.finalized_at != null,
    outstandingProposals: outstandingProposalList.length,
    outstandingProposalList,
  };
}
