import { PDFDocument, PDFName, PDFNumber, rgb } from 'pdf-lib';
import type { DeviceType } from '../shared/messages';
import { LayoutPlan, Settings, hexToRgb01, pdfPageGeometry } from '../shared/geometry';

export interface PageRecord {
  artboardId: string;
  name: string;
  device: DeviceType;
  seq: number;
  layout: LayoutPlan;
  /** jpg[section][tile] – same indices as layout.sections[i].tiles[j] */
  jpg: Uint8Array[][];
}

/**
 * One PDF page per original artboard. All sections of an artboard are drawn on
 * that single page. 1 design px = 1 PDF point; pages beyond Acrobat's 14,400
 * unit limit keep their physical size through /UserUnit (content is never
 * resampled, cropped or shrunk).
 */
export async function buildPdf(
  pages: PageRecord[],
  s: Pick<Settings, 'background' | 'strokeColor' | 'strokeWidth'>,
  onProgress?: (done: number, total: number, name: string) => void,
  isCancelled?: () => boolean,
): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error('There are no generated MLR pages to export.');
  const doc = await PDFDocument.create();
  doc.setTitle('MLR Submission');
  doc.setProducer('MLR Page Creator');
  doc.setCreator('MLR Page Creator');

  const bg = hexToRgb01(s.background);
  const stroke = hexToRgb01(s.strokeColor);
  const sw = s.strokeWidth;

  for (let i = 0; i < pages.length; i++) {
    if (isCancelled?.()) throw new Error('PDF export cancelled.');
    const rec = pages[i];
    const L = rec.layout;
    onProgress?.(i, pages.length, rec.name);
    const g = pdfPageGeometry(L.mlrWidth, L.mlrHeight);
    const page = doc.addPage([g.mediaWidth, g.mediaHeight]);
    if (g.userUnit !== 1) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(g.userUnit));

    // px (top-left origin) -> PDF user space (bottom-left origin)
    const rect = (x: number, top: number, w: number, h: number) => ({
      x: x * g.scale,
      y: g.mediaHeight - (top + h) * g.scale,
      width: w * g.scale,
      height: h * g.scale,
    });

    page.drawRectangle({ ...rect(0, 0, L.mlrWidth, L.mlrHeight), color: rgb(bg.r, bg.g, bg.b) });

    for (const sec of L.sections) {
      for (let t = 0; t < sec.tiles.length; t++) {
        const tile = sec.tiles[t];
        const bytes = rec.jpg[sec.index]?.[t];
        if (!bytes) throw new Error(`"${rec.name}": missing image data for section ${sec.index + 1}, tile ${t + 1}.`);
        const img = await doc.embedJpg(bytes); // embedded as-is: no re-compression
        page.drawImage(img, rect(sec.pageX + tile.x, sec.pageY + tile.y, tile.width, tile.height));
      }
      if (sw > 0) {
        // Border sits OUTSIDE the image so page dimensions are unaffected.
        const c = rgb(stroke.r, stroke.g, stroke.b);
        const x0 = sec.pageX - sw;
        const y0 = sec.pageY - sw;
        const w = sec.width + 2 * sw;
        const h = sec.height + 2 * sw;
        page.drawRectangle({ ...rect(x0, y0, w, sw), color: c }); // top
        page.drawRectangle({ ...rect(x0, y0 + h - sw, w, sw), color: c }); // bottom
        page.drawRectangle({ ...rect(x0, y0 + sw, sw, sec.height), color: c }); // left
        page.drawRectangle({ ...rect(x0 + w - sw, y0 + sw, sw, sec.height), color: c }); // right
      }
    }
    await new Promise((r) => setTimeout(r, 0)); // keep the UI responsive
  }
  onProgress?.(pages.length, pages.length, '');
  return doc.save();
}
