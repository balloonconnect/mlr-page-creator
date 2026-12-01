// stdin: {items:[{id,width,height}], settings} -> stdout: {itemId: layout}  (same engine as the Figma Design output)
import { buildLayout, DEFAULT_SETTINGS } from '../src/shared/geometry';
let s = '';
process.stdin.on('data', (d) => (s += d));
process.stdin.on('end', () => {
  const { items, settings } = JSON.parse(s);
  const st = { ...DEFAULT_SETTINGS, ...settings };
  const out: Record<string, unknown> = {};
  for (const i of items) out[i.id] = buildLayout(i.width, i.height, st);
  console.log(JSON.stringify(out));
});
