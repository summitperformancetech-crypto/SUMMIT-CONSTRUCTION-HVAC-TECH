import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as fieldResolutions from "../fieldResolutions";
import * as roomWalls from "../roomWalls";
import * as roomArea from "../roomArea";
import { normalizeDuctLocation } from "../constants/ductLocations";
import { applyOrientationTransform } from "../orientation";
import { WALL_ORIENTATION_UNRESOLVED_REASON, type DrawingExtraction } from "../drawingExtraction";

type Row = Record<string, unknown> & { id: string; name: string };

// Runs the workflow's actual Re-Apply function against an in-memory
// database, so the test covers the writes and not just the name matcher.
async function reapply(initial: Row[], extracted: Record<string, unknown>[]) {
  const source = readFileSync(path.resolve(process.cwd(), "components/manual-j-workflow.tsx"), "utf8");
  const sf = ts.createSourceFile("workflow.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration: ts.FunctionDeclaration | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "applyExtractedDataImpl") declaration = node;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!declaration) throw new Error("Re-Apply function not found");
  const js = ts.transpileModule(declaration.getText(sf), {
    compilerOptions: { target: ts.ScriptTarget.ES2017 },
  }).outputText;

  let rooms = initial.map((r) => ({ ...r }));
  const writes: { op: string; id: string; payload: Record<string, unknown> }[] = [];
  const client = {
    from(table: string) {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        returns: async () => ({ data: [], error: null }),
        update(payload: Record<string, unknown>) {
          if (table !== "rooms") throw new Error("Unexpected update: " + table);
          return {
            eq(_column: string, id: string) {
              return {
                select: () => ({
                  single: async () => {
                    const found = rooms.find((r) => r.id === id);
                    if (!found) return { data: null, error: { message: "missing room" } };
                    const saved = { ...found, ...payload } as Row;
                    rooms = rooms.map((r) => (r.id === id ? saved : r));
                    writes.push({ op: "update", id, payload });
                    return { data: saved, error: null };
                  },
                }),
              };
            },
          };
        },
        insert(payload: Record<string, unknown>) {
          return {
            select: () => ({
              single: async () => {
                const saved = { ...payload, id: "new-" + (rooms.length + 1) } as Row;
                rooms.push(saved);
                writes.push({ op: "insert", id: saved.id, payload });
                return { data: saved, error: null };
              },
            }),
          };
        },
      };
      return q;
    },
  };

  const context = {
    ...roomWalls,
    ...roomArea,
    ...fieldResolutions,
    normalizeDuctLocation,
    createClient: () => client,
    rooms,
    zones: [],
    projectId: "project-1",
    initialBuildingFrontFaces: null,
    ROOM_COLUMNS: "*",
    ROOM_AREA_FIELD: "floor_area_sqft",
    ROOM_WALLS_FIELD: "walls",
    roomRecords: () => new Map(),
    setEnvelopeForm: () => {},
    setRooms: () => {},
    setWallsSetBy: () => {},
    setAreaSetBy: () => {},
    buildRoomInsertPayload: (r: Record<string, unknown>) => ({ name: r.name }),
    recordAreaSetByPerson: async () => {},
    recordWalls: async () => {},
    createDraftLocalExhaustSources: async () => {},
    requestAnimationFrame: () => {},
    notifyPipeline: () => {},
  };
  const result = await vm.runInNewContext(js + "\napplyExtractedDataImpl({}, extracted);", {
    ...context,
    extracted,
  });
  return { rooms, writes, result };
}

const stair = (id: string, name: string): Row => ({
  id,
  name,
  floor_area_sqft: 90,
  ceiling_height_ft: null,
  is_conditioned: true,
});

describe("Re-Apply of rooms whose names differ only by floor", () => {
  it.each([false, true])("updates each stair room's own row (reversed order: %s)", async (reversed) => {
    const extracted = [
      { name: "Stairs (1st Floor)", floor_area_sqft: 91, ceiling_height_ft: 10, wall_front_len_ft: 8, wall_rear_len_ft: 8 },
      { name: "Stairs (2nd Floor)", floor_area_sqft: 89, ceiling_height_ft: 9, wall_front_len_ft: 6, wall_rear_len_ft: 6 },
    ];
    const { rooms, writes, result } = await reapply(
      [stair("first", "Stairs (1st Floor)"), stair("second", "Stairs (2nd Floor)")],
      reversed ? [...extracted].reverse() : extracted,
    );
    expect(result.error).toBeNull();
    expect(result.unmatchedRoomNotes).toEqual([]);
    expect(result.roomsUpdated).toBe(2);
    expect(result.roomsCreated).toBe(0);
    expect(writes).toHaveLength(2);
    expect(rooms[0]).toMatchObject({ id: "first", ceiling_height_ft: 10, wall_front_len_ft: 8, wall_rear_len_ft: 8 });
    expect(rooms[1]).toMatchObject({ id: "second", ceiling_height_ft: 9, wall_front_len_ft: 6, wall_rear_len_ft: 6 });
  });

  it("ignores case, # and repeated whitespace in an exact match", async () => {
    const { writes, result } = await reapply(
      [stair("first", "Hall #2 (1st Floor)"), stair("second", "Hall #2 (2nd Floor)")],
      [{ name: "  hall  2 (2ND FLOOR) ", ceiling_height_ft: 9 }],
    );
    expect(result.error).toBeNull();
    expect(writes.map((w) => w.id)).toEqual(["second"]);
  });

  it("still skips a generic or duplicated name as ambiguous", async () => {
    const generic = await reapply(
      [stair("first", "Stairs (1st Floor)"), stair("second", "Stairs (2nd Floor)")],
      [{ name: "Stairs", wall_front_len_ft: 9 }],
    );
    expect(generic.writes).toEqual([]);
    expect(generic.result.unmatchedRoomNotes[0]).toContain("ambiguous");

    const duplicate = await reapply(
      [stair("a", "Stairs (1st Floor)"), stair("b", "stairs (1st floor)"), stair("c", "Stairs (2nd Floor)")],
      [{ name: "Stairs (1st Floor)", wall_front_len_ft: 9 }],
    );
    expect(duplicate.writes).toEqual([]);
    expect(duplicate.result.unmatchedRoomNotes[0]).toContain("ambiguous");
  });

  it("keeps the loose match when only one existing room shares the name", async () => {
    const { writes } = await reapply(
      [stair("first", "Hall (1st Floor)")],
      [{ name: "Hall", ceiling_height_ft: 9 }],
    );
    expect(writes.map((w) => w.id)).toEqual(["first"]);
  });
});

describe("orientation with rooms on different floors", () => {
  function client(rooms: unknown[]): SupabaseClient {
    return {
      from(table: string) {
        if (table === "drawings") {
          return {
            select: () => ({
              eq: () => ({
                returns: async () => ({
                  data: [{ id: "d1", extraction_status: "completed", extracted_data: { rooms } }],
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          update: (payload: Record<string, unknown>) => ({
            eq: (_c: string, id: string) => ({
              select: () => ({ single: async () => ({ data: { id, ...payload }, error: null }) }),
            }),
          }),
        };
      },
    } as unknown as SupabaseClient;
  }

  const extracted = (extra: unknown[] = []) => [
    { name: "Stairs (1st Floor)", unresolved: true, reason: WALL_ORIENTATION_UNRESOLVED_REASON },
    { name: "Stairs (2nd Floor)", unresolved: true, reason: WALL_ORIENTATION_UNRESOLVED_REASON },
    ...extra,
  ];
  const walls = (id: string, name: string) => ({
    id,
    name,
    wall_front_len_ft: 8,
    wall_rear_len_ft: null,
    wall_left_len_ft: null,
    wall_right_len_ft: null,
  });

  it("blocks only the floor whose orientation is still unresolved", async () => {
    const resolved = new Set([fieldResolutions.resolutionKey("drawings", "d1", "room[0]")]);
    const result = await applyOrientationTransform(
      client(extracted()),
      "project-1",
      [walls("first", "Stairs (1st Floor)"), walls("second", "Stairs (2nd Floor)")],
      "N",
      resolved,
    );
    expect(result.blockedRoomNames).toEqual(["Stairs (2nd Floor)"]);
    expect(result.updated).toHaveLength(1);
    expect((result.updated[0] as { id: string }).id).toBe("first");
  });

  it("still blocks when a generic or ambiguous extraction is unresolved", () => {
    const drawings = (rooms: unknown[]) => [
      { id: "d1", extraction_status: "completed", extracted_data: { rooms } as DrawingExtraction },
    ];
    expect(fieldResolutions.roomHasUnresolvedWallOrientation("Stairs", drawings(extracted()), new Set())).toBe(true);
    const generic = { name: "Stairs", unresolved: true, reason: WALL_ORIENTATION_UNRESOLVED_REASON };
    const resolved = new Set([fieldResolutions.resolutionKey("drawings", "d1", "room[0]")]);
    expect(
      fieldResolutions.roomHasUnresolvedWallOrientation("Stairs (1st Floor)", drawings(extracted([generic])), resolved),
    ).toBe(true);
  });
});
