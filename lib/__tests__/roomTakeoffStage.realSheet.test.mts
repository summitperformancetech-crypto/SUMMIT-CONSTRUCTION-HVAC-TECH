// Full takeoff path on the git-ignored real sheets: tracing, porch step,
// labeling, merge into a recorded vision room list, measured-area rules.
// Golden names and polygons are read at runtime from local-fixtures and
// never committed. Skips cleanly when those files are absent.
//
// SUMMIT_TAKEOFF_REPORT=1 writes every golden-room problem to
// /tmp/summit-takeoff-report.txt and does not fail the test.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "fs";
import path from "node:path";
import { findTextRuns, parsePageSegments } from "../pdfRoomGeometry";
import { tryVectorRoomGeometry, type TracedSheetRegion } from "../vectorRoomGeometryStage";
import { spacesFromLabeledRooms } from "../sheetTakeoff";
import { mergeMeasuredRooms } from "../roomArea";
import type { ExtractedRoom } from "../drawingExtraction";
import type { RasterRoomResult } from "../rasterRoomLabeling";

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");
const REPORT = process.env.SUMMIT_TAKEOFF_REPORT === "1";
const REPORT_PATH = "/tmp/summit-takeoff-report.txt";

type GoldenRoom = { name: string; kind: string; sqft: number; poly: [number, number][] };
type GoldenFile = { feet_per_point?: number; rooms: GoldenRoom[] };

const SHEETS = [
  { page: 6, sheetName: "A3.0", goldenPath: path.join(FIXTURES, "golden-rooms.json"), excludeKinds: ["Porch"] },
  { page: 7, sheetName: "A3.1", goldenPath: path.join(FIXTURES, "golden-A3.1.json"), excludeKinds: [] as string[] },
];

function haveFixtures(): boolean {
  return existsSync(PDF) && SHEETS.every((s) => existsSync(s.goldenPath));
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
  let x = 0, y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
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

function overlaps(goldenFt: [number, number][], traced: [number, number][]): boolean {
  return overlapScore(goldenFt, traced) >= 0.35;
}

function nearestRegion(goldenFt: [number, number][], regions: TracedSheetRegion[]): TracedSheetRegion | undefined {
  const [gx, gy] = centroid(goldenFt);
  let best: TracedSheetRegion | undefined;
  let bestD = Infinity;
  for (const region of regions) {
    const [x, y] = centroid(region.polygonFt);
    const d = Math.hypot(x - gx, y - gy);
    if (d < bestD) {
      bestD = d;
      best = region;
    }
  }
  return best;
}

function matchRegion(goldenFt: [number, number][], regions: TracedSheetRegion[]): TracedSheetRegion | undefined {
  const hits = regions
    .map((r) => ({ r, score: overlapScore(goldenFt, r.polygonFt) }))
    .filter((h) => h.score >= 0.35);
  if (hits.length === 0) return undefined;
  return hits.sort((a, b) => b.score - a.score)[0].r;
}

function matchLabeled(goldenFt: [number, number][], rooms: RasterRoomResult[]): RasterRoomResult | undefined {
  const hits = rooms
    .map((r) => ({ r, score: overlapScore(goldenFt, r.polygonFt) }))
    .filter((h) => h.score >= 0.35);
  if (hits.length === 0) return undefined;
  return hits.sort((a, b) => b.score - a.score)[0].r;
}

const skipReason = haveFixtures()
  ? undefined
  : `real-sheet fixtures missing under ${FIXTURES} - this test only runs locally with those git-ignored files present`;

describe("stage path vs real sheets", () => {
  it.skipIf(!haveFixtures())(
    skipReason ?? "labels from golden fixtures, keeps the master suite split, and merges measured areas on both floors",
    async () => {
      const fileBuffer = readFileSync(PDF);
      const problems: string[] = [];
      const measuredSheets = [];
      const vision: ExtractedRoom[] = [];

      for (const sheet of SHEETS) {
        const golden = JSON.parse(readFileSync(sheet.goldenPath, "utf8")) as GoldenFile;
        const feetPerPoint = golden.feet_per_point ?? 1 / 18;
        const parsed = await parsePageSegments(fileBuffer, sheet.page);
        const textRuns = findTextRuns(parsed.segments);
        const geometry = await tryVectorRoomGeometry({
          fileBuffer,
          pageNumber: sheet.page,
          feetPerPoint,
          textRuns,
          ocr: async () => "",
          ocrLabel: async (crop) => {
            const cx = ((crop.x0 + crop.x1) / 2) * (parsed.widthPt * feetPerPoint);
            const cy = ((crop.y0 + crop.y1) / 2) * (parsed.heightPt * feetPerPoint);
            const hit = golden.rooms.find((r) => pointInPoly(cx, cy, r.poly.map(([x, y]) => [x * parsed.widthPt * feetPerPoint, y * parsed.heightPt * feetPerPoint] as [number, number])));
            return hit?.name ?? "";
          },
          wholeDocumentRoomNames: golden.rooms.map((r) => r.name),
        });
        if (!geometry) {
          problems.push(`${sheet.sheetName}: vector geometry returned null`);
          continue;
        }

        const widthFt = geometry.parsed!.widthPt * feetPerPoint;
        const heightFt = geometry.parsed!.heightPt * feetPerPoint;
        const traced = geometry.tracedRegions ?? [];
        const interiorGolden = golden.rooms.filter((r) => !sheet.excludeKinds.includes(r.kind));
        const matchedRegion = new Map<string, TracedSheetRegion>();

        for (const g of interiorGolden) {
          const goldenFt = g.poly.map(([x, y]) => [x * widthFt, y * heightFt] as [number, number]);
          const hit = matchRegion(goldenFt, traced);
          const nearest = nearestRegion(goldenFt, traced);
          const nearestText = nearest ? `${nearest.areaSqft.toFixed(1)} sf${nearest.kind === "porch" ? " porch" : ""}` : "none";
          const region = hit ?? (nearest && Math.abs(nearest.areaSqft / g.sqft - 1) <= 0.05 ? nearest : undefined);
          if (!region) {
            problems.push(`${sheet.sheetName} ${g.name}: golden ${g.sqft.toFixed(1)} sf, traced missing, nearest ${nearestText}`);
            continue;
          }
          matchedRegion.set(g.name, region);
          if (region.kind === "porch") {
            problems.push(`${sheet.sheetName} ${g.name}: golden ${g.sqft.toFixed(1)} sf, traced ${region.areaSqft.toFixed(1)} sf, wrong kind porch, nearest ${nearestText}`);
          }
          const labeled = matchLabeled(goldenFt, geometry.rooms);
          const measured = labeled?.netAreaSqft ?? region.areaSqft;
          if (Math.abs(measured / g.sqft - 1) > 0.05) {
            problems.push(`${sheet.sheetName} ${g.name}: golden ${g.sqft.toFixed(1)} sf, traced ${measured.toFixed(1)} sf, outside 5%, nearest ${nearestText}`);
          }
          if (!labeled) {
            problems.push(`${sheet.sheetName} ${g.name}: golden ${g.sqft.toFixed(1)} sf, traced ${region.areaSqft.toFixed(1)} sf unlabeled, nearest ${nearestText}`);
          } else if (/closet/i.test(g.name) && !/closet/i.test(labeled.name)) {
            problems.push(`${sheet.sheetName} ${g.name}: closet was not named, got ${labeled.name}`);
          }
        }

        const byRegion = new Map<TracedSheetRegion, string[]>();
        for (const [name, region] of matchedRegion) {
          byRegion.set(region, [...(byRegion.get(region) ?? []), name]);
        }
        for (const [region, names] of byRegion) {
          if (names.length < 2) continue;
          const labeled = geometry.rooms.filter((r) => names.some((n) => r.names.some((l) => l.toLowerCase() === n.toLowerCase()) || r.name.toLowerCase() === n.toLowerCase()));
          if (labeled.length < names.length) {
            problems.push(`${sheet.sheetName} duplicate: ${names.join(" + ")} share one traced region of ${region.areaSqft.toFixed(1)} sf`);
          }
        }

        for (const region of traced) {
          if (region.kind !== "porch") continue;
          const inside = interiorGolden.some((g) => {
            const goldenFt = g.poly.map(([x, y]) => [x * widthFt, y * heightFt] as [number, number]);
            return overlaps(goldenFt, region.polygonFt);
          });
          if (inside) problems.push(`${sheet.sheetName}: interior region of ${region.areaSqft.toFixed(1)} sf classified as a porch`);
        }

        const keys = traced.map((r) => `${r.areaSqft.toFixed(2)}:${centroid(r.polygonFt)[0].toFixed(2)}:${centroid(r.polygonFt)[1].toFixed(2)}`);
        if (new Set(keys).size !== keys.length) {
          problems.push(`${sheet.sheetName}: duplicate traced regions`);
        }

        const spaces = await spacesFromLabeledRooms({
          fileBuffer,
          pageNumber: sheet.page,
          feetPerPoint,
          rooms: geometry.rooms,
          textRuns,
          extraction: { rooms: [], building_envelope: {} } as never,
          openings: geometry.openings,
          wallPieces: geometry.wallPieces,
          shellRingsFt: geometry.shellRingsFt,
          outlineSqft: geometry.outlineSqft,
          pageWidthPt: geometry.parsed?.widthPt,
          pageHeightPt: geometry.parsed?.heightPt,
        });
        measuredSheets.push({
          sheetId: sheet.sheetName,
          sheetName: sheet.sheetName,
          pageWidthFt: widthFt,
          pageHeightFt: heightFt,
          result: { rooms: spaces, unresolvedNotes: geometry.unresolvedNotes, shellSqft: geometry.outlineSqft },
        });
        for (const g of interiorGolden) {
          vision.push({
            name: g.name,
            floor_area_sqft: null,
            source_sheet: sheet.sheetName,
            room_label_text: g.name,
          } as ExtractedRoom);
        }
      }

      const merged = mergeMeasuredRooms(
        vision,
        measuredSheets,
        (name, fields) => ({ name, floor_area_sqft: null, ...fields }) as ExtractedRoom,
      );

      for (const sheet of SHEETS) {
        const golden = JSON.parse(readFileSync(sheet.goldenPath, "utf8")) as GoldenFile;
        for (const g of golden.rooms.filter((r) => !sheet.excludeKinds.includes(r.kind))) {
          const room = merged.find((r) => r.source_sheet === sheet.sheetName && r.name === g.name);
          if (!room || room.floor_area_check?.measured_sqft == null) {
            problems.push(`${sheet.sheetName} ${g.name}: merge did not fill a measured size`);
            continue;
          }
          if (room.floor_area_check.status === "measured" && room.floor_area_sqft !== room.floor_area_check.measured_sqft) {
            problems.push(`${sheet.sheetName} ${g.name}: merge left floor_area_sqft at ${room.floor_area_sqft} instead of ${room.floor_area_check.measured_sqft}`);
          }
        }
      }

      const report = problems.length ? problems.join("\n") : "no golden-room problems";
      if (REPORT) writeFileSync(REPORT_PATH, report + "\n");
      if (!REPORT) expect(problems, report).toEqual([]);
    },
    180000,
  );
});
