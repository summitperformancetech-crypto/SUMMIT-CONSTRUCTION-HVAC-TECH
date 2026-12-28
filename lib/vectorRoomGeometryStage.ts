// True-vector room geometry as the primary takeoff path (Summit Takeoff
// Output Standard Rule 1: trace the drafter's lines, never paint).
// lib/vectorWallGeometry.ts already splits a hall from a stair at the
// flight's own tread evidence and encloses rooms from wall fill rings.
// This stage adds open-sided porch tracing to the slab edge, names the
// regions with the same OCR labeling the raster path uses, and runs the
// sheet-total check. Returns null when the sheet has no wall-fill color,
// so the caller can fall back to raster then to line-pair geometry.
import { findTextRuns } from "./pdfRoomGeometry";
import { labelRasterRegions, type RasterLabelingResult, type RasterRoomResult } from "./rasterRoomLabeling";
import { findPrintedAreaTotals, checkOutlineAgainstSheetTotals, applySheetTotalConfidence } from "./sheetTotalCheck";
import type { TracedRegion, PolyPoint } from "./rasterRoomGeometry";
import {
  parseWallGeometry,
  traceVectorRooms,
  traceOpenPorches,
  clipParsedWallGeometry,
  toFeet,
  type Ring,
} from "./vectorWallGeometry";
import { MIN_ROOM_SQFT } from "./rasterRoomGeometry";

function ringToPoly(ring: Ring): PolyPoint[] {
  return ring.map(([x, y]) => ({ x, y }));
}

function ringCentroidNorm(ring: Ring, pageWidthFt: number, pageHeightFt: number): { x: number; y: number } {
  let x = 0, y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return { x: x / ring.length / pageWidthFt, y: y / ring.length / pageHeightFt };
}

function polygonArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}

export async function tryVectorRoomGeometry(params: {
  fileBuffer: Buffer;
  pageNumber: number;
  feetPerPoint: number;
  textRuns: ReturnType<typeof findTextRuns>;
  ocr: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  ocrLabel?: (cropNorm: { x0: number; y0: number; x1: number; y1: number }) => Promise<string>;
  wholeDocumentRoomNames: string[];
  /** when set, only geometry inside this normalized viewport is traced,
   *  using this viewport's own feetPerPoint - never a neighbour's scale. */
  viewportBboxNorm?: { x0: number; y0: number; x1: number; y1: number };
}): Promise<(RasterLabelingResult & { porchCount: number; outlineSqft: number }) | null> {
  const { fileBuffer, pageNumber, feetPerPoint, textRuns, ocr, ocrLabel = ocr, wholeDocumentRoomNames, viewportBboxNorm } = params;
  let parsed = await parseWallGeometry(fileBuffer, pageNumber);
  if (viewportBboxNorm) parsed = clipParsedWallGeometry(parsed, viewportBboxNorm);

  const traced = traceVectorRooms(parsed, feetPerPoint);
  if (!traced) return null;

  const strokes = toFeet(parsed.strokeSegments, feetPerPoint);
  const withPorches = traceOpenPorches(traced.model, traced.openings, strokes, traced.trace);

  const pageWidthFt = parsed.widthPt * feetPerPoint;
  const pageHeightFt = parsed.heightPt * feetPerPoint;
  const pxPerFt = 1; // polygons are already in feet; labeling only needs a consistent px/ft with page size in "px"
  const pageWidthPx = pageWidthFt;
  const pageHeightPx = pageHeightFt;

  const porchKeys = new Set(withPorches.porches.map((p) => `${p.areaSqft.toFixed(3)}:${p.ring[0]?.[0].toFixed(3)}:${p.ring[0]?.[1].toFixed(3)}`));
  const isPorch = (area: number, ring: Ring) => porchKeys.has(`${area.toFixed(3)}:${ring[0]?.[0].toFixed(3)}:${ring[0]?.[1].toFixed(3)}`);

  const regions: TracedRegion[] = [];
  const polygonsFt = new Map<number, PolyPoint[]>();
  withPorches.rooms.forEach((room, i) => {
    if (room.areaSqft < MIN_ROOM_SQFT) return;
    const label = i + 1;
    regions.push({
      label,
      pixelCount: room.areaSqft, // pxPerFt = 1, so pixelCount/pxPerFt^2 = area
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
    });
    polygonsFt.set(label, ringToPoly(room.ring));
  });

  const labeled = await labelRasterRegions({
    regions,
    outsideLabel: 0,
    polygonsFt,
    pxPerFt,
    pageWidthPx,
    pageHeightPx,
    textRuns,
    ocr: ocrLabel,
    wholeDocumentRoomNames,
  });

  const rooms: RasterRoomResult[] = labeled.rooms.map((r) => {
    const ring = withPorches.rooms[r.sourceRegionLabel - 1]?.ring;
    const porch = ring ? isPorch(withPorches.rooms[r.sourceRegionLabel - 1].areaSqft, ring) : false;
    if (!porch) return r;
    return {
      ...r,
      kind: "porch",
      confidence: Math.min(r.confidence, 0.5),
    };
  });

  const unresolvedNotes = [...labeled.unresolvedNotes];
  for (const r of rooms) {
    if (r.kind === "porch") {
      unresolvedNotes.push(`room:${r.name} - open-sided porch traced to the slab edge; UNRESOLVED until a person confirms the outline`);
    }
  }
  // Unnamed porch holes never made it into labeled.rooms (no name). Surface
  // them so a porch is not dropped just because it has no printed label.
  for (const porch of withPorches.porches) {
    const already = rooms.some((r) => Math.abs(r.netAreaSqft - porch.areaSqft) < 0.5);
    if (already) continue;
    unresolvedNotes.push(`open-sided porch of ${porch.areaSqft.toFixed(1)} sf traced to the slab edge with no readable name - UNRESOLVED`);
    rooms.push({
      names: [],
      name: "UNRESOLVED PORCH",
      polygonFt: porch.ring.map(([x, y]) => [x, y]),
      netAreaSqft: porch.areaSqft,
      grossAreaSqft: porch.areaSqft,
      perimeterFt: 0,
      pinNorm: [ringCentroidNorm(porch.ring, pageWidthFt, pageHeightFt).x, ringCentroidNorm(porch.ring, pageWidthFt, pageHeightFt).y],
      sourceRegionLabel: -1,
      confidence: 0.4,
      kind: "porch",
    });
  }

  // Envelope for the sheet-total check: the wall union's outer rings
  // (rooms, walls and closets together), excluding porch holes which sit
  // outside the conditioned/garage outline.
  const outlineSqft = traced.trace.wallPolygon.reduce((s, polygon) => s + polygonArea(polygon[0]), 0);

  const printedTotals = await findPrintedAreaTotals(textRuns, ocr);
  const sheetCheck = checkOutlineAgainstSheetTotals(outlineSqft, rooms, printedTotals);
  const { rooms: gated, notes } = applySheetTotalConfidence(rooms, sheetCheck);

  return {
    rooms: gated,
    unresolvedNotes: [...unresolvedNotes, ...notes],
    porchCount: withPorches.porches.length,
    outlineSqft,
  };
}
