import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveAllDuctDefaults } from "../ductDefaults";
import {
  buildFieldResolutionInsert,
  countUnresolvedFields,
  pendingDuctDefaults,
  resolutionKey,
  type FieldResolution,
  type FieldResolutionInsert,
} from "../fieldResolutions";
import type { DrawingExtraction } from "../drawingExtraction";

const defaultRoom = (name: string) => ({
  name,
  unresolved: true,
  duct_source: "default",
  duct_location: { value: "Attic-Unconditioned", unresolved: true },
  duct_insulation_r_value: { value: 8, unresolved: true },
});

function makeData() {
  const drawings = [
    {
      id: "d1",
      extraction_status: "completed",
      extracted_data: {
        building_envelope: { wall_insulation_r_value: { value: 13, unresolved: true } },
        rooms: [
          defaultRoom("Kitchen"),
          defaultRoom("Living"),
          {
            ...defaultRoom("Office"),
            duct_source: "ai_extracted",
          },
          {
            ...defaultRoom("Utility"),
            duct_insulation_r_value: { value: null, unresolved: true },
          },
        ],
      } as unknown as DrawingExtraction,
    },
    {
      id: "d2",
      extraction_status: "completed",
      extracted_data: {
        building_envelope: {},
        rooms: [defaultRoom("Bedroom")],
      } as unknown as DrawingExtraction,
    },
    {
      id: "d3",
      extraction_status: "failed",
      extracted_data: {
        building_envelope: {},
        rooms: [defaultRoom("Den")],
      } as unknown as DrawingExtraction,
    },
  ];
  return drawings;
}

function saved(row: FieldResolutionInsert, n: number): FieldResolution {
  return { ...row, id: "res-" + n, resolved_at: "2026-01-01T00:00:00Z" };
}

function previous(fieldName: string, type: "accepted" | "overridden", n: number): FieldResolution {
  return saved(
    buildFieldResolutionInsert({
      projectId: "p1",
      tableName: "drawings",
      recordId: "d1",
      fieldName,
      aiExtractedValue: "Attic-Unconditioned",
      finalValue: "Attic-Conditioned",
      type,
      overrideReason: type === "overridden" ? "Checked on site" : "",
      userId: "u0",
    }),
    n,
  );
}

function fake(drawings = makeData(), initial: FieldResolution[] = [], options: { signedOut?: boolean; fail?: boolean } = {}) {
  const resolutions = [...initial];
  const inserts: FieldResolutionInsert[][] = [];
  const filters: unknown[] = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: options.signedOut ? null : { id: "u1" } } }) },
    from(table: string) {
      const q = {
        select: () => q,
        eq: (column: string, value: string) => {
          filters.push([table, column, value]);
          return q;
        },
        order: () => q,
        range: () => q,
        returns: async () => ({
          data: table === "drawings" ? drawings : [...resolutions],
          error: null,
        }),
        insert(rows: FieldResolutionInsert[]) {
          return {
            select: () => ({
              returns: async () => {
                if (options.fail) return { data: null, error: { message: "insert failed" } };
                inserts.push(structuredClone(rows));
                const added = rows.map((r, i) => saved(r, resolutions.length + i + 100));
                resolutions.push(...added);
                return { data: added, error: null };
              },
            }),
          };
        },
      };
      return q;
    },
  };
  return { client: client as unknown as SupabaseClient, resolutions, inserts, filters };
}

describe("Accept all duct defaults", () => {
  it("saves every outstanding default across the project with the same records as individual acceptance", async () => {
    const drawings = makeData();
    const prior = [previous("room[1].duct_location", "overridden", 1), previous("room[1].duct_insulation_r_value", "accepted", 2)];
    const db = fake(drawings, prior);
    const pending = pendingDuctDefaults(drawings, db.resolutions);
    expect(pending).toEqual([
      { drawingId: "d1", fieldName: "room[0].duct_location", value: "Attic-Unconditioned" },
      { drawingId: "d1", fieldName: "room[0].duct_insulation_r_value", value: "8" },
      { drawingId: "d1", fieldName: "room[3].duct_location", value: "Attic-Unconditioned" },
      { drawingId: "d2", fieldName: "room[0].duct_location", value: "Attic-Unconditioned" },
      { drawingId: "d2", fieldName: "room[0].duct_insulation_r_value", value: "8" },
    ]);
    expect(db.inserts).toHaveLength(0);

    const before = countUnresolvedFields(drawings, new Set(db.resolutions.map((r) => resolutionKey(r.table_name, r.record_id, r.field_name))), "p1");
    await saveAllDuctDefaults(db.client, "p1", pending);

    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]).toEqual(
      pending.map((p) => ({
        project_id: "p1",
        table_name: "drawings",
        record_id: p.drawingId,
        field_name: p.fieldName,
        ai_extracted_value: p.value,
        final_value: p.value,
        resolution_type: "accepted",
        override_reason: null,
        resolved_by: "u1",
      })),
    );
    expect(db.filters).toContainEqual(["field_resolutions", "project_id", "p1"]);
    expect(db.filters).toContainEqual(["drawings", "project_id", "p1"]);
    expect(db.resolutions.slice(0, 2)).toEqual(prior);

    const keys = new Set(db.resolutions.map((r) => resolutionKey(r.table_name, r.record_id, r.field_name)));
    expect(countUnresolvedFields(drawings, keys, "p1")).toBe(before - 5);
    expect(keys.has(resolutionKey("drawings", "d1", "room[0]"))).toBe(false);
    expect(keys.has(resolutionKey("projects", "p1", "wall_insulation_r_value"))).toBe(false);
    expect(pendingDuctDefaults(drawings, db.resolutions)).toEqual([]);

    await saveAllDuctDefaults(db.client, "p1", pending);
    expect(db.inserts).toHaveLength(1);
  });

  it("preserves a decision saved after the button was displayed", async () => {
    const drawings = makeData();
    const pending = pendingDuctDefaults(drawings, []);
    const override = previous("room[0].duct_location", "overridden", 1);
    const db = fake(drawings, [override]);
    const result = await saveAllDuctDefaults(db.client, "p1", pending);
    expect(result.saved).toHaveLength(pending.length - 1);
    expect(result.saved.some((r) => r.record_id === "d1" && r.field_name === "room[0].duct_location")).toBe(false);
    expect(db.resolutions[0]).toEqual(override);
  });

  it("does not write when the displayed drawing data changed", async () => {
    const pending = pendingDuctDefaults(makeData(), []);
    const changed = makeData();
    changed[0].extracted_data.rooms.reverse();
    const db = fake(changed);
    await expect(saveAllDuctDefaults(db.client, "p1", pending)).rejects.toThrow("drawing data changed");
    expect(db.inserts).toHaveLength(0);
  });

  it("reports sign-in and save errors without saving", async () => {
    const drawings = makeData();
    const pending = pendingDuctDefaults(drawings, []);
    const signedOut = fake(drawings, [], { signedOut: true });
    await expect(saveAllDuctDefaults(signedOut.client, "p1", pending)).rejects.toThrow("signed in");
    const failed = fake(drawings, [], { fail: true });
    await expect(saveAllDuctDefaults(failed.client, "p1", pending)).rejects.toThrow("insert failed");
    expect(signedOut.resolutions).toEqual([]);
    expect(failed.resolutions).toEqual([]);
  });
});
