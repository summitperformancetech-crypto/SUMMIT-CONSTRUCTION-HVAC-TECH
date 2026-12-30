"use client";

import { useEffect, useState } from "react";
import type { DrawingExtraction } from "@/lib/drawingExtraction";
import { MIN_REASON_LENGTH, nearestStandardScale, type SheetScaleView } from "@/lib/scaleDecision";

// Scale check for every floor-plan sheet of one drawing, and the place a
// person settles a sheet the scale gate blocked (takeoff standard v4:
// "NO SCALE, NO MEASUREMENT", and only a person marks something
// Confirmed). Shown at the top of the drawing's Review panel.

// Takeoff standard status colors: Measured/Confirmed green, Open #C25A00.
const CHIP = {
  confirmed: "border-brand-success/50 bg-brand-success/10 text-brand-success",
  person: "border-[#8A35B5]/60 bg-[#8A35B5]/15 text-[#C79BE0]",
  open: "border-[#C25A00]/70 bg-[#C25A00]/15 text-[#F0A060]",
  muted: "border-zinc-700 bg-zinc-800 text-brand-grey-text",
};

function scaleWords(ratio: number | null): string {
  if (ratio == null) return "—";
  const std = nearestStandardScale(ratio);
  return std ? std.text : `${ratio.toPrecision(4)} ft per point (not a standard scale)`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export type ScaleDecisionSubmit =
  | { pageIndex: number; action: "confirm"; scaleText: string; reason: string; otherScalesAreDetailsOnly: boolean }
  | { pageIndex: number; action: "do_not_measure"; reason: string };

export type ScaleDecisionOutcome = {
  measured: { roomsBefore: number; roomsAfter: number; measuredRooms: number; notes: string[] } | null;
  measureError: string | null;
};

// Stateless view - the wrapper below loads data and posts decisions.
export function SheetScaleReviewView({
  sheets,
  loading = false,
  loadError = null,
  pageImageUrl,
  onSubmit,
  alreadyApplied = false,
  initialOpenPage = null,
}: {
  sheets: SheetScaleView[];
  loading?: boolean;
  loadError?: string | null;
  /** URL that returns { dataUri } for a page (the existing page-image route). */
  pageImageUrl: (pageIndex: number) => string;
  onSubmit: (decision: ScaleDecisionSubmit) => Promise<ScaleDecisionOutcome>;
  alreadyApplied?: boolean;
  initialOpenPage?: number | null;
}) {
  const blocked = sheets.filter((s) => s.status === "unresolved" && s.decision?.kind !== "do_not_measure");

  return (
    <div className="rounded-md border border-zinc-700 bg-brand-bg/60 p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-brand-gold">Sheet scales</h3>
        {!loading && sheets.length > 0 && (
          <p className="text-xs text-brand-grey-text">
            {blocked.length === 0
              ? `All ${sheets.length} floor-plan sheet${sheets.length === 1 ? "" : "s"} settled.`
              : `${blocked.length} of ${sheets.length} floor-plan sheet${sheets.length === 1 ? "" : "s"} blocked. Rooms on a blocked sheet are not measured.`}
          </p>
        )}
      </div>
      {loading && <p className="text-xs text-brand-grey-text">Loading scale checks…</p>}
      {loadError && (
        <p className="text-xs text-red-400" role="alert">
          {loadError}
        </p>
      )}
      {!loading && !loadError && sheets.length === 0 && (
        <p className="text-xs text-brand-grey-text">No floor-plan sheets were found in this drawing, so no scale check ran.</p>
      )}
      <ul className="space-y-3">
        {sheets.map((sheet) => (
          <SheetCard
            key={sheet.pageIndex}
            sheet={sheet}
            pageImageUrl={pageImageUrl(sheet.pageIndex)}
            onSubmit={onSubmit}
            alreadyApplied={alreadyApplied}
            startOpen={initialOpenPage === sheet.pageIndex}
          />
        ))}
      </ul>
    </div>
  );
}

function StatusChip({ sheet }: { sheet: SheetScaleView }) {
  let cls = CHIP.open;
  let text = "Blocked · not measured";
  if (sheet.decision?.kind === "do_not_measure") {
    cls = CHIP.muted;
    text = "Not measured · person's decision";
  } else if (sheet.status === "confirmed" && sheet.decidedBy === "person") {
    cls = CHIP.person;
    text = `Confirmed by a person · ${sheet.decision?.scaleText ?? scaleWords(sheet.agreedRatio)}`;
  } else if (sheet.status === "confirmed") {
    cls = CHIP.confirmed;
    text = `Scale confirmed · ${scaleWords(sheet.agreedRatio)}`;
  }
  return <span className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${cls}`}>{text}</span>;
}

function EvidenceTable({ sheet }: { sheet: SheetScaleView }) {
  const e = sheet.evidence;
  const others = (e.scaleNotations ?? []).filter((t) => t.trim() && t.trim() !== e.statedScaleText?.trim());
  const dim = e.dimensionCheck;
  let dimText: string;
  if (e.dimensionCheckRatio != null) {
    dimText = `About ${scaleWords(e.dimensionCheckRatio)}${dim?.agreeingCandidates != null ? ` (${dim.agreeingCandidates} of ${dim.readCandidates ?? "?"} readings agree)` : ""}`;
  } else if (dim?.totalCandidates != null) {
    dimText = `Not enough to check (${dim.totalCandidates} dimension lines found, ${dim.readCandidates ?? 0} read)`;
  } else {
    dimText = "Not checked (no vector linework on this page)";
  }
  const rows: [string, string][] = [
    ["Printed in title block", e.statedScaleText ?? "None printed"],
    ["Other scales printed on this sheet", e.scaleNotations == null ? "Not read (extracted before this check existed)" : others.length ? others.join(", ") : "None"],
    ["Graphic scale bar", e.scaleBarRatio != null ? `About ${scaleWords(e.scaleBarRatio)}` : "Not found"],
    ["Dimension strings", dimText],
  ];
  if (e.secondaryDimensionRatios.length > 0) {
    rows.push(["Second group of dimension strings", e.secondaryDimensionRatios.map((r) => `About ${scaleWords(r)}`).join(", ")]);
  }
  return (
    <table className="w-full text-xs">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k} className="border-t border-zinc-800 first:border-t-0">
            <th scope="row" className="w-1/2 py-1.5 pr-3 text-left font-normal text-brand-grey-text">
              {k}
            </th>
            <td className="py-1.5 text-brand-silver-highlight">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SheetImage({ url }: { url: string }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "loading" } | { kind: "ready"; src: string } | { kind: "error"; message: string }>({ kind: "idle" });
  const [large, setLarge] = useState(false);
  async function load() {
    setState({ kind: "loading" });
    try {
      const res = await fetch(url);
      const json = await res.json();
      if (!res.ok || !json.dataUri) throw new Error(json.error ?? "Could not render the page.");
      setState({ kind: "ready", src: json.dataUri });
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : "Could not render the page." });
    }
  }
  if (state.kind === "idle")
    return (
      <button type="button" onClick={load} className="text-xs text-brand-silver underline decoration-dotted hover:text-brand-gold-hover">
        Show the sheet
      </button>
    );
  if (state.kind === "loading") return <p className="text-xs text-brand-grey-text">Rendering the sheet…</p>;
  if (state.kind === "error") return <p className="text-xs text-red-400">{state.message}</p>;
  return (
    <div>
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URI from the page-image route, not an optimizable asset */}
      <img
        src={state.src}
        alt="The drawing sheet being checked"
        onClick={() => setLarge((l) => !l)}
        className={`w-full cursor-zoom-in rounded border border-zinc-700 bg-white object-contain ${large ? "max-h-none" : "max-h-72"}`}
      />
      <p className="mt-1 text-[11px] text-brand-grey-text">Click the sheet to {large ? "shrink" : "enlarge"} it.</p>
    </div>
  );
}

function SheetCard({
  sheet,
  pageImageUrl,
  onSubmit,
  alreadyApplied,
  startOpen,
}: {
  sheet: SheetScaleView;
  pageImageUrl: string;
  onSubmit: (decision: ScaleDecisionSubmit) => Promise<ScaleDecisionOutcome>;
  alreadyApplied: boolean;
  startOpen: boolean;
}) {
  const isBlocked = sheet.status === "unresolved" && sheet.decision?.kind !== "do_not_measure";
  const [formOpen, setFormOpen] = useState(isBlocked || startOpen);
  const firstOption = sheet.options[0]?.scaleText ?? "";
  const [choice, setChoice] = useState<string>(firstOption ? `opt:${firstOption}` : "other");
  const [otherText, setOtherText] = useState("");
  const [reason, setReason] = useState("");
  const [detailsOnly, setDetailsOnly] = useState(false);
  const [busy, setBusy] = useState<null | "confirm" | "do_not_measure">(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ScaleDecisionOutcome | null>(null);

  const scaleText = choice === "other" ? otherText : choice.slice(4);
  const reasonOk = reason.trim().length >= MIN_REASON_LENGTH;
  const canConfirm = reasonOk && scaleText.trim().length > 0 && (!sheet.mixedScale || detailsOnly) && busy == null;

  async function submit(action: "confirm" | "do_not_measure") {
    setError(null);
    setOutcome(null);
    setBusy(action);
    try {
      const result = await onSubmit(
        action === "confirm"
          ? { pageIndex: sheet.pageIndex, action, scaleText, reason, otherScalesAreDetailsOnly: detailsOnly }
          : { pageIndex: sheet.pageIndex, action, reason },
      );
      setOutcome(result);
      setFormOpen(false);
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the decision.");
    } finally {
      setBusy(null);
    }
  }

  const name = [sheet.sheetNumber, sheet.sheetTitle].filter(Boolean).join(" · ") || "Untitled sheet";
  const blockers = sheet.evidence.gateBlockers;

  return (
    <li className={`rounded-md border bg-zinc-900 p-3 ${isBlocked ? "border-[#C25A00]/60" : "border-zinc-700"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-brand-silver-highlight">{name}</p>
          <p className="text-[11px] text-brand-grey-text">Page {sheet.pageIndex}</p>
        </div>
        <StatusChip sheet={sheet} />
      </div>

      {outcome && (
        <div className="mt-3 rounded border border-brand-success/40 bg-brand-success/10 px-3 py-2 text-xs text-brand-success" role="status">
          {outcome.measured
            ? `Saved. Measured ${outcome.measured.measuredRooms} room${outcome.measured.measuredRooms === 1 ? "" : "s"} on this sheet${outcome.measured.roomsAfter > outcome.measured.roomsBefore ? ` (${outcome.measured.roomsAfter - outcome.measured.roomsBefore} new)` : ""}.`
            : "Saved."}
          {outcome.measured && outcome.measured.notes.length > 0 && ` ${outcome.measured.notes.length} ${outcome.measured.notes.length === 1 ? "item needs" : "items need"} review in the room list.`}
          {outcome.measured && alreadyApplied && " This drawing was already applied to the form: apply it again to bring in the new room sizes."}
          {outcome.measureError && <span className="block text-[#F0A060]">{outcome.measureError}</span>}
        </div>
      )}

      {isBlocked && blockers.length > 0 && (
        <div className="mt-3">
          <p className="mb-1 text-xs font-semibold text-[#F0A060]">Why it is blocked</p>
          <ul className="list-disc space-y-1 pl-4 text-xs text-brand-silver">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}

      {sheet.decision && !formOpen && (
        <div className="mt-3 rounded border border-zinc-800 bg-brand-bg/60 px-3 py-2 text-xs text-brand-silver">
          <p>
            <span className="text-brand-grey-text">Decision:</span>{" "}
            {sheet.decision.kind === "confirmed" ? `scale is ${sheet.decision.scaleText}` : "do not measure this sheet"}
          </p>
          <p>
            <span className="text-brand-grey-text">By:</span> {sheet.decision.decidedByName ?? "a team member"} on {formatDate(sheet.decision.decidedAt)}
          </p>
          <p>
            <span className="text-brand-grey-text">How they checked:</span> {sheet.decision.reason}
          </p>
        </div>
      )}

      <details className="mt-3" open={isBlocked}>
        <summary className="cursor-pointer text-xs text-brand-grey-text hover:text-brand-silver">What the sheet shows</summary>
        <div className="mt-2 space-y-3">
          <EvidenceTable sheet={sheet} />
          <SheetImage url={pageImageUrl} />
        </div>
      </details>

      {!formOpen && (
        <button
          type="button"
          onClick={() => setFormOpen(true)}
          className="mt-3 text-xs text-brand-silver underline decoration-dotted hover:text-brand-gold-hover"
        >
          {sheet.decision ? "Change this decision" : "Override the scale check"}
        </button>
      )}

      {formOpen && (
        <fieldset className="mt-3 space-y-3 border-t border-zinc-800 pt-3" disabled={busy != null}>
          <legend className="sr-only">Decide this sheet&apos;s scale</legend>
          <div>
            <p className="mb-1.5 text-xs font-semibold text-brand-silver-highlight">Which scale did you check?</p>
            <div className="space-y-1.5">
              {sheet.options.map((o) => (
                <label key={o.scaleText} className="flex cursor-pointer items-start gap-2 rounded border border-zinc-800 px-2.5 py-2 hover:border-zinc-600">
                  <input
                    type="radio"
                    name={`scale-${sheet.pageIndex}`}
                    checked={choice === `opt:${o.scaleText}`}
                    onChange={() => setChoice(`opt:${o.scaleText}`)}
                    className="mt-0.5 accent-[#a67c52]"
                  />
                  <span>
                    <span className="block text-sm text-brand-silver-highlight">{o.scaleText}</span>
                    <span className="block text-[11px] text-brand-grey-text">{o.support.join(" · ")}</span>
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer items-start gap-2 rounded border border-zinc-800 px-2.5 py-2 hover:border-zinc-600">
                <input
                  type="radio"
                  name={`scale-${sheet.pageIndex}`}
                  checked={choice === "other"}
                  onChange={() => setChoice("other")}
                  className="mt-0.5 accent-[#a67c52]"
                />
                <span className="flex-1">
                  <span className="block text-sm text-brand-silver-highlight">A different scale</span>
                  {choice === "other" && (
                    <input
                      type="text"
                      value={otherText}
                      onChange={(e) => setOtherText(e.target.value)}
                      placeholder={'As printed, e.g. 3/16" = 1\'-0"'}
                      className="mt-1.5 w-full rounded-md border border-zinc-700 bg-brand-bg px-2 py-1 text-sm text-brand-silver-highlight outline-none focus:border-brand-gold"
                    />
                  )}
                </span>
              </label>
            </div>
          </div>

          {sheet.mixedScale && (
            <label className="flex cursor-pointer items-start gap-2 rounded border border-[#C25A00]/50 bg-[#C25A00]/10 px-2.5 py-2 text-xs text-brand-silver-highlight">
              <input type="checkbox" checked={detailsOnly} onChange={(e) => setDetailsOnly(e.target.checked)} className="mt-0.5 accent-[#a67c52]" />
              <span>
                I checked the other drawings on this sheet. They are details, sections or notes only, with no rooms to measure. The whole sheet can be
                measured at the scale above.
              </span>
            </label>
          )}

          <div>
            <label htmlFor={`reason-${sheet.pageIndex}`} className="mb-1 block text-xs font-semibold text-brand-silver-highlight">
              How did you check it? <span className="font-normal text-brand-grey-text">(required, saved with your name)</span>
            </label>
            <textarea
              id={`reason-${sheet.pageIndex}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              placeholder={"e.g. Scaled the 42'-6\" overall north wall dimension with an architect's scale. It matches."}
              className="w-full rounded-md border border-zinc-700 bg-brand-bg px-2 py-1.5 text-sm text-brand-silver-highlight outline-none placeholder:text-zinc-600 focus:border-brand-gold"
            />
          </div>

          {error && (
            <p className="text-xs text-red-400" role="alert">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => submit("confirm")}
              disabled={!canConfirm}
              className="rounded-md bg-brand-gold px-3 py-1.5 text-sm font-medium text-brand-bg transition hover:bg-brand-gold-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy === "confirm" ? "Saving and measuring…" : "Confirm scale and measure this sheet"}
            </button>
            <button
              type="button"
              onClick={() => submit("do_not_measure")}
              disabled={!reasonOk || busy != null}
              className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm text-brand-silver transition hover:border-brand-gold-hover hover:text-brand-gold-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy === "do_not_measure" ? "Saving…" : "Do not measure this sheet"}
            </button>
            {!isBlocked && (
              <button type="button" onClick={() => setFormOpen(false)} className="text-xs text-brand-grey-text underline decoration-dotted hover:text-brand-silver">
                Cancel
              </button>
            )}
          </div>
          <p className="text-[11px] text-brand-grey-text">Only this sheet is re-measured. Your decision is kept if the drawing is processed again.</p>
        </fieldset>
      )}
    </li>
  );
}

// Data-loading wrapper used in the drawing's Review panel.
export function SheetScaleReview({
  drawingId,
  alreadyApplied,
  onExtractedDataChanged,
  onMutate,
}: {
  drawingId: string;
  alreadyApplied: boolean;
  onExtractedDataChanged: (data: DrawingExtraction) => void;
  onMutate?: () => void;
}) {
  const [sheets, setSheets] = useState<SheetScaleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/drawings/${drawingId}/scale-decision`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Could not load the scale checks.");
        if (!cancelled) setSheets(json.sheets ?? []);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load the scale checks.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [drawingId]);

  async function onSubmit(decision: ScaleDecisionSubmit): Promise<ScaleDecisionOutcome> {
    const res = await fetch(`/api/drawings/${drawingId}/scale-decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(decision),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? "Could not save the decision.");
    setSheets(json.sheets ?? []);
    if (json.extractedData) onExtractedDataChanged(json.extractedData);
    onMutate?.();
    return { measured: json.measured ?? null, measureError: json.measureError ?? null };
  }

  return (
    <SheetScaleReviewView
      sheets={sheets}
      loading={loading}
      loadError={loadError}
      pageImageUrl={(page) => `/api/drawings/${drawingId}/page-image?page=${page}`}
      onSubmit={onSubmit}
      alreadyApplied={alreadyApplied}
    />
  );
}
