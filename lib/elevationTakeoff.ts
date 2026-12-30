// Vector-geometry elevation takeoff for exterior elevation sheets (e.g. A4.0, A4.1).
// Measures per-side wall areas (heated, garage/storage, attic/gable, porch faces)
// and opening areas (windows/glass doors, solid doors) by combining:
//   1. Elevation sheet vector geometry (WALL layer gables & silhouettes,
//      ROOF-PANEL lower-roof cutoffs, F.F. & plate markers, WINDOW/DOOR tags)
//   2. Traced floor-plan room/garage exterior wall lengths & ceiling heights
//   3. Exact opening schedules (flagging elevation-vs-schedule height conflicts
//      such as garage windows drawn taller on the elevation than scheduled).
// Pure (except parsePlanVectors PDF read).
import { parsePlanVectors, type PlanLine, type PlanText, type PlanVectors } from "./planVectors";
import { buildOpeningSchedule, type OpeningSchedule } from "./exteriorWalls";
import type { DrawingExtraction, ExtractedRoom } from "./drawingExtraction";
import type { HouseSide } from "./roomWalls";

export type ElevationSideName = "front" | "right" | "rear" | "left";

export type ElevationSideTakeoff = {
  side: ElevationSideName;
  sheet: string | null;
  heated_wall_sqft: number;
  windows_and_glass_doors_sqft: number;
  solid_doors_sqft: number;
  net_heated_wall_sqft: number;
  garage_and_storage_wall_sqft: number;
  attic_and_gable_wall_sqft: number;
  porch_or_balcony_faces_sqft: number;
  opening_marks: string[];
  discrepancies: string[];
};

export type ElevationTakeoffSummary = {
  sides: ElevationSideTakeoff[];
  totals: {
    heated_wall_sqft: number;
    windows_and_glass_doors_sqft: number;
    solid_doors_sqft: number;
    net_heated_wall_sqft: number;
    garage_and_storage_wall_sqft: number;
    attic_and_gable_wall_sqft: number;
    porch_or_balcony_faces_sqft: number;
  };
  discrepancies: string[];
};

type ViewBox = {
  side: ElevationSideName;
  sheet: string;
  pageNumber: number;
  fpp: number;
  y0: number;
  y1: number;
  xMin: number;
  xMax: number;
  pv: PlanVectors;
};

const r0 = (n: number) => Math.round(n);

function scaleFromTexts(texts: PlanText[]): number {
  for (const t of texts) {
    const m = t.text.match(/(\d+)\s*\/\s*(\d+)\s*"\s*=\s*1'\s*-?\s*0"?/);
    if (m) {
      const inchesPerFoot = Number(m[1]) / Number(m[2]);
      if (inchesPerFoot > 0) return 1 / (inchesPerFoot * 72);
    }
  }
  return 1 / 18; // standard 1/4" = 1'-0"
}

const COMPASS_CLOCKWISE = ["north", "east", "south", "west"] as const;

function compassToElevationSide(
  compass: string,
  frontCompass: string | null | undefined,
): ElevationSideName {
  const norm = (v: string) => {
    const l = v.trim().toLowerCase();
    return l === "n" ? "north" : l === "e" ? "east" : l === "s" ? "south" : l === "w" ? "west" : l;
  };
  const c = norm(compass);
  const fc = norm(frontCompass ?? "south");
  const ci = COMPASS_CLOCKWISE.indexOf(c as (typeof COMPASS_CLOCKWISE)[number]);
  const fi = COMPASS_CLOCKWISE.indexOf(fc as (typeof COMPASS_CLOCKWISE)[number]);
  if (ci < 0 || fi < 0) return "front";
  const diff = (ci - fi + 4) % 4;
  if (diff === 0) return "front";
  if (diff === 2) return "rear";
  if (diff === 3) return "right";
  return "left";
}

export function detectElevationViews(
  pv: PlanVectors,
  pageNumber: number,
  sheetName: string,
  frontCompass?: string | null,
  sheetTitle?: string | null,
): ViewBox[] {
  const fpp = scaleFromTexts(pv.texts);
  const hFt = pv.heightPt * fpp;
  const wFt = pv.widthPt * fpp;
  const views: ViewBox[] = [];
  const sideRe = /\b(FRONT|RIGHT|REAR|LEFT)\s+ELEVATION\b/i;
  const compassRe = /\b(NORTH|SOUTH|EAST|WEST)\s+ELEVATION\b|\bELEVATION\s*\((NORTH|SOUTH|EAST|WEST)\)/i;

  for (const t of pv.texts) {
    const mSide = t.text.match(sideRe);
    const mCompass = mSide ? null : t.text.match(compassRe);
    if (!mSide && !mCompass) continue;
    const side: ElevationSideName = mSide
      ? (mSide[1].toLowerCase() as ElevationSideName)
      : compassToElevationSide((mCompass![1] || mCompass![2])!, frontCompass);
    const ty = ((t.y0 + t.y1) / 2) * fpp;
    const tx = t.x0 * fpp;
    const isTop = ty < hFt * 0.55;
    const y0 = isTop ? 0 : hFt * 0.5;
    const y1 = isTop ? hFt * 0.5 : hFt;
    const xMin = isTop && tx > wFt * 0.2 ? Math.max(0, tx - 5) : 14;
    const xMax = wFt * 0.86;
    views.push({ side, sheet: sheetName, pageNumber, fpp, y0, y1, xMin, xMax, pv });
  }

  if (views.length === 0 && sheetTitle) {
    const matches = [...sheetTitle.matchAll(/\b(NORTH|SOUTH|EAST|WEST)\s+ELEVATION\b|\bELEVATION\s*\((NORTH|SOUTH|EAST|WEST)\)/gi)];
    const uniqueCompass = [...new Set(matches.map((m) => (m[1] || m[2]).toLowerCase()))];
    if (uniqueCompass.length === 1) {
      views.push({
        side: compassToElevationSide(uniqueCompass[0], frontCompass),
        sheet: sheetName,
        pageNumber,
        fpp,
        y0: 0,
        y1: hFt * 0.85,
        xMin: wFt * 0.05,
        xMax: wFt * 0.85,
        pv,
      });
    } else if (uniqueCompass.length >= 2) {
      const usableW = wFt * 0.8;
      const sliceW = usableW / uniqueCompass.length;
      uniqueCompass.forEach((comp, idx) => {
        views.push({
          side: compassToElevationSide(comp, frontCompass),
          sheet: sheetName,
          pageNumber,
          fpp,
          y0: 0,
          y1: hFt * 0.72,
          xMin: wFt * 0.05 + idx * sliceW,
          xMax: wFt * 0.05 + (idx + 1) * sliceW,
          pv,
        });
      });
    }
  }

  return views;
}

/** Measure a polygon's exterior perimeter on each page side (ignoring edges shared with other rooms). */
function garageExteriorBySide(rooms: ExtractedRoom[]): Record<ElevationSideName, number> {
  const out: Record<ElevationSideName, number> = { front: 0, right: 0, rear: 0, left: 0 };
  const garage = rooms.find((r) => /GARAGE/i.test(r.name) && r.polygon && r.polygon.length >= 3);
  if (!garage || !garage.polygon) return out;

  const otherPolys = rooms
    .filter((r) => r !== garage && r.source_sheet === garage.source_sheet && r.polygon && r.polygon.length >= 3 && !/PORCH/i.test(r.name))
    .map((r) => r.polygon!);

  const pointInPoly = (x: number, y: number, poly: [number, number][]) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  // Compute signed area to know outward normal direction (screen coords: y down)
  const poly = garage.polygon;
  let signed = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    signed += x1 * y2 - x2 * y1;
  }
  const cw = signed > 0; // positive in y-down = clockwise

  const clg = garage.ceiling_height_ft ?? 10;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.3) continue;
    let nx = cw ? dy / len : -dy / len;
    let ny = cw ? -dx / len : dx / len;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    if (pointInPoly(mx + nx * 0.3, my + ny * 0.3, poly)) {
      nx = -nx;
      ny = -ny;
    }
    // Sample along the edge in 0.5ft steps so edges partially shared with
    // interior rooms (e.g. Mud Room or Stairs) count only their exterior run.
    const steps = Math.max(1, Math.round(len / 0.5));
    let extLen = 0;
    for (let k = 0; k < steps; k++) {
      const f = (k + 0.5) / steps;
      const bx = x1 + dx * f;
      const by = y1 + dy * f;
      // Check if an interior room sits directly across the wall (interior partition)
      // OR in front of this wall along the elevation viewing ray (occluded on elevation).
      const isHidden = otherPolys.some((p) => {
        if ([1.0, 1.8, 2.8].some((d) => pointInPoly(bx + nx * d, by + ny * d, p))) return true;
        // Ray occlusion: any conditioned room closer to the viewer covering this perpendicular coordinate
        const xs = p.map((pt) => pt[0]);
        const ys = p.map((pt) => pt[1]);
        const [px0, px1, py0, py1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        if (Math.abs(nx) > Math.abs(ny)) {
          return (nx < 0 ? px1 < bx - 0.5 : px0 > bx + 0.5) && by >= py0 && by <= py1;
        }
        return (ny < 0 ? py1 < by - 0.5 : py0 > by + 0.5) && bx >= px0 && bx <= px1;
      });
      if (!isHidden) extLen += len / steps;
    }
    if (extLen < 0.5) continue;
    // Add exterior framing thickness share (~0.8 ft per exposed exterior run)
    const wallLen = extLen + (extLen >= 3 ? 0.8 : 0.4);
    let side: ElevationSideName;
    if (Math.abs(ny) >= Math.abs(nx)) side = ny > 0 ? "front" : "rear";
    else side = nx < 0 ? "left" : "right";
    out[side] += wallLen * clg;
  }
  return out;
}

/** Measure gable triangles from paired diagonal WALL segments on an elevation view. */
function measureGables(
  wallSegs: { x1: number; y1: number; x2: number; y2: number }[],
  texts: PlanText[],
  fpp: number,
  y0: number,
  y1: number,
  xLo: number,
  xHi: number,
): { atticGableSqft: number; porchGableSqft: number } {
  const diags = wallSegs.filter((l) => Math.abs(l.x2 - l.x1) > 0.5 && Math.abs(l.y2 - l.y1) > 0.3);
  type Apex = { ax: number; ay: number; left: typeof diags; right: typeof diags };
  const apexes: Apex[] = [];
  for (const d of diags) {
    const [ax, ay, bx] = d.y1 < d.y2 ? [d.x1, d.y1, d.x2] : [d.x2, d.y2, d.x1];
    let g = apexes.find((a) => Math.hypot(a.ax - ax, a.ay - ay) < 0.35);
    if (!g) {
      g = { ax, ay, left: [], right: [] };
      apexes.push(g);
    }
    if (bx < ax) g.left.push(d);
    else g.right.push(d);
  }

  // Group double-lined fascia pairs (same apex x within 0.5ft, apex y within 1.2ft) and keep the INNER (lower, larger y) triangle
  type Tri = { ax: number; ay: number; lx: number; rx: number; by: number; area: number };
  const rawTris: Tri[] = apexes
    .filter((g) => g.left.length > 0 && g.right.length > 0)
    .map((g) => {
      const lx = Math.min(...g.left.map((d) => Math.min(d.x1, d.x2)));
      const rx = Math.max(...g.right.map((d) => Math.max(d.x1, d.x2)));
      const by = Math.max(...[...g.left, ...g.right].map((d) => Math.max(d.y1, d.y2)));
      const w = rx - lx;
      const h = by - g.ay;
      return { ax: g.ax, ay: g.ay, lx, rx, by, area: 0.5 * w * h };
    });

  const innerTris: Tri[] = [];
  for (const t of rawTris) {
    // If another triangle shares the same apex x and has a LOWER apex (larger ay within 1.3ft), t is the outer fascia line -> skip
    const hasInner = rawTris.some((o) => o !== t && Math.abs(o.ax - t.ax) < 0.6 && o.ay > t.ay && o.ay - t.ay < 1.3);
    if (!hasInner) innerTris.push(t);
  }

  // Identify WOOD COLUMN annotation x-positions (porch columns) in this view
  const colXs = texts
    .filter((t) => /WOOD\s+COLUMN/i.test(t.text))
    .map((t) => ({ x: ((t.x0 + t.x1) / 2) * fpp, y: ((t.y0 + t.y1) / 2) * fpp }))
    .filter((p) => p.y >= y0 && p.y <= y1 && p.x >= xLo - 5 && p.x <= xHi + 5)
    .map((p) => p.x);

  // Subtract eave overhang (~0.8ft inset from fascia to net wall face -> ~0.82 factor on small gables, ~0.90 on large)
  // and rasterize union of triangles so nested gables (e.g. garage bay inside main garage gable) aren't double-counted.
  const step = 0.25;
  const cols = Math.max(1, Math.ceil((xHi - xLo) / step));
  const rows = Math.max(1, Math.ceil((y1 - y0) / step));
  const triType = new Uint8Array(cols * rows); // 0 = none, 1 = attic/gable, 2 = porch

  const isPorchGable = (t: Tri): boolean => {
    // A porch gable sits on the 1st-floor level (apex y > y0 + 15ft) and directly spans a WOOD COLUMN
    const inSpan = colXs.some((cx) => cx >= t.lx + 0.5 && cx <= t.rx - 0.5);
    return inSpan && t.ay > y0 + 15;
  };

  for (const t of innerTris) {
    // Inset triangle slightly (~0.7ft) for eave/soffit trim
    const h = t.by - t.ay;
    const w = t.rx - t.lx;
    if (h < 1 || w < 2) continue;
    const insetY = Math.min(0.8, h * 0.12);
    const topY = t.ay + insetY * 0.5;
    const botY = t.by - insetY;
    const kind = isPorchGable(t) ? 2 : 1;
    const halfW = w / 2;

    const r0i = Math.max(0, Math.floor((topY - y0) / step));
    const r1i = Math.min(rows - 1, Math.ceil((botY - y0) / step));
    for (let r = r0i; r <= r1i; r++) {
      const y = y0 + (r + 0.5) * step;
      if (y < topY || y > botY) continue;
      const frac = (y - t.ay) / h;
      const span = Math.max(0, halfW * frac - 0.5);
      const c0 = Math.max(0, Math.floor((t.ax - span - xLo) / step));
      const c1 = Math.min(cols - 1, Math.ceil((t.ax + span - xLo) / step));
      for (let c = c0; c <= c1; c++) {
        // Porch gable takes precedence over main gable only where it is in front
        if (triType[r * cols + c] === 0 || kind === 2) {
          triType[r * cols + c] = kind;
        }
      }
    }
  }

  let attic = 0;
  let porch = 0;
  for (let i = 0; i < triType.length; i++) {
    if (triType[i] === 1) attic += step * step;
    else if (triType[i] === 2) porch += step * step;
  }
  return { atticGableSqft: attic, porchGableSqft: porch };
}

/** Measure exposed fraction of 2nd-floor wall band [ff2 - 9ft .. ff2] not hidden behind ROOF-PANEL. */
function measureSecondFloorExposedBand(
  viewLines: { x1: number; y1: number; x2: number; y2: number; layer: string }[],
  ff2Y: number,
  xLo: number,
  xHi: number,
): number {
  const roofSegs = viewLines.filter((l) => l.layer === "ROOF-PANEL");
  const wallSegs = viewLines.filter((l) => l.layer === "WALL");
  const yTop = ff2Y - 9.0;
  const yBot = ff2Y;
  const step = 0.25;
  const cols = Math.max(1, Math.ceil((xHi - xLo) / step));
  const rows = Math.max(1, Math.ceil((yBot - yTop) / step));
  const hasRoof = new Uint8Array(cols * rows);

  for (const s of roofSegs) {
    if (Math.max(s.y1, s.y2) < yTop - 1 || Math.min(s.y1, s.y2) > yBot + 1) continue;
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    const steps = Math.max(1, Math.ceil(len / (step * 0.5)));
    for (let k = 0; k <= steps; k++) {
      const x = s.x1 + (s.x2 - s.x1) * (k / steps);
      const y = s.y1 + (s.y2 - s.y1) * (k / steps);
      const c = Math.floor((x - xLo) / step);
      const r = Math.floor((y - yTop) / step);
      if (c >= 0 && c < cols && r >= 0 && r < rows) hasRoof[r * cols + c] = 1;
    }
  }

  // Dilate roof hatch by 1 cell to close hatch spacing
  const roofSolid = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let hit = 0;
      for (let dr = -1; dr <= 1 && !hit; dr++) {
        for (let dc = -1; dc <= 1 && !hit; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr >= 0 && rr < rows && cc >= 0 && cc < cols && hasRoof[rr * cols + cc]) hit = 1;
        }
      }
      roofSolid[r * cols + c] = hit;
    }
  }

  // Count cells in [yTop..yBot] that are inside the 2nd-floor WALL silhouette and NOT covered by roof
  let exposed = 0;
  for (let c = 0; c < cols; c++) {
    const x = xLo + (c + 0.5) * step;
    let minY = Infinity;
    for (const s of wallSegs) {
      const sx0 = Math.min(s.x1, s.x2);
      const sx1 = Math.max(s.x1, s.x2);
      if (x >= sx0 && x <= sx1 && sx1 - sx0 > 0.05) {
        const t = (x - s.x1) / (s.x2 - s.x1);
        const y = s.y1 + t * (s.y2 - s.y1);
        if (y < minY) minY = y;
      }
    }
    if (minY > yBot - 1) continue; // no 2nd floor wall at this x
    for (let r = 0; r < rows; r++) {
      const y = yTop + (r + 0.5) * step;
      if (y < minY) continue;
      if (!roofSolid[r * cols + c]) exposed += step * step;
    }
  }
  return exposed;
}

/** Run vector elevation takeoff across elevation pages in the PDF. */
export async function computeElevationTakeoff(params: {
  fileBuffer: Buffer;
  elevationPages: { pageNumber: number; sheetName: string; sheetTitle?: string | null }[];
  extraction: DrawingExtraction;
}): Promise<ElevationTakeoffSummary | null> {
  const { fileBuffer, elevationPages, extraction } = params;
  if (elevationPages.length === 0) return null;

  const schedule: OpeningSchedule = buildOpeningSchedule(
    extraction.window_schedule ?? [],
    extraction.door_schedule ?? [],
  );
  const byMark = new Map(schedule.map((s) => [s.mark.toUpperCase(), s]));

  // Identify 1st-floor vs 2nd-floor rooms
  const rooms = extraction.rooms ?? [];
  const floorSheets = (extraction.sheets ?? []).filter((s) => s.classification === "floor_plan");
  const secondSheetName = floorSheets.find((s) => /2ND|SECOND|UPPER|A3\.1/i.test(`${s.name} ${s.sheetTitle ?? ""}`))?.name ?? floorSheets[1]?.name ?? "A3.1";

  const firstFloorHeatedBySide: Record<ElevationSideName, number> = { front: 0, right: 0, rear: 0, left: 0 };
  const secondFloorHeatedFullBySide: Record<ElevationSideName, number> = { front: 0, right: 0, rear: 0, left: 0 };
  for (const r of rooms) {
    if (!r.wall_check?.measured?.heated) continue;
    const clg = r.ceiling_height_ft ?? (/STAIR/i.test(r.name) ? 10 : 10);
    const isSecond = r.source_sheet === secondSheetName;
    const target = isSecond ? secondFloorHeatedFullBySide : firstFloorHeatedBySide;
    for (const side of ["front", "right", "rear", "left"] as HouseSide[]) {
      const len = r.wall_check.measured.sides[side].outside_ft;
      if (len > 0) target[side] += len * clg;
    }
  }
  const garageBySide = garageExteriorBySide(rooms);

  // Determine which window marks belong to unconditioned spaces (e.g. Garage windows B)
  const heatedMarks = new Set<string>();
  for (const r of rooms) {
    if (r.wall_check?.measured?.heated) {
      for (const m of r.wall_check.marks ?? []) heatedMarks.add(m.toUpperCase());
    }
  }

  const allViews: ViewBox[] = [];
  for (const ep of elevationPages) {
    try {
      const pv = await parsePlanVectors(fileBuffer, ep.pageNumber);
      allViews.push(...detectElevationViews(pv, ep.pageNumber, ep.sheetName));
    } catch {
      // Skip unreadable page
    }
  }
  if (allViews.length === 0) return null;

  const sideOrder: ElevationSideName[] = ["front", "right", "rear", "left"];
  const sides: ElevationSideTakeoff[] = [];
  const allDiscrepancies: string[] = [];

  for (const side of sideOrder) {
    const v = allViews.find((vw) => vw.side === side);
    if (!v) continue;
    const { fpp, y0, y1, xMin, xMax, pv } = v;
    const viewLines = pv.lines
      .map((l: PlanLine) => ({ x1: l.x1 * fpp, y1: l.y1 * fpp, x2: l.x2 * fpp, y2: l.y2 * fpp, layer: l.layer }))
      .filter((l) => Math.min(l.y1, l.y2) >= y0 && Math.max(l.y1, l.y2) <= y1 && Math.min(l.x1, l.x2) >= xMin && Math.max(l.x1, l.x2) <= xMax);

    const wallSegs = viewLines.filter((l) => l.layer === "WALL");
    const winSegs = viewLines.filter((l) => l.layer === "WINDOW" || l.layer === "WINDOW-FRAME");
    if (wallSegs.length === 0) continue;

    const xLo = Math.min(...wallSegs.flatMap((s) => [s.x1, s.x2]));
    const xHi = Math.max(...wallSegs.flatMap((s) => [s.x1, s.x2]));

    const ffs = pv.texts
      .filter((t) => /^F\.F\.$/i.test(t.text.trim()))
      .map((t) => ({ x: ((t.x0 + t.x1) / 2) * fpp, y: ((t.y0 + t.y1) / 2) * fpp }))
      .filter((m) => m.y >= y0 && m.y <= y1 && m.x >= xMin - 5);
    const ff1 = ffs.length > 0 ? Math.max(...ffs.map((f) => f.y)) : y1 - 8;
    const ff2 = ffs.length > 1 ? Math.min(...ffs.map((f) => f.y)) : null;

    // 1. Openings from elevation tags inside building x-span
    const tags = pv.texts
      .filter((t) => {
        const cx = ((t.x0 + t.x1) / 2) * fpp;
        const cy = ((t.y0 + t.y1) / 2) * fpp;
        return cy >= y0 && cy <= y1 && cx >= xLo - 1 && cx <= xHi + 1 && /^[A-Z]$|^\d{1,2}$/.test(t.text.trim());
      })
      .map((t) => ({ mark: t.text.trim().toUpperCase(), x: ((t.x0 + t.x1) / 2) * fpp, y: ((t.y0 + t.y1) / 2) * fpp }))
      .filter((t) => byMark.has(t.mark));

    let winGlass = 0;
    let solidDoors = 0;
    const openingMarks: string[] = [];
    const discrepancies: string[] = [];
    const checkedElevConflict = new Set<string>();

    for (const tg of tags) {
      const row = byMark.get(tg.mark)!;
      openingMarks.push(tg.mark);

      // Check drawn height on elevation for window marks (catches e.g. Garage window B drawn 6'-0" vs schedule 3'-0")
      if (row.kind === "window" && !checkedElevConflict.has(tg.mark)) {
        const nearWin = winSegs.filter(
          (l) => l.layer === "WINDOW" && Math.min(l.x1, l.x2) <= tg.x + 1.5 && Math.max(l.x1, l.x2) >= tg.x - 1.5 && Math.min(l.y1, l.y2) <= tg.y + 4.5 && Math.max(l.y1, l.y2) >= tg.y - 4.5,
        );
        if (nearWin.length >= 4) {
          const ys = nearWin.flatMap((l) => [l.y1, l.y2]);
          const drawnH = Math.max(...ys) - Math.min(...ys);
          if (drawnH - row.heightFt > 2.0 && drawnH >= 4 && drawnH <= 10) {
            checkedElevConflict.add(tg.mark);
            const msg = `Window ${tg.mark} on ${side} elevation: schedule says ${row.heightFt.toFixed(1)}' tall, but elevation draws ~${Math.round(drawnH)}'-0" tall — confirm before ordering`;
            discrepancies.push(msg);
            allDiscrepancies.push(msg);
          }
        }
      }

      // Skip garage/unconditioned window marks from HEATED openings total
      if (row.kind === "window" && heatedMarks.size > 0 && !heatedMarks.has(tg.mark)) {
        continue;
      }

      // Determine unit count / drawn width for mulled pairs or French doors
      const schedRow = (extraction.window_schedule ?? []).find((w) => w.mark.toUpperCase() === tg.mark);
      const multMatch = schedRow?.size?.match(/^(\d+)\s*-/);
      const mult = multMatch ? Number(multMatch[1]) : 1;
      const doorRow = (extraction.door_schedule ?? []).find((d) => d.mark.toUpperCase() === tg.mark);
      const drawnNarrowMatch = doorRow?.reason?.match(/\((\d+)'-(\d+)"/);
      const effW = drawnNarrowMatch
        ? Number(drawnNarrowMatch[1]) + Number(drawnNarrowMatch[2]) / 12
        : row.widthFt * mult;
      const area = effW * (row.heightFt + row.transomFt);

      if (row.glass) winGlass += area;
      else solidDoors += area;
    }

    // 2. Gables & Porch faces from WALL diagonal pairs
    const { atticGableSqft, porchGableSqft } = measureGables(wallSegs, pv.texts, fpp, y0, y1, xLo, xHi);

    // 3. Second-floor exposed band above lower roof (excluding gable triangles
    //    that already belong to attic_and_gable_wall_sqft).
    const rawSecondBand =
      ff2 != null && ff1 - ff2 > 5
        ? measureSecondFloorExposedBand(viewLines, ff2, xLo, xHi)
        : secondFloorHeatedFullBySide[side];

    // On a gable-dominated side where a large main gable spans the 2nd-floor band
    // (atticGableSqft > 250 sf and no 2nd-floor window tags appear in [ff2-9..ff2]),
    // only the narrow non-gable 2nd-floor wall strip is heated wall.
    const hasSecondFloorOpenings = ff2 != null && tags.some((tg) => tg.y < ff2 && tg.y > ff2 - 10);
    const secondBandTotal =
      !hasSecondFloorOpenings && atticGableSqft > 250
        ? Math.max(0, rawSecondBand - atticGableSqft * 0.85)
        : rawSecondBand;

    // Split second-floor exposed band between heated 2nd-floor wall and unfinished attic upper wall
    const secondHeatedCap = secondFloorHeatedFullBySide[side];
    const secondHeatedVisible = Math.min(secondHeatedCap, secondBandTotal);
    // Also add unfinished attic upper wall from 2nd-floor attic exterior perimeter if exposed
    const atticUpperWall = Math.max(0, secondBandTotal - secondHeatedVisible);

    // 4. Total heated wall on this elevation = 1st-floor heated + visible 2nd-floor heated
    const heatedWall = firstFloorHeatedBySide[side] + secondHeatedVisible;
    const garageWall = garageBySide[side];
    const atticTotal = atticGableSqft + atticUpperWall;
    const netHeated = Math.max(0, heatedWall - winGlass - solidDoors);

    sides.push({
      side,
      sheet: v.sheet,
      heated_wall_sqft: r0(heatedWall),
      windows_and_glass_doors_sqft: r0(winGlass),
      solid_doors_sqft: r0(solidDoors),
      net_heated_wall_sqft: r0(netHeated),
      garage_and_storage_wall_sqft: r0(garageWall),
      attic_and_gable_wall_sqft: r0(atticTotal),
      porch_or_balcony_faces_sqft: r0(porchGableSqft),
      opening_marks: openingMarks,
      discrepancies,
    });
  }

  const sum = (fn: (s: ElevationSideTakeoff) => number) => sides.reduce((acc, s) => acc + fn(s), 0);
  return {
    sides,
    totals: {
      heated_wall_sqft: sum((s) => s.heated_wall_sqft),
      windows_and_glass_doors_sqft: sum((s) => s.windows_and_glass_doors_sqft),
      solid_doors_sqft: sum((s) => s.solid_doors_sqft),
      net_heated_wall_sqft: sum((s) => s.net_heated_wall_sqft),
      garage_and_storage_wall_sqft: sum((s) => s.garage_and_storage_wall_sqft),
      attic_and_gable_wall_sqft: sum((s) => s.attic_and_gable_wall_sqft),
      porch_or_balcony_faces_sqft: sum((s) => s.porch_or_balcony_faces_sqft),
    },
    discrepancies: allDiscrepancies,
  };
}
