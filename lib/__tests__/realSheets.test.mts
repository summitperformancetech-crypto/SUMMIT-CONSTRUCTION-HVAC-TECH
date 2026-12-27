// Real client sheets against hand-measured rooms. The drawings and answers
// are private, so they live in the git-ignored reference/takeoff folder and
// this test skips when they are missing.
//
// reference/takeoff/manifest.json is a list of
//   { "pdf": "x.pdf", "page": 6, "golden": "x.json" | null,
//     "feetPerPoint": 0.05556, "shellSqft": 2903, "knownMisses": ["Bath 3"] }
// golden null = the sheet must come back UNRESOLVED.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parsePlanVectors } from "../planVectors";
import { traceRooms } from "../vectorRoomTracer";
import { pointInPolygon } from "../roomGeometryPipeline";
import { agreeOnRatio, feetFromLabelText, findDimensionCandidates } from "../dimensionScale";

type Golden = {
  open_together?: string[][];
  rooms: { name: string; kind: string; sqft: number; poly: [number, number][] }[];
};
type Entry = { pdf: string; page: number; golden: string | null; feetPerPoint?: number; shellSqft?: number; knownMisses?: string[] };

const DIR = path.resolve(import.meta.dirname, "../../reference/takeoff");
const manifest: Entry[] = existsSync(path.join(DIR, "manifest.json")) ? JSON.parse(readFileSync(path.join(DIR, "manifest.json"), "utf8")) : [];

describe.skipIf(!manifest.length)("real sheets (local only)", () => {
  it.each(manifest)("$pdf page $page", { timeout: 60_000 }, async (e) => {
    const plan = await parsePlanVectors(readFileSync(path.join(DIR, e.pdf)), e.page);
    const fpp = e.feetPerPoint ?? 1 / 18;
    const res = traceRooms(plan, fpp);
    if (!e.golden) {
      expect(res.status).toBe("unresolved");
      return;
    }
    if (res.status !== "traced") throw new Error(res.reason);
    if (e.shellSqft) expect(Math.abs(res.shellSqft / e.shellSqft - 1)).toBeLessThan(0.01);

    const golden: Golden = JSON.parse(readFileSync(path.join(DIR, e.golden), "utf8"));
    const byRegion = new Map<number, Golden["rooms"]>();
    for (const room of golden.rooms.filter((r) => r.kind !== "Porch")) {
      const poly = room.poly.map(([x, y]): [number, number] => [x * plan.widthPt, y * plan.heightPt]);
      const xs = poly.map((p) => p[0]);
      const ys = poly.map((p) => p[1]);
      const votes = new Map<number, number>();
      let total = 0;
      for (let i = 0; i < 40; i++) {
        for (let j = 0; j < 40; j++) {
          const x = Math.min(...xs) + ((i + 0.5) / 40) * (Math.max(...xs) - Math.min(...xs));
          const y = Math.min(...ys) + ((j + 0.5) / 40) * (Math.max(...ys) - Math.min(...ys));
          if (!pointInPolygon(x, y, poly)) continue;
          total++;
          const k = res.rooms.findIndex((r) => pointInPolygon(x, y, r.polygon));
          if (k >= 0) votes.set(k, (votes.get(k) ?? 0) + 1);
        }
      }
      const [k, n] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [-1, 0];
      const region = n > total / 2 ? k : -1 - byRegion.size;
      byRegion.set(region, [...(byRegion.get(region) ?? []), room]);
    }
    const wrong: string[] = [];
    for (const [k, rooms] of byRegion) {
      if (rooms.every((r) => r.kind === "Void")) continue;
      const want = rooms.reduce((s, r) => s + r.sqft, 0);
      const got = k >= 0 ? res.rooms[k].areaSqft : 0;
      const joined = rooms.length === 1 || golden.open_together?.some((g) => g.length === rooms.length && rooms.every((r) => g.includes(r.name)));
      if (!joined || Math.abs(got - want) > Math.max(1, 0.02 * want)) wrong.push(rooms.map((r) => r.name).join(" + "));
    }
    expect(wrong.sort()).toEqual([...(e.knownMisses ?? [])].sort());

    // where the PDF has real text, its own dimensions must confirm the scale
    const typed = findDimensionCandidates(plan).filter((c) => c.text != null);
    if (typed.length) {
      const agreed = agreeOnRatio(typed.map((c) => ({ axis: c.axis, lengthPt: c.lengthPt, feet: feetFromLabelText(c.text!)! })));
      expect(agreed!.feetPerPoint / fpp).toBeCloseTo(1, 3);
    }
  });
});
