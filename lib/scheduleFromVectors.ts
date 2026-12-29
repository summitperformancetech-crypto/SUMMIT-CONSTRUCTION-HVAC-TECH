// Extracts window and door schedules directly from PDF vector text (including
// AutoCAD SHX annotation text where superscript inches repeat the trailing
// description). Pure — operates on PlanText arrays from lib/planVectors.ts.
import type { PlanText } from "./planVectors";
import type { ExtractedDoorScheduleEntry, ExtractedWindowScheduleEntry } from "./drawingExtraction";

export type VectorScheduleResult = {
  windows: ExtractedWindowScheduleEntry[];
  doors: ExtractedDoorScheduleEntry[];
};

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Decode AutoCAD SHX stacked-superscript size strings such as:
 *    "3 6  S.H. @ 8'-0\" HDR.06  S.H. @ 8'-0\" HDR.0 S.H. @ 8'-0\" HDR."
 *  -> { size: "3'-0\" x 6'-0\"", description: "S.H. @ 8'-0\" HDR.", mult: 1 }
 *  Also handles standard "3'-0\" x 6'-0\" S.H." or "3060 S.H." strings. */
export function decodeScheduleDescription(raw: string): {
  size: string | null;
  description: string;
} {
  const s = raw.trim();
  // AutoCAD SHX superscript repetition:
  //   [mult-]W_ft H_ft <desc> W_in H_ft <desc> H_in <desc>
  const shx = s.match(
    /^(?:(\d+)\s*-\s*)?(\d{1,2})\s+(\d{1,2})\s+(.+?)\s*(\d{1,2})\3\s+\4\s*(\d{1,2})\s+/i,
  );
  if (shx) {
    const mult = shx[1] ? Number(shx[1]) : 1;
    const wFt = Number(shx[2]);
    const hFt = Number(shx[3]);
    const desc = norm(shx[4]);
    const wIn = Number(shx[5]);
    const hIn = Number(shx[6]);
    if (wFt > 0 && hFt > 0 && wIn < 12 && hIn < 12) {
      const prefix = mult > 1 ? `${mult}-` : "";
      return {
        size: `${prefix}${wFt}'-${wIn}" x ${hFt}'-${hIn}"`,
        description: desc,
      };
    }
  }

  // Standard feet-inches format: e.g. "3'-0\" x 6'-0\" SINGLE HUNG" or "PAIR 3'-0\" x 4'-0\""
  const std = s.match(
    /(?:(\d+)\s*-\s*)?(\d{1,2})'\s*-?\s*(\d{1,2})"?\s*[xX×]\s*(\d{1,2})'\s*-?\s*(\d{1,2})"?/,
  );
  if (std) {
    const prefix = std[1] ? `${std[1]}-` : "";
    const size = `${prefix}${std[2]}'-${std[3]}" x ${std[4]}'-${std[5]}"`;
    const desc = norm(s.replace(std[0], ""));
    return { size, description: desc || s };
  }

  // 4-digit architectural shorthand: e.g. "3060 S.H." or "2-3040 S.H."
  const code = s.match(/^(?:(\d+)\s*-\s*)?(\d{1,2})(\d)(\d)(\d)(?:\s+(.*))?$/);
  if (code) {
    const prefix = code[1] ? `${code[1]}-` : "";
    const size = `${prefix}${code[2]}'-${code[3]}" x ${code[4]}'-${code[5]}"`;
    return { size, description: norm(code[6] ?? "") };
  }

  return { size: null, description: norm(s) };
}

type TableHeader = {
  kind: "window" | "door";
  descX: number;
  headerY: number;
  markX: number;
  qtyX: number | null;
};

function findTableHeaders(texts: PlanText[]): TableHeader[] {
  const headers: TableHeader[] = [];
  for (const t of texts) {
    const up = norm(t.text).toUpperCase();
    const kind: "window" | "door" | null =
      up === "WINDOW DESCRIPTION" || up === "WINDOW SCHEDULE"
        ? "window"
        : up === "DOOR DESCRIPTION" || up === "DOOR SCHEDULE"
          ? "door"
          : null;
    if (!kind) continue;
    const hy = (t.y0 + t.y1) / 2;
    const sameRow = texts.filter((o) => Math.abs((o.y0 + o.y1) / 2 - hy) < 18 && o.x0 < t.x0);
    const markHdr = sameRow.find((o) => /^(NO\.?|MARK|SYM\.?|TAG)$/i.test(norm(o.text)));
    const qtyHdr = sameRow.find((o) => /^(QTY\.?|COUNT)$/i.test(norm(o.text)));
    headers.push({
      kind,
      descX: t.x0,
      headerY: hy,
      markX: markHdr ? (markHdr.x0 + markHdr.x1) / 2 : t.x0 - 45,
      qtyX: qtyHdr ? (qtyHdr.x0 + qtyHdr.x1) / 2 : t.x0 - 20,
    });
  }
  return headers.sort((a, b) => a.headerY - b.headerY);
}

export function extractSchedulesFromTexts(texts: PlanText[]): VectorScheduleResult {
  const headers = findTableHeaders(texts);
  if (headers.length === 0) return { windows: [], doors: [] };

  const windows: ExtractedWindowScheduleEntry[] = [];
  const doors: ExtractedDoorScheduleEntry[] = [];

  for (let hi = 0; hi < headers.length; hi++) {
    const h = headers[hi];
    // Stop before the next table header below this one in the same column band
    const nextBelow = headers
      .slice(hi + 1)
      .find((o) => Math.abs(o.descX - h.descX) < 120 && o.headerY > h.headerY + 20);
    const yMin = h.headerY + 8;
    const yMax = nextBelow ? nextBelow.headerY - 8 : h.headerY + 500;

    // Candidate description cells aligned with descX
    const descCells = texts
      .filter((t) => {
        const cy = (t.y0 + t.y1) / 2;
        return cy > yMin && cy < yMax && Math.abs(t.x0 - h.descX) < 25 && t.text.trim().length >= 5;
      })
      .sort((a, b) => a.y0 - b.y0);

    for (const d of descCells) {
      const cy = (d.y0 + d.y1) / 2;
      const rowCells = texts.filter((o) => o !== d && Math.abs((o.y0 + o.y1) / 2 - cy) < 10);
      const markCell = rowCells
        .filter((o) => Math.abs((o.x0 + o.x1) / 2 - h.markX) < 18)
        .sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - h.markX) - Math.abs((b.x0 + b.x1) / 2 - h.markX))[0];
      if (!markCell) continue;
      const mark = norm(markCell.text).toUpperCase();
      if (!/^[A-Z0-9]{1,3}$/.test(mark)) continue;

      const qtyCell = h.qtyX != null
        ? rowCells
            .filter((o) => o !== markCell && Math.abs((o.x0 + o.x1) / 2 - h.qtyX!) < 18)
            .sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - h.qtyX!) - Math.abs((b.x0 + b.x1) / 2 - h.qtyX!))[0]
        : null;
      const qtyNum = qtyCell && /^\d+$/.test(norm(qtyCell.text)) ? Number(norm(qtyCell.text)) : null;

      const { size, description } = decodeScheduleDescription(d.text);
      if (!size) continue;

      if (h.kind === "window") {
        if (!windows.some((w) => w.mark === mark)) {
          windows.push({
            mark,
            size,
            description,
            quantity: qtyNum,
            plan_tag_count: null,
            elevation_tag_count: null,
            unresolved: false,
            reason: null,
          });
        }
      } else {
        if (!doors.some((dr) => dr.mark === mark)) {
          doors.push({
            mark,
            size,
            description,
            quantity: qtyNum,
            plan_tag_count: null,
            unresolved: false,
            reason: null,
          });
        }
      }
    }
  }

  return { windows, doors };
}
