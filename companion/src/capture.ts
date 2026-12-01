import type { Page } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import type { ShotChunk } from '../../src/shared/website';

export const CHUNK_HEIGHT = 8000;

export interface Captured {
  width: number;
  height: number;
  chunks: ShotChunk[];
  truncated: boolean;
}

/** Waits for the page to become visually stable and triggers lazy-loaded content by scrolling through it. */
export async function prepare(page: Page, o: { timeoutMs: number; scroll: boolean; maxHeight: number }): Promise<void> {
  await page.waitForLoadState('load', { timeout: o.timeoutMs }).catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  await page.evaluate(() => (document as any).fonts?.ready ?? null).catch(() => undefined);
  if (o.scroll) {
    await page
      .evaluate(async (maxH: number) => {
        const step = Math.max(300, Math.floor(window.innerHeight * 0.7));
        let y = 0;
        for (let i = 0; i < 160; i++) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 110));
          const h = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
          if (y + window.innerHeight >= h || y >= maxH) break;
          y += step;
        }
        window.scrollTo(0, 0);
      }, o.maxHeight)
      .catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
  }
  await page
    .evaluate(async () => {
      const imgs = Array.from(document.images);
      await Promise.all(
        imgs.map((i) => (i.complete ? null : new Promise<void>((r) => { i.addEventListener('load', () => r()); i.addEventListener('error', () => r()); setTimeout(r, 4000); }))),
      );
    })
    .catch(() => undefined);
  await page.waitForTimeout(250);
}

export async function pageHeight(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, window.innerHeight));
}

/** Full scrollable page as PNG chunks of <= 8000 px (kept 1:1 – never resampled). */
export async function captureFullPage(page: Page, dir: string, base: string, width: number, maxHeight: number): Promise<Captured> {
  fs.mkdirSync(dir, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  const full = await pageHeight(page);
  const height = Math.min(full, maxHeight);
  const chunks: ShotChunk[] = [];
  for (let y = 0, i = 0; y < height; y += CHUNK_HEIGHT, i++) {
    const h = Math.min(CHUNK_HEIGHT, height - y);
    const buf = await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y, width, height: h }, animations: 'allow', caret: 'hide' });
    fs.writeFileSync(path.join(dir, `${base}-${i}.png`), buf);
    chunks.push({ y, height: h });
  }
  return { width, height, chunks, truncated: full > maxHeight };
}

/** Only what is visible in the viewport (for menus, popups and other overlays). */
export async function captureViewport(page: Page, dir: string, base: string, width: number, height: number): Promise<Captured> {
  fs.mkdirSync(dir, { recursive: true });
  const buf = await page.screenshot({ type: 'png', fullPage: false, caret: 'hide' });
  fs.writeFileSync(path.join(dir, `${base}-0.png`), buf);
  return { width, height, chunks: [{ y: 0, height }], truncated: false };
}
