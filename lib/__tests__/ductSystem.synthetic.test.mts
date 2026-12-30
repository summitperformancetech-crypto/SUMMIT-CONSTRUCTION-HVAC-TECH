// Project-level supply duct setting: inheritance, per-room overrides,
// the Rooms & Envelope gate, Field Review no longer counting duct items,
// and existing-project compatibility.
import { describe, it, expect } from "vitest";
import {
  applyEffectiveDucts,
  effectiveRoomDuct,
  prefillProjectDuctSetting,
  projectDuctSetting,
  roomDuctOverrides,
  roomGetsDucts,
  type DuctRoomLike,
} from "../ductSystem";
import { countUnresolvedFields, resolutionKey, type FieldResolution } from "../fieldResolutions";
import { applyDuctFallbackDefaults, collectUnresolvedItems, type DrawingExtraction } from "../drawingExtraction";
import { computePipelineState, roomsEnvelopeExitGate, type PipelineInput } from "../pipeline";
import { PROPOSAL_NAMES } from "../aiProposals";

const room = (id: string, name: string, extra: Partial<DuctRoomLike> = {}): DuctRoomLike => ({
  id,
  name,
  is_conditioned: true,
  duct_location: null,
  duct_insulation_r_value: null,
  duct_source: null,
  ...extra,
});

function resolution(
  drawingId: string,
  field: string,
  final: string | null,
  type: "accepted" | "overridden" = "accepted",
  at = "2026-12-01T00:00:00Z",
): FieldResolution {
  return {
    id: `${drawingId}-${field}-${at}`,
    project_id: "p1",
    table_name: "drawings",
    record_id: drawingId,
    field_name: field,
    ai_extracted_value: null,
    final_value: final,
    resolution_type: type,
    override_reason: type === "overridden" ? "measured" : null,
    resolved_by: "u1",
    resolved_at: at,
  };
}

const confirmedProject = {
  supply_duct_location: "Crawlspace",
  supply_duct_insulation_r_value: 6,
  supply_duct_confirmed_at: "2026-12-29T12:00:00Z",
  attic_construction_type: "vented_unconditioned",
};

describe("project duct setting pre-fill", () => {
  it("pre-fills Attic-Unconditioned R-8 from a vented attic, but is not confirmed", () => {
    const s = projectDuctSetting({ attic_construction_type: "vented_unconditioned" });
    expect(s).toMatchObject({ location: "Attic-Unconditioned", rValue: 8, confirmed: false, prefilled: true });
  });
  it("pre-fills Attic-Conditioned for a sealed attic", () => {
    expect(prefillProjectDuctSetting("sealed_conditioned").location).toBe("Attic-Conditioned");
  });
  it("a saved value without confirmation is still not confirmed", () => {
    const s = projectDuctSetting({ supply_duct_location: "Crawlspace", supply_duct_insulation_r_value: 6 });
    expect(s.confirmed).toBe(false);
    expect(s.location).toBe("Crawlspace");
  });
  it("confirmed once a person confirmed it", () => {
    expect(projectDuctSetting(confirmedProject)).toMatchObject({ location: "Crawlspace", rValue: 6, confirmed: true });
  });
});

describe("inheritance and overrides", () => {
  const setting = projectDuctSetting(confirmedProject);

  it("a room with no duct value inherits the project setting", () => {
    const rooms = [room("r1", "Kitchen")];
    const out = applyEffectiveDucts(rooms, confirmedProject, [], []);
    expect(out[0]).toMatchObject({ duct_location: "Crawlspace", duct_insulation_r_value: 6 });
  });

  it("an old construction-based default on the room is not an override", () => {
    const rooms = [room("r1", "Kitchen", { duct_location: "Attic-Unconditioned", duct_insulation_r_value: 8, duct_source: "default" })];
    expect(roomDuctOverrides(rooms, [], []).size).toBe(0);
    const out = applyEffectiveDucts(rooms, confirmedProject, [], []);
    expect(out[0]).toMatchObject({ duct_location: "Crawlspace", duct_insulation_r_value: 6 });
  });

  it("an unconfirmed AI read is not an override", () => {
    const rooms = [room("r1", "Kitchen", { duct_location: "Attic-Unconditioned", duct_insulation_r_value: 8, duct_source: "ai_extracted" })];
    expect(roomDuctOverrides(rooms, [], []).size).toBe(0);
  });

  it("a room a person edited by hand keeps its own value", () => {
    const rooms = [
      room("r1", "Kitchen", { duct_location: "Conditioned-Space", duct_insulation_r_value: 4, duct_source: "manual" }),
      room("r2", "Living"),
    ];
    const out = applyEffectiveDucts(rooms, confirmedProject, [], []);
    expect(out[0]).toMatchObject({ duct_location: "Conditioned-Space", duct_insulation_r_value: 4 });
    expect(out[1]).toMatchObject({ duct_location: "Crawlspace", duct_insulation_r_value: 6 });
  });

  it("a duct field a person resolved in Field Review stays as that room's override", () => {
    const rooms = [
      room("r1", "Bedroom #2", { duct_location: "Attic-Unconditioned", duct_insulation_r_value: 8, duct_source: "default" }),
      room("r2", "Kitchen"),
    ];
    const drawings = [
      {
        id: "d1",
        extraction_status: "completed",
        extracted_data: { rooms: [{ name: "Kitchen" }, { name: "Bedroom 2" }] } as unknown as DrawingExtraction,
      },
    ];
    const res = [
      resolution("d1", "room[1].duct_location", "Basement-Unconditioned", "overridden"),
      resolution("d1", "room[1].duct_insulation_r_value", "6", "overridden"),
    ];
    const overrides = roomDuctOverrides(rooms, drawings, res);
    expect(overrides.get("r1")?.source).toBe("field_review");
    const out = applyEffectiveDucts(rooms, confirmedProject, drawings, res);
    expect(out[0]).toMatchObject({ duct_location: "Basement-Unconditioned", duct_insulation_r_value: 6 });
    expect(out[1]).toMatchObject({ duct_location: "Crawlspace" });
  });

  it("same-named rooms on different floors resolve to the right floor", () => {
    const rooms = [room("s1", "Stairs (1st Floor)"), room("s2", "Bedroom")];
    const drawings = [
      {
        id: "d1",
        extraction_status: "completed",
        extracted_data: { rooms: [{ name: "Bedroom" }] } as unknown as DrawingExtraction,
      },
    ];
    const overrides = roomDuctOverrides(rooms, drawings, [resolution("d1", "room[0].duct_location", "Crawlspace")]);
    expect([...overrides.keys()]).toEqual(["s2"]);
  });

  it("garage, porches, attic and stairs get no ducts, nor do unconditioned rooms", () => {
    for (const name of ["Garage", "Back Porch", "Attic", "Stairs (2nd Floor)", "Carport"]) {
      expect(roomGetsDucts({ name, is_conditioned: true }), name).toBe(false);
    }
    expect(roomGetsDucts({ name: "Office", is_conditioned: false })).toBe(false);
    const out = applyEffectiveDucts(
      [room("g", "Garage", { is_conditioned: false, duct_location: "Attic-Unconditioned", duct_source: "manual" })],
      confirmedProject,
      [],
      [],
    );
    expect(out[0]).toMatchObject({ duct_location: null, duct_insulation_r_value: null });
    expect(effectiveRoomDuct(room("g", "Garage"), setting, new Map()).origin).toBe("none");
  });

  it("existing project with no project setting: rooms inherit the attic-type pre-fill", () => {
    const rooms = [
      room("r1", "Kitchen", { duct_location: "Attic-Unconditioned", duct_insulation_r_value: 8, duct_source: "default" }),
      room("r2", "Den", { duct_location: "Conditioned-Space", duct_insulation_r_value: null, duct_source: "manual" }),
    ];
    const out = applyEffectiveDucts(rooms, { attic_construction_type: "vented_unconditioned" }, [], []);
    // Same numbers the old default gave, so existing loads do not change.
    expect(out[0]).toMatchObject({ duct_location: "Attic-Unconditioned", duct_insulation_r_value: 8 });
    expect(out[1]).toMatchObject({ duct_location: "Conditioned-Space", duct_insulation_r_value: 8 });
  });
});

describe("Field Review no longer counts duct items", () => {
  const drawings = [
    {
      id: "d1",
      extraction_status: "completed",
      extracted_data: {
        building_envelope: {},
        rooms: [
          {
            name: "Kitchen",
            unresolved: false,
            duct_source: "default",
            duct_location: { value: "Attic-Unconditioned", unresolved: true },
            duct_insulation_r_value: { value: 8, unresolved: true },
          },
          {
            name: "Living",
            unresolved: false,
            duct_source: "default",
            duct_location: { value: "Attic-Unconditioned", unresolved: true },
            duct_insulation_r_value: { value: 8, unresolved: true },
          },
        ],
      } as unknown as DrawingExtraction,
    },
  ];

  it("old stored extractions with unresolved duct defaults count as zero", () => {
    expect(countUnresolvedFields(drawings, new Set(), "p1")).toBe(0);
  });

  it("other unresolved room items still count", () => {
    const d = JSON.parse(JSON.stringify(drawings));
    d[0].extracted_data.rooms[0].unresolved = true;
    expect(countUnresolvedFields(d, new Set(), "p1")).toBe(1);
    expect(
      countUnresolvedFields(d, new Set([resolutionKey("drawings", "d1", "room[0]")]), "p1"),
    ).toBe(0);
  });

  it("extraction stops emitting per-room duct items and stops flagging the default", () => {
    const extraction = applyDuctFallbackDefaults({
      building_envelope: {},
      rooms: [
        { name: "Kitchen", unresolved: false, duct_location: { value: null, unresolved: false } },
        { name: "Garage", unresolved: false, duct_location: { value: null, unresolved: true } },
      ],
    } as unknown as DrawingExtraction);
    expect(extraction.rooms[0].duct_source).toBe("default");
    expect(extraction.rooms[0].duct_location.unresolved).toBe(false);
    const items = collectUnresolvedItems(extraction);
    expect(items.filter((i) => /duct_location|duct_insulation_r_value/.test(i))).toEqual([]);
    // Even an old extraction whose duct flags are still true emits nothing.
    const old = collectUnresolvedItems(drawings[0].extracted_data!);
    expect(old.filter((i) => /duct_location|duct_insulation_r_value/.test(i))).toEqual([]);
  });
});

function pipelineInput(project: Partial<PipelineInput["project"]>): PipelineInput {
  const proposal = (name: string): FieldResolution => ({
    ...resolution("p1", `proposal:${name}`, "accepted"),
    table_name: "projects",
  });
  const r = (id: string, name: string) => ({
    id,
    name,
    is_conditioned: true,
    floor_area_sqft: 200,
    zone_id: "z1",
    position_x_norm: 0.3,
    position_y_norm: 0.3,
    wall_north_len_ft: 12,
    wall_south_len_ft: 12,
    wall_east_len_ft: 16,
    wall_west_len_ft: 16,
    window_north_area_sqft: 0,
    window_south_area_sqft: 15,
    window_east_area_sqft: 0,
    window_west_area_sqft: 0,
  });
  return {
    project: {
      id: "p1",
      project_type: "residential",
      climate_confirmed: true,
      building_front_faces: "N",
      hvac_system_configuration: "single_system",
      finalized_at: null,
      ...project,
    },
    climateZone: { winter_design_temp_f: 12, summer_design_temp_f: 95, summer_coincident_wetbulb_f: 74 },
    rooms: [r("r1", "Living Room"), r("r2", "Bedroom")],
    zones: [
      {
        id: "z1",
        name: "Whole House",
        selected_equipment_id: null,
        equipment_selection_source: null,
        ahu_position_x_norm: null,
        ahu_position_y_norm: null,
        return_position_x_norm: null,
        return_position_y_norm: null,
        condenser_position_x_norm: null,
        condenser_position_y_norm: null,
      },
    ],
    drawings: [
      {
        id: "d1",
        extraction_status: "completed",
        extracted_data: { building_envelope: {}, rooms: [] } as unknown as DrawingExtraction,
        floor_plan_page_number: 6,
      },
    ],
    fieldResolutions: [proposal(PROPOSAL_NAMES.rooms), proposal(PROPOSAL_NAMES.zoning)],
    ductRuns: [],
    exhaustSources: [],
    zoneEquipment: [],
    manualJ: null,
    makeupAirRequired: false,
    latestSnapshotVersion: null,
  };
}

describe("Rooms & Envelope exit gate requires the confirmed duct setting", () => {
  const keys = (i: PipelineInput) => new Set(i.fieldResolutions.map((r) => resolutionKey(r.table_name, r.record_id, r.field_name)));

  it("blocks when the duct setting is not confirmed", () => {
    const i = pipelineInput({ attic_construction_type: "vented_unconditioned" });
    const g = roomsEnvelopeExitGate(i, keys(i));
    expect(g.met).toBe(false);
    expect(g.blockers.join(" ")).toMatch(/supply duct location and insulation have not been confirmed/);
  });

  it("a saved but unconfirmed value still blocks", () => {
    const i = pipelineInput({ supply_duct_location: "Attic-Unconditioned", supply_duct_insulation_r_value: 8 });
    expect(roomsEnvelopeExitGate(i, keys(i)).met).toBe(false);
  });

  it("passes once confirmed", () => {
    const i = pipelineInput(confirmedProject);
    expect(roomsEnvelopeExitGate(i, keys(i)).blockers).toEqual([]);
  });

  it("an already-Finalized existing project is not sent back", () => {
    const i = pipelineInput({ finalized_at: "2026-12-01T00:00:00Z" });
    expect(roomsEnvelopeExitGate(i, keys(i)).met).toBe(true);
  });

  it("unconfirmed duct defaults in old extractions do not block Field Review", () => {
    const i = pipelineInput(confirmedProject);
    i.drawings[0].extracted_data = {
      building_envelope: {},
      rooms: [
        {
          name: "Living Room",
          unresolved: false,
          duct_source: "default",
          duct_location: { value: "Attic-Unconditioned", unresolved: true },
          duct_insulation_r_value: { value: 8, unresolved: true },
        },
      ],
    } as unknown as DrawingExtraction;
    const state = computePipelineState(i);
    expect(state.stages.field_review.exitGateMet).toBe(true);
    expect(state.stages.rooms_envelope.exitGateMet).toBe(true);
  });

  it("existing project not yet confirmed stops at Rooms & Envelope", () => {
    const state = computePipelineState(pipelineInput({}));
    expect(state.stages.field_review.exitGateMet).toBe(true);
    expect(state.currentStage).toBe("rooms_envelope");
  });
});

