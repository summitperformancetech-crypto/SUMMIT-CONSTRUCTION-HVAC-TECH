import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@/lib/supabase/server";
import { parsePageSegments } from "@/lib/pdfRoomGeometry";
import { measureFloorPlanSheet, buildMinimalRoomFromGeometry } from "@/lib/sheetMeasurement";
import { measuredSheetsFromExtraction, settleMeasuredTakeoff } from "@/lib/sheetTakeoff";
import type { MeasuredSheet } from "@/lib/roomArea";
import {
  latestScaleDecisions,
  scaleDecisionFieldName,
  scaleOptions,
  isMixedScaleSheet,
  validateScaleDecision,
  SCALE_DECISION_TABLE,
  type ScaleDecisionInput,
  type SheetScaleEvidence,
  type SheetScaleView,
} from "@/lib/scaleDecision";
import { FIELD_RESOLUTION_COLUMNS, type FieldResolution } from "@/lib/fieldResolutions";
import type { DrawingExtraction } from "@/lib/drawingExtraction";

// The screen behind components/sheet-scale-review.tsx: list every
// floor-plan sheet of one drawing with its scale-gate result (GET), and
// record a person's decision on a blocked sheet, then re-measure only
// that sheet at the confirmed scale (POST). Everything runs through the
// caller's own session, so the existing project RLS policies apply.

// Re-measuring one sheet OCRs its room labels - well under a full
// extraction, but still minutes on a dense sheet.
export const maxDuration = 300;

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

type CalibrationRow = {
  id: string;
  sheet_id: string;
  stated_scale_text: string | null;
  stated_ratio: number | null;
  scale_bar_ratio: number | null;
  dimension_check_ratio: number | null;
  dimension_check_source_bbox: Record<string, unknown> | null;
  agreed_ratio: number | null;
  status: "confirmed" | "unresolved";
  confirmed_by: string | null;
  confirmed_at: string | null;
};

type SheetRow = {
  id: string;
  page_index: number;
  sheet_number: string | null;
  sheet_title: string | null;
  created_at: string;
};

function num(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function evidenceFromCalibration(c: CalibrationRow): SheetScaleEvidence {
  const detail = (c.dimension_check_source_bbox ?? {}) as {
    totalCandidates?: number;
    readCandidates?: number;
    agreeingCandidates?: number;
    viewportCheck?: { scaleNotations?: string[] | null; secondaryDimensionRatios?: number[] };
    gateBlockers?: string[];
    overriddenBlockers?: string[];
  };
  return {
    statedScaleText: c.stated_scale_text,
    statedRatio: num(c.stated_ratio),
    scaleBarRatio: num(c.scale_bar_ratio),
    dimensionCheckRatio: num(c.dimension_check_ratio),
    dimensionCheck:
      detail.totalCandidates != null
        ? { totalCandidates: detail.totalCandidates, readCandidates: detail.readCandidates, agreeingCandidates: detail.agreeingCandidates }
        : null,
    scaleNotations: detail.viewportCheck?.scaleNotations ?? null,
    secondaryDimensionRatios: (detail.viewportCheck?.secondaryDimensionRatios ?? []).map(Number).filter(Number.isFinite),
    // A sheet a person already settled shows what the methods blocked on.
    gateBlockers: detail.gateBlockers?.length ? detail.gateBlockers : (detail.overriddenBlockers ?? []),
  };
}

async function loadSheetViews(supabase: SupabaseClient, drawingId: string): Promise<SheetScaleView[]> {
  // One drawing_sheets row per page (unique file_id + page_index), which
  // each extraction run refreshes. Newest-first stays as a safeguard.
  const { data: sheets } = await supabase
    .from("drawing_sheets")
    .select("id, page_index, sheet_number, sheet_title, created_at")
    .eq("file_id", drawingId)
    .eq("classification", "floor_plan")
    .order("created_at", { ascending: false })
    .returns<SheetRow[]>();
  const current = new Map<number, SheetRow>();
  for (const s of sheets ?? []) if (!current.has(s.page_index)) current.set(s.page_index, s);
  if (current.size === 0) return [];

  const sheetIds = [...current.values()].map((s) => s.id);
  const [{ data: calibrations }, { data: resolutions }] = await Promise.all([
    supabase
      .from("sheet_scale_calibrations")
      .select(
        "id, sheet_id, stated_scale_text, stated_ratio, scale_bar_ratio, dimension_check_ratio, dimension_check_source_bbox, agreed_ratio, status, confirmed_by, confirmed_at",
      )
      .in("sheet_id", sheetIds)
      .returns<CalibrationRow[]>(),
    supabase
      .from("field_resolutions")
      .select(FIELD_RESOLUTION_COLUMNS)
      .eq("table_name", SCALE_DECISION_TABLE)
      .eq("record_id", drawingId)
      .like("field_name", "scale:page[%")
      .returns<FieldResolution[]>(),
  ]);
  const decisions = latestScaleDecisions(resolutions ?? [], drawingId);
  const deciderIds = [...new Set([...decisions.values()].map((d) => d.decidedBy))];
  const names = new Map<string, string>();
  if (deciderIds.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("id, full_name, email")
      .in("id", deciderIds)
      .returns<{ id: string; full_name: string | null; email: string | null }[]>();
    for (const p of profiles ?? []) names.set(p.id, p.full_name || p.email || "");
  }

  const views: SheetScaleView[] = [];
  for (const sheet of [...current.values()].sort((a, b) => a.page_index - b.page_index)) {
    const c = (calibrations ?? []).find((row) => row.sheet_id === sheet.id);
    if (!c) continue;
    const evidence = evidenceFromCalibration(c);
    const d = decisions.get(sheet.page_index);
    // A decision made after this calibration row was written is current
    // even though the row predates it (the POST updates the row too).
    const decidedByPerson = d != null;
    views.push({
      sheetId: sheet.id,
      calibrationId: c.id,
      pageIndex: sheet.page_index,
      sheetNumber: sheet.sheet_number,
      sheetTitle: sheet.sheet_title,
      status: d ? (d.kind === "confirmed" ? "confirmed" : "unresolved") : c.status,
      decidedBy: decidedByPerson ? "person" : "methods",
      agreedRatio: d?.kind === "confirmed" ? d.ratio : d ? null : num(c.agreed_ratio),
      evidence,
      mixedScale: isMixedScaleSheet(evidence),
      options: scaleOptions(evidence),
      decision: d
        ? {
            kind: d.kind,
            scaleText: d.kind === "confirmed" ? d.scaleText : null,
            reason: d.reason,
            decidedAt: d.decidedAt,
            decidedByName: names.get(d.decidedBy) || null,
          }
        : null,
    });
  }
  return views;
}

async function requireUser(supabase: SupabaseClient) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: drawingId } = await params;
  const supabase = await createClient();
  if (!(await requireUser(supabase))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: drawing } = await supabase.from("drawings").select("id").eq("id", drawingId).maybeSingle();
  if (!drawing) return NextResponse.json({ error: "Drawing not found" }, { status: 404 });
  return NextResponse.json({ sheets: await loadSheetViews(supabase, drawingId) });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: drawingId } = await params;
  let body: { pageIndex?: number } & Partial<{ action: string; scaleText: string; reason: string; otherScalesAreDetailsOnly: boolean }>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const pageIndex = Number(body.pageIndex);
  if (!Number.isInteger(pageIndex) || pageIndex < 1) return NextResponse.json({ error: "pageIndex is required" }, { status: 400 });
  if (body.action !== "confirm" && body.action !== "do_not_measure") {
    return NextResponse.json({ error: "action must be confirm or do_not_measure" }, { status: 400 });
  }
  const input: ScaleDecisionInput =
    body.action === "confirm"
      ? { action: "confirm", scaleText: String(body.scaleText ?? ""), reason: String(body.reason ?? ""), otherScalesAreDetailsOnly: body.otherScalesAreDetailsOnly === true }
      : { action: "do_not_measure", reason: String(body.reason ?? "") };

  const supabase = await createClient();
  const user = await requireUser(supabase);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: drawing } = await supabase
    .from("drawings")
    .select("id, project_id, file_path, file_type, extracted_data, unresolved_items")
    .eq("id", drawingId)
    .maybeSingle<{
      id: string;
      project_id: string;
      file_path: string;
      file_type: "pdf" | "image";
      extracted_data: DrawingExtraction | null;
      unresolved_items: string[] | null;
    }>();
  if (!drawing) return NextResponse.json({ error: "Drawing not found" }, { status: 404 });

  const views = await loadSheetViews(supabase, drawingId);
  const view = views.find((v) => v.pageIndex === pageIndex);
  if (!view) return NextResponse.json({ error: `Page ${pageIndex} is not a floor-plan sheet with a scale check.` }, { status: 404 });

  const validated = validateScaleDecision(input, view.evidence);
  if (!validated.ok) return NextResponse.json({ error: validated.errors.join(" "), errors: validated.errors }, { status: 422 });

  // 1. The decision itself: append-only, attributed, reason required.
  const { error: decisionError } = await supabase.from("field_resolutions").insert({
    project_id: drawing.project_id,
    table_name: SCALE_DECISION_TABLE,
    record_id: drawingId,
    field_name: scaleDecisionFieldName(pageIndex),
    ai_extracted_value: JSON.stringify({
      status: view.status,
      statedScaleText: view.evidence.statedScaleText,
      blockers: view.evidence.gateBlockers,
    }),
    final_value: validated.finalValue,
    resolution_type: "overridden",
    override_reason: validated.reason,
    resolved_by: user.id,
  });
  if (decisionError) return NextResponse.json({ error: decisionError.message }, { status: 500 });

  // 2. Bring the current calibration row in line with the decision.
  const confirmed = validated.ratio != null;
  const { error: calibrationError } = await supabase
    .from("sheet_scale_calibrations")
    .update({
      status: confirmed ? "confirmed" : "unresolved",
      agreed_ratio: validated.ratio,
      confirmed_by: confirmed ? user.id : null,
      confirmed_at: confirmed ? new Date().toISOString() : null,
    })
    .eq("id", view.calibrationId);
  if (calibrationError) console.error("sheet_scale_calibrations update failed", drawingId, pageIndex, calibrationError.message);

  // 3. Re-measure only this sheet at the confirmed scale.
  let measured: { roomsBefore: number; roomsAfter: number; measuredRooms: number; notes: string[] } | null = null;
  let measureError: string | null = null;
  if (confirmed && validated.ratio != null) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      measureError = "Scale saved, but rooms were not re-measured: ANTHROPIC_API_KEY is not configured on the server.";
    } else if (drawing.file_type !== "pdf" || !drawing.extracted_data) {
      measureError = "Scale saved. This drawing has no vector PDF page to measure, so rooms were not re-measured.";
    } else {
      try {
        const { data: blob, error: downloadError } = await supabase.storage.from("drawings").download(drawing.file_path);
        if (downloadError || !blob) throw new Error("Could not download the drawing file.");
        const fileBuffer = Buffer.from(await blob.arrayBuffer());
        const parsed = await parsePageSegments(fileBuffer, pageIndex);
        let extraction = drawing.extracted_data;
        const roomsBefore = extraction.rooms.length;
        const measuredAt = new Date().toISOString();
        const aiRooms = extraction.rooms.map((room) => ({ ...room }));
        const measuredSheets: MeasuredSheet[] = measuredSheetsFromExtraction(extraction, view.sheetId);
        const notes = await measureFloorPlanSheet({
          supabase,
          anthropic: new Anthropic({ apiKey }),
          drawingId,
          projectId: drawing.project_id,
          fileBuffer,
          sheet: { sheetId: view.sheetId, pageIndex, parsed, agreedRatio: validated.ratio },
          extraction,
          extractionRunId: null,
          extractedAt: measuredAt,
          measuredOut: measuredSheets,
        });
        extraction = settleMeasuredTakeoff({
          extraction,
          aiRooms,
          measuredSheets,
          frontFaces: null,
          floorPlanCount: 1,
          notMeasuredReason: notes[0] ?? "the plan could not be measured",
          buildRoom: (name, fields) =>
            buildMinimalRoomFromGeometry(
              { name, netAreaSqft: fields.net_area_sqft ?? 0 },
              {
                polygon: fields.polygon ?? null,
                net_area_sqft: fields.net_area_sqft ?? null,
                gross_area_sqft: fields.gross_area_sqft ?? null,
                perimeter_ft: fields.perimeter_ft ?? null,
                label_text_exact: fields.label_text_exact ?? name,
                polygon_confidence: fields.polygon_confidence ?? null,
                polygon_source_sheet_id: fields.polygon_source_sheet_id ?? view.sheetId,
              },
            ),
          pageBySheetId: new Map([[view.sheetId, pageIndex]]),
        });
        const measuredRooms = extraction.rooms.filter((r) => r.polygon_source_sheet_id === view.sheetId).length;
        // Set: confirming the same sheet twice must not list its notes twice.
        const unresolvedItems = [...new Set([...(drawing.unresolved_items ?? []), ...notes])];
        const { error: saveError } = await supabase
          .from("drawings")
          .update({ extracted_data: extraction, unresolved_items: unresolvedItems })
          .eq("id", drawingId);
        if (saveError) throw new Error(saveError.message);
        await supabase.from("drawing_extraction_history").insert({
          drawing_id: drawingId,
          project_id: drawing.project_id,
          extracted_data: extraction,
          unresolved_items: unresolvedItems,
          extraction_completed_at: measuredAt,
        });
        measured = { roomsBefore, roomsAfter: extraction.rooms.length, measuredRooms, notes };
      } catch (err) {
        measureError = `Scale saved, but re-measuring failed: ${err instanceof Error ? err.message : "unknown error"}`;
      }
    }
  }

  const { data: updatedDrawing } = await supabase.from("drawings").select("extracted_data").eq("id", drawingId).maybeSingle();
  return NextResponse.json({
    sheets: await loadSheetViews(supabase, drawingId),
    measured,
    measureError,
    extractedData: updatedDrawing?.extracted_data ?? null,
  });
}
