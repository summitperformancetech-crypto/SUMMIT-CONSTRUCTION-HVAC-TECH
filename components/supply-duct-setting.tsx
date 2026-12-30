"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { DUCT_LOCATION_OPTIONS, DUCT_LOCATION_LABELS, type DuctLocation } from "@/lib/constants/ductLocations";
import {
  effectiveRoomDuct,
  projectDuctSetting,
  roomDuctOverrides,
  roomGetsDucts,
  type DuctRoomLike,
  type ProjectDuctSettingRow,
} from "@/lib/ductSystem";
import type { DrawingRow } from "@/lib/drawingExtraction";
import type { FieldResolution } from "@/lib/fieldResolutions";

/** Rooms & Envelope (stage 7): the one project-level duct question.
 *  Every conditioned room inherits the answer unless it has its own
 *  override in the room's Edit form. */
export function SupplyDuctSetting({
  projectId,
  initial,
  rooms,
  drawings,
  resolutions,
  onSaved,
}: {
  projectId: string;
  initial: ProjectDuctSettingRow;
  rooms: DuctRoomLike[];
  drawings: Pick<DrawingRow, "id" | "extraction_status" | "extracted_data">[];
  resolutions: FieldResolution[];
  onSaved: (saved: ProjectDuctSettingRow) => void;
}) {
  const current = projectDuctSetting(initial);
  const [location, setLocation] = useState<DuctLocation>(current.location);
  const [rValue, setRValue] = useState<string>(String(current.rValue));
  const [confirmedAt, setConfirmedAt] = useState<string | null>(current.confirmed ? current.confirmedAt : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const savedLocation = current.location;
  const savedR = current.rValue;
  const dirty = location !== savedLocation || Number(rValue) !== savedR;
  const confirmed = confirmedAt != null && !dirty;

  const overrides = roomDuctOverrides(rooms, drawings, resolutions);
  const ductRooms = rooms.filter((r) => roomGetsDucts(r));
  const overrideRooms = ductRooms.filter((r) => overrides.has(r.id));

  async function confirm() {
    const r = Number(rValue);
    if (rValue.trim() === "" || !Number.isFinite(r) || r < 0) {
      setError("Enter the duct insulation R-value (0 or more).");
      return;
    }
    setSaving(true);
    setError(null);
    const now = new Date().toISOString();
    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("projects")
      .update({
        supply_duct_location: location,
        supply_duct_insulation_r_value: r,
        supply_duct_confirmed_at: now,
      })
      .eq("id", projectId);
    setSaving(false);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setConfirmedAt(now);
    onSaved({
      supply_duct_location: location,
      supply_duct_insulation_r_value: r,
      supply_duct_confirmed_at: now,
      attic_construction_type: initial.attic_construction_type ?? null,
    });
  }

  return (
    <section className="rounded-lg border border-brand-gold bg-brand-bg p-6">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-brand-gold">Where do the supply ducts run?</h2>
        {confirmed ? (
          <span className="rounded-full border border-brand-success/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-brand-success">
            Confirmed
          </span>
        ) : (
          <span className="rounded-full border border-brand-gold-base bg-brand-gold-base/25 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-brand-gold-hover">
            Needs confirmation
          </span>
        )}
      </div>
      <p className="mb-4 text-xs text-brand-grey-text">
        One answer for the whole project. Every conditioned room uses it for Manual J duct gains and
        losses and for Manual D, unless you give that room its own duct location in Edit. The drawings
        don&apos;t show ductwork, so this is pre-filled from the attic type
        {initial.attic_construction_type ? ` (${initial.attic_construction_type.replace(/_/g, " ")})` : ""}.
        Check it and press Confirm.
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <label className="block text-sm">
          <span className="mb-1 block text-brand-silver">Supply duct location</span>
          <select
            value={location}
            onChange={(e) => setLocation(e.target.value as DuctLocation)}
            className="w-full rounded-md border border-brand-gold/50 bg-zinc-900 px-3 py-2 text-sm text-brand-silver-highlight"
          >
            {DUCT_LOCATION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-brand-silver">Duct insulation (R)</span>
          <input
            type="number"
            min={0}
            step="0.1"
            value={rValue}
            onChange={(e) => setRValue(e.target.value)}
            className="w-full rounded-md border border-brand-gold/50 bg-zinc-900 px-3 py-2 text-sm text-brand-silver-highlight"
          />
        </label>
        <div className="flex items-end">
          <button
            type="button"
            onClick={confirm}
            disabled={saving || confirmed}
            className="rounded-md bg-brand-gold px-4 py-2 text-sm font-semibold text-black transition hover:bg-brand-gold-hover disabled:opacity-50"
          >
            {saving ? "Saving…" : confirmed ? "Confirmed" : "Confirm"}
          </button>
        </div>
      </div>
      {error && (
        <p className="mt-3 text-sm text-red-400" role="alert">
          {error}
        </p>
      )}
      {ductRooms.length > 0 && (
        <p className="mt-3 text-xs text-brand-grey-text">
          {ductRooms.length - overrideRooms.length} of {ductRooms.length} conditioned room
          {ductRooms.length === 1 ? "" : "s"} use {DUCT_LOCATION_LABELS[savedLocation]}, R-{savedR}
          {overrideRooms.length > 0 && (
            <>
              {" · "}
              {overrideRooms.length} room{overrideRooms.length === 1 ? " has" : "s have"} their own duct
              setting:{" "}
              {overrideRooms
                .map((room) => {
                  const e = effectiveRoomDuct(room, current, overrides);
                  return `${room.name} (${e.duct_location ?? "—"}, R-${e.duct_insulation_r_value ?? "—"})`;
                })
                .join(", ")}
            </>
          )}
          . Garages, porches, attics and stairs get no ducts.
        </p>
      )}
    </section>
  );
}
