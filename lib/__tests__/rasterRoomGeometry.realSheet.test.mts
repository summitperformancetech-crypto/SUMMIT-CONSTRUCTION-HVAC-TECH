// Real-sheet acceptance test for the raster room-geometry pipeline
// (lib/rasterRoomGeometry.ts), run against a real client's drawings
// and hand-measured golden data for them.
//
// The golden JSON files and cached PNG renders are git-ignored local
// fixtures (see .gitignore and docs/extraction-benchmark-results.md) -
// a real client's floor plans, never committed to this public repo.
// They are test-only: production code must never read them, and
// nothing in the pipeline is tuned to this project's room names,
// coordinates, or totals. If this test fails, that's real - never
// loosen the tolerances or edit a golden file to make it pass.
//
// This currently checks GEOMETRY ONLY (wall tracing, opening closure,
// room areas/merges, and the traced-polygon area vs. raw pixel area).
// Name/label verification (OCR matching against the printed room
// names) is pending the labeling step (build-order step 6) and is not
// covered here yet.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import sharp from "sharp";
import {
  findWallTone,
  extractWallMask,
  closeOpenings,
  traceRegions,
  graySelect,
  traceRegionPolygon,
  simplifyPolygon,
  snapRightAngles,
  type Grayscale,
  type PolyPoint,
} from "../rasterRoomGeometry";

function shoelace(points: PolyPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

const FIXTURES = path.join(__dirname, "local-fixtures");

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

type GoldenRoom = { name: string; kind: string; sqft: number; poly: [number, number][] };
type GoldenFile = {
  px_per_ft_at_96dpi?: number;
  feet_per_point?: number;
  outside_of_framing_sf?: number;
  printed?: Record<string, number>;
  open_together?: string[][];
  rooms: GoldenRoom[];
};

type SheetFixture = {
  sheet: string;
  goldenPath: string;
  pngPath: string;
  excludeKinds: string[];
  openTogether: (golden: GoldenFile) => string[][];
  printedEnvelopeSqft: (golden: GoldenFile) => number;
};

const SHEETS: SheetFixture[] = [
  {
    sheet: "A3.0 (1st floor)",
    goldenPath: path.join(FIXTURES, "golden-rooms.json"),
    pngPath: path.join(FIXTURES, "schneider-a3.0-page6-96dpi.png"),
    excludeKinds: ["Porch"], // porches are traced to the slab edge separately; not graded here (build-order step 5)
    openTogether: () => [["Kitchen", "Dining Room"]],
    printedEnvelopeSqft: (g) => g.printed!.ac + g.printed!.garage, // excludes porches, which aren't a closed envelope
  },
  {
    sheet: "A3.1 (2nd floor)",
    goldenPath: path.join(FIXTURES, "golden-A3.1.json"),
    pngPath: path.join(FIXTURES, "schneider-a3.1-page7-96dpi.png"),
    excludeKinds: [],
    openTogether: (g) => g.open_together ?? [],
    printedEnvelopeSqft: (g) => g.outside_of_framing_sf!,
  },
];

for (const fixture of SHEETS) {
  const haveFixtures = existsSync(fixture.goldenPath) && existsSync(fixture.pngPath);
  const skipReason = haveFixtures
    ? undefined
    : `real-sheet fixtures missing (${fixture.goldenPath}, ${fixture.pngPath}) - this test only runs locally with those git-ignored files present, see this file's header comment`;

  describe(`rasterRoomGeometry vs real sheet ${fixture.sheet} (golden data)`, () => {
    it.skipIf(!haveFixtures)(
      skipReason ?? "traces every room within tolerance, with only the documented open-plan merges",
      async () => {
        const golden = JSON.parse(readFileSync(fixture.goldenPath, "utf8")) as GoldenFile;
        // TODO(build-order step 2): derive this from the real scale gate
        // once it exists, instead of the golden file's measured value.
        const S = golden.px_per_ft_at_96dpi ?? 1.3333333333333333 / golden.feet_per_point!;
        const openTogether = fixture.openTogether(golden);

        const pngBuffer = readFileSync(fixture.pngPath);
        const { data, info } = await sharp(pngBuffer).grayscale().raw().toBuffer({ resolveWithObject: true });
        const gray: Grayscale = { data: new Uint8Array(data), width: info.width, height: info.height };
        const { width: W, height: H } = info;

        const { tone, solidMask } = findWallTone(gray);
        const wall = extractWallMask(solidMask, W, H, S);
        const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
        const dark = graySelect(gray, (v) => v < 150);
        const { barrier } = closeOpenings(wall, dash, dark, W, H, S);
        const { labels, regions, outsideLabel } = traceRegions(barrier, W, H);

        // match golden rooms to traced regions by majority-pixel overlap
        const hit = new Map<number, GoldenRoom[]>();
        for (const r of golden.rooms) {
          if (fixture.excludeKinds.includes(r.kind)) continue;
          const poly: [number, number][] = r.poly.map(([x, y]) => [x * W, y * H]);
          const minPx = Math.max(0, Math.floor(Math.min(...poly.map((p) => p[0]))));
          const maxPx = Math.min(W - 1, Math.ceil(Math.max(...poly.map((p) => p[0]))));
          const minPy = Math.max(0, Math.floor(Math.min(...poly.map((p) => p[1]))));
          const maxPy = Math.min(H - 1, Math.ceil(Math.max(...poly.map((p) => p[1]))));
          const counts = new Map<number, number>();
          for (let y = minPy; y <= maxPy; y++) {
            for (let x = minPx; x <= maxPx; x++) {
              if (!pointInPoly(x + 0.5, y + 0.5, poly)) continue;
              const l = labels[y * W + x];
              if (!l) continue;
              counts.set(l, (counts.get(l) ?? 0) + 1);
            }
          }
          let bestLabel = -1;
          let bestCount = -1;
          for (const [l, c] of counts) if (c > bestCount) { bestCount = c; bestLabel = l; }
          if (bestLabel < 0) continue;
          if (!hit.has(bestLabel)) hit.set(bestLabel, []);
          hit.get(bestLabel)!.push(r);
        }

        const failures: string[] = [];
        for (const [label, rs] of hit) {
          const want = rs.reduce((s, r) => s + r.sqft, 0);
          const region = regions.find((rg) => rg.label === label);
          const got = (region?.pixelCount ?? 0) / S / S;
          const names = new Set(rs.map((r) => r.name));
          const isDocumentedMerge = rs.length > 1 && openTogether.some((group) => names.size === group.length && group.every((n) => names.has(n)));
          const isOutside = label === outsideLabel;
          const badMerge = rs.length > 1 && !isDocumentedMerge;
          const badArea = Math.abs(got / want - 1) > 0.05 && Math.abs(got - want) > 1;
          if (isOutside || badMerge || badArea) {
            failures.push(
              `${rs.map((r) => r.name).join(" + ")}: want=${want.toFixed(1)} got=${got.toFixed(1)} ` +
                `diff=${(100 * (got / want - 1)).toFixed(1)}%${isOutside ? " [merged with outside]" : ""}${badMerge ? " [bad merge]" : ""}`,
            );
          }
        }

        // Reported, not failed on: the reference tracer (takeoff_reference.py)
        // also finds small unnamed slivers on the real A3.0 sheet (fireplace
        // hearths, nook returns, etc.) that its golden file doesn't call out
        // as their own room, and treats that as expected, not a failure.
        // Flagging unnamed regions for human review is a pipeline-level
        // concern (build-order step 5), not a geometry-correctness one.
        const namedLabels = new Set(hit.keys());
        const unnamed = regions.filter((r) => !namedLabels.has(r.label) && r.label !== outsideLabel && r.pixelCount / S / S > 2);
        console.log(`[${fixture.sheet}] unnamed regions over 2sf (informational):`, unnamed.map((r) => (r.pixelCount / S / S).toFixed(1)));

        const insidePx = W * H - regions.filter((r) => r.label === outsideLabel).reduce((s, r) => s + r.pixelCount, 0);
        const envelopeSqft = insidePx / S / S;
        const printedEnvelope = fixture.printedEnvelopeSqft(golden);
        if (Math.abs(envelopeSqft / printedEnvelope - 1) > 0.01) {
          failures.push(`envelope ${envelopeSqft.toFixed(0)} sf vs printed ${printedEnvelope} sf (>1% off)`);
        }

        // every named room's traced polygon (simplified + right-angle
        // snapped, as production would use it) must still report the
        // same area as its raw pixel count - confirms step 5's polygon
        // step doesn't quietly lose or add area on a real sheet.
        const epsilonPx = 0.05 * S; // build-order step 5's <=0.05ft tolerance
        for (const [label, rs] of hit) {
          const region = regions.find((rg) => rg.label === label);
          if (!region) continue;
          const raw = traceRegionPolygon(labels, W, H, label);
          if (!raw) {
            failures.push(`${rs.map((r) => r.name).join(" + ")}: no polygon traced for a named region`);
            continue;
          }
          const polygon = snapRightAngles(simplifyPolygon(raw, epsilonPx));
          const polygonSqft = shoelace(polygon) / S / S;
          const pixelSqft = region.pixelCount / S / S;
          if (Math.abs(polygonSqft / pixelSqft - 1) > 0.01) {
            failures.push(`${rs.map((r) => r.name).join(" + ")}: polygon area ${polygonSqft.toFixed(1)} sf vs pixel area ${pixelSqft.toFixed(1)} sf (>1% off)`);
          }
        }

        expect(failures, failures.join("\n")).toEqual([]);
      },
      60000,
    );
  });
}
