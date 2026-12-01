import type { Browser, BrowserContext, Page } from 'playwright-core';
import crypto from 'node:crypto';
import path from 'node:path';
import type { DeviceType } from '../../src/shared/messages';
import { isSameOrigin, normalizeUrl } from '../../src/shared/website';
import { captureFullPage, prepare } from './capture';
import { newContext } from './crawler';

export interface LiveSession {
  id: string;
  device: DeviceType;
  start: string;
  hosts: string[];
  viewport: { width: number; height: number };
  ctx: BrowserContext;
  page: Page;
  lastUsed: number;
  status: number | null;
}

/** Live browser sessions for the plugin's Preview screen (same-origin, no form submission). */
export class LiveManager {
  private sessions = new Map<string, LiveSession>();
  private timer: NodeJS.Timeout;
  constructor(private browser: Browser, private maxSessions = 4, private idleMs = 5 * 60_000) {
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref();
  }

  async open(o: { url: string; start: string; hosts: string[]; device: DeviceType; viewport: { width: number; height: number }; timeoutMs: number }): Promise<LiveSession> {
    const url = normalizeUrl(o.url);
    if (!url || !isSameOrigin(url, o.start, o.hosts)) throw new Error('The live view only opens pages from the scanned website.');
    if (this.sessions.size >= this.maxSessions) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      await this.close(oldest.id);
    }
    const ctx = await newContext(this.browser, o.device, o.viewport, { start: o.start, hosts: o.hosts });
    const page = await ctx.newPage();
    page.setDefaultTimeout(o.timeoutMs);
    const s: LiveSession = { id: crypto.randomUUID(), device: o.device, start: o.start, hosts: o.hosts, viewport: o.viewport, ctx, page, lastUsed: Date.now(), status: null };
    this.sessions.set(s.id, s);
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: o.timeoutMs }).catch(() => null);
    s.status = resp?.status() ?? null;
    await page.waitForLoadState('load', { timeout: 8000 }).catch(() => undefined);
    return s;
  }

  get(id: string): LiveSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Live session not found or expired.');
    s.lastUsed = Date.now();
    return s;
  }

  async frame(id: string): Promise<Buffer> {
    const s = this.get(id);
    return s.page.screenshot({ type: 'jpeg', quality: 62, caret: 'hide', animations: 'allow' });
  }

  async input(id: string, ev: { type: string; x?: number; y?: number; dy?: number; key?: string; url?: string }) {
    const s = this.get(id);
    const p = s.page;
    switch (ev.type) {
      case 'click':
        await p.mouse.click(clamp(ev.x, s.viewport.width), clamp(ev.y, s.viewport.height));
        break;
      case 'move':
        await p.mouse.move(clamp(ev.x, s.viewport.width), clamp(ev.y, s.viewport.height));
        break;
      case 'wheel':
        await p.mouse.wheel(0, Math.max(-3000, Math.min(3000, ev.dy ?? 0)));
        break;
      case 'key':
        if (ev.key && /^(Escape|Tab|Home|End|PageDown|PageUp|ArrowDown|ArrowUp|ArrowLeft|ArrowRight)$/.test(ev.key)) await p.keyboard.press(ev.key);
        break;
      case 'goto': {
        const n = ev.url ? normalizeUrl(ev.url, p.url()) : null;
        if (!n || !isSameOrigin(n, s.start, s.hosts)) throw new Error('Only pages from the scanned website can be opened.');
        const r = await p.goto(n, { waitUntil: 'domcontentloaded', timeout: 30000 });
        s.status = r?.status() ?? null;
        break;
      }
      case 'back':
        await p.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);
        break;
      case 'reload': {
        const r = await p.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        s.status = r?.status() ?? null;
        break;
      }
      default:
        throw new Error('Unsupported input.');
    }
    await p.waitForTimeout(150);
    return { url: p.url(), title: await p.title().catch(() => ''), status: s.status };
  }

  /** Full-page capture of the live page exactly as it looks right now (used for manual states). */
  async capture(id: string, dir: string, base: string, maxHeight: number) {
    const s = this.get(id);
    const scrollY = await s.page.evaluate(() => window.scrollY).catch(() => 0);
    await prepare(s.page, { timeoutMs: 15000, scroll: false, maxHeight });
    const cap = await captureFullPage(s.page, path.join(dir, 'shots'), base, s.viewport.width, maxHeight);
    await s.page.evaluate((y) => window.scrollTo(0, y), scrollY).catch(() => undefined);
    return { cap, url: s.page.url(), title: await s.page.title().catch(() => ''), status: s.status };
  }

  async close(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    await s.ctx.close().catch(() => undefined);
  }

  private sweep() {
    const now = Date.now();
    for (const s of this.sessions.values()) if (now - s.lastUsed > this.idleMs) void this.close(s.id);
  }

  async closeAll() {
    clearInterval(this.timer);
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }
}

const clamp = (v: number | undefined, max: number) => Math.max(0, Math.min(max - 1, Math.round(v ?? 0)));
