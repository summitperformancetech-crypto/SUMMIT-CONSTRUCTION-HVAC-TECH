// Takeoff-pipeline v2, Stage 10 (revision handling): "For finalized
// projects, create a new numbered revision with a delta summary (rooms
// added or removed, area deltas, opening deltas)." The "new numbered
// revision, never mutate the frozen snapshot" half already existed
// (app/api/reports/revise/route.ts, calculation_snapshots' own
// immutable append-only design) - this is the one new piece: a pure
// diff between the previous version's snapshot_data and the fresh data
// about to be frozen as the next version, computed once at revise time
// and stored alongside that same new row (calculation_snapshots has no
// update policy at all - immutable by design - so this has to be known
// before the insert, not patched in after).
//
// Opening deltas are a documented approximation, not exact: ReportData
// doesn't aggregate the new opening_detections table yet (it's recent,
// schedule-sourced, not wired into report generation - see
// app/api/drawings/extract/route.ts's own comment on that same gap).
// Each room's door_count is used as the nearest available proxy -
// window counts are deliberately NOT summed this way (a room's
// window_*_area_sqft fields are areas, not a tag count, so "openings"
// here means doors only until opening_detections has a real aggregation
// path into ReportData).

type DeltaRoom = {
  name: string;
  net_area_sqft: number | null;
  floor_area_sqft: number | null;
  door_count: number | null;
};

export type RevisionDelta = {
  roomsAdded: string[];
  roomsRemoved: string[];
  areaDeltas: { name: string; previousSqft: number; newSqft: number; deltaSqft: number }[];
  totalAreaDeltaSqft: number;
  doorCountDelta: number;
};

function effectiveArea(room: DeltaRoom): number | null {
  return room.net_area_sqft ?? room.floor_area_sqft;
}

export function computeRevisionDelta(previousRooms: readonly DeltaRoom[], newRooms: readonly DeltaRoom[]): RevisionDelta {
  const previousByName = new Map(previousRooms.map((r) => [r.name.trim().toLowerCase(), r]));
  const newByName = new Map(newRooms.map((r) => [r.name.trim().toLowerCase(), r]));

  const roomsAdded: string[] = [];
  const roomsRemoved: string[] = [];
  const areaDeltas: RevisionDelta["areaDeltas"] = [];

  for (const [key, room] of newByName) {
    const previous = previousByName.get(key);
    if (!previous) {
      roomsAdded.push(room.name);
      continue;
    }
    const prevArea = effectiveArea(previous);
    const newArea = effectiveArea(room);
    if (prevArea != null && newArea != null && Math.abs(prevArea - newArea) > 0.5) {
      areaDeltas.push({ name: room.name, previousSqft: prevArea, newSqft: newArea, deltaSqft: newArea - prevArea });
    }
  }
  for (const [key, room] of previousByName) {
    if (!newByName.has(key)) roomsRemoved.push(room.name);
  }

  const sumArea = (rooms: readonly DeltaRoom[]) => rooms.reduce((sum, r) => sum + (effectiveArea(r) ?? 0), 0);
  const sumDoors = (rooms: readonly DeltaRoom[]) => rooms.reduce((sum, r) => sum + (r.door_count ?? 0), 0);

  return {
    roomsAdded,
    roomsRemoved,
    areaDeltas,
    totalAreaDeltaSqft: sumArea(newRooms) - sumArea(previousRooms),
    doorCountDelta: sumDoors(newRooms) - sumDoors(previousRooms),
  };
}
