import { createClient } from "@/lib/supabase/client";
import { FIELD_RESOLUTION_COLUMNS, type FieldResolution } from "@/lib/fieldResolutions";

export type DrawingAnswer = {
  fieldName: string;
  /** what the AI read, for the audit trail. */
  aiValue: string | null;
  finalValue: string;
  /** null means the AI's own value was kept. */
  reason: string | null;
};

/** Saves what a person decided about a drawing, in the append-only
 *  field_resolutions table. All answers are saved together or not at all. */
export async function saveDrawingAnswers(projectId: string, drawingId: string, answers: DrawingAnswer[]): Promise<FieldResolution[]> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("You must be signed in.");
  const { data, error } = await supabase
    .from("field_resolutions")
    .insert(
      answers.map((a) => ({
        project_id: projectId,
        table_name: "drawings",
        record_id: drawingId,
        field_name: a.fieldName,
        ai_extracted_value: a.aiValue,
        final_value: a.finalValue,
        // "accepted" in this table means the AI's own value was kept
        resolution_type: a.reason == null ? "accepted" : "overridden",
        override_reason: a.reason,
        resolved_by: user.id,
      })),
    )
    .select(FIELD_RESOLUTION_COLUMNS)
    .returns<FieldResolution[]>();
  if (error || !data) throw new Error(error?.message ?? "Failed to save.");
  return data;
}
