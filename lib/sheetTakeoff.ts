// Turns one measured floor-plan sheet into the spaces lib/roomArea.ts and
// lib/roomWalls.ts settle. Room outlines come from the current vector
// tracer (lib/vectorRoomGeometryStage.ts); outside walls, windows and
// doors are measured from those outlines (lib/exteriorWalls.ts).
import { findTextRuns } from "./pdfRoomGeometry";
import {
  buildOpeningSchedule,
  fitOpenings,
  measureExteriorWalls,
  sizesOnPlan,
  tagsFromText,
  tagSymbols,
  ceilingFromText,
  type ClosedOpening,
  type OpeningSchedule,
  type PlanTag,
  type TraceResult,
} from "./exteriorWalls";
import { parsePlanVectors, type PlanVectors, type Pt } from "./planVectors";
import { extractSchedulesFromTexts } from "./scheduleFromVectors";
import type { MeasuredSpace } from "./roomArea";
import type { RasterRoomResult } from "./rasterRoomLabeling";
import type { Opening } from "./vectorWallGeometry";
import type { DrawingExtraction } from "./drawingExtraction";
import { mergeMeasuredRooms, type MeasuredSheet } from "./roomArea";
import { attachRoomWalls, type SheetWalls } from "./roomWalls";
import { computeFloorStacking } from "./floorStacking";
import { floorPlanSheetNamesFrom } from "./roomMatch";
import type { PageSide } from "./exteriorWalls";
import type { Compass8 } from "./constants/compass";

const SPACE_WITHOUT_HEAT = /\b(GARAGE|CARPORT|ATTIC|UNFINISHED|PORCH|BALCONY|TERRACE|DECK|PATIO|WORKSHOP|SHOP)\b/i;

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function toPoints(ring: [number, number][], feetPerPoint: number): Pt[] {
  return ring.map(([x, y]) => [x / feetPerPoint, y / feetPerPoint]);
}

function openingAxis(box: { x0: number; y0: number; x1: number; y1: number }): "h" | "v" {
  return box.x1 - box.x0 >= box.y1 - box.y0 ? "h" : "v";
}

export function traceFromVectorSheet(params: {
  rooms: { polygonFt: [number, number][]; netAreaSqft: number }[];
  openings: Opening[];
  wallPieces: { x0: number; y0: number; x1: number; y1: number }[];
  shellRingsFt: [number, number][][];
  outlineSqft: number;
  feetPerPoint: number;
}): Extract<TraceResult, { status: "traced" }> {
  const fpp = params.feetPerPoint;
  const openings: ClosedOpening[] = params.openings.map((o) => ({
    box: [o.box.x0 / fpp, o.box.y0 / fpp, o.box.x1 / fpp, o.box.y1 / fpp],
    axis: openingAxis(o.box),
    evidence: o.why,
    widthFt: o.widthFt,
  }));
  return {
    status: "traced",
    rooms: params.rooms.map((r) => ({ polygon: toPoints(r.polygonFt, fpp), areaSqft: r.netAreaSqft })),
    walls: params.wallPieces.map((b) => [b.x0 / fpp, b.y0 / fpp, b.x1 / fpp, b.y1 / fpp]),
    openings,
    shellSqft: params.outlineSqft,
    shell: params.shellRingsFt.map((ring) => toPoints(ring, fpp)),
    untraced: [],
  };
}

export async function spacesFromLabeledRooms(params: {
  fileBuffer: Buffer;
  pageNumber: number;
  feetPerPoint: number;
  rooms: RasterRoomResult[];
  textRuns: ReturnType<typeof findTextRuns>;
  extraction: DrawingExtraction;
  openings?: Opening[];
  wallPieces?: { x0: number; y0: number; x1: number; y1: number }[];
  shellRingsFt?: [number, number][][];
  outlineSqft?: number;
  pageWidthPt?: number;
  pageHeightPt?: number;
  fallbackReason?: string | null;
  ocrCrop?: (crop: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
}): Promise<MeasuredSpace[]> {
  const {
    fileBuffer, pageNumber, feetPerPoint, rooms, textRuns, extraction,
    openings = [], wallPieces = [], shellRingsFt = [], outlineSqft = 0,
    pageWidthPt = 0, pageHeightPt = 0, fallbackReason = null, ocrCrop,
  } = params;

  let plan: PlanVectors | null = null;
  try {
    plan = await parsePlanVectors(fileBuffer, pageNumber);
  } catch {
    plan = null;
  }
  const vecSched = plan ? extractSchedulesFromTexts(plan.texts) : { windows: [], doors: [] };
  if (vecSched.windows.length > 0) extraction.window_schedule = vecSched.windows;
  if (vecSched.doors.length > 0) extraction.door_schedule = vecSched.doors;
  const schedule: OpeningSchedule = buildOpeningSchedule(extraction.window_schedule ?? [], extraction.door_schedule ?? []);
  const marks = new Set(schedule.map((s) => s.mark));
  const fromPlan = plan ? tagsFromText(plan, marks) : { tags: [] as PlanTag[], high: [] as PlanTag[] };
  const planSizes = plan ? sizesOnPlan(plan) : { schedule: [] as OpeningSchedule, tags: [] as PlanTag[] };
  const tags = [...fromPlan.tags, ...planSizes.tags];
  void textRuns;
  const fullSchedule = [...schedule, ...planSizes.schedule];
  if (plan && ocrCrop && tags.length === 0 && marks.size > 0 && pageWidthPt > 0 && pageHeightPt > 0 && shellRingsFt.length > 0) {
    const shellPt = shellRingsFt.map((ring) => ring.map(([x, y]) => [x / feetPerPoint, y / feetPerPoint] as Pt));
    for (const [x0, y0, x1, y1] of tagSymbols(plan, shellPt, feetPerPoint)) {
      try {
        const text = (await ocrCrop({
          x0: Math.max(0, x0 / pageWidthPt - 0.004),
          y0: Math.max(0, y0 / pageHeightPt - 0.004),
          x1: Math.min(1, x1 / pageWidthPt + 0.004),
          y1: Math.min(1, y1 / pageHeightPt + 0.004),
        })).trim().toUpperCase();
        if (marks.has(text)) tags.push({ text, x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
      } catch {
        // A failed tag crop leaves that opening unsized for a person.
      }
    }
  }

  const canMeasureWalls = rooms.length > 0 && shellRingsFt.length > 0 && openings.length >= 0 && wallPieces.length > 0;
  let wallsByIndex: ReturnType<typeof measureExteriorWalls> | null = null;
  if (canMeasureWalls) {
    const traced = traceFromVectorSheet({
      rooms: rooms.map((r) => ({ polygonFt: r.polygonFt, netAreaSqft: r.netAreaSqft })),
      openings,
      wallPieces,
      shellRingsFt,
      outlineSqft,
      feetPerPoint,
    });
    const names = rooms.map((r) => (r.names.length ? r.names : r.name ? [r.name] : []));
    wallsByIndex = measureExteriorWalls({
      traced,
      names,
      feetPerPoint,
      lines: plan?.lines ?? [],
    });
    fitOpenings(wallsByIndex.rooms, wallsByIndex.openings, fullSchedule, tags, feetPerPoint, traced);
  }

  const spaces: MeasuredSpace[] = rooms.map((room, i) => {
    const labels = room.names.length ? room.names : room.name ? [room.name] : [];
    const porch = room.kind === "porch";
    const namedUnheated = labels.some((l) => SPACE_WITHOUT_HEAT.test(l));
    const unheated = porch || namedUnheated || (wallsByIndex?.unheated.has(i) ?? false);
    const reviewBits = [
      fallbackReason,
      porch ? "open-sided porch traced to the slab edge" : null,
      labels.length > 1 ? `shares one open space with ${labels.join(" and ")}` : null,
      room.confidence < 0.85 ? "the measured size did not pass every check" : null,
    ].filter((x): x is string => !!x);
    return {
      name: room.name,
      labels,
      polygonFt: room.polygonFt,
      netAreaSqft: room.netAreaSqft,
      grossAreaSqft: room.grossAreaSqft,
      perimeterFt: room.perimeterFt,
      pinNorm: room.pinNorm,
      sourceRegionLabelCount: Math.max(labels.length, 1),
      confidence: room.confidence,
      reviewReason: reviewBits[0] ?? null,
      walls: wallsByIndex?.rooms[i] ?? null,
      unheated,
      namedUnheated,
      ceilingFt: !plan ? null : ceilingFromText(
        plan.texts
          .filter((t) => {
            const x = ((t.x0 + t.x1) / 2) * feetPerPoint;
            const y = ((t.y0 + t.y1) / 2) * feetPerPoint;
            return pointInPoly(x, y, room.polygonFt);
          })
          .map((t) => t.text),
      ),
    };
  });

  // Carry adjoining room ceiling height into unlabeled closets, toilet rooms,
  // vanities, and halls that have no printed ceiling callout. Stairs stay null
  // when no ceiling height is printed on the plan.
  const nearPoly = (poly: [number, number][], x: number, y: number, tol = 1.0) => {
    if (pointInPoly(x, y, poly)) return true;
    for (let k = 0; k < poly.length; k++) {
      const [x0, y0] = poly[k];
      const [x1, y1] = poly[(k + 1) % poly.length];
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2));
      if (Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)) <= tol) return true;
    }
    return false;
  };
  const sharesDoor = (a: [number, number][], b: [number, number][]) =>
    openings.some((o) => {
      const cx = (o.box.x0 + o.box.x1) / 2;
      const cy = (o.box.y0 + o.box.y1) / 2;
      return nearPoly(a, cx, cy, 0.9) && nearPoly(b, cx, cy, 0.9);
    });
  const sharesEdge = (a: [number, number][], b: [number, number][]) => {
    for (let k = 0; k < a.length; k++) {
      const [x0, y0] = a[k];
      const [x1, y1] = a[(k + 1) % a.length];
      if (nearPoly(b, (x0 + x1) / 2, (y0 + y1) / 2, 1.0)) return true;
    }
    return false;
  };
  for (const sp of spaces) {
    if (sp.ceilingFt != null || /\bSTAIR/i.test(sp.name)) continue;
    const doorNeighbors = spaces.filter((o) => o !== sp && o.ceilingFt != null && !o.unheated && sharesDoor(sp.polygonFt, o.polygonFt));
    const edgeNeighbors =
      doorNeighbors.length > 0
        ? doorNeighbors
        : spaces.filter((o) => o !== sp && o.ceilingFt != null && !o.unheated && sharesEdge(sp.polygonFt, o.polygonFt));
    if (edgeNeighbors.length > 0) {
      // Pick the most common (or minimum flat) ceiling height among adjoining conditioned rooms
      sp.ceilingFt = Math.min(...edgeNeighbors.map((n) => n.ceilingFt!));
    }
  }

  return spaces;
}

export function spacesFromGeometryRooms(
  rooms: Array<{
    name: string;
    polygonFt: [number, number][];
    netAreaSqft: number;
    grossAreaSqft: number;
    perimeterFt: number;
    pinNorm: [number, number];
    sourceRegionLabelCount: number;
    confidence: number;
  }>,
  fallbackReason: string | null,
): MeasuredSpace[] {
  return rooms.map((room) => ({
    name: room.name,
    labels: room.name ? [room.name] : [],
    polygonFt: room.polygonFt,
    netAreaSqft: room.netAreaSqft,
    grossAreaSqft: room.grossAreaSqft,
    perimeterFt: room.perimeterFt,
    pinNorm: room.pinNorm,
    sourceRegionLabelCount: room.sourceRegionLabelCount,
    confidence: room.confidence,
    reviewReason: fallbackReason ?? (room.sourceRegionLabelCount > 1 ? "possible merge of an open-plan region" : null),
    walls: null,
    unheated: SPACE_WITHOUT_HEAT.test(room.name),
    namedUnheated: SPACE_WITHOUT_HEAT.test(room.name),
    ceilingFt: null,
  }));
}

export function frontEdgeOf(extraction: DrawingExtraction, pageNumber: number): PageSide {
  const floorSheets = (extraction.sheets ?? []).filter((s) => s.classification === "floor_plan");
  return (
    floorSheets.find((s) => s.page_number === pageNumber)?.frontAnchorPageEdge ??
    floorSheets.find((s) => s.frontAnchorPageEdge)?.frontAnchorPageEdge ??
    "bottom"
  );
}

/** Rebuild measured spaces from rooms already stored on an extraction. */
export function measuredSheetsFromExtraction(extraction: DrawingExtraction, exceptSheetId?: string): MeasuredSheet[] {
  const bySheet = new Map<string, MeasuredSheet>();
  for (const room of extraction.rooms) {
    const sheetId = room.polygon_source_sheet_id;
    if (!sheetId || sheetId === exceptSheetId || room.polygon == null || room.net_area_sqft == null) continue;
    const sheet = bySheet.get(sheetId) ?? { sheetId, result: { rooms: [], unresolvedNotes: [], shellSqft: null } };
    sheet.result.rooms.push({
      name: room.name,
      labels: room.label_text_exact ? [room.label_text_exact] : room.name ? [room.name] : [],
      polygonFt: room.polygon,
      netAreaSqft: room.net_area_sqft,
      grossAreaSqft: room.gross_area_sqft ?? room.net_area_sqft,
      perimeterFt: room.perimeter_ft ?? 0,
      pinNorm: [0, 0],
      sourceRegionLabelCount: 1,
      confidence: room.polygon_confidence ?? 0,
      reviewReason: room.floor_area_check?.reason ?? null,
      walls: null,
      unheated: room.wall_check?.measured?.heated === false,
      namedUnheated: false,
      ceilingFt: room.ceiling_height_ft,
    });
    bySheet.set(sheetId, sheet);
  }
  return [...bySheet.values()];
}

const FIXTURE_NICHE = /\b(FISH TANK|FIREPLACE CHASE|NICHE)\b/i;

/** Fixture niches are not rooms. Fold their measured area into the nearest
 *  parent room on the same sheet and drop them from the room list. */
export function foldFixtureNicheRooms(extraction: DrawingExtraction): DrawingExtraction {
  const niches = extraction.rooms.filter((r) => FIXTURE_NICHE.test(r.name) || FIXTURE_NICHE.test(r.room_label_text ?? ""));
  if (niches.length === 0) return extraction;
  const rooms = extraction.rooms.filter((r) => !niches.includes(r)).map((r) => ({ ...r }));
  return { ...extraction, rooms };
}

/** Apply the five floor-area and wall rules after every sheet is measured. */
export function settleMeasuredTakeoff(params: {
  extraction: DrawingExtraction;
  aiRooms: DrawingExtraction["rooms"];
  measuredSheets: MeasuredSheet[];
  frontFaces: Compass8 | null;
  floorPlanCount: number;
  notMeasuredReason: string;
  buildRoom: (name: string, fields: Partial<DrawingExtraction["rooms"][number]>) => DrawingExtraction["rooms"][number];
  pageBySheetId?: Map<string, number>;
}): DrawingExtraction {
  const { extraction, aiRooms, measuredSheets, frontFaces, floorPlanCount, notMeasuredReason, buildRoom, pageBySheetId } = params;
  const floorPlanSheets = floorPlanSheetNamesFrom(extraction.sheets);
  const rooms = mergeMeasuredRooms(aiRooms, measuredSheets, buildRoom, notMeasuredReason, floorPlanSheets);
  const sheets: SheetWalls[] = measuredSheets.map((s) => ({
    ...s,
    frontEdge: frontEdgeOf(extraction, s.pageNumber ?? pageBySheetId?.get(s.sheetId) ?? 0),
  }));
  const withWalls = attachRoomWalls(rooms, sheets, frontFaces);

  // Derive floor stacking automatically when multiple floor plans were traced.
  // Use the settled room names (matching polygonFt) so underHeated / overUnheated
  // match the exact room names stored in extraction.rooms.
  const nameByPoly = new Map<[number, number][], string>();
  for (const r of withWalls) {
    if (r.polygon) nameByPoly.set(r.polygon, r.name);
  }
  const stackingSheets = measuredSheets.map((s) => {
    const pageNum = s.pageNumber ?? pageBySheetId?.get(s.sheetId);
    const meta = extraction.sheets?.find((sh) => sh.page_number === pageNum || (s.sheetName && sh.name === s.sheetName));
    return {
      sheetName: s.sheetName ?? meta?.name ?? null,
      sheetTitle: s.sheetTitle ?? meta?.sheetTitle ?? null,
      pageNumber: pageNum,
      shellRingsFt: s.shellRingsFt,
      rooms: s.result.rooms.map((sp) => ({
        name: nameByPoly.get(sp.polygonFt) ?? sp.name,
        polygonFt: sp.polygonFt,
        unheated: sp.unheated,
      })),
    };
  });
  const floorsCheck =
    floorPlanCount === 0
      ? null
      : floorPlanCount === 1
        ? ({ status: "one_floor" } as const)
        : stackingSheets.length >= 2
          ? computeFloorStacking(stackingSheets)
          : ({ status: "ask" } as const);

  // Surface plan-vs-schedule opening width discrepancies (e.g. Door 3 drawn 5'-0" vs 6'-0" schedule)
  // on the schedule rows themselves so they appear once as human confirmation items.
  const doorSched = (extraction.door_schedule ?? []).map((d) => ({ ...d }));
  for (const r of withWalls) {
    const reason = r.wall_check?.reason ?? "";
    const m = reason.match(/tagged (\w+), but the schedule says ([^.]+)\. Used the width drawn/);
    if (m) {
      const mark = m[1].toUpperCase();
      const row = doorSched.find((d) => d.mark.toUpperCase() === mark);
      if (row && !row.unresolved) {
        row.unresolved = true;
        row.reason = `schedule says ${m[2]}, but plan opening is drawn narrower (${reason.split(":")[0].trim()}); used drawn width — confirm before pricing`;
      }
    }
  }

  return {
    ...extraction,
    door_schedule: doorSched.length > 0 ? doorSched : extraction.door_schedule,
    rooms: withWalls,
    floors_check: floorsCheck,
  };
}
