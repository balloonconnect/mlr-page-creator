import { LayoutPlan, Settings, hexToRgb01, pad2 } from '../shared/geometry';
import type { DeviceType } from '../shared/messages';
import { sortDesktopFirst } from '../shared/ordering';
import { OUTPUT_PAGE_NAME } from './scanner';

const PLUGIN_KEY = 'mlrSourceId';
const ROW_GAP = 2000;
const GRID_GAP = 1000;

export async function getOrCreateOutputPage(name: string = OUTPUT_PAGE_NAME): Promise<PageNode> {
  let page = figma.root.children.find((p) => p.name === name);
  if (!page) {
    page = figma.createPage();
    page.name = name;
  }
  await page.loadAsync();
  return page;
}

export function findOutputPage(): PageNode | undefined {
  return figma.root.children.find((p) => p.name === OUTPUT_PAGE_NAME);
}

export function outputFrameName(artboardName: string): string {
  return `${artboardName} – MLR`;
}

/** Existing generated frames for these artboards (matched by stored id OR name). */
export async function findExisting(ids: string[], names: Map<string, string>): Promise<SceneNode[]> {
  const page = findOutputPage();
  if (!page) return [];
  await page.loadAsync();
  const wantedNames = new Set(ids.map((id) => outputFrameName(names.get(id) ?? '')));
  return page.children.filter((c) => {
    const src = c.getPluginData(PLUGIN_KEY);
    return (src && ids.includes(src)) || (c.type === 'FRAME' && wantedNames.has(c.name));
  });
}

function nextY(page: PageNode): number {
  let y = 0;
  let any = false;
  for (const c of page.children) {
    any = true;
    y = Math.max(y, c.y + c.height);
  }
  return any ? y + ROW_GAP : 0;
}

export interface TileImage {
  section: number;
  tile: number;
  jpg: Uint8Array;
}

/**
 * Builds the editable MLR frame:
 *   "<name> – MLR"  (white, mlrWidth x mlrHeight)
 *     "Section 01" … (clipped frame, black OUTSIDE stroke, tiles as image rectangles)
 * Original nodes are never touched.
 */
export function createOutputFrame(
  page: PageNode,
  artboardId: string,
  artboardName: string,
  layout: LayoutPlan,
  images: TileImage[],
  s: Settings,
  device: DeviceType,
  seq: number,
  opts?: { frameName?: string; data?: Record<string, string>; sectionNames?: string[] },
): FrameNode {
  const y = nextY(page); // computed before the new frame exists
  const frame = figma.createFrame();
  page.appendChild(frame);
  frame.name = opts?.frameName ?? outputFrameName(artboardName);
  frame.resize(layout.mlrWidth, layout.mlrHeight);
  frame.x = 0;
  frame.y = y;
  frame.fills = [{ type: 'SOLID', color: hexToRgb01(s.background) }];
  frame.clipsContent = true;
  frame.setPluginData(PLUGIN_KEY, artboardId);
  frame.setPluginData('mlrDevice', device);
  frame.setPluginData('mlrSeq', String(seq));
  for (const k of Object.keys(opts?.data ?? {})) frame.setPluginData(k, opts!.data![k]);

  const stroke: Paint[] = [{ type: 'SOLID', color: hexToRgb01(s.strokeColor) }];
  for (const sec of layout.sections) {
    const secFrame = figma.createFrame();
    frame.appendChild(secFrame);
    secFrame.name = opts?.sectionNames?.[sec.index] ?? `Section ${pad2(sec.index + 1)}`;
    secFrame.resize(sec.width, sec.height);
    secFrame.x = sec.pageX;
    secFrame.y = sec.pageY;
    secFrame.fills = [];
    secFrame.clipsContent = true;
    if (s.strokeWidth > 0) {
      secFrame.strokes = stroke;
      secFrame.strokeAlign = 'OUTSIDE';
      secFrame.strokeWeight = s.strokeWidth;
    } else secFrame.strokes = [];

    for (const t of sec.tiles) {
      const img = images.find((i) => i.section === sec.index && i.tile === sec.tiles.indexOf(t));
      if (!img) throw new Error(`Missing image data for section ${sec.index + 1}, tile ${sec.tiles.indexOf(t) + 1}.`);
      const rect = figma.createRectangle();
      secFrame.appendChild(rect);
      rect.name = sec.tiles.length === 1 ? 'Image' : `Tile r${t.row + 1} c${t.col + 1}`;
      rect.resize(t.width, t.height);
      rect.x = t.x;
      rect.y = t.y;
      rect.strokes = [];
      rect.fills = [{ type: 'IMAGE', imageHash: figma.createImage(img.jpg).hash, scaleMode: 'FILL' }];
    }
  }
  return frame;
}

export function removeNodes(nodes: SceneNode[]): void {
  for (const n of nodes) if (!n.removed) n.remove();
}

/**
 * Row 1: all desktop MLR frames left -> right. Row 2: all mobile MLR frames left -> right.
 * Inside a row the original artboard sequence is kept. Only frames this plugin created are moved.
 */
export function layoutOutputPage(page: PageNode): void {
  const items = page.children
    .filter((c): c is FrameNode => c.type === 'FRAME' && c.getPluginData(PLUGIN_KEY) !== '')
    .map((node) => ({
      node,
      device: (node.getPluginData('mlrDevice') === 'mobile' ? 'mobile' : node.getPluginData('mlrDevice') === 'tablet' ? 'tablet' : 'desktop') as DeviceType,
      seq: Number(node.getPluginData('mlrSeq')) || 0,
    }));
  const ordered = sortDesktopFirst(items, (i) => i);
  let y = 0;
  for (const dev of ['desktop', 'tablet', 'mobile'] as DeviceType[]) {
    const row = ordered.filter((i) => i.device === dev);
    if (row.length === 0) continue;
    let x = 0;
    let rowH = 0;
    for (const i of row) {
      i.node.x = x;
      i.node.y = y;
      x += i.node.width + GRID_GAP;
      rowH = Math.max(rowH, i.node.height);
    }
    y += rowH + GRID_GAP;
  }
}

// ====================================================================
// Live Website to MLR: output on its own page, grouped in Figma Sections
// ====================================================================
const WEB_GROUPS = ['Desktop', 'Tablet', 'Mobile', 'Interaction States'] as const;

/** Previously generated website frames (anywhere on the page, also inside sections) with these keys. */
export async function findExistingWeb(page: PageNode | undefined, keys: Set<string>): Promise<SceneNode[]> {
  if (!page) return [];
  await page.loadAsync();
  return page.findAll((n) => n.type === 'FRAME' && keys.has(n.getPluginData('mlrKey')));
}

/**
 * Sections "Desktop", "Mobile", "Interaction States" (top to bottom); inside each section the frames
 * are placed by their MLR number in rows of at most `perRow`. Only frames made by this module are moved.
 */
export function layoutWebPage(page: PageNode, perRow = 5): void {
  const frames = page.findAll((n) => n.type === 'FRAME' && n.getPluginData('mlrKind') === 'web') as FrameNode[];
  let y = 0;
  for (const g of WEB_GROUPS) {
    const list = frames.filter((f) => f.getPluginData('mlrGroup') === g).sort((a, b) => Number(a.getPluginData('mlrN')) - Number(b.getPluginData('mlrN')));
    let sec = page.children.find((c): c is SectionNode => c.type === 'SECTION' && c.name === g);
    if (list.length === 0) continue;
    if (!sec) {
      sec = figma.createSection();
      sec.name = g;
      page.appendChild(sec);
    }
    const PAD = 400;
    const GAP = GRID_GAP;
    let x = PAD;
    let rowY = PAD;
    let rowH = 0;
    let maxX = 0;
    list.forEach((f, i) => {
      if (f.parent !== sec) sec!.appendChild(f);
      if (i > 0 && i % perRow === 0) {
        x = PAD;
        rowY += rowH + GAP;
        rowH = 0;
      }
      f.x = x;
      f.y = rowY;
      x += f.width + GAP;
      rowH = Math.max(rowH, f.height);
      maxX = Math.max(maxX, f.x + f.width);
    });
    sec.resizeWithoutConstraints(Math.max(maxX + PAD, 100), Math.max(rowY + rowH + PAD, 100));
    sec.x = 0;
    sec.y = y;
    y += sec.height + ROW_GAP;
  }
  // sections that became empty (all their frames were replaced) are removed
  for (const c of [...page.children]) if (c.type === 'SECTION' && (WEB_GROUPS as readonly string[]).includes(c.name) && c.children.length === 0) c.remove();
}

/** Website MLR pages (one per website page) in a single column, in page order. Only frames made by this module are moved. */
export function layoutFlowPages(page: PageNode): void {
  const frames = page.children.filter((c): c is FrameNode => c.type === 'FRAME' && c.getPluginData('mlrKind') === 'web').sort((a, b) => Number(a.getPluginData('mlrN')) - Number(b.getPluginData('mlrN')));
  let y = 0;
  for (const f of frames) { f.x = 0; f.y = y; y += f.height + GRID_GAP; }
}
