// A person's decision on a floor-plan sheet whose scale gate is blocked
// (takeoff standard v4, rule 9: only a person can mark something
// Confirmed). Pure and IO-free, like lib/scaleGate.ts: the API route
// (app/api/drawings/[id]/scale-decision) does the reads and writes, the
// screen (components/sheet-scale-review.tsx) renders what this returns.
//
// Storage: the existing append-only field_resolutions audit table, the
// same one every other Accept/Override in Summit uses (lib/aiProposals.ts).
// Keyed on the DRAWING and page, not on a drawing_sheets row: the page is
// what a person looked at, and the decision must survive the drawing
// being processed again (each run refreshes that page's sheet row).
//   table_name  = 'drawings'
//   record_id   = <drawing id>
//   field_name  = 'scale:page[<page index>]'
//   final_value = the verified scale notation, or DO_NOT_MEASURE
//   resolution_type = 'overridden' (a person is overriding the gate's
//   block), override_reason = the person's written reason (required by
//   the table's own CHECK constraint)

import type { FieldResolution } from "./fieldResolutions";
import { ratioFromStatedScaleText, isNtsScaleText, nearestStandardScale, SCALE_AGREEMENT_TOLERANCE_PCT } from "./scaleGate";

export { nearestStandardScale };

export const SCALE_DECISION_TABLE = "drawings";
export const DO_NOT_MEASURE = "DO_NOT_MEASURE";
export const MIN_REASON_LENGTH = 10;

export function scaleDecisionFieldName(pageIndex: number): string {
  return `scale:page[${pageIndex}]`;
}

export function pageIndexFromScaleDecisionFieldName(fieldName: string): number | null {
  const m = fieldName.match(/^scale:page\[(\d+)\]$/);
  return m ? Number(m[1]) : null;
}

export type ScaleDecision =
  | { kind: "confirmed"; scaleText: string; ratio: number; reason: string; decidedBy: string; decidedAt: string }
  | { kind: "do_not_measure"; reason: string; decidedBy: string; decidedAt: string };

// Newest decision per page for one drawing (field_resolutions is
// append-only; a later decision replaces an earlier one).
export function latestScaleDecisions(resolutions: FieldResolution[], drawingId: string): Map<number, ScaleDecision> {
  const newest = new Map<number, FieldResolution>();
  for (const r of resolutions) {
    if (r.table_name !== SCALE_DECISION_TABLE || r.record_id !== drawingId) continue;
    const page = pageIndexFromScaleDecisionFieldName(r.field_name);
    if (page == null) continue;
    const prev = newest.get(page);
    if (!prev || new Date(r.resolved_at) > new Date(prev.resolved_at)) newest.set(page, r);
  }
  const out = new Map<number, ScaleDecision>();
  for (const [page, r] of newest) {
    const base = { reason: r.override_reason ?? "", decidedBy: r.resolved_by, decidedAt: r.resolved_at };
    if (r.final_value === DO_NOT_MEASURE) {
      out.set(page, { kind: "do_not_measure", ...base });
      continue;
    }
    const ratio = r.final_value ? ratioFromStatedScaleText(r.final_value) : null;
    // A stored value that no longer parses is ignored, not trusted - the
    // sheet stays blocked and the screen asks again.
    if (r.final_value && ratio != null) out.set(page, { kind: "confirmed", scaleText: r.final_value, ratio, ...base });
  }
  return out;
}

// What the gate saw on one sheet, as stored on its sheet_scale_calibrations
// row. Everything optional/nullable: older rows predate some fields.
export type SheetScaleEvidence = {
  statedScaleText: string | null;
  statedRatio: number | null;
  scaleBarRatio: number | null;
  dimensionCheckRatio: number | null;
  dimensionCheck: { totalCandidates?: number; readCandidates?: number; agreeingCandidates?: number } | null;
  scaleNotations: string[] | null;
  secondaryDimensionRatios: number[];
  gateBlockers: string[];
};

export type ScaleOption = {
  scaleText: string;
  ratio: number;
  /** plain-words list of what on the sheet supports this scale. */
  support: string[];
};

// The scales a person can pick from, each with what supports it. Built
// only from what is printed or measured on the sheet - never a default.
export function scaleOptions(e: SheetScaleEvidence): ScaleOption[] {
  const options: ScaleOption[] = [];
  const addSupport = (ratio: number, text: string, support: string) => {
    const existing = options.find((o) => (Math.abs(o.ratio - ratio) / Math.max(o.ratio, ratio)) * 100 <= SCALE_AGREEMENT_TOLERANCE_PCT);
    if (existing) {
      if (!existing.support.includes(support)) existing.support.push(support);
    } else {
      options.push({ scaleText: text, ratio, support: [support] });
    }
  };

  const printed = [...(e.statedScaleText ? [e.statedScaleText] : []), ...(e.scaleNotations ?? [])];
  for (const text of printed) {
    if (isNtsScaleText(text)) continue;
    const r = ratioFromStatedScaleText(text);
    if (r != null) addSupport(r, text.trim(), text === e.statedScaleText ? "Printed in the title block" : "Printed on the sheet");
  }
  const measured: [number | null, string][] = [
    [e.scaleBarRatio, "Matches the graphic scale bar"],
    [e.dimensionCheckRatio, "Matches the sheet's dimension strings"],
    ...e.secondaryDimensionRatios.map((r): [number, string] => [r, "Matches a second group of dimension strings"]),
  ];
  for (const [ratio, support] of measured) {
    if (ratio == null) continue;
    const std = nearestStandardScale(ratio);
    // A measured ratio that is not a standard scale is still shown as
    // evidence, but is never offered as a pick: a person confirms a
    // scale notation, not a raw number.
    if (std) addSupport(ratio, std.text, support);
  }
  // Most-supported first.
  return options.sort((a, b) => b.support.length - a.support.length);
}

export function isMixedScaleSheet(e: SheetScaleEvidence): boolean {
  const printed = [...(e.statedScaleText ? [e.statedScaleText] : []), ...(e.scaleNotations ?? [])];
  const distinct: number[] = [];
  let hasNts = false;
  for (const t of printed) {
    if (isNtsScaleText(t)) {
      hasNts = true;
      continue;
    }
    const r = ratioFromStatedScaleText(t);
    if (r != null && !distinct.some((d) => (Math.abs(d - r) / Math.max(d, r)) * 100 <= SCALE_AGREEMENT_TOLERANCE_PCT)) distinct.push(r);
  }
  return distinct.length > 1 || hasNts || e.secondaryDimensionRatios.length > 0;
}

export type ScaleDecisionInput =
  | { action: "confirm"; scaleText: string; reason: string; otherScalesAreDetailsOnly: boolean }
  | { action: "do_not_measure"; reason: string };

export type ValidatedScaleDecision =
  | { ok: true; finalValue: string; ratio: number | null; reason: string }
  | { ok: false; errors: string[] };

export function validateScaleDecision(input: ScaleDecisionInput, evidence: SheetScaleEvidence): ValidatedScaleDecision {
  const errors: string[] = [];
  const reason = input.reason.trim();
  if (reason.length < MIN_REASON_LENGTH) {
    errors.push(`Say how you checked it (at least ${MIN_REASON_LENGTH} characters).`);
  }
  if (input.action === "do_not_measure") {
    return errors.length ? { ok: false, errors } : { ok: true, finalValue: DO_NOT_MEASURE, reason, ratio: null };
  }

  const scaleText = input.scaleText.trim();
  if (isNtsScaleText(scaleText)) {
    errors.push('"Not to scale" cannot be confirmed as a scale. Choose "Do not measure this sheet" instead.');
  }
  const ratio = ratioFromStatedScaleText(scaleText);
  if (!isNtsScaleText(scaleText) && ratio == null) {
    errors.push('Enter the scale as printed, for example 1/4" = 1\'-0".');
  }
  if (isMixedScaleSheet(evidence) && !input.otherScalesAreDetailsOnly) {
    errors.push("This sheet has drawings at more than one scale. Confirm that the others hold no rooms to measure, or choose \"Do not measure this sheet\".");
  }
  if (errors.length || ratio == null) return { ok: false, errors };
  return { ok: true, finalValue: scaleText, ratio, reason };
}

// One floor-plan sheet as the scale-review screen shows it.
export type SheetScaleView = {
  sheetId: string;
  calibrationId: string;
  pageIndex: number;
  sheetNumber: string | null;
  sheetTitle: string | null;
  status: "confirmed" | "unresolved";
  decidedBy: "methods" | "person";
  agreedRatio: number | null;
  evidence: SheetScaleEvidence;
  mixedScale: boolean;
  options: ScaleOption[];
  decision: null | {
    kind: "confirmed" | "do_not_measure";
    scaleText: string | null;
    reason: string;
    decidedAt: string;
    decidedByName: string | null;
  };
};
