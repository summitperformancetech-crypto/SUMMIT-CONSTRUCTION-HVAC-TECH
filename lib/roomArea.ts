// Which floor area a room's load calculation uses, and who decided it.
// The one place these rules live - the extraction route, the apply step, the
// stage gates and the UI all call in here:
//
//   1. walls measured and every check passed -> the measured area, automatic
//   2. measured, but something is in doubt    -> a person picks a number
//   3. not measured (sheet could not be read) -> a person enters it; the AI's
//      reading is shown, never used on its own
//   4. a size a person typed or picked        -> never replaced by the app
//   5. drawings extracted before this existed have no floor_area_check and
//      behave exactly as they did
//
// Decisions are stored in the append-only field_resolutions table, so no
// schema change was needed. Pure - no I/O.
import type { ExtractedRoom } from "./drawingExtraction";
import type { FieldResolution } from "./fieldResolutions";
import type { RoomWalls } from "./exteriorWalls";
import { findMeasuredRoomMatch, roomNameKey, roomKeys } from "./roomMatch";

export type FloorAreaCheck = {
  status: "measured" | "review";
  measured_sqft: number | null;
  ai_sqft: number | null;
  /** why a person has to look, in plain words. null when measured. */
  reason: string | null;
};

export type FloorAreaDecision = {
  /** null while a person still has to decide. */
  sqft: number | null;
  source: "measured" | "person" | "unchecked";
  pending: boolean;
  /** when a person decided; null for automatic. */
  decidedAt: string | null;
};

export const ROOM_AREA_FIELD = "floor_area_sqft";

const nameKey = (name: string) => roomNameKey(name);
const same = (a: number | null | undefined, b: number | null | undefined, tolerance = 0.5) =>
  a != null && b != null && Math.abs(a - b) <= tolerance;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Only a sheet that agrees with its printed area gets past this. */
const MIN_AUTOMATIC_CONFIDENCE = 0.85;

// ---- extraction ----------------------------------------------------------

/** One traced space, independent of which geometry path produced it. */
export type MeasuredSpace = {
  name: string;
  labels: string[];
  polygonFt: [number, number][];
  netAreaSqft: number;
  grossAreaSqft: number;
  perimeterFt: number;
  pinNorm: [number, number];
  sourceRegionLabelCount: number;
  confidence: number;
  reviewReason: string | null;
  walls: RoomWalls | null;
  unheated: boolean;
  namedUnheated: boolean;
  ceilingFt: number | null;
};

export type MeasuredSheet = {
  sheetId: string;
  sheetName?: string | null;
  pageWidthFt?: number;
  pageHeightFt?: number;
  result: {
    rooms: MeasuredSpace[];
    unresolvedNotes: string[];
    shellSqft: number | null;
  };
};

const measuredFields = (room: MeasuredSpace, sheetId: string): Partial<ExtractedRoom> => ({
  polygon: room.polygonFt,
  net_area_sqft: room.netAreaSqft,
  gross_area_sqft: room.grossAreaSqft,
  perimeter_ft: room.perimeterFt,
  label_text_exact: room.name,
  polygon_confidence: room.confidence,
  polygon_source_sheet_id: sheetId,
});

/** Puts measured rooms onto the rooms the AI read, and gives EVERY room a
 *  floor_area_check. `buildRoom` makes a room the AI missed. */
export function mergeMeasuredRooms(
  aiRooms: ExtractedRoom[],
  sheets: MeasuredSheet[],
  buildRoom: (name: string, fields: Partial<ExtractedRoom>) => ExtractedRoom,
  notMeasuredReason = "the plan could not be measured",
): ExtractedRoom[] {
  const rooms = [...aiRooms];
  const aiArea = aiRooms.map((r) => r.floor_area_sqft);
  const reasons = new Map<number, string>();
  const find = (label: string, sheetId?: string, sheetName?: string | null) =>
    rooms.findIndex((r) => {
      if (sheetId && r.polygon_source_sheet_id && r.polygon_source_sheet_id !== sheetId) return false;
      if (sheetName && r.source_sheet && r.source_sheet !== sheetName) return false;
      return roomKeys(r).includes(nameKey(label)) || nameKey(r.name) === nameKey(label);
    });

  const add = (name: string, fields: Partial<ExtractedRoom>, reason: string | null) => {
    rooms.push(buildRoom(name, fields));
    aiArea.push(null);
    if (reason) reasons.set(rooms.length - 1, reason);
  };
  const added = new Map<string, number>();

  const spaces = sheets.flatMap((s) => s.result.rooms.map((room) => ({ room, sheetId: s.sheetId, sheetName: s.sheetName ?? null, pageWidthFt: s.pageWidthFt, pageHeightFt: s.pageHeightFt })));
  const byName = new Map<string, number[]>();
  const sheetsByLabel = new Map<string, Set<string>>();
  for (const { room, sheetId } of spaces) {
    for (const label of room.labels) {
      const key = `${sheetId}:${nameKey(label)}`;
      byName.set(key, [...(byName.get(key) ?? []), room.netAreaSqft]);
      const seen = sheetsByLabel.get(nameKey(label)) ?? new Set<string>();
      seen.add(sheetId);
      sheetsByLabel.set(nameKey(label), seen);
    }
  }

  for (const { room, sheetId, sheetName, pageWidthFt, pageHeightFt } of spaces) {
    // Two spaces, one name. If the AI listed none of them, each becomes its
    // own room. If it listed some, nobody can say which is which: flag them
    // all, and add the ones it left out so no floor area goes missing.
    const repeated = room.labels.filter((l) => (byName.get(`${sheetId}:${nameKey(l)}`) ?? []).length > 1);
    if (repeated.length) {
      for (const label of repeated) {
        const key = nameKey(label);
        const areas = byName.get(`${sheetId}:${key}`)!;
        const inAi = aiRooms.filter((r) => roomKeys(r).includes(key) && (!r.source_sheet || !sheetName || r.source_sheet === sheetName)).length;
        const nth = (added.get(key) ?? 0) + 1;
        added.set(key, nth);
        if (inAi === 0 && room.labels.length === 1) {
          add(nth === 1 ? label : `${label} (${nth})`, measuredFields(room, sheetId), room.reviewReason);
          continue;
        }
        const reason = `the plan has more than one space with this name (${areas.map((a) => `${a.toFixed(0)} sf`).join(" and ")})`;
        rooms.forEach((r, k) => {
          if (roomKeys(r).includes(key) && (!sheetName || !r.source_sheet || r.source_sheet === sheetName)) {
            rooms[k] = { ...rooms[k], ...measuredFields(room, sheetId) };
            reasons.set(k, reason);
          }
        });
        if (nth > inAi) add(nth === 1 ? label : `${label} (${nth})`, measuredFields(room, sheetId), reason);
      }
      continue;
    }

    // An open space with several names holds their TOTAL. Never put that on
    // one of them, or beside them: the floor would be counted twice.
    if (room.labels.length > 1) {
      const known = room.labels.map((l) => find(l, sheetId, sheetName)).filter((i) => i >= 0);
      if (known.length) {
        for (const i of known) {
          const others = room.labels.filter((l) => !roomKeys(rooms[i]).includes(nameKey(l))).join(" and ");
          rooms[i] = { ...rooms[i], ...measuredFields(room, sheetId) };
          reasons.set(i, `shares one open space of ${room.netAreaSqft.toFixed(0)} sf with ${others} - enter only this room's part`);
        }
        for (const label of room.labels.filter((l) => find(l, sheetId, sheetName) < 0)) {
          const others = room.labels.filter((l) => l !== label).join(" and ");
          add(label, measuredFields(room, sheetId), `shares one open space of ${room.netAreaSqft.toFixed(0)} sf with ${others} - enter only this room's part`);
        }
        continue;
      }
    }

    const fields = measuredFields(room, sheetId);
    const acrossSheets = (sheetsByLabel.get(nameKey(room.name)) ?? new Set()).size > 1;
    const aiOnSheets = aiRooms.filter((r) => roomKeys(r).includes(nameKey(room.name)) && r.source_sheet);
    if (acrossSheets && aiOnSheets.length < 2) {
      const reason = `the plan has this name on more than one sheet`;
      rooms.forEach((r, k) => {
        if (!roomKeys(r).includes(nameKey(room.name))) return;
        rooms[k] = { ...rooms[k], ...measuredFields(room, sheetId) };
        reasons.set(k, reason);
      });
      if (!rooms.some((r) => roomKeys(r).includes(nameKey(room.name)))) add(room.name, measuredFields(room, sheetId), reason);
      continue;
    }
    let i = find(room.name, sheetId, sheetName);
    if (i < 0) {
      i = findMeasuredRoomMatch({
        rooms,
        measuredName: room.name,
        measuredLabels: room.labels,
        sheetName,
        sheetId,
        polygonFt: room.polygonFt,
        pageWidthFt,
        pageHeightFt,
      });
    }
    if (i < 0) {
      add(room.name, fields, room.reviewReason);
    } else if (rooms.filter((r) => nameKey(r.name) === nameKey(room.name) && (!sheetName || !r.source_sheet || r.source_sheet === sheetName)).length > 1) {
      rooms.forEach((r, k) => {
        if (nameKey(r.name) === nameKey(room.name) && (!sheetName || !r.source_sheet || r.source_sheet === sheetName)) {
          rooms[k] = { ...rooms[k], ...measuredFields(room, sheetId) };
          reasons.set(k, `the AI listed this name more than once, but the plan shows one space of ${room.netAreaSqft.toFixed(0)} sf`);
        }
      });
    } else {
      rooms[i] = { ...rooms[i], ...fields };
      if (room.reviewReason) reasons.set(i, room.reviewReason);
    }
  }

  return rooms.map((r, i) => {
    const measured = r.net_area_sqft != null ? round1(r.net_area_sqft) : null;
    const trusted = measured != null && !reasons.has(i) && (r.polygon_confidence ?? 0) >= MIN_AUTOMATIC_CONFIDENCE;
    const check: FloorAreaCheck = {
      status: trusted ? "measured" : "review",
      measured_sqft: measured,
      ai_sqft: aiArea[i],
      reason: trusted
        ? null
        : (reasons.get(i) ??
          (measured != null
            ? "the measured size did not pass every check"
            : sheets.some((s) => s.result.shellSqft != null)
              ? "no space with this name was measured on the plan"
              : notMeasuredReason)),
    };
    return { ...r, floor_area_sqft: trusted ? measured : aiArea[i], floor_area_check: check };
  });
}

// ---- decisions -----------------------------------------------------------

/** Keyed by room NAME and measured size, not list position, so reading the
 *  drawing again keeps a decision only while the measurement is the same. */
export function floorAreaReviewField(rooms: ExtractedRoom[], index: number): string {
  const key = nameKey(rooms[index].name);
  const nth = rooms.slice(0, index).filter((r) => nameKey(r.name) === key).length;
  const measured = rooms[index].floor_area_check?.measured_sqft;
  return `floor_area:${key}${nth ? ` (${nth + 1})` : ""}:${measured != null ? Math.round(measured) : "not measured"}`;
}

export function decideFloorArea(rooms: ExtractedRoom[], index: number, resolution: FieldResolution | undefined): FloorAreaDecision {
  const room = rooms[index];
  const check = room.floor_area_check;
  if (!check) return { sqft: room.floor_area_sqft, source: "unchecked", pending: false, decidedAt: null };
  if (check.status === "measured") return { sqft: check.measured_sqft, source: "measured", pending: false, decidedAt: null };
  const picked = Number(resolution?.final_value);
  if (!resolution || !(picked > 0)) return { sqft: null, source: "unchecked", pending: true, decidedAt: null };
  return {
    sqft: picked,
    source: same(picked, check.measured_sqft, 0.05) ? "measured" : "person",
    pending: false,
    decidedAt: resolution.resolved_at,
  };
}

type DrawingLike = { id: string; extraction_status: string; extracted_data: { rooms: ExtractedRoom[] } | null };
type Lookup = (tableName: string, recordId: string, fieldName: string) => FieldResolution | undefined;

function completedRooms(drawings: DrawingLike[]) {
  return drawings
    .filter((d) => d.extraction_status === "completed" && d.extracted_data)
    .flatMap((d) => d.extracted_data!.rooms.map((room, index) => ({ drawingId: d.id, rooms: d.extracted_data!.rooms, room, index })));
}

/** Rooms still waiting for a person. A room one drawing measured does not
 *  need a second answer because another drawing also lists it. */
export function pendingFloorAreas(
  drawings: DrawingLike[],
  isResolved: (drawingId: string, field: string) => boolean,
): { drawingId: string; index: number; name: string }[] {
  const all = completedRooms(drawings).filter((r) => r.room.floor_area_check);
  const settled = (r: (typeof all)[number]) =>
    r.room.floor_area_check!.status === "measured" || isResolved(r.drawingId, floorAreaReviewField(r.rooms, r.index));
  return all
    .filter((r) => !settled(r))
    .filter((r) => {
      if (r.room.floor_area_check!.measured_sqft != null) return true;
      return !all.some((o) => o.drawingId !== r.drawingId && nameKey(o.room.name) === nameKey(r.room.name) && settled(o));
    })
    .map((r) => ({ drawingId: r.drawingId, index: r.index, name: r.room.name }));
}

// ---- applying to a saved room --------------------------------------------

/** Should this decision replace the size saved on an existing room?
 *  `setByPersonAt`: when someone last typed a size on the room itself. */
export function shouldReplaceFloorArea(
  saved: { floor_area_sqft: number | null; net_area_sqft: number | null },
  decision: FloorAreaDecision,
  check: FloorAreaCheck | null | undefined,
  setByPersonAt: string | null,
): boolean {
  if (!check || decision.sqft == null || same(saved.floor_area_sqft, decision.sqft, 0.05)) return false;
  if (decision.decidedAt) return !setByPersonAt || new Date(decision.decidedAt) > new Date(setByPersonAt);
  if (setByPersonAt) return false;
  if (saved.floor_area_sqft == null) return true;
  // No record of who set it. Replace it only if it is clearly the app's own
  // number; anything else may have been typed before sizes were tracked.
  return same(saved.floor_area_sqft, check.ai_sqft) || same(saved.floor_area_sqft, saved.net_area_sqft);
}

/** Settled sizes that have not reached the saved rooms, so the load would
 *  still run on the old number. */
export function unappliedFloorAreas(
  drawings: DrawingLike[],
  savedRooms: { id: string; name: string; floor_area_sqft: number | null; net_area_sqft?: number | null }[],
  latest: Lookup,
): { name: string; from: number | null; to: number }[] {
  const all = completedRooms(drawings).map((r) => ({
    ...r,
    decision: decideFloorArea(r.rooms, r.index, latest("drawings", r.drawingId, floorAreaReviewField(r.rooms, r.index))),
  }));
  return savedRooms.flatMap((saved) => {
    if (savedRooms.filter((o) => nameKey(o.name) === nameKey(saved.name)).length > 1) return [];
    const matches = all.filter((r) => r.room.floor_area_check && r.decision.sqft != null && nameKey(r.room.name) === nameKey(saved.name));
    if (matches.some((r) => same(r.decision.sqft, saved.floor_area_sqft, 0.05))) return [];
    const typedAt = latest("rooms", saved.id, ROOM_AREA_FIELD)?.resolved_at ?? null;
    const due = matches.find((r) =>
      shouldReplaceFloorArea({ floor_area_sqft: saved.floor_area_sqft, net_area_sqft: saved.net_area_sqft ?? null }, r.decision, r.room.floor_area_check, typedAt),
    );
    return due ? [{ name: saved.name, from: saved.floor_area_sqft, to: due.decision.sqft! }] : [];
  });
}

/** Where a saved room's size came from, for display. */
export function floorAreaOrigin(
  saved: { floor_area_sqft: number | null; net_area_sqft: number | null },
  setByPerson: FieldResolution | undefined,
): string | null {
  if (saved.floor_area_sqft == null) return null;
  if (same(saved.net_area_sqft, saved.floor_area_sqft, 0.06)) return "Measured from plan";
  if (same(Number(setByPerson?.final_value ?? NaN), saved.floor_area_sqft, 0.05)) return "Set by hand";
  return "Not measured";
}
