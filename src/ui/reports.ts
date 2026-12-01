/** PDF reports drawn directly with pdf-lib: Sitemap Audit and Page Inventory. */
import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { ROW_HEADERS, SUMMARY_LABELS, SUMMARY_TITLES, rowCells } from '../shared/inventory';
import type { Inventory } from '../shared/inventory';
import { STATUS_STYLE, SitemapLayout } from '../shared/site';

const clean = (s: string) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const hex = (h: string) => { const n = parseInt(h.slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
function fit(font: PDFFont, s: string, size: number, width: number): string {
  s = clean(s);
  if (font.widthOfTextAtSize(s, size) <= width) return s;
  while (s.length > 1 && font.widthOfTextAtSize(s + '...', size) > width) s = s.slice(0, -1);
  return s + '...';
}

export async function sitemapPdf(layout: SitemapLayout, host: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sc = Math.min(1, 14000 / Math.max(layout.width, layout.height + 120));
  const W = Math.max(400, layout.width * sc), H = Math.max(300, (layout.height + 120) * sc);
  const page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: hex('#F7F8FA') });
  const X = (x: number) => x * sc, Y = (y: number) => H - y * sc;
  page.drawText(clean(`Sitemap Audit - ${host}`), { x: X(80), y: Y(70), size: 30 * sc, font: bold, color: hex('#1A1A1A') });
  let lx = 560;
  for (const k of ['normal', 'orphan', 'broken', 'redirect', 'external']) {
    const st = STATUS_STYLE[k];
    page.drawRectangle({ x: X(lx), y: Y(60), width: 22 * sc, height: 22 * sc, color: hex(st.fill), borderColor: hex(st.stroke), borderWidth: 2 * sc });
    page.drawText(st.label, { x: X(lx + 30), y: Y(54), size: 14 * sc, font: reg, color: hex('#333333') });
    lx += 190;
  }
  for (const g of layout.groups) page.drawText(clean(g.title), { x: X(g.x), y: Y(g.y + 36), size: 18 * sc, font: bold, color: hex('#444444') });
  for (const poly of layout.lines) for (const l of poly) page.drawLine({ start: { x: X(l.x1), y: Y(l.y1) }, end: { x: X(l.x2), y: Y(l.y2) }, thickness: 2 * sc, color: hex('#8A94A6') });
  for (const n of layout.nodes) {
    const st = STATUS_STYLE[n.status] ?? STATUS_STYLE.normal;
    page.drawRectangle({ x: X(n.x), y: Y(n.y + n.h), width: n.w * sc, height: n.h * sc, color: hex(st.fill), borderColor: hex(st.stroke), borderWidth: 3 * sc });
    page.drawText(fit(bold, n.name, 18 * sc, (n.w - 28) * sc), { x: X(n.x + 14), y: Y(n.y + 34), size: 18 * sc, font: bold, color: hex('#1A1A1A') });
    page.drawText(fit(reg, n.sub, 13 * sc, (n.w - 28) * sc), { x: X(n.x + 14), y: Y(n.y + 60), size: 13 * sc, font: reg, color: hex('#555555') });
  }
  return doc.save();
}

export async function inventoryPdf(inv: Inventory, host: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const PW = 842, PH = 595, M = 36;
  let page: PDFPage = doc.addPage([PW, PH]);
  let y = PH - M;
  page.drawText(clean(`Page Inventory - ${host}`), { x: M, y: y - 18, size: 20, font: bold });
  y -= 50;
  const colW = (PW - 2 * M) / 4;
  SUMMARY_LABELS.forEach((block, bi) => {
    const x = M + bi * colW;
    page.drawText(SUMMARY_TITLES[bi], { x, y, size: 11, font: bold });
    let by = y - 18;
    for (const [label, key] of block) {
      page.drawText(clean(label), { x, y: by, size: 8.5, font: reg, color: rgb(0.35, 0.35, 0.35) });
      page.drawText(fit(bold, String(inv.summary[key]), 8.5, colW - 110), { x: x + 105, y: by, size: 8.5, font: bold });
      by -= 14;
    }
  });
  y -= 18 + 9 * 14 + 20;
  const widths = [120, 250, 60, 90, 40, 62, 62, 62, 50].map((w) => (w * (PW - 2 * M)) / 796);
  const head = () => {
    page.drawRectangle({ x: M, y: y - 4, width: PW - 2 * M, height: 16, color: rgb(0.12, 0.16, 0.22) });
    let x = M;
    ROW_HEADERS.forEach((h, i) => { page.drawText(h, { x: x + 3, y: y, size: 7.5, font: bold, color: rgb(1, 1, 1) }); x += widths[i]; });
    y -= 17;
  };
  head();
  inv.rows.forEach((r, ri) => {
    if (y < M + 14) { page = doc.addPage([PW, PH]); y = PH - M; head(); }
    if (ri % 2) page.drawRectangle({ x: M, y: y - 4, width: PW - 2 * M, height: 14, color: rgb(0.95, 0.96, 0.97) });
    let x = M;
    rowCells(r).forEach((c, i) => {
      const bad = (i >= 5 && i <= 7 && c !== 'captured') || (i === 4 && /^(4|5)\d\d$|error/.test(c));
      page.drawText(fit(reg, c, 7, widths[i] - 6), { x: x + 3, y, size: 7, font: reg, color: bad ? rgb(0.82, 0.16, 0.16) : rgb(0.1, 0.1, 0.1) });
      x += widths[i];
    });
    y -= 14;
  });
  return doc.save();
}
