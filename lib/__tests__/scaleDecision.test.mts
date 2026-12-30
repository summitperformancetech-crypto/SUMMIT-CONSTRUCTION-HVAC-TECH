// A person's decision on a blocked floor-plan sheet (lib/scaleDecision.ts)
// and how the scale gate applies it (lib/scaleGate.ts personDecision).
import { describe, it, expect } from "vitest";
import {
  latestScaleDecisions,
  scaleDecisionFieldName,
  pageIndexFromScaleDecisionFieldName,
  nearestStandardScale,
  scaleOptions,
  isMixedScaleSheet,
  validateScaleDecision,
  DO_NOT_MEASURE,
  type SheetScaleEvidence,
} from "../scaleDecision";
import { computeScaleGate, ratioFromStatedScaleText } from "../scaleGate";
import type { FieldResolution } from "../fieldResolutions";

const QUARTER = '1/4" = 1\'-0"';
const HALF = '1/2" = 1\'-0"';
const q = ratioFromStatedScaleText(QUARTER)!;

function evidence(over: Partial<SheetScaleEvidence> = {}): SheetScaleEvidence {
  return {
    statedScaleText: QUARTER,
    statedRatio: q,
    scaleBarRatio: null,
    dimensionCheckRatio: null,
    dimensionCheck: null,
    scaleNotations: [QUARTER],
    secondaryDimensionRatios: [],
    gateBlockers: [],
    ...over,
  };
}

function res(over: Partial<FieldResolution>): FieldResolution {
  return {
    id: "r",
    project_id: "p",
    table_name: "drawings",
    record_id: "d1",
    field_name: scaleDecisionFieldName(3),
    ai_extracted_value: null,
    final_value: QUARTER,
    resolution_type: "overridden",
    override_reason: "Scaled the overall dimension",
    resolved_by: "u1",
    resolved_at: "2026-12-27T10:00:00Z",
    ...over,
  };
}

describe("decision keys", () => {
  it("round-trips the page index", () => {
    expect(pageIndexFromScaleDecisionFieldName(scaleDecisionFieldName(12))).toBe(12);
    expect(pageIndexFromScaleDecisionFieldName("room[2]")).toBeNull();
  });
});

describe("latestScaleDecisions", () => {
  it("newest decision per page wins, other drawings and fields are ignored", () => {
    const m = latestScaleDecisions(
      [
        res({ final_value: HALF, resolved_at: "2026-12-27T09:00:00Z" }),
        res({ final_value: QUARTER, resolved_at: "2026-12-27T11:00:00Z" }),
        res({ record_id: "other", final_value: HALF, resolved_at: "2026-12-28T00:00:00Z" }),
        res({ field_name: "room[0]", resolved_at: "2026-12-28T00:00:00Z" }),
      ],
      "d1",
    );
    expect(m.size).toBe(1);
    const d = m.get(3)!;
    expect(d.kind).toBe("confirmed");
    if (d.kind === "confirmed") expect(d.ratio).toBeCloseTo(q, 10);
  });
  it("reads do-not-measure, and ignores a stored value that no longer parses", () => {
    expect(latestScaleDecisions([res({ final_value: DO_NOT_MEASURE })], "d1").get(3)?.kind).toBe("do_not_measure");
    expect(latestScaleDecisions([res({ final_value: "garbage" })], "d1").size).toBe(0);
  });
});

describe("nearestStandardScale", () => {
  it("names a ratio within 1% of a standard scale, and nothing otherwise", () => {
    expect(nearestStandardScale(q * 1.005)?.text).toBe(QUARTER);
    expect(nearestStandardScale(q * 1.1)).toBeNull();
  });
});

describe("scaleOptions", () => {
  it("merges the printed scale with the methods that agree with it, most-supported first", () => {
    const opts = scaleOptions(evidence({ scaleNotations: [QUARTER, HALF], dimensionCheckRatio: q * 1.002 }));
    expect(opts.map((o) => o.scaleText)).toEqual([QUARTER, HALF]);
    expect(opts[0].support).toEqual(["Printed in the title block", "Matches the sheet's dimension strings"]);
    expect(opts[1].support).toEqual(["Printed on the sheet"]);
  });
  it("never offers NTS, and never offers a non-standard measured ratio as a pick", () => {
    const opts = scaleOptions(evidence({ statedScaleText: "NTS", statedRatio: null, scaleNotations: ["NTS"], dimensionCheckRatio: q * 1.2 }));
    expect(opts).toEqual([]);
  });
});

describe("isMixedScaleSheet", () => {
  it("true for two printed scales, an NTS drawing, or a second dimension cluster; false for one scale", () => {
    expect(isMixedScaleSheet(evidence())).toBe(false);
    expect(isMixedScaleSheet(evidence({ scaleNotations: [QUARTER, HALF] }))).toBe(true);
    expect(isMixedScaleSheet(evidence({ scaleNotations: [QUARTER, "NTS"] }))).toBe(true);
    expect(isMixedScaleSheet(evidence({ secondaryDimensionRatios: [q / 2] }))).toBe(true);
  });
});

describe("validateScaleDecision", () => {
  const reason = "Scaled the 42'-6\" north wall";
  it("accepts a printed scale with a reason", () => {
    const v = validateScaleDecision({ action: "confirm", scaleText: QUARTER, reason, otherScalesAreDetailsOnly: false }, evidence());
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.ratio).toBeCloseTo(q, 10);
  });
  it("requires a real reason", () => {
    const v = validateScaleDecision({ action: "confirm", scaleText: QUARTER, reason: "ok", otherScalesAreDetailsOnly: false }, evidence());
    expect(v.ok).toBe(false);
    expect(validateScaleDecision({ action: "do_not_measure", reason: " " }, evidence()).ok).toBe(false);
  });
  it("refuses NTS and unparseable text as a scale", () => {
    expect(validateScaleDecision({ action: "confirm", scaleText: "N.T.S.", reason, otherScalesAreDetailsOnly: false }, evidence()).ok).toBe(false);
    expect(validateScaleDecision({ action: "confirm", scaleText: "quarter inch", reason, otherScalesAreDetailsOnly: false }, evidence()).ok).toBe(false);
  });
  it("on a mixed-scale sheet, requires the person to confirm the other drawings hold no rooms", () => {
    const mixed = evidence({ scaleNotations: [QUARTER, HALF] });
    expect(validateScaleDecision({ action: "confirm", scaleText: QUARTER, reason, otherScalesAreDetailsOnly: false }, mixed).ok).toBe(false);
    expect(validateScaleDecision({ action: "confirm", scaleText: QUARTER, reason, otherScalesAreDetailsOnly: true }, mixed).ok).toBe(true);
  });
  it("do-not-measure needs only a reason", () => {
    const v = validateScaleDecision({ action: "do_not_measure", reason }, evidence());
    expect(v).toEqual({ ok: true, finalValue: DO_NOT_MEASURE, ratio: null, reason });
  });
});

describe("computeScaleGate with a person's decision", () => {
  it("a confirmed decision unblocks a mixed-scale sheet and keeps what it overrode", () => {
    const g = computeScaleGate({ stated: q, scaleBar: null, dimensionCheck: q, mixedScaleBlockers: ["two scales"], personDecision: { kind: "confirmed", ratio: q } });
    expect(g.status).toBe("confirmed");
    expect(g.agreedRatio).toBeCloseTo(q, 10);
    expect(g.decidedBy).toBe("person");
    expect(g.overriddenBlockers).toEqual(["two scales"]);
  });
  it("do-not-measure blocks even a sheet the methods would confirm", () => {
    const g = computeScaleGate({ stated: q, scaleBar: null, dimensionCheck: q, personDecision: { kind: "do_not_measure" } });
    expect(g.status).toBe("unresolved");
    expect(g.agreedRatio).toBeNull();
    expect(g.decidedBy).toBe("person");
  });
  it("no decision: the methods decide, as before", () => {
    const g = computeScaleGate({ stated: q, scaleBar: null, dimensionCheck: q });
    expect(g.status).toBe("confirmed");
    expect(g.decidedBy).toBe("methods");
    expect(g.overriddenBlockers).toEqual([]);
  });
});
