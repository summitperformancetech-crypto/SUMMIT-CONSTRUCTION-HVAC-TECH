import { pendingFloorAreas } from "./roomArea";
import { pendingFloors, pendingWalls } from "./roomWalls";
import { WALL_ORIENTATION_UNRESOLVED_REASON, type DrawingExtraction } from "@/lib/drawingExtraction";

export type FieldResolution = {
  id: string;
  project_id: string;
  table_name: string;
  record_id: string;
  field_name: string;
  ai_extracted_value: string | null;
  final_value: string | null;
  resolution_type: "accepted" | "overridden";
  override_reason: string | null;
  resolved_by: string;
  resolved_at: string;
};

export const FIELD_RESOLUTION_COLUMNS =
  "id, project_id, table_name, record_id, field_name, ai_extracted_value, final_value, resolution_type, override_reason, resolved_by, resolved_at";

export function resolutionKey(tableName: string, recordId: string, fieldName: string): string {
  return `${tableName}:${recordId}:${fieldName}`;
}

// Resolutions are an append-only audit trail (see migration
// 20260810195313_add_field_resolutions.sql) - "current" status for a field
// is its most recent row.
export function latestResolutions(resolutions: FieldResolution[]): Map<string, FieldResolution> {
  const map = new Map<string, FieldResolution>();
  for (const r of resolutions) {
    const key = resolutionKey(r.table_name, r.record_id, r.field_name);
    const existing = map.get(key);
    if (!existing || new Date(r.resolved_at) > new Date(existing.resolved_at)) {
      map.set(key, r);
    }
  }
  return map;
}

// table_name='projects' for building_envelope fields, table_name='drawings'
// with field_name='room[<index>]' for per-room flags - see the migration
// comment for why rooms.id isn't used (no stable index->room mapping).
export function countUnresolvedFields(
  drawings: Array<{
    id: string;
    extraction_status: string;
    extracted_data: DrawingExtraction | null;
  }>,
  resolvedKeys: Set<string>,
  projectId: string,
): number {
  // Floor areas and walls the plan could not settle (lib/roomArea.ts,
  // lib/roomWalls.ts), and which rooms have a floor above.
  const answered = (id: string, field: string) => resolvedKeys.has(resolutionKey("drawings", id, field));
  let count = pendingFloorAreas(drawings, answered).length + pendingWalls(drawings, answered).length + pendingFloors(drawings, answered).length;
  for (const drawing of drawings) {
    if (drawing.extraction_status !== "completed" || !drawing.extracted_data) continue;

    const envelope = drawing.extracted_data.building_envelope;
    (Object.keys(envelope) as (keyof typeof envelope)[]).forEach((key) => {
      if (envelope[key]?.unresolved && !resolvedKeys.has(resolutionKey("projects", projectId, key))) {
        count += 1;
      }
    });

    drawing.extracted_data.rooms.forEach((room, index) => {
      if (
        room.unresolved &&
        !resolvedKeys.has(resolutionKey("drawings", drawing.id, `room[${index}]`))
      ) {
        count += 1;
      }
      if (
        room.duct_location?.unresolved &&
        !resolvedKeys.has(resolutionKey("drawings", drawing.id, `room[${index}].duct_location`))
      ) {
        count += 1;
      }
      if (
        room.duct_insulation_r_value?.unresolved &&
        !resolvedKeys.has(
          resolutionKey("drawings", drawing.id, `room[${index}].duct_insulation_r_value`),
        )
      ) {
        count += 1;
      }
    });
  }
  return count;
}

// Re-extracting onto a project that already has rooms matches purely by
// name (see the "existing rooms" branch of applyExtractedData in
// components/manual-j-workflow.tsx) - two independent extraction passes
// over the same drawing can format an otherwise-identical room name
// slightly differently (seen in practice: "Bedroom 2" vs. "Bedroom #2").
// Stripping "#" and collapsing whitespace isn't a guess about WHICH room
// something is - "#2" and "2" are the same number regardless of drawing -
// it just avoids flagging predictable formatting noise as an unmatched
// room a human has to review for no reason. Genuine name differences (a
// room renamed, split, or newly found) still fail to match and get
// reported, unchanged. Shared here (rather than duplicated) since
// BuildingOrientationSection's gate below needs the exact same matching
// rule applyExtractedData uses, or the two could disagree about which
// extracted room a given rooms-table row corresponds to.
export function normalizeRoomNameForMatch(name: string): string {
  return name
    .replace(/#/g, "")
    .replace(/\b(?:\d+(?:st|nd|rd|th)|first|second|third|upper|lower|main)\s*(?:floor|fl|level)\b/gi, "")
    .replace(/\b(?:upper|lower)\b/gi, "")
    .replace(/\bfloor\s*\d+\b/gi, "")
    .replace(/[()[\],]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Formatting-only normalization that keeps the floor qualifier. */
export function exactRoomNameForMatch(name: string): string {
  return name.replace(/#/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function hasFloorQualifier(name: string): boolean {
  return exactRoomNameForMatch(name).replace(/[()[\],]/g, " ").replace(/\s+/g, " ").trim() !== normalizeRoomNameForMatch(name);
}

/** Two rooms can share a loose key ("Stairs (1st Floor)" and
 *  "Stairs (2nd Floor)" both normalize to "stairs"). A unique exact name
 *  match (ignoring case, "#" and spacing) identifies the room; otherwise
 *  the rooms remain ambiguous. */
export function matchRoomByName<T extends { name: string }>(
  name: string | null | undefined,
  rooms: readonly T[],
): { key: string; matchCount: number; target: T | undefined } {
  const key = name ? normalizeRoomNameForMatch(name) : "";
  const candidates = key ? rooms.filter((r) => normalizeRoomNameForMatch(r.name) === key) : [];
  if (candidates.length > 1 && name) {
    const exactName = exactRoomNameForMatch(name);
    const exact = candidates.filter((r) => exactRoomNameForMatch(r.name) === exactName);
    if (exact.length === 1) return { key, matchCount: 1, target: exact[0] };
  }
  return {
    key,
    matchCount: candidates.length,
    target: candidates.length === 1 ? candidates[0] : undefined,
  };
}

// Gates BuildingOrientationSection's "Save & Auto-Fill Walls" transform,
// per room: a room's front/rear/left/right data must not be rotated into
// the compass fields Manual J reads until a human has confirmed (via the
// room's existing Unresolved badge, same Accept/Override flow duct fields
// use) that the extraction's front-entry guess is actually correct - see
// WALL_ORIENTATION_UNRESOLVED_REASON and the swap this was built to catch
// (diagnosed 2026-08-13 against Kinsela: two independent extraction runs
// of the identical drawing produced a clean 90-degree swap between the
// front/rear and left/right axes for 6 of 9 compared rooms).
//
// There is no stable room-id -> extraction-index link (same reason
// applyExtractedData matches by name, not id), so this checks every
// completed drawing's extraction for a name match, and blocks if ANY
// match is still unresolved specifically for this reason and lacks a
// field_resolutions row. A room with no matching extraction at all (e.g.
// hand-added, never touched by any drawing) is never blocked - there is
// nothing to confirm.
export function roomHasUnresolvedWallOrientation(
  roomName: string,
  drawings: Array<{
    id: string;
    extraction_status: string;
    extracted_data: DrawingExtraction | null;
  }>,
  resolvedKeys: Set<string>,
): boolean {
  const key = normalizeRoomNameForMatch(roomName);
  const exactName = exactRoomNameForMatch(roomName);
  for (const drawing of drawings) {
    if (drawing.extraction_status !== "completed" || !drawing.extracted_data) continue;
    const candidates = drawing.extracted_data.rooms
      .map((room, index) => ({ room, index }))
      .filter(({ room }) => normalizeRoomNameForMatch(room.name) === key);
    const hasExact = candidates.some(({ room }) => exactRoomNameForMatch(room.name) === exactName);
    for (const { room, index } of candidates) {
      // Same rule as Re-Apply: when several rooms share a loose name, the
      // exact name identifies this floor's room. A generic name without a
      // floor could still refer to it, so that one continues to block.
      if (
        candidates.length > 1 &&
        hasExact &&
        hasFloorQualifier(roomName) &&
        hasFloorQualifier(room.name) &&
        exactRoomNameForMatch(room.name) !== exactName
      ) {
        continue;
      }
      if (!room.unresolved || !room.reason?.includes(WALL_ORIENTATION_UNRESOLVED_REASON)) continue;
      if (!resolvedKeys.has(resolutionKey("drawings", drawing.id, `room[${index}]`))) {
        return true;
      }
    }
  }
  return false;
}

export type FieldResolutionInsert = Omit<FieldResolution, "id" | "resolved_at">;

/** One record shape for both the individual badges and bulk acceptance. */
export function buildFieldResolutionInsert(args: {
  projectId: string;
  tableName: string;
  recordId: string;
  fieldName: string;
  aiExtractedValue: string | null;
  finalValue: string | null;
  type: "accepted" | "overridden";
  overrideReason: string;
  userId: string;
}): FieldResolutionInsert {
  return {
    project_id: args.projectId,
    table_name: args.tableName,
    record_id: args.recordId,
    field_name: args.fieldName,
    ai_extracted_value: args.aiExtractedValue,
    final_value: args.type === "accepted" ? args.aiExtractedValue : args.finalValue,
    resolution_type: args.type,
    override_reason: args.type === "overridden" ? args.overrideReason.trim() : null,
    resolved_by: args.userId,
  };
}

export type PendingDuctDefault = {
  drawingId: string;
  fieldName: string;
  value: string;
};

/** Outstanding construction-based duct defaults across every completed
 *  drawing in the project. Already accepted or overridden fields, values
 *  read from a drawing, and empty values (which the individual badge does
 *  not allow accepting) are left alone. */
export function pendingDuctDefaults(
  drawings: Array<{
    id: string;
    extraction_status: string;
    extracted_data: DrawingExtraction | null;
  }>,
  resolutions: FieldResolution[],
): PendingDuctDefault[] {
  const latest = latestResolutions(resolutions);
  const out: PendingDuctDefault[] = [];
  for (const drawing of drawings) {
    if (drawing.extraction_status !== "completed" || !drawing.extracted_data) continue;
    (drawing.extracted_data.rooms ?? []).forEach((room, index) => {
      if (room.duct_source !== "default") return;
      const fields: [string, string | null, boolean][] = [
        ["duct_location", room.duct_location?.value ?? null, !!room.duct_location?.unresolved],
        [
          "duct_insulation_r_value",
          room.duct_insulation_r_value?.value != null ? String(room.duct_insulation_r_value.value) : null,
          !!room.duct_insulation_r_value?.unresolved,
        ],
      ];
      for (const [field, value, unresolved] of fields) {
        const fieldName = `room[${index}].${field}`;
        if (!unresolved || value == null || value.trim() === "") continue;
        if (latest.has(resolutionKey("drawings", drawing.id, fieldName))) continue;
        out.push({ drawingId: drawing.id, fieldName, value });
      }
    });
  }
  return out;
}
