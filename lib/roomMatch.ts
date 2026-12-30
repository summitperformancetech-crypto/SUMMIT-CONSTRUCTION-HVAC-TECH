// Match a measured region to the vision room list. Names are compared
// after floor suffixes are stripped; room_label_text counts as well as
// the name; matching is per sheet so page-7 STAIRS cannot overwrite
// page 6; a compound "A + B" region maps to its parts. Incompatible
// room categories (e.g. a closet and a bedroom, or a bathroom and a
// bedroom) can NEVER match each other, by name or by bounding box.
import { isWholeBuildingFloorPlanSheet, type ExtractedRoom, type ExtractedSheet } from "./drawingExtraction";

export function roomNameKey(name: string): string {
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

export function isClosetName(name: string): boolean {
  return /\b(?:closet|clo|w\.?i\.?c\.?)\b/i.test(name);
}

export type RoomCategory =
  | "closet"
  | "bath"
  | "bedroom"
  | "garage"
  | "porch"
  | "attic"
  | "stairs"
  | "kitchen"
  | "utility"
  | "hall"
  | "other";

export function roomCategory(name: string): RoomCategory {
  if (isClosetName(name)) return "closet";
  if (/\b(?:porch|patio|lanai|breezeway|deck|balcony|terrace)\b/i.test(name)) return "porch";
  if (/\b(?:garage|carport)\b/i.test(name)) return "garage";
  if (/\b(?:attic|crawl\s*space)\b/i.test(name)) return "attic";
  if (/\b(?:stairs?|stairwell)\b/i.test(name)) return "stairs";
  if (/\b(?:bath(?:room)?|powder|toilet|water\s*closet|vanity|hallbat)\b/i.test(name)) return "bath";
  if (/\b(?:bed(?:room)?|master\s*bed(?:room)?|suite)\b/i.test(name)) return "bedroom";
  if (/\b(?:kitchen)\b/i.test(name)) return "kitchen";
  if (/\b(?:utility|laundry)\b/i.test(name)) return "utility";
  if (/\b(?:hall(?:way)?|foyer|entry)\b/i.test(name)) return "hall";
  return "other";
}

/** True when two names can legitimately refer to the same space.
 *  A closet NEVER matches a non-closet; distinct functional room types
 *  (bedroom vs bath, garage vs bedroom, etc.) NEVER match. */
export function compatibleRoomNames(a: string, b: string): boolean {
  if (isClosetName(a) !== isClosetName(b)) return false;
  const ca = roomCategory(a);
  const cb = roomCategory(b);
  if (ca === cb) return true;
  if (ca === "other" || cb === "other") return true;
  return false;
}

export function roomKeys(room: { name: string; room_label_text?: string | null; label_text_exact?: string | null }): string[] {
  const raw = [room.name, room.room_label_text, room.label_text_exact].filter((v): v is string => !!v && v.trim().length > 0);
  const keys = new Set<string>();
  for (const value of raw) {
    // Strip trailing ceiling callouts or dimension lines from raw label text
    // e.g. "BEDROOM 3\n11'-4\" x 13'-4\"" or "UTILITY ROOM / 9'-0\" CLG"
    const firstLine = value.split(/\r?\n/)[0].replace(/\s*\/\s*\d+['"\-\s]*(?:CLG|CEILING).*$/i, "").trim();
    keys.add(roomNameKey(value));
    if (firstLine) keys.add(roomNameKey(firstLine));
    for (const part of firstLine.split(/\s*\+\s*/)) {
      const key = roomNameKey(part);
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

export function sheetNameForPage(sheets: ExtractedSheet[] | undefined, pageNumber: number): string | null {
  return sheets?.find((s) => s.page_number === pageNumber)?.name ?? null;
}

export function floorPlanSheetNamesFrom(sheets: ExtractedSheet[] | undefined): Set<string> | null {
  if (!sheets || sheets.length === 0) return null;
  const fps = sheets.filter((s) => isWholeBuildingFloorPlanSheet(s)).map((s) => s.name);
  return fps.length > 0 ? new Set(fps) : null;
}

export function isNonFloorPlanRoom(room: ExtractedRoom, floorPlanSheets: Set<string> | null): boolean {
  if (!floorPlanSheets || !room.source_sheet) return false;
  return !floorPlanSheets.has(room.source_sheet);
}

export function roomOnSheet(room: ExtractedRoom, sheetName: string | null, sheetId: string | null): boolean {
  if (sheetId && room.polygon_source_sheet_id) return room.polygon_source_sheet_id === sheetId;
  if (!sheetName || !room.source_sheet) return true;
  return room.source_sheet === sheetName;
}

function boxesOverlap(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function polygonBox(poly: [number, number][], pageWidthFt: number, pageHeightFt: number) {
  const xs = poly.map((p) => p[0] / pageWidthFt);
  const ys = poly.map((p) => p[1] / pageHeightFt);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export function findMeasuredRoomMatch(params: {
  rooms: ExtractedRoom[];
  measuredName: string;
  measuredLabels: string[];
  sheetName: string | null;
  sheetId: string | null;
  polygonFt?: [number, number][] | null;
  pageWidthFt?: number;
  pageHeightFt?: number;
}): number {
  const { rooms, measuredName, measuredLabels, sheetName, sheetId, polygonFt, pageWidthFt, pageHeightFt } = params;
  const keys = new Set(
    [measuredName, ...measuredLabels].flatMap((label) => {
      const parts = label.split(/\s*\+\s*/);
      return [roomNameKey(label), ...parts.map(roomNameKey)];
    }),
  );
  const candidates = rooms
    .map((room, index) => ({ room, index }))
    .filter(({ room }) => roomOnSheet(room, sheetName, sheetId) && compatibleRoomNames(measuredName, room.name));

  const nameHits = candidates.filter(({ room }) => roomKeys(room).some((k) => keys.has(k)));
  if (nameHits.length === 1) return nameHits[0].index;
  if (nameHits.length > 1) {
    const exact = nameHits.find(({ room }) => roomNameKey(room.name) === roomNameKey(measuredName));
    if (exact) return exact.index;
  }

  // Only allow spatial fallback when the category is compatible AND the
  // measured region has no strong typed category mismatch (e.g. never let
  // a closet or bathroom steal a bedroom via a coarse vision box).
  if (polygonFt && pageWidthFt && pageHeightFt && !isClosetName(measuredName)) {
    const measured = polygonBox(polygonFt, pageWidthFt, pageHeightFt);
    const measuredArea = (measured.x1 - measured.x0) * (measured.y1 - measured.y0);
    let best = -1;
    let bestIou = 0;
    for (const { room, index } of candidates) {
      const pos = room.room_position;
      if (pos?.x_norm == null || pos.y_norm == null || pos.width_norm == null || pos.height_norm == null) continue;
      // Do not spatially match two rooms with different explicit room numbers
      // (e.g. Bedroom 3 vs Bedroom 4).
      const mNum = measuredName.match(/#?(\d+)/)?.[1];
      const rNum = room.name.match(/#?(\d+)/)?.[1];
      if (mNum && rNum && mNum !== rNum) continue;
      const box = {
        x0: pos.x_norm,
        y0: pos.y_norm,
        x1: pos.x_norm + pos.width_norm,
        y1: pos.y_norm + pos.height_norm,
      };
      if (!boxesOverlap(measured, box)) continue;
      const inter =
        Math.max(0, Math.min(measured.x1, box.x1) - Math.max(measured.x0, box.x0)) *
        Math.max(0, Math.min(measured.y1, box.y1) - Math.max(measured.y0, box.y0));
      const boxArea = (box.x1 - box.x0) * (box.y1 - box.y0);
      const iou = inter / Math.max(measuredArea + boxArea - inter, 1e-9);
      if (iou > bestIou && iou >= 0.35) {
        bestIou = iou;
        best = index;
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}
