// High-DPI sheet images for vision. A 16-page PDF is read by the model
// at about 37 DPI; one floor-plan or elevation sheet rendered on its own
// stays readable. Oversized sheets are tiled so no image exceeds the
// vision model's practical pixel ceiling.
import sharp from "sharp";

export const VISION_SHEET_DPI = 150;
export const VISION_MAX_EDGE_PX = 4000;
export const VISION_MAX_BYTES = 4_500_000;

export type VisionTile = { png: Buffer; x0: number; y0: number; x1: number; y1: number };

export function pagePixelSize(widthPt: number, heightPt: number, dpi = VISION_SHEET_DPI): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round((widthPt / 72) * dpi)),
    height: Math.max(1, Math.round((heightPt / 72) * dpi)),
  };
}

export function tileGrid(width: number, height: number, maxEdge = VISION_MAX_EDGE_PX): { cols: number; rows: number } {
  return {
    cols: Math.max(1, Math.ceil(width / maxEdge)),
    rows: Math.max(1, Math.ceil(height / maxEdge)),
  };
}

export async function tilePngIfNeeded(png: Buffer, maxEdge = VISION_MAX_EDGE_PX, maxBytes = VISION_MAX_BYTES): Promise<VisionTile[]> {
  const image = sharp(png);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const { cols, rows } = tileGrid(width, height, maxEdge);
  if (cols === 1 && rows === 1 && png.length <= maxBytes) {
    return [{ png, x0: 0, y0: 0, x1: 1, y1: 1 }];
  }
  const tiles: VisionTile[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const left = Math.round((col / cols) * width);
      const top = Math.round((row / rows) * height);
      const tileW = Math.round(((col + 1) / cols) * width) - left;
      const tileH = Math.round(((row + 1) / rows) * height) - top;
      const tile = await sharp(png).extract({ left, top, width: tileW, height: tileH }).png().toBuffer();
      tiles.push({
        png: tile,
        x0: left / width,
        y0: top / height,
        x1: (left + tileW) / width,
        y1: (top + tileH) / height,
      });
    }
  }
  return tiles;
}
