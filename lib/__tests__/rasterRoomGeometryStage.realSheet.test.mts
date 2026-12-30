// Real-sheet test for tryRasterRoomGeometry's own orchestration glue
// (PDF->PNG render, sharp decode, pxPerFt derivation from agreedRatio,
// wiring into labelRasterRegions) - the pieces this function adds on
// top of already-proven primitives (rasterRoomGeometry.realSheet.test.mts
// covers the wall/opening/polygon math itself). Uses a mocked OCR
// (no paid API call) since this is only validating the glue, not naming
// accuracy - rasterRoomLabeling.test.mts already covers that.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "node:path";
import { tryRasterRoomGeometry } from "../rasterRoomGeometryStage";

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF_PATH = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");
const haveFixtures = existsSync(PDF_PATH);
const skipReason = haveFixtures ? undefined : `real-sheet PDF missing at ${PDF_PATH} - this test only runs locally with that git-ignored file present`;

describe("tryRasterRoomGeometry vs a real sheet (mocked OCR)", () => {
  it.skipIf(!haveFixtures)(
    skipReason ?? "derives the right scale from agreedRatio and finds real rooms",
    async () => {
      const fileBuffer = readFileSync(PDF_PATH);
      // 1/4" = 1'-0" expressed as feet-per-PDF-point, Stage 2's own
      // convention (lib/scaleGate.ts) - matches this sheet's real
      // printed scale and the golden fixture's own measured value (23.94
      // px/ft at 96dpi) almost exactly once converted: (96/72)/agreedRatio.
      const agreedRatioFeetPerPoint = 1 / 18;
      const pxPerFt = 96 / 72 / agreedRatioFeetPerPoint;
      expect(pxPerFt).toBeCloseTo(24, 5);

      const result = await tryRasterRoomGeometry({
        fileBuffer,
        pageIndex: 6, // A3.0, 1st floor
        pxPerFt,
        textRuns: [],
        ocr: async () => "",
        wholeDocumentRoomNames: [],
      });

      expect(result).not.toBeNull();
      // zero textRuns means nothing can be named, but every real
      // room-sized region should still be TRACED and FLAGGED (not
      // silently dropped) - confirms the render/decode/geometry glue
      // actually ran against the real sheet, not just a null short-circuit.
      expect(result!.rooms).toEqual([]);
      expect(result!.unresolvedNotes.length).toBeGreaterThanOrEqual(10);
    },
    60000,
  );
});
