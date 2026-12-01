import type { ArtboardInfo, DeviceType, PageSummary, ScanResult } from '../shared/messages';
import { Settings, sectionCount } from '../shared/geometry';

export const OUTPUT_PAGE_NAME = 'MLR Submission';

const MOBILE_RE = /\b(mobile|phone|iphone|android|ios|handset|sp)\b|^m[\s_\-.]|[\s_\-.]m$/i;
const TABLET_RE = /\b(tablet|ipad|ipad pro|galaxy tab|tab)\b/i;
const DESKTOP_RE = /\b(desktop|web|laptop|pc|dt|browser|macbook|imac)\b/i;

export function classifyDevice(name: string, width: number): DeviceType {
  if (TABLET_RE.test(name)) return 'tablet';
  if (MOBILE_RE.test(name)) return 'mobile';
  if (DESKTOP_RE.test(name)) return 'desktop';
  return width <= 600 ? 'mobile' : width <= 1100 ? 'tablet' : 'desktop';
}

function isCandidate(n: SceneNode): n is FrameNode {
  // Only real top-level design frames. Components, component sets, instances,
  // groups and hidden frames are intentionally ignored.
  return n.type === 'FRAME' && n.visible && n.width >= 1 && n.height >= 1;
}

function topLevelFrames(page: PageNode): FrameNode[] {
  const out: FrameNode[] = [];
  for (const child of page.children) {
    if (isCandidate(child)) out.push(child);
    else if (child.type === 'SECTION' && child.visible) {
      // Frames placed directly inside a Section are still top-level designs.
      for (const c of child.children) if (isCandidate(c)) out.push(c);
    }
  }
  return out;
}

/** Reading order: rows top->bottom, then left->right inside a row. */
function canvasOrder(frames: FrameNode[]): FrameNode[] {
  const byY = frames.slice().sort((a, b) => a.absoluteTransform[1][2] - b.absoluteTransform[1][2]);
  const rows: FrameNode[][] = [];
  let rowTop = 0;
  let rowMinH = 0;
  for (const f of byY) {
    const y = f.absoluteTransform[1][2];
    if (rows.length === 0 || y >= rowTop + rowMinH * 0.5) {
      rows.push([f]);
      rowTop = y;
      rowMinH = f.height;
    } else {
      rows[rows.length - 1].push(f);
      rowMinH = Math.min(rowMinH, f.height);
    }
  }
  return rows.flatMap((r) => r.sort((a, b) => a.absoluteTransform[0][2] - b.absoluteTransform[0][2]));
}

export function scannablePages(): PageNode[] {
  return figma.root.children.filter((p) => p.name !== OUTPUT_PAGE_NAME);
}

/** Lists pages for the dropdown; frame counts are filled in as each page loads. */
export async function listPages(onUpdate: (pages: PageSummary[]) => void): Promise<void> {
  const pages = scannablePages();
  const out: PageSummary[] = pages.map((p) => ({ id: p.id, name: p.name, frames: null }));
  onUpdate(out.map((p) => ({ ...p })));
  for (let i = 0; i < pages.length; i++) {
    await pages[i].loadAsync();
    out[i].frames = topLevelFrames(pages[i]).length;
    onUpdate(out.map((p) => ({ ...p })));
  }
}

export async function scanDocument(
  settings: Settings,
  pageId: string | 'all',
  onProgress: (done: number, total: number, pageName: string) => void,
): Promise<ScanResult> {
  const all = scannablePages();
  const pages = pageId === 'all' ? all : all.filter((p) => p.id === pageId);
  if (pages.length === 0) throw new Error('The selected page no longer exists. Re-open the page list and choose again.');
  const artboards: ArtboardInfo[] = [];
  let seq = 0;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    onProgress(i, pages.length, page.name);
    await page.loadAsync();
    let frames = topLevelFrames(page);
    if (settings.frameOrder === 'canvas') frames = canvasOrder(frames);
    else frames = frames.slice().reverse(); // Layers-panel order: top of the panel first
    for (const f of frames) {
      const w = Math.round(f.width);
      const h = Math.round(f.height);
      artboards.push({
        id: f.id,
        name: f.name,
        pageId: page.id,
        pageName: page.name,
        pageIndex: all.indexOf(page),
        seq: seq++,
        device: classifyDevice(f.name, w),
        width: w,
        height: h,
        splitRequired: sectionCount(w, h, settings) > 1,
        sections: sectionCount(w, h, settings),
      });
    }
  }
  onProgress(pages.length, pages.length, '');
  return { pageCount: pages.length, artboards };
}
