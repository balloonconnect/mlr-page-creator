/** Real main thread (web-generate) against a mocked figma global + fake UI. */
import test from 'node:test';
import assert from 'node:assert/strict';

type Any = any;
let idc = 0;
class N {
  id = `n:${++idc}`; name = ''; type: string; visible = true; removed = false; parent: N | null = null; children: N[] = [];
  x = 0; y = 0; width = 100; height = 100; fills: Any[] = []; strokes: Any[] = []; strokeWeight = 0; strokeAlign = 'INSIDE'; clipsContent = false;
  private data: Record<string, string> = {};
  constructor(type: string) { this.type = type; }
  appendChild(c: N) { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = this; this.children.push(c); }
  remove() { this.removed = true; this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  resize(w: number, h: number) { this.width = w; this.height = h; }
  resizeWithoutConstraints(w: number, h: number) { this.width = w; this.height = h; }
  setPluginData(k: string, v: string) { this.data[k] = v; }
  getPluginData(k: string) { return this.data[k] ?? ''; }
  findAll(cb: (n: N) => boolean): N[] { const out: N[] = []; const walk = (n: N) => { for (const c of n.children) { if (cb(c)) out.push(c); walk(c); } }; walk(this); return out; }
  async loadAsync() {}
}
const sent: Any[] = []; const uiLog: Any[] = []; const store = new Map<string, unknown>();
const root = new N('DOCUMENT');
const mk = (type: string, name = '') => { const n = new N(type); n.name = name; return n; };
(globalThis as Any).__html__ = '';
(globalThis as Any).figma = {
  root, showUI() {}, notify() {}, viewport: { scrollAndZoomIntoView() {} },
  createFrame: () => mk('FRAME'), createText: () => mk('TEXT'), createVector: () => mk('VECTOR'), loadFontAsync: async () => {}, createRectangle: () => mk('RECTANGLE'), createSection: () => mk('SECTION'),
  createPage: () => { const p = mk('PAGE'); root.appendChild(p); return p; },
  createImage: (b: Uint8Array) => ({ hash: 'h' + b.length }),
  getNodeByIdAsync: async () => null, setCurrentPageAsync: async () => {},
  clientStorage: { setAsync: async (k: string, v: unknown) => void store.set(k, v), getAsync: async (k: string) => store.get(k) },
  ui: { onmessage: null as Any, postMessage(m: Any) {
    sent.push(m);
    if (m.type !== 'rpc') return;
    uiLog.push(m.op);
    setImmediate(() => {
      const op = m.op;
      const data = op.op === 'encodeTile' ? { jpg: new Uint8Array([0xff, 0xd8, op.width & 255, op.height & 255]) } : null;
      (globalThis as Any).figma.ui.onmessage({ type: 'rpc-result', reqId: m.reqId, ok: true, data });
    });
  } },
};
const designs = mk('PAGE', 'Designs'); root.appendChild(designs);
const mlr = mk('PAGE', 'MLR Submission'); root.appendChild(mlr);
const prior = mk('FRAME', 'Existing – MLR'); prior.setPluginData('mlrSourceId', '1:1'); mlr.appendChild(prior);
const S = { jpgQuality: 95, strokeWidth: 2, strokeColor: '#000000', background: '#FFFFFF', padding: 800, maxSectionWidth: 12000, maxSectionHeight: 12000, splitDirection: 'horizontal', sectionGap: 400, frameOrder: 'canvas' };
const it = (id: string, n: number, name: string, device: string, state: string, kind: string, w: number, h: number, group: string, url = 'https://e.com/') =>
  ({ id, n, frameName: name, device, seq: n, width: w, height: h, url, state, stateKind: kind, pageName: 'Homepage', group, order: kind === 'default' ? 2 : 3 + n });
const items = [
  it('a', 1, '001_Homepage_Desktop', 'desktop', 'Default', 'default', 1440, 900, 'Desktop'),
  it('b', 2, '002_Homepage_Mobile', 'mobile', 'Default', 'default', 390, 844, 'Mobile'),
  it('c', 3, '003_Homepage_Desktop_MenuOpen', 'desktop', 'Menu open', 'hamburger', 14500, 300, 'Interaction States'),
  it('d', 4, '004_Homepage_Desktop_Tall', 'desktop', 'Tall', 'tab', 1440, 9000, 'Interaction States'),
];
const main = import('../src/code/main');
const send = (m: Any) => (globalThis as Any).figma.ui.onmessage(m);
const last = (t: string) => [...sent].reverse().find((m) => m.type === t);
const webPage = () => root.children.find((p) => p.name === 'Website MLR Submission')!;

test('web-generate follows the Figma rules: every screenshot gets its own bleed frame, grouped in Desktop / Mobile / Interaction States', async () => {
  await main;
  const before = JSON.stringify(mlr.children.map((c) => [c.id, c.name, c.x, c.y]));
  await send({ type: 'web-generate', items, settings: S, replaceExisting: false });
  assert.equal(last('web-finished').completed, 4, JSON.stringify(last('web-error')));
  assert.equal(JSON.stringify(mlr.children.map((c) => [c.id, c.name, c.x, c.y])), before, 'existing MLR Submission page untouched');
  const wp = webPage();
  const frames = wp.findAll((c) => c.type === 'FRAME' && c.getPluginData('mlrKind') === 'web');
  assert.deepEqual(frames.map((c) => c.name).sort(), ['001_Homepage_Desktop', '002_Homepage_Mobile', '003_Homepage_Desktop_MenuOpen', '004_Homepage_Desktop_Tall']);
  assert.deepEqual(wp.children.filter((c) => c.type === 'SECTION').map((c) => c.name), ['Desktop', 'Mobile', 'Interaction States']);
  const f = (n: string) => frames.find((x) => x.name === n)!;
  assert.equal(f('001_Homepage_Desktop').fills[0].type, 'SOLID');
  const img = f('001_Homepage_Desktop').children[0];
  assert.equal(img.strokeAlign, 'OUTSIDE');
  assert.equal(img.x, 800, '800 px padding around the image (bleed)');
  assert.ok(f('003_Homepage_Desktop_MenuOpen').children.length >= 2, 'wide screenshot split into sections');
  assert.equal(uiLog.filter((o) => o.op === 'loadWebSource').length, 4);
  assert.equal(uiLog.filter((o) => o.op === 'commitWeb').length, 4, 'one PDF record per frame');
});

test('duplicates are detected; replacing removes only that frame', async () => {
  sent.length = 0;
  await send({ type: 'web-generate', items: [items[0]], settings: S, replaceExisting: false });
  assert.deepEqual(last('web-duplicates').names, ['001_Homepage_Desktop']);
  await send({ type: 'web-generate', items: [items[0]], settings: S, replaceExisting: true });
  assert.equal(last('web-finished').completed, 1);
  const all = webPage().findAll((n) => n.type === 'FRAME' && n.getPluginData('mlrKind') === 'web');
  assert.equal(all.length, 4, 'other frames kept, none duplicated');
});

test('settings validation and empty selection are reported, token storage works', async () => {
  sent.length = 0;
  await send({ type: 'web-generate', items: [], settings: S, replaceExisting: false });
  assert.match(last('web-error').message, /No website screenshots/);
  await send({ type: 'web-generate', items: [items[0]], settings: { ...S, jpgQuality: 0 }, replaceExisting: false });
  assert.match(last('web-error').message, /quality/i);
  await send({ type: 'store-set', key: 'k', value: { a: 1 } });
  await send({ type: 'store-get', key: 'k' });
  assert.deepEqual(last('store-value'), { type: 'store-value', key: 'k', value: { a: 1 } });
});

test('website output is exactly three Figma pages: MLR Submission, Website Screens (everything), Sitemap Audit & Page Inventory', async () => {
  await main;
  const all = [
    ...items,
    it('e', 5, '005_Homepage_Desktop_Popup', 'desktop', 'Newsletter popup', 'popup', 800, 600, 'Popups'),
    it('f', 6, '006_Homepage_Tablet', 'tablet', 'Default', 'default', 768, 1024, 'Tablet'),
  ];
  await send({ type: 'web-generate', items: all.map((x) => ({ ...x, targetPage: 'ignored', fileName: x.frameName + '.jpg', shotType: 'full' })), settings: S, replaceExisting: true, profile: 'screens' });
  assert.equal(last('web-finished').completed, all.length, JSON.stringify(last('web-error')));
  const names = root.children.map((p) => p.name);
  assert.ok(names.includes('Website Screens'), names.join('|'));
  assert.ok(!names.some((n) => /^Website Screens - /.test(n) || n === 'Website Popups & Modals' || n === 'Website Interactions'), 'no per-device / per-kind pages: ' + names.join('|'));
  const pg = root.children.find((p) => p.name === 'Website Screens')!;
  const cards = pg.children.filter((c) => c.type === 'FRAME');
  assert.equal(cards.length, all.length);
  const groups = new Set(cards.map((c) => c.getPluginData('webGroup')));
  assert.deepEqual([...groups].sort(), ['Desktop', 'Interactions', 'Mobile', 'Popups & Modals', 'Tablet']);
  const labels = pg.children.filter((c) => c.type === 'TEXT').map((c: Any) => c.characters);
  assert.ok(labels.some((l: string) => l.startsWith('Popups & Modals')) && labels.some((l: string) => l.startsWith('Tablet')), labels.join('|'));
  // bands stack top to bottom: Desktop above Tablet above Mobile above Popups above Interactions
  const yOf = (g: string) => Math.min(...cards.filter((c) => c.getPluginData('webGroup') === g).map((c) => c.y));
  assert.ok(yOf('Desktop') < yOf('Tablet') && yOf('Tablet') < yOf('Mobile') && yOf('Mobile') < yOf('Popups & Modals') && yOf('Popups & Modals') < yOf('Interactions'));
});

test('Sitemap Audit and Page Inventory are created on ONE page, sitemap above inventory', async () => {
  await main;
  const { buildSite, layoutSitemap } = await import('../src/shared/site');
  const { buildInventory } = await import('../src/shared/inventory');
  const pg = (url: string, seq: number, links: string[]): Any => ({ url, finalUrl: url, title: url, http: 200, category: seq ? 'inner' : 'homepage', depth: seq ? 1 : 0, sources: ['link'], discoverySeq: seq, links, breadcrumb: [], files: [], externals: [], forms: 0, multiStepForms: 0 });
  const pages = [pg('https://e.com/', 0, ['https://e.com/a']), pg('https://e.com/a', 1, [])];
  const site = buildSite(pages, 'https://e.com/'); const layout = layoutSitemap(site); const inv = buildInventory(pages, site, []);
  await send({ type: 'web-sitemap', layout, host: 'e.com' });
  await send({ type: 'web-inventory', inventory: inv, host: 'e.com' });
  await new Promise((r) => setTimeout(r, 50));
  const p = root.children.filter((x) => x.name === 'Sitemap Audit & Page Inventory');
  assert.equal(p.length, 1, root.children.map((x) => x.name).join('|'));
  const kinds = p[0].children.map((c) => c.getPluginData('mlrKind'));
  assert.ok(kinds.includes('sitemap') && kinds.includes('inventory'), kinds.join());
  const sm = p[0].children.find((c) => c.getPluginData('mlrKind') === 'sitemap')!; const iv = p[0].children.find((c) => c.getPluginData('mlrKind') === 'inventory')!;
  assert.ok(iv.y >= sm.y + sm.height, 'inventory below sitemap');
  assert.ok(!root.children.some((x) => x.name === 'Sitemap Audit' || x.name === 'Page Inventory'));
});
