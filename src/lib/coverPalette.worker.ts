import { extractPalette } from "./colors";

self.onmessage = ({ data }: MessageEvent<{ id: number; bitmap: ImageBitmap }>) => {
  const { id, bitmap } = data;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas context");
    context.drawImage(bitmap, 0, 0);
    self.postMessage({ id, palette: extractPalette(canvas) });
  } catch {
    self.postMessage({ id, palette: null });
  } finally {
    bitmap.close();
  }
};
