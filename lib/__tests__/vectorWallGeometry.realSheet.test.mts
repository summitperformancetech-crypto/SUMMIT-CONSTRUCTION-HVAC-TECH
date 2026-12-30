// Real-sheet acceptance test for the true-vector room geometry
// (lib/vectorWallGeometry.ts), read straight from the real PDF - the same
// golden data and the same bar as rasterRoomGeometry.realSheet.test.mts.
//
// The golden JSON files and the PDF are git-ignored local fixtures (see
// .gitignore and docs/extraction-benchmark-results.md) - a real client's
// floor plans, never committed to this public repo. They are test-only:
// production code must never read them, and nothing in the pipeline is
// tuned to this project's room names, coordinates, or totals. If this
// test fails, that's real - never loosen the tolerances or edit a golden
// file to make it pass.
//
// GEOMETRY ONLY (wall tracing, opening closure, room areas/merges, and the
// house+garage envelope). Porches are excluded exactly as in the raster
// test: their beam lines now close, but they are measured to the beam,
// while golden measures to the slab edge outside it.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import ClipperLib from "clipper-lib";
import { parseWallGeometry, traceVectorRooms, type Ring, type Box } from "../vectorWallGeometry";

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");
const S = 1000;

type GoldenRoom = { name: string; kind: string; sqft: number; poly: [number, number][] };
type GoldenFile = {
  feet_per_point?: number;
  outside_of_framing_sf?: number;
  printed?: Record<string, number>;
  open_together?: string[][];
  rooms: GoldenRoom[];
};

type SheetFixture = {
  sheet: string;
  page: number;
  goldenPath: string;
  excludeKinds: string[];
  openTogether: (golden: GoldenFile) => string[][];
  printedEnvelopeSqft: (golden: GoldenFile) => number;
};

const SHEETS: SheetFixture[] = [
  {
    sheet: "A3.0 (1st floor)",
    page: 6,
    goldenPath: path.join(FIXTURES, "golden-rooms.json"),
    excludeKinds: ["Porch"],
    openTogether: () => [["Kitchen", "Dining Room"]],
    printedEnvelopeSqft: (g) => g.printed!.ac + g.printed!.garage,
  },
  {
    sheet: "A3.1 (2nd floor)",
    page: 7,
    goldenPath: path.join(FIXTURES, "golden-A3.1.json"),
    excludeKinds: [],
    openTogether: (g) => g.open_together ?? [],
    printedEnvelopeSqft: (g) => g.outside_of_framing_sf!,
  },
];

const toPath = (ring: Ring): ClipperLib.IntPoint[] => ring.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) }));
const boxRing = (b: Box, pad = 0): Ring => [
  [b.x0 - pad, b.y0 - pad],
  [b.x1 + pad, b.y0 - pad],
  [b.x1 + pad, b.y1 + pad],
  [b.x0 - pad, b.y1 + pad],
];

function overlapSqft(a: Ring, b: Ring): number {
  const c = new ClipperLib.Clipper();
  c.AddPath(toPath(a), ClipperLib.PolyType.ptSubject, true);
  c.AddPath(toPath(b), ClipperLib.PolyType.ptClip, true);
  const out: ClipperLib.Paths = [];
  c.Execute(ClipperLib.ClipType.ctIntersection, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return out.reduce((s, p) => s + ClipperLib.Clipper.Area(p), 0) / (S * S);
}

for (const fixture of SHEETS) {
  const haveFixtures = existsSync(fixture.goldenPath) && existsSync(PDF);
  const skipReason = haveFixtures
    ? undefined
    : `real-sheet fixtures missing (${fixture.goldenPath}, ${PDF}) - this test only runs locally with those git-ignored files present, see this file's header comment`;

  describe(`vectorWallGeometry vs real sheet ${fixture.sheet} (golden data)`, () => {
    it.skipIf(!haveFixtures)(
      skipReason ?? "traces every room within tolerance, with only the documented open-plan merges",
      async () => {
        const golden = JSON.parse(readFileSync(fixture.goldenPath, "utf8")) as GoldenFile;
        // TODO: derive from lib/scaleGate.ts once the stage wiring exists,
        // as the raster test's TODO also notes. Both sheets print 1/4" =
        // 1'-0", i.e. 18pt per foot (A3.1's golden file records exactly that).
        const feetPerPoint = golden.feet_per_point ?? 1 / 18;
        const parsed = await parseWallGeometry(readFileSync(PDF), fixture.page);
        const result = traceVectorRooms(parsed, feetPerPoint);
        expect(result).not.toBeNull();
        const { model, openings, trace } = result!;
        const W = parsed.widthPt * feetPerPoint;
        const H = parsed.heightPt * feetPerPoint;
        const openTogether = fixture.openTogether(golden);

        // match each golden room to the traced room it overlaps most
        const hit = new Map<number, GoldenRoom[]>();
        const excludedRooms = new Set<number>();
        const failures: string[] = [];
        for (const g of golden.rooms) {
          const ring = g.poly.map(([x, y]) => [x * W, y * H] as [number, number]);
          let best = -1;
          let bestOverlap = 0;
          trace.rooms.forEach((r, i) => {
            const ov = overlapSqft(ring, r.ring);
            if (ov > bestOverlap) {
              bestOverlap = ov;
              best = i;
            }
          });
          if (fixture.excludeKinds.includes(g.kind)) {
            if (best >= 0) excludedRooms.add(best);
            continue;
          }
          if (best < 0) {
            failures.push(`${g.name}: not enclosed [merged with outside]`);
            continue;
          }
          if (!hit.has(best)) hit.set(best, []);
          hit.get(best)!.push(g);
        }

        for (const [i, rs] of hit) {
          const want = rs.reduce((s, r) => s + r.sqft, 0);
          const got = trace.rooms[i].areaSqft;
          const names = new Set(rs.map((r) => r.name));
          const isDocumentedMerge = rs.length > 1 && openTogether.some((group) => names.size === group.length && group.every((n) => names.has(n)));
          const badMerge = rs.length > 1 && !isDocumentedMerge;
          const badArea = Math.abs(got / want - 1) > 0.05 && Math.abs(got - want) > 1;
          if (badMerge || badArea) {
            failures.push(`${rs.map((r) => r.name).join(" + ")}: want=${want.toFixed(1)} got=${got.toFixed(1)} diff=${(100 * (got / want - 1)).toFixed(1)}%${badMerge ? " [bad merge]" : ""}`);
          }
        }

        const unnamed = trace.rooms.filter((r, i) => !hit.has(i) && !excludedRooms.has(i) && r.areaSqft > 2);
        console.log(`[${fixture.sheet}] unnamed traced regions over 2sf (informational):`, unnamed.map((r) => r.areaSqft.toFixed(1)));

        // house + garage envelope: walls, the graded rooms and unnamed
        // in-house regions, and every closed opening that borders one of
        // them (doors/windows in the house's own walls) - but not a closure
        // that borders only an excluded room (a porch beam).
        const insideRooms = trace.rooms.filter((_, i) => !excludedRooms.has(i));
        const bordersInside = (b: Box) => insideRooms.some((r) => overlapSqft(boxRing(b, 0.05), r.ring) > 0);
        const footprint = new ClipperLib.Clipper();
        footprint.AddPaths(
          [...model.rings, ...insideRooms.map((r) => r.ring), ...openings.filter((o) => bordersInside(o.box)).map((o) => boxRing(o.box))].map(toPath),
          ClipperLib.PolyType.ptSubject,
          true,
        );
        const tree = new ClipperLib.PolyTree();
        footprint.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
        const envelopeSqft = Math.max(...tree.Childs().map((n) => Math.abs(ClipperLib.Clipper.Area(n.Contour())) / (S * S)));
        const printedEnvelope = fixture.printedEnvelopeSqft(golden);
        console.log(`[${fixture.sheet}] envelope ${envelopeSqft.toFixed(1)} sf vs printed ${printedEnvelope} sf`);
        if (Math.abs(envelopeSqft / printedEnvelope - 1) > 0.01) {
          failures.push(`envelope ${envelopeSqft.toFixed(0)} sf vs printed ${printedEnvelope} sf (>1% off)`);
        }

        expect(failures).toEqual([]);
      },
      60000,
    );
  });
}
