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
import { compatibleRoomNames, findMeasuredRoomMatch, isNonFloorPlanRoom, roomNameKey, roomKeys } from "./roomMatch";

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
  sheetTitle?: string | null;
  pageNumber?: number;
  pageWidthFt?: number;
  pageHeightFt?: number;
  shellRingsFt?: [number, number][][];
  planTexts?: { text: string }[];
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

/** Takeoff-first room merge: traced regions on floor-plan sheets are the
 *  source of truth for rooms. The AI vision list only supplies extras
 *  (ceiling height, notes, windows) to compatible traced regions and never
 *  creates rooms from non-floor-plan sheets (e.g. interior elevations).
 *  Missing floor-plan names are flagged "named on plan but not traced". */
export function mergeMeasuredRooms(
  aiRooms: ExtractedRoom[],
  sheets: MeasuredSheet[],
  buildRoom: (name: string, fields: Partial<ExtractedRoom>) => ExtractedRoom,
  notMeasuredReason = "the plan could not be measured",
  floorPlanSheetNames: Set<string> | null = null,
): ExtractedRoom[] {
  // Non-floor-plan sheets (interior elevations, details, schedules) may only
  // annotate existing rooms (e.g. ceiling height), never create rooms.
  const floorPlanAi = aiRooms.filter((r) => !isNonFloorPlanRoom(r, floorPlanSheetNames));
  const annotationAi = aiRooms.filter((r) => isNonFloorPlanRoom(r, floorPlanSheetNames));

  const spaces = sheets.flatMap((s) =>
    s.result.rooms.map((room) => ({
      room,
      sheetId: s.sheetId,
      sheetName: s.sheetName ?? null,
      pageWidthFt: s.pageWidthFt,
      pageHeightFt: s.pageHeightFt,
    })),
  );

  // Rule 3: when no floor-plan sheet could be measured, keep floor-plan AI
  // rooms as review items with notMeasuredReason (never auto-apply AI sqft).
  if (spaces.length === 0) {
    return floorPlanAi.map((r) => {
      const check: FloorAreaCheck = {
        status: "review",
        measured_sqft: null,
        ai_sqft: r.floor_area_sqft,
        reason: sheets.some((s) => s.result.shellSqft != null)
          ? "no space with this name was measured on the plan"
          : notMeasuredReason,
      };
      return { ...r, floor_area_sqft: r.floor_area_sqft, floor_area_check: check };
    });
  }

  const rooms: ExtractedRoom[] = [];
  const aiArea: (number | null)[] = [];
  const reasons = new Map<number, string>();
  const consumedAi = new Set<number>();

  const enrichFromAnnotations = (r: ExtractedRoom): ExtractedRoom => {
    if (r.ceiling_height_ft != null || annotationAi.length === 0) return r;
    const key = nameKey(r.name);
    const note = annotationAi.find((a) => compatibleRoomNames(r.name, a.name) && roomKeys(a).includes(key) && a.ceiling_height_ft != null);
    return note ? { ...r, ceiling_height_ft: note.ceiling_height_ft } : r;
  };

  const pushRoom = (room: ExtractedRoom, originalAiSqft: number | null, reason: string | null) => {
    rooms.push(enrichFromAnnotations(room));
    aiArea.push(originalAiSqft);
    if (reason) reasons.set(rooms.length - 1, reason);
  };

  const bySheetLabel = new Map<string, number[]>();
  const sheetsByLabel = new Map<string, Set<string>>();
  const hasNamedSheets = sheets.some((s) => !!s.sheetName);
  for (const { room, sheetId } of spaces) {
    for (const label of room.labels) {
      const key = `${sheetId}:${nameKey(label)}`;
      bySheetLabel.set(key, [...(bySheetLabel.get(key) ?? []), room.netAreaSqft]);
      const seen = sheetsByLabel.get(nameKey(label)) ?? new Set<string>();
      seen.add(sheetId);
      sheetsByLabel.set(nameKey(label), seen);
    }
  }

  const findAvailableAi = (
    measuredName: string,
    measuredLabels: string[],
    sheetName: string | null,
    sheetId: string,
    polygonFt?: [number, number][],
    pageWidthFt?: number,
    pageHeightFt?: number,
  ): number => {
    const avail = floorPlanAi.map((r, idx) => ({ r, idx })).filter(({ idx }) => !consumedAi.has(idx));
    const keys = new Set(
      [measuredName, ...measuredLabels].flatMap((l) => [nameKey(l), ...l.split(/\s*\+\s*/).map(nameKey)]),
    );

    // 1. Exact/normalized name match on same sheet (or unassigned sheet)
    const sameSheetHits = avail.filter(
      ({ r }) =>
        (!sheetName || !r.source_sheet || r.source_sheet === sheetName) &&
        compatibleRoomNames(measuredName, r.name) &&
        roomKeys(r).some((k) => keys.has(k)),
    );
    if (sameSheetHits.length === 1) return sameSheetHits[0].idx;
    if (sameSheetHits.length > 1) {
      const exact = sameSheetHits.find(({ r }) => nameKey(r.name) === nameKey(measuredName));
      return exact ? exact.idx : sameSheetHits[0].idx;
    }

    // 2. Compatible spatial match on same sheet (never closet <-> non-closet)
    if (polygonFt && pageWidthFt && pageHeightFt) {
      const subset = avail.map(({ r }) => r);
      const localIdx = findMeasuredRoomMatch({
        rooms: subset,
        measuredName,
        measuredLabels,
        sheetName,
        sheetId,
        polygonFt,
        pageWidthFt,
        pageHeightFt,
      });
      if (localIdx >= 0) return avail[localIdx].idx;
    }

    // 3. Cross-sheet rescue when AI misfiled a room on the wrong floor-plan sheet
    //    (e.g. AI listed "Bedroom 5" on A3.0 when BEDROOM #5 is traced on A3.1)
    //    ONLY if no traced region with this name exists on that AI room's sheet.
    const crossHits = avail.filter(({ r }) => {
      if (!r.source_sheet || r.source_sheet === sheetName) return false;
      if (!compatibleRoomNames(measuredName, r.name)) return false;
      if (!roomKeys(r).some((k) => keys.has(k))) return false;
      const tracedOnAiSheet = spaces.some(
        (sp) => sp.sheetName === r.source_sheet && sp.room.labels.some((l) => keys.has(nameKey(l))),
      );
      return !tracedOnAiSheet;
    });
    if (crossHits.length === 1) return crossHits[0].idx;

    return -1;
  };

  const addedRepeated = new Map<string, number>();
  const handledAnonymousAcross = new Set<string>();

  for (const { room, sheetId, sheetName, pageWidthFt, pageHeightFt } of spaces) {
    const fields: Partial<ExtractedRoom> = {
      ...measuredFields(room, sheetId),
      ...(sheetName ? { source_sheet: sheetName } : {}),
    };

    // Case A: Two traced spaces share the exact same name on the SAME sheet.
    const repeated = room.labels.filter((l) => (bySheetLabel.get(`${sheetId}:${nameKey(l)}`) ?? []).length > 1);
    if (repeated.length) {
      for (const label of repeated) {
        const key = nameKey(label);
        const areas = bySheetLabel.get(`${sheetId}:${key}`)!;
        const matchingAi = floorPlanAi
          .map((r, idx) => ({ r, idx }))
          .filter(
            ({ r, idx }) =>
              !consumedAi.has(idx) &&
              compatibleRoomNames(label, r.name) &&
              roomKeys(r).includes(key) &&
              (!r.source_sheet || !sheetName || r.source_sheet === sheetName),
          );
        const totalAiForLabel = floorPlanAi.filter(
          (r) =>
            compatibleRoomNames(label, r.name) &&
            roomKeys(r).includes(key) &&
            (!r.source_sheet || !sheetName || r.source_sheet === sheetName),
        ).length;
        const nth = (addedRepeated.get(`${sheetId}:${key}`) ?? 0) + 1;
        addedRepeated.set(`${sheetId}:${key}`, nth);
        if (totalAiForLabel === 0 && room.labels.length === 1) {
          pushRoom(buildRoom(nth === 1 ? label : `${label} (${nth})`, fields), null, room.reviewReason);
          continue;
        }
        const reason = `the plan has more than one space with this name (${areas.map((a) => `${a.toFixed(0)} sf`).join(" and ")})`;
        if (matchingAi.length > 0) {
          const picked = matchingAi[0];
          consumedAi.add(picked.idx);
          pushRoom({ ...picked.r, ...fields }, picked.r.floor_area_sqft, reason);
        } else {
          pushRoom(buildRoom(nth === 1 ? label : `${label} (${nth})`, fields), null, reason);
        }
      }
      continue;
    }

    // Case B: One compound open space with multiple labels holds their TOTAL.
    if (room.labels.length > 1) {
      for (const label of room.labels) {
        const others = room.labels.filter((l) => l !== label).join(" and ");
        const reason = `shares one open space of ${room.netAreaSqft.toFixed(0)} sf with ${others} - enter only this room's part`;
        const aiIdx = findAvailableAi(label, [label], sheetName, sheetId);
        if (aiIdx >= 0) {
          consumedAi.add(aiIdx);
          pushRoom({ ...floorPlanAi[aiIdx], ...fields }, floorPlanAi[aiIdx].floor_area_sqft, reason);
        } else {
          pushRoom(buildRoom(label, fields), null, reason);
        }
      }
      continue;
    }

    // Case C: Anonymous sheets (no sheetName) share the same room name across
    // sheets while AI listed it without sheet attribution -> cannot guess which floor.
    const acrossSheets = (sheetsByLabel.get(nameKey(room.name)) ?? new Set()).size > 1;
    if (acrossSheets && !hasNamedSheets) {
      const key = nameKey(room.name);
      if (handledAnonymousAcross.has(key)) continue;
      handledAnonymousAcross.add(key);
      const reason = `the plan has this name on more than one sheet`;
      const matchingAi = floorPlanAi
        .map((r, idx) => ({ r, idx }))
        .filter(({ r, idx }) => !consumedAi.has(idx) && roomKeys(r).includes(key));
      if (matchingAi.length > 0) {
        for (const { r, idx } of matchingAi) {
          consumedAi.add(idx);
          pushRoom({ ...r, ...fields }, r.floor_area_sqft, reason);
        }
      } else {
        pushRoom(buildRoom(room.name, fields), null, reason);
      }
      continue;
    }

    // Check if AI listed the exact same room name MORE than once on this sheet
    // while the plan shows one traced space.
    const dupAi = floorPlanAi
      .map((r, idx) => ({ r, idx }))
      .filter(
        ({ r, idx }) =>
          !consumedAi.has(idx) &&
          nameKey(r.name) === nameKey(room.name) &&
          (!sheetName || !r.source_sheet || r.source_sheet === sheetName),
      );
    if (dupAi.length > 1) {
      const reason = `the AI listed this name more than once, but the plan shows one space of ${room.netAreaSqft.toFixed(0)} sf`;
      for (const { r, idx } of dupAi) {
        consumedAi.add(idx);
        pushRoom({ ...r, ...fields }, r.floor_area_sqft, reason);
      }
      continue;
    }

    // Standard takeoff-first case: traced region is the room; attach extras from
    // compatible AI vision room if one exists.
    const aiIdx = findAvailableAi(room.name, room.labels, sheetName, sheetId, room.polygonFt, pageWidthFt, pageHeightFt);
    if (aiIdx >= 0) {
      consumedAi.add(aiIdx);
      const matched = floorPlanAi[aiIdx];
      // Preserve AI's human-friendly casing/name when it matches the traced name,
      // but always keep the traced room's authoritative geometry & sheet.
      pushRoom({ ...matched, ...fields, source_sheet: sheetName ?? matched.source_sheet }, matched.floor_area_sqft, room.reviewReason);
    } else {
      pushRoom(buildRoom(room.name, fields), null, room.reviewReason);
    }
  }

  // Any remaining unmatched AI vision room on a floor-plan sheet:
  // Skip if already covered by a traced room (duplicate alias like "Utility"
  // when "Utility Room" is traced, or "Hallway / Hallbat" when "Hallway" is traced).
  // Otherwise emit one flagged "named on plan but not traced" item.
  const tracedKeys = new Set(
    rooms.flatMap((r) => [
      nameKey(r.name),
      ...roomKeys(r),
      // Also normalize trailing "room" so "Utility" matches "Utility Room"
      nameKey(r.name).replace(/\s+room$/, ""),
    ]),
  );
  const tracedAtticSheets = new Set(
    rooms.filter((r) => /\bATTIC\b/i.test(r.name)).map((r) => r.source_sheet ?? ""),
  );
  const sheetPlanTexts = new Map<string, string[]>();
  for (const s of sheets) {
    if (s.planTexts && s.planTexts.length > 0) {
      const normalized = s.planTexts.map((t) => nameKey(t.text)).filter(Boolean);
      if (s.sheetName) sheetPlanTexts.set(s.sheetName, normalized);
      sheetPlanTexts.set(s.sheetId, normalized);
    }
  }
  const allPlanTexts = [...sheetPlanTexts.values()].flat();

  for (let idx = 0; idx < floorPlanAi.length; idx++) {
    if (consumedAi.has(idx)) continue;
    const aiRoom = floorPlanAi[idx];
    const baseKey = nameKey(aiRoom.name);
    const strippedKey = baseKey.replace(/\s+room$/, "");
    // Also check slash-separated aliases like "Hallway / Hallbat"
    const slashParts = aiRoom.name.split(/\s*\/\s*/).map((p) => nameKey(p));
    const alreadyCovered =
      tracedKeys.has(baseKey) ||
      tracedKeys.has(strippedKey) ||
      slashParts.some((p) => p.length > 0 && tracedKeys.has(p));
    if (alreadyCovered) continue;
    // If an attic (e.g. "Unfinished Attic") is already traced on this sheet,
    // don't emit a ghost "Finished Attic" vision hallucination.
    if (/\bATTIC\b/i.test(aiRoom.name) && (tracedAtticSheets.has(aiRoom.source_sheet ?? "") || tracedAtticSheets.size > 0)) {
      continue;
    }
    // When the PDF carries exact vector/annotation text (e.g. AutoCAD SHX),
    // drop vision-only names that don't actually appear anywhere on the plan
    // (such as "Two Room" or "Finished Attic").
    const textsForSheet = (aiRoom.source_sheet ? sheetPlanTexts.get(aiRoom.source_sheet) : null) ?? (allPlanTexts.length > 0 ? allPlanTexts : null);
    if (textsForSheet && textsForSheet.length > 0) {
      const onPlan = textsForSheet.some((t) => t === baseKey || t.includes(baseKey) || (baseKey.length >= 5 && baseKey.includes(t) && t.length >= 5));
      if (!onPlan) continue;
    }
    pushRoom(aiRoom, aiRoom.floor_area_sqft, "named on plan but not traced");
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
              ? "named on plan but not traced"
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
