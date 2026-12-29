// Which outside walls, windows and doors a room's load calculation uses, and
// who decided. Same five rules as floor area (lib/roomArea.ts):
//
//   1. measured and every check passed -> used automatically
//   2. measured, something in doubt    -> a person picks or corrects it
//   3. not measured                    -> a person enters it
//   4. a person's numbers              -> never replaced by the app
//   5. drawings extracted before this have no wall_check and behave as before
//
// Walls are kept by side of the HOUSE (front/rear/left/right) and turned
// into the compass fields Manual J reads only when they are applied, with
// the front direction a person confirmed. Pure - no I/O.
import type { ExtractedRoom } from "./drawingExtraction";
import type { FieldResolution } from "./fieldResolutions";
import type { PageSide } from "./exteriorWalls";
import type { MeasuredSheet } from "./roomArea";
import { isCardinalCompass, type Compass8 } from "./constants/compass";
import { resolveOrientation } from "./orientation";

export type HouseSide = "front" | "rear" | "left" | "right";
export const HOUSE_SIDES: HouseSide[] = ["front", "rear", "left", "right"];

export type SideTakeoff = {
  /** feet of wall facing outdoors. */
  outside_ft: number;
  /** feet of wall against a garage, attic or other unheated space. */
  unheated_ft: number;
  /** windows and full-glass doors, sf. */
  glass_sqft: number;
};
export type WallTakeoff = {
  heated: boolean;
  sides: Record<HouseSide, SideTakeoff>;
  /** solid doors to outdoors or to an unheated space. */
  doors: number;
};
export type WallCheck = {
  status: "measured" | "review";
  measured: WallTakeoff | null;
  /** what the AI read off the drawing, for comparison. */
  ai: WallTakeoff | null;
  /** why a person has to look, in plain words. null when measured. */
  reason: string | null;
  /** an opening was found that could not be sized, so the glass is short. */
  incomplete?: boolean;
  /** schedule marks matched to this room's openings. */
  marks?: string[];
};
export type WallDecision = {
  /** null while a person still has to decide. */
  takeoff: WallTakeoff | null;
  source: "measured" | "person" | "unchecked";
  pending: boolean;
  decidedAt: string | null;
};

export const ROOM_WALLS_FIELD = "outside_walls";
/** marks a rooms/outside_walls record as the app's own, not a person's. */
export const MEASURED_BY_APP = "Measured from the plan by the app";
export const PICKED_IN_REVIEW = "Picked in drawing review";

const nameKey = (name: string) => name.replace(/#/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const r1 = (n: number) => Math.round(n * 10) / 10;

export const emptyTakeoff = (heated = true): WallTakeoff => ({
  heated,
  sides: Object.fromEntries(HOUSE_SIDES.map((s) => [s, { outside_ft: 0, unheated_ft: 0, glass_sqft: 0 }])) as WallTakeoff["sides"],
  doors: 0,
});

/** Which page side is which side of the house. "Left" and "right" are as
 *  seen from outside, facing the front (lib/orientation.ts). */
export function pageToHouse(front: PageSide): Record<PageSide, HouseSide> {
  const around: PageSide[] = ["bottom", "left", "top", "right"]; // clockwise on the page
  const at = around.indexOf(front);
  const out = {} as Record<PageSide, HouseSide>;
  (["front", "left", "rear", "right"] as HouseSide[]).forEach((h, i) => (out[around[(at + i) % 4]] = h));
  return out;
}

// ---- text form, for the audit trail --------------------------------------

/** "front 12.5 ft outside, 42 sf glass; left 7 ft to unheated space; 1 solid door" */
export function describeTakeoff(t: WallTakeoff): string {
  if (!t.heated) return "not heated or cooled";
  const parts = HOUSE_SIDES.flatMap((s) => {
    const { outside_ft, unheated_ft, glass_sqft } = t.sides[s];
    const bits = [
      outside_ft > 0 ? `${r1(outside_ft)} ft outside` : "",
      unheated_ft > 0 ? `${r1(unheated_ft)} ft to unheated space` : "",
      glass_sqft > 0 ? `${r1(glass_sqft)} sf glass` : "",
    ].filter(Boolean);
    return bits.length ? [`${s} ${bits.join(", ")}`] : [];
  });
  if (t.doors) parts.push(`${t.doors} solid door${t.doors === 1 ? "" : "s"}`);
  return parts.length ? parts.join("; ") : "no outside walls";
}

export function parseTakeoff(text: string | null | undefined): WallTakeoff | null {
  const t = text?.trim();
  if (!t) return null;
  if (t === "not heated or cooled") return emptyTakeoff(false);
  const out = emptyTakeoff();
  if (t === "no outside walls") return out;
  for (const part of t.split("; ")) {
    const doors = part.match(/^(\d+) solid doors?$/);
    if (doors) {
      out.doors = Number(doors[1]);
      continue;
    }
    const side = HOUSE_SIDES.find((s) => part.startsWith(`${s} `));
    if (!side) return null;
    const read = (what: string) => Number(part.match(new RegExp(`([\\d.]+) ${what}`))?.[1] ?? 0);
    out.sides[side] = { outside_ft: read("ft outside"), unheated_ft: read("ft to unheated space"), glass_sqft: read("sf glass") };
  }
  return out;
}

// ---- extraction ----------------------------------------------------------

export type SheetWalls = MeasuredSheet & { frontEdge: PageSide };

/** The AI's own wall and window reading, by side of the house. */
function aiTakeoff(room: ExtractedRoom, front: Compass8 | null): WallTakeoff | null {
  const out = emptyTakeoff();
  const compass = front && isCardinalCompass(front) ? resolveOrientation(front) : null;
  const word = { N: "north", S: "south", E: "east", W: "west" } as const;
  let any = false;
  for (const s of HOUSE_SIDES) {
    const dir = compass ? word[compass[s] as "N" | "S" | "E" | "W"] : null;
    const ft = room[`wall_${s}_len_ft`] ?? (dir ? room[`wall_${dir}_len_ft`] : null);
    const glass = room[`window_${s}_area_sqft`] ?? (dir ? room[`window_${dir}_area_sqft`] : null);
    if (ft != null || glass != null) any = true;
    out.sides[s] = { outside_ft: r1(ft ?? 0), unheated_ft: 0, glass_sqft: r1(glass ?? 0) };
  }
  out.doors = room.door_count ?? 0;
  return any ? out : null;
}

/** Gives every room a wall_check. Run after mergeMeasuredRooms: it uses the
 *  outline that function put on each room to find the matching space. */
export function attachRoomWalls(rooms: ExtractedRoom[], sheets: SheetWalls[], front: Compass8 | null): ExtractedRoom[] {
  const spaces = sheets.flatMap((s) => {
    const map = pageToHouse(s.frontEdge); // one per sheet
    return s.result.rooms.map((space) => ({ space, map }));
  });
  const toHouse = ({ space, map }: (typeof spaces)[number]): WallTakeoff => {
    const t = emptyTakeoff(!space.unheated);
    if (!space.walls) return t;
    for (const page of Object.keys(map) as PageSide[]) {
      const m = space.walls.sides[page];
      t.sides[map[page]] = { outside_ft: r1(m.outsideFt), unheated_ft: r1(m.bufferFt), glass_sqft: r1(m.glassSqft) };
    }
    t.doors = space.walls.solidDoors;
    return t;
  };

  return rooms.map((room) => {
    const ai = aiTakeoff(room, front);
    const found = room.polygon ? spaces.find((s) => s.space.polygonFt === room.polygon) : undefined;
    if (!found) {
      const shared = spaces.find((s) => s.space.labels.length > 1 && s.space.labels.some((l) => nameKey(l) === nameKey(room.name)));
      const why = room.floor_area_check?.reason ?? "the plan could not be measured";
      return {
        ...room,
        wall_check: {
          status: "review", measured: null, ai,
          reason: shared
            ? `shares one open space with ${shared.space.labels.filter((l) => nameKey(l) !== nameKey(room.name)).join(" and ")}. Walls of the whole space: ${describeTakeoff(toHouse(shared))}. Enter only this room's part`
            : why,
        },
      };
    }
    const { space } = found;
    const measured = toHouse(found);
    const marks = [...(space.walls?.marks ?? [])];
    // A two-story stair window (e.g. Window D) is often tagged on both the
    // 1st-floor and 2nd-floor stair plans. Count it once on the first floor
    // and zero out the duplicate glass on the upper-floor stair.
    const twice = /STAIR|BELOW|VOID|LOFT/i.test(space.name)
      ? spaces.slice(0, spaces.indexOf(found)).find(
          (o) => o.map !== found.map && /STAIR|HALL|FOYER|ENTRY/i.test(o.space.name) && o.space.walls?.marks.some((m) => marks.includes(m)),
        )
      : undefined;
    if (twice) {
      for (const s of HOUSE_SIDES) {
        measured.sides[s] = { ...measured.sides[s], glass_sqft: 0 };
      }
    }

    const problems = [...(space.walls?.problems ?? [])];
    const widthNoteOnly = (p: string) => /Used the width drawn/i.test(p);
    const hardReasons = problems.filter((p) => !widthNoteOnly(p));
    const infoReasons = problems.filter((p) => widthNoteOnly(p));
    if (room.floor_area_check?.status !== "measured") {
      hardReasons.push(room.floor_area_check?.reason ?? "the room outline did not pass every check");
    }
    if (space.unheated && !space.namedUnheated) {
      hardReasons.push("it looks unheated, since no door joins it to the house");
    }
    const allReasons = [...hardReasons, ...infoReasons];
    const wallMeasured = hardReasons.length === 0;
    const totalGlass = HOUSE_SIDES.reduce((s, side) => s + measured.sides[side].glass_sqft, 0);
    const cols = wallColumns(measured, front);
    const fullyResolved = room.floor_area_check?.status === "measured" && wallMeasured;

    const wallFields: Partial<ExtractedRoom> = {
      wall_front_len_ft: measured.sides.front.outside_ft,
      wall_rear_len_ft: measured.sides.rear.outside_ft,
      wall_left_len_ft: measured.sides.left.outside_ft,
      wall_right_len_ft: measured.sides.right.outside_ft,
      window_front_area_sqft: measured.sides.front.glass_sqft,
      window_rear_area_sqft: measured.sides.rear.glass_sqft,
      window_left_area_sqft: measured.sides.left.glass_sqft,
      window_right_area_sqft: measured.sides.right.glass_sqft,
      ...(front && isCardinalCompass(front)
        ? {
            wall_north_len_ft: cols.wall_north_len_ft,
            wall_south_len_ft: cols.wall_south_len_ft,
            wall_east_len_ft: cols.wall_east_len_ft,
            wall_west_len_ft: cols.wall_west_len_ft,
            window_north_area_sqft: cols.window_north_area_sqft,
            window_south_area_sqft: cols.window_south_area_sqft,
            window_east_area_sqft: cols.window_east_area_sqft,
            window_west_area_sqft: cols.window_west_area_sqft,
          }
        : {}),
      window_count: twice ? 0 : marks.filter((m) => /^[A-Z]/i.test(m)).length,
      door_count: measured.doors + marks.filter((m) => /^\d+$/.test(m)).length - measured.doors > 0
        ? marks.filter((m) => /^\d+$/.test(m)).length
        : measured.doors,
      ...(!space.walls?.unsized
        ? { windows: { value: totalGlass > 0, unresolved: false, reason: null } }
        : {}),
    };

    return {
      ...room,
      ...wallFields,
      ceiling_height_ft: space.ceilingFt != null
        ? Math.round(space.ceilingFt * 100) / 100
        : /\bSTAIR/i.test(room.name)
          ? null
          : room.ceiling_height_ft,
      ...(fullyResolved
        ? {
            unresolved: false,
            reason: null,
            ...(room.room_position ? { room_position: { ...room.room_position, unresolved: false, reason: null } } : {}),
          }
        : {}),
      wall_check: {
        status: wallMeasured ? "measured" : "review",
        measured, ai,
        reason: allReasons.length ? allReasons.join("; ") : null,
        ...(space.walls?.unsized ? { incomplete: true } : {}),
        marks: twice ? [] : marks,
      },
    };
  });
}

// ---- decisions -----------------------------------------------------------

/** Keyed by room name and measured walls, so reading the drawing again keeps
 *  an answer only while the measurement is the same. */
export function wallReviewField(rooms: ExtractedRoom[], index: number): string {
  const key = nameKey(rooms[index].name);
  const nth = rooms.slice(0, index).filter((r) => nameKey(r.name) === key).length;
  const m = rooms[index].wall_check?.measured;
  const print = m
    ? HOUSE_SIDES.map((s) => Object.values(m.sides[s]).map(Math.round).join("/")).join(" ") + ` d${m.doors}${m.heated ? "" : " unheated"}`
    : "not measured";
  return `walls:${key}${nth ? ` (${nth + 1})` : ""}:${print}`;
}

export function decideWalls(rooms: ExtractedRoom[], index: number, resolution: FieldResolution | undefined): WallDecision {
  const check = rooms[index].wall_check;
  if (!check) return { takeoff: null, source: "unchecked", pending: false, decidedAt: null };
  if (check.status === "measured") return { takeoff: check.measured, source: "measured", pending: false, decidedAt: null };
  const picked = parseTakeoff(resolution?.final_value);
  if (!resolution || !picked) return { takeoff: null, source: "unchecked", pending: true, decidedAt: null };
  const asMeasured = check.measured && describeTakeoff(check.measured) === describeTakeoff(picked);
  return { takeoff: picked, source: asMeasured ? "measured" : "person", pending: false, decidedAt: resolution.resolved_at };
}

type DrawingLike = { id: string; extraction_status: string; extracted_data: { rooms: ExtractedRoom[] } | null };
type Lookup = (tableName: string, recordId: string, fieldName: string) => FieldResolution | undefined;

const completed = (drawings: DrawingLike[]) =>
  drawings
    .filter((d) => d.extraction_status === "completed" && d.extracted_data)
    .flatMap((d) => d.extracted_data!.rooms.map((room, index) => ({ drawingId: d.id, rooms: d.extracted_data!.rooms, room, index })));

/** Rooms whose walls still wait for a person. */
export function pendingWalls(
  drawings: DrawingLike[],
  isResolved: (drawingId: string, field: string) => boolean,
): { drawingId: string; index: number; name: string }[] {
  const all = completed(drawings).filter((r) => r.room.wall_check);
  const settled = (r: (typeof all)[number]) => r.room.wall_check!.status === "measured" || isResolved(r.drawingId, wallReviewField(r.rooms, r.index));
  return all
    .filter((r) => !settled(r))
    .filter(
      (r) =>
        r.room.wall_check!.measured != null ||
        !all.some((o) => o.drawingId !== r.drawingId && nameKey(o.room.name) === nameKey(r.room.name) && settled(o)),
    )
    .map((r) => ({ drawingId: r.drawingId, index: r.index, name: r.room.name }));
}

// ---- which rooms have attic above or a garage below -----------------------

export type FloorsCheck =
  | { status: "one_floor" }
  | { status: "measured"; answer: FloorsAnswer }
  | { status: "ask" };
export type FloorsAnswer = { underHeated: string[]; overUnheated: string[] };

export const floorsReviewField = (rooms: ExtractedRoom[]) => `floors above and below:${rooms.length} rooms`;

export function describeFloors(a: FloorsAnswer): string {
  const list = (n: string[]) => (n.length ? n.join(" | ") : "none");
  return `heated floor above: ${list(a.underHeated)}\ngarage or open air below: ${list(a.overUnheated)}`;
}
export function parseFloors(text: string | null | undefined): FloorsAnswer | null {
  const m = text?.match(/^heated floor above: (.*)\ngarage or open air below: (.*)$/);
  const list = (s: string) => (s === "none" ? [] : s.split(" | "));
  return m ? { underHeated: list(m[1]), overUnheated: list(m[2]) } : null;
}
type FloorsDrawing = {
  id: string;
  extraction_status: string;
  extracted_data: { rooms: ExtractedRoom[]; floors_check?: FloorsCheck | null } | null;
};

/** One floor plan means every ceiling has attic or roof above it. With more
 *  than one, in the same file or another, a person says what is above. */
export function floorsCheckFor(drawingId: string, drawings: FloorsDrawing[]): FloorsCheck | null {
  const withPlans = drawings.filter((d) => d.extraction_status === "completed" && d.extracted_data?.floors_check);
  const mine = withPlans.find((d) => d.id === drawingId)?.extracted_data?.floors_check ?? null;
  return mine && withPlans.length > 1 ? { status: "ask" } : mine;
}

/** null = not known yet, or a drawing from before this existed. */
export function ceilingAndFloor(
  check: FloorsCheck | null | undefined,
  resolution: FieldResolution | undefined,
  roomName: string,
): { ceiling_exposed: boolean; floor_exposed: boolean } | null {
  if (!check) return null;
  const a = parseFloors(resolution?.final_value);
  if (a) return { ceiling_exposed: !a.underHeated.includes(roomName), floor_exposed: a.overUnheated.includes(roomName) };
  if (check.status === "measured") {
    return {
      ceiling_exposed: !check.answer.underHeated.includes(roomName),
      floor_exposed: check.answer.overUnheated.includes(roomName),
    };
  }
  return check.status === "one_floor" ? { ceiling_exposed: true, floor_exposed: false } : null;
}

export function pendingFloors(drawings: FloorsDrawing[], isResolved: (drawingId: string, field: string) => boolean): string[] {
  return drawings
    .filter((d) => d.extracted_data?.rooms.length && floorsCheckFor(d.id, drawings)?.status === "ask")
    .filter((d) => !isResolved(d.id, floorsReviewField(d.extracted_data!.rooms)))
    .map((d) => d.id);
}

// ---- applying to a saved room --------------------------------------------

const DIRS = ["north", "south", "east", "west"] as const;
type Dir = (typeof DIRS)[number];
type Exposure = "exterior" | "adjacent_unconditioned" | "adjacent_conditioned";
export type WallColumns = Record<`wall_${Dir}_len_ft`, number | null> &
  Record<`wall_${Dir}_exposure_type`, Exposure> &
  Record<`window_${Dir}_area_sqft`, number | null> &
  Record<`wall_${HouseSide}_len_ft` | `window_${HouseSide}_area_sqft`, number | null> & { door_count: number | null };

/** The saved-room fields for one takeoff. Manual J allows one kind of wall
 *  per direction, so where a side is part outdoors and part garage, the
 *  garage part goes on a side the room does not use. Garage walls get no sun,
 *  so the direction makes no difference to the load. With no side free, it
 *  joins the outdoor wall as outdoor wall, which reads slightly high.
 *
 *  Without a confirmed square-to-compass front, only the front/rear/left/
 *  right fields are filled, and the compass ones are left for a person. */
export function wallColumns(t: WallTakeoff, front: Compass8 | null): WallColumns {
  const compass = front && isCardinalCompass(front) ? resolveOrientation(front) : null;
  const out = { door_count: t.doors } as WallColumns;
  for (const s of HOUSE_SIDES) {
    out[`wall_${s}_len_ft`] = compass ? null : t.sides[s].outside_ft + t.sides[s].unheated_ft;
    out[`window_${s}_area_sqft`] = compass ? null : t.sides[s].glass_sqft;
  }
  for (const d of DIRS) {
    out[`wall_${d}_len_ft`] = compass ? 0 : null;
    out[`window_${d}_area_sqft`] = compass ? 0 : null;
    out[`wall_${d}_exposure_type`] = "exterior";
  }
  if (!compass) return out;
  const word = { N: "north", S: "south", E: "east", W: "west" } as const;
  const dirOf = (s: HouseSide): Dir => word[compass[s] as keyof typeof word];
  for (const s of HOUSE_SIDES) {
    out[`wall_${dirOf(s)}_len_ft`] = r1(t.sides[s].outside_ft);
    out[`window_${dirOf(s)}_area_sqft`] = r1(t.sides[s].glass_sqft);
  }
  const free = (d: Dir) => !out[`wall_${d}_len_ft`] && !out[`window_${d}_area_sqft`];
  const put = (d: Dir, ft: number) => {
    out[`wall_${d}_len_ft`] = r1((out[`wall_${d}_len_ft`] ?? 0) + ft);
    out[`wall_${d}_exposure_type`] = "adjacent_unconditioned";
  };
  // sides that are only garage keep their own direction
  const mixed = HOUSE_SIDES.filter((s) => t.sides[s].unheated_ft > 0 && !(free(dirOf(s)) && (put(dirOf(s), t.sides[s].unheated_ft), true)));
  for (const s of mixed) {
    const ft = t.sides[s].unheated_ft;
    const spot = DIRS.find(free) ?? DIRS.find((d) => out[`wall_${d}_exposure_type`] === "adjacent_unconditioned");
    if (spot) put(spot, ft);
    else out[`wall_${dirOf(s)}_len_ft`] = r1(out[`wall_${dirOf(s)}_len_ft`]! + ft);
  }
  return out;
}

// spelled out, not worked out by calling wallColumns: this file and
// lib/orientation.ts import each other through lib/fieldResolutions.ts
export const WALL_COLUMN_NAMES: (keyof WallColumns)[] = [
  "door_count",
  ...DIRS.flatMap((d) => [`wall_${d}_len_ft`, `wall_${d}_exposure_type`, `window_${d}_area_sqft`] as const),
  ...HOUSE_SIDES.flatMap((s) => [`wall_${s}_len_ft`, `window_${s}_area_sqft`] as const),
];

export function sameWalls(a: Partial<WallColumns>, b: Partial<WallColumns>): boolean {
  return WALL_COLUMN_NAMES.every((k) => {
    const [x, y] = [a[k] ?? null, b[k] ?? null];
    if (typeof x === "string" || typeof y === "string") {
      // the kind of wall means nothing where there is no wall
      const ft = k.replace("exposure_type", "len_ft") as keyof WallColumns;
      return x === y || (!a[ft] && !b[ft]);
    }
    return Math.abs(Number(x ?? 0) - Number(y ?? 0)) < 0.06 && (x == null) === (y == null);
  });
}

/** Should the settled walls replace what is saved on an existing room?
 *  `lastRecord`: the newest rooms/outside_walls record, person or app. */
export function shouldReplaceWalls(
  saved: Partial<WallColumns>,
  decision: WallDecision,
  check: WallCheck | null | undefined,
  front: Compass8 | null,
  lastRecord: FieldResolution | undefined,
): boolean {
  if (!check || !decision.takeoff?.heated || sameWalls(saved, wallColumns(decision.takeoff, front))) return false;
  const byPersonAt = lastRecord && lastRecord.override_reason !== MEASURED_BY_APP ? lastRecord.resolved_at : null;
  if (decision.decidedAt) return !byPersonAt || new Date(decision.decidedAt) > new Date(byPersonAt);
  if (byPersonAt) return false;
  if (lastRecord) return true;
  // No record of who set them. Replace only what is empty or clearly the
  // AI's own earlier reading.
  const lengths = WALL_COLUMN_NAMES.filter((k) => /_len_ft$|_area_sqft$/.test(k));
  if (lengths.every((k) => saved[k] == null)) return true;
  if (!check.ai) return false;
  const ai = wallColumns(check.ai, front);
  return lengths.every((k) => saved[k] == null || Math.abs(Number(saved[k]) - Number(ai[k] ?? 0)) < 0.1);
}

/** Settled walls that have not reached the saved rooms. */
export function unappliedWalls(
  drawings: DrawingLike[],
  savedRooms: ({ id: string; name: string } & Partial<WallColumns>)[],
  front: Compass8 | null,
  latest: Lookup,
): string[] {
  const all = completed(drawings)
    .filter((r) => r.room.wall_check)
    .map((r) => ({ ...r, decision: decideWalls(r.rooms, r.index, latest("drawings", r.drawingId, wallReviewField(r.rooms, r.index))) }));
  return savedRooms.flatMap((saved) => {
    if (savedRooms.filter((o) => nameKey(o.name) === nameKey(saved.name)).length > 1) return [];
    const matches = all.filter((r) => r.decision.takeoff?.heated && nameKey(r.room.name) === nameKey(saved.name));
    if (matches.some((r) => sameWalls(saved, wallColumns(r.decision.takeoff!, front)))) return [];
    const last = latest("rooms", saved.id, ROOM_WALLS_FIELD);
    return matches.some((r) => shouldReplaceWalls(saved, r.decision, r.room.wall_check, front, last)) ? [saved.name] : [];
  });
}

/** Where a saved room's walls came from, for display. */
export function wallsOrigin(record: FieldResolution | undefined): string {
  if (!record) return "walls not measured";
  if (record.override_reason === MEASURED_BY_APP) return "walls measured from plan";
  return record.override_reason === PICKED_IN_REVIEW ? "walls confirmed in drawing review" : "walls set by hand";
}
