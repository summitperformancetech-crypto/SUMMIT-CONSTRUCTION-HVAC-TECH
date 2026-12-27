// Real-sheet acceptance test for the raster room-geometry pipeline
// (lib/rasterRoomGeometry.ts), run against a real client drawing and
// hand-measured golden data for it.
//
// golden-rooms.json and the cached PNG render are git-ignored local
// fixtures (see .gitignore and docs/extraction-benchmark-results.md) -
// a real client's floor plan, never committed to this public repo.
// golden-rooms.json is test-only: production code must never read it,
// and nothing in the pipeline is tuned to this project's room names,
// coordinates, or totals. If this test fails, that's real - never
// loosen the tolerances or edit the golden file to make it pass.
//
// This currently checks GEOMETRY ONLY (wall tracing, opening closure,
// room areas/merges). Name/label verification (OCR matching against
// the printed room names) is pending the labeling step (build-order
// step 6) and is not covered here yet.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import sharp from "sharp";
import { findWallTone, extractWallMask, closeOpenings, traceRegions, graySelect, type Grayscale } from "../rasterRoomGeometry";

const FIXTURES = path.join(__dirname, "local-fixtures");
const GOLDEN_PATH = path.join(FIXTURES, "golden-rooms.json");
const PNG_PATH = path.join(FIXTURES, "schneider-a3.0-page6-96dpi.png");
const haveFixtures = existsSync(GOLDEN_PATH) && existsSync(PNG_PATH);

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

const skipReason = haveFixtures
  ? undefined
  : `real-sheet fixtures missing at ${FIXTURES} (golden-rooms.json + schneider-a3.0-page6-96dpi.png) - this test only runs locally with those git-ignored files present, see this file's header comment`;

describe("rasterRoomGeometry vs real sheet A3.0 (golden data)", () => {
  it.skipIf(!haveFixtures)(
    skipReason ?? "traces every room within tolerance, with only the documented Kitchen+Dining merge",
    async () => {
      const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as {
        px_per_ft_at_96dpi: number;
        rooms: GoldenRoom[];
      };
      // TODO(build-order step 2): derive this from the real scale gate
      // once it exists, instead of the golden file's measured value.
      const S = golden.px_per_ft_at_96dpi;

      const pngBuffer = readFileSync(PNG_PATH);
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
        if (r.kind === "Porch") continue; // porches are traced to the slab edge separately; not graded here (step 5)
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
        const isKitchenDining = names.size === 2 && [...names].sort().join("+") === "Dining Room+Kitchen";
        const isOutside = label === outsideLabel;
        const badMerge = rs.length > 1 && !isKitchenDining;
        const badArea = Math.abs(got / want - 1) > 0.05 && Math.abs(got - want) > 1;
        if (isOutside || badMerge || badArea) {
          failures.push(
            `${rs.map((r) => r.name).join(" + ")}: want=${want.toFixed(1)} got=${got.toFixed(1)} ` +
              `diff=${(100 * (got / want - 1)).toFixed(1)}%${isOutside ? " [merged with outside]" : ""}${badMerge ? " [bad merge]" : ""}`,
          );
        }
      }

      // Reported, not failed on: the reference tracer (takeoff_reference.py)
      // also finds small unnamed slivers on this real sheet (fireplace
      // hearths, nook returns, etc.) that golden-rooms.json doesn't call
      // out as their own room, and treats that as expected, not a failure.
      // Flagging unnamed regions for human review is a pipeline-level
      // concern (build-order step 5), not a geometry-correctness one.
      const namedLabels = new Set(hit.keys());
      const unnamed = regions.filter((r) => !namedLabels.has(r.label) && r.label !== outsideLabel && r.pixelCount / S / S > 2);
      console.log("unnamed regions over 2sf (informational):", unnamed.map((r) => (r.pixelCount / S / S).toFixed(1)));

      const insidePx = W * H - regions.filter((r) => r.label === outsideLabel).reduce((s, r) => s + r.pixelCount, 0);
      const houseGarageSqft = insidePx / S / S;
      const printedHouseGarage = 2350 + 553; // from the sheet's own printed totals (A/C + Garage, excl. porches)
      if (Math.abs(houseGarageSqft / printedHouseGarage - 1) > 0.01) {
        failures.push(`house+garage ${houseGarageSqft.toFixed(0)} sf vs printed ${printedHouseGarage} sf (>1% off)`);
      }

      expect(failures, failures.join("\n")).toEqual([]);
    },
    60000,
  );
});
