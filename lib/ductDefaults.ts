import type { SupabaseClient } from "@supabase/supabase-js";
import type { DrawingRow } from "./drawingExtraction";
import {
  FIELD_RESOLUTION_COLUMNS,
  buildFieldResolutionInsert,
  pendingDuctDefaults,
  resolutionKey,
  type FieldResolution,
  type PendingDuctDefault,
} from "./fieldResolutions";

// Called only when the user presses "Accept all duct defaults".
export async function saveAllDuctDefaults(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any>,
  projectId: string,
  displayed: PendingDuctDefault[],
): Promise<{ saved: FieldResolution[]; existing: FieldResolution[] }> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("You must be signed in.");
  if (displayed.length === 0) return { saved: [], existing: [] };

  // Re-read the audit trail so a decision saved elsewhere is never
  // superseded by this bulk acceptance.
  const existing: FieldResolution[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("field_resolutions")
      .select(FIELD_RESOLUTION_COLUMNS)
      .eq("project_id", projectId)
      .order("id")
      .range(from, from + pageSize - 1)
      .returns<FieldResolution[]>();
    if (error || !data) throw new Error(error?.message ?? "Could not check existing field resolutions.");
    existing.push(...data);
    if (data.length < pageSize) break;
  }

  const { data: drawings, error: drawingError } = await supabase
    .from("drawings")
    .select("id, extraction_status, extracted_data")
    .eq("project_id", projectId)
    .returns<Pick<DrawingRow, "id" | "extraction_status" | "extracted_data">[]>();
  if (drawingError || !drawings) {
    throw new Error(drawingError?.message ?? "Could not check the current drawings.");
  }

  const keyOf = (d: PendingDuctDefault) => resolutionKey("drawings", d.drawingId, d.fieldName);
  const current = new Map(pendingDuctDefaults(drawings, []).map((d) => [keyOf(d), d]));
  const alreadyResolved = new Set(
    existing.map((r) => resolutionKey(r.table_name, r.record_id, r.field_name)),
  );
  const toSave: PendingDuctDefault[] = [];
  for (const item of displayed) {
    const key = keyOf(item);
    if (alreadyResolved.has(key)) continue;
    const now = current.get(key);
    if (!now || now.value !== item.value) {
      throw new Error("The drawing data changed. Reload the page and review the duct defaults again.");
    }
    toSave.push(item);
  }
  if (toSave.length === 0) return { saved: [], existing };

  const rows = toSave.map((item) =>
    buildFieldResolutionInsert({
      projectId,
      tableName: "drawings",
      recordId: item.drawingId,
      fieldName: item.fieldName,
      aiExtractedValue: item.value,
      finalValue: item.value,
      type: "accepted",
      overrideReason: "",
      userId: user.id,
    }),
  );
  // One insert: all rows are saved together or none are.
  const { data, error } = await supabase
    .from("field_resolutions")
    .insert(rows)
    .select(FIELD_RESOLUTION_COLUMNS)
    .returns<FieldResolution[]>();
  if (error || !data) throw new Error(error?.message ?? "Failed to save.");
  return { saved: data, existing };
}
