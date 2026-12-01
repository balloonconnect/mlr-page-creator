import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout, DEFAULT_SETTINGS, splitLengths, planTiles, pdfPageGeometry, countTiles } from '../src/shared/geometry';

const S = DEFAULT_SETTINGS;

test('A: 1920 desktop => one section, +1600 on each axis', () => {
  const p = buildLayout(1920, 1080, S);
  assert.equal(p.sections.length, 1);
  assert.equal(p.mlrWidth, 3520);
  assert.equal(p.mlrHeight, 2680);
  assert.equal(p.sections[0].pageX, 800);
  assert.equal(p.sections[0].pageY, 800);
});

test('B: 390 mobile => identical bleed rules', () => {
  const p = buildLayout(390, 844, S);
  assert.equal(p.sections.length, 1);
  assert.equal(p.mlrWidth, 1990);
  assert.equal(p.mlrHeight, 2444);
});

test('C: 14500 => 12000 + 2500, one 400 gap, MLR width 16500', () => {
  const p = buildLayout(14500, 3000, S);
  assert.deepEqual(p.sections.map((s) => s.width), [12000, 2500]);
  assert.equal(p.gaps, 1);
  assert.equal(p.contentWidth, 14900);
  assert.equal(p.mlrWidth, 16500);
  assert.equal(p.mlrHeight, 4600);
  assert.equal(p.sections[1].pageX, 800 + 12000 + 400);
  assert.equal(p.sections[1].srcX, 12000);
});

test('D: 28000 => 12000 + 12000 + 4000, two gaps', () => {
  const p = buildLayout(28000, 2000, S);
  assert.deepEqual(p.sections.map((s) => s.width), [12000, 12000, 4000]);
  assert.equal(p.gaps, 2);
  assert.equal(p.contentWidth, 28800);
  assert.equal(p.mlrWidth, 30400);
  assert.deepEqual(p.sections.map((s) => s.pageX), [800, 13200, 25600]);
  assert.deepEqual(p.sections.map((s) => s.srcX), [0, 12000, 24000]);
});

test('boundaries: 12000 not split, 12001 split into 12000 + 1', () => {
  assert.equal(buildLayout(12000, 100, S).sections.length, 1);
  assert.deepEqual(buildLayout(12001, 100, S).sections.map((s) => s.width), [12000, 1]);
});

test('sections tile the source exactly: no gaps, overlaps or lost pixels', () => {
  for (const w of [1, 4095, 4096, 4097, 11999, 12000, 12001, 24000, 28000, 35555]) {
    const p = buildLayout(w, 5000, S);
    let cursor = 0;
    for (const s of p.sections) {
      assert.equal(s.srcX, cursor);
      cursor += s.width;
      assert.ok(s.width <= S.maxSectionWidth);
      // tiles cover the section exactly
      const area = s.tiles.reduce((a, t) => a + t.width * t.height, 0);
      assert.equal(area, s.width * s.height);
      for (const t of s.tiles) {
        assert.ok(t.width <= 4096 && t.height <= 4096);
        assert.ok(t.x + t.width <= s.width && t.y + t.height <= s.height);
      }
    }
    assert.equal(cursor, w);
  }
});

test('tile grid is contiguous', () => {
  const t = planTiles(9000, 9000);
  assert.equal(t.length, 9);
  const last = t[t.length - 1];
  assert.equal(last.x + last.width, 9000);
  assert.equal(last.y + last.height, 9000);
});

test('custom settings flow through', () => {
  const p = buildLayout(5000, 1000, { maxSectionWidth: 2000, sectionGap: 100, padding: 50, strokeWidth: 4 });
  assert.deepEqual(p.sections.map((s) => s.width), [2000, 2000, 1000]);
  assert.equal(p.mlrWidth, 5000 + 200 + 100);
  assert.equal(countTiles(p) > 0, true);
});

test('PDF geometry keeps physical size via UserUnit above 14400', () => {
  const small = pdfPageGeometry(3520, 2680);
  assert.equal(small.userUnit, 1);
  const big = pdfPageGeometry(30400, 4600);
  assert.equal(big.userUnit, 3);
  assert.ok(Math.abs(big.mediaWidth * big.userUnit - 30400) < 1e-9);
  assert.ok(big.mediaWidth <= 14400);
});

test('splitLengths rejects bad input', () => {
  assert.throws(() => splitLengths(0, 10));
  assert.throws(() => splitLengths(10, 0));
});

test('tall: 1440x16000 => 12000 + 4000 side by side on ONE frame', () => {
  const p = buildLayout(1440, 16000, S);
  assert.deepEqual(p.sections.map((s) => s.height), [12000, 4000]);
  assert.deepEqual(p.sections.map((s) => s.srcY), [0, 12000]);
  assert.deepEqual(p.sections.map((s) => s.pageX), [800, 800 + 1440 + 400]);
  assert.deepEqual(p.sections.map((s) => s.pageY), [800, 800]);
  assert.equal(p.mlrWidth, 2 * 1440 + 400 + 1600);
  assert.equal(p.mlrHeight, 12000 + 1600);
});

test('tall + wide: 14500x16000 => 4 sections, column-major, one row', () => {
  const p = buildLayout(14500, 16000, S);
  assert.equal(p.sections.length, 4);
  assert.deepEqual(p.sections.map((s) => [s.srcX, s.srcY]), [[0, 0], [0, 12000], [12000, 0], [12000, 12000]]);
  assert.equal(p.mlrHeight, 12000 + 1600);
  assert.equal(p.mlrWidth, 12000 + 12000 + 2500 + 2500 + 3 * 400 + 1600);
});

test('flow layout: desktop, tablet and mobile flows one below the other, states side by side', async () => {
  const { buildFlowLayout } = await import('../src/shared/geometry');
  const S2 = { ...DEFAULT_SETTINGS };
  const L = buildFlowLayout([
    [{ name: 'Desktop – Default', width: 1440, height: 3000 }, { name: 'Desktop – Menu', width: 1440, height: 900 }],
    [{ name: 'Tablet – Default', width: 768, height: 2000 }],
    [{ name: 'Mobile – Default', width: 390, height: 14000 }],
  ], S2);
  assert.equal(L.sections.length, 5); // the 14000px mobile screenshot is cut at 12000
  const d = L.sections.filter((x) => x.name.startsWith('Desktop'));
  assert.equal(d[0].pageX, S2.padding); assert.equal(d[1].pageX, S2.padding + 1440 + S2.sectionGap);
  assert.equal(d[0].pageY, S2.padding);
  const t = L.sections.find((x) => x.name.startsWith('Tablet'))!;
  assert.equal(t.pageY, S2.padding + 3000 + S2.sectionGap); // tablet row starts below the tallest desktop screen
  const m = L.sections.filter((x) => x.name.startsWith('Mobile'));
  assert.equal(m.length, 2); assert.equal(m[0].pageY, t.pageY + 2000 + S2.sectionGap);
  assert.equal(L.mlrWidth, S2.padding * 2 + 1440 * 2 + S2.sectionGap);
  assert.equal(L.mlrHeight, S2.padding * 2 + 3000 + 2000 + 12000 + 2 * S2.sectionGap);
  assert.deepEqual(L.sections.map((x) => x.index), [0, 1, 2, 3, 4]);
  assert.deepEqual(L.sections.map((x) => x.itemIndex), [0, 1, 2, 3, 3]);
});
