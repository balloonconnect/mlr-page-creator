/**
 * Drives the real plugin main thread (src/code/main.ts) against a mocked `figma` global
 * and a fake UI that answers the image RPCs. Verifies orchestration: scan rules,
 * output frame structure, originals untouched, temp slices removed, duplicates, failure, cancel.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

type Any = any;
let idc = 0;
class N {
  id = `n:${++idc}`;
  name = '';
  type: string;
  visible = true;
  removed = false;
  parent: N | null = null;
  children: N[] = [];
  x = 0; y = 0; width = 100; height = 100;
  fills: Any[] = []; strokes: Any[] = []; strokeWeight = 0; strokeAlign = 'INSIDE'; clipsContent = false;
  private data: Record<string, string> = {};
  constructor(type: string) { this.type = type; }
  get absoluteTransform() { let x = this.x, y = this.y, p = this.parent; while (p && p.type !== 'PAGE') { x += p.x; y += p.y; p = p.parent; } return [[1, 0, x], [0, 1, y]]; }
  appendChild(c: N) { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = this; this.children.push(c); }
  remove() { this.removed = true; this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  resize(w: number, h: number) { this.width = w; this.height = h; }
  setPluginData(k: string, v: string) { this.data[k] = v; }
  getPluginData(k: string) { return this.data[k] ?? ''; }
  async loadAsync() {}
  exportMode: 'exact' | 'bigger' = 'exact';
  async exportAsync() { return png(this.width + (this.exportMode === 'bigger' ? 64 : 0), this.height + (this.exportMode === 'bigger' ? 64 : 0)); }
}
function png(w: number, h: number) { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); const dv = new DataView(b.buffer); dv.setUint32(16, w); dv.setUint32(20, h); return b; }

const sent: Any[] = [];
const uiLog: Any[] = [];
let failTiles: (a: Any) => boolean = () => false;
let onRpc: (op: Any) => void = () => {};
const root = new N('DOCUMENT');
const nodes = new Map<string, N>();
const mk = (type: string, name = '') => { const n = new N(type); n.name = name; nodes.set(n.id, n); return n; };

(globalThis as Any).__html__ = '<html></html>';
(globalThis as Any).figma = {
  root, showUI() {}, notify() {}, viewport: { scrollAndZoomIntoView() {} },
  createFrame: () => mk('FRAME'), createRectangle: () => mk('RECTANGLE'), createSlice: () => mk('SLICE'),
  createPage: () => { const p = mk('PAGE'); root.appendChild(p); return p; },
  createImage: (b: Uint8Array) => ({ hash: 'h' + b.length + '_' + idc++ }),
  getNodeByIdAsync: async (id: string) => nodes.get(id) ?? null,
  setCurrentPageAsync: async () => {},
  ui: { onmessage: null as Any, postMessage(m: Any) {
    sent.push(m);
    if (m.type !== 'rpc') return;
    uiLog.push(m.op); onRpc(m.op);
    setImmediate(() => {
      const op = m.op;
      if (op.op === 'encodeTile' && failTiles(op)) return (globalThis as Any).figma.ui.onmessage({ type: 'rpc-result', reqId: m.reqId, ok: false, error: 'JPG encoding failed (out of memory)' });
      const data = op.op === 'encodeTile' ? { jpg: new Uint8Array([0xff, 0xd8, op.width & 255, op.height & 255]) } : null;
      (globalThis as Any).figma.ui.onmessage({ type: 'rpc-result', reqId: m.reqId, ok: true, data });
    });
  } },
};

const S = { jpgQuality: 95, strokeWidth: 2, strokeColor: '#000000', background: '#FFFFFF', padding: 800, maxSectionWidth: 12000, maxSectionHeight: 12000, splitDirection: 'horizontal', sectionGap: 400, frameOrder: 'canvas' };
const page = mk('PAGE', 'Designs'); root.appendChild(page);
const frame = (name: string, w: number, h: number, x = 0, y = 0, parent: N = page) => { const f = mk('FRAME', name); f.resize(w, h); f.x = x; f.y = y; parent.appendChild(f); return f; };
const desk = frame('Homepage Desktop', 1920, 1080, 0, 0);
const mob = frame('Homepage Mobile', 390, 844, 3000, 0);
const wide = frame('Wide Banner', 14500, 300, 0, 2000);
const huge = frame('Huge', 28000, 200, 0, 4000);
const hidden = frame('Hidden', 500, 500); hidden.visible = false;
const comp = mk('COMPONENT', 'Button'); comp.resize(100, 40); page.appendChild(comp);
const sec = mk('SECTION', 'Flow'); page.appendChild(sec); const inSec = frame('In Section', 800, 600, 0, 6000, sec);
const snapshot = () => JSON.stringify(page.children.map((c) => [c.id, c.name, c.x, c.y, c.width, c.height, c.children.length]));

const main = import('../src/code/main');
const send = (m: Any) => (globalThis as Any).figma.ui.onmessage(m);
const last = (t: string) => [...sent].reverse().find((m) => m.type === t);
const outPage = () => root.children.find((p) => p.name === 'MLR Submission')!;
const ids = (...f: N[]) => f.map((x) => x.id);

test('scan: top-level frames only, in reading order; classifies devices; flags splits', async () => {
  await main;
  await send({ type: 'scan', settings: S, pageId: 'all' });
  const r = last('scan-result').result;
  const names = r.artboards.map((a: Any) => a.name);
  assert.deepEqual(names, ['Homepage Desktop', 'Homepage Mobile', 'Wide Banner', 'Huge', 'In Section']);
  assert.ok(!names.includes('Hidden') && !names.includes('Button'));
  const by = (n: string) => r.artboards.find((a: Any) => a.name === n);
  assert.equal(by('Homepage Mobile').device, 'mobile');
  assert.equal(by('Homepage Desktop').device, 'desktop');
  assert.deepEqual([by('Wide Banner').sections, by('Huge').sections, by('Homepage Desktop').sections], [2, 3, 1]);
});

test('generate: desktop first then mobile; MLR page = row 1 desktop, row 2 mobile; originals untouched', async () => {
  const before = snapshot();
  sent.length = 0; uiLog.length = 0;
  // selection order is deliberately mixed: mobile is selected between desktop frames
  await send({ type: 'generate', ids: ids(desk, mob, wide, huge), devices: { [mob.id]: 'mobile' }, seqs: { [desk.id]: 0, [mob.id]: 1, [wide.id]: 2, [huge.id]: 3 }, settings: S, replaceExisting: false });
  assert.equal(last('gen-finished').completed, 4);
  assert.equal(last('gen-finished').failed, 0);
  assert.equal(snapshot(), before, 'original page identical (no added/removed/moved nodes)');
  assert.equal(page.children.filter((c) => c.type === 'SLICE').length, 0);

  // 1) processing order
  const began = uiLog.filter((o) => o.op === 'beginArtboard').map((o) => o.name);
  assert.deepEqual(began, ['Homepage Desktop', 'Wide Banner', 'Huge', 'Homepage Mobile']);

  // 2) Figma layout: row 1 desktop left->right, row 2 mobile left->right
  const byName = (n: string) => outPage().children.find((o) => o.name === n)!;
  const D = ['Homepage Desktop – MLR', 'Wide Banner – MLR', 'Huge – MLR'].map(byName);
  const M = [byName('Homepage Mobile – MLR')];
  assert.ok(D.every((f) => f.y === 0), 'desktop frames share row 1');
  for (let i = 1; i < D.length; i++) assert.ok(D[i].x >= D[i - 1].x + D[i - 1].width, 'desktop left->right, no overlap');
  assert.equal(D[0].x, 0);
  const rowBottom = Math.max(...D.map((f) => f.y + f.height));
  assert.ok(M.every((f) => f.y >= rowBottom), 'mobile row is below the desktop row');
  assert.equal(M[0].x, 0);

  // 3) frame content/dimensions still correct
  const out = outPage().children;
  const dims = Object.fromEntries(out.map((o) => [o.name, [o.width, o.height]]));
  assert.deepEqual(dims['Homepage Desktop – MLR'], [3520, 2680]);
  assert.deepEqual(dims['Homepage Mobile – MLR'], [1990, 2444]);
  assert.deepEqual(dims['Wide Banner – MLR'], [16500, 1900]);
  assert.deepEqual(dims['Huge – MLR'], [30400, 1800]);
  const w = byName('Wide Banner – MLR');
  assert.deepEqual(w.children.map((c) => c.name), ['Section 01', 'Section 02']);
  const [s1, s2] = w.children;
  assert.deepEqual([s1.x, s1.y, s1.width, s1.height], [800, 800, 12000, 300]);
  assert.deepEqual([s2.x, s2.y, s2.width, s2.height], [13200, 800, 2500, 300]);
  assert.equal(s2.x - (s1.x + s1.width), 400, 'exact 400px gap');
  for (const s of [s1, s2]) { assert.equal(s.strokeWeight, 2); assert.equal(s.strokeAlign, 'OUTSIDE'); assert.deepEqual(s.strokes[0].color, { r: 0, g: 0, b: 0 }); }
  assert.equal(s1.children.length, 3, '12000px section = 3 image tiles (<=4096 each)');
  assert.ok(s1.children.every((t) => t.width <= 4096 && t.height <= 4096 && t.fills[0].type === 'IMAGE'));
  const h = byName('Huge – MLR').children; assert.deepEqual(h.map((c) => c.width), [12000, 12000, 4000]);
  assert.deepEqual(h.map((c) => c.x), [800, 13200, 25600]);
  assert.equal(uiLog.filter((o) => o.op === 'loadSource' && o.sourceId.startsWith('whole-')).length, 2);
});

test('generate: a later run keeps the grid order (re-generating one frame does not reshuffle)', async () => {
  const pos = () => Object.fromEntries(outPage().children.map((o) => [o.name, [o.x, o.y]]));
  const before = pos();
  await send({ type: 'generate', ids: ids(wide), devices: {}, seqs: { [wide.id]: 2 }, settings: S, replaceExisting: true });
  assert.deepEqual(pos(), before);
});

test('generate: duplicate MLR output is detected, then replaced only on request', async () => {
  sent.length = 0;
  const count = outPage().children.length;
  await send({ type: 'generate', ids: ids(desk), devices: {}, settings: S, replaceExisting: false });
  assert.deepEqual(last('duplicates').names, ['Homepage Desktop – MLR']);
  assert.equal(outPage().children.length, count);
  await send({ type: 'generate', ids: ids(desk), devices: {}, settings: S, replaceExisting: true });
  assert.equal(outPage().children.length, count);
  assert.equal(outPage().children.filter((c) => c.name === 'Homepage Desktop – MLR').length, 1);
});

test('generate: whole-frame export that is not pixel exact falls back to exact regions', async () => {
  sent.length = 0; uiLog.length = 0;
  mob.exportMode = 'bigger';
  await send({ type: 'generate', ids: ids(mob), devices: {}, settings: S, replaceExisting: true });
  mob.exportMode = 'exact';
  assert.equal(last('gen-finished').completed, 1);
  assert.ok(uiLog.some((o) => o.op === 'loadSource' && o.sourceId.startsWith('tile-')));
  assert.equal(page.children.filter((c) => c.type === 'SLICE').length, 0);
});

test('generate: a failing artboard is reported, never silently skipped, and others continue', async () => {
  sent.length = 0;
  failTiles = (op) => op.artboardId === wide.id;
  await send({ type: 'generate', ids: ids(wide, inSec), devices: {}, settings: S, replaceExisting: true });
  failTiles = () => false;
  const f = last('gen-finished');
  assert.deepEqual([f.completed, f.failed], [1, 1]);
  const rows = sent.filter((m) => m.type === 'gen-row').map((m) => m.row);
  assert.equal(rows.find((r) => r.id === wide.id).status, 'failed');
  assert.match(rows.find((r) => r.id === wide.id).error, /out of memory/i);
  assert.ok(!outPage().children.some((c) => c.name === 'Wide Banner – MLR'), 'no half-built frame left behind');
  assert.ok(outPage().children.some((c) => c.name === 'In Section – MLR'));
});

test('generate: nothing selected / invalid settings produce actionable errors', async () => {
  sent.length = 0;
  await send({ type: 'generate', ids: [], devices: {}, settings: S, replaceExisting: false });
  assert.match(last('gen-error').message, /No artboards selected/);
  await send({ type: 'generate', ids: ids(desk), devices: {}, settings: { ...S, jpgQuality: 0 }, replaceExisting: true });
  assert.match(last('gen-error').message, /quality/i);
});

test('cancel: stops after the current artboard and keeps completed pages', async () => {
  sent.length = 0;
  let n = 0;
  onRpc = (op) => { if (op.op === 'commitArtboard' && ++n === 1) send({ type: 'cancel' }); };
  await send({ type: 'generate', ids: ids(desk, mob, huge), devices: {}, settings: S, replaceExisting: true });
  onRpc = () => {};
  const f = last('gen-finished');
  assert.equal(f.cancelled, true);
  assert.equal(f.completed, 1);
  assert.ok(!outPage().children.some((c) => c.name === 'Huge – MLR'), 'cancelled artboards leave no partial frame');
});

test('page dropdown: lists pages with frame counts and scans only the chosen page', async () => {
  const other = mk('PAGE', 'Marketing'); root.appendChild(other);
  const f1 = mk('FRAME', 'Pricing Desktop'); f1.resize(1920, 2000); other.appendChild(f1);
  const f2 = mk('FRAME', 'Pricing Mobile'); f2.resize(390, 3000); f2.x = 2500; other.appendChild(f2);
  sent.length = 0;
  await send({ type: 'list-pages' });
  const lists = sent.filter((m) => m.type === 'pages');
  assert.equal(lists[0].pages.every((p: Any) => p.frames === null), true, 'names first, counts later');
  const finalList = lists[lists.length - 1].pages;
  assert.deepEqual(finalList.map((p: Any) => [p.name, p.frames]), [['Designs', 5], ['Marketing', 2]]);
  assert.ok(!finalList.some((p: Any) => p.name === 'MLR Submission'), 'output page is never listed');

  sent.length = 0;
  await send({ type: 'scan', settings: S, pageId: other.id });
  const r = last('scan-result').result;
  assert.deepEqual(r.artboards.map((a: Any) => a.name), ['Pricing Desktop', 'Pricing Mobile']);
  assert.equal(r.pageCount, 1);

  await send({ type: 'scan', settings: S, pageId: 'missing:1' });
  assert.match(last('scan-error').message, /no longer exists/);
});
