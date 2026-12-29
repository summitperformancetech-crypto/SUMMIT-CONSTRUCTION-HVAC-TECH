// End-to-end replay test against the real git-ignored Schneider PDF and the
// recorded vision output from a live run (schneider-run2-vision.json).
// Runs through the SAME geometry, exterior-wall, merge, floor-stacking,
// niche-folding, duct-default, and volume functions that
// app/api/drawings/extract/route.ts executes.
//
// Never commits private fixture names or numbers; skips cleanly when local
// fixtures are absent. Set SUMMIT_TAKEOFF_REPORT=1 to emit a detailed report
// to /tmp/summit-replay-report.txt.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "fs";
import path from "node:path";
import { findTextRuns, parsePageSegments } from "../pdfRoomGeometry";
import { tryVectorRoomGeometry } from "../vectorRoomGeometryStage";
import { foldFixtureNicheRooms, settleMeasuredTakeoff, spacesFromLabeledRooms } from "../sheetTakeoff";
import { buildMinimalRoomFromGeometry } from "../sheetMeasurement";
import { applyDuctFallbackDefaults, computeRoomVolumes, type DrawingExtraction } from "../drawingExtraction";
import type { MeasuredSheet } from "../roomArea";
import { isClosetName } from "../roomMatch";
import { ceilingAndFloor } from "../roomWalls";

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");
const VISION_PATH = path.join(FIXTURES, "schneider-run2-vision.json");
const GOLDEN_A30 = path.join(FIXTURES, "golden-rooms.json");
const GOLDEN_A31 = path.join(FIXTURES, "golden-A3.1.json");
const REPORT = process.env.SUMMIT_TAKEOFF_REPORT === "1";
const REPORT_PATH = "/tmp/summit-replay-report.txt";

type GoldenRoom = { name: string; kind: string; sqft: number; poly: [number, number][] };
type GoldenFile = { sheet: string; feet_per_point?: number; printed?: Record<string, number>; rooms: GoldenRoom[] };

function haveFixtures(): boolean {
  return [PDF, VISION_PATH, GOLDEN_A30, GOLDEN_A31].every((p) => existsSync(p));
}

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function centroid(poly: [number, number][]): [number, number] {
  return [
    poly.reduce((s, p) => s + p[0], 0) / poly.length,
    poly.reduce((s, p) => s + p[1], 0) / poly.length,
  ];
}

function sampleInterior(poly: [number, number][]): [number, number][] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  const pts: [number, number][] = [];
  for (let i = 1; i <= 7; i++) {
    for (let j = 1; j <= 7; j++) {
      const x = x0 + ((x1 - x0) * i) / 8;
      const y = y0 + ((y1 - y0) * j) / 8;
      if (pointInPoly(x, y, poly)) pts.push([x, y]);
    }
  }
  if (pts.length === 0) pts.push(centroid(poly));
  return pts;
}

function overlapScore(a: [number, number][], b: [number, number][]): number {
  const pa = sampleInterior(a);
  const pb = sampleInterior(b);
  const inB = pa.filter(([x, y]) => pointInPoly(x, y, b)).length / pa.length;
  const inA = pb.filter(([x, y]) => pointInPoly(x, y, a)).length / pb.length;
  return Math.max(inA, inB);
}

describe.skipIf(!haveFixtures())("live run2 replay through extract takeoff pipeline", () => {
  it("replays vision + PDF and auto-fills measured areas, outside walls, and floor stacking", async () => {
    const fileBuffer = readFileSync(PDF);
    const vision = JSON.parse(readFileSync(VISION_PATH, "utf8")) as DrawingExtraction;
    const g30 = JSON.parse(readFileSync(GOLDEN_A30, "utf8")) as GoldenFile;
    const g31 = JSON.parse(readFileSync(GOLDEN_A31, "utf8")) as GoldenFile;

    const formatPrintedCaption = (title: string, printed?: Record<string, number>) => {
      if (!printed) return "";
      const parts = Object.entries(printed).map(([k, v]) => `${k.toUpperCase() === "AC" ? "A/C" : k.toUpperCase()}: ${v.toLocaleString("en-US")} S.F.`);
      return `${title.toUpperCase()} (${parts.join(", ")})`;
    };
    const sheetSpecs = [
      { page: 6, sheetId: "sheet-a30", sheetName: g30.sheet || "A3.0", sheetTitle: "1st Floor Plan", golden: g30, printedCaption: formatPrintedCaption("1st Floor Plan", g30.printed) },
      { page: 7, sheetId: "sheet-a31", sheetName: g31.sheet || "A3.1", sheetTitle: "2nd Floor Plan", golden: g31, printedCaption: formatPrintedCaption("2nd Floor Plan", g31.printed) },
    ];

    const measuredSheets: MeasuredSheet[] = [];
    const pageBySheetId = new Map<string, number>();

    for (const spec of sheetSpecs) {
      pageBySheetId.set(spec.sheetId, spec.page);
      const parsed = await parsePageSegments(fileBuffer, spec.page);
      const textRuns = findTextRuns(parsed.segments);
      const feetPerPoint = spec.golden.feet_per_point ?? 1 / 18;
      const pageWidthFt = parsed.widthPt * feetPerPoint;
      const pageHeightFt = parsed.heightPt * feetPerPoint;

      // Deterministic OCR oracle for label crops (matches golden room labels at
      // their printed positions) and the printed area-breakdown caption.
      const ocrLabel = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
        const cx = (crop.x0 + crop.x1) / 2;
        const cy = (crop.y0 + crop.y1) / 2;
        const hit = spec.golden.rooms.find((r) => pointInPoly(cx, cy, r.poly));
        return hit ? hit.name.toUpperCase() : "";
      };
      const ocrCaption = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
        // The sheet-total caption sits near the bottom of the sheet
        if (crop.y0 > 0.75) return spec.printedCaption;
        return ocrLabel(crop);
      };

      const vector = await tryVectorRoomGeometry({
        fileBuffer,
        pageNumber: spec.page,
        feetPerPoint,
        textRuns,
        ocr: ocrCaption,
        ocrLabel,
        wholeDocumentRoomNames: vision.rooms.map((r) => r.name),
      });
      expect(vector).not.toBeNull();

      const spaces = await spacesFromLabeledRooms({
        fileBuffer,
        pageNumber: spec.page,
        feetPerPoint: vector!.feetPerPoint!,
        rooms: vector!.rooms,
        textRuns,
        extraction: vision,
        openings: vector!.openings,
        wallPieces: vector!.wallPieces,
        shellRingsFt: vector!.shellRingsFt,
        outlineSqft: vector!.outlineSqft,
        pageWidthPt: vector!.parsed?.widthPt,
        pageHeightPt: vector!.parsed?.heightPt,
      });

      measuredSheets.push({
        sheetId: spec.sheetId,
        sheetName: spec.sheetName,
        sheetTitle: spec.sheetTitle,
        pageNumber: spec.page,
        pageWidthFt,
        pageHeightFt,
        shellRingsFt: vector!.shellRingsFt,
        result: { rooms: spaces, unresolvedNotes: vector!.unresolvedNotes, shellSqft: vector!.outlineSqft },
      });
    }

    // Run the EXACT same settle + fold + duct + volume pipeline as extract/route.ts
    const aiRooms = vision.rooms.map((r) => ({ ...r }));
    let settled = foldFixtureNicheRooms(
      settleMeasuredTakeoff({
        extraction: vision,
        aiRooms,
        measuredSheets,
        frontFaces: "W",
        floorPlanCount: sheetSpecs.length,
        notMeasuredReason: "no floor plan with a confirmed scale was found",
        buildRoom: (name, fields) =>
          buildMinimalRoomFromGeometry(
            { name, netAreaSqft: fields.net_area_sqft ?? 0 },
            {
              polygon: fields.polygon ?? null,
              net_area_sqft: fields.net_area_sqft ?? null,
              gross_area_sqft: fields.gross_area_sqft ?? null,
              perimeter_ft: fields.perimeter_ft ?? null,
              label_text_exact: fields.label_text_exact ?? name,
              polygon_confidence: fields.polygon_confidence ?? null,
              polygon_source_sheet_id: fields.polygon_source_sheet_id ?? null,
              source_sheet: fields.source_sheet ?? null,
            },
          ),
        pageBySheetId,
      }),
    );
    settled = applyDuctFallbackDefaults(settled);
    settled = computeRoomVolumes(settled);

    const lines: string[] = [];
    lines.push(`TOTAL SETTLED ROOMS: ${settled.rooms.length}`);
    lines.push(`FLOORS_CHECK: ${JSON.stringify(settled.floors_check)}`);
    for (const r of settled.rooms) {
      const outFt = r.wall_check?.measured
        ? Object.values(r.wall_check.measured.sides).reduce((s, side) => s + side.outside_ft, 0)
        : 0;
      const unheatedFt = r.wall_check?.measured
        ? Object.values(r.wall_check.measured.sides).reduce((s, side) => s + side.unheated_ft, 0)
        : 0;
      lines.push(
        `  [${r.source_sheet ?? "-"}] ${r.name} | area=${r.floor_area_sqft} (net=${r.net_area_sqft?.toFixed(1) ?? "-"}) | status=${r.floor_area_check?.status} | reason=${r.floor_area_check?.reason ?? "-"} | outFt=${outFt.toFixed(1)} | bufFt=${unheatedFt.toFixed(1)} | ceil=${r.ceiling_height_ft}`,
      );
    }

    const misses: string[] = [];
    // 1. No A8.0 or other non-floor-plan rooms
    const nonFloorPlan = settled.rooms.filter((r) => r.source_sheet && r.source_sheet !== "A3.0" && r.source_sheet !== "A3.1");
    if (nonFloorPlan.length > 0) misses.push(`Non-floor-plan rooms present: ${nonFloorPlan.map((r) => `${r.name}(${r.source_sheet})`).join(", ")}`);

    // 2. No closet matched to a bedroom (or vice versa)
    for (const r of settled.rooms) {
      if (r.label_text_exact && isClosetName(r.label_text_exact) !== isClosetName(r.name)) {
        misses.push(`Closet mismatch: name="${r.name}" exact="${r.label_text_exact}"`);
      }
    }

    // 3. Every golden A3.0 and A3.1 room exists once, within 5%, and clean conditioned rooms are auto-applied as measured
    for (const spec of sheetSpecs) {
      const parsed = await parsePageSegments(fileBuffer, spec.page);
      const fpp = spec.golden.feet_per_point ?? 1 / 18;
      const pw = parsed.widthPt * fpp;
      const ph = parsed.heightPt * fpp;
      const sheetRooms = settled.rooms.filter((r) => r.source_sheet === spec.sheetName && r.polygon != null);

      for (const g of spec.golden.rooms) {
        if (g.kind === "Porch") continue; // porches have their own open-slab outline tolerance
        const gPolyFt = g.poly.map(([x, y]) => [x * pw, y * ph] as [number, number]);
        const match = sheetRooms
          .map((r) => ({ r, score: overlapScore(gPolyFt, r.polygon!) }))
          .sort((a, b) => b.score - a.score)[0];
        if (!match || match.score < 0.35) {
          misses.push(`[${spec.sheetName}] Missing golden room: ${g.name} (${g.sqft} sf)`);
          continue;
        }
        const got = match.r;
        const pct = Math.abs((got.net_area_sqft ?? 0) / g.sqft - 1) * 100;
        if (pct > 5) {
          misses.push(`[${spec.sheetName}] Area >5% off for ${g.name}: got ${got.net_area_sqft?.toFixed(1)} sf vs golden ${g.sqft} sf (${pct.toFixed(1)}%)`);
        }
        if (got.floor_area_check?.status !== "measured" || got.floor_area_sqft == null) {
          misses.push(`[${spec.sheetName}] Not auto-applied as measured: ${got.name} (status=${got.floor_area_check?.status}, reason=${got.floor_area_check?.reason})`);
        }
      }
    }

    // 4. Exterior conditioned rooms on 1st floor have outside walls (including porch-facing walls)
    const firstFloorConditioned = settled.rooms.filter(
      (rm) => rm.source_sheet === sheetSpecs[0].sheetName && rm.wall_check?.measured?.heated === true,
    );
    const withOutsideWalls = firstFloorConditioned.filter((rm) => {
      const outFt = Object.values(rm.wall_check!.measured!.sides).reduce((s, side) => s + side.outside_ft, 0);
      return outFt > 0;
    });
    if (withOutsideWalls.length < 12) {
      misses.push(`Expected >=12 first-floor conditioned rooms with outside walls, got ${withOutsideWalls.length}`);
    }

    // 5. Floor stacking is filled automatically
    if (settled.floors_check?.status !== "measured") {
      misses.push(`Floor stacking not auto-derived: ${JSON.stringify(settled.floors_check)}`);
    } else {
      const firstRoom = settled.rooms[0]?.name;
      const sampleStack = firstRoom ? ceilingAndFloor(settled.floors_check, undefined, firstRoom) : null;
      if (!sampleStack) misses.push("ceilingAndFloor returned null for first room");
    }

    lines.push(`
MISSES (${misses.length}):`);
    for (const m of misses) lines.push(`  - ${m}`);

    if (REPORT) {
      writeFileSync(REPORT_PATH, lines.join("\n") + "\n");
    }

    expect(misses).toEqual([]);
  }, 60_000);
});
