/** Figma output for the website audit: Sitemap Audit, Page Inventory and the "Website Screens" cards. Never touches other pages. */
import { hexToRgb01 } from '../shared/geometry';
import { ROW_HEADERS, SUMMARY_LABELS, SUMMARY_TITLES, rowCells } from '../shared/inventory';
import type { Inventory } from '../shared/inventory';
import { BOX, STATUS_STYLE, SitemapLayout } from '../shared/site';
import { getOrCreateOutputPage } from './outputGenerator';

export const SITEMAP_PAGE = 'Sitemap Audit & Page Inventory';
export const INVENTORY_PAGE = SITEMAP_PAGE; // one Figma page holds both reports
export const SCREENS_PAGE = 'Website Screens';
const KIND = 'mlrKind';
const FONT_R: FontName = { family: 'Inter', style: 'Regular' };
const FONT_B: FontName = { family: 'Inter', style: 'Bold' };
const rgb = (hex: string) => hexToRgb01(hex);
const solid = (hex: string): Paint[] => [{ type: 'SOLID', color: rgb(hex) }];

async function fonts() {
  await figma.loadFontAsync(FONT_R);
  await figma.loadFontAsync(FONT_B);
}
function text(parent: ChildrenMixin, s: string, x: number, y: number, size: number, o: { bold?: boolean; color?: string; width?: number } = {}): TextNode {
  const t = figma.createText();
  parent.appendChild(t);
  t.fontName = o.bold ? FONT_B : FONT_R;
  t.fontSize = size;
  t.fills = solid(o.color ?? '#1A1A1A');
  t.characters = s;
  if (o.width) { t.textAutoResize = 'HEIGHT'; t.resize(o.width, t.height); }
  t.x = x; t.y = y;
  return t;
}
function clip(s: string, n: number) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
/** Sitemap Audit on top, Page Inventory below it, on the same page. */
function stackReports(page: PageNode) {
  let y = 0;
  for (const kind of ['sitemap', 'inventory']) {
    for (const c of page.children) if (c.getPluginData(KIND) === kind) { c.x = 0; c.y = y; y += c.height + 400; }
  }
}
function removeOwn(page: PageNode, kind: string) {
  for (const c of [...page.children]) if (c.getPluginData(KIND) === kind) c.remove();
}

const STATUS = STATUS_STYLE;

export async function createSitemapAudit(layout: SitemapLayout, host: string): Promise<{ pageId: string; nodes: number }> {
  await fonts();
  const page = await getOrCreateOutputPage(SITEMAP_PAGE);
  removeOwn(page, 'sitemap');
  const root = figma.createFrame();
  page.appendChild(root);
  root.name = `Sitemap Audit – ${host}`;
  root.setPluginData(KIND, 'sitemap');
  root.resize(Math.max(layout.width, 1400), Math.max(layout.height + 160, 600));
  root.fills = solid('#F7F8FA');
  root.clipsContent = false;
  root.x = 0; root.y = 0;
  text(root, `Sitemap Audit – ${host}`, BOX.pad, 20, 30, { bold: true });
  // legend
  let lx = BOX.pad + 520;
  for (const k of ['normal', 'orphan', 'broken', 'redirect', 'external']) {
    const sw = figma.createRectangle(); root.appendChild(sw); sw.resize(22, 22); sw.x = lx; sw.y = 28; sw.fills = solid(STATUS[k].fill); sw.strokes = solid(STATUS[k].stroke); sw.strokeWeight = 3; sw.cornerRadius = 4;
    text(root, STATUS[k].label, lx + 30, 28, 14); lx += 190;
  }
  for (const g of layout.groups) text(root, g.title, g.x, g.y + 18, 18, { bold: true, color: '#444444' });
  // connectors (plain vector lines – connectors only exist in FigJam)
  for (const poly of layout.lines) {
    const v = figma.createVector();
    root.appendChild(v);
    v.name = 'Connector';
    v.vectorPaths = [{ windingRule: 'NONE', data: `M ${poly[0].x1} ${poly[0].y1} L ${poly[0].x2} ${poly[0].y2} L ${poly[1].x2} ${poly[1].y2} L ${poly[2].x2} ${poly[2].y2}` }];
    v.strokes = solid('#8A94A6'); v.strokeWeight = 2; v.fills = [];
  }
  for (const n of layout.nodes) {
    const st = STATUS[n.status] ?? STATUS.normal;
    const f = figma.createFrame();
    root.appendChild(f);
    f.name = n.name;
    f.resize(n.w, n.h); f.x = n.x; f.y = n.y;
    f.fills = solid(st.fill); f.strokes = solid(st.stroke); f.strokeWeight = 3; f.cornerRadius = 8; f.clipsContent = true;
    f.setPluginData('mlrUrl', n.url);
    text(f, clip(n.name, 34), 14, 12, 18, { bold: true, width: n.w - 28 });
    text(f, clip(n.sub, 44), 14, 44, 13, { color: '#555555', width: n.w - 28 });
  }
  stackReports(page);
  figma.viewport.scrollAndZoomIntoView([root]);
  return { pageId: page.id, nodes: layout.nodes.length };
}

export async function createInventoryPage(inv: Inventory, host: string): Promise<{ pageId: string; rows: number }> {
  await fonts();
  const page = await getOrCreateOutputPage(INVENTORY_PAGE);
  removeOwn(page, 'inventory');
  const root = figma.createFrame();
  page.appendChild(root);
  root.name = `Page Inventory – ${host}`;
  root.setPluginData(KIND, 'inventory');
  root.fills = solid('#FFFFFF');
  const W = 2400;
  let y = 60;
  text(root, `Page Inventory – ${host}`, 60, y, 36, { bold: true }); y += 70;
  // summary blocks
  const colW = (W - 120) / 4;
  SUMMARY_LABELS.forEach((block, bi) => {
    const x = 60 + bi * colW;
    text(root, SUMMARY_TITLES[bi], x, y, 20, { bold: true });
    let by = y + 40;
    for (const [label, key] of block) {
      text(root, label, x, by, 15, { color: '#555555' });
      text(root, clip(String(inv.summary[key]), 36), x + 230, by, 15, { bold: true });
      by += 28;
    }
  });
  y += 40 + 9 * 28 + 40;
  // table
  const widths = [300, 560, 140, 260, 110, 150, 150, 150, 120];
  const sum = widths.reduce((a, b) => a + b, 0);
  const rowH = 36;
  const header = figma.createRectangle(); root.appendChild(header); header.resize(sum, rowH); header.x = 60; header.y = y; header.fills = solid('#1F2937');
  let cx = 60;
  ROW_HEADERS.forEach((h, i) => { text(root, h, cx + 8, y + 9, 14, { bold: true, color: '#FFFFFF' }); cx += widths[i]; });
  y += rowH;
  inv.rows.forEach((r, ri) => {
    if (ri % 2 === 1) { const z = figma.createRectangle(); root.appendChild(z); z.resize(sum, rowH); z.x = 60; z.y = y; z.fills = solid('#F3F4F6'); z.name = 'Row band'; }
    let x = 60;
    rowCells(r).forEach((c, i) => {
      const bad = (i >= 5 && i <= 7 && c !== 'captured') || (i === 4 && /^(4|5)\d\d$|error/.test(c));
      text(root, clip(c, Math.floor(widths[i] / 8.2)), x + 8, y + 9, 13, { color: bad ? '#D12A2A' : '#1A1A1A' });
      x += widths[i];
    });
    y += rowH;
  });
  root.resize(W, y + 60);
  stackReports(page);
  figma.viewport.scrollAndZoomIntoView([root]);
  return { pageId: page.id, rows: inv.rows.length };
}

// ---------------- Website Screens cards ----------------
export interface CardInfo { stateKind?: string; pageName: string; url: string; device: string; shotType: string; state: string; captured: string; fileName: string }
const CARD_KIND = 'webscreen';
export async function wrapScreenCard(page: PageNode, imageFrame: FrameNode, info: CardInfo, key: string, n: number): Promise<FrameNode> {
  await fonts();
  const card = figma.createFrame();
  page.appendChild(card);
  card.name = info.fileName.replace(/\.png$/, '');
  card.layoutMode = 'VERTICAL';
  card.primaryAxisSizingMode = 'AUTO';
  card.counterAxisSizingMode = 'AUTO';
  card.itemSpacing = 24;
  card.paddingLeft = card.paddingRight = card.paddingTop = card.paddingBottom = 32;
  card.fills = solid('#FFFFFF');
  card.setPluginData(KIND, CARD_KIND);
  card.setPluginData('mlrKey', key);
  card.setPluginData('mlrN', String(n));
  card.setPluginData('webDevice', info.device);
  card.setPluginData('webGroup', screenGroup(info.device, info.stateKind ?? 'default'));
  const head = figma.createFrame();
  card.appendChild(head);
  head.name = 'Details';
  head.layoutMode = 'VERTICAL';
  head.primaryAxisSizingMode = 'AUTO';
  head.counterAxisSizingMode = 'AUTO';
  head.itemSpacing = 6;
  head.fills = [];
  const lines: [string, boolean, number][] = [
    [info.pageName, true, 28], [info.url, false, 18], [`Device: ${info.device}  ·  Type: ${info.shotType}${info.state && info.state !== 'Default' ? '  ·  ' + info.state : ''}`, false, 18], [`Captured: ${info.captured}  ·  ${info.fileName}`, false, 16],
  ];
  for (const [s, bold, size] of lines) {
    const t = figma.createText();
    head.appendChild(t);
    t.fontName = bold ? FONT_B : FONT_R; t.fontSize = size; t.fills = solid(bold ? '#111111' : '#555555'); t.characters = clip(s, 160);
  }
  card.appendChild(imageFrame);
  imageFrame.x = 0; imageFrame.y = 0;
  return card;
}
const POPUPS = ['popup', 'cookie', 'lightbox'];
const GROUPS = ['Desktop', 'Tablet', 'Mobile', 'Popups & Modals', 'Interactions'];
export function screenGroup(device: string, stateKind: string): string {
  if (stateKind === 'default' || stateKind === 'viewport') return device === 'tablet' ? 'Tablet' : device === 'mobile' ? 'Mobile' : 'Desktop';
  return POPUPS.includes(stateKind) ? 'Popups & Modals' : 'Interactions';
}
/** ONE page: every screenshot of every device, popups and interactions – in labelled bands (Desktop, Tablet, Mobile, Popups & Modals, Interactions). */
export function layoutScreensPage(page: PageNode, maxRowWidth = 24000): void {
  for (const c of [...page.children]) if (c.getPluginData(KIND) === 'webscreen-label') c.remove();
  const cards = page.children.filter((c): c is FrameNode => c.type === 'FRAME' && c.getPluginData(KIND) === CARD_KIND).sort((a, b) => Number(a.getPluginData('mlrN')) - Number(b.getPluginData('mlrN')));
  let y = 0;
  for (const g of GROUPS) {
    const list = cards.filter((c) => (c.getPluginData('webGroup') || 'Desktop') === g);
    if (!list.length) continue;
    const label = figma.createText(); page.appendChild(label);
    label.fontName = FONT_B; label.fontSize = 72; label.fills = solid('#111111'); label.characters = `${g} (${list.length})`;
    label.setPluginData(KIND, 'webscreen-label'); label.x = 0; label.y = y; y += 200;
    let x = 0, rowH = 0;
    for (const c of list) {
      if (x > 0 && x + c.width > maxRowWidth) { x = 0; y += rowH + 400; rowH = 0; }
      c.x = x; c.y = y;
      x += c.width + 400; rowH = Math.max(rowH, c.height);
    }
    y += rowH + 800;
  }
}
export const isScreenCard = (n: SceneNode) => n.getPluginData(KIND) === CARD_KIND;
