import type { Browser, BrowserContext, Page } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SCAN, InteractionReport, JobEvent, PageCategory, PageInfo, Robots, ScanOptions, ScanSummary, StateKind, WebItem,
  categorize, isCrawlablePath, isSameOrigin, normalizeUrl, pageNameFromUrl, parseRobots, parseSitemap, fileKindOf, shotFileName, ELEMENT_LABEL, FileKind,
} from '../../src/shared/website';
import type { DeviceType } from '../../src/shared/messages';
import { captureFullPage, captureViewport, pageHeight, prepare, type Captured } from './capture';
import { detectOverlays, domSignature, recollect, sha } from './interactions';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const UA = 'Mozilla/5.0 (compatible; MLRPageCreator/1.0; +local-capture)';

/** Same init script for every context (esbuild/tsx inject __name into serialised functions). */
export const INIT = 'window.__name = window.__name || function (f) { return f; };';

export async function newContext(browser: Browser, device: DeviceType, vp: { width: number; height: number }, approvedOnly?: { start: string; hosts: string[] }): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 1,
    isMobile: device !== 'desktop',
    hasTouch: device !== 'desktop',
    userAgent: device === 'mobile' ? UA.replace('Mozilla/5.0', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)') + ' Mobile' : device === 'tablet' ? UA.replace('Mozilla/5.0', 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)') : UA,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    acceptDownloads: false,
    ignoreHTTPSErrors: false,
  });
  await ctx.addInitScript(INIT);
  // Safety: never let a main-frame navigation leave the approved origins or submit a form (non-GET document request).
  await ctx.route('**/*', (route) => {
    const req = route.request();
    if (req.isNavigationRequest() && req.frame().parentFrame() === null) {
      if (req.method() !== 'GET' && req.method() !== 'HEAD') return route.abort('blockedbyclient');
      if (approvedOnly && !isSameOrigin(req.url(), approvedOnly.start, approvedOnly.hosts)) return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  return ctx;
}

interface Harvest { links: { to: string; src: string }[]; breadcrumb: string[]; files: { url: string; kind: FileKind; external: boolean }[]; externals: string[]; forms: number; multiStepForms: number }

interface QueueEntry {
  url: string;
  depth: number;
  source: string;
  seq: number;
}

const DEVICES: DeviceType[] = ['desktop', 'tablet', 'mobile'];

export class ScanJob {
  vpOf(device: DeviceType) { return device === 'mobile' ? this.opts.mobile : device === 'tablet' ? this.opts.tablet : this.opts.desktop; }
  readonly events: JobEvent[] = [];
  status: 'running' | 'crawled' | 'done' | 'cancelled' | 'error' = 'running';
  readonly pages = new Map<string, PageInfo>();
  private discovering = true;
  readonly items = new Map<string, WebItem>();
  private cancelled = false;
  private seq = 0;
  private itemSeq = 0;
  private queue: QueueEntry[] = [];
  private known = new Map<string, QueueEntry>(); // normalised url -> entry
  private visited = new Set<string>();
  private stats = { pages: 0, shots: 0, interactions: 0, failed: 0 };
  private ir: InteractionReport = { discovered: 0, tested: 0, captured: 0, unsupported: 0, failed: 0 };
  private skippedExternal = new Set<string>();
  private skippedRobots = new Set<string>();
  private bySource: Record<string, number> = {};
  private manualReview = new Set<string>();
  private robots: Robots | null = null;
  private errorPages: Record<string, 'captured' | 'not discovered'> = { '404': 'not discovered', '403': 'not discovered' };
  private contexts: Partial<Record<DeviceType, BrowserContext>> = {};
  readonly start: string;
  readonly opts: ScanOptions;

  constructor(readonly id: string, opts: Partial<ScanOptions> & { url: string }, readonly dir: string, private browser: Browser) {
    this.opts = { ...DEFAULT_SCAN, ...opts } as ScanOptions;
    this.opts.desktop = { ...DEFAULT_SCAN.desktop, ...(opts.desktop ?? {}) };
    this.opts.mobile = { ...DEFAULT_SCAN.mobile, ...(opts.mobile ?? {}) };
    this.opts.tablet = { ...DEFAULT_SCAN.tablet, ...(opts.tablet ?? {}) };
    const n = normalizeUrl(opts.url);
    if (!n) throw new Error('Enter a valid http(s) website URL, e.g. https://example.com');
    this.start = n;
    fs.mkdirSync(dir, { recursive: true });
  }

  cancel() {
    this.cancelled = true;
  }
  private emit(e: JobEvent) {
    this.events.push(e);
  }
  private log(msg: string) {
    this.emit({ t: 'log', msg });
  }
  private progress(url: string, device: string, operation: string, pct?: number) {
    const total = this.stats.pages + this.queue.length;
    this.emit({
      t: 'progress', url, device, operation, pages: this.known.size, shots: this.stats.shots, interactions: this.stats.interactions, failed: this.stats.failed,
      pct: pct ?? Math.min(99, Math.round((this.stats.pages / Math.max(1, Math.min(total, this.opts.maxPages))) * 100)),
    });
  }

  contextFor(device: DeviceType): Promise<BrowserContext> {
    const c = this.contexts[device];
    if (c) return Promise.resolve(c);
    return newContext(this.browser, device, this.vpOf(device), { start: this.start, hosts: this.opts.approvedHosts }).then((x) => (this.contexts[device] = x));
  }

  // ---------------------------------------------------------------- discovery
  private enqueue(raw: string, depth: number, source: string, base?: string): boolean {
    if (!this.discovering) return false;
    const n = normalizeUrl(raw, base);
    if (!n) return false;
    if (!isSameOrigin(n, this.start, this.opts.approvedHosts)) {
      this.skippedExternal.add(n);
      return false;
    }
    if (!isCrawlablePath(n)) return false;
    if (this.known.has(n)) return false;
    if (this.opts.respectRobots && this.robots && !this.robots.allowed(new URL(n).pathname + new URL(n).search)) {
      this.skippedRobots.add(n);
      return false;
    }
    // avoid crawl traps: at most 8 query variants of one path
    const u = new URL(n);
    if (u.search) {
      const same = [...this.known.keys()].filter((k) => k.startsWith(u.origin + u.pathname + '?')).length;
      if (same >= 8) return false;
    }
    if (depth > this.opts.maxDepth) return false;
    if (this.known.size >= this.opts.maxPages * 3) return false; // hard memory guard on the frontier
    const e: QueueEntry = { url: n, depth, source, seq: this.seq++ };
    this.known.set(n, e);
    this.queue.push(e);
    this.bySource[source] = (this.bySource[source] ?? 0) + 1;
    return true;
  }

  private async httpText(url: string, timeoutMs = 10000): Promise<{ status: number; text: string } | null> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      const r = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': UA }, redirect: 'follow' });
      clearTimeout(t);
      if (!isSameOrigin(r.url, this.start, this.opts.approvedHosts)) return null;
      return { status: r.status, text: r.status < 400 ? await r.text() : '' };
    } catch {
      return null;
    }
  }

  private async discoverSitemaps() {
    const origin = new URL(this.start).origin;
    const todo = [...(this.robots?.sitemaps ?? []), origin + '/sitemap.xml', origin + '/sitemap_index.xml'];
    const done = new Set<string>();
    let fetched = 0;
    while (todo.length && fetched < 25 && !this.cancelled) {
      const sm = todo.shift()!;
      const n = normalizeUrl(sm);
      if (!n || done.has(n) || !isSameOrigin(n, this.start, this.opts.approvedHosts)) continue;
      done.add(n);
      const r = await this.httpText(sm);
      fetched++;
      if (!r || r.status >= 400 || !/<(urlset|sitemapindex)[\s>]/i.test(r.text)) continue;
      const { urls, sitemaps } = parseSitemap(r.text);
      todo.push(...sitemaps);
      let added = 0;
      for (const u of urls) if (this.enqueue(u, 1, 'sitemap.xml')) added++;
      this.log(`Sitemap ${sm}: ${urls.length} URL(s), ${added} new.`);
    }
  }

  // ---------------------------------------------------------------- main run
  async run(): Promise<void> {
    try {
      this.log(`Scanning ${this.start} (same origin only).`);
      const origin = new URL(this.start).origin;
      if (this.opts.respectRobots) {
        const r = await this.httpText(origin + '/robots.txt');
        if (r && r.status < 400 && r.text) {
          this.robots = parseRobots(r.text);
          this.log('robots.txt loaded and will be respected.');
        }
      }
      const delay = Math.max(this.opts.crawlDelayMs, this.robots?.crawlDelayMs ?? 0);
      this.enqueue(this.start, 0, 'start');
      await this.discoverSitemaps();
      // the start page always goes first
      this.queue.sort((a, b) => (a.depth === 0 ? -1 : b.depth === 0 ? 1 : a.seq - b.seq));

      let first = true;
      while (this.queue.length && this.stats.pages < this.opts.maxPages && !this.cancelled) {
        const e = this.queue.shift()!;
        if (this.visited.has(e.url)) continue;
        if (!first) await sleep(delay);
        first = false;
        await this.processUrl(e);
      }
      if (!this.cancelled) await this.probeErrorPages();
      this.status = this.cancelled ? 'cancelled' : 'done';
    } catch (err) {
      this.status = 'error';
      this.emit({ t: 'error', message: (err as Error).message });
    } finally {
      await Promise.all(Object.values(this.contexts).map((c) => c?.close().catch(() => undefined)));
      this.contexts = {};
      this.progress('', '', this.cancelled ? 'Cancelled' : 'Finished', 100);
      this.emit({ t: 'done', summary: this.summary() });
    }
  }


  // ---------------------------------------------------------------- phase 1: crawl only (no screenshots)
  async crawl(): Promise<void> {
    this.discovering = true;
    try {
      this.log(`Crawling ${this.start} (same origin only, no forms are submitted).`);
      const origin = new URL(this.start).origin;
      if (this.opts.respectRobots) {
        const r = await this.httpText(origin + '/robots.txt');
        if (r && r.status < 400 && r.text) {
          this.robots = parseRobots(r.text);
          this.log('robots.txt loaded and will be respected.');
        }
      }
      const delay = Math.max(this.opts.crawlDelayMs, this.robots?.crawlDelayMs ?? 0);
      this.enqueue(this.start, 0, 'start');
      await this.discoverSitemaps();
      this.queue.sort((a, b) => (a.depth === 0 ? -1 : b.depth === 0 ? 1 : a.seq - b.seq));
      let first = true;
      while (this.queue.length && this.pages.size < this.opts.maxPages && !this.cancelled) {
        const e = this.queue.shift()!;
        if (this.visited.has(e.url)) continue;
        if (!first) await sleep(delay);
        first = false;
        await this.crawlUrl(e);
      }
      this.status = this.cancelled ? 'cancelled' : 'crawled';
    } catch (err) {
      this.status = 'error';
      this.emit({ t: 'error', message: (err as Error).message });
    } finally {
      await Promise.all(Object.values(this.contexts).map((c) => c?.close().catch(() => undefined)));
      this.contexts = {};
      const all = [...this.pages.values()];
      this.progress('', '', this.cancelled ? 'Cancelled' : 'Crawl finished', 100);
      this.emit({ t: 'crawl-done', summary: { total: all.length, duplicates: all.filter((p) => p.duplicateOf).length, errors: all.filter((p) => (p.http ?? 0) >= 400 || p.error).length, skippedExternal: this.skippedExternal.size, skippedByRobots: this.skippedRobots.size, discoveredBySource: this.bySource, cancelled: this.cancelled } });
    }
  }

  private async crawlUrl(e: QueueEntry): Promise<void> {
    this.visited.add(e.url);
    this.progress(e.url, 'desktop', 'Reading page');
    const info: PageInfo = { url: e.url, finalUrl: e.url, title: '', http: null, category: categorize(e.url, this.start, null), depth: e.depth, sources: [e.source], discoverySeq: e.seq, links: [], breadcrumb: [], files: [], externals: [], forms: 0, multiStepForms: 0 };
    const ctx = await this.contextFor('desktop');
    const page = await ctx.newPage();
    page.setDefaultTimeout(this.opts.pageTimeoutMs);
    try {
      const resp = await this.gotoWithRetry(page, e.url);
      info.http = resp?.status() ?? null;
      const ctype = (await resp?.headerValue('content-type')) ?? '';
      if (ctype && !/html|xml/i.test(ctype)) { this.log(`Skipped non-HTML resource: ${e.url}`); return; }
      const finalUrl = normalizeUrl(page.url()) ?? e.url;
      if (!isSameOrigin(finalUrl, this.start, this.opts.approvedHosts)) { this.log(`Redirected outside the site, skipped: ${e.url}`); return; }
      info.finalUrl = finalUrl;
      await prepare(page, { timeoutMs: this.opts.pageTimeoutMs, scroll: false, maxHeight: this.opts.maxPageHeight });
      Object.assign(info, await this.harvestLinks(page, e, finalUrl));
      info.title = (await page.title().catch(() => '')).trim();
      info.category = categorize(finalUrl, this.start, info.http);
      const canon = await page.evaluate(() => document.querySelector('link[rel=canonical]')?.getAttribute('href') ?? '').catch(() => '');
      const cn = canon ? normalizeUrl(canon, finalUrl) : null;
      if (cn && isSameOrigin(cn, this.start, this.opts.approvedHosts)) {
        info.canonical = cn;
        if (cn !== finalUrl) { this.enqueue(cn, e.depth + 1, 'canonical'); info.duplicateOf = cn; }
      }
      if (finalUrl !== e.url) {
        info.redirectTo = finalUrl;
        this.visited.add(finalUrl);
        if (!info.duplicateOf) info.duplicateOf = finalUrl;
        if (this.pages.has(finalUrl)) info.duplicateOf = finalUrl;
      }
    } catch (err) {
      info.error = (err as Error).message.split('\n')[0];
    } finally {
      await page.close().catch(() => undefined);
    }
    this.pages.set(info.url, info);
    this.emit({ t: 'page', page: info });
    this.progress(e.url, 'desktop', 'Reading page');
  }

  // ---------------------------------------------------------------- phase 2: screenshots of the chosen URLs
  async capture(urls: string[], interactions?: boolean): Promise<void> {
    this.discovering = false;
    this.cancelled = false;
    this.status = 'running';
    if (interactions !== undefined) this.opts.interactions = interactions;
    this.visited.clear();
    this.stats = { pages: 0, shots: 0, interactions: 0, failed: 0 };
    try {
      const list = urls.map((u) => this.pages.get(u)).filter((p): p is PageInfo => !!p);
      this.log(`Capturing ${list.length} page(s) on desktop and mobile.`);
      this.queue = list.map((p) => ({ url: p.url, depth: p.depth, source: p.sources[0] ?? 'crawl', seq: p.discoverySeq }));
      const total = this.queue.length;
      let n = 0;
      while (this.queue.length && !this.cancelled) {
        const e = this.queue.shift()!;
        await this.processUrl(e);
        n++;
        this.progress(e.url, 'desktop', 'Capturing', Math.min(99, Math.round((n / Math.max(1, total)) * 100)));
      }
      if (!this.cancelled) await this.probeErrorPages();
      this.status = this.cancelled ? 'cancelled' : 'done';
    } catch (err) {
      this.status = 'error';
      this.emit({ t: 'error', message: (err as Error).message });
    } finally {
      await Promise.all(Object.values(this.contexts).map((c) => c?.close().catch(() => undefined)));
      this.contexts = {};
      this.progress('', '', this.cancelled ? 'Cancelled' : 'Finished', 100);
      this.emit({ t: 'done', summary: this.summary() });
    }
  }

  summary(): ScanSummary {
    const items = [...this.items.values()];
    const captured = items.filter((i) => i.captureStatus === 'captured');
    const urls = new Set(items.map((i) => i.url));
    return {
      uniqueUrls: urls.size,
      desktopShots: captured.filter((i) => i.device === 'desktop' && i.stateKind === 'default' && i.shotType === 'full').length,
      mobileShots: captured.filter((i) => i.device === 'mobile' && i.stateKind === 'default' && i.shotType === 'full').length,
      interactionShots: captured.filter((i) => i.shotType === 'interaction').length,
      failedCaptures: items.filter((i) => i.captureStatus === 'failed').length,
      interactions: this.ir,
      errorPages: this.errorPages,
      manualReview: [...this.manualReview],
      skippedExternal: this.skippedExternal.size,
      skippedByRobots: this.skippedRobots.size,
      discoveredBySource: this.bySource,
      cancelled: this.cancelled,
    };
  }

  // ---------------------------------------------------------------- per URL
  private async processUrl(e: QueueEntry): Promise<void> {
    this.visited.add(e.url);
    this.progress(e.url, 'desktop', 'Opening page');
    let counted = false;
    for (const device of DEVICES) {
      if (this.cancelled) return;
      try {
        const got = await this.processDevice(e, device);
        if (got && !counted) {
          counted = true;
          this.stats.pages++;
        }
        if (got === 'skip') return; // not an HTML page / redirected away – nothing to capture
      } catch (err) {
        this.stats.failed++;
        this.manualReview.add(`${e.url} (${device}): ${(err as Error).message.split('\n')[0]}`);
        this.addFailed(e, device, (err as Error).message);
      }
    }
  }

  private addFailed(e: QueueEntry, device: DeviceType, error: string, http: number | null = null) {
    const id = `i${++this.itemSeq}`;
    const category = categorize(e.url, this.start, http ?? 599);
    const item: WebItem = {
      id, url: e.url, finalUrl: e.url, pageName: pageNameFromUrl(e.url, null, category), category, device,
      viewport: this.vpOf(device), state: 'Default', stateKind: 'default', http,
      captureStatus: 'failed', error: error.split('\n')[0], width: 0, height: 0, chunks: [], discoverySeq: e.seq, stateSeq: 0, sources: [e.source], depth: e.depth,
      shotType: 'full', fileName: shotFileName(pageNameFromUrl(e.url, null, category), device, 'Default', 'full'),
    };
    this.items.set(id, item);
    this.emit({ t: 'item', item });
  }

  private async gotoWithRetry(page: Page, url: string) {
    let lastErr: Error | null = null;
    for (let a = 0; a <= this.opts.retries; a++) {
      if (this.cancelled) break;
      try {
        const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.opts.pageTimeoutMs });
        return resp;
      } catch (err) {
        lastErr = err as Error;
        await sleep(600 * (a + 1));
      }
    }
    throw lastErr ?? new Error('Navigation failed');
  }

  /** returns true when captured, 'skip' when the URL is not a capturable HTML page */
  private async processDevice(e: QueueEntry, device: DeviceType): Promise<boolean | 'skip'> {
    const ctx = await this.contextFor(device);
    const vp = this.vpOf(device);
    const page = await ctx.newPage();
    page.setDefaultTimeout(this.opts.pageTimeoutMs);
    try {
      this.progress(e.url, device, 'Loading page');
      const resp = await this.gotoWithRetry(page, e.url);
      const status = resp?.status() ?? null;
      const ctype = (await resp?.headerValue('content-type')) ?? '';
      if (ctype && !/html|xml/i.test(ctype)) {
        this.log(`Skipped non-HTML resource: ${e.url}`);
        return 'skip';
      }
      const finalUrl = normalizeUrl(page.url()) ?? e.url;
      if (!isSameOrigin(finalUrl, this.start, this.opts.approvedHosts)) {
        this.log(`Redirected outside the site, skipped: ${e.url}`);
        return 'skip';
      }
      if (finalUrl !== e.url) {
        if (device === 'desktop' && this.visited.has(finalUrl) && finalUrl !== e.url) {
          this.log(`Redirect to already scanned page, skipped: ${e.url}`);
          return 'skip';
        }
        this.visited.add(finalUrl);
      }
      await prepare(page, { timeoutMs: this.opts.pageTimeoutMs, scroll: true, maxHeight: this.opts.maxPageHeight });
      // link discovery (desktop AND mobile DOM – the hamburger menu may carry extra links)
      await this.harvestLinks(page, e, finalUrl);
      const title = await page.title().catch(() => '');
      const category: PageCategory = categorize(finalUrl, this.start, status);
      const pageName = pageNameFromUrl(finalUrl, title, category);
      if (category === 'error') this.noteErrorPage(status);

      // ---- default full-page capture
      this.progress(e.url, device, 'Capturing full page');
      const id = `i${++this.itemSeq}`;
      const cap = await captureFullPage(page, path.join(this.dir, 'shots'), id, vp.width, this.opts.maxPageHeight);
      const item = this.makeItem(id, e, finalUrl, pageName, category, device, 'Default', 'default', status, cap, 0);
      this.items.set(id, item);
      this.stats.shots++;
      this.emit({ t: 'item', item });
      if (cap.truncated) this.manualReview.add(`${finalUrl} (${device}): page is taller than ${this.opts.maxPageHeight}px and was cut off`);
      // ---- viewport (first screen) capture
      try {
        await page.evaluate(() => window.scrollTo(0, 0));
        const vid = `i${++this.itemSeq}`;
        const vcap = await captureViewport(page, path.join(this.dir, 'shots'), vid, vp.width, vp.height);
        const vitem = this.makeItem(vid, e, finalUrl, pageName, category, device, 'Viewport', 'viewport', status, vcap, 0);
        this.items.set(vid, vitem);
        this.stats.shots++;
        this.emit({ t: 'item', item: vitem });
      } catch (err) {
        this.log(`Viewport capture failed for ${finalUrl}: ${(err as Error).message.split('\n')[0]}`);
      }

      // ---- interactions
      if (this.opts.interactions && (status === null || status < 400)) await this.interact(page, e, finalUrl, pageName, category, device, vp, status);
      return true;
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  private noteErrorPage(status: number | null) {
    if (status === 404) this.errorPages['404'] = 'captured';
    if (status === 403) this.errorPages['403'] = 'captured';
  }

  private makeItem(id: string, e: QueueEntry, finalUrl: string, pageName: string, category: PageCategory, device: DeviceType, state: string, kind: StateKind, status: number | null, cap: Captured, stateSeq: number): WebItem {
    const vp = this.vpOf(device);
    return {
      id, url: e.url, finalUrl, pageName, category, device, viewport: vp, state, stateKind: kind, http: status, captureStatus: 'captured',
      width: cap.width, height: cap.height, chunks: cap.chunks, truncated: cap.truncated || undefined, discoverySeq: e.seq, stateSeq,
      sources: [e.source], depth: e.depth,
      shotType: kind === 'default' ? 'full' : kind === 'viewport' ? 'viewport' : 'interaction',
      elementType: ELEMENT_LABEL[kind] || undefined,
      fileName: shotFileName(pageName, device, state, kind === 'default' ? 'full' : kind === 'viewport' ? 'viewport' : 'interaction'),
    };
  }

  private async harvestLinks(page: Page, e: QueueEntry, finalUrl: string): Promise<Harvest> {
    const raw = await page
      .evaluate(() => {
        const srcOf = (el: Element) =>
          el.closest('[aria-label*=breadcrumb i],.breadcrumb,.breadcrumbs,[class*=breadcrumb]') ? 'breadcrumb' :
          el.closest('.pagination,[class*=pagination],[rel=next]') ? 'pagination' :
          el.closest('footer') ? 'footer' : el.closest('header') ? 'header' : el.closest('nav') ? 'navigation' : 'link';
        const links: { href: string; src: string }[] = [];
        document.querySelectorAll('a[href],area[href]').forEach((a) => links.push({ href: (a as HTMLAnchorElement).href, src: srcOf(a) }));
        document.querySelectorAll('link[rel=next],link[rel=prev]').forEach((a) => links.push({ href: (a as HTMLLinkElement).href, src: 'pagination' }));
        const crumbs: string[] = [];
        const bc = document.querySelector('[aria-label*=breadcrumb i],.breadcrumb,.breadcrumbs,[class*=breadcrumb]');
        bc?.querySelectorAll('a[href]').forEach((a) => crumbs.push((a as HTMLAnchorElement).href));
        const forms = Array.from(document.querySelectorAll('form'));
        const multi = forms.filter((f) => f.querySelectorAll('fieldset').length > 1 || !!f.querySelector('[class*=step i],[data-step],[aria-label*=step i]')).length;
        return { links, crumbs, forms: forms.length, multi };
      })
      .catch(() => ({ links: [] as { href: string; src: string }[], crumbs: [] as string[], forms: 0, multi: 0 }));
    const h: Harvest = { links: [], breadcrumb: [], files: [], externals: [], forms: raw.forms, multiStepForms: raw.multi };
    const seen = new Set<string>();
    for (const l of raw.links) {
      const n = normalizeUrl(l.href, finalUrl);
      if (!n) continue;
      const internal = isSameOrigin(n, this.start, this.opts.approvedHosts);
      const fk = fileKindOf(n);
      if (fk) { if (!h.files.some((f) => f.url === n)) h.files.push({ url: n, kind: fk, external: !internal }); continue; }
      if (!isCrawlablePath(n)) continue;
      if (!internal) { if (!h.externals.includes(n)) h.externals.push(n); this.skippedExternal.add(n); continue; }
      const key = n + '|' + l.src;
      if (!seen.has(key)) { seen.add(key); h.links.push({ to: n, src: l.src }); }
    }
    for (const c of raw.crumbs) { const n = normalizeUrl(c, finalUrl); if (n && isSameOrigin(n, this.start, this.opts.approvedHosts)) h.breadcrumb.push(n); }
    let added = 0;
    for (const l of h.links) if (this.enqueue(l.to, e.depth + 1, l.src, finalUrl)) added++;
    if (added) this.log(`${finalUrl}: ${added} new internal link(s).`);
    return h;
  }

  // ---------------------------------------------------------------- interactions
  private async interact(page: Page, e: QueueEntry, finalUrl: string, pageName: string, category: PageCategory, device: DeviceType, vp: { width: number; height: number }, status: number | null) {
    const isMobile = device !== 'desktop';
    const base = async () => {
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
      return { sig: await page.evaluate(domSignature), hash: sha(await page.screenshot({ type: 'png' })) };
    };
    let stateSeq = 1;
    const capture = async (label: string, kind: StateKind, full: boolean) => {
      const id = `i${++this.itemSeq}`;
      const dir = path.join(this.dir, 'shots');
      const cap = full ? await captureFullPage(page, dir, id, vp.width, this.opts.maxPageHeight) : await captureViewport(page, dir, id, vp.width, vp.height);
      const item = this.makeItem(id, e, finalUrl, pageName, category, device, label, kind, status, cap, stateSeq++);
      this.items.set(id, item);
      this.stats.shots++;
      this.stats.interactions++;
      this.ir.captured++;
      this.emit({ t: 'item', item });
    };

    try {
      // overlays that appear by themselves
      await page.waitForTimeout(600);
      for (const ov of await page.evaluate(detectOverlays).catch(() => [])) {
        this.ir.discovered++;
        this.ir.tested++;
        this.progress(e.url, device, ov.label);
        await capture(ov.label, ov.kind === 'cookie' ? 'cookie' : 'popup', false).catch((err) => this.failInteraction(finalUrl, device, ov.label, err));
      }
      let baseline = await base();
      // is the page visually stable? (autoplaying content makes hash comparison unreliable)
      const again = await base();
      const hashStable = again.hash === baseline.hash;
      const cands = await recollect(page, isMobile);
      this.ir.discovered += cands.length;
      let tested = 0;
      for (const c of cands) {
        if (this.cancelled || tested >= this.opts.maxInteractionsPerPage) {
          if (tested >= this.opts.maxInteractionsPerPage) this.manualReview.add(`${finalUrl} (${device}): more interactions found than the limit of ${this.opts.maxInteractionsPerPage}`);
          break;
        }
        tested++;
        this.ir.tested++;
        this.progress(e.url, device, `Testing: ${c.label}`);
        try {
          // after a reload the DOM is re-tagged; re-find the same control
          const fresh = (await recollect(page, isMobile)).find((x) => x.kind === c.kind && x.label === c.label && x.occurrence === c.occurrence);
          if (!fresh) {
            this.ir.unsupported++;
            this.note(finalUrl, device, c.label, 'unsupported', 'control could not be found again after the page changed');
            continue;
          }
          const loc = page.locator(`[data-mlr-cand="${fresh.idx}"]`).first();
          if (fresh.kind === 'form') {
            await loc.evaluate((form) => {
              (form as HTMLFormElement).querySelectorAll<HTMLInputElement>('[required],[aria-required=true]').forEach((i) => { i.focus(); i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); });
            });
          } else if (fresh.hover) {
            await loc.hover({ timeout: 2500 });
          } else {
            await loc.click({ timeout: 2500 }).catch(() => loc.evaluate((el) => (el as HTMLElement).click()));
          }
          await page.waitForTimeout(500);
          const now = { sig: await page.evaluate(domSignature), hash: sha(await page.screenshot({ type: 'png' })) };
          const changed = now.sig !== baseline.sig || (hashStable && now.hash !== baseline.hash);
          if (!changed) {
            this.ir.unsupported++; // nothing visibly changed – candidate for the manual capture option
            this.note(finalUrl, device, c.label, 'unsupported', 'no visible change after operating it');
            this.manualReview.add(`${finalUrl} (${device}): "${c.label}" had no visible effect`);
          } else {
            const h = await pageHeight(page);
            const heightChanged = Math.abs(h - (Number(baseline.sig.split('|')[2]) || h)) > 50;
            const full = ['tab', 'accordion', 'carousel', 'filter', 'form'].includes(c.kind) || (heightChanged && !['popup', 'dropdown', 'search', 'lightbox', 'cookie'].includes(c.kind));
            await capture(c.label, c.kind, full);
          }
          // restore: Escape, else reload
          await page.mouse.move(0, 0).catch(() => undefined);
          await page.keyboard.press('Escape').catch(() => undefined);
          await page.waitForTimeout(200);
          const after = await page.evaluate(domSignature).catch(() => '');
          if (after !== baseline.sig) {
            await this.gotoWithRetry(page, finalUrl);
            await prepare(page, { timeoutMs: this.opts.pageTimeoutMs, scroll: false, maxHeight: this.opts.maxPageHeight });
            baseline = await base();
          }
        } catch (err) {
          this.failInteraction(finalUrl, device, c.label, err);
          await this.gotoWithRetry(page, finalUrl).catch(() => undefined);
          await prepare(page, { timeoutMs: this.opts.pageTimeoutMs, scroll: false, maxHeight: this.opts.maxPageHeight }).catch(() => undefined);
          baseline = await base().catch(() => baseline);
        }
      }
    } catch (err) {
      this.failInteraction(finalUrl, device, 'interaction discovery', err);
    }
  }

  private note(url: string, device: string, name: string, status: 'failed' | 'unsupported', reason: string) {
    this.emit({ t: 'note', url, device, name, status, reason });
  }
  private failInteraction(url: string, device: string, label: string, err: unknown) {
    this.note(url, device, label, 'failed', (err as Error).message.split('\n')[0]);
    this.ir.failed++;
    this.manualReview.add(`${url} (${device}): "${label}" failed – ${(err as Error).message.split('\n')[0]}`);
  }

  // ---------------------------------------------------------------- error pages
  private async probeErrorPages() {
    if (this.errorPages['404'] === 'captured') return;
    const probe = new URL(this.start).origin + `/mlr-not-found-probe-${Math.random().toString(36).slice(2, 8)}`;
    this.progress(probe, 'desktop', 'Looking for the custom 404 page');
    for (const device of DEVICES) {
      const ctx = await this.contextFor(device);
      const page = await ctx.newPage();
      try {
        const resp = await page.goto(probe, { waitUntil: 'domcontentloaded', timeout: this.opts.pageTimeoutMs });
        const status = resp?.status() ?? null;
        if (status !== 404) {
          if (device === 'desktop') this.log(`The site answers unknown URLs with HTTP ${status} – no 404 page captured (nothing fabricated).`);
          break;
        }
        await prepare(page, { timeoutMs: this.opts.pageTimeoutMs, scroll: true, maxHeight: this.opts.maxPageHeight });
        const vp = this.vpOf(device);
        const id = `i${++this.itemSeq}`;
        const cap = await captureFullPage(page, path.join(this.dir, 'shots'), id, vp.width, this.opts.maxPageHeight);
        const entry: QueueEntry = { url: probe, depth: 0, source: '404 probe', seq: this.seq++ };
        const item = this.makeItem(id, entry, probe, 'Custom 404', 'error', device, 'Default', 'default', 404, cap, 0);
        item.pageName = 'Custom 404';
        this.items.set(id, item);
        this.stats.shots++;
        this.errorPages['404'] = 'captured';
        this.emit({ t: 'item', item });
      } catch (err) {
        this.log(`404 probe failed: ${(err as Error).message.split('\n')[0]}`);
        break;
      } finally {
        await page.close().catch(() => undefined);
      }
    }
  }

  // ---------------------------------------------------------------- rescan / manual
  /** Re-captures one URL (both viewports) and replaces its items. */
  async rescan(url: string): Promise<void> {
    const n = normalizeUrl(url);
    if (!n) throw new Error('Invalid URL');
    const old = [...this.items.values()].filter((i) => i.url === n);
    const entry: QueueEntry = this.known.get(n) ?? { url: n, depth: 0, source: 'rescan', seq: this.seq++ };
    if (old.length) entry.seq = old[0].discoverySeq;
    for (const o of old) this.items.delete(o.id);
    this.emit({ t: 'log', msg: `Rescanning ${n}` });
    this.emit({ t: 'remove', url: n });
    this.cancelled = false;
    for (const device of DEVICES) {
      try {
        await this.processDevice(entry, device);
      } catch (err) {
        this.addFailed(entry, device, (err as Error).message);
      }
    }
    await Promise.all(Object.values(this.contexts).map((c) => c?.close().catch(() => undefined)));
    this.contexts = {};
    this.emit({ t: 'done', summary: this.summary() });
  }

  /** Adds a manually captured state (from the live preview). */
  addManual(device: DeviceType, url: string, title: string, description: string, status: number | null, cap: Captured): WebItem {
    const n = normalizeUrl(url) ?? url;
    const sameUrl = [...this.items.values()].find((i) => i.url === n);
    const entry: QueueEntry = this.known.get(n) ?? { url: n, depth: 0, source: 'manual', seq: sameUrl?.discoverySeq ?? this.seq++ };
    if (!this.known.has(n)) this.known.set(n, entry);
    const category = sameUrl?.category ?? categorize(n, this.start, status);
    const id = `i${++this.itemSeq}`;
    const stateSeq = 1 + [...this.items.values()].filter((i) => i.url === n && i.device === device).length;
    const item = this.makeItem(id, entry, n, sameUrl?.pageName ?? pageNameFromUrl(n, title, category), category, device, description || 'Manual capture', 'manual', status, cap, stateSeq);
    this.items.set(id, item);
    this.stats.shots++;
    this.emit({ t: 'item', item });
    return item;
  }

  eventsSince(since: number) {
    return { status: this.status, events: this.events.slice(since), next: this.events.length };
  }
}
