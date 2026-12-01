import { readPngSize } from '../shared/geometry';
import { UserError } from './errors';

/** Above this the artboard is exported in tiles instead of one huge PNG. */
export const WHOLE_EXPORT_MAX_AREA = 36_000_000; // px
export const WHOLE_EXPORT_MAX_SIDE = 12_000; // px
const TMP_SLICE_NAME = '__MLR_TMP_SLICE__';

export function canExportWhole(w: number, h: number): boolean {
  return w * h <= WHOLE_EXPORT_MAX_AREA && Math.max(w, h) <= WHOLE_EXPORT_MAX_SIDE;
}

/**
 * Lossless export of the whole artboard at 1x. Figma's JPG export has no quality
 * option, so the JPG is produced later in the UI with Canvas at the chosen quality.
 * Returns null when the PNG isn't exactly the artboard size (e.g. effects that
 * bleed outside the frame) so the caller can switch to exact-region export.
 */
export async function exportWhole(node: FrameNode, w: number, h: number): Promise<Uint8Array | null> {
  const png = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
  const size = readPngSize(png);
  if (!size) throw new UserError(`Figma returned an unreadable image for "${node.name}".`);
  if (size.width !== w || size.height !== h) return null;
  return png;
}

export function absOrigin(node: FrameNode): { x: number; y: number } {
  const t = node.absoluteTransform;
  return { x: t[0][2], y: t[1][2] };
}

export function pageOf(node: BaseNode): PageNode {
  let p: BaseNode | null = node;
  while (p && p.type !== 'PAGE') p = p.parent;
  if (!p) throw new UserError('Could not find the page that contains this artboard.');
  return p as PageNode;
}

/**
 * Exact-region PNG export using a temporary slice. The slice lives on the
 * artboard's page for the duration of the export only and is always removed.
 * Used for oversized artboards (so we never decode a 30,000px image) and as a
 * fallback when a whole-frame export is not pixel-exact.
 */
export async function exportRegion(
  node: FrameNode,
  rect: { x: number; y: number; width: number; height: number },
): Promise<Uint8Array> {
  const page = pageOf(node);
  const origin = absOrigin(node);
  const slice = figma.createSlice();
  try {
    slice.name = TMP_SLICE_NAME;
    page.appendChild(slice);
    slice.x = origin.x + rect.x;
    slice.y = origin.y + rect.y;
    slice.resize(rect.width, rect.height);
    const png = await slice.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
    const size = readPngSize(png);
    if (!size || size.width !== rect.width || size.height !== rect.height) {
      throw new UserError(
        `Region export for "${node.name}" returned ${size ? size.width + '×' + size.height : 'an unreadable image'} instead of ${rect.width}×${rect.height}. ` +
          'Check for rotated frames or non-integer positions, then retry.',
      );
    }
    return png;
  } finally {
    slice.remove();
  }
}

/** Removes slices left behind if a previous run crashed mid-export (page must be loaded). */
export function cleanupTempSlices(page: PageNode): void {
  for (const c of page.children.slice()) if (c.type === 'SLICE' && c.name === TMP_SLICE_NAME) c.remove();
}
