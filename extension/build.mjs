import { build } from 'esbuild';
import { mkdirSync, copyFileSync } from 'node:fs';
const out = process.argv[2] || 'dist';
mkdirSync(out, { recursive: true });
await build({ entryPoints: { app: 'src/app.ts', background: 'src/background.ts', 'timer-worker': 'src/timer-worker.ts' }, bundle: true, outdir: out, target: 'es2020', format: 'iife', logLevel: 'info' });
for (const f of ['manifest.json', 'app.html', 'icon16.png', 'icon48.png', 'icon128.png']) copyFileSync(f, `${out}/${f}`);
