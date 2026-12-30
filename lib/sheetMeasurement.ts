// Takeoff-pipeline v2, Stages 3-6 for ONE floor-plan sheet whose scale is
// confirmed: wall graph, room polygons, label containment, then merge the
// measured rooms into the drawing's extraction. Moved out of
// app/api/drawings/extract/route.ts (2026-12-27) so the scale-decision
// route (app/api/drawings/[id]/scale-decision) re-measures a sheet a
// person just unblocked with exactly the same code as a full extraction,
// not a second copy that could drift.
//
// Best-effort, same standard as before the move: a failure is logged and
// the sheet simply contributes no rooms; it never throws to the caller.

import Anthropic from "@anthropic-ai/sdk";
import type { createClient } from "@/lib/supabase/server";
import type { DrawingExtraction } from "@/lib/drawingExtraction";
import { findTextRuns, type ParsedPage } from "@/lib/pdfRoomGeometry";
import { openPdfPageCropRenderer } from "@/lib/floorPlanRender";
import { runRoomGeometryStage, type GeometryRoomResult, type WallSegmentResult } from "@/lib/roomGeometryPipeline";
import { tryRasterRoomGeometry } from "@/lib/rasterRoomGeometryStage";
import { tryVectorRoomGeometry } from "@/lib/vectorRoomGeometryStage";
import type { RasterRoomResult } from "@/lib/rasterRoomLabeling";
import type { ViewportCalibration } from "@/lib/viewportScale";
import type { DetectedFloorPlanViewport } from "@/lib/scaleGate";
import { parsePlanVectors, type PlanVectors } from "@/lib/planVectors";
import { assignPointToViewport } from "@/lib/viewportScale";
import { findMeasuredRoomMatch, sheetNameForPage } from "@/lib/roomMatch";
import { spacesFromGeometryRooms, spacesFromLabeledRooms } from "@/lib/sheetTakeoff";
import type { MeasuredSheet } from "@/lib/roomArea";
import type { VectorSheetGeometry } from "@/lib/vectorRoomGeometryStage";

// A tiny, isolated OCR read of one cropped page region (far more
// reliable than reading the whole dense sheet - see
// lib/pdfRoomGeometry.ts's file header and this task's own Stage 1/2/6
// "OCR one generous crop" steps). Uses the Anthropic vision API itself
// as the OCR engine, matching this app's existing practice of never
// depending on a separate OCR library/binary. Returns "" (never throws)
// on any failure - every caller treats a blank/unreadable OCR result as
// "this candidate didn't pan out," not a fatal error, same standard as
// every other best-effort block in this file.
// "center_label": the crop is centered on one room label but, to keep
// every letter of it, also shows the edges of neighbouring labels. Read
// verbatim ("all"), it returned the neighbours too ("CUSTOM FISH / FOYER /
// LNE" for the Foyer on Schneider A3.0, 2026-12-27), and they were joined
// into one wrong name. This asks for the centered label only, still
// verbatim. Reading a label is a job the takeoff rules allow AI to do;
// the measured numbers never come from this.
const OCR_INSTRUCTIONS = {
  all: "This is a small, isolated crop from one architectural drawing sheet. Reply with ONLY the exact text visible in this image, verbatim, character for character - no commentary, no markdown. If no legible text is visible, reply with exactly: NONE",
  center_label:
    "This crop from an architectural floor plan is centered on one text label. Text from neighbouring labels may show near the edges - ignore it. Reply with ONLY the text of the label at the center, verbatim, character for character, one line per printed line - no commentary, no markdown. If there is no legible text at the center, reply with exactly: NONE",
} as const;

export async function ocrCropText(anthropic: Anthropic, pngDataUri: string, mode: keyof typeof OCR_INSTRUCTIONS = "all"): Promise<string> {
  try {
    const base64 = pngDataUri.slice(pngDataUri.indexOf(",") + 1);
    const message = await anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 200,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
            {
              type: "text",
              text: OCR_INSTRUCTIONS[mode],
            },
          ],
        },
      ],
    });
    const textBlock = message.content.find((block) => block.type === "text");
    const text = textBlock && "text" in textBlock ? textBlock.text.trim() : "";
    return text === "NONE" ? "" : text;
  } catch (err) {
    console.error("ocrCropText failed", err);
    return "";
  }
}

// Takeoff-pipeline v2, Stages 3-6: a room the geometry pass discovered
// that didn't match any existing extraction.rooms[] entry by normalized
// name - real new information (the exact "Wet Bar"/"STAIRS" case
// buildRoomInsertPayload's own comment already treats this way for
// re-extraction), not discarded. Everything this geometry stage doesn't
// determine (windows, ducts, compass wall lengths) is left null/
// unresolved, the same as any other genuine information gap - never
// guessed to fill out the shape.
export function buildMinimalRoomFromGeometry(
  geomRoom: Pick<GeometryRoomResult, "name" | "netAreaSqft">,
  geometryFields: Pick<
    DrawingExtraction["rooms"][number],
    "polygon" | "net_area_sqft" | "gross_area_sqft" | "perimeter_ft" | "label_text_exact" | "polygon_confidence" | "polygon_source_sheet_id"
  > & { source_sheet?: string | null },
): DrawingExtraction["rooms"][number] {
  return {
    name: geomRoom.name,
    floor_area_sqft: geomRoom.netAreaSqft,
    wall_north_len_ft: null,
    wall_south_len_ft: null,
    wall_east_len_ft: null,
    wall_west_len_ft: null,
    wall_front_len_ft: null,
    wall_rear_len_ft: null,
    wall_left_len_ft: null,
    wall_right_len_ft: null,
    wall_page_horizontal_len_ft: null,
    wall_page_vertical_len_ft: null,
    window_north_area_sqft: null,
    window_south_area_sqft: null,
    window_east_area_sqft: null,
    window_west_area_sqft: null,
    window_front_area_sqft: null,
    window_rear_area_sqft: null,
    window_left_area_sqft: null,
    window_right_area_sqft: null,
    window_count: null,
    windows: { value: null, unresolved: true, reason: "discovered by geometric wall-tracing, not read by the vision pass - window data not determined" },
    door_count: null,
    unresolved: true,
    reason: "room discovered by geometric wall-tracing (Stage 3-6) with no matching entry in the whole-sheet vision read - confirm this is a real room",
    duct_location: { value: null, unresolved: false },
    duct_insulation_r_value: { value: null, unresolved: false },
    duct_source: null,
    duct_confidence: null,
    ceiling_height_ft: null,
    ceiling_height_ft_elevation_derived: null,
    room_label_text: geomRoom.name,
    source_sheet: null,
    ...geometryFields,
  };
}

export type MeasurableSheet = {
  sheetId: string;
  pageIndex: number;
  parsed: ParsedPage;
  agreedRatio: number;
  /** when the sheet mixes scales and each viewport confirmed its own
   *  ratio, measure each drawing at its own scale. Absent = one ratio
   *  for the whole page. */
  viewports?: ViewportCalibration[];
  /** When a single sheet carries 2+ whole-story floor plans side by side
   *  (e.g. Ground + 2nd Floor on A-3), measure and stack each floor separately. */
  planViewports?: DetectedFloorPlanViewport[];
  /** Normalized y cutoff above a bottom enlarged-detail strip so details are never traced as rooms. */
  detailExclusionYMin?: number | null;
};

// Mutates extraction.rooms in place (matched by normalized name; a new
// room is appended, so existing room[index] decisions keep their index).
// Returns the sheet's UNRESOLVED notes for the drawing's unresolved_items.
export async function measureFloorPlanSheet(params: {
  supabase: Awaited<ReturnType<typeof createClient>>;
  anthropic: Anthropic;
  drawingId: string;
  projectId: string;
  fileBuffer: Buffer;
  sheet: MeasurableSheet;
  extraction: DrawingExtraction;
  extractionRunId: string | null;
  extractedAt: string;
  measuredOut?: MeasuredSheet[];
}): Promise<string[]> {
  const { supabase, anthropic, drawingId, projectId, fileBuffer, sheet, extraction, extractionRunId, extractedAt, measuredOut } = params;
  const notes: string[] = [];
  let cropRenderer: Awaited<ReturnType<typeof openPdfPageCropRenderer>> | null = null;
  try {
    let pv: PlanVectors | null = null;
    try {
      pv = await parsePlanVectors(fileBuffer, sheet.pageIndex);
    } catch {
      pv = null;
    }
    const strokeRuns = findTextRuns(sheet.parsed.segments);
    const embeddedRuns =
      pv && pv.texts.length > 0
        ? pv.texts
            .filter((t) => {
              const txt = t.text.trim();
              const cx = ((t.x0 + t.x1) / 2) / pv!.widthPt;
              const cy = ((t.y0 + t.y1) / 2) / pv!.heightPt;
              return (
                txt.length >= 3 &&
                cx < 0.86 &&
                (sheet.detailExclusionYMin == null || cy < sheet.detailExclusionYMin)
              );
            })
            .map((t) => ({
              xNorm: ((t.x0 + t.x1) / 2) / pv!.widthPt,
              yNorm: ((t.y0 + t.y1) / 2) / pv!.heightPt,
              bbox: {
                x0: t.x0 / pv!.widthPt,
                y0: t.y0 / pv!.heightPt,
                x1: t.x1 / pv!.widthPt,
                y1: t.y1 / pv!.heightPt,
              },
              segCount: 10,
            }))
        : [];
    const textRuns = strokeRuns.length >= 8 ? strokeRuns : [...strokeRuns, ...embeddedRuns];
    const readEmbeddedTextInCrop = (crop: { x0: number; y0: number; x1: number; y1: number }): string => {
      if (!pv || pv.texts.length === 0) return "";
      const pad = 0.004;
      const hits = pv.texts.filter((t) => {
        const cx = ((t.x0 + t.x1) / 2) / pv!.widthPt;
        const cy = ((t.y0 + t.y1) / 2) / pv!.heightPt;
        return cx >= crop.x0 - pad && cx <= crop.x1 + pad && cy >= crop.y0 - pad && cy <= crop.y1 + pad;
      });
      return hits.map((h) => h.text).join(" ").trim();
    };
    cropRenderer = await openPdfPageCropRenderer(fileBuffer, sheet.pageIndex);
    const ocrCrop = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
      const embedded = readEmbeddedTextInCrop(crop);
      if (embedded) return embedded;
      const dataUri = await cropRenderer!.renderCrop(crop);
      return ocrCropText(anthropic, dataUri);
    };
    type UnifiedGeomRoom = Pick<GeometryRoomResult, "name" | "netAreaSqft" | "grossAreaSqft" | "perimeterFt" | "polygonFt" | "confidence"> & {
      compoundLabelCount: number;
    };
    let unifiedRooms: UnifiedGeomRoom[] = [];
    let unresolvedNotes: string[] = [];
    let wallSegments: WallSegmentResult[] = [];
    let vector: VectorSheetGeometry | null = null;
    let raster: Awaited<ReturnType<typeof tryRasterRoomGeometry>> = null;
    const viewportParts: VectorSheetGeometry[] = [];
    try {
      const ocr = ocrCrop;
      const ocrLabel = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
        const embedded = readEmbeddedTextInCrop(crop);
        if (embedded) return embedded;
        const dataUri = await cropRenderer!.renderCrop(crop);
        return ocrCropText(anthropic, dataUri, "center_label");
      };

      // Primary: true-vector wall-fill geometry (trace, never paint).
      // Falls back to raster fill-tone, then to the older line-pair
      // method, each fallback marking rooms for human confirmation.
      const confirmedViewports = (sheet.viewports ?? []).filter((v) => v.status === "confirmed" && v.ratio != null);
      const mixedViewports = confirmedViewports.length >= 2 && new Set(confirmedViewports.map((v) => v.ratio!.toPrecision(6))).size >= 2;

      const runVector = async (feetPerPoint: number, viewportBboxNorm?: { x0: number; y0: number; x1: number; y1: number }) =>
        tryVectorRoomGeometry({
          fileBuffer,
          pageNumber: sheet.pageIndex,
          feetPerPoint,
          textRuns,
          ocr,
          ocrLabel,
          wholeDocumentRoomNames: extraction.rooms.map((r) => r.name),
          viewportBboxNorm,
        });

      try {
        if (mixedViewports) {
          const mergedRooms: RasterRoomResult[] = [];
          const mergedNotes: string[] = [];
          for (const vp of confirmedViewports) {
            const part = await runVector(vp.ratio!, vp.bbox);
            if (!part) continue;
            viewportParts.push(part);
            for (const room of part.rooms) {
              const assigned = assignPointToViewport(room.pinNorm[0], room.pinNorm[1], confirmedViewports);
              if (assigned && assigned.id !== vp.id) continue; // would leak another viewport's scale
              mergedRooms.push(room);
            }
            mergedNotes.push(...part.unresolvedNotes.map((n) => `viewport ${vp.id}: ${n}`));
          }
          if (mergedRooms.length > 0) vector = { rooms: mergedRooms, unresolvedNotes: mergedNotes, porchCount: 0, outlineSqft: 0 };
        } else if (sheet.detailExclusionYMin != null) {
          vector = await runVector(sheet.agreedRatio, { x0: 0, y0: 0, x1: 0.86, y1: sheet.detailExclusionYMin });
        } else {
          vector = await runVector(sheet.agreedRatio);
        }
      } catch (err) {
        console.error("tryVectorRoomGeometry failed", drawingId, sheet.pageIndex, err);
      }

      const pxPerFt = 96 / 72 / sheet.agreedRatio;
      const vectorHasRooms = Boolean(vector && vector.rooms.length > 0);
      if (!vectorHasRooms) {
        try {
          if (sheet.planViewports && sheet.planViewports.length >= 2) {
            const combinedRooms: RasterRoomResult[] = [];
            const combinedNotes: string[] = [];
            for (const vp of sheet.planViewports) {
              const part = await tryRasterRoomGeometry({
                fileBuffer,
                pageIndex: sheet.pageIndex,
                pxPerFt,
                textRuns,
                ocr,
                ocrLabel,
                wholeDocumentRoomNames: extraction.rooms.map((r) => r.name),
                viewportBboxNorm: vp.bbox,
              });
              if (part) {
                combinedRooms.push(...part.rooms);
                combinedNotes.push(...part.unresolvedNotes);
              }
            }
            if (combinedRooms.length > 0) {
              raster = { rooms: combinedRooms, unresolvedNotes: combinedNotes };
            }
          } else {
            raster = await tryRasterRoomGeometry({
              fileBuffer,
              pageIndex: sheet.pageIndex,
              pxPerFt,
              textRuns,
              ocr,
              ocrLabel,
              wholeDocumentRoomNames: extraction.rooms.map((r) => r.name),
              viewportBboxNorm:
                sheet.detailExclusionYMin != null
                  ? { x0: 0, y0: 0, x1: 0.86, y1: sheet.detailExclusionYMin }
                  : undefined,
            });
          }
        } catch (err) {
          console.error("tryRasterRoomGeometry failed", drawingId, sheet.pageIndex, err);
        }
      }

      if (vectorHasRooms && vector) {
        unifiedRooms = vector.rooms.map((r) => ({
          name: r.name,
          netAreaSqft: r.netAreaSqft,
          grossAreaSqft: r.grossAreaSqft,
          perimeterFt: r.perimeterFt,
          polygonFt: r.polygonFt,
          confidence: r.confidence,
          compoundLabelCount: Math.max(r.names.length, 1),
        }));
        unresolvedNotes = vector.unresolvedNotes;
      } else if (raster) {
        unifiedRooms = raster.rooms.map((r) => ({
          name: r.name,
          netAreaSqft: r.netAreaSqft,
          grossAreaSqft: r.grossAreaSqft,
          perimeterFt: r.perimeterFt,
          polygonFt: r.polygonFt,
          confidence: r.confidence,
          compoundLabelCount: r.names.length,
        }));
        unresolvedNotes = [
          "vector wall-fill geometry was unavailable on this sheet - fell back to raster fill-tone tracing; confirm rooms",
          ...raster.unresolvedNotes,
        ];
      } else {
        const geometry = await runRoomGeometryStage({
          parsed: sheet.parsed,
          textRuns,
          agreedRatioFeetPerPoint: sheet.agreedRatio,
          ocr,
        });
        unifiedRooms = geometry.rooms.map((r) => ({
          name: r.name,
          netAreaSqft: r.netAreaSqft,
          grossAreaSqft: r.grossAreaSqft,
          perimeterFt: r.perimeterFt,
          polygonFt: r.polygonFt,
          confidence: r.confidence,
          compoundLabelCount: r.sourceRegionLabelCount,
        }));
        // Per the build order: a sheet with no solid wall-fill tone
        // falls back to the older, less-trusted vector method - every
        // room from it needs a human to confirm, not just the ones
        // the vector method's own compound-region check would flag.
        unresolvedNotes = [
          `sheet has no solid wall-fill tone - fell back to the vector line-pair geometry method for this sheet's rooms; every room below needs human confirmation`,
          ...geometry.unresolvedNotes,
        ];
        wallSegments = geometry.wallSegments;
      }
    } finally {
      // Keep the renderer open through measured-space takeoff so plan
      // tag symbols can be cropped; closed after that block below.
    }

    for (const geomRoom of unifiedRooms) {
      const existingIndex = findMeasuredRoomMatch({
        rooms: extraction.rooms,
        measuredName: geomRoom.name,
        measuredLabels: geomRoom.name.split(/\s*\+\s*/),
        sheetName: sheetNameForPage(extraction.sheets, sheet.pageIndex),
        sheetId: sheet.sheetId,
        polygonFt: geomRoom.polygonFt,
      });
      const geometryFields: Pick<
        DrawingExtraction["rooms"][number],
        "polygon" | "net_area_sqft" | "gross_area_sqft" | "perimeter_ft" | "label_text_exact" | "polygon_confidence" | "polygon_source_sheet_id"
      > = {
        polygon: geomRoom.polygonFt,
        net_area_sqft: geomRoom.netAreaSqft,
        gross_area_sqft: geomRoom.grossAreaSqft,
        perimeter_ft: geomRoom.perimeterFt,
        label_text_exact: geomRoom.name,
        polygon_confidence: geomRoom.confidence,
        polygon_source_sheet_id: sheet.sheetId,
      };
      if (existingIndex >= 0) {
        extraction.rooms[existingIndex] = { ...extraction.rooms[existingIndex], ...geometryFields };
      } else {
        // A genuinely new room this geometry pass revealed that the
        // whole-sheet vision read either missed or named differently
        // enough that normalized matching didn't connect them - real
        // information, not discarded (the exact "Wet Bar"/"STAIRS"
        // case buildRoomInsertPayload's own comment already treats
        // this way for other sources). Everything this geometry stage
        // doesn't determine (windows, ducts, wall lengths) stays
        // null/unresolved, same as any other information gap.
        extraction.rooms.push(buildMinimalRoomFromGeometry(geomRoom, geometryFields));
      }
      if (geomRoom.compoundLabelCount > 1) {
        notes.push(
          `room:${geomRoom.name} - came from a compound open-plan region with ${geomRoom.compoundLabelCount} labels (Stage 6: possible merge, confirm the split)`,
        );
      }
    }
    notes.push(...unresolvedNotes);

    if (measuredOut) {
      const fallback =
        vector && !vector.openings
          ? "this sheet mixes drawing scales, so outside walls wait for a person"
          : raster
            ? "vector wall-fill geometry was unavailable on this sheet - fell back to raster fill-tone tracing; confirm rooms"
            : !vector
              ? "sheet has no solid wall-fill tone - fell back to the vector line-pair geometry method; every room needs human confirmation"
              : null;
      let spaces;
      if (vector?.openings && vector.wallPieces && vector.shellRingsFt && vector.feetPerPoint) {
        spaces = await spacesFromLabeledRooms({
          fileBuffer,
          pageNumber: sheet.pageIndex,
          feetPerPoint: vector.feetPerPoint,
          rooms: vector.rooms,
          textRuns,
          extraction,
          openings: vector.openings,
          wallPieces: vector.wallPieces,
          shellRingsFt: vector.shellRingsFt,
          outlineSqft: vector.outlineSqft,
          pageWidthPt: vector.parsed?.widthPt,
          pageHeightPt: vector.parsed?.heightPt,
          ocrCrop,
        });
      } else if (viewportParts.length > 0) {
        spaces = [];
        for (const part of viewportParts) {
          if (!part.feetPerPoint || !part.openings || !part.wallPieces || !part.shellRingsFt) continue;
          spaces.push(
            ...(await spacesFromLabeledRooms({
              fileBuffer,
              pageNumber: sheet.pageIndex,
              feetPerPoint: part.feetPerPoint,
              rooms: part.rooms,
              textRuns,
              extraction,
              openings: part.openings,
              wallPieces: part.wallPieces,
              shellRingsFt: part.shellRingsFt,
              outlineSqft: part.outlineSqft,
              pageWidthPt: part.parsed?.widthPt,
              pageHeightPt: part.parsed?.heightPt,
              ocrCrop,
              fallbackReason: "this sheet mixes drawing scales, so confirm each room's size and walls",
            })),
          );
        }
      } else if (raster) {
        spaces = await spacesFromLabeledRooms({
          fileBuffer,
          pageNumber: sheet.pageIndex,
          feetPerPoint: sheet.agreedRatio,
          rooms: raster.rooms,
          textRuns,
          extraction,
          fallbackReason: fallback,
        });
      } else {
        spaces = spacesFromGeometryRooms(
          unifiedRooms.map((r) => ({
            name: r.name,
            polygonFt: r.polygonFt,
            netAreaSqft: r.netAreaSqft,
            grossAreaSqft: r.grossAreaSqft,
            perimeterFt: r.perimeterFt,
            pinNorm: [0, 0] as [number, number],
            sourceRegionLabelCount: r.compoundLabelCount,
            confidence: r.confidence,
          })),
          fallback,
        );
      }
      const sheetMeta = extraction.sheets?.find((s) => s.page_number === sheet.pageIndex);
      const baseSheetName = sheetMeta?.name ?? sheetNameForPage(extraction.sheets, sheet.pageIndex);
      if (sheet.planViewports && sheet.planViewports.length >= 2 && spaces.length > 0) {
        for (const vp of sheet.planViewports) {
          const vpSpaces = spaces.filter((sp) => {
            const [px, py] = sp.pinNorm;
            if (px > 0 || py > 0) {
              return px >= vp.bbox.x0 && px <= vp.bbox.x1 && py >= vp.bbox.y0 && py <= vp.bbox.y1;
            }
            const cxFt = sp.polygonFt.reduce((acc, pt) => acc + pt[0], 0) / Math.max(1, sp.polygonFt.length);
            const cxNorm = cxFt / (sheet.parsed.widthPt * sheet.agreedRatio);
            return cxNorm >= vp.bbox.x0 && cxNorm <= vp.bbox.x1;
          });
          measuredOut.push({
            sheetId: sheet.sheetId,
            sheetName: baseSheetName,
            sheetTitle: vp.label,
            pageNumber: sheet.pageIndex,
            pageWidthFt: sheet.parsed.widthPt * sheet.agreedRatio,
            pageHeightFt: sheet.parsed.heightPt * sheet.agreedRatio,
            result: { rooms: vpSpaces, unresolvedNotes, shellSqft: null },
          });
        }
      } else {
        measuredOut.push({
          sheetId: sheet.sheetId,
          sheetName: baseSheetName,
          sheetTitle: sheetMeta?.sheetTitle ?? null,
          pageNumber: sheet.pageIndex,
          pageWidthFt: sheet.parsed.widthPt * sheet.agreedRatio,
          pageHeightFt: sheet.parsed.heightPt * sheet.agreedRatio,
          shellRingsFt: vector?.shellRingsFt,
          planTexts: vector?.planTexts,
          result: { rooms: spaces, unresolvedNotes, shellSqft: vector?.outlineSqft ?? null },
        });
      }
    }

    // This sheet was just re-measured, so walls from an earlier run are
    // stale - clear them before inserting, or a re-run doubles them.
    const { error: wallClearError } = await supabase.from("wall_segments").delete().eq("sheet_id", sheet.sheetId);
    if (wallClearError) console.error("wall_segments clear failed", drawingId, sheet.pageIndex, wallClearError.message);

    if (wallSegments.length > 0) {
      const { error: wallInsertError } = await supabase.from("wall_segments").insert(
        wallSegments.map((w) => ({
          project_id: projectId,
          sheet_id: sheet.sheetId,
          start_x_norm: w.startXNorm,
          start_y_norm: w.startYNorm,
          end_x_norm: w.endXNorm,
          end_y_norm: w.endYNorm,
          start_x_ft: w.startXFt,
          start_y_ft: w.startYFt,
          end_x_ft: w.endXFt,
          end_y_ft: w.endYFt,
          thickness_in: w.thicknessIn,
          wall_type: w.wallType,
          orientation_deg: w.orientationDeg,
          detection_method: "vector",
          confidence: 0.8,
          bbox: w.bbox,
          extraction_run_id: extractionRunId,
          extracted_at: extractedAt,
        })),
      );
      if (wallInsertError) {
        console.error("wall_segments insert failed", drawingId, sheet.pageIndex, wallInsertError.message);
      }
    }
  } catch (err) {
    console.error("room geometry stage failed", drawingId, sheet.pageIndex, err);
  } finally {
    await cropRenderer?.close();
  }
  return notes;
}
