// Match a measured region to the vision room list. Names are compared
// after floor suffixes are stripped; room_label_text counts as well as
// the name; matching is per sheet so page-7 STAIRS cannot overwrite
// page 6; a compound "A + B" region maps to its parts; if names miss,
// fall back to overlap with the vision room_position box.
import type { ExtractedRoom, ExtractedSheet } from "./drawingExtraction";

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

export function roomKeys(room: { name: string; room_label_text?: string | null; label_text_exact?: string | null }): string[] {
  const raw = [room.name, room.room_label_text, room.label_text_exact].filter((v): v is string => !!v && v.trim().length > 0);
  const keys = new Set<string>();
  for (const value of raw) {
    keys.add(roomNameKey(value));
    for (const part of value.split(/\s*\+\s*/)) {
      const key = roomNameKey(part);
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

export function sheetNameForPage(sheets: ExtractedSheet[] | undefined, pageNumber: number): string | null {
  return sheets?.find((s) => s.page_number === pageNumber)?.name ?? null;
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
    .filter(({ room }) => roomOnSheet(room, sheetName, sheetId));

  const nameHits = candidates.filter(({ room }) => roomKeys(room).some((k) => keys.has(k)));
  if (nameHits.length === 1) return nameHits[0].index;
  if (nameHits.length > 1) {
    const exact = nameHits.find(({ room }) => roomNameKey(room.name) === roomNameKey(measuredName));
    if (exact) return exact.index;
  }

  if (polygonFt && pageWidthFt && pageHeightFt) {
    const measured = polygonBox(polygonFt, pageWidthFt, pageHeightFt);
    let best = -1;
    let bestArea = 0;
    for (const { room, index } of candidates) {
      const pos = room.room_position;
      if (pos?.x_norm == null || pos.y_norm == null || pos.width_norm == null || pos.height_norm == null) continue;
      const box = {
        x0: pos.x_norm,
        y0: pos.y_norm,
        x1: pos.x_norm + pos.width_norm,
        y1: pos.y_norm + pos.height_norm,
      };
      if (!boxesOverlap(measured, box)) continue;
      const area = Math.max(0, Math.min(measured.x1, box.x1) - Math.max(measured.x0, box.x0)) *
        Math.max(0, Math.min(measured.y1, box.y1) - Math.max(measured.y0, box.y0));
      if (area > bestArea) {
        bestArea = area;
        best = index;
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}
