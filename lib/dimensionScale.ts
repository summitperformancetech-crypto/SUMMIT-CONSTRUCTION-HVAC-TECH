// Confirms a sheet's scale from its written dimensions (Stage 2, method 3).
// Reads MANY dimension lines, not one, and accepts the scale only if at
// least 3 agree within 1% and they include both directions. One misread or
// a label matched to the wrong line is outvoted instead of trusted.
import { findTextRuns } from "./pdfRoomGeometry";
import { parseDimensionLabelToFeet } from "./scaleGate";
import { joinNear, type NormBox } from "./roomLabels";
import type { PlanLine, PlanVectors } from "./planVectors";

export type DimensionCandidate = {
  axis: "h" | "v";
  lengthPt: number;
  /** label area, normalized page space. */
  label: NormBox;
  /** set when the PDF holds the label as real text; otherwise OCR it. */
  text: string | null;
};
/** The strokes that dimension labels are drawn with. */
export function dimensionStrokes(plan: PlanVectors): PlanLine[] {
  const onLayer = plan.lines.filter((l) => l.layer.includes("DIM"));
  return onLayer.length > 50 ? onLayer : plan.lines.filter((l) => l.tone <= 0.4 && !/WALL|TITLE|BORDER/.test(l.layer));
}

type Run = { axis: "h" | "v"; pos: number; lo: number; hi: number };

/** Dimension lines with a label at their middle, longest first, split
 *  evenly between the two directions. */
export function findDimensionCandidates(plan: PlanVectors, max = 14): DimensionCandidate[] {
  const { widthPt: W, heightPt: H } = plan;
  const source = dimensionStrokes(plan);

  const runs: Run[] = [];
  for (const l of source) {
    const dx = Math.abs(l.x2 - l.x1);
    const dy = Math.abs(l.y2 - l.y1);
    if (Math.max(dx, dy) < 60 || Math.min(dx, dy) > 0.2) continue;
    const axis = dx > dy ? "h" : "v";
    const run: Run = axis === "h"
      ? { axis, pos: l.y1, lo: Math.min(l.x1, l.x2), hi: Math.max(l.x1, l.x2) }
      : { axis, pos: l.x1, lo: Math.min(l.y1, l.y2), hi: Math.max(l.y1, l.y2) };
    if (run.hi - run.lo > 0.85 * (axis === "h" ? W : H)) continue; // sheet border
    if (!runs.some((r) => r.axis === axis && Math.abs(r.pos - run.pos) < 0.5 && Math.abs(r.lo - run.lo) < 1 && Math.abs(r.hi - run.hi) < 1)) runs.push(run);
  }

  // Both ends must be marked. Many drafters run the line a little past its
  // tick marks, so measure tick to tick; extension lines are second best.
  const marks = source.filter((l) => Math.hypot(l.x2 - l.x1, l.y2 - l.y1) > 1);
  const endMark = (r: Run, at: number): number | null => {
    let best: { at: number; d: number } | null = null;
    for (const l of marks) {
      const [a1, c1, a2, c2] = r.axis === "h" ? [l.x1, l.y1, l.x2, l.y2] : [l.y1, l.x1, l.y2, l.x2];
      const [da, dc] = [Math.abs(a1 - a2), Math.abs(c1 - c2)];
      if (dc < 0.5 || Math.min(c1, c2) > r.pos + 0.5 || Math.max(c1, c2) < r.pos - 0.5) continue;
      const slanted = da > 0.4 * dc && da < 2.5 * dc && Math.hypot(da, dc) < 20;
      if (!slanted && da > 0.3) continue;
      const where = (a1 + a2) / 2;
      const d = Math.abs(where - at) + (slanted ? 0 : 5);
      if (Math.abs(where - at) < 10 && (!best || d < best.d)) best = { at: where, d };
    }
    return best && best.at;
  };

  type Label = { x0: number; y0: number; x1: number; y1: number; text: string | null };
  const written: Label[] = plan.texts.filter((t) => /'.*"/.test(t.text) && parseDimensionLabelToFeet(t.text) != null);
  const labels: Label[] = written.length >= 8
    ? written
    : joinNear(findTextRuns(source.map((l) => ({ x1: l.x1 / W, y1: l.y1 / H, x2: l.x2 / W, y2: l.y2 / H, widthPx: 1, gray: 0 })), { minSegCount: 4, minRunDiagFrac: 0.002 }).map((r) => r.bbox), 5, W, H)
        .map((b) => ({ x0: b.x0 * W, y0: b.y0 * H, x1: b.x1 * W, y1: b.y1 * H, text: null }));

  const found: DimensionCandidate[] = [];
  for (const r of runs.sort((a, b) => b.hi - b.lo - (a.hi - a.lo))) {
    const [lo, hi] = [endMark(r, r.lo), endMark(r, r.hi)];
    if (lo == null || hi == null || hi - lo < 40) continue;
    const mid = (lo + hi) / 2;
    let best: { label: Label; d: number } | null = null;
    for (const t of labels) {
      const [along, across] = r.axis === "h" ? [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2] : [(t.y0 + t.y1) / 2, (t.x0 + t.x1) / 2];
      const [la, lc] = r.axis === "h" ? [t.x1 - t.x0, t.y1 - t.y0] : [t.y1 - t.y0, t.x1 - t.x0];
      if (la < lc || Math.abs(along - mid) > 6 || Math.abs(across - r.pos) > 18) continue; // must read along the line
      const d = Math.abs(across - r.pos) + Math.abs(along - mid);
      if (!best || d < best.d) best = { label: t, d };
    }
    if (!best) continue;
    const { x0, y0, x1, y1, text } = best.label;
    found.push({ axis: r.axis, lengthPt: hi - lo, text, label: { x0: (x0 - 3) / W, y0: (y0 - 3) / H, x1: (x1 + 3) / W, y1: (y1 + 3) / H } });
  }
  const pick = (axis: "h" | "v") => found.filter((c) => c.axis === axis).slice(0, Math.ceil(max / 2));
  return [...pick("h"), ...pick("v")];
}

export type DimensionReading = { axis: "h" | "v"; lengthPt: number; feet: number };

/** Feet per point that most readings agree on, or null. */
export function agreeOnRatio(readings: DimensionReading[], minAgree = 3): { feetPerPoint: number; agreeing: number } | null {
  let best: DimensionReading[] = [];
  for (const r of readings) {
    const ratio = r.feet / r.lengthPt;
    const group = readings.filter((o) => Math.abs(o.feet / o.lengthPt / ratio - 1) <= 0.01);
    if (group.length > best.length) best = group;
  }
  if (best.length < minAgree || best.length * 2 <= readings.length) return null; // needs a majority
  if (!best.some((r) => r.axis === "h") || !best.some((r) => r.axis === "v")) return null;
  const ratios = best.map((r) => r.feet / r.lengthPt).sort((a, b) => a - b);
  return { feetPerPoint: ratios[ratios.length >> 1], agreeing: best.length };
}

/** The first line of an OCR'd label that is a real dimension, in feet. */
export function feetFromLabelText(text: string): number | null {
  if (/S\.?\s*F\b|SQ|CLG|HDR|CEIL/i.test(text)) return null;
  for (const line of text.split(/\r?\n/)) {
    const feet = parseDimensionLabelToFeet(line);
    if (feet != null) return feet;
  }
  return null;
}
