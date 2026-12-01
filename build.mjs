import { build, context } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

const codeOpts = { entryPoints: ['src/code/main.ts'], bundle: true, outfile: 'dist/code.js', target: 'es2017', format: 'iife', logLevel: 'info' };
const uiOpts = { entryPoints: ['src/ui/main.ts'], bundle: true, write: false, target: 'es2019', format: 'iife', minify: true, logLevel: 'info' };

function inlineUi(result) {
  const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = readFileSync('src/ui/ui.html', 'utf8').replace('<!--SCRIPT-->', () => `<script>${js}</script>`);
  writeFileSync('dist/ui.html', html);
  console.log(`dist/ui.html  ${(html.length / 1024).toFixed(0)} KB`);
}

if (watch) {
  const c = await context(codeOpts);
  const u = await context({ ...uiOpts, plugins: [{ name: 'inline', setup(b) { b.onEnd(inlineUi); } }] });
  await Promise.all([c.watch(), u.watch()]);
} else {
  await build(codeOpts);
  inlineUi(await build(uiOpts));
}
