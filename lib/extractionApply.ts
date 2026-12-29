// Builds the (envelope, rooms) pair that ManualJWorkflow.applyExtractedData
// consumes, from a completed drawing's extraction overlaid with any human
// field-resolution overrides. FIX-PIPELINE stage 6 runs this automatically
// on entry (no "Apply to Form" button) - previously this logic lived only
// inside components/drawings-section.tsx's handleApply. Pure.

import type { DrawingRow, ExtractedRoom } from "./drawingExtraction";
import { latestResolutions, resolutionKey, type FieldResolution } from "./fieldResolutions";
import { decideFloorArea, floorAreaReviewField, type FloorAreaDecision } from "./roomArea";
import { ceilingAndFloor, decideWalls, floorsReviewField, wallReviewField, type FloorsCheck, type WallDecision } from "./roomWalls";
import type { ExtractableEnvelopeFields } from "@/components/manual-j-workflow";

/** A room ready to save: floor_area_sqft is the settled size (null while a
 *  person still has to pick one), never an unconfirmed AI reading. */
export type RoomForApply = ExtractedRoom & {
  floor_area_decision?: FloorAreaDecision;
  wall_decision?: WallDecision;
  /** what is above and below the room; null when not known. */
  above_below?: { ceiling_exposed: boolean; floor_exposed: boolean } | null;
  /** A person Accepted/Overrode this room's duct location or R-value in
   *  Field Review, so it is saved as a per-room override ('manual'). */
  duct_person_resolved?: boolean;
};

/** Overlays every human answer on one extracted room. */
export function resolveRoomForApply(
  rooms: ExtractedRoom[],
  index: number,
  drawingId: string,
  latest: Map<string, FieldResolution>,
  floors: FloorsCheck | null = null,
): RoomForApply {
  const room = rooms[index];
  const get = (field: string) => latest.get(resolutionKey("drawings", drawingId, field));
  const loc = get(`room[${index}].duct_location`);
  const rval = get(`room[${index}].duct_insulation_r_value`);
  const decision = decideFloorArea(rooms, index, get(floorAreaReviewField(rooms, index)));
  return {
    ...room,
    floor_area_sqft: decision.sqft,
    floor_area_decision: decision,
    wall_decision: decideWalls(rooms, index, get(wallReviewField(rooms, index))),
    above_below: ceilingAndFloor(floors, get(floorsReviewField(rooms)), room.name),
    duct_location: loc ? { value: loc.final_value, unresolved: false } : room.duct_location,
    duct_insulation_r_value: rval
      ? { value: rval.final_value != null ? Number(rval.final_value) : null, unresolved: false }
      : room.duct_insulation_r_value,
    // A duct field a person Accepted/Overrode in Field Review is a
    // person-set value, so it is saved as a per-room override ('manual')
    // of the project supply duct setting (lib/ductSystem.ts).
    duct_person_resolved: !!(loc || rval),
  };
}

// FIX-PIPELINE stage 6 originally applied exactly one drawing per project
// (whichever was marked as the floor plan, or just the first uploaded) -
// every other completed drawing's real extraction was silently discarded,
// even though each one is independently, fully extracted already (a site
// plan, a floor plan, and a duct diagram uploaded as three separate files
// each get their own Claude call over their own full document/image).
// Every completed drawing with real data should be applied, not just one -
// this decides which ones and in what order.
//
// Order matters to the caller: applyExtractedData's "no rooms yet" branch
// (a bulk insert) only runs once, for whichever drawing is processed
// first - every drawing after that hits the "rooms already exist" merge
// branch (match by name, fill/update). The floor-plan-marked drawing (when
// one exists) is the most likely to carry the authoritative full room
// list, so it seeds the room set; everything else follows in upload order.
export function orderDrawingsForApply<
  T extends { extraction_status: string; extracted_data: unknown; floor_plan_page_number: number | null },
>(drawings: T[]): T[] {
  const applicable = drawings.filter(
    (d) => d.extraction_status === "completed" && d.extracted_data != null,
  );
  const floorPlanIndex = applicable.findIndex((d) => d.floor_plan_page_number != null);
  if (floorPlanIndex <= 0) return applicable;
  const floorPlan = applicable[floorPlanIndex];
  return [floorPlan, ...applicable.slice(0, floorPlanIndex), ...applicable.slice(floorPlanIndex + 1)];
}

export function buildEnvelopeAndRoomsForApply(
  drawing: Pick<DrawingRow, "id" | "extracted_data">,
  resolutions: FieldResolution[],
  projectId: string,
  floors: FloorsCheck | null = null,
): { envelope: ExtractableEnvelopeFields; rooms: RoomForApply[] } | null {
  const data = drawing.extracted_data;
  if (!data) return null;

  const map = latestResolutions(resolutions);
  const envNum = (field: string, raw: number | null): number | null => {
    const r = map.get(resolutionKey("projects", projectId, field));
    if (!r?.final_value) return raw;
    const n = Number(r.final_value);
    return Number.isFinite(n) ? n : raw;
  };
  const envStr = (field: string, raw: string | null): string | null => {
    const r = map.get(resolutionKey("projects", projectId, field));
    return r?.final_value ?? raw;
  };

  const e = data.building_envelope;
  const envelope: ExtractableEnvelopeFields = {
    wall_insulation_r_value: envNum("wall_insulation_r_value", e.wall_insulation_r_value.value),
    ceiling_insulation_r_value: envNum("ceiling_insulation_r_value", e.ceiling_insulation_r_value.value),
    floor_insulation_r_value: envNum("floor_insulation_r_value", e.floor_insulation_r_value.value),
    foundation_type: envStr("foundation_type", e.foundation_type.value),
    window_type: envStr("window_type", e.window_type.value),
    window_count: envNum("window_count", e.window_count.value),
    ceiling_height_ft: envNum("ceiling_height_ft", e.ceiling_height_ft.value),
    attic_construction_type: envStr("attic_construction_type", e.attic_construction_type.value),
  };

  const rooms = data.rooms.map((_, index) => resolveRoomForApply(data.rooms, index, drawing.id, map, floors));

  return { envelope, rooms };
}
