// Takeoff-pipeline v2, Stages 3-6: turns one floor-plan sheet whose scale
// Stage 2 has CONFIRMED into named rooms with measured areas.
//
//   outlines  lib/vectorRoomTracer.ts (exact wall shapes, no pixels)
//   names     lib/roomLabels.ts (real PDF text first, OCR only if needed)
//   walls     lib/exteriorWalls.ts (outside walls, windows and doors)
//
// Rules this file keeps:
//   - a sheet whose walls cannot be read returns NO areas, with a reason
//   - a name counts only if its center is inside the outline
//   - two names in one open space stay ONE region with the total area; the
//     app never invents a dividing line
//   - confidence comes from checking against the sheet's printed area
//
// This replaced a flood-fill on a pixel grid (discoverRooms), which guessed
// walls from line pairs and used page-fraction limits. It measured a 531 sf
// garage as 250 sf and called it confirmed.
//
// Pure except for the injected `ocr` callback.
import type { PlanVectors, Pt } from "./planVectors";
import { traceRooms } from "./vectorRoomTracer";
import { chooseNames, labelCrops, namesFromPdfText, textInRooms, type NormBox } from "./roomLabels";
import { ceilingFromText, fitOpenings, measureExteriorWalls, sizesOnPlan, tagsFromText, tagSymbols, type OpeningSchedule, type RoomWalls } from "./exteriorWalls";
import { strokesToPngDataUri } from "./strokeImage";

export type GeometryRoomResult = {
  /** the label exactly as OCR'd - Stage 6's verbatim requirement. */
  name: string;
  /** closed ring, real feet (page-relative origin, not geo-referenced). */
  polygonFt: [number, number][];
  netAreaSqft: number;
  grossAreaSqft: number;
  perimeterFt: number;
  pinNorm: [number, number];
  /** every room name found inside this outline. More than one means open
   *  space with no wall between them: the area is the TOTAL for all of
   *  them, and a person decides where one ends and the next begins. */
  labels: string[];
  sourceRegionLabelCount: number;
  /** 0.9 only when the sheet's printed area agrees with the traced one;
   *  see sheetCheck. Never a constant. */
  confidence: number;
  /** why a person should confirm this area, null when nothing is in doubt. */
  reviewReason: string | null;
  /** outside walls, windows and doors by side of the PAGE; null for a
   *  space that is not heated. */
  walls: RoomWalls | null;
  unheated: boolean;
  /** its name says garage or attic, so "unheated" needs no confirming. */
  namedUnheated: boolean;
  /** ceiling height printed in the room, null when vaulted or not given. */
  ceilingFt: number | null;
};

export type WallSegmentResult = {
  startXNorm: number;
  startYNorm: number;
  endXNorm: number;
  endYNorm: number;
  startXFt: number;
  startYFt: number;
  endXFt: number;
  endYFt: number;
  /** inches, from the wall's own drawn outline. */
  thicknessIn: number | null;
  wallType: "exterior" | "interior" | "unknown";
  orientationDeg: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
};

export type RoomGeometryStageResult = {
  rooms: GeometryRoomResult[];
  wallSegments: WallSegmentResult[];
  /** human-readable notes for cases Stage 6 says must be UNRESOLVED (no
   *  label found on a real room-shaped region; a compound region split
   *  and flagged as a possible merge) - the caller surfaces these the
   *  same way every other unresolved reason in this app is surfaced. */
  unresolvedNotes: string[];
  /** area inside the outside face of framing, null when not traced. */
  shellSqft: number | null;
  sheetCheck: SheetCheck;
};

export type SheetCheck = { status: "pass" | "warn" | "fail" | "unchecked"; printedSqft: number | null; differencePct: number | null };

// Exported (not just used internally) so these can be unit-tested in
// isolation, independent of the end-to-end regression fixture in
// roomGeometryPipeline.test.mts - see lib/__tests__/roomGeometryMath.test.mts.
export function polygonAreaFt(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  }
  return Math.abs(a) / 2;
}

export function perimeterFt(poly: [number, number][]): number {
  let p = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    p += Math.hypot(poly[i][0] - poly[j][0], poly[i][1] - poly[j][1]);
  }
  return p;
}

export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Used only for the gross-area approximation below.
const DEFAULT_WALL_THICKNESS_FT = 0.42;
/** Smaller unnamed gaps are wall chases, not rooms. */
const MIN_UNNAMED_SQFT = 6;

/** A point inside the outline, away from its edges, for the room pin. */
export function pinInside(poly: Pt[]): Pt {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best: Pt = poly[0];
  let bestDist = -1;
  const N = 24;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x = x0 + ((i + 0.5) / N) * (x1 - x0);
      const y = y0 + ((j + 0.5) / N) * (y1 - y0);
      if (!pointInPolygon(x, y, poly)) continue;
      let d = Infinity;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
        const [ax, ay, bx, by] = [...poly[a], ...poly[b]];
        const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
        d = Math.min(d, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)));
      }
      if (d > bestDist) { bestDist = d; best = [x, y]; }
    }
  }
  return best;
}

// Compares the traced outside-of-framing area with the set's printed area
// table. Runs only when it is clear which printed rows belong to this sheet:
// the sheet holds the garage, and the table has exactly one main living row
// and one garage row. Anything less certain stays "unchecked" - trying every
// combination of rows would find a match by luck.
export function checkPrintedArea(
  shellSqft: number,
  roomNames: string[],
  printed: { label: string; sqft: number | null }[],
): SheetCheck {
  const none: SheetCheck = { status: "unchecked", printedSqft: null, differencePct: null };
  if (!roomNames.some((n) => /GARAGE/i.test(n))) return none;
  const rows = printed.filter((r) => r.sqft != null && r.sqft > 0 && !/TOTAL|BONUS|PORCH|PATIO|ATTIC|SECOND|2ND|UPPER/i.test(r.label));
  const living = rows.filter((r) => /LIVING|A\/?C\b|HEATED|CONDITIONED/i.test(r.label));
  const garage = rows.filter((r) => /GARAGE/i.test(r.label));
  const storage = rows.filter((r) => /STORAGE|MECH/i.test(r.label));
  if (living.length !== 1 || garage.length !== 1 || storage.length > 1) return none;
  const printedSqft = [...living, ...garage, ...storage].reduce((s, r) => s + r.sqft!, 0);
  const differencePct = ((shellSqft - printedSqft) / printedSqft) * 100;
  const off = Math.abs(differencePct);
  return { status: off <= 1 ? "pass" : off <= 3 ? "warn" : "fail", printedSqft, differencePct };
}

const CONFIDENCE = { pass: 0.9, warn: 0.8, unchecked: 0.7, fail: 0.5 } as const;

export async function runRoomGeometryStage(params: {
  plan: PlanVectors;
  /** Stage 2's confirmed scale, feet per PDF point. */
  agreedRatioFeetPerPoint: number;
  /** Reads one label picture (PNG data URI). Returns "" when nothing is
   *  legible, never throws. Not called when the PDF holds its lettering as
   *  real text. */
  ocr: (pngDataUri: string) => Promise<string>;
  /** the set's printed area table, when it has one. */
  printedAreas?: { label: string; sqft: number | null }[];
  /** the set's window and door schedules. */
  schedule?: OpeningSchedule;
}): Promise<RoomGeometryStageResult> {
  const { plan, agreedRatioFeetPerPoint: fpp, ocr, printedAreas = [], schedule = [] } = params;
  const { widthPt: W, heightPt: H } = plan;

  const traced = traceRooms(plan, fpp);
  if (traced.status === "unresolved") {
    return {
      rooms: [], wallSegments: [], shellSqft: null,
      sheetCheck: { status: "unchecked", printedSqft: null, differencePct: null },
      unresolvedNotes: [`rooms were not measured on this sheet: ${traced.reason}. Measure them by hand; no areas were guessed.`],
    };
  }

  const unresolvedNotes: string[] = [];
  const polys = traced.rooms.map((r) => r.polygon);
  const names = namesFromPdfText(plan, polys);
  const notesInRoom = textInRooms(plan, polys);
  // Lettering drawn as line strokes has to be read as a picture. One crop per
  // whole label, tried twice before asking a person.
  if (names.every((n) => n.length === 0)) {
    const { perRoom, strokes } = labelCrops(plan, polys);
    const read = async (i: number) => {
      const texts = await Promise.all(perRoom[i].map((b) => ocr(strokesToPngDataUri(plan, strokes, pad(b, W, H)))));
      notesInRoom[i].push(...texts);
      return chooseNames(texts);
    };
    for (let i = 0; i < perRoom.length; i++) {
      if (!perRoom[i].length) continue;
      names[i] = await read(i);
      if (!names[i].length && traced.rooms[i].areaSqft >= MIN_UNNAMED_SQFT) names[i] = await read(i);
    }
  }

  const outside = measureExteriorWalls({ traced, names, feetPerPoint: fpp, lines: plan.lines });
  const written = sizesOnPlan(plan);
  const marks = new Set(schedule.map((s) => s.mark));
  const typed = tagsFromText(plan, marks);
  const tags = [...typed.tags, ...written.tags];
  if (!tags.length && marks.size) {
    const lettering = plan.lines.filter((l) => !/DIM/.test(l.layer));
    await Promise.all(
      tagSymbols(plan, traced.shell, fpp).map(async ([x0, y0, x1, y1]) => {
        const box = pad({ x0: x0 / W, y0: y0 / H, x1: x1 / W, y1: y1 / H }, W, H, 2);
        const text = (await ocr(strokesToPngDataUri(plan, lettering, box))).trim().toUpperCase();
        if (marks.has(text)) tags.push({ text, x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
      }),
    );
  }
  fitOpenings(outside.rooms, outside.openings, [...schedule, ...written.schedule], tags, fpp, traced);
  unresolvedNotes.push(...outside.notes);
  const high = typed.high.map((t) => t.text).filter((m) => schedule.find((s) => s.mark === m)?.kind === "window");
  if (high.length) {
    const list = [...new Set(high)].map((m) => `${m} (${high.filter((x) => x === m).length})`).join(", ");
    unresolvedNotes.push(`high windows marked ABOVE are not counted: ${list} - add their glass to any heated room they light`);
  }

  const sheetCheck = checkPrintedArea(traced.shellSqft, names.flat(), printedAreas);
  const shell = Math.round(traced.shellSqft).toLocaleString("en-US");
  if (sheetCheck.printedSqft != null && sheetCheck.status !== "pass") {
    unresolvedNotes.push(
      `traced ${shell} sf to the outside of framing, but the set prints ${sheetCheck.printedSqft.toLocaleString("en-US")} sf (${sheetCheck.differencePct!.toFixed(1)}% off) - check these rooms before using them`,
    );
  } else if (sheetCheck.status === "unchecked") {
    unresolvedNotes.push(`traced ${shell} sf to the outside of framing - compare it with the area printed for this floor, the app could not match it to one`);
  }

  // A door swing or stair can make the tracer cut one room in two. The piece
  // without the label comes out unnamed, and the sheet total still passes, so
  // a room that opens into an unnamed space is never confirmed on its own.
  const regionAt = (x: number, y: number) => polys.findIndex((p) => pointInPolygon(x, y, p));
  const maybeSplit = new Map<number, Set<number>>();
  for (const { box: [x0, y0, x1, y1], axis } of traced.openings) {
    const [cx, cy, step] = [(x0 + x1) / 2, (y0 + y1) / 2, 0.3 / fpp];
    const [a, b] = axis === "h" ? [regionAt(cx, y0 - step), regionAt(cx, y1 + step)] : [regionAt(x0 - step, cy), regionAt(x1 + step, cy)];
    for (const [named, blank] of [[a, b], [b, a]]) {
      if (named >= 0 && blank >= 0 && names[named].length && !names[blank].length) {
        maybeSplit.set(named, (maybeSplit.get(named) ?? new Set()).add(blank));
      }
    }
  }

  const rooms: GeometryRoomResult[] = [];
  traced.rooms.forEach((room, i) => {
    const pin = pinInside(room.polygon);
    const area = room.areaSqft;
    if (!names[i].length) {
      if (area >= MIN_UNNAMED_SQFT) {
        unresolvedNotes.push(`unnamed space of ${area.toFixed(0)} sf at (${(pin[0] / W).toFixed(3)}, ${(pin[1] / H).toFixed(3)}) - needs a human name`);
      }
      return;
    }
    const doubts: string[] = [];
    if (names[i].length > 1) doubts.push("it is one open space with more than one room name");
    if (maybeSplit.has(i)) {
      const pieces = [...maybeSplit.get(i)!].map((k) => `${traced.rooms[k].areaSqft.toFixed(0)} sf`).join(" and ");
      doubts.push(`it opens into an unnamed space of ${pieces} that may be part of it`);
    }
    if (sheetCheck.status === "unchecked") doubts.push("this floor's total could not be matched to a printed area");
    else if (sheetCheck.status !== "pass") doubts.push(`this floor's total is ${Math.abs(sheetCheck.differencePct!).toFixed(1)}% off the printed area`);
    const polygonFt = room.polygon.map(([x, y]): [number, number] => [x * fpp, y * fpp]);
    const perim = perimeterFt(polygonFt);
    rooms.push({
      name: names[i].join(" / "),
      labels: names[i],
      polygonFt,
      netAreaSqft: area,
      // net plus half a standard wall around the edge - an approximation
      grossAreaSqft: area + perim * (DEFAULT_WALL_THICKNESS_FT / 2),
      perimeterFt: perim,
      pinNorm: [pin[0] / W, pin[1] / H],
      sourceRegionLabelCount: names[i].length,
      confidence: names[i].length > 1 || maybeSplit.has(i) ? Math.min(0.6, CONFIDENCE[sheetCheck.status]) : CONFIDENCE[sheetCheck.status],
      reviewReason: doubts.length ? doubts.join("; ") : null,
      walls: outside.rooms[i],
      unheated: outside.unheated.has(i),
      namedUnheated: names[i].some((n) => /GARAGE|CARPORT|ATTIC/i.test(n)),
      ceilingFt: ceilingFromText(notesInRoom[i]),
    });
    if (!outside.unheated.has(i) && notesInRoom[i].some((t) => /VAULT|SLOP|CATHEDRAL|BARREL|TWO.?STORY|2.?STORY/i.test(t))) {
      unresolvedNotes.push(`${names[i].join(" / ")} has a vaulted, sloped or two-story ceiling - enter its average height on the room`);
    }
    if (maybeSplit.has(i)) {
      const pieces = [...maybeSplit.get(i)!].map((k) => `${traced.rooms[k].areaSqft.toFixed(0)} sf`).join(" and ");
      unresolvedNotes.push(`${names[i].join(" / ")} measures ${area.toFixed(0)} sf and opens into an unnamed space of ${pieces} - check whether that is part of the same room`);
    }
    if (names[i].length > 1) {
      unresolvedNotes.push(`${names[i].join(" and ")} share one open space of ${area.toFixed(0)} sf with no wall between them - set how it divides`);
    }
  });
  if (traced.untraced.length) {
    unresolvedNotes.push(`${traced.untraced.length} separate group(s) of walls on this sheet were not measured - check for a second plan or a detached area`);
  }

  // Wall type: a room on both sides is interior, anything else exterior.
  const inRoom = (x: number, y: number) => polys.some((p) => pointInPolygon(x, y, p));
  const wallSegments = traced.walls
    .filter(([a, b, c, d]) => Math.max(c - a, d - b) * fpp >= 0.5)
    .map(([x0, y0, x1, y1]): WallSegmentResult => {
      const flat = x1 - x0 >= y1 - y0;
      const thick = flat ? y1 - y0 : x1 - x0;
      const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const off = thick / 2 + 0.25 / fpp;
      const side = (sign: number) =>
        [0.2, 0.5, 0.8].some((t) => (flat ? inRoom(x0 + t * (x1 - x0), cy + sign * off) : inRoom(cx + sign * off, y0 + t * (y1 - y0))));
      const [sx, sy, ex, ey] = flat ? [x0, cy, x1, cy] : [cx, y0, cx, y1];
      return {
        startXNorm: sx / W, startYNorm: sy / H, endXNorm: ex / W, endYNorm: ey / H,
        startXFt: sx * fpp, startYFt: sy * fpp, endXFt: ex * fpp, endYFt: ey * fpp,
        thicknessIn: thick * fpp * 12,
        wallType: side(1) && side(-1) ? "interior" : "exterior",
        orientationDeg: flat ? 0 : 90,
        bbox: { x0: x0 / W, y0: y0 / H, x1: x1 / W, y1: y1 / H },
      };
    });

  return { rooms, wallSegments, unresolvedNotes, shellSqft: traced.shellSqft, sheetCheck };
}

/** A small fixed margin, in points. */
function pad(b: NormBox, W: number, H: number, pt = 3): NormBox {
  return { x0: b.x0 - pt / W, y0: b.y0 - pt / H, x1: b.x1 + pt / W, y1: b.y1 + pt / H };
}
