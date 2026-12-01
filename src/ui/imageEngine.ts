/** Image Processing Engine: PNG decode -> exact crop -> JPG (Canvas). Runs in the UI iframe. */

const sources = new Map<string, ImageBitmap>();
/** A tall screenshot delivered as vertically stacked PNG chunks (each <= 8000 px high). */
interface Chunked { width: number; height: number; parts: { y: number; bmp: ImageBitmap }[] }
const chunked = new Map<string, Chunked>();

export async function loadChunked(id: string, pngs: Uint8Array[]): Promise<void> {
  releaseSource(id);
  const parts: Chunked['parts'] = [];
  let y = 0;
  let width = 0;
  try {
    for (const png of pngs) {
      const bmp = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
      parts.push({ y, bmp });
      y += bmp.height;
      width = Math.max(width, bmp.width);
    }
  } catch (e) {
    parts.forEach((p) => p.bmp.close());
    throw e;
  }
  chunked.set(id, { width, height: y, parts });
}

export async function loadSource(id: string, png: Uint8Array): Promise<void> {
  releaseSource(id);
  const bmp = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
  sources.set(id, bmp);
}

export function releaseSource(id: string): void {
  const b = sources.get(id);
  if (b) {
    b.close();
    sources.delete(id);
  }
  const c = chunked.get(id);
  if (c) {
    c.parts.forEach((p) => p.bmp.close());
    chunked.delete(id);
  }
}

export function releaseAllSources(): void {
  for (const id of [...Array.from(sources.keys()), ...Array.from(chunked.keys())]) releaseSource(id);
}

/**
 * Crops [srcX,srcY,width,height] out of a loaded source at 1:1 (no resampling,
 * smoothing disabled), flattens onto the background colour and encodes a JPG.
 */
export async function encodeTile(
  sourceId: string,
  srcX: number,
  srcY: number,
  width: number,
  height: number,
  quality: number,
  background: string,
): Promise<Uint8Array> {
  const bmp = sources.get(sourceId);
  const ch = chunked.get(sourceId);
  if (!bmp && !ch) throw new Error('Internal error: image source was not loaded.');
  const sw = bmp ? bmp.width : ch!.width;
  const sh = bmp ? bmp.height : ch!.height;
  if (srcX < 0 || srcY < 0 || srcX + width > sw || srcY + height > sh) {
    throw new Error(
      `Crop ${width}×${height} at ${srcX},${srcY} is outside the exported image (${sw}×${sh}); refusing to guess.`,
    );
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable (possible memory pressure).');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = background; // transparent areas become the background colour
  ctx.fillRect(0, 0, width, height);
  if (bmp) ctx.drawImage(bmp, srcX, srcY, width, height, 0, 0, width, height);
  else {
    // draw only the part of every chunk that overlaps the requested rows
    for (const p of ch!.parts) {
      const top = Math.max(srcY, p.y);
      const bottom = Math.min(srcY + height, p.y + p.bmp.height);
      if (bottom <= top) continue;
      ctx.drawImage(p.bmp, srcX, top - p.y, width, bottom - top, 0, top - srcY, width, bottom - top);
    }
  }
  const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality / 100));
  canvas.width = canvas.height = 0; // free backing store promptly
  if (!blob) throw new Error('JPG encoding failed (the canvas could not be allocated – likely out of memory).');
  return new Uint8Array(await blob.arrayBuffer());
}
