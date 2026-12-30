import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  planPageChunks,
  slicePdfPages,
  normalizeChunkSheetPages,
  mergeChunkExtractions,
  findMissingPageNumbers,
  groupPagesIntoRanges,
  extractDrawingWithChunking,
  type ModelCallInput,
  type ModelCallResult,
} from "../chunkedExtraction";
import type {
  DrawingExtraction,
  ExtractedEnvelope,
  ExtractedField,
  ExtractedRoom,
  ExtractedSheet,
} from "../drawingExtraction";

function emptyField<T>(): ExtractedField<T> {
  return { value: null, unresolved: true, reason: "Not shown", source_sheet: null, certainty: null };
}

function makeEnvelope(overrides: Partial<ExtractedEnvelope> = {}): ExtractedEnvelope {
  return {
    wall_insulation_r_value: emptyField(),
    ceiling_insulation_r_value: emptyField(),
    floor_insulation_r_value: emptyField(),
    window_type: emptyField(),
    window_count: emptyField(),
    foundation_type: emptyField(),
    ceiling_height_ft: emptyField(),
    attic_construction_type: emptyField(),
    exterior_wall_stud_size: emptyField(),
    exterior_wall_stud_spacing_in: emptyField(),
    exterior_wall_sheathing: emptyField(),
    exterior_wall_exterior_finish: emptyField(),
    duct_insulation_spec: emptyField(),
    duct_minimum_diameter_in: emptyField(),
    hvac_equipment_location: emptyField(),
    ...overrides,
  };
}

function makeSheet(page: number, name: string, classification: ExtractedSheet["classification"] = "other"): ExtractedSheet {
  return {
    name,
    sheetNumber: name,
    sheetTitle: name,
    classification,
    classificationConfidence: 0.95,
    page_number: page,
    printed_scale_text: classification === "floor_plan" ? '1/4" = 1\'-0"' : null,
    all_printed_scale_texts: null,
    sourceAuthority: "unknown",
    revisionDate: null,
    revisionNote: null,
    ceiling_insulation_callout_text: null,
    frontAnchorPageEdge: null,
  };
}

function makeRoom(name: string, sourceSheet: string, area: number | null = 150): ExtractedRoom {
  return {
    name,
    floor_area_sqft: area,
    wall_north_len_ft: null,
    wall_south_len_ft: null,
    wall_east_len_ft: null,
    wall_west_len_ft: null,
    wall_front_len_ft: null,
    wall_rear_len_ft: null,
    wall_left_len_ft: null,
    wall_right_len_ft: null,
    wall_page_horizontal_len_ft: null,
    wall_page_vertical_len_ft: null,
    window_north_area_sqft: null,
    window_south_area_sqft: null,
    window_east_area_sqft: null,
    window_west_area_sqft: null,
    window_front_area_sqft: null,
    window_rear_area_sqft: null,
    window_left_area_sqft: null,
    window_right_area_sqft: null,
    window_count: null,
    windows: { value: null, unresolved: true, reason: null, certainty: null },
    door_count: null,
    ceiling_height_ft: 9,
    ceiling_height_ft_elevation_derived: null,
    room_label_text: name,
    source_sheet: sourceSheet,
    unresolved: false,
    reason: null,
    room_position: { x_norm: null, y_norm: null, width_norm: null, height_norm: null, unresolved: true, reason: null },
    duct_location: { value: null, unresolved: true, certainty: null },
    duct_insulation_r_value: { value: null, unresolved: true, certainty: null },
    duct_confidence: null,
    duct_source: null,
  };
}

function makeExtraction(overrides: Partial<DrawingExtraction> = {}): DrawingExtraction {
  return {
    orientation: { detected: false, description: null },
    sheets: [],
    building_envelope: makeEnvelope(),
    rooms: [],
    window_schedule: [],
    door_schedule: [],
    hvac_equipment: [],
    hvac_zoning: [],
    square_footage_summary: [],
    water_heaters: [],
    revisionConcern: null,
    ...overrides,
  };
}

async function createBlankPdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([612, 792]);
  }
  return Buffer.from(await doc.save());
}

describe("planPageChunks", () => {
  it("returns balanced contiguous ranges covering every page", () => {
    expect(planPageChunks(12, 5)).toEqual([
      { startPage: 1, endPage: 4 },
      { startPage: 5, endPage: 8 },
      { startPage: 9, endPage: 12 },
    ]);
    expect(planPageChunks(14, 5)).toEqual([
      { startPage: 1, endPage: 5 },
      { startPage: 6, endPage: 10 },
      { startPage: 11, endPage: 14 },
    ]);
    expect(planPageChunks(4, 5)).toEqual([{ startPage: 1, endPage: 4 }]);
  });
});

describe("slicePdfPages", () => {
  it("extracts the exact requested page slice into a valid PDF", async () => {
    const pdf = await createBlankPdf(12);
    const slice = await slicePdfPages(pdf, 5, 8);
    const loaded = await PDFDocument.load(slice);
    expect(loaded.getPageCount()).toBe(4);
  });
});

describe("normalizeChunkSheetPages", () => {
  it("remaps local 1..N page numbers to original document page numbers", () => {
    const chunk = makeExtraction({
      sheets: [makeSheet(1, "A-11", "elevation"), makeSheet(2, "A-12", "elevation")],
    });
    const normalized = normalizeChunkSheetPages(chunk, { startPage: 6, endPage: 7 });
    expect(normalized.sheets?.map((s) => s.page_number)).toEqual([6, 7]);
  });

  it("preserves page numbers that are already in original document coordinates", () => {
    const chunk = makeExtraction({
      sheets: [makeSheet(6, "A-11", "elevation"), makeSheet(7, "A-12", "elevation")],
    });
    const normalized = normalizeChunkSheetPages(chunk, { startPage: 6, endPage: 7 });
    expect(normalized.sheets?.map((s) => s.page_number)).toEqual([6, 7]);
  });
});

describe("findMissingPageNumbers & groupPagesIntoRanges", () => {
  it("identifies missing pages and groups them into bounded contiguous ranges", () => {
    const ext = makeExtraction({
      sheets: [makeSheet(1, "S-1"), makeSheet(2, "S-2"), makeSheet(5, "A-11")],
    });
    const missing = findMissingPageNumbers(ext, 7);
    expect(missing).toEqual([3, 4, 6, 7]);
    expect(groupPagesIntoRanges(missing, 5)).toEqual([
      { startPage: 3, endPage: 4 },
      { startPage: 6, endPage: 7 },
    ]);
  });
});

describe("mergeChunkExtractions", () => {
  it("merges sheets, orientation, envelope certainty, rooms across floors, and schedule tag counts", () => {
    const c1 = makeExtraction({
      orientation: { detected: false, description: null },
      sheets: [makeSheet(1, "S-1", "other"), makeSheet(2, "A-1", "floor_plan")],
      building_envelope: makeEnvelope({
        foundation_type: { value: "slab-on-grade", unresolved: false, reason: null, source_sheet: "S-1", certainty: "documented" },
        ceiling_insulation_r_value: { value: 30, unresolved: false, reason: null, source_sheet: "A-1", certainty: "documented" },
      }),
      rooms: [makeRoom("Living", "A-1", 320), makeRoom("Stairs", "A-1", 90)],
      window_schedule: [
        { mark: "A", size: "3050", description: "SH", quantity: 4, plan_tag_count: 2, elevation_tag_count: null, unresolved: false, reason: null },
      ],
    });
    const c2 = makeExtraction({
      orientation: { detected: true, description: "Front faces South per compass-labeled elevations." },
      sheets: [makeSheet(3, "A-1.1", "floor_plan"), makeSheet(4, "A-11", "elevation")],
      building_envelope: makeEnvelope({
        wall_insulation_r_value: { value: 13, unresolved: false, reason: null, source_sheet: "A-11", certainty: "documented" },
      }),
      rooms: [makeRoom("Bedroom 2", "A-1.1", 140), makeRoom("Stairs", "A-1.1", 88)],
      window_schedule: [
        { mark: "A", size: null, description: null, quantity: null, plan_tag_count: 2, elevation_tag_count: 4, unresolved: true, reason: null },
      ],
    });

    const merged = mergeChunkExtractions([c1, c2]);
    expect(merged.sheets?.map((s) => s.page_number)).toEqual([1, 2, 3, 4]);
    expect(merged.orientation.detected).toBe(true);
    expect(merged.orientation.description).toContain("Front faces South");
    expect(merged.building_envelope.foundation_type.value).toBe("slab-on-grade");
    expect(merged.building_envelope.ceiling_insulation_r_value.value).toBe(30);
    expect(merged.building_envelope.wall_insulation_r_value.value).toBe(13);
    // Stairs on A-1 and Stairs on A-1.1 must both survive
    expect(merged.rooms.map((r) => `${r.name}@${r.source_sheet}`)).toEqual([
      "Living@A-1",
      "Stairs@A-1",
      "Bedroom 2@A-1.1",
      "Stairs@A-1.1",
    ]);
    expect(merged.window_schedule).toHaveLength(1);
    expect(merged.window_schedule?.[0]).toMatchObject({
      mark: "A",
      size: "3050",
      quantity: 4,
      plan_tag_count: 4,
      elevation_tag_count: 4,
    });
  });

  it("flags peer documented envelope conflicts across chunks", () => {
    const c1 = makeExtraction({
      building_envelope: makeEnvelope({
        exterior_wall_exterior_finish: { value: "Board and batten", unresolved: false, reason: null, source_sheet: "A-11", certainty: "documented" },
      }),
    });
    const c2 = makeExtraction({
      building_envelope: makeEnvelope({
        exterior_wall_exterior_finish: { value: "6\" Hardi plank", unresolved: false, reason: null, source_sheet: "A-12", certainty: "documented" },
      }),
    });
    const merged = mergeChunkExtractions([c1, c2]);
    expect(merged.building_envelope.exterior_wall_exterior_finish.unresolved).toBe(true);
    expect(merged.building_envelope.exterior_wall_exterior_finish.certainty).toBe("conflict");
    expect(merged.building_envelope.exterior_wall_exterior_finish.reason).toContain("A-11");
    expect(merged.building_envelope.exterior_wall_exterior_finish.reason).toContain("A-12");
  });
});

describe("extractDrawingWithChunking", () => {
  it("runs single-pass for small PDFs when all pages are classified", async () => {
    const pdf = await createBlankPdf(3);
    let calls = 0;
    const outcome = await extractDrawingWithChunking({
      fileBuffer: pdf,
      isPdf: true,
      pageCount: 3,
      pdfPageTexts: [],
      knownOrientation: null,
      callModel: async (): Promise<ModelCallResult> => {
        calls++;
        return {
          stopReason: "end_turn",
          rawText: JSON.stringify(
            makeExtraction({
              sheets: [makeSheet(1, "A1"), makeSheet(2, "A2", "floor_plan"), makeSheet(3, "A3", "elevation")],
              rooms: [makeRoom("Living", "A2")],
            }),
          ),
        };
      },
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.chunked).toBe(false);
      expect(calls).toBe(1);
      expect(outcome.extraction.sheets).toHaveLength(3);
    }
  });

  it("falls back to chunked extraction when a small PDF hits max_tokens", async () => {
    const pdf = await createBlankPdf(4);
    const seenPrompts: string[] = [];
    const outcome = await extractDrawingWithChunking({
      fileBuffer: pdf,
      isPdf: true,
      pageCount: 4,
      pdfPageTexts: [],
      knownOrientation: null,
      callModel: async (input: ModelCallInput): Promise<ModelCallResult> => {
        seenPrompts.push(input.prompt);
        if (!input.prompt.includes("CHUNK SCOPE:")) {
          return { stopReason: "max_tokens", rawText: '{"rooms": [{"name": "Truncated' };
        }
        const m = input.prompt.match(/original pages (\d+)–(\d+)/);
        const start = Number(m![1]);
        const end = Number(m![2]);
        const sheets: ExtractedSheet[] = [];
        for (let p = start; p <= end; p++) sheets.push(makeSheet(p, `S-${p}`, "floor_plan"));
        return {
          stopReason: "end_turn",
          rawText: JSON.stringify(makeExtraction({ sheets, rooms: [makeRoom(`Room-${start}`, `S-${start}`)] })),
        };
      },
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.chunked).toBe(true);
      expect(outcome.extraction.sheets?.map((s) => s.page_number)).toEqual([1, 2, 3, 4]);
      expect(outcome.extraction.rooms).toHaveLength(2);
    }
  });

  it("proactively chunks large PDFs, recursively halves a truncated chunk, and retries missing pages", async () => {
    const pdf = await createBlankPdf(12);
    let skippedPage12Once = false;
    let truncatedRange1to4Once = false;

    const outcome = await extractDrawingWithChunking({
      fileBuffer: pdf,
      isPdf: true,
      pageCount: 12,
      pdfPageTexts: Array.from({ length: 12 }, (_, i) => ({ pageNumber: i + 1, text: `Text for page ${i + 1}` })),
      knownOrientation: null,
      chunkThresholdPages: 10,
      pagesPerChunk: 5,
      callModel: async (input: ModelCallInput): Promise<ModelCallResult> => {
        const m = input.prompt.match(/original pages (\d+)–(\d+)/);
        expect(m).not.toBeNull();
        const start = Number(m![1]);
        const end = Number(m![2]);

        // Simulate truncation on first attempt of 1..4 -> should recursively split into 1..2 and 3..4
        if (start === 1 && end === 4 && !truncatedRange1to4Once) {
          truncatedRange1to4Once = true;
          return { stopReason: "max_tokens", rawText: '{"sheets":[' };
        }

        const sheets: ExtractedSheet[] = [];
        for (let p = start; p <= end; p++) {
          // Simulate model dropping page 12 on the first pass -> should trigger targeted retry for page 12
          if (p === 12 && !skippedPage12Once) {
            skippedPage12Once = true;
            continue;
          }
          sheets.push(makeSheet(p, `P-${p}`, p === 3 ? "floor_plan" : "elevation"));
        }
        return {
          stopReason: "end_turn",
          rawText: JSON.stringify(makeExtraction({ sheets })),
        };
      },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.chunked).toBe(true);
      expect(outcome.extraction.sheets?.map((s) => s.page_number)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
      ]);
    }
  });

  it("fails loudly if a page is still missing after targeted retry", async () => {
    const pdf = await createBlankPdf(3);
    const outcome = await extractDrawingWithChunking({
      fileBuffer: pdf,
      isPdf: true,
      pageCount: 3,
      pdfPageTexts: [],
      knownOrientation: null,
      callModel: async (): Promise<ModelCallResult> => ({
        stopReason: "end_turn",
        rawText: JSON.stringify(makeExtraction({ sheets: [makeSheet(1, "A1"), makeSheet(2, "A2")] })),
      }),
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.stopReason).toBe("missing_sheets");
      expect(outcome.errorMessage).toContain("3");
    }
  });

  it("falls back to 2-pass metadata/rooms split when a single-page PDF hits max_tokens", async () => {
    const pdf = await createBlankPdf(1);
    const outcome = await extractDrawingWithChunking({
      fileBuffer: pdf,
      isPdf: true,
      pageCount: 1,
      pdfPageTexts: [],
      knownOrientation: null,
      callModel: async (input: ModelCallInput): Promise<ModelCallResult> => {
        if (input.prompt.includes("SPLIT PASS (1 of 2")) {
          return {
            stopReason: "end_turn",
            rawText: JSON.stringify(makeExtraction({ sheets: [makeSheet(1, "A-1", "floor_plan")] })),
          };
        }
        if (input.prompt.includes("SPLIT PASS (2 of 2")) {
          return {
            stopReason: "end_turn",
            rawText: JSON.stringify(makeExtraction({ rooms: [makeRoom("Kitchen", "A-1", 210)] })),
          };
        }
        return { stopReason: "max_tokens", rawText: '{"rooms":[' };
      },
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.extraction.sheets).toHaveLength(1);
      expect(outcome.extraction.rooms).toHaveLength(1);
      expect(outcome.extraction.rooms[0].name).toBe("Kitchen");
    }
  });
});
