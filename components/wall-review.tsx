"use client";

import { useState } from "react";
import type { FieldResolution } from "@/lib/fieldResolutions";
import {
  HOUSE_SIDES,
  describeFloors,
  describeTakeoff,
  emptyTakeoff,
  floorsReviewField,
  parseFloors,
  type FloorsCheck,
  type WallCheck,
  type WallDecision,
  type WallTakeoff,
} from "@/lib/roomWalls";
import type { ExtractedRoom } from "@/lib/drawingExtraction";
import { saveDrawingAnswers } from "@/components/save-resolution";

const BUTTON =
  "rounded-md border border-brand-gold/60 px-3 py-1.5 text-xs text-brand-silver-highlight transition hover:border-brand-gold-hover disabled:opacity-40";
const LINK = "underline decoration-dotted hover:text-brand-gold-hover";
const COLUMNS = [
  ["outside_ft", "Outside wall, ft"],
  ["unheated_ft", "Garage or attic wall, ft"],
  ["glass_sqft", "Glass, sf"],
] as const;

function useSave(projectId: string, drawingId: string, onResolved: (r: FieldResolution) => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(fieldName: string, aiValue: string | null, finalValue: string, reason: string | null): Promise<boolean> {
    setError(null);
    setSaving(true);
    try {
      (await saveDrawingAnswers(projectId, drawingId, [{ fieldName, aiValue, finalValue, reason }])).forEach(onResolved);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save.");
      return false;
    } finally {
      setSaving(false);
    }
  }
  return { saving, error, save };
}

const marksText = (marks: string[]) =>
  [...new Set(marks)].map((m) => `${m}${marks.filter((x) => x === m).length > 1 ? ` ×${marks.filter((x) => x === m).length}` : ""}`).join(", ");

/** One room's outside walls, windows and doors, and where they came from.
 *  Asks a person when the plan could not settle them (lib/roomWalls.ts). */
export function WallReview({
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
  check: WallCheck;
  decision: WallDecision;
  /** false when another drawing already settled this room. */
  needed: boolean;
  onResolved: (resolution: FieldResolution) => void;
}) {
  const { saving, error, save } = useSave(projectId, drawingId, onResolved);
  const [changing, setChanging] = useState(false);
  const [typing, setTyping] = useState(false);
  const [cells, setCells] = useState<Record<string, string>>({});

  if (check.status === "measured") {
    return (
      <p className="text-xs text-brand-grey-text">
        Outside walls: {describeTakeoff(check.measured!)} <span className="text-brand-success">· measured from plan</span>
        {check.marks?.length ? ` · schedule marks ${marksText(check.marks)}` : ""}
      </p>
    );
  }
  if (!decision.pending && !changing) {
    return (
      <p className="text-xs text-brand-grey-text">
        Outside walls: {describeTakeoff(decision.takeoff!)}{" "}
        <span className="text-brand-success">
          · {decision.source === "measured" ? "measured from plan, confirmed" : "chosen by hand"}
        </span>{" "}
        <button type="button" onClick={() => setChanging(true)} className={LINK}>
          Change
        </button>
      </p>
    );
  }
  if (decision.pending && !needed) {
    return <p className="text-xs text-brand-grey-text">Outside walls: already set from another drawing.</p>;
  }

  const start = decision.takeoff ?? check.measured ?? emptyTakeoff();
  const cell = (key: string, fallback: number) => cells[key] ?? (fallback ? String(fallback) : "");
  const entered = (): WallTakeoff | null => {
    const out = emptyTakeoff();
    for (const s of HOUSE_SIDES) {
      for (const [c] of COLUMNS) {
        const n = Number(cell(`${s}.${c}`, start.sides[s][c]) || 0);
        if (!(n >= 0)) return null;
        out.sides[s][c] = n;
      }
      if (out.sides[s].glass_sqft > 0 && !out.sides[s].outside_ft) return null;
    }
    const doors = Number(cell("doors", start.doors) || 0);
    if (!Number.isInteger(doors) || doors < 0) return null;
    out.doors = doors;
    return out;
  };
  const choose = async (t: WallTakeoff, reason: string | null) => {
    if (await save(fieldName, check.ai ? describeTakeoff(check.ai) : null, describeTakeoff(t), reason)) {
      setChanging(false);
      setTyping(false);
    }
  };
  const typed = typing ? entered() : null;
  const field =
    "w-20 rounded-md border border-zinc-700 bg-brand-bg px-2 py-1 text-xs text-brand-silver-highlight outline-none focus:border-brand-gold";

  return (
    <div className="w-full space-y-2">
      <p className="text-xs text-brand-gold">Outside walls need your answer: {check.reason}.</p>
      {check.measured && (
        <p className="text-xs text-brand-grey-text">
          Measured: {describeTakeoff(check.measured)}
          {check.incomplete && " (not all the glass)"}
        </p>
      )}
      {check.ai && (
        <p className="text-xs text-brand-grey-text">
          AI read: {describeTakeoff(check.ai)}. The AI often lists inside walls as outside ones.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {check.measured && !check.incomplete && (
          <button
            type="button"
            disabled={saving}
            className={BUTTON}
            onClick={() => choose(check.measured!, `Measured from the plan's walls. Flagged because ${check.reason}.`)}
          >
            Use measured
          </button>
        )}
        {check.ai && (
          <button type="button" disabled={saving} className={BUTTON} onClick={() => choose(check.ai!, null)}>
            Use AI reading
          </button>
        )}
        <button type="button" disabled={saving} className={BUTTON} onClick={() => choose(emptyTakeoff(), "Entered by hand")}>
          No outside walls
        </button>
        <button type="button" disabled={saving} className={BUTTON} onClick={() => choose(emptyTakeoff(false), "Entered by hand")}>
          Not heated or cooled
        </button>
        {!typing && (
          <button type="button" onClick={() => setTyping(true)} className={BUTTON}>
            Enter numbers
          </button>
        )}
        {changing && (
          <button type="button" onClick={() => setChanging(false)} className={`text-xs text-brand-grey-text ${LINK}`}>
            Cancel
          </button>
        )}
      </div>
      {typing && (
        <div className="space-y-2 overflow-x-auto">
          <table className="text-xs text-brand-grey-text">
            <thead>
              <tr>
                <th className="pr-3 text-left font-normal">Side</th>
                {COLUMNS.map(([c, label]) => (
                  <th key={c} className="pr-3 text-left font-normal">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {HOUSE_SIDES.map((s) => (
                <tr key={s}>
                  <td className="pr-3 capitalize">{s}</td>
                  {COLUMNS.map(([c, label]) => (
                    <td key={c} className="py-0.5 pr-3">
                      <input
                        type="number"
                        min={0}
                        step="any"
                        inputMode="decimal"
                        aria-label={`${roomName} ${s}: ${label}`}
                        value={cell(`${s}.${c}`, start.sides[s][c])}
                        onChange={(e) => setCells((prev) => ({ ...prev, [`${s}.${c}`]: e.target.value }))}
                        className={field}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-brand-grey-text">
            Left and right are as you face the front of the house. Count full-glass doors as glass.
          </p>
          <label className="flex items-center gap-2 text-xs text-brand-grey-text">
            Solid outside or garage doors
            <input
              type="number"
              min={0}
              step={1}
              value={cell("doors", start.doors)}
              onChange={(e) => setCells((prev) => ({ ...prev, doors: e.target.value }))}
              className={field}
            />
          </label>
          <button type="button" disabled={saving || !typed} className={BUTTON} onClick={() => typed && choose(typed, "Entered by hand")}>
            Save walls
          </button>
          {!typed && <p className="text-xs text-brand-gold">Check the numbers. A side with glass also needs its outside wall length.</p>}
        </div>
      )}
      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** What is above and below each room. One question for the whole drawing. */
export function FloorsReview({
  projectId,
  drawingId,
  rooms,
  check,
  resolution,
  onResolved,
}: {
  projectId: string;
  drawingId: string;
  rooms: ExtractedRoom[];
  check: FloorsCheck;
  resolution: FieldResolution | undefined;
  onResolved: (resolution: FieldResolution) => void;
}) {
  const { saving, error, save } = useSave(projectId, drawingId, onResolved);
  const saved = parseFloors(resolution?.final_value);
  // The takeoff stacks the floor plans itself (lib/floorStacking.ts). When it
  // could, show its answer instead of asking - the form only opens for a
  // person when the plans truly could not answer it, or when they press Change.
  const measured = check.status === "measured" ? check.answer : null;
  const shown = saved ?? measured;
  const [open, setOpen] = useState(false);
  const [under, setUnder] = useState<Set<string>>(new Set(shown?.underHeated));
  const [over, setOver] = useState<Set<string>>(new Set(shown?.overUnheated));
  const names = [...new Set(rooms.filter((r) => r.wall_check?.measured?.heated !== false).map((r) => r.name))];

  if (!open && (shown || check.status === "one_floor")) {
    return (
      <p className="text-xs text-brand-grey-text">
        {shown
          ? `${saved ? "" : "Measured from the floor plans. "}Heated floor above: ${shown.underHeated.join(", ") || "none"}. Garage or open air below: ${shown.overUnheated.join(", ") || "none"}.`
          : "One floor plan found, so every room counts as having an attic or roof above it."}{" "}
        <button type="button" onClick={() => setOpen(true)} className={LINK}>
          Change
        </button>
      </p>
    );
  }
  const toggle = (set: Set<string>, name: string) => {
    const next = new Set(set);
    if (!next.delete(name)) next.add(name);
    return next;
  };
  return (
    <div className="space-y-2 rounded-md border border-brand-gold/50 bg-brand-gold/10 px-3 py-3">
      <p className="text-xs text-brand-gold">
        This house has more than one floor plan, and the app cannot tell which rooms sit over each other. Mark the rooms below.
        Every room left blank counts as having an attic or roof above it.
      </p>
      <div className="max-h-80 overflow-auto">
        <table className="text-xs text-brand-grey-text">
          <thead>
            <tr>
              <th className="pr-4 text-left font-normal">Room</th>
              <th className="pr-4 text-left font-normal">Heated floor above</th>
              <th className="text-left font-normal">Garage or open air below</th>
            </tr>
          </thead>
          <tbody>
            {names.map((n) => (
              <tr key={n}>
                <td className="pr-4">{n}</td>
                <td>
                  <input type="checkbox" aria-label={`${n}: heated floor above`} checked={under.has(n)} onChange={() => setUnder(toggle(under, n))} />
                </td>
                <td>
                  <input type="checkbox" aria-label={`${n}: garage or open air below`} checked={over.has(n)} onChange={() => setOver(toggle(over, n))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        type="button"
        disabled={saving}
        className={BUTTON}
        onClick={async () => {
          const answer = describeFloors({ underHeated: names.filter((n) => under.has(n)), overUnheated: names.filter((n) => over.has(n)) });
          if (await save(floorsReviewField(rooms), null, answer, "Entered by hand")) setOpen(false);
        }}
      >
        Save floors
      </button>
      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
