// Re-read each floor-plan and elevation sheet as its own high-DPI image.
// The first pass still sees the whole PDF so it can index sheets; this
// second look is what actually reads room labels, tags and heights.
import type Anthropic from "@anthropic-ai/sdk";
import { renderPdfPageToPngDataUri } from "./floorPlanRender";
import { tilePngIfNeeded, VISION_SHEET_DPI } from "./sheetVisionTiles";
import type { DrawingExtraction, ExtractedRoom } from "./drawingExtraction";
import { roomNameKey } from "./roomMatch";

type SheetRead = {
  rooms?: Array<{
    name?: string;
    room_label_text?: string | null;
    ceiling_height_ft?: number | null;
    floor_area_sqft?: number | null;
  }>;
};

function dataUriToBuffer(dataUri: string): Buffer {
  return Buffer.from(dataUri.slice(dataUri.indexOf(",") + 1), "base64");
}

export async function rereadPlanAndElevationSheets(params: {
  anthropic: Anthropic;
  fileBuffer: Buffer;
  extraction: DrawingExtraction;
}): Promise<DrawingExtraction> {
  const { anthropic, fileBuffer, extraction } = params;
  const targets = (extraction.sheets ?? []).filter(
    (s) => (s.classification === "floor_plan" || s.classification === "elevation") && s.page_number != null,
  );
  if (targets.length === 0) return extraction;

  const rooms = extraction.rooms.map((r) => ({ ...r }));
  for (const sheet of targets) {
    try {
      const dataUri = await renderPdfPageToPngDataUri(fileBuffer, sheet.page_number!, VISION_SHEET_DPI);
      const tiles = await tilePngIfNeeded(dataUriToBuffer(dataUri));
      const content: Anthropic.Messages.ContentBlockParam[] = tiles.map((tile) => ({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: tile.png.toString("base64") },
      }));
      content.push({
        type: "text",
        text:
          `This is sheet ${sheet.name} (${sheet.classification}), page ${sheet.page_number}, rendered at ${VISION_SHEET_DPI} DPI` +
          (tiles.length > 1 ? ` and split into ${tiles.length} tiles` : "") +
          `. Read ONLY this sheet. Reply with JSON only: {"rooms":[{"name":string,"room_label_text":string|null,"ceiling_height_ft":number|null,"floor_area_sqft":number|null}]}. ` +
          `Transcribe each printed room label exactly. Do not invent rooms that are not labeled on this sheet.`,
      });
      const message = await anthropic.messages.create({
        model: "claude-sonnet-4-6",
        max_tokens: 4000,
        messages: [{ role: "user", content }],
      });
      const text = message.content.find((b) => b.type === "text");
      const raw = text && "text" in text ? text.text : "";
      const parsed = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, "")) as SheetRead;
      for (const found of parsed.rooms ?? []) {
        if (!found.name) continue;
        const key = roomNameKey(found.name);
        const idx = rooms.findIndex(
          (r) =>
            roomNameKey(r.name) === key &&
            (!r.source_sheet || r.source_sheet === sheet.name),
        );
        if (idx < 0) {
          rooms.push({
            name: found.name,
            floor_area_sqft: found.floor_area_sqft ?? null,
            room_label_text: found.room_label_text ?? found.name,
            ceiling_height_ft: found.ceiling_height_ft ?? null,
            source_sheet: sheet.name,
          } as ExtractedRoom);
          continue;
        }
        rooms[idx] = {
          ...rooms[idx],
          room_label_text: found.room_label_text ?? rooms[idx].room_label_text ?? found.name,
          ceiling_height_ft: found.ceiling_height_ft ?? rooms[idx].ceiling_height_ft,
          source_sheet: rooms[idx].source_sheet ?? sheet.name,
        };
      }
    } catch (err) {
      console.error("high-DPI sheet reread failed", sheet.name, err);
    }
  }
  return { ...extraction, rooms };
}
