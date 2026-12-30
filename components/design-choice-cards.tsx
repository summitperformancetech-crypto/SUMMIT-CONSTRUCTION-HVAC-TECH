"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  EQUIPMENT_LOCATION_OPTIONS,
  equipmentLocation,
  manualDDesign,
  type DesignChoiceDrawingLike,
  type EquipmentLocationRow,
  type ManualDDesignRow,
  drawingDesignHints,
} from "@/lib/designChoices";

const inputClass =
  "w-full rounded-md border border-brand-gold/50 bg-zinc-900 px-3 py-2 text-sm text-brand-silver-highlight";

function StatusPill({ confirmed }: { confirmed: boolean }) {
  return confirmed ? (
    <span className="rounded-full border border-brand-success/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-brand-success">
      Confirmed
    </span>
  ) : (
    <span className="rounded-full border border-brand-gold-base bg-brand-gold-base/25 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-brand-gold-hover">
      Needs confirmation
    </span>
  );
}

/** Manual D (stage 11): duct insulation spec and minimum duct diameter. */
export function ManualDDesignCard({
  projectId,
  initial,
  drawings,
  onSaved,
}: {
  projectId: string;
  initial: ManualDDesignRow;
  drawings: DesignChoiceDrawingLike[];
  onSaved: (saved: ManualDDesignRow) => void;
}) {
  const hints = drawingDesignHints(drawings);
  const current = manualDDesign(initial, hints);
  const [spec, setSpec] = useState(current.ductInsulationSpec);
  const [minDia, setMinDia] = useState(current.ductMinimumDiameterIn != null ? String(current.ductMinimumDiameterIn) : "");
  const [savedRow, setSavedRow] = useState<ManualDDesignRow>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saved = manualDDesign(savedRow, hints);
  const savedMinStr = saved.ductMinimumDiameterIn != null ? String(saved.ductMinimumDiameterIn) : "";
  const dirty = spec !== saved.ductInsulationSpec || minDia !== savedMinStr;
  const confirmed = saved.confirmed && !dirty;

  async function confirm() {
    if (spec.trim() === "") {
      setError("Enter the duct insulation spec.");
      return;
    }
    let min: number | null = null;
    if (minDia.trim() !== "") {
      min = Number(minDia);
      if (!Number.isFinite(min) || min <= 0) {
        setError("Minimum duct diameter must be a number of inches above 0, or blank for no minimum.");
        return;
      }
    }
    setSaving(true);
    setError(null);
    const now = new Date().toISOString();
    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("projects")
      .update({
        duct_insulation_spec: spec.trim(),
        duct_minimum_diameter_in: min,
        manual_d_design_confirmed_at: now,
      })
      .eq("id", projectId);
    setSaving(false);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    const next: ManualDDesignRow = {
      ...savedRow,
      duct_insulation_spec: spec.trim(),
      duct_minimum_diameter_in: min,
      manual_d_design_confirmed_at: now,
    };
    setSavedRow(next);
    setSpec(spec.trim());
    onSaved(next);
  }

  const specNote =
    saved.specSource === "drawing"
      ? "pre-filled from a note on the drawings"
      : saved.specSource === "supply_duct_setting"
        ? "pre-filled from the supply duct insulation confirmed in Rooms & Envelope"
        : "saved";

  return (
    <section className="rounded-lg border border-brand-gold bg-brand-bg p-6">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-brand-gold">Duct insulation spec and minimum duct size</h2>
        <StatusPill confirmed={confirmed} />
      </div>
      <p className="mb-4 text-xs text-brand-grey-text">
        Design choices for Manual D. The drawings don&apos;t give these, so the insulation spec is {specNote}.
        Leave the minimum diameter blank if there is no project minimum. A confirmed minimum raises any
        smaller duct to that size. Check both and press Confirm.
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <label className="block text-sm">
          <span className="mb-1 block text-brand-silver">Duct insulation spec</span>
          <input type="text" value={spec} onChange={(e) => setSpec(e.target.value)} className={inputClass} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-brand-silver">Minimum duct diameter (in)</span>
          <input
            type="number"
            min={0}
            step="0.5"
            placeholder="No minimum"
            value={minDia}
            onChange={(e) => setMinDia(e.target.value)}
            className={inputClass}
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
    </section>
  );
}

/** Equipment / Manual S (stage 12): where the HVAC equipment is located. */
export function EquipmentLocationCard({
  projectId,
  initial,
  drawings,
  onSaved,
}: {
  projectId: string;
  initial: EquipmentLocationRow;
  drawings: DesignChoiceDrawingLike[];
  onSaved: (saved: EquipmentLocationRow) => void;
}) {
  const hints = drawingDesignHints(drawings);
  const current = equipmentLocation(initial, hints);
  const [location, setLocation] = useState(current.location);
  const [savedRow, setSavedRow] = useState<EquipmentLocationRow>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saved = equipmentLocation(savedRow, hints);
  const confirmed = saved.confirmed && location === saved.location;
  const options: string[] = [...EQUIPMENT_LOCATION_OPTIONS];
  if (!options.includes(location)) options.unshift(location);

  async function confirm() {
    if (location.trim() === "") {
      setError("Choose the equipment location.");
      return;
    }
    setSaving(true);
    setError(null);
    const now = new Date().toISOString();
    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("projects")
      .update({ hvac_equipment_location: location.trim(), hvac_equipment_location_confirmed_at: now })
      .eq("id", projectId);
    setSaving(false);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    const next: EquipmentLocationRow = {
      ...savedRow,
      hvac_equipment_location: location.trim(),
      hvac_equipment_location_confirmed_at: now,
    };
    setSavedRow(next);
    onSaved(next);
  }

  return (
    <section className="rounded-lg border border-brand-gold bg-brand-bg p-6">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-brand-gold">Where is the HVAC equipment located?</h2>
        <StatusPill confirmed={confirmed} />
      </div>
      <p className="mb-4 text-xs text-brand-grey-text">
        A design choice for equipment selection (Manual S).{" "}
        {saved.source === "drawing"
          ? "Pre-filled from a note on the drawings."
          : saved.source === "saved"
            ? ""
            : `Pre-filled from the attic type${initial.attic_construction_type ? ` (${initial.attic_construction_type.replace(/_/g, " ")})` : ""}: attic.`}
        Check it and press Confirm.
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <label className="block text-sm sm:col-span-2">
          <span className="mb-1 block text-brand-silver">Equipment location</span>
          <select value={location} onChange={(e) => setLocation(e.target.value)} className={inputClass}>
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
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
    </section>
  );
}
