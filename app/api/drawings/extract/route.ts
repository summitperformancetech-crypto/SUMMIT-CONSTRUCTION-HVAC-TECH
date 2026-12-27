import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@/lib/supabase/server";
import {
  buildExtractionPrompt,
  collectUnresolvedItems,
  computeCompassWallLengthsFromPageAxes,
  deriveFloorAreaFromPageDimensions,
  applyDuctFallbackDefaults,
  flagWaterHeaterLoadRisk,
  flagRoomCeilingHeightConflicts,
  flagWindowScheduleForVerification,
  flagOpeningScheduleReconciliation,
  parseOpeningSizeToInches,
  computeRoomVolumes,
  verifyEnvelopeConflictDisclaimers,
  flagCeilingInsulationRValueConflicts,
  roomsNeedingCeilingHeightFollowUp,
  sheetsNeedingInsulationCalloutFollowUp,
  buildFollowUpPrompt,
  mergeFollowUpResponse,
  detectUnambiguousFloorPlanPage,
  type DrawingExtraction,
  type FollowUpResponse,
  type KnownBuildingOrientation,
} from "@/lib/drawingExtraction";
import { resolveOrientation } from "@/lib/orientation";
import { isCardinalCompass, type Compass8 } from "@/lib/constants/compass";
import { extractPdfPageTexts, formatPdfTextForPrompt } from "@/lib/pdfTextExtraction";
import { PDFDocument } from "pdf-lib";
import { parsePageSegments, findTextRuns, type ParsedPage } from "@/lib/pdfRoomGeometry";
import { renderPdfPageCropToPngDataUri, openPdfPageCropRenderer } from "@/lib/floorPlanRender";
import {
  ratioFromStatedScaleText,
  detectScaleBarCandidate,
  ratioFromScaleBarCandidate,
  detectDimensionLineCandidates,
  computeMultiDimensionRatio,
  MIN_DIMENSION_LINE_CANDIDATES,
  computeScaleGate,
  isNtsScaleText,
  mixedScaleBlockers,
} from "@/lib/scaleGate";
import { runRoomGeometryStage, type GeometryRoomResult, type WallSegmentResult } from "@/lib/roomGeometryPipeline";
import { tryRasterRoomGeometry } from "@/lib/rasterRoomGeometryStage";
import { normalizeRoomNameForMatch } from "@/lib/fieldResolutions";

// Real, measured: a full extraction call against a dense 13-sheet set
// took 222.5s (diagnosed 2026-08-14 verifying the switch to streaming
// below). Serverless platforms enforce their OWN function-execution
// timeout independent of the Anthropic SDK's now-removed non-streaming
// ceiling, and would kill this route mid-stream regardless of that fix.
//
// Confirmed live against Vercel's current docs (2026-08-14, not
// assumed): this project is on the Pro plan. With fluid compute (the
// account-wide default - confirmed no vercel.json or config in this repo
// overrides it), Pro's default max duration is 300s, but the actual
// generally-available MAXIMUM (no extra opt-in beyond this same
// maxDuration export) is 800s. A further "extended max duration" beta
// goes up to 1800s, but requires explicit per-function config beyond
// this export, isn't supported as a project-level default, and is
// incompatible with Secure Compute/Static IPs - none of which this
// route needs, so it isn't used here.
//
// 600s gives ~2.7x margin over the measured 222.5s call (room for a
// larger/denser drawing set or slower generation) while staying 200s
// under the 800s ceiling itself - not pinned against either number.
export const maxDuration = 600;

type SupportedImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

const IMAGE_MEDIA_TYPE_BY_EXTENSION: Record<string, SupportedImageMediaType> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

// drawings.file_type only ever stores the literal 'pdf' or 'image' — the
// concrete image format has to be recovered from the uploaded file's name.
function imageMediaTypeFromFileName(fileName: string): SupportedImageMediaType | null {
  const extension = fileName.split(".").pop()?.toLowerCase();
  return extension ? (IMAGE_MEDIA_TYPE_BY_EXTENSION[extension] ?? null) : null;
}

// Takeoff-pipeline v2, Stage 1: a sheet with at least this many real
// vector line segments (parsePageSegments - pdfjs's own operator list,
// not an estimate) is vector-rich; a scanned/flattened page embedded as
// a single raster image XObject carries near-zero stroke/curve
// geometry (see docs/extraction-pipeline-audit.md STEP 0's own check:
// both local reference PDFs, genuinely raster, had "~1 embedded image
// XObject plus a handful of ops" - effectively 0). 50 sits far below
// any real CAD-exported sheet (Schneider: ~40,046) and far above that
// near-zero raster floor, so it isn't a knife-edge threshold between
// two close real populations.
const VECTOR_CONTENT_SEGMENT_THRESHOLD = 50;

// Scale gate Method 3 (lib/scaleGate.ts's computeMultiDimensionRatio):
// a real sheet's geometry alone (free) often turns up dozens of
// tick-validated dimension-line candidates - OCR-ing (paid) every one
// would be wasteful. This caps how many of the longest candidates get
// read per floor-plan sheet; comfortably above MIN_DIMENSION_LINE_CANDIDATES
// (8) so a handful of unreadable/junk reads can't by themselves prevent
// reaching the required >=3-agreeing-with->=1-per-axis consensus.
const DIMENSION_CHECK_OCR_READ_CAP = 12;

// A tiny, isolated OCR read of one cropped page region (far more
// reliable than reading the whole dense sheet - see
// lib/pdfRoomGeometry.ts's file header and this task's own Stage 1/2/6
// "OCR one generous crop" steps). Uses the Anthropic vision API itself
// as the OCR engine, matching this app's existing practice of never
// depending on a separate OCR library/binary. Returns "" (never throws)
// on any failure - every caller treats a blank/unreadable OCR result as
// "this candidate didn't pan out," not a fatal error, same standard as
// every other best-effort block in this file.
async function ocrCropText(anthropic: Anthropic, pngDataUri: string): Promise<string> {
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
              text: "This is a small, isolated crop from one architectural drawing sheet. Reply with ONLY the exact text visible in this image, verbatim, character for character - no commentary, no markdown. If no legible text is visible, reply with exactly: NONE",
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

// Takeoff-pipeline v2, Stages 1-2: classify every page into
// drawing_sheets, and run the scale gate for every floor-plan sheet.
// Best-effort end to end (same standard as the floor-plan auto-detect
// block below it) - a failure anywhere in here leaves the drawing's own
// extraction (already saved by the caller) untouched; a human simply
// sees no sheet-index/scale-gate rows for this drawing yet, not a
// failed upload.
async function runSheetIndexAndScaleGate(params: {
  supabase: Awaited<ReturnType<typeof createClient>>;
  anthropic: Anthropic;
  drawingId: string;
  projectId: string;
  fileBuffer: Buffer;
  isPdf: boolean;
  extraction: DrawingExtraction;
  extractionRunId: string | null;
  extractedAt: string;
}): Promise<{
  sheetIds: string[];
  floorPlanCount: number;
  confirmedScaleCount: number;
  unresolvedScaleCount: number;
  /** every floor-plan sheet, vector or raster, confirmed or not - the
   *  caller (Stage 3-6) filters to vector + confirmed itself; pageCount
   *  is included so a raster sheet with no `parsed` can still be
   *  identified as "not eligible" rather than silently absent. */
  floorPlanSheets: { sheetId: string; pageIndex: number; parsed: ParsedPage | null; agreedRatio: number | null }[];
}> {
  const { supabase, anthropic, drawingId, projectId, fileBuffer, isPdf, extraction, extractionRunId, extractedAt } = params;
  const sheetIds: string[] = [];
  let floorPlanCount = 0;
  let confirmedScaleCount = 0;
  let unresolvedScaleCount = 0;
  const floorPlanSheets: { sheetId: string; pageIndex: number; parsed: ParsedPage | null; agreedRatio: number | null }[] = [];

  const pageCount = isPdf ? (await PDFDocument.load(fileBuffer)).getPageCount() : 1;
  const sheetsByPage = new Map<number, (typeof extraction.sheets extends (infer U)[] | undefined ? U : never)>();
  for (const sheet of extraction.sheets ?? []) {
    // A single-image upload's sheet entry has page_number null by
    // design (see buildExtractionPrompt's STEP 1) - treat it as page 1,
    // the only page an image upload ever has.
    const pageIndex = sheet.page_number ?? (isPdf ? null : 1);
    if (pageIndex != null) sheetsByPage.set(pageIndex, sheet);
  }

  for (let pageIndex = 1; pageIndex <= pageCount; pageIndex++) {
    const sheet = sheetsByPage.get(pageIndex);

    let parsed: ParsedPage | null = null;
    let hasVectorContent = false;
    if (isPdf) {
      try {
        parsed = await parsePageSegments(fileBuffer, pageIndex);
        hasVectorContent = parsed.segments.length >= VECTOR_CONTENT_SEGMENT_THRESHOLD;
      } catch (err) {
        console.error("parsePageSegments failed", drawingId, pageIndex, err);
      }
    }

    const { data: sheetRow, error: sheetInsertError } = await supabase
      .from("drawing_sheets")
      .insert({
        project_id: projectId,
        file_id: drawingId,
        page_index: pageIndex,
        sheet_number: sheet?.sheetNumber ?? null,
        sheet_title: sheet?.sheetTitle ?? null,
        // revision (a bare revision NUMBER/letter) has no dedicated
        // extraction field today, only revisionDate/revisionNote (see
        // ExtractedSheet) - left null rather than overloading
        // revisionNote into it; a real fix is adding an explicit
        // "revision" field to STEP 1's schema, out of scope for this
        // pass.
        revision: null,
        revision_date: sheet?.revisionDate ?? null,
        classification: sheet?.classification ?? "other",
        classification_confidence: sheet?.classificationConfidence ?? null,
        has_vector_content: isPdf ? hasVectorContent : false,
        extraction_method: "vision",
        extraction_run_id: extractionRunId,
        extracted_at: extractedAt,
      })
      .select("id")
      .single();

    if (sheetInsertError || !sheetRow) {
      console.error("drawing_sheets insert failed", drawingId, pageIndex, sheetInsertError?.message);
      continue;
    }
    sheetIds.push(sheetRow.id);

    if (sheet?.classification !== "floor_plan") continue;
    floorPlanCount += 1;

    const statedScaleText = sheet.printed_scale_text ?? null;
    const statedTextIsNts = isNtsScaleText(statedScaleText);
    const statedRatio = ratioFromStatedScaleText(statedScaleText);

    let scaleBarRatio: number | null = null;
    let dimensionCheckRatio: number | null = null;
    let secondaryDimensionRatios: number[] = [];
    let dimensionCheckDetail: { totalCandidates: number; readCandidates: number; agreeingCandidates: number; blockers: string[] } | null = null;

    // Methods 2/3 both need real vector line geometry to locate a
    // candidate - not attempted on a raster-only sheet (no geometric
    // sanity check is possible there yet; see the task's own Stage 3
    // note that raster coordinates always need one). A raster-only
    // floor plan with only a stated scale therefore stays unresolved
    // (computeScaleGate requires >=2 independent methods) until a
    // raster-specific second method exists - a known, honest gap, not
    // a silent pass.
    if (parsed) {
      const textRuns = findTextRuns(parsed.segments);

      const scaleBarCandidate = detectScaleBarCandidate(parsed.segments, textRuns);
      if (scaleBarCandidate) {
        try {
          const crop = await renderPdfPageCropToPngDataUri(fileBuffer, pageIndex, scaleBarCandidate.endLabelCropNorm);
          const ocrText = await ocrCropText(anthropic, crop);
          if (ocrText) {
            scaleBarRatio = ratioFromScaleBarCandidate(scaleBarCandidate, ocrText, parsed.widthPt, parsed.heightPt);
          }
        } catch (err) {
          console.error("scale-bar crop/OCR failed", drawingId, pageIndex, err);
        }
      }

      // Method 3: many tick-validated dimension lines cross-checked
      // against each other (lib/scaleGate.ts's computeMultiDimensionRatio
      // doc comment has the full reasoning). detectDimensionLineCandidates
      // itself is free (pure geometry) and often finds dozens of
      // candidates on a real sheet; OCR-ing all of them would be wasteful,
      // so only the longest DIMENSION_CHECK_OCR_READ_CAP are actually
      // read - plenty of headroom above MIN_DIMENSION_LINE_CANDIDATES (8)
      // for some reads to fail/be junk and still reach the required >=3
      // agreeing with >=1 per axis.
      const dimensionCandidates = detectDimensionLineCandidates(parsed.segments, textRuns);
      if (dimensionCandidates.length >= MIN_DIMENSION_LINE_CANDIDATES) {
        const toRead = dimensionCandidates.slice(0, DIMENSION_CHECK_OCR_READ_CAP);
        const reads: { candidate: (typeof toRead)[number]; ocrText: string }[] = [];
        for (const candidate of toRead) {
          try {
            const crop = await renderPdfPageCropToPngDataUri(fileBuffer, pageIndex, candidate.labelCropNorm);
            const ocrText = await ocrCropText(anthropic, crop);
            if (ocrText) reads.push({ candidate, ocrText });
          } catch (err) {
            console.error("dimension-line crop/OCR failed", drawingId, pageIndex, err);
          }
        }
        const multi = computeMultiDimensionRatio(reads, parsed.widthPt, parsed.heightPt);
        dimensionCheckRatio = multi.ratio;
        secondaryDimensionRatios = multi.secondaryRatios;
        dimensionCheckDetail = {
          totalCandidates: dimensionCandidates.length,
          readCandidates: reads.length,
          agreeingCandidates: multi.agreeingCount,
          blockers: multi.blockers,
        };
      } else {
        dimensionCheckDetail = {
          totalCandidates: dimensionCandidates.length,
          readCandidates: 0,
          agreeingCandidates: 0,
          blockers: [`Only ${dimensionCandidates.length} tick-validated dimension-line candidate(s) found - need at least ${MIN_DIMENSION_LINE_CANDIDATES}.`],
        };
      }
    }

    // Takeoff standard v4 (2B): the gate runs per viewport, not only per
    // sheet. A sheet showing a second scale - in its printed notations or
    // in its own dimension strings - is blocked rather than measured at
    // its main scale (lib/scaleGate.ts's mixedScaleBlockers).
    const allScaleNotations = sheet.all_printed_scale_texts ?? null;
    const viewportBlockers = mixedScaleBlockers({ statedScaleText, notations: allScaleNotations, secondaryDimensionRatios });
    const gate = computeScaleGate({
      stated: statedRatio,
      scaleBar: scaleBarRatio,
      dimensionCheck: dimensionCheckRatio,
      statedTextIsNts,
      mixedScaleBlockers: viewportBlockers,
    });
    if (gate.status === "confirmed") confirmedScaleCount += 1;
    else unresolvedScaleCount += 1;

    const { error: calibrationError } = await supabase.from("sheet_scale_calibrations").insert({
      project_id: projectId,
      sheet_id: sheetRow.id,
      stated_scale_text: statedScaleText,
      stated_ratio: statedRatio,
      scale_bar_ratio: scaleBarRatio,
      dimension_check_ratio: dimensionCheckRatio,
      // jsonb detail blob (column name predates its use): the dimension
      // check's counts plus the per-viewport check and the gate's own
      // blockers, so a blocked sheet records why.
      dimension_check_source_bbox: {
        ...(dimensionCheckDetail ?? {}),
        viewportCheck: {
          scaleNotations: allScaleNotations,
          notationsRead: allScaleNotations != null,
          secondaryDimensionRatios,
          blockers: viewportBlockers,
        },
        gateBlockers: gate.blockers,
      },
      agreed_ratio: gate.agreedRatio,
      max_disagreement_pct: gate.maxDisagreementPct,
      status: gate.status,
      extraction_run_id: extractionRunId,
      extracted_at: extractedAt,
    });
    if (calibrationError) {
      console.error("sheet_scale_calibrations insert failed", drawingId, pageIndex, calibrationError.message);
    }

    floorPlanSheets.push({ sheetId: sheetRow.id, pageIndex, parsed, agreedRatio: gate.agreedRatio });
  }

  return { sheetIds, floorPlanCount, confirmedScaleCount, unresolvedScaleCount, floorPlanSheets };
}

// Takeoff-pipeline v2, Stages 3-6: a room the geometry pass discovered
// that didn't match any existing extraction.rooms[] entry by normalized
// name - real new information (the exact "Wet Bar"/"STAIRS" case
// buildRoomInsertPayload's own comment already treats this way for
// re-extraction), not discarded. Everything this geometry stage doesn't
// determine (windows, ducts, compass wall lengths) is left null/
// unresolved, the same as any other genuine information gap - never
// guessed to fill out the shape.
function buildMinimalRoomFromGeometry(
  geomRoom: Pick<GeometryRoomResult, "name" | "netAreaSqft">,
  geometryFields: Pick<
    DrawingExtraction["rooms"][number],
    "polygon" | "net_area_sqft" | "gross_area_sqft" | "perimeter_ft" | "label_text_exact" | "polygon_confidence" | "polygon_source_sheet_id"
  >,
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

function stripJsonFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
}

export async function POST(request: Request) {
  let body: { drawingId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { drawingId } = body;
  if (!drawingId) {
    return NextResponse.json({ error: "drawingId is required" }, { status: 400 });
  }

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // This select and every write below run through the user's own session,
  // so the existing RLS policies (project ownership / org role) apply as-is.
  const { data: drawing, error: drawingError } = await supabase
    .from("drawings")
    .select("id, project_id, file_name, file_path, file_type")
    .eq("id", drawingId)
    .maybeSingle();

  if (drawingError || !drawing) {
    return NextResponse.json({ error: "Drawing not found" }, { status: 404 });
  }

  // Building-orientation-confirmed-before-extraction (moved earlier in the
  // pipeline, 2026-08-15): components/building-orientation-gate.tsx now
  // requires this to be set before a drawing can even be uploaded, so by
  // the time extraction runs it's either already there or this project
  // predates the gate (an old project, or a direct API call bypassing the
  // UI) - either way, missing/intercardinal orientation falls back to the
  // exact prior behavior (buildExtractionPrompt(null)), not an error.
  // Only cardinal directions resolve to a usable compass mapping - the
  // room schema's wall_north/south/east/west_len_ft columns (and
  // isCardinalCompass, the same gate the post-hoc auto-fill transform
  // already uses) don't support intercardinal values.
  const { data: projectRow } = await supabase
    .from("projects")
    .select("building_front_faces, org_id")
    .eq("id", drawing.project_id)
    .maybeSingle<{ building_front_faces: Compass8 | null; org_id: string }>();

  let knownOrientation: KnownBuildingOrientation | null = null;
  const buildingFrontFaces = projectRow?.building_front_faces ?? null;
  if (buildingFrontFaces && isCardinalCompass(buildingFrontFaces)) {
    // Guaranteed cardinal by the check above - narrowed here only because
    // TypeScript can't infer that from the runtime check (same pattern
    // already used in building-orientation-section.tsx).
    knownOrientation = resolveOrientation(buildingFrontFaces) as KnownBuildingOrientation;
  }

  // Takeoff-pipeline v2, Stage 9's org-configurable review threshold
  // (organizations.extraction_confidence_threshold, migration
  // 20260902000000_add_takeoff_pipeline_v2.sql) - fetched here so
  // collectUnresolvedItems below uses the project's real org setting,
  // not collectUnresolvedItems's own 0.75 fallback default. Best-effort:
  // a failed lookup falls back to that same default rather than failing
  // the whole extraction over a review-threshold read.
  let extractionConfidenceThreshold = 0.75;
  if (projectRow?.org_id) {
    const { data: orgRow } = await supabase
      .from("organizations")
      .select("extraction_confidence_threshold")
      .eq("id", projectRow.org_id)
      .maybeSingle<{ extraction_confidence_threshold: number }>();
    if (orgRow?.extraction_confidence_threshold != null) {
      extractionConfidenceThreshold = orgRow.extraction_confidence_threshold;
    }
  }

  // Takeoff-pipeline v2, Stage 1's extraction_runs row - one per
  // extraction, FK'd from drawing_sheets/sheet_scale_calibrations/
  // wall_segments/opening_detections below so every geometric fact this
  // pipeline writes traces back to the run that produced it. Best-effort
  // (same standard as drawing_extraction_history further down) - a
  // failed insert here leaves extractionRunId null, which every FK below
  // accepts (nullable), rather than failing the whole extraction over an
  // audit row.
  let extractionRunId: string | null = null;
  try {
    const { data: runRow } = await supabase
      .from("extraction_runs")
      .insert({ project_id: drawing.project_id, pipeline_version: "takeoff-v2.0", status: "running" })
      .select("id")
      .single();
    extractionRunId = runRow?.id ?? null;
  } catch (err) {
    console.error("extraction_runs insert failed", drawingId, err);
  }

  const isPdf = drawing.file_type === "pdf";
  const imageMediaType = isPdf ? null : imageMediaTypeFromFileName(drawing.file_name);

  if (!isPdf && !imageMediaType) {
    await supabase
      .from("drawings")
      .update({ extraction_status: "failed" })
      .eq("id", drawingId);
    return NextResponse.json(
      {
        error:
          "This file type isn't supported for AI extraction. Upload a PDF, PNG, JPEG, GIF, or WEBP.",
      },
      { status: 422 },
    );
  }

  const { data: fileBlob, error: downloadError } = await supabase.storage
    .from("drawings")
    .download(drawing.file_path);

  if (downloadError || !fileBlob) {
    return NextResponse.json({ error: "Could not download the file" }, { status: 500 });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY is not configured on the server" },
      { status: 500 },
    );
  }

  const fileBuffer = Buffer.from(await fileBlob.arrayBuffer());
  const base64 = fileBuffer.toString("base64");
  const anthropic = new Anthropic({ apiKey });

  // Deterministic ground truth alongside the visual document - see
  // lib/pdfTextExtraction.ts for why this exists (a narrow vision
  // re-ask, tried and diagnosed 2026-08-14, does not reliably recover a
  // fact the model misread the first time; a real embedded text layer,
  // when the PDF has one, can). Best-effort and non-fatal: image
  // uploads have no text layer at all (isPdf false skips this
  // entirely), and a parse failure or a scanned/textless PDF both
  // resolve to null here, which just means proceeding vision-only -
  // exactly the behavior that existed before this existed.
  const pdfTextBlock = isPdf ? formatPdfTextForPrompt(await extractPdfPageTexts(fileBuffer)) : null;

  // Built once, reused for both the main extraction call and the
  // conditional follow-up call below - both need the same document/image
  // attached, just a different text prompt alongside it.
  const documentContentBlock = isPdf
    ? ({
        type: "document" as const,
        source: { type: "base64" as const, media_type: "application/pdf" as const, data: base64 },
      })
    : ({
        type: "image" as const,
        source: {
          type: "base64" as const,
          media_type: imageMediaType!,
          data: base64,
        },
      });

  let rawText: string;
  let stopReason: string | null;
  let outputTokens: number | undefined;
  try {
    // History of this max_tokens value, kept for context on why streaming
    // was the eventual fix rather than another number bump: 4096 -> 8192
    // (26-room set truncated, diagnosed 2026-08-12) -> 16000 (Kinsela
    // truncated again at room 22/25, diagnosed 2026-08-13) -> 20000 then
    // 21000 (Phase 3's sourceAuthority/revision fields pushed real need to
    // 19935 measured tokens, diagnosed 2026-08-14) - each bump chased the
    // schema's growth against a shrinking margin under the Anthropic SDK's
    // non-streaming hard ceiling (refuses `max_tokens` above 21333 per
    // `(60min * maxTokens) / 128000 <= 10min`, see
    // node_modules/@anthropic-ai/sdk/src/client.ts's
    // calculateNonstreamingTimeout - a client-side error before the
    // request is even sent). That ceiling is specific to non-streaming
    // requests; it does not apply here. Streaming was the SDK's own
    // suggested fix all along (flagged, not silently deferred, across
    // three prior diagnoses) - item 3 (uncertainty classification,
    // touching all 15 building_envelope fields) was the point where
    // deferring it further stopped being viable. 32000 is a generously
    // safe value well above the ~40%-headroom philosophy over the
    // ~20000-token real need measured so far - not the model's hard
    // output ceiling, just no longer worth tuning tightly now that
    // hitting it fails soft (a real max_tokens stop_reason, handled below
    // as before) rather than a client-side throw before the request is
    // even sent.
    const stream = anthropic.messages.stream({
      model: "claude-sonnet-4-6",
      max_tokens: 32000,
      messages: [
        {
          role: "user",
          content: [
            documentContentBlock,
            ...(pdfTextBlock ? [{ type: "text" as const, text: pdfTextBlock }] : []),
            { type: "text", text: buildExtractionPrompt(knownOrientation) },
          ],
        },
      ],
    });

    const message = await stream.finalMessage();
    const textBlock = message.content.find((block) => block.type === "text");
    rawText = textBlock && "text" in textBlock ? textBlock.text : "";
    stopReason = message.stop_reason;
    outputTokens = message.usage?.output_tokens;
  } catch (err) {
    await supabase
      .from("drawings")
      .update({ extraction_status: "failed" })
      .eq("id", drawingId);
    const message = err instanceof Error ? err.message : "Anthropic API request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }

  let extraction: DrawingExtraction;
  try {
    extraction = JSON.parse(stripJsonFences(rawText));
  } catch {
    // Persist what actually happened (this used to be discarded entirely,
    // making a real failure - a drawing hitting the max_tokens ceiling -
    // undiagnosable without manually reproducing the exact API call
    // outside the app). stop_reason distinguishes "ran out of output
    // budget mid-response" (max_tokens) from a genuinely malformed
    // response (any other stop_reason) - these need different fixes and
    // shouldn't share one generic message.
    const truncated = stopReason === "max_tokens";
    await supabase
      .from("drawings")
      .update({
        extraction_status: "failed",
        extraction_error: {
          stop_reason: stopReason,
          output_tokens: outputTokens ?? null,
          raw_response: rawText,
          diagnosed_at: new Date().toISOString(),
        },
      })
      .eq("id", drawingId);
    return NextResponse.json(
      {
        error: truncated
          ? "This drawing has too much content for the model to fully describe in one response - contact support, this needs a larger output limit or a smaller upload."
          : "The model did not return valid JSON",
      },
      { status: 502 },
    );
  }

  // Diagnosed 2026-08-16: the known-orientation case's wall_north/south/
  // east/west_len_ft are computed here, deterministically, from the
  // model's two remaining visual observations (ExtractedSheet.
  // frontAnchorPageEdge, ExtractedRoom.wall_page_horizontal/vertical_len_ft)
  // rather than trusted from the model's own compass output - see
  // computeCompassWallLengthsFromPageAxes's comment for why the rotation
  // math itself was moved out of the prompt entirely. Only runs when
  // orientation is actually known for this project; the no-orientation
  // branch's wall_front/rear/left/right_len_ft fields are untouched
  // either way (still resolved later, by a human, via
  // BuildingOrientationSection's existing transform).
  if (knownOrientation) {
    extraction = computeCompassWallLengthsFromPageAxes(extraction, knownOrientation);
  }

  // Diagnosed 2026-08-24 via a live extraction re-run: the model
  // reliably finds both of a rectangular room's page-axis dimensions
  // but doesn't reliably also multiply them into floor_area_sqft - see
  // deriveFloorAreaFromPageDimensions's own comment. Runs unconditionally
  // (unlike the compass transform above), since wall_page_horizontal/
  // vertical_len_ft are the model's raw page-relative reads, populated
  // independently of whether building orientation is known for this
  // project.
  extraction = deriveFloorAreaFromPageDimensions(extraction);

  // Section 2: most drawings don't show ductwork, so this fills a
  // construction-based default for any room the model left blank - see
  // applyDuctFallbackDefaults for why it's a uniform default rather than
  // branching per room by foundation type.
  extraction = applyDuctFallbackDefaults(extraction);
  // Phase 2 deterministic post-processing - each covers a case where
  // asking the model to get a judgment right in prose proved unreliable,
  // so code decides instead. Order doesn't matter between these three;
  // each only touches its own slice of the extraction (water_heaters,
  // rooms, window_schedule respectively) and none read a field another
  // one writes.
  extraction = flagWaterHeaterLoadRisk(extraction);
  extraction = flagRoomCeilingHeightConflicts(extraction);
  extraction = flagWindowScheduleForVerification(extraction);
  extraction = verifyEnvelopeConflictDisclaimers(extraction);
  extraction = flagCeilingInsulationRValueConflicts(extraction);
  // Takeoff-pipeline v2, Stage 7. Runs AFTER flagWindowScheduleForVerification
  // (see that function's own updated comment) so a real reconciliation
  // finding appends to window_schedule's existing blanket reason rather
  // than being overwritten by it.
  extraction = flagOpeningScheduleReconciliation(extraction);

  // Diagnosed 2026-08-14: two mechanical-transcription fixes
  // (room_label_text, ceiling_insulation_callout_text - see their
  // comments in lib/drawingExtraction.ts) still didn't reliably surface
  // certain facts across four real extraction runs, regardless of prompt
  // wording, all within one 15-step pass over the whole document. This
  // targeted follow-up only fires when the two detection functions below
  // find the SPECIFIC silent-gap pattern already diagnosed - never a
  // blanket re-ask - and sends a second, much smaller, single-purpose
  // prompt over the same document, asking only about the specific rooms/
  // sheets identified. A real second look with far less competing for
  // the model's attention than the first pass, not another reword of it.
  //
  // Best-effort: if this call fails or returns malformed JSON, the
  // extraction that already succeeded above is not discarded - the first
  // pass's own honest unresolved/reason flags already cover a human
  // reviewer either way, so a failed follow-up just means proceeding
  // without the extra data, not a failed extraction.
  const roomFollowUpTargets = roomsNeedingCeilingHeightFollowUp(extraction);
  const sheetFollowUpTargets = sheetsNeedingInsulationCalloutFollowUp(extraction);
  if (roomFollowUpTargets.length > 0 || sheetFollowUpTargets.length > 0) {
    try {
      const followUpMessage = await anthropic.messages.create({
        model: "claude-sonnet-4-6",
        // A handful of short strings, nowhere near the main call's
        // ceiling - see that call's own max_tokens comment for the SDK's
        // hard non-streaming limit this stays well under.
        max_tokens: 4000,
        messages: [
          {
            role: "user",
            content: [
              documentContentBlock,
              ...(pdfTextBlock ? [{ type: "text" as const, text: pdfTextBlock }] : []),
              { type: "text", text: buildFollowUpPrompt(roomFollowUpTargets, sheetFollowUpTargets) },
            ],
          },
        ],
      });
      const followUpTextBlock = followUpMessage.content.find((block) => block.type === "text");
      const followUpRawText = followUpTextBlock && "text" in followUpTextBlock ? followUpTextBlock.text : "";
      const followUpResponse: FollowUpResponse = JSON.parse(stripJsonFences(followUpRawText));
      extraction = mergeFollowUpResponse(extraction, followUpResponse);
      // Re-run both diff checks now that the merge may have filled in
      // previously-missing room_label_text / sheet callout text - both
      // are idempotency-guarded (see their own comments) so re-running
      // them on rooms/sheets the follow-up didn't touch is a no-op, not
      // a duplicated flag.
      extraction = flagRoomCeilingHeightConflicts(extraction);
      extraction = flagCeilingInsulationRValueConflicts(extraction);
    } catch {
      // Swallow deliberately - see comment above this block.
    }
  }

  // Shared between the drawings update and the history insert below so
  // both rows agree on exactly when this extraction completed, rather
  // than two independent now() calls a few milliseconds apart.
  const extractionCompletedAt = new Date().toISOString();

  // Takeoff-pipeline v2, Stages 1-2: sheet index + scale gate. Runs
  // BEFORE the drawings row is saved below, unlike the floor-plan
  // auto-detect and history-insert blocks further down - Stage 3-6
  // right after this one enriches `extraction.rooms` in place, so that
  // enrichment has to land before the one save that persists
  // `extracted_data`. A failure anywhere in Stages 1-2 is logged, not
  // surfaced - the drawing's own vision-extraction result (already
  // computed above) is never discarded over it, same best-effort
  // standard as every other block in this file.
  let stageOneTwoSummary: Awaited<ReturnType<typeof runSheetIndexAndScaleGate>> | null = null;
  try {
    stageOneTwoSummary = await runSheetIndexAndScaleGate({
      supabase,
      anthropic,
      drawingId,
      projectId: drawing.project_id,
      fileBuffer,
      isPdf,
      extraction,
      extractionRunId,
      extractedAt: extractionCompletedAt,
    });
  } catch (err) {
    console.error("runSheetIndexAndScaleGate failed", drawingId, err);
  }

  // Takeoff-pipeline v2, Stages 3-6: wall graph, room polygons, label
  // containment - for every floor-plan sheet Stage 2 just CONFIRMED a
  // real scale for (its own hard gate: "block stages 3-8 for that
  // sheet" otherwise) and that has real vector line content (no
  // geometric sanity check exists yet for a raster-only sheet's
  // estimated coordinates - see runSheetIndexAndScaleGate's own comment
  // on the same gap). Enriches extraction.rooms[] in place (matched by
  // normalized name, same correlation applyExtractedDataImpl already
  // uses everywhere else) rather than writing to the `rooms` table
  // directly - there usually isn't a `rooms` row yet at extraction time
  // (room creation happens later, when the pipeline's Rooms & Envelope
  // stage applies this same extracted_data) - and persists
  // wall_segments rows directly (not part of the extraction JSON).
  const stage36Notes: string[] = [];
  for (const fp of stageOneTwoSummary?.floorPlanSheets ?? []) {
    if (!fp.parsed || fp.agreedRatio == null) continue;
    try {
      const textRuns = findTextRuns(fp.parsed.segments);
      // One browser + one already-rendered page per sheet, reused for
      // every label candidate's crop - see openPdfPageCropRenderer's own
      // comment (lib/floorPlanRender.ts) for why a fresh browser launch
      // per crop is a real infrastructure ceiling at this call volume,
      // not just slower.
      const cropRenderer = await openPdfPageCropRenderer(fileBuffer, fp.pageIndex);
      type UnifiedGeomRoom = Pick<GeometryRoomResult, "name" | "netAreaSqft" | "grossAreaSqft" | "perimeterFt" | "polygonFt" | "confidence"> & {
        compoundLabelCount: number;
      };
      let unifiedRooms: UnifiedGeomRoom[] = [];
      let unresolvedNotes: string[] = [];
      let wallSegments: WallSegmentResult[] = [];
      try {
        const ocr = async (crop: { x0: number; y0: number; x1: number; y1: number }): Promise<string> => {
          const dataUri = await cropRenderer.renderCrop(crop);
          return ocrCropText(anthropic, dataUri);
        };

        // Primary: raster fill-tone geometry (see tryRasterRoomGeometry's
        // own comment). Falls back to the vector line-pair method ONLY
        // when the sheet has no solid wall-fill tone at all.
        const pxPerFt = 96 / 72 / fp.agreedRatio;
        let raster: Awaited<ReturnType<typeof tryRasterRoomGeometry>> = null;
        try {
          raster = await tryRasterRoomGeometry({
            fileBuffer,
            pageIndex: fp.pageIndex,
            pxPerFt,
            textRuns,
            ocr,
            wholeDocumentRoomNames: extraction.rooms.map((r) => r.name),
          });
        } catch (err) {
          console.error("tryRasterRoomGeometry failed", drawingId, fp.pageIndex, err);
        }

        if (raster) {
          unifiedRooms = raster.rooms.map((r) => ({
            name: r.name,
            netAreaSqft: r.netAreaSqft,
            grossAreaSqft: r.grossAreaSqft,
            perimeterFt: r.perimeterFt,
            polygonFt: r.polygonFt,
            confidence: r.confidence,
            compoundLabelCount: r.names.length,
          }));
          unresolvedNotes = raster.unresolvedNotes;
          // Known gap (see tryRasterRoomGeometry's own comment): the
          // raster path doesn't produce wall_segments rows yet.
        } else {
          const geometry = await runRoomGeometryStage({
            parsed: fp.parsed,
            textRuns,
            agreedRatioFeetPerPoint: fp.agreedRatio,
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
        await cropRenderer.close();
      }

      for (const geomRoom of unifiedRooms) {
        const key = normalizeRoomNameForMatch(geomRoom.name);
        const existingIndex = extraction.rooms.findIndex((r) => normalizeRoomNameForMatch(r.name) === key);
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
          polygon_source_sheet_id: fp.sheetId,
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
          stage36Notes.push(
            `room:${geomRoom.name} - came from a compound open-plan region with ${geomRoom.compoundLabelCount} labels (Stage 6: possible merge, confirm the split)`,
          );
        }
      }
      stage36Notes.push(...unresolvedNotes);

      if (wallSegments.length > 0) {
        const { error: wallInsertError } = await supabase.from("wall_segments").insert(
          wallSegments.map((w) => ({
            project_id: drawing.project_id,
            sheet_id: fp.sheetId,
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
            extracted_at: extractionCompletedAt,
          })),
        );
        if (wallInsertError) {
          console.error("wall_segments insert failed", drawingId, fp.pageIndex, wallInsertError.message);
        }
      }
    } catch (err) {
      console.error("room geometry stage failed", drawingId, fp.pageIndex, err);
    }
  }

  // Takeoff-pipeline v2, Stage 8 (heights/volume).
  extraction = computeRoomVolumes(extraction);

  // Takeoff-pipeline v2, Stage 7 (openings + schedule reconciliation):
  // persist opening_detections from the window/door schedule tables
  // (already transcribed above, plan_tag_count already reconciled by
  // flagOpeningScheduleReconciliation). This is schedule-sourced, not
  // real per-symbol geometric detection (no reliable window/door SYMBOL
  // detector exists yet, vector or raster - a real, flagged gap, not
  // silently treated as equivalent) - width_in/height_in come from
  // parseOpeningSizeToInches on the schedule's own "size" text.
  // opening_detections.sheet_id is NOT NULL, so every row is attributed
  // to the project's first floor-plan sheet this run touched (the
  // physical openings live there, even though the schedule TABLE itself
  // may be printed on a different sheet) - an approximation, flagged
  // here rather than silently presented as "the sheet this opening was
  // found on."
  const openingAttributionSheetId = stageOneTwoSummary?.floorPlanSheets[0]?.sheetId ?? null;
  if (openingAttributionSheetId) {
    const openingRows: Record<string, unknown>[] = [];
    for (const entry of extraction.window_schedule ?? []) {
      const size = parseOpeningSizeToInches(entry.size);
      openingRows.push({
        project_id: drawing.project_id,
        sheet_id: openingAttributionSheetId,
        type: "window",
        tag_text_exact: entry.mark,
        schedule_row_id: entry.mark,
        width_in: size?.widthIn ?? null,
        height_in: size?.heightIn ?? null,
        confidence: entry.unresolved ? 0.4 : 0.7,
        extraction_method: "vision",
        extraction_run_id: extractionRunId,
        extracted_at: extractionCompletedAt,
      });
    }
    for (const entry of extraction.door_schedule ?? []) {
      const size = parseOpeningSizeToInches(entry.size);
      openingRows.push({
        project_id: drawing.project_id,
        sheet_id: openingAttributionSheetId,
        type: "door",
        tag_text_exact: entry.mark,
        schedule_row_id: entry.mark,
        width_in: size?.widthIn ?? null,
        height_in: size?.heightIn ?? null,
        confidence: entry.unresolved ? 0.4 : 0.8,
        extraction_method: "vision",
        extraction_run_id: extractionRunId,
        extracted_at: extractionCompletedAt,
      });
    }
    if (openingRows.length > 0) {
      const { error: openingInsertError } = await supabase.from("opening_detections").insert(openingRows);
      if (openingInsertError) {
        console.error("opening_detections insert failed", drawingId, openingInsertError.message);
      }
    }
  }

  const unresolvedItems = [...collectUnresolvedItems(extraction, extractionConfidenceThreshold), ...stage36Notes];

  const { error: updateError } = await supabase
    .from("drawings")
    .update({
      extracted_data: extraction,
      unresolved_items: unresolvedItems,
      extraction_status: "completed",
      // A retry that succeeds after a previous failure should stop
      // showing that stale error - extraction_error is only ever written
      // on failure above, so it has to be explicitly cleared here.
      extraction_error: null,
      extraction_completed_at: extractionCompletedAt,
    })
    .eq("id", drawingId);

  if (updateError) {
    return NextResponse.json({ error: updateError.message }, { status: 500 });
  }

  // Auto-detect the floor-plan page when it's genuinely unambiguous across
  // the whole project (this drawing plus every other completed one) - see
  // detectUnambiguousFloorPlanPage's own comment. Never overrides an
  // existing human pick; best-effort only, same standard as the follow-up
  // call above - a failure here doesn't undo the extraction that already
  // succeeded.
  try {
    const { data: siblingRows } = await supabase
      .from("drawings")
      .select("id, extracted_data, floor_plan_page_number")
      .eq("project_id", drawing.project_id)
      .eq("extraction_status", "completed")
      .neq("id", drawingId)
      .returns<{ id: string; extracted_data: DrawingExtraction | null; floor_plan_page_number: number | null }[]>();
    const candidate = detectUnambiguousFloorPlanPage(
      { drawingId, extractedData: extraction },
      siblingRows ?? [],
    );
    if (candidate) {
      await supabase
        .from("drawings")
        .update({ floor_plan_page_number: candidate.pageNumber })
        .eq("id", candidate.drawingId);
    }
  } catch (err) {
    console.error("floor-plan auto-detect failed", drawingId, err);
  }

  // Phase 2 data-integrity requirement (see migration
  // 20260813172100_add_drawing_extraction_history.sql): the drawings row
  // above is overwritten wholesale on every re-extraction, so without
  // this a prior run's facts - and when they were captured - are gone
  // with nothing to compare a fresh run against. A second, separate
  // write from the one above, not a transaction (accepted tradeoff,
  // consistent with this codebase's current reliability bar) - a failure
  // here doesn't undo the successful extraction the user is waiting on,
  // it only means this one run is missing from the audit trail, so it's
  // logged rather than surfaced as a failed request.
  const { error: historyError } = await supabase.from("drawing_extraction_history").insert({
    drawing_id: drawingId,
    project_id: drawing.project_id,
    extracted_data: extraction,
    unresolved_items: unresolvedItems,
    extraction_completed_at: extractionCompletedAt,
  });
  if (historyError) {
    console.error("drawing_extraction_history insert failed", drawingId, historyError.message);
  }

  // Takeoff-pipeline v2 - finalize the extraction_runs row started
  // before Stages 1-6 above ran.
  if (extractionRunId) {
    const { error: runUpdateError } = await supabase
      .from("extraction_runs")
      .update({
        status: stageOneTwoSummary ? "completed" : "failed",
        finished_at: new Date().toISOString(),
        sheet_ids: stageOneTwoSummary?.sheetIds ?? [],
        summary: stageOneTwoSummary
          ? {
              floor_plan_count: stageOneTwoSummary.floorPlanCount,
              confirmed_scale_count: stageOneTwoSummary.confirmedScaleCount,
              unresolved_scale_count: stageOneTwoSummary.unresolvedScaleCount,
            }
          : null,
      })
      .eq("id", extractionRunId);
    if (runUpdateError) {
      console.error("extraction_runs update failed", drawingId, runUpdateError.message);
    }
  }

  return NextResponse.json({ extraction, unresolvedItems });
}
