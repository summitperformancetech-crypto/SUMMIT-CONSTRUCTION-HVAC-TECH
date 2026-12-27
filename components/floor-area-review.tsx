"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { FIELD_RESOLUTION_COLUMNS, type FieldResolution } from "@/lib/fieldResolutions";
import type { FloorAreaCheck, FloorAreaDecision } from "@/lib/roomArea";

const sf = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })} sf`;

/** Shows one room's floor area and where it came from. When the plan could
 *  not settle it, asks a person to pick a number (rules: lib/roomArea.ts). */
export function FloorAreaReview({
  projectId,
  drawingId,
  fieldName,
  roomName,
  check,
  decision,
  needed,
  onResolved,
}: {
  projectId: string;
  drawingId: string;
  fieldName: string;
  roomName: string;
  check: FloorAreaCheck;
  decision: FloorAreaDecision;
  /** false when another drawing already settled this room. */
  needed: boolean;
  onResolved: (resolution: FieldResolution) => void;
}) {
  const [typed, setTyped] = useState("");
  const [changing, setChanging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(sqft: number, reason: string | null) {
    setError(null);
    setSaving(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("You must be signed in.");
      const { data, error: insertError } = await supabase
        .from("field_resolutions")
        .insert({
          project_id: projectId,
          table_name: "drawings",
          record_id: drawingId,
          field_name: fieldName,
          ai_extracted_value: check.ai_sqft != null ? String(check.ai_sqft) : null,
          final_value: String(sqft),
          // "accepted" in this table means the AI's own value was kept
          resolution_type: reason == null ? "accepted" : "overridden",
          override_reason: reason,
          resolved_by: user.id,
        })
        .select(FIELD_RESOLUTION_COLUMNS)
        .single<FieldResolution>();
      if (insertError || !data) throw new Error(insertError?.message ?? "Failed to save.");
      setChanging(false);
      setTyped("");
      onResolved(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }

  if (check.status === "measured") {
    return (
      <p className="text-xs text-brand-grey-text">
        Floor area: {sf(check.measured_sqft!)} <span className="text-brand-success">· measured from plan</span>
        {check.ai_sqft != null && Math.abs(check.ai_sqft / check.measured_sqft! - 1) > 0.05 && ` · AI read ${sf(check.ai_sqft)}`}
      </p>
    );
  }

  if (!decision.pending && !changing) {
    return (
      <p className="text-xs text-brand-grey-text">
        Floor area: {sf(decision.sqft!)}{" "}
        <span className="text-brand-success">
          · {decision.source === "measured" ? "measured from plan, confirmed" : "chosen by hand"}
        </span>{" "}
        <button type="button" onClick={() => setChanging(true)} className="underline decoration-dotted hover:text-brand-gold-hover">
          Change
        </button>
      </p>
    );
  }

  if (decision.pending && !needed) {
    return <p className="text-xs text-brand-grey-text">Floor area: already set from another drawing.</p>;
  }

  const value = Number(typed);
  const valid = typed.trim() !== "" && value > 0;
  const button =
    "rounded-md border border-brand-gold/60 px-3 py-1.5 text-xs text-brand-silver-highlight transition hover:border-brand-gold-hover disabled:opacity-40";
  return (
    <div className="w-full space-y-2">
      <p className="text-xs text-brand-gold">Floor area needs your answer: {check.reason}.</p>
      {check.measured_sqft == null && check.ai_sqft != null && (
        <p className="text-xs text-brand-grey-text">
          The AI read {sf(check.ai_sqft)}, but nothing on the plan confirms it. Measure the room and enter its size.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {check.measured_sqft != null && (
          <button
            type="button"
            disabled={saving}
            className={button}
            onClick={() => save(check.measured_sqft!, `Measured from the plan's walls. Flagged because ${check.reason}.`)}
          >
            Use measured: {sf(check.measured_sqft)}
          </button>
        )}
        {check.measured_sqft != null && check.ai_sqft != null && (
          <button type="button" disabled={saving} className={button} onClick={() => save(check.ai_sqft!, null)}>
            Use AI reading: {sf(check.ai_sqft)}
          </button>
        )}
        <input
          type="number"
          min={0}
          step="any"
          inputMode="decimal"
          aria-label={`${roomName} floor area in square feet`}
          placeholder="Enter sf"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="w-24 rounded-md border border-zinc-700 bg-brand-bg px-2 py-1.5 text-xs text-brand-silver-highlight outline-none focus:border-brand-gold"
        />
        <button type="button" disabled={saving || !valid} className={button} onClick={() => save(value, "Entered by hand")}>
          Save size
        </button>
        {changing && (
          <button type="button" onClick={() => setChanging(false)} className="text-xs text-brand-grey-text underline decoration-dotted">
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
