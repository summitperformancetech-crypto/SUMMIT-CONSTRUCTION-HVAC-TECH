// Takeoff-pipeline v2, Stages 3-6 - raster path (primary, see the
// FIX-ROOM-TAKEOFF build order, 2026-12-27): most real sheets draw walls
// as solid gray fill, not a stroke pair (lib/rasterRoomGeometry.ts's own
// header comment has the full diagnosis). findWallTone throws when no
// such solid fill tone exists on a sheet at all - that's the signal
// this returns null for, and the ONLY condition app/api/drawings/extract/
// route.ts falls back to the older vector line-pair method
// (runRoomGeometryStage) for. Any OTHER raster hiccup (a region nobody
// could name, a tiny sliver) surfaces as its own unresolved note from
// labelRasterRegions instead of triggering a wholesale fallback to a
// different method.
//
// Known gap: unlike the vector path, this does not yet produce
// wall_segments rows - the raster barrier mask doesn't carry per-wall
// thickness/orientation in the same structured way runRoomGeometryStage's
// double-line-pair measurement does. Not silently treated as equivalent;
// a sheet geometry-ed via this path simply has no wall_segments rows.
//
// Pure except for the injected `ocr` callback and the PDF render itself
// (renderPdfPageToPngDataUri launches a real headless browser - the
// same "impure but no network/DB" exception lib/floorPlanRender.ts's
// other callers already rely on), matching this codebase's existing
// layering (lib/pdfRoomGeometry.ts, lib/roomGeometryPipeline.ts stay
// testable without mocking a Next.js request).
import sharp from "sharp";
import { renderPdfPageToPngDataUri } from "./floorPlanRender";
import type { findTextRuns } from "./pdfRoomGeometry";
import {
  findWallTone,
  extractWallMask,
  closeOpenings,
  closePorchSlabEdges,
  traceRegions,
  graySelect,
  traceRegionPolygon,
  simplifyPolygon,
  snapRightAngles,
  type Grayscale,
  type PolyPoint,
} from "./rasterRoomGeometry";
import { labelRasterRegions, type RasterLabelingResult } from "./rasterRoomLabeling";
import { findPrintedAreaTotals, checkOutlineAgainstSheetTotals, applySheetTotalConfidence } from "./sheetTotalCheck";

export async function labelRasterGrayPage(params: {
  gray: Grayscale;
  pxPerFt: number;
  textRuns: ReturnType<typeof findTextRuns>;
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  ocrLabel?: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  wholeDocumentRoomNames: string[];
}): Promise<RasterLabelingResult | null> {
  const { gray, pxPerFt, textRuns, ocr, ocrLabel = ocr, wholeDocumentRoomNames } = params;
  const { width: W, height: H } = gray;

  let tone: number;
  let solidMask: Uint8Array;
  try {
    ({ tone, solidMask } = findWallTone(gray));
  } catch {
    return null; // no solid wall-fill tone on this sheet - caller falls back to vector
  }

  const wall = extractWallMask(solidMask, W, H, pxPerFt);
  const dash = graySelect(gray, (v) => v >= 183 && v <= 215 && Math.abs(v - tone) > 8);
  const dark = graySelect(gray, (v) => v < 150);
  const { barrier: closed } = closeOpenings(wall, dash, dark, W, H, pxPerFt);
  const { barrier, porchLabels } = closePorchSlabEdges(closed, dark, W, H, pxPerFt);
  const { labels, regions, outsideLabel } = traceRegions(barrier, W, H);

  const epsilonPx = 0.05 * pxPerFt; // build-order step 5's <=0.05ft simplify tolerance
  const polygonsFt = new Map<number, PolyPoint[]>();
  for (const r of regions) {
    if (r.label === outsideLabel) continue;
    const raw = traceRegionPolygon(labels, W, H, r.label);
    if (!raw) continue;
    const simplified = snapRightAngles(simplifyPolygon(raw, epsilonPx));
    polygonsFt.set(
      r.label,
      simplified.map((p) => ({ x: p.x / pxPerFt, y: p.y / pxPerFt })),
    );
  }

  const labeled = await labelRasterRegions({
    regions,
    outsideLabel,
    polygonsFt,
    pxPerFt,
    pageWidthPx: W,
    pageHeightPx: H,
    textRuns,
    ocr: ocrLabel,
    wholeDocumentRoomNames,
  });

  // Build-order step 7: "confirmed" only when the sheet's own printed
  // area total agrees too, not a flat confidence constant - see
  // lib/sheetTotalCheck.ts's own header comment for the full gating
  // logic and why it only ever touches `confidence`/notes, never the
  // measured geometry itself.
  const printedTotals = await findPrintedAreaTotals(textRuns, ocr);
  // The building's outer outline on this sheet: every pixel that is not
  // the outside background (rooms, walls and closets together) - the
  // same measure lib/__tests__/rasterRoomGeometry.realSheet.test.mts
  // checks against the printed totals.
  const outsidePx = regions.filter((r) => r.label === outsideLabel).reduce((sum, r) => sum + r.pixelCount, 0);
  const porchPx = regions.filter((r) => porchLabels.has(r.label)).reduce((sum, r) => sum + r.pixelCount, 0);
  // Porches sit outside the conditioned/garage outline the printed A/C
  // total is compared with.
  const outlineSqft = (W * H - outsidePx - porchPx) / pxPerFt / pxPerFt;
  const sheetCheck = checkOutlineAgainstSheetTotals(outlineSqft, labeled.rooms, printedTotals);
  const { rooms, notes } = applySheetTotalConfidence(labeled.rooms, sheetCheck);
  // Named porches stay in rooms[] as kind porch, UNRESOLVED. Unlabeled
  // regions - porch or otherwise - stay out of rooms[] and are reported
  // in unresolvedNotes, matching labelRasterRegions and the real-sheet
  // glue test (empty OCR => rooms []).
  const withPorchKind = rooms.map((r) => (porchLabels.has(r.sourceRegionLabel) ? { ...r, kind: "porch" as const, confidence: Math.min(r.confidence, 0.5) } : r));
  const namedLabels = new Set(withPorchKind.map((r) => r.sourceRegionLabel));
  const unlabeledPorchNotes: string[] = [];
  for (const region of regions) {
    if (!porchLabels.has(region.label) || namedLabels.has(region.label)) continue;
    const sqft = region.pixelCount / pxPerFt / pxPerFt;
    unlabeledPorchNotes.push(`open-sided porch of ${sqft.toFixed(1)} sf traced to the slab edge with no readable name - UNRESOLVED`);
  }
  const porchNotes = withPorchKind
    .filter((r) => r.kind === "porch")
    .map((r) => `room:${r.name} - open-sided porch traced to the slab edge; UNRESOLVED until a person confirms the outline`);

  return { rooms: withPorchKind, unresolvedNotes: [...labeled.unresolvedNotes, ...notes, ...porchNotes, ...unlabeledPorchNotes] };
}

export async function tryRasterRoomGeometry(params: {
  fileBuffer: Buffer;
  pageIndex: number;
  pxPerFt: number;
  textRuns: ReturnType<typeof findTextRuns>;
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  ocrLabel?: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  wholeDocumentRoomNames: string[];
  /** Optional normalized [0,1] sub-region of the page to crop and trace independently
   *  (e.g. one floor plan on a two-floor sheet, or excluding a bottom detail strip). */
  viewportBboxNorm?: { x0: number; y0: number; x1: number; y1: number };
}): Promise<RasterLabelingResult | null> {
  const { fileBuffer, pageIndex, pxPerFt, textRuns, ocr, ocrLabel, wholeDocumentRoomNames, viewportBboxNorm } = params;
  const pngDataUri = await renderPdfPageToPngDataUri(fileBuffer, pageIndex);
  const pngBuf = Buffer.from(pngDataUri.slice(pngDataUri.indexOf(",") + 1), "base64");

  if (!viewportBboxNorm) {
    const { data, info } = await sharp(pngBuf).grayscale().raw().toBuffer({ resolveWithObject: true });
    return labelRasterGrayPage({
      gray: { data: new Uint8Array(data), width: info.width, height: info.height },
      pxPerFt,
      textRuns,
      ocr,
      ocrLabel,
      wholeDocumentRoomNames,
    });
  }

  const meta = await sharp(pngBuf).metadata();
  const fullW = meta.width ?? 0;
  const fullH = meta.height ?? 0;
  if (fullW <= 0 || fullH <= 0) return null;

  const left = Math.max(0, Math.floor(viewportBboxNorm.x0 * fullW));
  const top = Math.max(0, Math.floor(viewportBboxNorm.y0 * fullH));
  const right = Math.min(fullW, Math.ceil(viewportBboxNorm.x1 * fullW));
  const bottom = Math.min(fullH, Math.ceil(viewportBboxNorm.y1 * fullH));
  const cropW = right - left;
  const cropH = bottom - top;
  if (cropW < 32 || cropH < 32) return null;

  const { data } = await sharp(pngBuf)
    .extract({ left, top, width: cropW, height: cropH })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Translate full-page textRuns into cropped normalized coordinates, and translate
  // crop OCR requests back to full-page normalized coordinates.
  const x0 = left / fullW;
  const y0 = top / fullH;
  const wNorm = cropW / fullW;
  const hNorm = cropH / fullH;

  const subRuns = textRuns
    .filter((r) => r.xNorm >= x0 && r.xNorm <= x0 + wNorm && r.yNorm >= y0 && r.yNorm <= y0 + hNorm)
    .map((r) => ({
      ...r,
      xNorm: (r.xNorm - x0) / wNorm,
      yNorm: (r.yNorm - y0) / hNorm,
      bbox: {
        x0: Math.max(0, (r.bbox.x0 - x0) / wNorm),
        y0: Math.max(0, (r.bbox.y0 - y0) / hNorm),
        x1: Math.min(1, (r.bbox.x1 - x0) / wNorm),
        y1: Math.min(1, (r.bbox.y1 - y0) / hNorm),
      },
    }));

  const mapCrop = (c: { x0: number; y0: number; x1: number; y1: number }) => ({
    x0: x0 + c.x0 * wNorm,
    y0: y0 + c.y0 * hNorm,
    x1: x0 + c.x1 * wNorm,
    y1: y0 + c.y1 * hNorm,
  });

  const res = await labelRasterGrayPage({
    gray: { data: new Uint8Array(data), width: cropW, height: cropH },
    pxPerFt,
    textRuns: subRuns,
    ocr: (c) => ocr(mapCrop(c)),
    ocrLabel: ocrLabel ? (c) => ocrLabel(mapCrop(c)) : undefined,
    wholeDocumentRoomNames,
  });
  if (!res) return null;

  const offsetXFt = left / pxPerFt;
  const offsetYFt = top / pxPerFt;
  return {
    ...res,
    rooms: res.rooms.map((r) => ({
      ...r,
      pinNorm: [x0 + r.pinNorm[0] * wNorm, y0 + r.pinNorm[1] * hNorm],
      polygonFt: r.polygonFt.map(([px, py]) => [px + offsetXFt, py + offsetYFt]),
    })),
  };
}
