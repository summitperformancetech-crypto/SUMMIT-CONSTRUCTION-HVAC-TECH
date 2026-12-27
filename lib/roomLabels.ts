// Finds room names on a plan sheet and decides which traced room each one
// belongs to. A name belongs to a room only if its CENTER is inside the
// room's outline - never by nearness, which reads through walls.
//
// Two sources, best first:
//   - real text in the PDF (no OCR needed)
//   - lettering drawn as line strokes, clustered per layer; a caller
//     supplies the OCR
import { findTextRuns, type NormSegment } from "./pdfRoomGeometry";
import type { PlanLine, PlanVectors, Pt } from "./planVectors";

export type NormBox = { x0: number; y0: number; x1: number; y1: number };

const NAME_WORDS =
  /\b(BED ?ROOMS?|BATH ?ROOMS?|BATH|KITCHEN|LIVING|DINING|FAMILY|GREAT|DEN|OFFICE|STUDY|LIBRARY|FOYER|ENTRY|HALL(WAY)?|CLOSET|CLO\.?|PANTRY|LAUNDRY|UTILITY|MUD ?ROOM|POWDER|GARAGE|STORAGE|ATTIC|BONUS|GAME|MEDIA|LOFT|STAIRS?|PORCH|PATIO|NOOK|BREAKFAST|MECHANICAL|MECH\.?|WC|W\.C\.|TOILET|LINEN|SUITE|MASTER|GUEST|NURSERY|GYM|ROOM|RM\.?|WET BAR|SUN ?ROOM|SAUNA|SPA|WINE|THEATER|EXERCISE|CRAFT|VESTIBULE|LOBBY|SHOP|WORKSHOP)(?![A-Z])/i;

const FIXTURE_NOTE = /^(SHLVS?\.?|SHELVES|SHELF|KNEE( SPACE)?|SPACE|DRYER|WASHER|SINK|TUB|SHOWER|BENCH|CAB(INET)?S?)\.?$/i;

const ABBREVIATIONS = new Set([
  "CLG", "DRY", "REF", "DW", "TYP", "EQ", "DN", "MIN", "MAX", "ABV", "BLW", "FP", "WASH", "CL", "CEILING", "HDR", "HEADER",
]);

const isTag = (t: string) => /^\d+[A-Za-z]?\s*\/\s*[A-Za-z]?\d/.test(t);
const isMeasurement = (t: string) => /\d\s*['′’"″]/.test(t) || /\b(CLG|CEILING|HDR|S\.?F\.?|SQ)\b\.?/i.test(t);

export function looksLikeRealRoomName(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || isTag(t)) return false;
  if (/^(WC|W\.C\.)$/i.test(t)) return true;
  return (t.match(/[A-Za-z]{3,}/g) ?? []).some((w) => !ABBREVIATIONS.has(w.toUpperCase()));
}

/** Removes ceiling heights, dimensions and sheet tags from an OCR'd label
 *  block and joins what is left ("MASTER / BEDROOM / 10'-0\" CLG." ->
 *  "MASTER BEDROOM"). Spelling and "#" are kept exactly. "" if no name. */
export function nameFromLabelText(text: string): string {
  const name = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !isTag(l) && !isMeasurement(l))
    .join(" ");
  return looksLikeRealRoomName(name) ? name : "";
}

function inside(x: number, y: number, p: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}

type Block = { text: string; size: number; x0: number; y0: number; x1: number; y1: number };

/** Joins stacked lines of the same lettering size into one label. */
function stack(items: Block[]): Block[] {
  const out: Block[] = [];
  for (const t of [...items].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const above = out.find(
      (o) =>
        Math.abs(o.size - t.size) < 0.1 * t.size &&
        t.y0 - o.y1 < 0.6 * t.size && t.y0 - o.y1 > -0.6 * t.size &&
        Math.min(o.x1, t.x1) - Math.max(o.x0, t.x0) > 0.3 * Math.min(o.x1 - o.x0, t.x1 - t.x0),
    );
    if (above) {
      above.text += ` ${t.text}`;
      above.x0 = Math.min(above.x0, t.x0); above.x1 = Math.max(above.x1, t.x1); above.y1 = Math.max(above.y1, t.y1);
    } else out.push({ ...t });
  }
  return out;
}

/** Room names from the PDF's own text, one list per room polygon. */
export function namesFromPdfText(plan: PlanVectors, rooms: Pt[][]): string[][] {
  const perRoom: Block[][] = rooms.map(() => []);
  for (const t of plan.texts) {
    const i = rooms.findIndex((r) => inside((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2, r));
    if (i >= 0) perRoom[i].push({ ...t });
  }
  const isName = (t: Block) => !isMeasurement(t.text) && looksLikeRealRoomName(t.text);
  // the sheet's room-name lettering size: the largest size that several
  // recognizable room names share
  const bySize = new Map<number, number>();
  for (const t of perRoom.flat()) {
    if (isName(t) && NAME_WORDS.test(t.text)) bySize.set(Math.round(t.size), (bySize.get(Math.round(t.size)) ?? 0) + 1);
  }
  const nameSize = Math.max(0, ...[...bySize].filter(([, n]) => n >= Math.min(3, Math.max(...bySize.values()))).map(([s]) => s));

  return perRoom.map((items) => {
    const big = stack(items.filter((t) => isName(t) && t.size > 0.9 * nameSize));
    // small rooms are often named in smaller lettering, but so are notes
    // and fixtures, so there the words must be a known kind of room
    const labels = big.length ? big : stack(items.filter((t) => isName(t) && t.text.length <= 24 && NAME_WORDS.test(t.text)));
    return dedupe(labels.map((l) => l.text));
  });
}

/** All of the PDF's own text inside each room, for ceiling notes. */
export function textInRooms(plan: PlanVectors, rooms: Pt[][]): string[][] {
  return rooms.map((r) => plan.texts.filter((t) => inside((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2, r)).map((t) => t.text));
}

export function dedupe(names: string[]): string[] {
  const seen = new Set<string>();
  return names.filter((n) => {
    const key = n.toUpperCase().replace(/\s+/g, " ").trim();
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

export type LabelCrops = {
  /** boxes to OCR for each room, normalized page space. */
  perRoom: NormBox[][];
  /** the strokes to draw for those boxes: the room-name layer alone when
   *  the drafter kept one, so nothing else shows up in the picture. */
  strokes: PlanLine[];
};

/** Lettering drawn as strokes, grouped into label-sized boxes per room. */
export function labelCrops(plan: PlanVectors, rooms: Pt[][]): LabelCrops {
  const { widthPt: W, heightPt: H } = plan;
  const dedicated = plan.lines.filter((l) => /(ROOM|RM)S?[ _-]*(NAME|TAG|LABEL|TEXT)/.test(l.layer));
  const lettering = dedicated.length
    ? dedicated
    : plan.lines.filter((l) => !/DIM|WALL|DOOR|WIND|PLUMB|FIXT|CABINET|HATCH|STAIR|TITLE/.test(l.layer));
  const segs: NormSegment[] = lettering.map((l) => ({
    x1: l.x1 / W, y1: l.y1 / H, x2: l.x2 / W, y2: l.y2 / H, widthPx: 1, gray: dedicated.length ? 0 : l.tone,
  }));
  const perRoom: NormBox[][] = rooms.map(() => []);
  for (const run of findTextRuns(segs, dedicated.length ? { minSegCount: 4, minRunDiagFrac: 0.002 } : {})) {
    const b = run.bbox;
    const i = rooms.findIndex((r) => inside(((b.x0 + b.x1) / 2) * W, ((b.y0 + b.y1) / 2) * H, r));
    if (i >= 0) perRoom[i].push({ ...b });
  }
  return { perRoom: perRoom.map((boxes) => (dedicated.length ? joinNear(boxes, 8, W, H) : boxes)), strokes: lettering };
}

/** Joins boxes that sit within `gapPt` of each other, so one label cut
 *  into pieces by the clustering is read whole. */
export function joinNear(boxes: NormBox[], gapPt: number, W: number, H: number): NormBox[] {
  const out = boxes.map((b) => ({ ...b }));
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < out.length && !changed; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const [a, b] = [out[i], out[j]];
        if (Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1) > gapPt / W || Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) > gapPt / H) continue;
        out[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
        out.splice(j, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/** Keeps real room names and drops shelf, fixture and appliance notes that
 *  share the room. A closet marked only "LINEN" keeps that name. */
export function chooseNames(texts: string[]): string[] {
  const names = dedupe(texts.map(nameFromLabelText).filter(Boolean)).filter((n) => !FIXTURE_NOTE.test(n));
  const rooms = names.filter((n) => NAME_WORDS.test(n) && !/^LINEN\.?$/i.test(n));
  return rooms.length ? rooms : names;
}
