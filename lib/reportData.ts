// Server-only data aggregation for report generation (Phase 7). Pulls
// together everything both report templates need from a single project -
// Manual J/N load results, Manual D duct schedule, Manual S equipment
// evaluation, and the field-resolution audit trail - by calling the same
// pure calc-engine functions the UI already uses, not duplicating any
// calculation logic.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeManualJ,
  type AtticConstructionType,
  type ManualJEnvelope,
  type ManualJResult,
  type ManualJZone,
  type RoomTypeDefault,
} from "./manualJ";
import type { RoomRow } from "@/components/manual-j-workflow";
import {
  computeManualD,
  computeRequiredCfmForRooms,
  checkDuctInsulationCompliance,
  checkEspVsEquipmentCapacity,
  type DuctSizingResult,
  type DuctSizingTableRow,
  type DuctInsulationComplianceResult,
  type BlowerPerformancePoint,
  type EspCapacityCheckResult,
} from "./manualD";
import { buildCodeMinimumsByLocation } from "./constants/ductLocations";
import type { DuctRunRow } from "@/components/duct-design-section";
import {
  evaluateEquipment,
  rankEquipment,
  type EquipmentCatalogEntry,
  type EquipmentEvaluation,
  type PerformancePoint,
} from "./manualS";
import { computeInstallPackage, type InstallPackage, type ElectricalSpec, type LinesetSpec, type HeatKitOption, type FilterSpec } from "./installPackage";
import {
  computeCommercialBlockLoad,
  type CommercialOccupancyDefault,
  type CommercialZoneInput,
  type CommercialBlockLoadResult,
} from "./manualN";
import {
  computeIndustrialBuildingLoad,
  type IndustrialZoneLoadResult,
  type ProcessLoad,
} from "./manualIndustrial";
import { latestResolutions, type FieldResolution } from "./fieldResolutions";
import { applyEffectiveDucts, type ProjectDuctSettingRow } from "./ductSystem";
import {
  confirmedMinimumDuctDiameterIn,
  drawingDesignHints,
  equipmentLocation,
  manualDDesign,
  type EquipmentLocationRow,
  type ManualDDesignRow,
} from "./designChoices";
import type { DrawingExtraction } from "./drawingExtraction";
import { resolveCounty, resolveLatLong } from "./countyLookup";
import { assessAed, type AedZoneInput, type AedZoneResult } from "./aedAssessment";
import type { CompassDirection } from "./solarIrradiance";
import {
  DIFFUSER_PATTERN_TAG_CODES,
  DUCT_TERMINATION_TYPE_TAGS,
  deriveDuctRoutingModeBasis,
  type DuctDiffuserRow,
  type AhuInstallationDetailRow,
  type DuctTerminationRow,
  type DuctRoutingModeBasis,
  type RoutedDuctSegment,
} from "./ductRouting";
import { mapGraphRoomIdsToRealRoomIds, type CorridorGraph } from "./ductCorridorGraph";
import { analyzeTrunkTopology, type TrunkTopologyAnalysis } from "./ductTrunkTopology";
import { evaluateMakeupAirBalance, type ExhaustSource, type MakeupAirBalanceResult, type MakeupAirUnitSpec } from "./makeupAir";

export type ReportProject = {
  id: string;
  name: string;
  project_type: string;
  address_line1: string;
  address_line2: string | null;
  city: string;
  state: string;
  zip: string;
  // Needed by lib/reportGate.ts's duct/equipment CFM-compatibility check -
  // a "single_system_zoned" project shares one physical unit across
  // multiple zones (see components/system-configuration-section.tsx), so
  // that check has to validate the zones' SUMMED branch CFM against the
  // shared unit once, not each zone's own CFM against the whole unit.
  hvac_system_configuration: "independent_per_zone" | "single_system_zoned";
};

export type ReportClimateZone = {
  county: string;
  iecc_zone: string;
  winter_design_temp_f: number;
  summer_design_temp_f: number;
  summer_coincident_wetbulb_f: number;
};

type ZoneDbRow = ManualJZone & {
  selected_equipment_id: string | null;
  // Permit-Submittable Manual D Package, Section 5 - a zone's real
  // selected air handler, independent of its selected outdoor unit
  // (one air handler model commonly matches a range of outdoor
  // tonnages per the manufacturer's own match-up tables).
  selected_air_handler_equipment_id: string | null;
  equipment_selection_notes: string | null;
  ahu_position_x_norm: number | null;
  ahu_position_y_norm: number | null;
  ahu_position_source_drawing_id: string | null;
  ahu_position_source_page_number: number | null;
  // Return-air plenum position - a real, independently-placed pin, same
  // tech-confirmed workflow as the AHU pin above, never assumed to be
  // co-located with it (see components/duct-routing-canvas.tsx).
  return_position_x_norm: number | null;
  return_position_y_norm: number | null;
  return_position_source_drawing_id: string | null;
  return_position_source_page_number: number | null;
  // Outdoor unit/condenser position - real, independently-placed pin.
  // Consumed by lib/reportImages.ts to compute a real refrigerant
  // line-set length for the Recommended Install Package generator once
  // it has real page dimensions to calibrate against.
  condenser_position_x_norm: number | null;
  condenser_position_y_norm: number | null;
  condenser_position_source_drawing_id: string | null;
  condenser_position_source_page_number: number | null;
  // Real, human-digitized corridor topology (lib/ductCorridorGraph.ts) -
  // the routing source of truth for this zone when present, consumed by
  // lib/reportImages.ts's attachFrozenImages once it has real page
  // dimensions to calibrate against.
  corridor_graph: CorridorGraph | null;
};

// Duct-routing report illustration (auto Manual D run-length feature) -
// built purely from already-resolved pin positions and already-computed
// duct sizing, no new geometry computed here. imageDataUri is always
// null out of getReportData itself (rendering the actual page image
// needs Puppeteer - see lib/reportImages.ts's attachFrozenImages, called
// only at snapshot-creation time, never from this cheap aggregation
// function, which lib/reportGate.ts's status-check route also calls on
// every page load).
export type DuctRoutingIllustrationPin = {
  kind: "room" | "ahu" | "return" | "condenser";
  label: string;
  xNorm: number;
  yNorm: number;
  zoneId: string;
  zoneName: string;
  // Only set for kind==="ahu" - the zone's real trunk duct_runs row,
  // sized via the same computeManualD/sizeDuctRun path as every branch
  // (see lib/manualD.ts's sizeDuctRun - a plenum/trunk sized by the
  // zone's combined CFM). Rendered as a short labeled stub off the AHU
  // icon (real ACCA sizing, not a fabricated shared-backbone path) -
  // see lib/reportHtmlV2.ts's renderDuctRoutingPage for why a true
  // trunk-and-branch geometry isn't drawn: this app currently computes
  // home-run (radial AHU-to-register) routing, not a shared trunk path,
  // and drawing one anyway would misrepresent the real sizing basis.
  trunkDiameterIn?: number | null;
  trunkCfm?: number | null;
  // Real per-diffuser pattern type tag ("4W", "SW", etc.) from a
  // duct_diffusers row when a technician has entered one - see
  // lib/ductRouting.ts's getDiffuserSymbolSpec. Undefined (not "1W")
  // when this room/pin has no diffuser record yet, so renderers fall
  // back to the pre-existing one-way default rather than this field
  // asserting a pattern nobody specified.
  patternTagCode?: string;
};
export type DuctRoutingIllustrationRoute = {
  roomId: string;
  roomName: string;
  fromXNorm: number;
  fromYNorm: number;
  toXNorm: number;
  toYNorm: number;
  lengthFt: number | null;
  diameterIn: number | null;
  cfm: number | null;
  zoneId: string;
  zoneName: string;
  patternTagCode?: string;
};
export type DuctRoutingSheetIllustration = {
  drawingId: string;
  pageNumber: number;
  imageDataUri: string | null;
  pins: DuctRoutingIllustrationPin[];
  routes: DuctRoutingIllustrationRoute[];
  // Real orthogonal, room-avoiding routed duct segments (see
  // lib/ductPathGeometry.ts/lib/ductRouting.ts's computeSheetDuctRouting)
  // - null until lib/reportImages.ts's attachFrozenImages fills it in at
  // snapshot-creation time, the same "needs a real rendered page, so
  // deferred past this cheap aggregation pass" reason imageDataUri is
  // null here too (see that field's own comment above).
  routedSegments: RoutedDuctSegment[] | null;
  // Real non-diffuser terminations (exhaust fan/dryer vent/ODA intake/
  // condensate discharge) placed on this same sheet - only ones with a
  // real position matching this drawing+page appear; a termination
  // logged without a position simply doesn't plot yet (see
  // DuctTerminationRow's own comment).
  terminations: DuctRoutingIllustrationTermination[];
  // Permit-Submittable Manual D Package, Section 4 rendering follow-up -
  // real tapered-reducer markers (lib/ductTrunkTopology.ts), computed
  // only for a zone with a real corridor_graph on this sheet. Always []
  // out of buildDuctRoutingIllustrations itself - filled in at snapshot
  // time by lib/reportImages.ts, same deferred-until-a-real-page-exists
  // reasoning as routedSegments above.
  reducers: DuctRoutingIllustrationReducer[];
  // Real room ids whose take-off position fails a Section 4 spacing rule
  // on this sheet (lib/ductTrunkTopology.ts's checkTakeoffSpacing) - used
  // to flag the corresponding register symbol. Same deferred-to-snapshot-
  // time reasoning as reducers above.
  takeoffViolationRoomIds: string[];
};
export type DuctRoutingIllustrationTermination = {
  terminationType: DuctTerminationRow["termination_type"];
  tag: string;
  label: string;
  xNorm: number;
  yNorm: number;
};
export type DuctRoutingIllustrationReducer = {
  xNorm: number;
  yNorm: number;
  // Real summed CFM of every take-off downstream of this reduction
  // point, from each real branch's own already-computed required CFM -
  // not a fabricated size step.
  downstreamCfm: number;
  zoneId: string;
  zoneName: string;
};

export function buildDuctRoutingIllustrations(
  rooms: RoomRow[],
  zones: ZoneDbRow[],
  ductRuns: DuctRunRow[],
  ductSchedule: DuctSizingResult[],
  // CFM only needs a room's real sensible cooling load + supply air temp
  // (computeRequiredCfmForRooms) - it does NOT need available static
  // pressure the way duct diameter/friction sizing does. Passed in
  // separately so the illustration can still show a real CFM figure even
  // on a project where static pressure (and therefore ductSchedule
  // itself) isn't set yet - see the caller for why these two are computed
  // independently.
  requiredCfmByRoom: Map<string, number | null>,
  // Real, project-entered physical diffusers (duct_diffusers table).
  // Empty on every pre-existing project (Schneider included) until a
  // technician enters real hardware - the room-pin/one-way-default
  // behavior below is unchanged for those, by construction.
  ductDiffusers: DuctDiffuserRow[] = [],
  // Real, project-entered terminations (duct_terminations table). Empty
  // on every pre-existing project until a technician logs one.
  ductTerminations: DuctTerminationRow[] = [],
): DuctRoutingSheetIllustration[] {
  const bySheet = new Map<string, DuctRoutingSheetIllustration>();
  const sizedByRunId = new Map(ductSchedule.map((r) => [r.runId, r]));
  const diffusersByRoom = new Map<string, DuctDiffuserRow[]>();
  for (const d of ductDiffusers) {
    if (!d.room_id) continue;
    const list = diffusersByRoom.get(d.room_id) ?? [];
    list.push(d);
    diffusersByRoom.set(d.room_id, list);
  }

  for (const zone of zones) {
    if (
      zone.ahu_position_x_norm == null ||
      zone.ahu_position_y_norm == null ||
      !zone.ahu_position_source_drawing_id ||
      zone.ahu_position_source_page_number == null
    ) {
      continue;
    }
    const zoneRooms = rooms.filter(
      (r) =>
        r.zone_id === zone.id &&
        r.position_x_norm != null &&
        r.position_y_norm != null &&
        r.position_source_drawing_id === zone.ahu_position_source_drawing_id &&
        r.position_source_page_number === zone.ahu_position_source_page_number,
    );
    if (zoneRooms.length === 0) continue;

    const sheetKey = `${zone.ahu_position_source_drawing_id}:${zone.ahu_position_source_page_number}`;
    let sheet = bySheet.get(sheetKey);
    if (!sheet) {
      sheet = {
        drawingId: zone.ahu_position_source_drawing_id,
        pageNumber: zone.ahu_position_source_page_number,
        imageDataUri: null,
        pins: [],
        routes: [],
        routedSegments: null,
        terminations: ductTerminations
          .filter(
            (t) =>
              t.position_x_norm != null &&
              t.position_y_norm != null &&
              t.position_source_drawing_id === zone.ahu_position_source_drawing_id &&
              t.position_source_page_number === zone.ahu_position_source_page_number,
          )
          .map((t) => ({
            terminationType: t.termination_type,
            tag: DUCT_TERMINATION_TYPE_TAGS[t.termination_type],
            label: `${DUCT_TERMINATION_TYPE_TAGS[t.termination_type]}${t.duct_size ? ` — ${t.duct_size}` : ""}`,
            xNorm: t.position_x_norm!,
            yNorm: t.position_y_norm!,
          })),
        reducers: [],
        takeoffViolationRoomIds: [],
      };
      bySheet.set(sheetKey, sheet);
      const trunkRun = ductRuns.find((r) => r.run_type === "trunk" && r.zone_id === zone.id);
      const trunkSized = trunkRun ? sizedByRunId.get(trunkRun.id) : undefined;
      const trunkCfmFallback = zoneRooms.reduce((sum, r) => sum + (requiredCfmByRoom.get(r.id) ?? 0), 0);
      sheet.pins.push({
        kind: "ahu",
        label: `${zone.name} (AHU)`,
        xNorm: zone.ahu_position_x_norm,
        yNorm: zone.ahu_position_y_norm,
        trunkDiameterIn: trunkSized?.diameterIn ?? null,
        trunkCfm: trunkSized?.cfm ?? (trunkCfmFallback > 0 ? trunkCfmFallback : null),
        zoneId: zone.id,
        zoneName: zone.name,
      });
      // Return-air plenum - a real, independently-placed pin (see the
      // migration's own comment), only drawn when it's actually resolved
      // on this same sheet as the AHU. Never assumed co-located.
      if (
        zone.return_position_x_norm != null &&
        zone.return_position_y_norm != null &&
        zone.return_position_source_drawing_id === zone.ahu_position_source_drawing_id &&
        zone.return_position_source_page_number === zone.ahu_position_source_page_number
      ) {
        sheet.pins.push({
          kind: "return",
          label: `${zone.name} (Return)`,
          xNorm: zone.return_position_x_norm,
          yNorm: zone.return_position_y_norm,
          zoneId: zone.id,
          zoneName: zone.name,
        });
      }
      // Outdoor unit/condenser position - a real, independently-placed
      // pin, same real-only-when-resolved-on-this-sheet treatment as the
      // return-air pin above. Consumed by lib/reportImages.ts to compute
      // a real refrigerant line-set length once page dimensions exist.
      if (
        zone.condenser_position_x_norm != null &&
        zone.condenser_position_y_norm != null &&
        zone.condenser_position_source_drawing_id === zone.ahu_position_source_drawing_id &&
        zone.condenser_position_source_page_number === zone.ahu_position_source_page_number
      ) {
        sheet.pins.push({
          kind: "condenser",
          label: `${zone.name} (Condenser)`,
          xNorm: zone.condenser_position_x_norm,
          yNorm: zone.condenser_position_y_norm,
          zoneId: zone.id,
          zoneName: zone.name,
        });
      }
    }

    for (const room of zoneRooms) {
      // The room the AHU pin itself sits in (e.g. a utility closet or
      // attic) doesn't get its own register pin/route - it would render
      // exactly on top of the AHU icon (a real, confirmed rendering bug
      // caught via an actual screenshot, not just reasoned about) and a
      // zero-length "run" isn't a real branch to begin with.
      if (room.position_x_norm === zone.ahu_position_x_norm && room.position_y_norm === zone.ahu_position_y_norm) {
        continue;
      }
      if (room.position_x_norm === zone.return_position_x_norm && room.position_y_norm === zone.return_position_y_norm) {
        continue;
      }
      // Real diffusers entered for this room (duct_diffusers), if any -
      // supply first (the room's "main" pin/route below keeps its
      // existing single-branch shape, now carrying the real pattern
      // type instead of an assumed one-way), any additional supply or
      // return diffusers render as extra pins with their own home-run
      // route back to the AHU (same disclosed home-run-not-shared-trunk
      // limitation this diagram already has - see the AHU pin's own
      // trunkDiameterIn/trunkCfm comment above).
      const roomDiffusers = diffusersByRoom.get(room.id) ?? [];
      const supplyDiffusers = roomDiffusers.filter((d) => d.airflow_direction === "supply");
      const extraDiffusers = roomDiffusers.filter((d) => d !== supplyDiffusers[0]);
      const primarySupply = supplyDiffusers[0];
      const primaryTagCode = primarySupply ? DIFFUSER_PATTERN_TAG_CODES[primarySupply.pattern_type] : undefined;
      // Only draw the room's default synthetic supply pin/route when
      // there's no explicit diffuser data superseding it - a room whose
      // only real duct_diffusers row is a return grille (no supply
      // entered) shouldn't also get a fabricated generic supply symbol
      // alongside it.
      const drawDefaultSupplyPin = roomDiffusers.length === 0 || primarySupply != null;

      if (drawDefaultSupplyPin) {
        sheet.pins.push({
          kind: "room",
          label: room.name,
          xNorm: room.position_x_norm!,
          yNorm: room.position_y_norm!,
          zoneId: zone.id,
          zoneName: zone.name,
          patternTagCode: primaryTagCode,
        });
        const run = ductRuns.find((r) => r.run_type === "branch" && r.room_id === room.id);
        const sized = run ? sizedByRunId.get(run.id) : undefined;
        sheet.routes.push({
          roomId: room.id,
          roomName: room.name,
          fromXNorm: zone.ahu_position_x_norm,
          fromYNorm: zone.ahu_position_y_norm,
          toXNorm: room.position_x_norm!,
          toYNorm: room.position_y_norm!,
          lengthFt: run?.length_ft ?? null,
          diameterIn: primarySupply?.round_diameter_in ?? sized?.diameterIn ?? null,
          cfm: primarySupply?.cfm ?? sized?.cfm ?? requiredCfmByRoom.get(room.id) ?? null,
          zoneId: zone.id,
          zoneName: zone.name,
          patternTagCode: primaryTagCode,
        });
      }

      for (const extra of extraDiffusers) {
        const tagCode = DIFFUSER_PATTERN_TAG_CODES[extra.pattern_type];
        const xNorm = extra.position_x_norm ?? room.position_x_norm!;
        const yNorm = extra.position_y_norm ?? room.position_y_norm!;
        sheet.pins.push({
          kind: extra.airflow_direction === "return" ? "return" : "room",
          label: `${room.name} (${extra.pattern_type === "return_grille" ? "additional return" : "additional supply"})`,
          xNorm,
          yNorm,
          zoneId: zone.id,
          zoneName: zone.name,
          patternTagCode: tagCode,
        });
        if (extra.airflow_direction === "supply") {
          sheet.routes.push({
            roomId: room.id,
            roomName: room.name,
            fromXNorm: zone.ahu_position_x_norm,
            fromYNorm: zone.ahu_position_y_norm,
            toXNorm: xNorm,
            toYNorm: yNorm,
            lengthFt: null,
            diameterIn: extra.round_diameter_in,
            cfm: extra.cfm,
            zoneId: zone.id,
            zoneName: zone.name,
            patternTagCode: tagCode,
          });
        }
      }
    }
  }
  return [...bySheet.values()];
}

export type ZoneEquipmentSelection = {
  zoneId: string;
  equipmentEvaluations: EquipmentEvaluation[];
  selectedEquipment: EquipmentEvaluation | null;
  equipmentSelectionNotes: string | null;
};

export type ReportSignOff = {
  id: string;
  project_id: string;
  calculation_snapshot_version: number;
  reviewer_name: string;
  reviewer_license_number: string;
  reviewer_license_type: string | null;
  signed_at: string;
  superseded_at: string | null;
};

export type ReportData = {
  project: ReportProject;
  climateZone: ReportClimateZone | null;
  generatedAt: string;
  // Data Integrity Addendum, Section 1: null when this ReportData was just
  // freshly computed from live tables and hasn't been written to
  // calculation_snapshots yet (the normal state for every caller of
  // getReportData() itself, since snapshotting is the report route's job,
  // not this aggregation function's - see app/api/reports/route.ts). Once
  // a project has a snapshot, route.ts loads snapshot_data (this exact
  // shape, previously stored) and fills this field in before rendering,
  // so the templates can show "data frozen as of <date>, v<n>" instead of
  // silently implying every PDF reflects live data.
  snapshot: { version: number; createdAt: string; reason: string | null } | null;
  // Permit-Submittable Manual D Package, Section 7 - licensed reviewer
  // sign-off records (report_sign_offs table), non-superseded only.
  // Matched against `snapshot.version` at render time (see pageShell) -
  // a sign-off only means something against a specific frozen snapshot,
  // never against live/unsnapshotted data. Empty array (not a single
  // nullable field) since a project can have signed off multiple past
  // versions over its life - the renderer picks the one matching the
  // version actually being rendered.
  signOffs: ReportSignOff[];
  // Floor Plan report page (SUMMIT-REPORT-STANDARD.md Section 5.9) - the
  // rendered source drawing page, always null out of getReportData
  // itself (see DuctRoutingSheetIllustration's comment above for why
  // image rendering is deferred to snapshot-creation time, not done by
  // this cheap aggregation function).
  floorPlanImageDataUri: string | null;
  residential: {
    envelope: ManualJEnvelope;
    manualJ: ManualJResult;
    ductSchedule: DuctSizingResult[];
    /** Manual D design choices (stage 11) and the equipment location
     *  (stage 12), moved out of Field Review. confirmed is true only
     *  after a person pressed Confirm. */
    manualDDesign?: {
      ductInsulationSpec: string;
      ductMinimumDiameterIn: number | null;
      confirmed: boolean;
    };
    equipmentLocation?: { location: string; confirmed: boolean };
    ductRuns: DuctRunRow[];
    rooms: RoomRow[];
    zones: ZoneDbRow[];
    // SUMMIT-REPORT-STANDARD.md Section 5.3 - "one panel per AHU/zone", not
    // one selection for the whole project. One entry per real zone (the
    // DB row, not the synthetic "Unassigned" bucket manualJ.zones can also
    // contain - there's nowhere in the schema for an unassigned group of
    // rooms to have its own equipment selection). Each zone's evaluations
    // are computed against that zone's own load, not the whole house.
    zoneEquipment: ZoneEquipmentSelection[];
    // Data Integrity Addendum, Section 3 - one entry per branch run with a
    // resolvable room/location (see checkDuctInsulationCompliance in
    // lib/manualD.ts for why trunk runs are never included).
    ductInsulationCompliance: DuctInsulationComplianceResult[];
    // ACCA Manual J Adequate Exposure Diversification check (lib/aedAssessment.ts)
    // - one entry per manualJ.zones entry (including the synthetic
    // "Unassigned" bucket, same set computeManualJ already covers).
    // result.assessed is false whenever this zone's rooms have no real
    // per-direction window area yet - never a fabricated pass/fail.
    aed: AedZoneResult[];
    // Duct-routing pin illustration (auto Manual D run-length feature) -
    // see DuctRoutingSheetIllustration above. Empty when no zone has a
    // resolved AHU pin with at least one resolved room pin on the same
    // sheet.
    ductRoutingIllustration: DuctRoutingSheetIllustration[];
    // Real, project-entered AHU physical install detail (Manual D
    // Schematic Diagram Generator, Section 6) - one entry per zone that
    // has a row; a zone with none renders its report block as "not yet
    // specified" per field, never a fabricated default.
    ahuInstallationDetails: AhuInstallationDetailRow[];
    // Real, derived-not-asked routing basis per zone (attic/crawlspace/
    // basement/exposed-ceiling) - see deriveDuctRoutingModeBasis. Sourced
    // from this zone's own rooms' already-entered duct_location, falling
    // back to the project's foundation_type/attic_construction_type only
    // when no room has duct_location set yet - never a new question
    // asked of the technician.
    ductRoutingModeByZone: { zoneId: string; zoneName: string; basis: DuctRoutingModeBasis; source: string }[];
    // Real, project-entered diffuser/grille hardware (Permit-Submittable
    // Manual D Package, Section 6.5 - Register/Grille Schedule). Raw rows,
    // not the illustration-pin projection above - the schedule table
    // needs every diffuser regardless of whether it landed on a
    // resolved-position sheet.
    ductDiffusers: DuctDiffuserRow[];
    // Real per-zone duct terminations (exhaust fan/dryer vent/ODA/
    // condensate) - raw rows, same reasoning as ductDiffusers above.
    ductTerminations: DuctTerminationRow[];
    // Permit-Submittable Manual D Package, Section 5 - real ESP-vs-
    // equipment-capacity result per zone, null when that zone has no
    // selected air handler yet (never a fabricated pass).
    espCapacityCheckByZone: { zoneId: string; zoneName: string; result: EspCapacityCheckResult | null }[];
    // Permit-Submittable Manual D Package, Section 4 - real per-zone
    // Extended Plenum / Reducing Trunk topology analysis (see
    // lib/ductTrunkTopology.ts). determinable: false when the zone has
    // no real corridor_graph - never a guessed topology.
    trunkTopologyByZone: { zoneId: string; zoneName: string; analysis: TrunkTopologyAnalysis }[];
    // Real per-zone balancing-damper coverage - counts of real
    // technician-confirmed duct_runs.has_balancing_damper, never
    // inferred.
    balancingDamperCheckByZone: { zoneId: string; zoneName: string; totalBranches: number; branchesWithDamper: number }[];
    // Catalog Expansion + Recommended Install Package, Section 5 - the
    // real, per-zone bill of materials assembled from the equipment
    // catalog data (electrical/lineset/coil-matching/heat-kit/filter)
    // closed by that spec, plus this zone's own already-resolved Manual
    // D diffuser/termination data. See lib/installPackage.ts for the
    // real, disclosed field-by-field sourcing of each line item.
    installPackagesByZone: InstallPackage[];
  } | null;
  commercial: {
    blockLoad: CommercialBlockLoadResult | null;
    industrialLoad: IndustrialZoneLoadResult[] | null;
  } | null;
  fieldResolutions: FieldResolution[];
  // Makeup-air balance check (lib/makeupAir.ts) - whole-project, not
  // per-zone or per-project-type, since a building's real exhaust load
  // (kitchen hood, bath fans, dryer, industrial process exhaust) isn't
  // tied to one HVAC zone or scoped to residential vs. commercial. Real,
  // project-entered exhaust_sources rows drive it; never fabricated.
  makeupAir: MakeupAirBalanceResult;
};

const ROOM_COLUMNS =
  "id, project_id, name, level, floor_area_sqft, ceiling_height_ft, ceiling_exposed, floor_exposed, is_conditioned, is_bedroom, room_type, occupant_count, sensible_gain_override, latent_gain_override, duct_location, duct_insulation_r_value, duct_source, duct_confidence, zone_id, wall_north_len_ft, wall_south_len_ft, wall_east_len_ft, wall_west_len_ft, wall_front_len_ft, wall_rear_len_ft, wall_left_len_ft, wall_right_len_ft, wall_north_exposure_type, wall_south_exposure_type, wall_east_exposure_type, wall_west_exposure_type, window_north_area_sqft, window_south_area_sqft, window_east_area_sqft, window_west_area_sqft, window_front_area_sqft, window_rear_area_sqft, window_left_area_sqft, window_right_area_sqft, door_count, position_x_norm, position_y_norm, position_source_drawing_id, position_source_page_number, net_area_sqft";
const ZONE_COLUMNS =
  "id, project_id, name, ahu_label, created_at, selected_equipment_id, selected_air_handler_equipment_id, equipment_selection_notes, ahu_position_x_norm, ahu_position_y_norm, ahu_position_source_drawing_id, ahu_position_source_page_number, return_position_x_norm, return_position_y_norm, return_position_source_drawing_id, return_position_source_page_number, condenser_position_x_norm, condenser_position_y_norm, condenser_position_source_drawing_id, condenser_position_source_page_number, corridor_graph";
const DUCT_RUN_COLUMNS =
  "id, project_id, zone_id, run_type, room_id, length_ft, fitting_equivalent_length_ft, duct_shape, target_height_in, material, cfm, friction_rate, velocity_fpm, calculated_diameter_in, calculated_width_in, calculated_height_in, total_effective_length_ft, pressure_drop_iwc, has_balancing_damper";
const DUCT_DIFFUSER_COLUMNS =
  "id, project_id, zone_id, room_id, airflow_direction, pattern_type, duct_size, round_diameter_in, cfm, mounting_height_aff_in, manufacturer, model, description, position_x_norm, position_y_norm, position_source_drawing_id, position_source_page_number, source";
const AHU_INSTALLATION_DETAIL_COLUMNS =
  "id, project_id, zone_id, plenum_size, supply_takeoff_sizes, fresh_air_duct_size, oda_termination_id, refrigerant_vapor_line_in, refrigerant_liquid_line_in, condensate_routing_note, return_platform_construction, return_platform_insulation_r, filter_backed_return_specs, damper_types";
const DUCT_TERMINATION_COLUMNS =
  "id, project_id, zone_id, termination_type, duct_size, hood_manufacturer, hood_model, screen_or_backdraft_spec, position_x_norm, position_y_norm, position_source_drawing_id, position_source_page_number";
const COMMERCIAL_ZONE_COLUMNS =
  "id, project_id, name, ahu_label, occupancy_type, floor_area_sqft, ceiling_height_ft, occupant_density_per_1000sqft, lighting_load_w_per_sqft, equipment_load_w_per_sqft, exterior_wall_area_sqft, roof_area_sqft, wall_u_value, roof_u_value, window_area_sqft, window_u_value, window_shgc, cleanroom_class";
const EQUIPMENT_CATALOG_COLUMNS =
  "id, manufacturer, model_number, equipment_type, stage_type, nominal_cooling_capacity_btu, nominal_heating_capacity_btu, rated_cfm, source_document, direct_vent_capable";
const EQUIPMENT_PERFORMANCE_POINT_COLUMNS =
  "equipment_id, mode, outdoor_temp_f, indoor_entering_temp_f, indoor_entering_wetbulb_f, sensible_capacity_btu, total_capacity_btu, input_power_kw";
const PROCESS_LOAD_COLUMNS =
  "id, project_id, zone_id, load_type, description, sensible_btu_hr, latent_btu_hr, cfm, ach_required, source, notes";
const FIELD_RESOLUTION_COLUMNS =
  "id, project_id, table_name, record_id, field_name, ai_extracted_value, final_value, resolution_type, override_reason, resolved_by, resolved_at";
const EXHAUST_SOURCE_COLUMNS = "id, room_id, source_type, description, rated_cfm, review_status";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getReportData(supabase: SupabaseClient<any>, projectId: string): Promise<ReportData | null> {
  const { data: project } = await supabase
    .from("projects")
    .select(
      "id, org_id, name, project_type, address_line1, address_line2, city, state, zip, wall_insulation_r_value, ceiling_insulation_r_value, floor_insulation_r_value, window_u_value, window_shgc, door_u_value, ach50, indoor_design_temp_heating_f, indoor_design_temp_cooling_f, occupants, attic_construction_type, supply_duct_location, supply_duct_insulation_r_value, supply_duct_confirmed_at, foundation_type, available_static_pressure_iwc, supply_air_temp_f, hvac_system_configuration, blower_tesp_iwc, no_vented_attic_or_crawlspace, selected_makeup_air_equipment_id",
    )
    .eq("id", projectId)
    .maybeSingle();

  if (!project) return null;

  // County-scoped, not just state-scoped - a state-only match returns an
  // arbitrary county's design temps whenever a state has more than one
  // county row (e.g. Texas has 254). Mirrors the resolution used to show
  // climate data on the project page (app/dashboard/[id]/page.tsx) so the
  // report and the on-screen UI can never disagree.
  const resolvedCounty = await resolveCounty({
    addressLine1: project.address_line1,
    city: project.city,
    state: project.state,
    zip: project.zip,
  });

  // For AED (Manual J's solar-diversification check, lib/aedAssessment.ts)
  // - real geocoded coordinates for this specific address, not a
  // climate-zone centroid. Best-effort: a failed geocode just means AED
  // renders its existing "not assessed" state below, same honest
  // fallback resolveCounty already has.
  const resolvedLatLong = await resolveLatLong({
    addressLine1: project.address_line1,
    city: project.city,
    state: project.state,
    zip: project.zip,
  });

  let climateZoneQuery = supabase
    .from("climate_zone_reference")
    .select("county, iecc_zone, winter_design_temp_f, summer_design_temp_f, summer_coincident_wetbulb_f")
    .eq("state", project.state);

  // Only scope by county when we could actually resolve one - a resolved
  // county with no matching row should surface as "no data for this
  // county" rather than silently falling back to some other county's
  // design temps.
  if (resolvedCounty) {
    climateZoneQuery = climateZoneQuery.eq("county", resolvedCounty);
  }

  const { data: climateZoneRows } = await climateZoneQuery.limit(1).returns<ReportClimateZone[]>();
  const climateZone = climateZoneRows?.[0] ?? null;

  const { data: signOffRows } = await supabase
    .from("report_sign_offs")
    .select(
      "id, project_id, calculation_snapshot_version, reviewer_name, reviewer_license_number, reviewer_license_type, signed_at, superseded_at",
    )
    .eq("project_id", projectId)
    .is("superseded_at", null)
    .returns<ReportSignOff[]>();

  const { data: fieldResolutions } = await supabase
    .from("field_resolutions")
    .select(FIELD_RESOLUTION_COLUMNS)
    .eq("project_id", projectId)
    .returns<FieldResolution[]>();

  // Data Integrity Addendum, Section 3 - global reference data, not
  // project-scoped (same pattern as duct_sizing_tables/equipment_catalog
  // above).
  const { data: codeMinimumRows } = await supabase
    .from("duct_insulation_code_minimums")
    .select("duct_location, min_r_value")
    .returns<{ duct_location: string; min_r_value: number }[]>();
  const codeMinimumsByLocation = buildCodeMinimumsByLocation(codeMinimumRows ?? []);

  // Makeup-air balance (lib/makeupAir.ts) - whole-project, computed once
  // regardless of project_type. Real, project-entered exhaust sources
  // (kitchen hood, bath fans, dryer, industrial process exhaust) plus
  // the project's own selected makeup-air unit, if any.
  const { data: exhaustSourceRows } = await supabase
    .from("exhaust_sources")
    .select(EXHAUST_SOURCE_COLUMNS)
    .eq("project_id", projectId)
    .returns<
      { id: string; room_id: string | null; source_type: string; description: string | null; rated_cfm: number; review_status: string }[]
    >();
  // Only confirmed sources count toward the report's makeup-air check - a
  // pending_review row is a real, IRC-cited draft this app computed
  // automatically (lib/localExhaust.ts), but per the standing human-
  // review-gate rule it must not be treated as final until a tech
  // confirms it, even at report-generation time.
  const exhaustSources: ExhaustSource[] = (exhaustSourceRows ?? [])
    .filter((r) => r.review_status === "confirmed")
    .map((r) => ({
      id: r.id,
      roomId: r.room_id,
      sourceType: r.source_type as ExhaustSource["sourceType"],
      description: r.description,
      ratedCfm: r.rated_cfm,
    }));

  let selectedMakeupAirUnit: MakeupAirUnitSpec | null = null;
  if (project.selected_makeup_air_equipment_id) {
    const { data: makeupAirSpecRow } = await supabase
      .from("equipment_makeup_air_specs")
      .select("category, min_rated_cfm, max_rated_cfm")
      .eq("equipment_id", project.selected_makeup_air_equipment_id)
      .maybeSingle<{ category: string; min_rated_cfm: number | null; max_rated_cfm: number | null }>();
    if (makeupAirSpecRow) {
      selectedMakeupAirUnit = {
        category: makeupAirSpecRow.category as MakeupAirUnitSpec["category"],
        minRatedCfm: makeupAirSpecRow.min_rated_cfm,
        maxRatedCfm: makeupAirSpecRow.max_rated_cfm,
      };
    }
  }
  const makeupAir = evaluateMakeupAirBalance(exhaustSources, selectedMakeupAirUnit);

  let residential: ReportData["residential"] = null;
  let commercial: ReportData["commercial"] = null;

  if (project.project_type === "residential" && climateZone) {
    const [
      { data: rooms },
      { data: zones },
      { data: roomTypeDefaults },
      { data: ductRuns },
      { data: ductDiffusers },
      { data: ahuInstallationDetails },
      { data: ductTerminations },
    ] = await Promise.all([
        supabase
          .from("rooms")
          .select(ROOM_COLUMNS)
          .eq("project_id", projectId)
          .order("created_at", { ascending: true })
          .returns<RoomRow[]>(),
        supabase
          .from("zones")
          .select(ZONE_COLUMNS)
          .eq("project_id", projectId)
          .order("created_at", { ascending: true })
          .returns<ZoneDbRow[]>(),
        supabase
          .from("room_type_defaults")
          .select(
            "room_type, default_occupants, sensible_btu_per_person, latent_btu_per_person, appliance_sensible_btu",
          )
          .returns<RoomTypeDefault[]>(),
        supabase
          .from("duct_runs")
          .select(DUCT_RUN_COLUMNS)
          .eq("project_id", projectId)
          .order("created_at", { ascending: true })
          .returns<DuctRunRow[]>(),
        supabase
          .from("duct_diffusers")
          .select(DUCT_DIFFUSER_COLUMNS)
          .eq("project_id", projectId)
          .order("created_at", { ascending: true })
          .returns<DuctDiffuserRow[]>(),
        supabase
          .from("ahu_installation_detail")
          .select(AHU_INSTALLATION_DETAIL_COLUMNS)
          .eq("project_id", projectId)
          .returns<AhuInstallationDetailRow[]>(),
        supabase
          .from("duct_terminations")
          .select(DUCT_TERMINATION_COLUMNS)
          .eq("project_id", projectId)
          .returns<DuctTerminationRow[]>(),
      ]);

    const envelope: ManualJEnvelope = {
      wall_insulation_r_value: project.wall_insulation_r_value,
      ceiling_insulation_r_value: project.ceiling_insulation_r_value,
      floor_insulation_r_value: project.floor_insulation_r_value,
      window_u_value: project.window_u_value,
      window_shgc: project.window_shgc,
      door_u_value: project.door_u_value,
      ach50: project.ach50,
      indoor_design_temp_heating_f: project.indoor_design_temp_heating_f,
      indoor_design_temp_cooling_f: project.indoor_design_temp_cooling_f,
      occupants: project.occupants,
      attic_construction_type: project.attic_construction_type as AtticConstructionType,
    };

    // Each room's effective duct location / R-value: its own override if a
    // person set one, otherwise the project supply duct setting (Rooms &
    // Envelope). Unconditioned rooms get no ducts.
    const { data: ductDrawings } = await supabase
      .from("drawings")
      .select("id, extraction_status, extracted_data")
      .eq("project_id", projectId)
      .returns<{ id: string; extraction_status: string; extracted_data: DrawingExtraction | null }[]>();
    // Manual D / Equipment design choices, read separately so a database
    // without migration 20261229020000 still produces the report.
    const { data: designChoiceRow } = await supabase
      .from("projects")
      .select(
        "duct_insulation_spec, duct_minimum_diameter_in, manual_d_design_confirmed_at, hvac_equipment_location, hvac_equipment_location_confirmed_at",
      )
      .eq("id", projectId)
      .maybeSingle<ManualDDesignRow & EquipmentLocationRow>();

    const effectiveRooms = applyEffectiveDucts(
      rooms ?? [],
      project as ProjectDuctSettingRow,
      ductDrawings ?? [],
      fieldResolutions ?? [],
    );
    const designHints = drawingDesignHints(ductDrawings ?? []);
    const designRow = {
      ...(designChoiceRow ?? {}),
      supply_duct_location: (project as ProjectDuctSettingRow).supply_duct_location ?? null,
      supply_duct_insulation_r_value: (project as ProjectDuctSettingRow).supply_duct_insulation_r_value ?? null,
      supply_duct_confirmed_at: (project as ProjectDuctSettingRow).supply_duct_confirmed_at ?? null,
      attic_construction_type: project.attic_construction_type ?? null,
    };
    const manualDDesignChoice = manualDDesign(designRow, designHints);
    const equipmentLocationChoice = equipmentLocation(designRow, designHints);

    const manualJ = computeManualJ(
      effectiveRooms,
      envelope,
      climateZone.winter_design_temp_f,
      climateZone.summer_design_temp_f,
      roomTypeDefaults ?? [],
      zones ?? [],
      codeMinimumsByLocation,
    );

    // AED: aggregate each zone's real per-direction window area from its
    // rooms (mirrors manualJ.zones' own grouping exactly, including the
    // synthetic "Unassigned" zoneId=null bucket, so AED covers the same
    // set of zones the rest of the report does), then run the real
    // hourly solar assessment - only when a real address geocode
    // succeeded above. No coordinates resolved means no fabricated
    // result: every zone reports assessed:false via the same "no window
    // data" path assessAedZone already uses for that.
    const aedZoneInputs: AedZoneInput[] = manualJ.zones.map((zoneLoad) => {
      const zoneRoomsWindowTotals = (rooms ?? [])
        .filter((r) => (r.zone_id ?? null) === zoneLoad.zoneId)
        .reduce<Record<CompassDirection, number>>(
          (acc, r) => {
            acc.north += r.window_north_area_sqft ?? 0;
            acc.south += r.window_south_area_sqft ?? 0;
            acc.east += r.window_east_area_sqft ?? 0;
            acc.west += r.window_west_area_sqft ?? 0;
            return acc;
          },
          { north: 0, south: 0, east: 0, west: 0 },
        );
      return {
        zoneId: zoneLoad.zoneId ?? "unassigned",
        zoneName: zoneLoad.zoneName,
        windowAreaSqftByDirection: zoneRoomsWindowTotals,
      };
    });
    // A missing window_shgc means the real assessAedZone("no window data")
    // path never even runs - computeManualJ itself treats a null SHGC as
    // "assume zero solar gain" (see n() in that file) rather than a
    // guessed default, and AED follows the same convention rather than
    // inventing a plausible-looking 0.3 that isn't this project's real
    // glazing.
    const aed: AedZoneResult[] =
      resolvedLatLong && envelope.window_shgc != null
        ? assessAed(aedZoneInputs, resolvedLatLong.latitude, envelope.window_shgc)
        : aedZoneInputs.map((z) => ({
            zoneId: z.zoneId,
            zoneName: z.zoneName,
            assessed: false,
            passes: false,
            peakExcessPercent: 0,
            worstOrientation: null,
            peaksByDirection: {},
          }));

    let ductSchedule: DuctSizingResult[] = [];
    if (ductRuns && ductRuns.length > 0 && project.available_static_pressure_iwc != null) {
      const supplyAirTempF = project.supply_air_temp_f;
      const requiredCfmByRoom = computeRequiredCfmForRooms(
        manualJ.rooms,
        supplyAirTempF,
        project.indoor_design_temp_cooling_f,
      );
      const { data: ductSizingRows } = await supabase
        .from("duct_sizing_tables")
        .select("friction_rate, diameter_in, cfm, velocity_fpm")
        .eq("duct_type", "round")
        .returns<{ friction_rate: number; diameter_in: number; cfm: number; velocity_fpm: number }[]>();
      const ductSizingTable: DuctSizingTableRow[] = (ductSizingRows ?? []).map((r) => ({
        frictionRate: r.friction_rate,
        diameterIn: r.diameter_in,
        cfm: r.cfm,
        velocityFpm: r.velocity_fpm,
      }));
      const ductRunInputs = ductRuns.map((r) => ({
        id: r.id,
        zoneId: r.zone_id,
        runType: r.run_type,
        roomId: r.room_id,
        lengthFt: r.length_ft,
        fittingEquivalentLengthFt: r.fitting_equivalent_length_ft,
        ductShape: r.duct_shape,
        targetHeightIn: r.target_height_in,
      }));
      ductSchedule = computeManualD(
        ductRunInputs,
        requiredCfmByRoom,
        project.available_static_pressure_iwc,
        ductSizingTable,
        confirmedMinimumDuctDiameterIn(designRow, designHints),
      );
    }

    // SUMMIT-REPORT-STANDARD.md Section 5.3 - "one panel per AHU/zone."
    // Catalog/performance-point reference data is fetched once (global,
    // not zone-scoped), but evaluateEquipment runs once per real zone
    // against THAT zone's own cooling/heating totals from manualJ.zones
    // (matched by id) - not the whole-house total every zone used to be
    // evaluated against.
    const zoneEquipment: ZoneEquipmentSelection[] = [];
    if (climateZone.summer_coincident_wetbulb_f != null) {
      const [{ data: catalogRows }, { data: pointRows }] = await Promise.all([
        supabase.from("equipment_catalog").select(EQUIPMENT_CATALOG_COLUMNS).returns<
          {
            id: string;
            manufacturer: string;
            model_number: string;
            equipment_type: EquipmentCatalogEntry["equipmentType"];
            stage_type: EquipmentCatalogEntry["stageType"];
            nominal_cooling_capacity_btu: number | null;
            nominal_heating_capacity_btu: number | null;
            rated_cfm: number | null;
            source_document: string;
            direct_vent_capable: boolean | null;
          }[]
        >(),
        supabase.from("equipment_performance_points").select(EQUIPMENT_PERFORMANCE_POINT_COLUMNS).returns<
          {
            equipment_id: string;
            mode: "cooling" | "heating";
            outdoor_temp_f: number;
            indoor_entering_temp_f: number;
            indoor_entering_wetbulb_f: number | null;
            sensible_capacity_btu: number;
            total_capacity_btu: number;
            input_power_kw: number;
          }[]
        >(),
      ]);
      // air_handler rows are a real equipment_catalog entry type (Section
      // 5 ESP gate needs them selectable per zone), but they have no
      // independent cooling/heating capacity of their own - excluded here
      // so they never get ranked as if they were a candidate outdoor
      // unit. See selectedAirHandler/blower-performance handling below.
      const catalog: EquipmentCatalogEntry[] = (catalogRows ?? [])
        .filter((r) => r.equipment_type !== "air_handler" && r.equipment_type !== "coil")
        .map((r) => ({
        id: r.id,
        manufacturer: r.manufacturer,
        modelNumber: r.model_number,
        equipmentType: r.equipment_type,
        stageType: r.stage_type,
        nominalCoolingCapacityBtu: r.nominal_cooling_capacity_btu,
        nominalHeatingCapacityBtu: r.nominal_heating_capacity_btu,
        ratedCfm: r.rated_cfm,
        sourceDocument: r.source_document,
        directVentCapable: r.direct_vent_capable,
      }));
      const points: PerformancePoint[] = (pointRows ?? []).map((r) => ({
        equipmentId: r.equipment_id,
        mode: r.mode,
        outdoorTempF: r.outdoor_temp_f,
        indoorEnteringTempF: r.indoor_entering_temp_f,
        indoorEnteringWetbulbF: r.indoor_entering_wetbulb_f,
        sensibleCapacityBtu: r.sensible_capacity_btu,
        totalCapacityBtu: r.total_capacity_btu,
        inputPowerKw: r.input_power_kw,
      }));
      const pointsByEquipment = new Map<string, PerformancePoint[]>();
      for (const p of points) {
        if (!pointsByEquipment.has(p.equipmentId)) pointsByEquipment.set(p.equipmentId, []);
        pointsByEquipment.get(p.equipmentId)!.push(p);
      }
      if (project.hvac_system_configuration === "single_system_zoned") {
        // One shared system serves every real zone through dampers -
        // evaluate ONCE against their summed load (matches
        // ManualJWorkflow's equipmentPanels on the live UI - see that
        // useMemo's comment for the full reasoning) and give every zone
        // in the group the SAME evaluations/selected-equipment entry, so
        // each zone's report panel stays meaningful instead of showing a
        // false "doesn't fit" verdict for a zone that's undersized only
        // when judged alone.
        const realZoneRows = (zones ?? []).filter((zoneRow) => {
          const zoneLoad = manualJ.zones.find((z) => z.zoneId === zoneRow.id);
          return zoneLoad != null && zoneLoad.coolingTotalBtuh > 0;
        });
        if (realZoneRows.length > 0) {
          const combinedCoolingBtuh = realZoneRows.reduce(
            (sum, zoneRow) => sum + (manualJ.zones.find((z) => z.zoneId === zoneRow.id)?.coolingTotalBtuh ?? 0),
            0,
          );
          const combinedHeatingBtuh = realZoneRows.reduce(
            (sum, zoneRow) => sum + (manualJ.zones.find((z) => z.zoneId === zoneRow.id)?.heatingBtuh ?? 0),
            0,
          );
          const evals = catalog.map((equipment) =>
            evaluateEquipment(
              equipment,
              pointsByEquipment.get(equipment.id) ?? [],
              combinedCoolingBtuh,
              combinedHeatingBtuh,
              climateZone.summer_design_temp_f,
              climateZone.summer_coincident_wetbulb_f!,
              climateZone.winter_design_temp_f,
            ),
          );
          const evaluations = rankEquipment(evals);
          for (const zoneRow of realZoneRows) {
            zoneEquipment.push({
              zoneId: zoneRow.id,
              equipmentEvaluations: evaluations,
              selectedEquipment: evaluations.find((e) => e.equipment.id === zoneRow.selected_equipment_id) ?? null,
              equipmentSelectionNotes: zoneRow.equipment_selection_notes,
            });
          }
        }
      } else {
        for (const zoneRow of zones ?? []) {
          // Only real zones with rooms actually assigned get an equipment
          // panel - an empty zone has no load to size against (matches
          // computeManualJ's own "empty zone contributes nothing" guard).
          const zoneLoad = manualJ.zones.find((z) => z.zoneId === zoneRow.id);
          if (!zoneLoad) continue;
          const evals = catalog.map((equipment) =>
            evaluateEquipment(
              equipment,
              pointsByEquipment.get(equipment.id) ?? [],
              zoneLoad.coolingTotalBtuh,
              zoneLoad.heatingBtuh,
              climateZone.summer_design_temp_f,
              climateZone.summer_coincident_wetbulb_f!,
              climateZone.winter_design_temp_f,
            ),
          );
          const evaluations = rankEquipment(evals);
          zoneEquipment.push({
            zoneId: zoneRow.id,
            equipmentEvaluations: evaluations,
            selectedEquipment: evaluations.find((e) => e.equipment.id === zoneRow.selected_equipment_id) ?? null,
            equipmentSelectionNotes: zoneRow.equipment_selection_notes,
          });
        }
      }
    }

    const roomsById = new Map(
      effectiveRooms.map((r) => [
        r.id,
        { duct_location: r.duct_location, duct_insulation_r_value: r.duct_insulation_r_value },
      ]),
    );
    const ductInsulationCompliance = [
      ...checkDuctInsulationCompliance(
        (ductRuns ?? []).map((r) => ({
          id: r.id,
          zoneId: r.zone_id,
          runType: r.run_type,
          roomId: r.room_id,
          lengthFt: r.length_ft,
          fittingEquivalentLengthFt: r.fitting_equivalent_length_ft,
          ductShape: r.duct_shape,
          targetHeightIn: r.target_height_in,
        })),
        roomsById,
        codeMinimumsByLocation,
      ).values(),
    ];

    // CFM for the illustration - computed unconditionally (only needs
    // supply air temp, not available static pressure) so it can show a
    // real figure even before a project has static pressure set. See
    // buildDuctRoutingIllustrations' own comment for why this is kept
    // independent of ductSchedule above.
    const illustrationCfmByRoom = computeRequiredCfmForRooms(
      manualJ.rooms,
      project.supply_air_temp_f,
      project.indoor_design_temp_cooling_f,
    );

    // Permit-Submittable Manual D Package, Section 5 - ESP vs. equipment
    // capacity, per zone. Only fetches blower_performance rows for
    // equipment a zone has actually selected (usually 0-1 distinct air
    // handlers per project) - not the whole reference table.
    const selectedAirHandlerIds = [
      ...new Set((zones ?? []).map((z) => z.selected_air_handler_equipment_id).filter((id): id is string => id != null)),
    ];
    const { data: blowerPerformanceRows } =
      selectedAirHandlerIds.length > 0
        ? await supabase
            .from("equipment_blower_performance")
            .select("equipment_id, speed_tap, esp_iwc, cfm")
            .in("equipment_id", selectedAirHandlerIds)
            .returns<{ equipment_id: string; speed_tap: string; esp_iwc: number; cfm: number }[]>()
        : { data: [] as { equipment_id: string; speed_tap: string; esp_iwc: number; cfm: number }[] };
    const blowerPointsByEquipment = new Map<string, BlowerPerformancePoint[]>();
    for (const r of blowerPerformanceRows ?? []) {
      const point: BlowerPerformancePoint = { equipmentId: r.equipment_id, speedTap: r.speed_tap, espIwc: r.esp_iwc, cfm: r.cfm };
      if (!blowerPointsByEquipment.has(r.equipment_id)) blowerPointsByEquipment.set(r.equipment_id, []);
      blowerPointsByEquipment.get(r.equipment_id)!.push(point);
    }
    const espCapacityCheckByZone: { zoneId: string; zoneName: string; result: EspCapacityCheckResult | null }[] = (
      zones ?? []
    ).map((zone) => {
      if (!zone.selected_air_handler_equipment_id) {
        return { zoneId: zone.id, zoneName: zone.name, result: null };
      }
      const zoneCfm = (rooms ?? [])
        .filter((r) => r.zone_id === zone.id)
        .reduce((sum, r) => sum + (illustrationCfmByRoom.get(r.id) ?? 0), 0);
      const blowerPoints = blowerPointsByEquipment.get(zone.selected_air_handler_equipment_id) ?? [];
      return {
        zoneId: zone.id,
        zoneName: zone.name,
        result: checkEspVsEquipmentCapacity(zoneCfm, project.blower_tesp_iwc, blowerPoints),
      };
    });

    // Permit-Submittable Manual D Package, Section 4 - real Extended
    // Plenum / Reducing Trunk topology analysis per zone, from that
    // zone's own real, human-digitized corridor_graph when one exists.
    // Zones without one report determinable: false, not a guessed
    // topology - see lib/ductTrunkTopology.ts's own module comment.
    const sizedByRunIdForTopology = new Map(ductSchedule.map((r) => [r.runId, r]));
    const diameterInByRoomId = new Map<string, number | null>();
    for (const run of ductRuns ?? []) {
      if (run.run_type !== "branch" || !run.room_id) continue;
      diameterInByRoomId.set(run.room_id, sizedByRunIdForTopology.get(run.id)?.diameterIn ?? run.calculated_diameter_in ?? null);
    }
    const trunkTopologyByZone = (zones ?? []).map((zone) => {
      const roomIdMap = zone.corridor_graph
        ? mapGraphRoomIdsToRealRoomIds(
            zone.corridor_graph,
            (rooms ?? []).filter((r) => r.zone_id === zone.id).map((r) => ({ id: r.id, name: r.name })),
          )
        : new Map<string, string>();
      return {
        zoneId: zone.id,
        zoneName: zone.name,
        analysis: analyzeTrunkTopology(zone.corridor_graph, diameterInByRoomId, roomIdMap),
      };
    });
    const balancingDamperCheckByZone = (zones ?? []).map((zone) => {
      const branches = (ductRuns ?? []).filter((r) => r.run_type === "branch" && r.zone_id === zone.id);
      return {
        zoneId: zone.id,
        zoneName: zone.name,
        totalBranches: branches.length,
        branchesWithDamper: branches.filter((r) => r.has_balancing_damper).length,
      };
    });

    // Catalog Expansion + Recommended Install Package, Section 5 - real,
    // per-zone bill of materials. Fetches only the catalog/electrical/
    // lineset/coil-match/heat-kit/filter rows for equipment a zone has
    // actually selected (usually 0-2 distinct models per project), the
    // same "fetch only what's selected" pattern the blower-performance
    // fetch above already uses - not the whole reference tables.
    const installPackageEquipmentIds = [
      ...new Set(
        (zones ?? [])
          .flatMap((z) => [z.selected_equipment_id, z.selected_air_handler_equipment_id])
          .filter((id): id is string => id != null),
      ),
    ];
    const [
      { data: installPackageCatalogRows },
      { data: coilMatchRows },
      { data: electricalSpecRows },
      { data: linesetSpecRows },
      { data: heatKitRows },
      { data: filterSpecRows },
    ] =
      installPackageEquipmentIds.length > 0
        ? await Promise.all([
            supabase.from("equipment_catalog").select(EQUIPMENT_CATALOG_COLUMNS).in("id", installPackageEquipmentIds).returns<
              {
                id: string;
                manufacturer: string;
                model_number: string;
                equipment_type: EquipmentCatalogEntry["equipmentType"];
                stage_type: EquipmentCatalogEntry["stageType"];
                nominal_cooling_capacity_btu: number | null;
                nominal_heating_capacity_btu: number | null;
                rated_cfm: number | null;
                source_document: string;
                direct_vent_capable: boolean | null;
              }[]
            >(),
            supabase
              .from("equipment_coil_matching")
              .select("outdoor_unit_id, indoor_unit_id")
              .in("outdoor_unit_id", installPackageEquipmentIds)
              .returns<{ outdoor_unit_id: string; indoor_unit_id: string }[]>(),
            supabase
              .from("equipment_electrical_specs")
              .select("equipment_id, voltage_phase, min_circuit_ampacity, max_overcurrent_protection")
              .in("equipment_id", installPackageEquipmentIds)
              .returns<{ equipment_id: string; voltage_phase: string; min_circuit_ampacity: number; max_overcurrent_protection: number }[]>(),
            supabase
              .from("refrigerant_lineset_specs")
              .select("equipment_id, liquid_line_diameter_in, vapor_line_diameter_in, max_equivalent_length_ft, length_derate_notes")
              .in("equipment_id", installPackageEquipmentIds)
              .returns<{ equipment_id: string; liquid_line_diameter_in: number; vapor_line_diameter_in: number; max_equivalent_length_ft: number | null; length_derate_notes: string | null }[]>(),
            supabase
              .from("equipment_heat_kit_compatibility")
              .select("equipment_id, heat_kit_kw, heat_kit_model, minimum_airflow_cfm")
              .in("equipment_id", installPackageEquipmentIds)
              .returns<{ equipment_id: string; heat_kit_kw: number; heat_kit_model: string | null; minimum_airflow_cfm: number | null }[]>(),
            supabase
              .from("equipment_filter_specs")
              .select("equipment_id, filter_furnished, filter_type, filter_size, merv_rating_recommended")
              .in("equipment_id", installPackageEquipmentIds)
              .returns<{ equipment_id: string; filter_furnished: boolean; filter_type: string | null; filter_size: string | null; merv_rating_recommended: string | null }[]>(),
          ])
        : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }, { data: [] }, { data: [] }];

    const installPackageEquipmentById = new Map<string, EquipmentCatalogEntry>(
      (installPackageCatalogRows ?? []).map((r) => [
        r.id,
        {
          id: r.id,
          manufacturer: r.manufacturer,
          modelNumber: r.model_number,
          equipmentType: r.equipment_type,
          stageType: r.stage_type,
          nominalCoolingCapacityBtu: r.nominal_cooling_capacity_btu,
          nominalHeatingCapacityBtu: r.nominal_heating_capacity_btu,
          ratedCfm: r.rated_cfm,
          sourceDocument: r.source_document,
          directVentCapable: r.direct_vent_capable,
        },
      ]),
    );
    const coilMatchIndoorIdsByOutdoor = new Map<string, string[]>();
    for (const r of coilMatchRows ?? []) {
      if (!coilMatchIndoorIdsByOutdoor.has(r.outdoor_unit_id)) coilMatchIndoorIdsByOutdoor.set(r.outdoor_unit_id, []);
      coilMatchIndoorIdsByOutdoor.get(r.outdoor_unit_id)!.push(r.indoor_unit_id);
    }
    const electricalSpecByEquipmentId = new Map<string, ElectricalSpec>(
      (electricalSpecRows ?? []).map((r) => [
        r.equipment_id,
        { equipmentId: r.equipment_id, voltagePhase: r.voltage_phase, minCircuitAmpacity: r.min_circuit_ampacity, maxOvercurrentProtection: r.max_overcurrent_protection },
      ]),
    );
    const linesetSpecByEquipmentId = new Map<string, LinesetSpec>(
      (linesetSpecRows ?? []).map((r) => [
        r.equipment_id,
        { equipmentId: r.equipment_id, liquidLineDiameterIn: r.liquid_line_diameter_in, vaporLineDiameterIn: r.vapor_line_diameter_in, maxEquivalentLengthFt: r.max_equivalent_length_ft, lengthDerateNotes: r.length_derate_notes },
      ]),
    );
    const heatKitOptionsByEquipmentId = new Map<string, HeatKitOption[]>();
    for (const r of heatKitRows ?? []) {
      const option: HeatKitOption = { equipmentId: r.equipment_id, heatKitKw: r.heat_kit_kw, heatKitModel: r.heat_kit_model, minimumAirflowCfm: r.minimum_airflow_cfm };
      if (!heatKitOptionsByEquipmentId.has(r.equipment_id)) heatKitOptionsByEquipmentId.set(r.equipment_id, []);
      heatKitOptionsByEquipmentId.get(r.equipment_id)!.push(option);
    }
    const filterSpecByEquipmentId = new Map<string, FilterSpec>(
      (filterSpecRows ?? []).map((r) => [
        r.equipment_id,
        { equipmentId: r.equipment_id, filterFurnished: r.filter_furnished, filterType: r.filter_type, filterSize: r.filter_size, mervRatingRecommended: r.merv_rating_recommended },
      ]),
    );

    const { data: ductMaterialOrgDefaultRows } = await supabase
      .from("duct_material_org_defaults")
      .select("material_code, manufacturer, product_line")
      .eq("org_id", project.org_id)
      .returns<{ material_code: string; manufacturer: string; product_line: string | null }[]>();
    const ductMaterialDefaultByCode = new Map(
      (ductMaterialOrgDefaultRows ?? []).map((r) => [r.material_code, { manufacturer: r.manufacturer, productLine: r.product_line }]),
    );
    // duct_runs.material is the coarse 3-way category ('flex' |
    // 'sheet_metal' | 'fiberboard'); duct_material_org_defaults is keyed
    // by the finer-grained duct_material_specs tier codes. Real per-run
    // R-value/thickness isn't tracked, so each coarse category maps to
    // one representative real tier code - not a fabricated spec, just
    // which org-default row a given zone's actual duct_runs rows pull
    // from. Dominant category per zone = most total length_ft of that
    // material actually run in that zone.
    const materialCodeForCoarseCategory: Record<string, string> = {
      flex: "flex_r6",
      sheet_metal: "sheet_metal",
      fiberboard: "duct_board_1in",
    };

    const installPackagesByZone: InstallPackage[] = (zones ?? []).map((zone) => {
      const outdoorUnit = zone.selected_equipment_id ? (installPackageEquipmentById.get(zone.selected_equipment_id) ?? null) : null;
      const indoorUnit = zone.selected_air_handler_equipment_id
        ? (installPackageEquipmentById.get(zone.selected_air_handler_equipment_id) ?? null)
        : null;
      const zoneCfm = (rooms ?? [])
        .filter((r) => r.zone_id === zone.id)
        .reduce((sum, r) => sum + (illustrationCfmByRoom.get(r.id) ?? 0), 0);

      const zoneDuctRuns = (ductRuns ?? []).filter((r) => r.zone_id === zone.id);
      const lengthByCategory = new Map<string, number>();
      for (const run of zoneDuctRuns) {
        lengthByCategory.set(run.material, (lengthByCategory.get(run.material) ?? 0) + run.length_ft);
      }
      let dominantCategory: string | null = null;
      let dominantLength = 0;
      for (const [category, length] of lengthByCategory) {
        if (length > dominantLength) {
          dominantCategory = category;
          dominantLength = length;
        }
      }
      const ductMaterialDefault = dominantCategory
        ? (ductMaterialDefaultByCode.get(materialCodeForCoarseCategory[dominantCategory]) ?? null)
        : null;

      return computeInstallPackage({
        zoneId: zone.id,
        zoneName: zone.name,
        outdoorUnit,
        indoorUnit,
        coilMatchIndoorUnitIds: outdoorUnit ? (coilMatchIndoorIdsByOutdoor.get(outdoorUnit.id) ?? []) : [],
        electricalSpecByEquipmentId,
        linesetSpecByEquipmentId,
        heatKitOptionsForIndoorUnit: indoorUnit ? (heatKitOptionsByEquipmentId.get(indoorUnit.id) ?? []) : [],
        filterSpecByEquipmentId,
        supplementalHeatDeficitBtuh: zoneEquipment.find((z) => z.zoneId === zone.id)?.selectedEquipment?.supplementalHeatBtuh ?? null,
        requiredCfm: zoneCfm,
        // Real, disclosed limitation: the outdoor unit/condenser position
        // pin (zones.condenser_position_*) has no placement UI yet (see
        // this session's diagnostic report) - a real run length can't be
        // computed for any project today, only once that pin exists.
        lineSetLengthFt: null,
        diffusers: (ductDiffusers ?? []).filter((d) => d.zone_id === zone.id),
        ductMaterialDefault,
        terminations: (ductTerminations ?? []).filter((t) => t.zone_id === zone.id),
        combustionAirIsolated: project.no_vented_attic_or_crawlspace,
      });
    });

    residential = {
      envelope,
      manualJ,
      ductSchedule,
      manualDDesign: {
        ductInsulationSpec: manualDDesignChoice.ductInsulationSpec,
        ductMinimumDiameterIn: manualDDesignChoice.ductMinimumDiameterIn,
        confirmed: manualDDesignChoice.confirmed,
      },
      equipmentLocation: {
        location: equipmentLocationChoice.location,
        confirmed: equipmentLocationChoice.confirmed,
      },
      aed,
      ductRuns: ductRuns ?? [],
      rooms: effectiveRooms,
      zones: zones ?? [],
      zoneEquipment,
      ductInsulationCompliance,
      ductRoutingIllustration: buildDuctRoutingIllustrations(
        rooms ?? [],
        zones ?? [],
        ductRuns ?? [],
        ductSchedule,
        illustrationCfmByRoom,
        ductDiffusers ?? [],
        ductTerminations ?? [],
      ),
      ahuInstallationDetails: ahuInstallationDetails ?? [],
      ductRoutingModeByZone: (zones ?? []).map((zone) => {
        const zoneRoomDuctLocations = effectiveRooms
          .filter((r) => r.zone_id === zone.id)
          .map((r) => r.duct_location);
        const { basis, source } = deriveDuctRoutingModeBasis(
          zoneRoomDuctLocations,
          project.foundation_type,
          project.attic_construction_type,
        );
        return { zoneId: zone.id, zoneName: zone.name, basis, source };
      }),
      ductDiffusers: ductDiffusers ?? [],
      ductTerminations: ductTerminations ?? [],
      espCapacityCheckByZone,
      trunkTopologyByZone,
      balancingDamperCheckByZone,
      installPackagesByZone,
    };
  } else if (
    (project.project_type === "commercial" || project.project_type === "industrial") &&
    climateZone
  ) {
    const [{ data: commercialZoneRows }, { data: occupancyDefaultRows }, { data: processLoadRows }] =
      await Promise.all([
        supabase
          .from("zones")
          .select(COMMERCIAL_ZONE_COLUMNS)
          .eq("project_id", projectId)
          .order("created_at", { ascending: true })
          .returns<
            {
              id: string;
              project_id: string;
              name: string;
              ahu_label: string | null;
              occupancy_type: string | null;
              floor_area_sqft: number | null;
              ceiling_height_ft: number | null;
              occupant_density_per_1000sqft: number | null;
              lighting_load_w_per_sqft: number | null;
              equipment_load_w_per_sqft: number | null;
              exterior_wall_area_sqft: number | null;
              roof_area_sqft: number | null;
              wall_u_value: number | null;
              roof_u_value: number | null;
              window_area_sqft: number | null;
              window_u_value: number | null;
              window_shgc: number | null;
            }[]
          >(),
        supabase
          .from("commercial_occupancy_defaults")
          .select(
            "occupancy_type, default_occupant_density_per_1000sqft, default_ventilation_rp_cfm_per_person, default_ventilation_ra_cfm_per_sqft, default_lighting_w_per_sqft, default_equipment_w_per_sqft",
          )
          .returns<
            {
              occupancy_type: string;
              default_occupant_density_per_1000sqft: number | null;
              default_ventilation_rp_cfm_per_person: number | null;
              default_ventilation_ra_cfm_per_sqft: number;
              default_lighting_w_per_sqft: number;
              default_equipment_w_per_sqft: number;
            }[]
          >(),
        project.project_type === "industrial"
          ? supabase
              .from("process_loads")
              .select(PROCESS_LOAD_COLUMNS)
              .eq("project_id", projectId)
              .returns<
                {
                  id: string;
                  zone_id: string | null;
                  load_type: ProcessLoad["loadType"];
                  description: string;
                  sensible_btu_hr: number | null;
                  latent_btu_hr: number | null;
                  cfm: number | null;
                  ach_required: number | null;
                  source: ProcessLoad["source"];
                }[]
              >()
          : Promise.resolve({ data: [] }),
      ]);

    const occupancyDefaults: CommercialOccupancyDefault[] = (occupancyDefaultRows ?? []).map((r) => ({
      occupancyType: r.occupancy_type,
      defaultOccupantDensityPer1000Sqft: r.default_occupant_density_per_1000sqft,
      defaultVentilationRpCfmPerPerson: r.default_ventilation_rp_cfm_per_person,
      defaultVentilationRaCfmPerSqft: r.default_ventilation_ra_cfm_per_sqft,
      defaultLightingWPerSqft: r.default_lighting_w_per_sqft,
      defaultEquipmentWPerSqft: r.default_equipment_w_per_sqft,
    }));

    const zoneInputs: CommercialZoneInput[] = (commercialZoneRows ?? []).map((z) => ({
      id: z.id,
      name: z.name,
      occupancyType: z.occupancy_type,
      floorAreaSqft: z.floor_area_sqft,
      ceilingHeightFt: z.ceiling_height_ft,
      occupantDensityPer1000Sqft: z.occupant_density_per_1000sqft,
      lightingLoadWPerSqft: z.lighting_load_w_per_sqft,
      equipmentLoadWPerSqft: z.equipment_load_w_per_sqft,
      exteriorWallAreaSqft: z.exterior_wall_area_sqft,
      roofAreaSqft: z.roof_area_sqft,
      wallUValue: z.wall_u_value,
      roofUValue: z.roof_u_value,
      windowAreaSqft: z.window_area_sqft,
      windowUValue: z.window_u_value,
      windowShgc: z.window_shgc,
    }));

    let blockLoad: CommercialBlockLoadResult | null = null;
    let industrialLoad: IndustrialZoneLoadResult[] | null = null;

    if (project.project_type === "industrial") {
      const processLoads: ProcessLoad[] = (processLoadRows ?? []).map((p) => ({
        id: p.id,
        zoneId: p.zone_id,
        loadType: p.load_type,
        description: p.description,
        sensibleBtuHr: p.sensible_btu_hr,
        latentBtuHr: p.latent_btu_hr,
        cfm: p.cfm,
        achRequired: p.ach_required,
        source: p.source,
      }));
      industrialLoad = computeIndustrialBuildingLoad(
        zoneInputs,
        occupancyDefaults,
        processLoads,
        climateZone.winter_design_temp_f,
        climateZone.summer_design_temp_f,
        project.indoor_design_temp_heating_f,
        project.indoor_design_temp_cooling_f,
      );
    } else {
      blockLoad = computeCommercialBlockLoad(
        zoneInputs,
        occupancyDefaults,
        climateZone.winter_design_temp_f,
        climateZone.summer_design_temp_f,
        project.indoor_design_temp_heating_f,
        project.indoor_design_temp_cooling_f,
      );
    }

    commercial = { blockLoad, industrialLoad };
  }

  return {
    project: {
      id: project.id,
      name: project.name,
      project_type: project.project_type,
      address_line1: project.address_line1,
      address_line2: project.address_line2,
      city: project.city,
      state: project.state,
      zip: project.zip,
      hvac_system_configuration: project.hvac_system_configuration,
    },
    climateZone,
    generatedAt: new Date().toISOString(),
    snapshot: null,
    signOffs: signOffRows ?? [],
    floorPlanImageDataUri: null,
    residential,
    commercial,
    fieldResolutions: fieldResolutions ?? [],
    makeupAir,
  };
}

export function resolvedFieldResolutionsAudit(fieldResolutions: FieldResolution[]) {
  return [...latestResolutions(fieldResolutions).values()].sort(
    (a, b) => new Date(b.resolved_at).getTime() - new Date(a.resolved_at).getTime(),
  );
}
