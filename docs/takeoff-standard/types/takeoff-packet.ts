/**
 * Summit takeoff packet contract, v2.4.0 (additive to takeoff v2.1 and conditions v2.2)
 * v2.4.0 (2026-12-27, from estimating system v4): ledger rows gain trade, item, sheet revisions,
 * locations, confidence and decision_reason; READY becomes READY_FOR_REVIEW, and RELEASED is set only by a person.
 * Target path: src/types/takeoff-packet.ts
 *
 * Next.js writes a PacketJob. The takeoff engine returns a PacketResult.
 * Drawings, tables and tiles all read numbers from `ledger`, so they cannot disagree.
 */
export const TAKEOFF_PACKET_VERSION = '2.4.0' as const;

export type QuantityStatus = 'Measured' | 'Counted' | 'From plan' | 'Estimate' | 'Confirmed' | 'Open';
export type QuantityMethod = 'vector' | 'symbol_count' | 'schedule' | 'rule' | 'field_entry';
export type PacketEdition = 'internal' | 'client' | 'showcase';

export interface LedgerQuantity {
  id: string;                    // "roof.surface"
  trade: string;                 // Summit trade name, e.g. "Roofing"
  item: string;                  // e.g. "Roof surface"
  value: number | null;          // null only when status is 'Open'
  unit: string;
  status: QuantityStatus;
  basis: string;                 // plain words, printed in the Basis column
  sheets: string[];              // plan sheets exactly as printed, e.g. ["A7.0"]
  sheet_revisions: Record<string, string | null>; // sheet -> revision as printed, null if none
  locations: Array<{ sheet: string; bbox: { x0: number; y0: number; x1: number; y1: number } }>; // where on the sheet
  method: QuantityMethod;
  formula: string | null;        // for 'Estimate'
  formula_version: string | null;
  inputs: string[];              // ledger ids the formula used
  confidence: number;            // 0 to 1. How sure the engine is; never a substitute for status
  decided_by: string | null;     // user id, required for 'Confirmed'
  decision_reason: string | null; // required when a person overrides a value
  source_item_ids: string[];     // takeoff_items (v2.2) that add up to this value
}

/** Meaning-based layer roles. Filled per plan set; never hardcode an architect's layer names. */
export type LayerRole =
  | 'wall' | 'wall_fill' | 'header' | 'joist' | 'beam' | 'rafter' | 'door' | 'door_swing' | 'window'
  | 'roof_line' | 'roof_texture' | 'stone_texture' | 'siding_texture' | 'electrical_symbol'
  | 'plumbing' | 'stairs' | 'cabinet' | 'dimension' | 'notes' | 'titleblock' | 'ignore';

export interface SheetLayerMap {
  sheet_id: string;
  roles: Record<string, LayerRole>;        // key = layer name as drawn, without the xref prefix
  status: 'CONFIRMED' | 'UNRESOLVED';
}

export interface SheetRegistration {
  from_sheet_id: string;
  to_sheet_id: string;
  dx_pt: number;
  dy_pt: number;
  matching_lines: number;
  match_share: number;                     // below 0.3 is UNRESOLVED
}

export interface PacketJob {
  schema_version: typeof TAKEOFF_PACKET_VERSION;
  job_id: string;
  project_id: string;
  org_id: string;
  snapshot_id: string | null;              // set when drawn from a frozen snapshot
  edition: PacketEdition;
  source_pdf_url: string;                  // short-lived signed URL
  brand_id: string;                        // org branding record, not a hardcoded company
  sheets_requested: string[];              // ["T1.1", ...]; empty means all that have data
  layer_maps: SheetLayerMap[];
  registrations: SheetRegistration[];
  decisions: Array<{ key: string; value: string | number; reason: string; decided_by: string; at: string }>;
  assembly_versions: Record<string, string>;
}

export interface LintFinding {
  sheet: string;
  kind: 'overflow' | 'off-page' | 'overlap' | 'tile-too-wide' | 'key-off-page' | 'bad-status'
      | 'forbidden-text' | 'picture-disagrees' | 'no-source' | 'page-count';
  detail: string;
}

export interface PacketResult {
  job_id: string;
  status: 'READY_FOR_REVIEW' | 'BLOCKED_UNRESOLVED' | 'FAILED_LINT' | 'FAILED'; // RELEASED is set by a person, never by the engine
  packet_path: string | null;              // storage path; null unless READY_FOR_REVIEW
  ledger: LedgerQuantity[];
  unresolved: Array<{ key: string; sheets: string[]; found: string[]; question: string }>;
  lint: LintFinding[];
  engine_version: string;
  duration_ms: number;
}
