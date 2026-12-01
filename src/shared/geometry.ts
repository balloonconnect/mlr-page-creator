/**
 * Width Analysis, Horizontal Split and Bleed layout engines.
 * Pure functions only (no Figma / DOM access) so they can be unit tested.
 */

export interface Settings {
  jpgQuality: number; // 1-100
  strokeWidth: number; // px, drawn OUTSIDE each section
  strokeColor: string; // #rrggbb
  background: string; // #rrggbb
  padding: number; // px, each side
  maxSectionWidth: number; // px
  maxSectionHeight: number; // px – taller artboards are cut into sections placed side by side
  splitDirection: 'horizontal';
  sectionGap: number; // px
  frameOrder: 'canvas' | 'layers';
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  jpgQuality: 95,
  strokeWidth: 2,
  strokeColor: '#000000',
  background: '#FFFFFF',
  padding: 800,
  maxSectionWidth: 12000,
  maxSectionHeight: 12000,
  splitDirection: 'horizontal',
  sectionGap: 400,
  frameOrder: 'canvas',
});

/** figma.createImage() accepts at most 4096 x 4096 px per image. */
export const FIGMA_IMAGE_MAX = 4096;
/** Acrobat's page size limit in PDF user-space units (200 inches @72). */
export const PDF_MAX_UNITS = 14400;

export function validateSettings(s: Settings): string[] {
  const errs: string[] = [];
  const int = (n: number) => Number.isFinite(n);
  if (!int(s.jpgQuality) || s.jpgQuality < 1 || s.jpgQuality > 100) errs.push('JPG quality must be between 1 and 100.');
  if (!int(s.strokeWidth) || s.strokeWidth < 0) errs.push('Stroke width must be 0 or more.');
  if (!int(s.padding) || s.padding < 0) errs.push('Padding must be 0 or more.');
  if (!int(s.sectionGap) || s.sectionGap < 0) errs.push('Section gap must be 0 or more.');
  if (!int(s.maxSectionWidth) || s.maxSectionWidth < 1) errs.push('Maximum section width must be at least 1px.');
  if (s.maxSectionHeight !== undefined && (!int(s.maxSectionHeight) || s.maxSectionHeight < 1)) errs.push('Maximum section height must be at least 1px.');
  if (!/^#[0-9a-fA-F]{6}$/.test(s.strokeColor)) errs.push('Stroke colour must be a #RRGGBB value.');
  if (!/^#[0-9a-fA-F]{6}$/.test(s.background)) errs.push('Background must be a #RRGGBB value.');
  return errs;
}

export function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const n = parseInt(hex.slice(1), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

// ---------- Width analysis ----------

export function needsSplit(width: number, maxSectionWidth: number): boolean {
  return Math.round(width) > maxSectionWidth;
}

/** Number of sections an artboard of this size is cut into (columns × rows, all placed side by side). */
export function sectionCount(width: number, height: number, s: { maxSectionWidth: number; maxSectionHeight?: number }): number {
  return splitLengths(Math.round(width), s.maxSectionWidth).length * splitLengths(Math.round(height), s.maxSectionHeight ?? 12000).length;
}

/** Split a length into chunks of at most `max`; remainder goes in the last chunk. */
export function splitLengths(total: number, max: number): number[] {
  if (!(total > 0) || !(max > 0)) throw new Error('splitLengths: total and max must be positive');
  const out: number[] = [];
  let rem = total;
  while (rem > max) {
    out.push(max);
    rem -= max;
  }
  out.push(rem);
  return out;
}

// ---------- Layout ----------

export interface TilePlan {
  row: number;
  col: number;
  /** position inside the section (px) */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SectionPlan {
  index: number; // 0-based
  /** x offset inside the ORIGINAL artboard where this section starts */
  srcX: number;
  /** y offset inside the ORIGINAL artboard where this section starts */
  srcY: number;
  width: number;
  height: number;
  /** top-left of the section on the MLR page */
  pageX: number;
  pageY: number;
  tiles: TilePlan[];
}

export interface LayoutPlan {
  originalWidth: number;
  originalHeight: number;
  sections: SectionPlan[];
  gaps: number;
  contentWidth: number;
  mlrWidth: number;
  mlrHeight: number;
  padding: number;
  gap: number;
  strokeWidth: number;
}

export function planTiles(width: number, height: number, tileMax = FIGMA_IMAGE_MAX): TilePlan[] {
  const cols = splitLengths(width, tileMax);
  const rows = splitLengths(height, tileMax);
  const tiles: TilePlan[] = [];
  let y = 0;
  rows.forEach((h, r) => {
    let x = 0;
    cols.forEach((w, c) => {
      tiles.push({ row: r, col: c, x, y, width: w, height: h });
      x += w;
    });
    y += h;
  });
  return tiles;
}

export function buildLayout(
  rawWidth: number,
  rawHeight: number,
  s: Pick<Settings, 'maxSectionWidth' | 'sectionGap' | 'padding' | 'strokeWidth'> & { maxSectionHeight?: number },
  tileMax = FIGMA_IMAGE_MAX,
): LayoutPlan {
  const width = Math.round(rawWidth);
  const height = Math.round(rawHeight);
  if (width < 1 || height < 1) throw new Error('Artboard has no usable size.');
  const widths = splitLengths(width, s.maxSectionWidth);
  const heights = splitLengths(height, s.maxSectionHeight ?? 12000);
  // Reading order: left column top -> bottom, then the next column. Every section sits in ONE row.
  const sections: SectionPlan[] = [];
  let srcX = 0;
  let pageX = s.padding;
  for (const w of widths) {
    let srcY = 0;
    for (const h of heights) {
      sections.push({ index: sections.length, srcX, srcY, width: w, height: h, pageX, pageY: s.padding, tiles: planTiles(w, h, tileMax) });
      pageX += w + s.sectionGap;
      srcY += h;
    }
    srcX += w;
  }
  const gaps = sections.length - 1;
  const contentWidth = sections.reduce((n, x) => n + x.width, 0) + gaps * s.sectionGap;
  const contentHeight = Math.max(...sections.map((x) => x.height));
  return {
    originalWidth: width,
    originalHeight: height,
    sections,
    gaps,
    contentWidth,
    mlrWidth: contentWidth + 2 * s.padding,
    mlrHeight: contentHeight + 2 * s.padding,
    padding: s.padding,
    gap: s.sectionGap,
    strokeWidth: s.strokeWidth,
  };
}

export interface FlowSection extends SectionPlan {
  /** which screenshot (index in the flat list passed to buildFlowLayout) this section is cut from */
  itemIndex: number;
  name: string;
}
export interface FlowLayout extends LayoutPlan { sections: FlowSection[]; rowCount: number }

/**
 * One MLR page for a whole website page: the flows (e.g. Desktop, Tablet, Mobile) are placed ONE BELOW THE OTHER.
 * Inside a flow the screenshots (default, popup, menu open …) sit side by side, `sectionGap` apart. Every screenshot is
 * cut by the same rules as a normal artboard (max section width / height, 4096 px tiles). Very long flows wrap into a new line
 * after `maxRowWidth` px. Padding, gap and the outside stroke come from the same settings as the Figma Design mode.
 */
export function buildFlowLayout(
  flows: { name: string; width: number; height: number }[][],
  s: Pick<Settings, 'maxSectionWidth' | 'sectionGap' | 'padding' | 'strokeWidth'> & { maxSectionHeight?: number },
  tileMax = FIGMA_IMAGE_MAX,
  maxRowWidth = 40000,
): FlowLayout {
  const sections: FlowSection[] = [];
  let y = s.padding;
  let maxX = 0;
  let itemIndex = 0;
  let rows = 0;
  for (const flow of flows) {
    if (!flow.length) continue;
    let x = s.padding;
    let lineH = 0;
    for (const it of flow) {
      const plan = buildLayout(it.width, it.height, { ...s, padding: 0 }, tileMax);
      const needed = plan.contentWidth;
      if (x > s.padding && x - s.padding + needed > maxRowWidth) { y += lineH + s.sectionGap; x = s.padding; lineH = 0; rows++; }
      for (const sec of plan.sections) {
        sections.push({ ...sec, index: sections.length, pageX: x + sec.pageX, pageY: y, itemIndex, name: plan.sections.length > 1 ? `${it.name} – part ${sec.index + 1}` : it.name });
        lineH = Math.max(lineH, sec.height);
      }
      x += needed + s.sectionGap;
      maxX = Math.max(maxX, x - s.sectionGap);
      itemIndex++;
    }
    y += lineH + s.sectionGap; rows++;
  }
  if (!sections.length) throw new Error('Nothing to place on this page.');
  const contentHeight = y - s.sectionGap - s.padding;
  return {
    originalWidth: maxX - s.padding, originalHeight: contentHeight, sections, gaps: sections.length - 1, contentWidth: maxX - s.padding,
    mlrWidth: maxX + s.padding, mlrHeight: contentHeight + 2 * s.padding, padding: s.padding, gap: s.sectionGap, strokeWidth: s.strokeWidth, rowCount: rows,
  };
}

export function countTiles(plan: LayoutPlan): number {
  return plan.sections.reduce((n, s) => n + s.tiles.length, 0);
}

// ---------- PDF page geometry ----------

export interface PdfPageGeometry {
  /** PDF 1.6 /UserUnit. 1 = 1 unit is 1/72 in. */
  userUnit: number;
  mediaWidth: number;
  mediaHeight: number;
  /** multiply px by this to get PDF user-space units */
  scale: number;
  exceedsViewerLimit: boolean;
}

/**
 * 1 design px == 1 PDF point. Pages larger than Acrobat's 14,400 unit limit
 * keep the SAME physical size by using /UserUnit instead of being shrunk.
 */
export function pdfPageGeometry(widthPx: number, heightPx: number): PdfPageGeometry {
  const longest = Math.max(widthPx, heightPx);
  const userUnit = longest <= PDF_MAX_UNITS ? 1 : Math.ceil(longest / PDF_MAX_UNITS);
  const scale = 1 / userUnit;
  return {
    userUnit,
    mediaWidth: widthPx * scale,
    mediaHeight: heightPx * scale,
    scale,
    exceedsViewerLimit: userUnit > 1,
  };
}

// ---------- Misc ----------

/** Reads width/height from a PNG IHDR chunk. */
export function readPngSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: dv.getUint32(16), height: dv.getUint32(20) };
}

export function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

export function pdfFileName(d = new Date()): string {
  return `MLR_Submission_${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}.pdf`;
}
