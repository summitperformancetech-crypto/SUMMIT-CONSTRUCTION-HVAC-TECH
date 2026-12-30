// Real-sheet regression for openPdfPageCropRenderer (local only: needs the
// git-ignored Schneider plan set in lib/__tests__/local-fixtures).
//
// 2026-12-27 live test: room labels went unnamed because the SAME crop
// alternated between the drawn sheet and solid gray. Puppeteer's default
// captureBeyondViewport resized the page for each clipped capture, and
// Chrome's PDF viewer repainted from scratch. A blank crop OCRs as nothing,
// so most rooms on A3.0 got no name. Every crop must come back drawn.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import sharp from "sharp";
import { openPdfPageCropRenderer } from "../floorPlanRender";

const PDF = path.join(__dirname, "local-fixtures", "schneider-22-13-construction-set.pdf");
const GOLDEN = path.join(__dirname, "local-fixtures", "golden-rooms.json");
const haveFixtures = existsSync(PDF) && existsSync(GOLDEN);

async function stdev(uri: string): Promise<number> {
  const s = await sharp(Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64")).grayscale().stats();
  return s.channels[0].stdev;
}

describe("openPdfPageCropRenderer on a real dense sheet", () => {
  it.skipIf(!haveFixtures)(
    haveFixtures ? "returns the drawn sheet for every repeated crop, never a blank frame" : "skipped: real-sheet fixtures not present",
    async () => {
      const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
      const renderer = await openPdfPageCropRenderer(readFileSync(PDF), 6);
      try {
        const sds: number[] = [];
        for (const name of ["Master Bedroom", "Foyer", "Pantry", "Master Bedroom", "Foyer", "Pantry"]) {
          const room = golden.rooms.find((r: { name: string }) => r.name === name);
          const xs = room.poly.map((p: number[]) => p[0]);
          const ys = room.poly.map((p: number[]) => p[1]);
          sds.push(await stdev(await renderer.renderCrop({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) })));
        }
        // a blank crop is one flat gray (stdev 0); a drawn one has linework and text
        for (const sd of sds) expect(sd).toBeGreaterThan(10);
      } finally {
        await renderer.close();
      }
    },
    180000,
  );
});
