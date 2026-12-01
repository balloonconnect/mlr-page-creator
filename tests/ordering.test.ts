import test from 'node:test';
import assert from 'node:assert/strict';
import { sortDesktopFirst } from '../src/shared/ordering';
import { buildPdf, PageRecord } from '../src/ui/pdfGenerator';
import { buildLayout, DEFAULT_SETTINGS } from '../src/shared/geometry';
import { PDFDocument } from 'pdf-lib';

type It = { n: string; device: 'desktop' | 'mobile'; seq: number };
const get = (i: It) => i;

test('desktop first, then mobile; original sequence kept inside each group', () => {
  const items: It[] = [
    { n: 'm1', device: 'mobile', seq: 1 }, { n: 'd1', device: 'desktop', seq: 0 }, { n: 'm2', device: 'mobile', seq: 3 },
    { n: 'd2', device: 'desktop', seq: 2 }, { n: 'd3', device: 'desktop', seq: 4 },
  ];
  assert.deepEqual(sortDesktopFirst(items, get).map((i) => i.n), ['d1', 'd2', 'd3', 'm1', 'm2']);
});

test('stable for equal keys and for all-desktop / all-mobile input', () => {
  const same: It[] = [{ n: 'a', device: 'mobile', seq: 0 }, { n: 'b', device: 'mobile', seq: 0 }];
  assert.deepEqual(sortDesktopFirst(same, get).map((i) => i.n), ['a', 'b']);
  assert.deepEqual(sortDesktopFirst([], get), []);
});

test('PDF page order follows the supplied (desktop-first) order and page sizes match', async () => {
  const mk = (name: string, w: number, h: number): PageRecord => {
    const layout = buildLayout(w, h, { ...DEFAULT_SETTINGS, padding: 10, sectionGap: 5 });
    // 1x1 white JPEG
    const jpg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64'));
    return { artboardId: name, name, device: 'desktop', seq: 0, layout, jpg: layout.sections.map((s) => s.tiles.map(() => jpg)) };
  };
  const d = mk('desk', 100, 50), m = mk('mob', 40, 80);
  d.device = 'desktop'; d.seq = 5; m.device = 'mobile'; m.seq = 0;
  const ordered = sortDesktopFirst([m, d], (r) => r);
  const doc = await PDFDocument.load(await buildPdf(ordered, DEFAULT_SETTINGS));
  assert.deepEqual(doc.getPages().map((p) => [p.getWidth(), p.getHeight()]), [[120, 70], [60, 100]]);
});
