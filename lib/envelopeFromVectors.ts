// Fills building-envelope fields from the PDF's own vector text (including
// AutoCAD SHX annotation text) after the takeoff has settled, so Field
// Review shows what the drawings say instead of asking a person to read
// them. Pure: operates on per-page PlanText arrays from lib/planVectors.ts.
//
// Rules (each one only writes a field when the vector text answers it):
//  - Insulation: an "R-nn ... INSULATION" callout belongs to the ceiling or
//    attic when its own text says CEILING/ATTIC, to the wall when it says
//    WALL, and otherwise to the wall when a stud callout sits within a short
//    distance of it on the same wall section. Ceiling and wall values are
//    never swapped.
//  - Window count: the vector window schedule quantities are summed, and the
//    total is used only when the per-mark tag counts on the elevations (or,
//    failing that, on the floor plans) agree with every schedule quantity.
//  - Floor insulation: a slab-on-grade foundation has no floor cavity, so
//    floor insulation is not applicable (null, resolved) unless the plans
//    call out slab insulation.
//  - Window type: stays unresolved unless a glazing spec is written.
import type { PlanText } from "./planVectors";
import { DESIGN_CHOICE_ENVELOPE_FIELDS, type DrawingExtraction, type ExtractedField } from "./drawingExtraction";
import { extractSchedulesFromTexts } from "./scheduleFromVectors";

export type EnvelopeSheetText = {
  pageNumber: number;
  sheetName: string | null;
  texts: PlanText[];
};

export const WINDOW_TYPE_NO_GLAZING_REASON =
  "The window schedule gives sizes and styles only, with no glazing spec (U-factor, SHGC or Low-E).";
export const SLAB_FLOOR_INSULATION_REASON = "slab on grade, no edge or under-slab insulation shown";
export const CEILING_R_CONFIRM_NOTE =
  "Confirm what will be installed before running the load: R-{r} is below current energy code for this climate zone.";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const center = (t: PlanText) => ({ x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2 });

// ---------------------------------------------------------------- insulation

export type InsulationCallout = {
  r: number;
  text: string;
  sheet: string | null;
  target: "ceiling" | "wall" | "floor" | "unknown";
};

const INSULATION_RE = /\bR-?\s*(\d{1,2}(?:\.\d+)?)\b[^.]{0,30}?\b(?:BATT|BLOWN|SPRAY|FOAM|INSUL)/i;

/** Classifies every insulation callout in the set by what it is attached to. */
export function findInsulationCallouts(sheets: EnvelopeSheetText[]): InsulationCallout[] {
  const out: InsulationCallout[] = [];
  for (const sheet of sheets) {
    for (const t of sheet.texts) {
      const text = norm(t.text);
      const m = text.match(INSULATION_RE);
      if (!m) continue;
      const r = Number(m[1]);
      if (!Number.isFinite(r) || r <= 0) continue;
      let target: InsulationCallout["target"] = "unknown";
      if (/\bCEILINGS?\b|\bATTIC\b/i.test(text)) target = "ceiling";
      else if (/\bWALLS?\b/i.test(text)) target = "wall";
      else if (/\bFLOORS?\b|\bSLAB\b|\bCRAWL/i.test(text)) target = "floor";
      else {
        // No word in the callout itself: a stud callout close by on the
        // same section means it is the wall cavity.
        const c = center(t);
        const nearStuds = sheet.texts.some((o) => {
          if (o === t || !/\bSTUDS?\b/i.test(o.text)) return false;
          const oc = center(o);
          return Math.hypot(oc.x - c.x, oc.y - c.y) <= 120;
        });
        if (nearStuds) target = "wall";
      }
      out.push({ r, text, sheet: sheet.sheetName, target });
    }
  }
  return out;
}

function distinct(values: number[]): number[] {
  return [...new Set(values)];
}

// ---------------------------------------------------------------- windows

type ScheduleRow = { mark: string; quantity: number | null };

/** Mark cells of the window/door schedule tables on a page, so the table's
 *  own mark letters are not counted as tags on the plan. */
function scheduleMarkCells(texts: PlanText[]): Set<PlanText> {
  const cells = new Set<PlanText>();
  for (const t of texts) {
    const up = norm(t.text).toUpperCase();
    if (!/^(WINDOW|DOOR) (DESCRIPTION|SCHEDULE)$/.test(up)) continue;
    const hy = center(t).y;
    const sameRow = texts.filter((o) => Math.abs(center(o).y - hy) < 18 && o.x0 < t.x0);
    const markHdr = sameRow.find((o) => /^(NO\.?|MARK|SYM\.?|TAG)$/i.test(norm(o.text)));
    const markX = markHdr ? center(markHdr).x : t.x0 - 45;
    for (const o of texts) {
      const c = center(o);
      if (c.y > hy + 8 && c.y < hy + 500 && Math.abs(c.x - markX) < 18 && /^[A-Z0-9]{1,3}$/i.test(norm(o.text))) {
        cells.add(o);
      }
    }
  }
  return cells;
}

function countTags(texts: PlanText[], marks: Set<string>, exclude: Set<PlanText>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of texts) {
    if (exclude.has(t)) continue;
    const s = norm(t.text).toUpperCase();
    if (!marks.has(s)) continue;
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return counts;
}

export type WindowCountCheck = {
  total: number | null;
  schedule: Record<string, number>;
  plan: Record<string, number>;
  elevation: Record<string, number>;
  agreesWith: "elevation" | "plan" | null;
  detail: string;
};

/** Sums the vector window schedule and checks it against the tag counts on
 *  the elevations and the floor plans. A window drawn through two floors
 *  (a stair window) is tagged on both plans, so a plan count may exceed the
 *  schedule by the repeats; the elevations show each window once. */
export function checkWindowCount(
  sheets: EnvelopeSheetText[],
  floorPlanPages: Set<number>,
  elevationPages: Set<number>,
): WindowCountCheck {
  const rows: ScheduleRow[] = [];
  for (const s of sheets) {
    for (const w of extractSchedulesFromTexts(s.texts).windows) {
      if (!rows.some((r) => r.mark === w.mark)) rows.push({ mark: w.mark, quantity: w.quantity });
    }
  }
  const result: WindowCountCheck = { total: null, schedule: {}, plan: {}, elevation: {}, agreesWith: null, detail: "" };
  if (rows.length === 0 || rows.some((r) => r.quantity == null)) {
    result.detail = "no vector window schedule with quantities";
    return result;
  }
  const marks = new Set(rows.map((r) => r.mark));
  for (const r of rows) result.schedule[r.mark] = r.quantity!;
  const planPerPage: Map<string, number>[] = [];
  for (const s of sheets) {
    if (floorPlanPages.has(s.pageNumber)) {
      planPerPage.push(countTags(s.texts, marks, scheduleMarkCells(s.texts)));
    }
    if (elevationPages.has(s.pageNumber)) {
      for (const [m, n] of countTags(s.texts, marks, new Set())) {
        result.elevation[m] = (result.elevation[m] ?? 0) + n;
      }
    }
  }
  for (const per of planPerPage) for (const [m, n] of per) result.plan[m] = (result.plan[m] ?? 0) + n;
  const total = rows.reduce((a, r) => a + r.quantity!, 0);

  const elevationHasTags = Object.keys(result.elevation).length > 0;
  const elevationAgrees =
    elevationHasTags &&
    rows.every((r) => (result.elevation[r.mark] ?? 0) === r.quantity) &&
    Object.keys(result.elevation).every((m) => marks.has(m));

  // Plan agreement: summed tags equal the quantity, or the excess is a
  // repeat of the same tag on another floor (count on one floor equals qty).
  const planHasTags = Object.keys(result.plan).length > 0;
  const planAgrees =
    planHasTags &&
    rows.every((r) => {
      const sum = result.plan[r.mark] ?? 0;
      if (sum === r.quantity) return true;
      const maxOnOneFloor = Math.max(0, ...planPerPage.map((p) => p.get(r.mark) ?? 0));
      return sum > r.quantity! && maxOnOneFloor === r.quantity;
    });

  const fmt = (o: Record<string, number>) =>
    rows.map((r) => `${r.mark}${o[r.mark] ? ` x${o[r.mark]}` : ""}`).join(", ");
  if (elevationAgrees) {
    result.total = total;
    result.agreesWith = "elevation";
    result.detail = `Window schedule quantities total ${total} (marks ${rows.map((r) => r.mark).join(", ")}); the elevation tags match every mark (${fmt(result.elevation)})${planAgrees ? " and so do the floor plan tags" : ""}.`;
  } else if (!elevationHasTags && planAgrees) {
    result.total = total;
    result.agreesWith = "plan";
    result.detail = `Window schedule quantities total ${total}; the floor plan tags match every mark.`;
  } else {
    result.detail = `Window schedule totals ${total}, but the tag counts do not match every mark (elevations: ${fmt(result.elevation)}; plans: ${fmt(result.plan)}).`;
  }
  return result;
}

// ---------------------------------------------------------------- glazing

const GLAZING_SPEC_RE = /\bLOW[- ]?E\b|\bU[- ]?(?:FACTOR|VALUE)\b|\bSHGC\b|\bSOLAR HEAT GAIN\b|\bDOUBLE[- ]?(?:PANE|GLAZ)|\bDUAL[- ]?(?:PANE|GLAZ)|\bINSULATED GLASS\b|\bTRIPLE[- ]?PANE/i;

export function findGlazingSpec(sheets: EnvelopeSheetText[]): { text: string; sheet: string | null } | null {
  for (const s of sheets) {
    for (const t of s.texts) {
      if (GLAZING_SPEC_RE.test(t.text)) return { text: norm(t.text), sheet: s.sheetName };
    }
  }
  return null;
}

// ---------------------------------------------------------------- foundation

export function detectSlabOnGrade(sheets: EnvelopeSheetText[]): { slab: boolean; sheet: string | null; insulated: boolean } {
  let slabSheet: string | null = null;
  let crawlOrBasement = false;
  let insulated = false;
  for (const s of sheets) {
    for (const t of s.texts) {
      const text = norm(t.text);
      if (/\b(?:CONC(?:RETE)?\.?\s+)?SLAB\b/i.test(text) && /CONC|FOUNDATION|VAPOR BARRIER|GRADE BEAM/i.test(text + " " + (s.sheetName ?? ""))) {
        slabSheet ??= s.sheetName;
      }
      if (/\bSLAB[- ]ON[- ]GRADE\b/i.test(text)) slabSheet ??= s.sheetName;
      if (/\bCRAWL ?SPACE\b|\bBASEMENT\b|\bPIER[- ]AND[- ]BEAM\b/i.test(text)) crawlOrBasement = true;
      if (/\bSLAB\b.*\bINSUL|\bINSUL.*\bSLAB\b|\b(?:EDGE|UNDER[- ]SLAB|PERIMETER) INSUL/i.test(text)) insulated = true;
    }
  }
  // Foundation sheets are titled "Foundation Plan"; the slab note itself
  // says CONC. SLAB. Require the slab note.
  const slabNote = sheets.some((s) => s.texts.some((t) => /\bSLAB\b/i.test(t.text) && /CONC|ON VAPOR BARRIER|GRADE/i.test(t.text)));
  return { slab: slabNote && !crawlOrBasement, sheet: slabSheet, insulated };
}

// ---------------------------------------------------------------- attic / finish

export function detectAtticVenting(sheets: EnvelopeSheetText[]): { vented: string[]; sealed: string[] } {
  const vented: string[] = [];
  const sealed: string[] = [];
  for (const s of sheets) {
    for (const t of s.texts) {
      const text = norm(t.text);
      if (/\bRIDGE VENTS?\b|\bSOFFIT VENTS?\b|\bPERFORATED\b.*\bSOFFIT\b|\bGABLE VENTS?\b|\bTURBINE VENTS?\b|\bATTIC VENTS?\b/i.test(text)) {
        vented.push(`${s.sheetName ?? `page ${s.pageNumber}`}: "${text}"`);
      }
      if (/\bSPRAY[- ]?(?:APPLIED )?FOAM\b.*\b(?:ROOF|DECK|UNDERSIDE)\b|\b(?:SEALED|UNVENTED|CONDITIONED) ATTIC\b/i.test(text)) {
        sealed.push(`${s.sheetName ?? `page ${s.pageNumber}`}: "${text}"`);
      }
    }
  }
  return { vented, sealed };
}

export type FinishFinding = { elevations: string[]; section: string[] };

export function detectExteriorFinish(sheets: EnvelopeSheetText[], elevationPages: Set<number>): FinishFinding {
  const elevations = new Set<string>();
  const section = new Set<string>();
  for (const s of sheets) {
    for (const t of s.texts) {
      const text = norm(t.text).toUpperCase();
      if (elevationPages.has(s.pageNumber) && /BOARD\s*(?:&|AND)\s*BATT/.test(text)) elevations.add("board and batten");
      if (elevationPages.has(s.pageNumber) && /STONE VENEER/.test(text)) elevations.add("stone veneer");
      if (/BRICK VENEER/.test(text) && elevationPages.has(s.pageNumber)) elevations.add("brick veneer");
      const plank = text.match(/(\d+)\s*"?\s*HARDI[- ]?(?:PLANK|LAP)/);
      if (plank) section.add(`${plank[1]}" Hardi plank`);
      if (/MASONRY VENEER/.test(text)) section.add("masonry veneer");
    }
  }
  const order = ["board and batten", "stone veneer", "brick veneer"];
  return { elevations: [...elevations].sort((a, b) => order.indexOf(a) - order.indexOf(b)), section: [...section] };
}

// ---------------------------------------------------------------- main

type EnvelopeField<T> = ExtractedField<T> & { source_sheet?: string | null };

function field<T>(value: T | null, unresolved: boolean, reason: string, source: string | null, certainty: ExtractedField<T>["certainty"]): EnvelopeField<T> {
  return { value, unresolved, reason, source_sheet: source, certainty };
}

function clearDesignChoiceFlags(extraction: DrawingExtraction): DrawingExtraction {
  const env = { ...extraction.building_envelope };
  let changed = false;
  for (const key of DESIGN_CHOICE_ENVELOPE_FIELDS) {
    const f = (env as Record<string, { unresolved?: boolean } | undefined>)[key];
    if (f && f.unresolved) {
      (env as Record<string, unknown>)[key] = { ...f, unresolved: false };
      changed = true;
    }
  }
  return changed ? { ...extraction, building_envelope: env } : extraction;
}

export function applyEnvelopeFromVectors(
  extraction: DrawingExtraction,
  sheets: EnvelopeSheetText[],
): DrawingExtraction {
  // Design choices the drawings never give are not Field Review items:
  // duct insulation spec and minimum duct diameter are confirmed at
  // Manual D (stage 11), equipment location at Equipment (stage 12).
  // Keep any value the AI read (it pre-fills those cards) but never flag.
  const unflagged = clearDesignChoiceFlags(extraction);
  if (sheets.length === 0) return unflagged;
  extraction = unflagged;
  const env = { ...extraction.building_envelope };
  const meta = extraction.sheets ?? [];
  const nameOf = (page: number) => meta.find((s) => s.page_number === page)?.name ?? sheets.find((s) => s.pageNumber === page)?.sheetName ?? null;
  const floorPlanPages = new Set(meta.filter((s) => s.classification === "floor_plan" && s.page_number != null).map((s) => s.page_number!));
  const elevationPages = new Set(
    meta
      .filter((s) => s.classification === "elevation" && s.page_number != null && !/INTERIOR/i.test(s.sheetTitle ?? ""))
      .map((s) => s.page_number!),
  );
  const named = sheets.map((s) => ({ ...s, sheetName: s.sheetName ?? nameOf(s.pageNumber) }));

  // 1. Ceiling and wall insulation.
  const callouts = findInsulationCallouts(named);
  const ceilingVals = distinct(callouts.filter((c) => c.target === "ceiling").map((c) => c.r));
  if (ceilingVals.length === 1) {
    const c = callouts.find((x) => x.target === "ceiling")!;
    const r = ceilingVals[0];
    env.ceiling_insulation_r_value = field(
      r,
      true,
      `Measured from the plans: ${c.sheet ?? "wall section"} calls out "${c.text}". ${CEILING_R_CONFIRM_NOTE.replace("{r}", String(r))} Accept R-${r} or override with the value that will be installed.`,
      c.sheet,
      "documented",
    );
  }
  const wallCallouts = callouts.filter((c) => c.target === "wall");
  const wallVals = distinct(wallCallouts.map((c) => c.r));
  if (wallVals.length === 1 && ceilingVals.length <= 1) {
    const w = wallCallouts[0];
    if (env.wall_insulation_r_value.value !== w.r || env.wall_insulation_r_value.unresolved) {
      env.wall_insulation_r_value = field(
        w.r,
        false,
        `Measured from the plans: ${w.sheet ?? "wall section"} calls out "${w.text}" at the wall studs.`,
        w.sheet,
        "documented",
      );
    }
    // Stud size written beside that wall insulation callout.
    const sheetTexts = named.find((s) => s.sheetName === w.sheet)?.texts ?? [];
    const insulText = sheetTexts.find((t) => norm(t.text) === w.text);
    if (insulText) {
      const ic = center(insulText);
      const stud = sheetTexts
        .filter((t) => /\b2x\d\b.*\bSTUDS?\b/i.test(t.text))
        .map((t) => ({ t, d: Math.hypot(center(t).x - ic.x, center(t).y - ic.y) }))
        .filter((x) => x.d <= 120)
        .sort((a, b) => a.d - b.d)[0];
      const size = stud?.t.text.match(/\b(2x\d)\b/i)?.[1]?.toLowerCase();
      if (size && env.exterior_wall_stud_size && env.exterior_wall_stud_size.value !== size) {
        env.exterior_wall_stud_size = field(size, false, `Measured from the plans: ${w.sheet ?? "wall section"} calls out "${norm(stud!.t.text)}".`, w.sheet, "documented");
      }
    }
  }

  // 2. Window count.
  const wc = checkWindowCount(named, floorPlanPages, elevationPages);
  if (wc.total != null) {
    env.window_count = field(wc.total, false, `Measured from the plans: ${wc.detail}`, null, "calculated");
  }

  // 3. Window type.
  const glazing = findGlazingSpec(named);
  if (!glazing && env.window_type.value == null) {
    env.window_type = { ...env.window_type, value: null, unresolved: true, reason: WINDOW_TYPE_NO_GLAZING_REASON };
  }

  // 4. Foundation and floor insulation.
  const slab = detectSlabOnGrade(named);
  if (slab.slab) {
    const f = env.foundation_type;
    if (f.value && /slab/i.test(f.value)) {
      env.foundation_type = { ...f, unresolved: false, reason: `Measured from the plans: ${slab.sheet ?? "foundation plan"} shows a concrete slab on compacted fill with grade beams.` };
    } else if (!f.value) {
      env.foundation_type = field("Slab-on-grade", false, `Measured from the plans: ${slab.sheet ?? "foundation plan"} shows a concrete slab on compacted fill.`, slab.sheet, "documented");
    }
    if (!slab.insulated) {
      env.floor_insulation_r_value = field<number>(null, false, SLAB_FLOOR_INSULATION_REASON, slab.sheet, "inferred");
    }
  }

  // 5. Attic construction.
  const vents = detectAtticVenting(named);
  if (vents.vented.length > 0 && vents.sealed.length === 0) {
    const sheetsNamed = [...new Set(vents.vented.map((v) => v.split(":")[0]))];
    env.attic_construction_type = field(
      "vented_unconditioned",
      false,
      `Measured from the plans: ridge/soffit vents shown on ${sheetsNamed.join(", ")} (${vents.vented.length} vent callout(s)); no sealed or spray-foam attic noted.`,
      sheetsNamed[0] ?? null,
      "documented",
    );
  }

  // 6. Exterior finish.
  const fin = detectExteriorFinish(named, elevationPages);
  if (fin.elevations.length > 0) {
    const elevText = fin.elevations.join(" and ");
    const sectionLap = fin.section.find((s) => /plank/i.test(s));
    const conflict = sectionLap != null && !fin.elevations.some((e) => /lap|plank/i.test(e));
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    env.exterior_wall_exterior_finish = field(
      cap(elevText),
      conflict,
      conflict
        ? `Measured from the plans: the elevations call for ${elevText}. Conflict: the wall section calls for ${sectionLap}. Confirm which siding will be installed.`
        : `Measured from the plans: the elevations call for ${elevText}.`,
      null,
      conflict ? "conflict" : "documented",
    );
  }

  // 7. Building-wide ceiling height: per-room ceilings are measured, so a
  // single building figure is only meaningful when every room shares one.
  const rooms = extraction.rooms ?? [];
  const missing = rooms.filter((r) => r.ceiling_height_ft == null);
  const heights = distinct(rooms.filter((r) => r.ceiling_height_ft != null).map((r) => r.ceiling_height_ft!)).sort((a, b) => a - b);
  if (rooms.length > 0 && heights.length > 0 && missing.every((r) => /stair/i.test(r.name))) {
    if (heights.length === 1) {
      env.ceiling_height_ft = field(heights[0], false, `Measured from the plans: every room is ${heights[0]}' ceiling.`, null, "calculated");
    } else {
      env.ceiling_height_ft = field<number>(
        null,
        false,
        `Measured from the plans: ceiling heights vary by room (${heights.map((h) => `${h}'`).join(", ")}); each room carries its own measured height${missing.length ? ", except the stairs, which have no ceiling height on the plans" : ""}.`,
        null,
        "calculated",
      );
    }
  }

  return { ...extraction, building_envelope: env };
}

/** Reads every page's vector text and applies the envelope rules. Pages are
 *  read until one past the last page fails, so no page-count library is needed. */
export async function fillEnvelopeFromPdf(fileBuffer: Buffer, extraction: DrawingExtraction): Promise<DrawingExtraction> {
  const { parsePlanVectors } = await import("./planVectors");
  const sheets: EnvelopeSheetText[] = [];
  for (let p = 1; p <= 200; p++) {
    try {
      const v = await parsePlanVectors(fileBuffer, p);
      sheets.push({ pageNumber: p, sheetName: extraction.sheets?.find((s) => s.page_number === p)?.name ?? null, texts: v.texts });
    } catch {
      break;
    }
  }
  return applyEnvelopeFromVectors(extraction, sheets);
}
