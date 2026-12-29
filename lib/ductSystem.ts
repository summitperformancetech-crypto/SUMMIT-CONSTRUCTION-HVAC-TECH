// Project-level supply duct setting (Rooms & Envelope, pipeline stage 7)
// and the per-room override / inheritance rules Manual J and Manual D read.
//
// Duct location and duct insulation are a design input, not something the
// drawings show, so they are asked ONCE per project instead of flagged per
// room in Field Review. Every conditioned room inherits the project
// setting; a room keeps its own value only when a person set it (edited
// the room's duct fields, or Accepted/Overrode that room's duct field in
// Field Review before this change). Construction-based defaults and
// unconfirmed AI reads are not overrides - the confirmed project setting
// replaces them.
//
// Pure: no Supabase client, no I/O.

import {
  DUCT_LOCATION_VALUES,
  normalizeDuctLocation,
  type DuctLocation,
} from "./constants/ductLocations";
import { latestResolutions, matchRoomByName, type FieldResolution } from "./fieldResolutions";
import type { DrawingExtraction } from "./drawingExtraction";

export type ProjectDuctSettingRow = {
  supply_duct_location?: string | null;
  supply_duct_insulation_r_value?: number | null;
  supply_duct_confirmed_at?: string | null;
  attic_construction_type?: string | null;
};

export type ProjectDuctSetting = {
  location: DuctLocation;
  rValue: number;
  confirmed: boolean;
  confirmedAt: string | null;
  /** True when location/R came from the attic-type pre-fill, not a saved value. */
  prefilled: boolean;
};

// Same construction-based default the per-room fallback used
// (DUCT_FALLBACK_LOCATION / DUCT_FALLBACK_R_VALUE in lib/drawingExtraction.ts).
export const DEFAULT_DUCT_LOCATION: DuctLocation = "Attic-Unconditioned";
export const DEFAULT_DUCT_R_VALUE = 8;

/** Pre-fill from the project's attic type. Vented attic -> ducts in the
 *  unconditioned attic, R-8. Sealed/conditioned attic -> ducts in the
 *  conditioned attic (inside the envelope, no separate duct loss). */
export function prefillProjectDuctSetting(atticConstructionType: string | null | undefined): {
  location: DuctLocation;
  rValue: number;
} {
  if (atticConstructionType === "sealed_conditioned") return { location: "Attic-Conditioned", rValue: DEFAULT_DUCT_R_VALUE };
  return { location: DEFAULT_DUCT_LOCATION, rValue: DEFAULT_DUCT_R_VALUE };
}

export function projectDuctSetting(p: ProjectDuctSettingRow | null | undefined): ProjectDuctSetting {
  const pre = prefillProjectDuctSetting(p?.attic_construction_type);
  const savedLocation = normalizeDuctLocation(p?.supply_duct_location ?? null);
  const savedR = p?.supply_duct_insulation_r_value ?? null;
  const confirmedAt = p?.supply_duct_confirmed_at ?? null;
  return {
    location: savedLocation ?? pre.location,
    rValue: savedR ?? pre.rValue,
    confirmed: confirmedAt != null && savedLocation != null,
    confirmedAt,
    prefilled: savedLocation == null,
  };
}

export function isDuctLocationValue(v: string | null | undefined): v is DuctLocation {
  return v != null && (DUCT_LOCATION_VALUES as readonly string[]).includes(v);
}

// Same spaces the extraction duct fallback leaves without ducts
// (NO_DUCT_FALLBACK in lib/drawingExtraction.ts).
const NO_DUCT_SPACE = /\b(GARAGE|CARPORT|PORCH|ATTIC|STAIRS?|UNFINISHED)\b/i;

export type DuctRoomLike = {
  id: string;
  name: string;
  is_conditioned: boolean;
  duct_location: string | null;
  duct_insulation_r_value: number | null;
  duct_source?: string | null;
};

export function roomGetsDucts(room: Pick<DuctRoomLike, "name" | "is_conditioned">): boolean {
  return room.is_conditioned && !NO_DUCT_SPACE.test(room.name ?? "");
}

export type RoomDuctOverride = {
  duct_location: string | null;
  duct_insulation_r_value: number | null;
  /** "manual" = edited on the room; "field_review" = Accepted/Overridden in Field Review. */
  source: "manual" | "field_review";
};

type DrawingLike = {
  id: string;
  extraction_status: string;
  extracted_data: Pick<DrawingExtraction, "rooms"> | null;
};

const DUCT_FIELD = /^room\[(\d+)\]\.(duct_location|duct_insulation_r_value)$/;

function toNumber(v: string | null): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Per-room duct overrides, keyed by room id. */
export function roomDuctOverrides(
  rooms: readonly DuctRoomLike[],
  drawings: readonly DrawingLike[],
  resolutions: readonly FieldResolution[],
): Map<string, RoomDuctOverride> {
  const out = new Map<string, RoomDuctOverride>();

  // 1. Field Review decisions on a room's duct fields (older projects).
  const latest = latestResolutions([...resolutions]);
  const drawingById = new Map(drawings.map((d) => [d.id, d]));
  const decided = [...latest.values()]
    .filter((r) => r.table_name === "drawings" && DUCT_FIELD.test(r.field_name))
    .sort((a, b) => new Date(a.resolved_at).getTime() - new Date(b.resolved_at).getTime());
  for (const r of decided) {
    const m = DUCT_FIELD.exec(r.field_name)!;
    const drawing = drawingById.get(r.record_id);
    const extracted = drawing?.extracted_data?.rooms?.[Number(m[1])];
    if (!extracted?.name) continue;
    const { target } = matchRoomByName(extracted.name, rooms);
    if (!target) continue;
    const prev = out.get(target.id) ?? {
      duct_location: target.duct_location,
      duct_insulation_r_value: target.duct_insulation_r_value,
      source: "field_review" as const,
    };
    if (m[2] === "duct_location") prev.duct_location = normalizeDuctLocation(r.final_value);
    else prev.duct_insulation_r_value = toNumber(r.final_value);
    out.set(target.id, prev);
  }

  // 2. A person edited the room's duct fields (wins over an older review decision).
  for (const room of rooms) {
    if (room.duct_source === "manual" && (room.duct_location != null || room.duct_insulation_r_value != null)) {
      out.set(room.id, {
        duct_location: room.duct_location,
        duct_insulation_r_value: room.duct_insulation_r_value,
        source: "manual",
      });
    }
  }
  return out;
}

export type EffectiveRoomDuct = {
  duct_location: string | null;
  duct_insulation_r_value: number | null;
  origin: "override" | "project" | "none";
};

export function effectiveRoomDuct(
  room: DuctRoomLike,
  setting: Pick<ProjectDuctSetting, "location" | "rValue">,
  overrides: ReadonlyMap<string, RoomDuctOverride>,
): EffectiveRoomDuct {
  if (!roomGetsDucts(room)) return { duct_location: null, duct_insulation_r_value: null, origin: "none" };
  const o = overrides.get(room.id);
  if (o) {
    return {
      duct_location: o.duct_location ?? setting.location,
      duct_insulation_r_value: o.duct_insulation_r_value ?? setting.rValue,
      origin: "override",
    };
  }
  return { duct_location: setting.location, duct_insulation_r_value: setting.rValue, origin: "project" };
}

/** Rooms with their effective duct location / R-value, ready for Manual J
 *  or the Manual D insulation check. */
export function applyEffectiveDucts<T extends DuctRoomLike>(
  rooms: readonly T[],
  project: ProjectDuctSettingRow | null | undefined,
  drawings: readonly DrawingLike[],
  resolutions: readonly FieldResolution[],
): T[] {
  const setting = projectDuctSetting(project);
  const overrides = roomDuctOverrides(rooms, drawings, resolutions);
  return rooms.map((room) => {
    const e = effectiveRoomDuct(room, setting, overrides);
    return { ...room, duct_location: e.duct_location, duct_insulation_r_value: e.duct_insulation_r_value };
  });
}
