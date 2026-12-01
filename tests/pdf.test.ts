import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { buildLayout, DEFAULT_SETTINGS, pdfPageGeometry } from '../src/shared/geometry';
import { buildPdf, PageRecord } from '../src/ui/pdfGenerator';

const hasPil = spawnSync('python3', ['-c', 'import PIL']).status === 0;
const hasPpm = spawnSync('which', ['pdftoppm']).status === 0;

async function makeRecord(dir: string, name: string, w: number, h: number, s: typeof DEFAULT_SETTINGS, tileMax: number): Promise<{ rec: PageRecord; planFile: string }> {
  const layout = buildLayout(w, h, s, tileMax);
  const planFile = join(dir, `${name}.json`);
  writeFileSync(planFile, JSON.stringify({ layout }));
  const out = join(dir, name);
  execFileSync('python3', ['scripts/jpgtools.py', 'tiles', planFile, out, '95']);
  const jpg = layout.sections.map((sec) => sec.tiles.map((_, t) => new Uint8Array(readFileSync(join(out, `s${sec.index}t${t}.jpg`)))));
  return { rec: { artboardId: name, name, device: 'desktop', seq: 0, layout, jpg }, planFile };
}

test('PDF: split sections share ONE page, exact size, pixel-accurate (scaled-down Test C/D)', { skip: !(hasPil && hasPpm) }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mlr-'));
  // scaled-down analogue of the real rules: padding 80, gap 40, max section 1200, tiles 700
  const s = { ...DEFAULT_SETTINGS, padding: 80, sectionGap: 40, maxSectionWidth: 1200, strokeWidth: 2 };
  const a = await makeRecord(dir, 'A-single', 640, 300, s, 700);
  const c = await makeRecord(dir, 'C-two', 1450, 320, s, 700);
  const d = await makeRecord(dir, 'D-three', 2800, 260, s, 700);
  const bytes = await buildPdf([a.rec, c.rec, d.rec], s);
  const pdf = join(dir, 'out.pdf');
  writeFileSync(pdf, bytes);

  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 3, 'one PDF page per artboard, never per section');
  const sizes = doc.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  assert.deepEqual(sizes, [
    [640 + 160, 300 + 160],
    [1450 + 40 + 160, 320 + 160],
    [2800 + 80 + 160, 260 + 160],
  ]);
  assert.equal(c.rec.layout.sections.length, 2);
  assert.equal(d.rec.layout.sections.length, 3);

  for (const [i, x] of [a, c, d].entries()) {
    const prefix = join(dir, `r${i}`);
    execFileSync('pdftoppm', ['-png', '-r', '72', '-f', String(i + 1), '-l', String(i + 1), '-singlefile', pdf, prefix]);
    const r = spawnSync('python3', ['scripts/jpgtools.py', 'check', `${prefix}.png`, x.planFile], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${x.rec.name}: ${r.stdout}${r.stderr}`);
  }
});

test('PDF: pages beyond 14,400 pt keep physical size through UserUnit', { skip: !hasPil }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mlr-'));
  // real Test C numbers, but 1px tall image so the fixture stays tiny: MLR = 16500 wide
  const s = { ...DEFAULT_SETTINGS, strokeWidth: 2 };
  const c = await makeRecord(dir, 'C-real', 14500, 40, s, 4096);
  assert.equal(c.rec.layout.mlrWidth, 16500);
  assert.deepEqual(c.rec.layout.sections.map((x) => x.width), [12000, 2500]);
  const bytes = await buildPdf([c.rec], s);
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const g = pdfPageGeometry(16500, 40 + 1600);
  const uu = page.node.get(PDFName.of('UserUnit'));
  assert.ok(uu, 'UserUnit set');
  assert.equal(g.userUnit, 2);
  assert.ok(Math.abs(page.getWidth() * g.userUnit - 16500) < 1e-6);
  assert.ok(page.getWidth() <= 14400);
});

test('PDF: refuses empty input and missing tiles loudly', async () => {
  await assert.rejects(() => buildPdf([], DEFAULT_SETTINGS));
  const layout = buildLayout(100, 100, DEFAULT_SETTINGS);
  await assert.rejects(() => buildPdf([{ artboardId: 'x', name: 'x', device: 'desktop', seq: 0, layout, jpg: [[]] }], DEFAULT_SETTINGS), /missing image data/);
});
