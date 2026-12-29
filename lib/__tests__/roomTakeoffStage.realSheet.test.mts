// Full takeoff path on the git-ignored real sheets: tracing, porch step,
// labeling, merge into a recorded vision room list, measured-area rules.
// Golden names and polygons are read at runtime from local-fixtures and
// never committed. Skips cleanly when those files are absent.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import { findTextRuns, parsePageSegments } from "../pdfRoomGeometry";
import { tryVectorRoomGeometry } from "../vectorRoomGeometryStage";
import { spacesFromLabeledRooms } from "../sheetTakeoff";
import { mergeMeasuredRooms } from "../roomArea";
import type { ExtractedRoom } from "../drawingExtraction";
import type { RasterRoomResult } from "../rasterRoomLabeling";

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");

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

function nearestGoldenName(crop: { x0: number; y0: number; x1: number; y1: number }, rooms: GoldenRoom[]): string {
  const cx = (crop.x0 + crop.x1) / 2;
  const cy = (crop.y0 + crop.y1) / 2;
  const inside = rooms.find((r) => pointInPoly(cx, cy, r.poly));
  if (inside) return inside.name;
  let best = rooms[0];
  let bestD = Infinity;
  for (const room of rooms) {
    const [x, y] = centroid(room.poly);
    const d = Math.hypot(x - cx, y - cy);
    if (d < bestD) {
      bestD = d;
      best = room;
    }
  }
  return best?.name ?? "";
}

function overlapArea(a: [number, number][], b: [number, number][]): number {
  // Sample the golden polygon; enough to pick the traced room it sits in.
  let hits = 0;
  const [gx, gy] = centroid(a);
  if (pointInPoly(gx, gy, b)) hits += 2;
  for (const [x, y] of a) if (pointInPoly(x, y, b)) hits += 1;
  return hits;
}

function matchTraced(golden: GoldenRoom, rooms: RasterRoomResult[], widthFt: number, heightFt: number): RasterRoomResult | undefined {
  const ring = golden.poly.map(([x, y]) => [x * widthFt, y * heightFt] as [number, number]);
  let best: RasterRoomResult | undefined;
  let bestScore = 0;
  for (const room of rooms) {
    const score = overlapArea(ring, room.polygonFt);
    if (score > bestScore) {
      bestScore = score;
      best = room;
    }
  }
  return bestScore > 0 ? best : undefined;
}

const skipReason = haveFixtures()
  ? undefined
  : `real-sheet fixtures missing under ${FIXTURES} - this test only runs locally with those git-ignored files present`;

describe("stage path vs real sheets", () => {
  it.skipIf(!haveFixtures())(
    skipReason ?? "labels from golden fixtures, keeps the master suite split, and merges measured areas on both floors",
    async () => {
      const fileBuffer = readFileSync(PDF);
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
          ocrLabel: async (crop) => nearestGoldenName(crop, golden.rooms),
          wholeDocumentRoomNames: golden.rooms.map((r) => r.name),
        });
        expect(geometry).not.toBeNull();

        const widthFt = geometry!.parsed!.widthPt * feetPerPoint;
        const heightFt = geometry!.parsed!.heightPt * feetPerPoint;
        const interiorGolden = golden.rooms.filter((r) => !sheet.excludeKinds.includes(r.kind));

        const matched = new Map<string, RasterRoomResult>();
        for (const g of interiorGolden) {
          const room = matchTraced(g, geometry!.rooms, widthFt, heightFt);
          expect(room, `${sheet.sheetName} ${g.name} traced`).toBeDefined();
          expect(room!.kind === "porch", `${sheet.sheetName} ${g.name} must stay an enclosed room`).toBe(false);
          matched.set(g.name, room!);
        }

        const master = interiorGolden.filter((r) => /master/i.test(r.name));
        if (sheet.page === 6) {
          expect(master.length).toBe(3);
          const masterRooms = master.map((g) => matched.get(g.name)!);
          expect(new Set(masterRooms).size).toBe(3);
          for (const g of master) {
            const got = matched.get(g.name)!.netAreaSqft;
            expect(Math.abs(got / g.sqft - 1)).toBeLessThan(0.05);
          }
        }

        if (sheet.page === 7) {
          const bedrooms = interiorGolden.filter((r) => /bed/i.test(r.name));
          expect(bedrooms.length).toBeGreaterThan(0);
          const bedroomRooms = bedrooms.map((g) => matched.get(g.name)!);
          expect(new Set(bedroomRooms).size).toBe(bedrooms.length);
          for (const g of bedrooms) {
            const got = matched.get(g.name)!.netAreaSqft;
            expect(Math.abs(got / g.sqft - 1)).toBeLessThan(0.05);
          }
        }

        const keys = geometry!.rooms.map((r) => `${r.name}:${r.netAreaSqft.toFixed(1)}:${r.pinNorm[0].toFixed(3)}`);
        expect(new Set(keys).size).toBe(keys.length);

        const spaces = await spacesFromLabeledRooms({
          fileBuffer,
          pageNumber: sheet.page,
          feetPerPoint,
          rooms: geometry!.rooms,
          textRuns,
          extraction: { rooms: [], building_envelope: {} } as never,
          openings: geometry!.openings,
          wallPieces: geometry!.wallPieces,
          shellRingsFt: geometry!.shellRingsFt,
          outlineSqft: geometry!.outlineSqft,
          pageWidthPt: geometry!.parsed?.widthPt,
          pageHeightPt: geometry!.parsed?.heightPt,
        });
        measuredSheets.push({
          sheetId: sheet.sheetName,
          sheetName: sheet.sheetName,
          pageWidthFt: widthFt,
          pageHeightFt: heightFt,
          result: { rooms: spaces, unresolvedNotes: geometry!.unresolvedNotes, shellSqft: geometry!.outlineSqft },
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
        const focus = golden.rooms.filter((r) =>
          sheet.page === 6 ? /master/i.test(r.name) : /bed/i.test(r.name),
        );
        for (const g of focus) {
          const room = merged.find((r) => r.source_sheet === sheet.sheetName && r.name === g.name);
          expect(room, `${sheet.sheetName} ${g.name} merged`).toBeDefined();
          expect(room!.net_area_sqft).not.toBeNull();
          expect(Math.abs(room!.net_area_sqft! / g.sqft - 1)).toBeLessThan(0.05);
          expect(room!.floor_area_check?.measured_sqft).not.toBeNull();
          if (room!.floor_area_check?.status === "measured") {
            expect(room!.floor_area_sqft).toBe(room!.floor_area_check.measured_sqft);
          }
        }
      }
      expect(merged.some((r) => r.floor_area_sqft != null || r.floor_area_check?.measured_sqft != null)).toBe(true);
    },
    180000,
  );
});
