"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { saveAllDuctDefaults } from "@/lib/ductDefaults";
import type { FieldResolution, PendingDuctDefault } from "@/lib/fieldResolutions";

export function AcceptDuctDefaults({
  projectId,
  pending,
  onSaved,
}: {
  projectId: string;
  pending: PendingDuctDefault[];
  onSaved: (resolutions: FieldResolution[]) => void | Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const lock = useRef(false);

  async function acceptAll() {
    if (lock.current || pending.length === 0) return;
    lock.current = true;
    setSaving(true);
    setError(null);
    setSavedCount(null);
    try {
      const { saved, existing } = await saveAllDuctDefaults(createClient(), projectId, pending);
      setSavedCount(saved.length);
      await onSaved([...existing, ...saved]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save.");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  if (pending.length === 0 && !error && savedCount == null) return null;

  if (pending.length === 0 && !error) {
    return (
      <p className="mt-4 text-xs text-brand-success" role="status">
        Accepted {savedCount} duct default{savedCount === 1 ? "" : "s"}.
      </p>
    );
  }

  return (
    <div className="mt-4 rounded-md border border-brand-gold-base bg-brand-gold-base/10 p-3">
      <p className="mb-2 text-xs text-brand-grey-text">
        Accept the duct location and duct insulation defaults for every room in this project.
        Previously resolved fields and all other unresolved fields stay as they are.
      </p>
      {pending.length > 0 && (
        <button
          type="button"
          onClick={acceptAll}
          disabled={saving}
          className="rounded-md bg-brand-gold px-3 py-1.5 text-sm font-semibold text-black transition hover:bg-brand-gold-hover disabled:opacity-50"
        >
          {saving
            ? "Accepting duct defaults…"
            : `Accept all duct defaults (${pending.length} ${pending.length === 1 ? "item" : "items"})`}
        </button>
      )}
      {error && (
        <p className="mt-2 text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
