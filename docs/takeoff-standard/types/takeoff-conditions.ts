/**
 * Summit takeoff conditions, v2.2.0 (additive to takeoff-schema v2.1)
 * File: src/types/takeoff-conditions.ts
 *
 * Extraction output (rooms, walls, openings, devices) stays exactly as in v2.1.
 * Conditions sit on top of it: they group, total and re-sort measurements.
 * They never change a measurement.
 */
import type { BBoxPx, Measured, Provenance } from './takeoff';

export const TAKEOFF_CONDITIONS_VERSION = '2.2.0' as const;

/* ---------------- 1. Conditions ---------------- */

export type MeasureType = 'AREA' | 'LINEAR' | 'COUNT' | 'VOLUME';
export type MeasureUnit = 'sqft' | 'ft' | 'count' | 'cuft';
export const UNIT_FOR: Record<MeasureType, MeasureUnit> = {
  AREA: 'sqft', LINEAR: 'ft', COUNT: 'count', VOLUME: 'cuft',
};

export type TradeLayer =
  | 'WALLS_FRAMING' | 'ROOMS_FLOORING' | 'DOORS_WINDOWS'
  | 'PLUMBING_FIXTURES' | 'ELECTRICAL_HVAC' | 'CONCRETE'
  | 'ROOFING' | 'EXTERIOR_CLADDING' | 'INSULATION' | 'UNASSIGNED';

/** Estimating defaults. Versioned, never written back into extraction. */
export interface AssemblyDefaults {
  assembly_id: string;
  assembly_version: string;
  default_height_ft: number | null;
  stud_spacing_in: number | null;   // a plan note always beats this default
  waste_pct: number;                // 10 means 10%
  unit_cost: number | null;         // Summit Precon only; always null in Summit HVAC
}

export interface Condition {
  condition_id: string;
  project_id: string;
  name: string;
  measure_type: MeasureType;
  trade_layer: TradeLayer;
  assembly: AssemblyDefaults;
}

export type ItemOrigin = 'AI_EXTRACTED' | 'USER_CREATED' | 'USER_EDITED';

export interface TakeoffItem {
  item_id: string;
  project_id: string;
  condition_id: string;
  origin: ItemOrigin;
  source_entity: { kind: 'room' | 'wall' | 'opening' | 'device' | 'freeform'; id: string };
  measure_type: MeasureType;
  quantity: Measured<number>;
  typical_group_id: string | null;
}

export interface ConditionReassignment {
  item_id: string;
  from_condition_id: string;
  to_condition_id: string;
  by_user_id: string;
  at: string;
}

/** One-click reassign. Moves the item, never the measurement. */
export function reassignCondition(
  item: TakeoffItem, target: Condition, by_user_id: string, at: string, projectFinalized: boolean,
): { item: TakeoffItem; audit: ConditionReassignment } {
  if (projectFinalized) throw new Error('PROJECT_FINALIZED: create a new revision first');
  if (item.project_id !== target.project_id) throw new Error('CROSS_PROJECT_REASSIGN');
  if (item.measure_type !== target.measure_type) {
    throw new Error(`MEASURE_TYPE_MISMATCH: ${item.measure_type} cannot move to ${target.measure_type}`);
  }
  return {
    item: { ...item, condition_id: target.condition_id },
    audit: { item_id: item.item_id, from_condition_id: item.condition_id, to_condition_id: target.condition_id, by_user_id, at },
  };
}

/* ---------------- 3. Heights ---------------- */

export type HeightSource = 'ROOM_LABEL' | 'SECTION_OR_ELEVATION' | 'USER' | 'DEFAULT';

export interface HeightCandidate { height_ft: number; source: Exclude<HeightSource, 'DEFAULT'>; provenance: Provenance }

export interface ResolvedHeight {
  height_ft: number | null;
  source: HeightSource | null;
  status: 'RESOLVED' | 'UNRESOLVED';
  reason?: 'NO_HEIGHT_FOUND' | 'DEFAULT_NEEDS_REVIEW' | 'SHEETS_DISAGREE';
  candidates: HeightCandidate[];
}

/** User decision wins. Sheets that disagree stay UNRESOLVED. A default is a proposal, not an answer. */
export function resolveRoomHeight(c: HeightCandidate[], default_height_ft: number | null): ResolvedHeight {
  const user = c.filter((x) => x.source === 'USER').at(-1);
  if (user) return { height_ft: user.height_ft, source: 'USER', status: 'RESOLVED', candidates: c };
  const first = c.find((x) => x.source === 'ROOM_LABEL') ?? c[0];
  if (first) {
    const differ = c.some((x) => Math.abs(x.height_ft - first.height_ft) > 1 / 24); // half an inch
    return differ
      ? { height_ft: null, source: null, status: 'UNRESOLVED', reason: 'SHEETS_DISAGREE', candidates: c }
      : { height_ft: first.height_ft, source: first.source, status: 'RESOLVED', candidates: c };
  }
  return default_height_ft === null
    ? { height_ft: null, source: null, status: 'UNRESOLVED', reason: 'NO_HEIGHT_FOUND', candidates: c }
    : { height_ft: default_height_ft, source: 'DEFAULT', status: 'UNRESOLVED', reason: 'DEFAULT_NEEDS_REVIEW', candidates: c };
}

/** A shared wall keeps one height per face (drywall, paint) and frames to the taller side. */
export interface WallHeights { side_a_ft: number | null; side_b_ft: number | null; framing_ft: number | null }
export function wallHeights(a: ResolvedHeight | null, b: ResolvedHeight | null): WallHeights {
  const A = a?.height_ft ?? null, B = b?.height_ft ?? null;
  const missing = (a !== null && A === null) || (b !== null && B === null) || (a === null && b === null);
  return { side_a_ft: A, side_b_ft: B, framing_ft: missing ? null : Math.max(A ?? 0, B ?? 0) };
}

/* ---------------- 4. Reference graph ---------------- */

export type ReferenceKind = 'DETAIL_CALLOUT' | 'INTERIOR_ELEVATION' | 'SECTION_CUT' | 'WALL_TYPE' | 'WINDOW_TAG' | 'DOOR_TAG';
export type ReferenceStatus = 'LINKED' | 'TARGET_SHEET_MISSING' | 'TARGET_VIEW_MISSING' | 'NO_SCHEDULE_ROW' | 'AMBIGUOUS';

export interface SheetReference {
  reference_id: string;
  kind: ReferenceKind;
  text_exact: string;                 // "10/A8.0", stored as drawn
  from: { sheet_id: string; bbox_px: BBoxPx };
  to: { sheet_id: string | null; view_number: string | null; schedule_row_id: string | null; bbox_px: BBoxPx | null };
  status: ReferenceStatus;            // anything but LINKED also raises UNRESOLVED
  provenance: Provenance;
}

/** "10/A8.0" -> view 10 on sheet A8.0. "3B/A8.0" -> view 3B. Returns null when it is not a callout. */
export function parseCallout(text: string): { view: string; sheet: string } | null {
  const m = /^\s*(\d+[A-Z]?)\s*\/\s*([A-Z]{1,3}-?\d+(?:\.\d+)?[A-Z]?)\s*$/.exec(text);
  return m && m[1] && m[2] ? { view: m[1], sheet: m[2] } : null;
}

/* ---------------- 5. Typical groups ---------------- */

export interface TypicalGroup {
  typical_group_id: string;
  project_id: string;
  name: string;
  multiplier: number;                 // whole number, 1 or more; total count including the drawn one
}

export interface ConditionTotal {
  condition_id: string; unit: MeasureUnit;
  measured: number;                   // as drawn, once
  extended: number;                   // with multipliers
  order_quantity: number;             // extended + waste
  unresolved_items: number;           // left out of all three numbers
}

export function totalCondition(cond: Condition, items: TakeoffItem[], groups: TypicalGroup[]): ConditionTotal {
  const g = new Map(groups.map((x) => [x.typical_group_id, x]));
  let measured = 0, extended = 0, unresolved_items = 0;
  for (const it of items) {
    if (it.condition_id !== cond.condition_id) continue;
    if (it.quantity.status === 'UNRESOLVED' || it.quantity.value === null) { unresolved_items++; continue; }
    let mult = 1;
    if (it.typical_group_id !== null) {
      const grp = g.get(it.typical_group_id);
      if (!grp) throw new Error(`UNKNOWN_TYPICAL_GROUP: ${it.typical_group_id}`);
      if (!Number.isInteger(grp.multiplier) || grp.multiplier < 1) throw new Error('BAD_MULTIPLIER');
      mult = grp.multiplier;
    }
    measured += it.quantity.value;
    extended += it.quantity.value * mult;
  }
  return { condition_id: cond.condition_id, unit: UNIT_FOR[cond.measure_type], measured, extended,
    order_quantity: extended * (1 + cond.assembly.waste_pct / 100), unresolved_items };
}
