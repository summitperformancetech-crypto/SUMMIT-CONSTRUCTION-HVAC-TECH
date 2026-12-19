import { describe, it, expect } from "vitest";
import { computeRevisionDelta } from "../revisionDelta";

function room(overrides: Partial<{ name: string; net_area_sqft: number | null; floor_area_sqft: number | null; door_count: number | null }>) {
  return { name: "Room", net_area_sqft: null, floor_area_sqft: null, door_count: null, ...overrides };
}

describe("computeRevisionDelta - Stage 10", () => {
  it("reports no deltas when nothing changed", () => {
    const rooms = [room({ name: "Bedroom", floor_area_sqft: 150, door_count: 1 })];
    const delta = computeRevisionDelta(rooms, rooms);
    expect(delta.roomsAdded).toEqual([]);
    expect(delta.roomsRemoved).toEqual([]);
    expect(delta.areaDeltas).toEqual([]);
    expect(delta.totalAreaDeltaSqft).toBe(0);
    expect(delta.doorCountDelta).toBe(0);
  });

  it("detects a room added", () => {
    const previous = [room({ name: "Bedroom", floor_area_sqft: 150 })];
    const next = [room({ name: "Bedroom", floor_area_sqft: 150 }), room({ name: "Wet Bar", floor_area_sqft: 40 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.roomsAdded).toEqual(["Wet Bar"]);
    expect(delta.roomsRemoved).toEqual([]);
  });

  it("detects a room removed", () => {
    const previous = [room({ name: "Bedroom", floor_area_sqft: 150 }), room({ name: "Closet", floor_area_sqft: 20 })];
    const next = [room({ name: "Bedroom", floor_area_sqft: 150 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.roomsRemoved).toEqual(["Closet"]);
  });

  it("matches rooms case-insensitively and ignoring surrounding whitespace", () => {
    const previous = [room({ name: "Bedroom #2", floor_area_sqft: 150 })];
    const next = [room({ name: " bedroom #2 ", floor_area_sqft: 150 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.roomsAdded).toEqual([]);
    expect(delta.roomsRemoved).toEqual([]);
  });

  it("reports a per-room area delta above the noise threshold", () => {
    const previous = [room({ name: "Bedroom", floor_area_sqft: 150 })];
    const next = [room({ name: "Bedroom", floor_area_sqft: 165 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.areaDeltas).toEqual([{ name: "Bedroom", previousSqft: 150, newSqft: 165, deltaSqft: 15 }]);
    expect(delta.totalAreaDeltaSqft).toBe(15);
  });

  it("does not report a trivial sub-threshold area difference as a delta", () => {
    const previous = [room({ name: "Bedroom", floor_area_sqft: 150.0 })];
    const next = [room({ name: "Bedroom", floor_area_sqft: 150.2 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.areaDeltas).toEqual([]);
  });

  it("prefers net_area_sqft (Stage 5's precise figure) over floor_area_sqft when both exist", () => {
    const previous = [room({ name: "Bedroom", floor_area_sqft: 150, net_area_sqft: 140 })];
    const next = [room({ name: "Bedroom", floor_area_sqft: 150, net_area_sqft: 155 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.areaDeltas).toEqual([{ name: "Bedroom", previousSqft: 140, newSqft: 155, deltaSqft: 15 }]);
  });

  it("computes a door-count delta across the whole room set", () => {
    const previous = [room({ name: "A", door_count: 1 }), room({ name: "B", door_count: 2 })];
    const next = [room({ name: "A", door_count: 1 }), room({ name: "B", door_count: 3 })];
    const delta = computeRevisionDelta(previous, next);
    expect(delta.doorCountDelta).toBe(1);
  });

  it("handles empty room lists on both sides", () => {
    const delta = computeRevisionDelta([], []);
    expect(delta.roomsAdded).toEqual([]);
    expect(delta.roomsRemoved).toEqual([]);
    expect(delta.totalAreaDeltaSqft).toBe(0);
  });

  // Snapshot test (Stage 10 / "snapshots never mutated"): app/api/reports/
  // revise/route.ts calls computeRevisionDelta(latest.snapshot_data...,
  // fresh...) with `latest` being an ALREADY-FINALIZED, frozen snapshot
  // row read straight from calculation_snapshots - a table with no UPDATE
  // RLS policy at all (supabase/migrations/20260811220615_add_calculation_
  // snapshots.sql), so the real guarantee is enforced at the DB level and
  // was verified live when that migration and the later delta_summary
  // migration were applied. This test guards the one place a future
  // in-process code change could still violate the same principle: if
  // computeRevisionDelta (or a refactor of it) ever mutated the previous
  // snapshot's own room objects/array instead of only reading them, this
  // throws immediately rather than silently corrupting a "finalized"
  // snapshot still held by a live caller.
  it("never mutates the previous (already-frozen) snapshot's rooms", () => {
    const previous = Object.freeze([
      Object.freeze(room({ name: "Bedroom", floor_area_sqft: 150, door_count: 1 })),
      Object.freeze(room({ name: "Closet", floor_area_sqft: 20, door_count: 1 })),
    ]);
    const next = [room({ name: "Bedroom", floor_area_sqft: 165, door_count: 1 }), room({ name: "Wet Bar", floor_area_sqft: 40 })];
    const previousSnapshotJson = JSON.stringify(previous);

    expect(() => computeRevisionDelta(previous, next)).not.toThrow();
    // Belt-and-suspenders beyond Object.freeze's own throw-on-write (which
    // only fires in strict mode and only for direct property writes): the
    // previous snapshot's serialized content must be byte-identical
    // after the call.
    expect(JSON.stringify(previous)).toBe(previousSnapshotJson);
  });
});
