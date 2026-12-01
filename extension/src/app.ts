import {
  DEFAULT_SCAN, ELEMENT_LABEL, PageCategory, PageInfo, Robots, ScanOptions, StateKind,
  categorize, fileKindOf, isCrawlablePath, isSameOrigin, normalizeUrl, pageNameFromUrl, parseRobots, parseSitemap, shotFileName, safeName, FileKind,
} from '../../src/shared/website';
import { collectCandidates, detectOverlays, domSignature, rejectCookies, withOccurrence, type Candidate } from '../../src/shared/pagescripts';
import { zipStore } from '../../src/shared/zip';
import type { ExtPackage, PackageItem, PackageNote } from '../../src/shared/package';

type Device = 'desktop' | 'tablet' | 'mobile';
const CHUNK = 8000;
const $ = (id: string) => document.getElementById(id)!;
import { sleep } from './timers';
const UA_BASE = 'Mozilla/5.0 (compatible; MLRPageCapture/1.0)';
const UAS: Record<Exclude<Device, 'desktop'>, string> = {
  tablet: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  mobile: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
};
void UA_BASE;

interface Opts extends ScanOptions { png: boolean }
interface QueueEntry { url: string; depth: number; source: string; seq: number }
class Cancelled extends Error {}

class Job {
  ow = 0; oh = 0; lastShot = 0; iw = 0; ih = 0; warnedFit = new Set<string>();
  windowId = 0;
  appTab = 0;
  tabId = 0;
  device: Device | null = null;
  closing = false;
  failures = 0;
  cancelled = false;
  robots: Robots | null = null;
  known = new Map<string, QueueEntry>();
  queue: QueueEntry[] = [];
  visited = new Set<string>();
  pages = new Map<string, PageInfo>();
  items: PackageItem[] = [];
  files = new Map<string, Uint8Array>();
  names = new Set<string>();
  notes: PackageNote[] = [];
  review = new Set<string>();
  externals = new Set<string>();
  seq = 0;
  itemSeq = 0;
  interactions = 0;
  nav = { status: null as number | null, mime: '' };
  done = 0;
  interQueue: { e: QueueEntry; finalUrl: string; pageName: string; category: PageCategory; status: number | null }[] = [];
  phase = 'Pages';
  constructor(readonly start: string, readonly o: Opts, readonly ui: { log(m: string): void; progress(now: string): void }) {}
  get devices(): Device[] { const d = (['desktop', 'tablet', 'mobile'] as Device[]).filter((x) => this.o.devices?.includes(x)); return d.length ? d : ['desktop']; }
  private fingerprints = new Map<string, string>();
  get ext() { return this.o.png ? 'png' : 'jpg'; }
  vp(d: Device) { return d === 'mobile' ? this.o.mobile : d === 'tablet' ? this.o.tablet : this.o.desktop; }
  same(u: string) { return isSameOrigin(u, this.start, this.o.approvedHosts); }
  check() { if (this.cancelled) throw new Cancelled(); }

  // ------------------------------------------------------------ browser plumbing
  // Works like the GoFullPage extension: a normal browser window, page scripts and screenshots of the visible tab that are scrolled and stitched.
  // No "debugger" permission is used, so other extensions cannot conflict with it.
  onDone = (d: { statusCode: number }) => { this.nav.status = d.statusCode; };
  async open() {
    this.appTab = (await chrome.tabs.getCurrent())?.id ?? 0;
    const w = (await chrome.windows.create({ url: this.start, focused: true, type: 'popup', width: 1500, height: 1000, left: 0, top: 0 }))!;
    this.windowId = w.id!;
    this.tabId = w.tabs![0].id!;
    chrome.webRequest.onCompleted.addListener(this.onDone, { urls: ['<all_urls>'], types: ['main_frame'], tabId: this.tabId });
    await this.ensureOnSite();
    await this.waitLoaded();
    const m = await this.ev<{ iw: number; ih: number }>(() => ({ iw: window.innerWidth, ih: window.innerHeight }));
    const win = await chrome.windows.get(this.windowId);
    this.ow = (win.width ?? 0) - m.iw; this.oh = (win.height ?? 0) - m.ih;
  }
  /** Other extensions (new-tab managers, tab organisers) may move our tab to one of their own pages. Put it back on the site. */
  async ensureOnSite() {
    for (let i = 0; i < 6; i++) {
      const t = await chrome.tabs.get(this.tabId);
      if (t.url && /^https?:/i.test(t.url) && t.status === 'complete') return;
      if (!t.url || !/^https?:/i.test(t.url)) await chrome.tabs.update(this.tabId, { url: this.start }).catch(() => undefined);
      await sleep(700);
    }
  }
  async waitLoaded() {
    await new Promise<void>((res) => {
      let done = false;
      const fin = () => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(l); res(); };
      const l = (id: number, info: { status?: string }) => { if (id === this.tabId && info.status === 'complete') fin(); };
      chrome.tabs.onUpdated.addListener(l);
      void chrome.tabs.get(this.tabId).then((t) => { if (t.status === 'complete') fin(); }).catch(fin);
      void sleep(this.o.pageTimeoutMs).then(fin);
    });
  }
  async recover() {
    this.ui.log('The capture window was changed by something else – reconnecting…');
    await this.ensureOnSite();
    if (this.device) await this.setDevice(this.device);
  }
  async close() {
    this.closing = true;
    chrome.webRequest.onCompleted.removeListener(this.onDone);
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1] }).catch(() => undefined);
    if (this.windowId) await chrome.windows.remove(this.windowId).catch(() => undefined);
    if (this.appTab) { const t = await chrome.tabs.get(this.appTab).catch(() => null); if (t) { await chrome.windows.update(t.windowId, { focused: true }).catch(() => undefined); await chrome.tabs.update(this.appTab, { active: true }).catch(() => undefined); } }
  }
  /** run a self-contained function inside the page */
  async ev<T>(fn: (...a: any[]) => any, ...args: unknown[]): Promise<T> {
    let r: chrome.scripting.InjectionResult[];
    try { r = await chrome.scripting.executeScript({ target: { tabId: this.tabId }, func: fn as any, args: args as any }); } catch (e) { throw new Error((e as Error).message.split('\n')[0]); }
    if (!r?.[0]) throw new Error('The page did not run the script');
    return r[0].result as T;
  }
  async setDevice(d: Device) {
    this.device = d;
    const vp = this.vp(d);
    const rules = d === 'desktop' ? [] : [{ id: 1, priority: 1, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'user-agent', operation: 'set', value: UAS[d] }] }, condition: { tabIds: [this.tabId], resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest', 'script'] } }];
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1], addRules: rules as any });
    for (let i = 0; i < 2; i++) {
      await chrome.windows.update(this.windowId, { state: 'normal', width: vp.width + this.ow, height: vp.height + this.oh, left: 0, top: 0 });
      await sleep(350);
      const m = await this.ev<{ iw: number; ih: number }>(() => ({ iw: window.innerWidth, ih: window.innerHeight })).catch(() => null);
      if (!m) return;
      this.iw = m.iw; this.ih = m.ih;
      if (m.iw === vp.width && m.ih === vp.height) return;
    }
    if (!this.warnedFit.has(d)) { this.warnedFit.add(d); this.ui.log(`This browser cannot make the window exactly ${vp.width}×${vp.height}; ${d} is captured at ${this.iw}×${this.ih}.`); }
  }
  /** keeps pages on the site: blocks external links, new windows, dialogs and form submissions */
  async guards() {
    await chrome.scripting.executeScript({
      target: { tabId: this.tabId }, world: 'MAIN', args: [this.o.approvedHosts],
      func: (approved: string[]) => {
        const w = window as any; if (w.__mlrGuard) return; w.__mlrGuard = true;
        const strip = (h: string) => h.replace(/^www\./, '');
        const ok = (u: string) => { try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) && (strip(x.hostname) === strip(location.hostname) || approved.some((a) => strip(a) === strip(x.hostname))); } catch { return false; } };
        window.alert = () => undefined; window.confirm = () => false; window.prompt = () => null; window.open = () => null;
        document.addEventListener('click', (ev) => {
          const a = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
          if (!a) return;
          if (!ok(a.href) || a.hasAttribute('download')) ev.preventDefault(); else if (a.target === '_blank') a.target = '_self';
        }, true);
        document.addEventListener('submit', (ev) => ev.preventDefault(), true);
        const st = document.createElement('style'); st.textContent = 'html{scrollbar-width:none!important}html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important}';
        (document.head || document.documentElement).appendChild(st);
      },
    }).catch(() => undefined);
  }
  async goto(url: string) {
    let last: Error | null = null;
    for (let attempt = 0; attempt <= 1; attempt++) {
      this.check();
      try {
        this.nav = { status: null, mime: '' };
        await chrome.tabs.update(this.tabId, { url });
        await sleep(150);
        await this.waitLoaded();
        await sleep(300);
        const t = await chrome.tabs.get(this.tabId);
        if (!t.url || /^chrome-error:/i.test(t.url) || !/^https?:/i.test(t.url)) throw new Error('The page could not be opened (network error, blocked by the site, or left the website)');
        this.nav.mime = await this.ev<string>(() => document.contentType).catch(() => '');
        await this.guards();
        return;
      } catch (e) {
        last = e as Error;
        if (/No tab with id|No window|different extension|Cannot access/i.test(last.message)) await this.recover().catch((r) => { last = r as Error; });
        await sleep(800);
      }
    }
    throw last ?? new Error('Navigation failed');
  }
  async prepare(scroll: boolean) {
    const t0 = Date.now();
    while (Date.now() - t0 < this.o.pageTimeoutMs) { if ((await this.ev<string>(() => document.readyState).catch(() => '')) === 'complete') break; await sleep(200); }
    await sleep(500); // let late scripts settle
    await this.ev(async () => { await (document as any).fonts?.ready; return 1; }).catch(() => undefined);
    if (scroll) {
      await this.ev(async (maxH: number) => {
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
      }, this.o.maxPageHeight).catch(() => undefined);
    }
    await this.ev(async () => {
      await Promise.all(Array.from(document.images).map((i) => (i.complete ? null : new Promise<void>((r) => { i.addEventListener('load', () => r()); i.addEventListener('error', () => r()); setTimeout(r, 4000); }))));
    }).catch(() => undefined);
    await sleep(250);
  }
  pageHeight() { return this.ev<number>(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, window.innerHeight)); }
  /** the visible part of the capture window (the same call GoFullPage uses); max 2 per second in Chrome */
  async snap(forceJpeg = false): Promise<ImageBitmap> {
    const wait = 620 - (Date.now() - this.lastShot);
    if (wait > 0) await sleep(wait);
    const png = this.o.png && !forceJpeg;
    let url = '';
    try { url = await chrome.tabs.captureVisibleTab(this.windowId, png ? { format: 'png' } : { format: 'jpeg', quality: forceJpeg ? 40 : 100 }); } catch (e) {
      await sleep(900);
      try { url = await chrome.tabs.captureVisibleTab(this.windowId, png ? { format: 'png' } : { format: 'jpeg', quality: forceJpeg ? 40 : 100 }); } catch (e2) { throw new Error(`Screenshot failed: ${(e2 as Error).message.split('\n')[0]}. Keep the capture window visible and do not click in it.`); }
    } finally { this.lastShot = Date.now(); }
    return createImageBitmap(await (await fetch(url)).blob());
  }
  async encode(c: OffscreenCanvas, forceJpeg = false): Promise<Uint8Array> {
    const png = this.o.png && !forceJpeg;
    const blob = await c.convertToBlob(png ? { type: 'image/png' } : { type: 'image/jpeg', quality: forceJpeg ? 0.4 : 0.95 });
    return new Uint8Array(await blob.arrayBuffer());
  }
  async viewportShot(forceJpeg = false): Promise<{ bytes: Uint8Array; width: number; height: number }> {
    const m = await this.ev<{ iw: number; ih: number }>(() => ({ iw: window.innerWidth, ih: window.innerHeight }));
    const bmp = await this.snap(forceJpeg);
    const c = new OffscreenCanvas(m.iw, m.ih); const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, m.iw, m.ih); g.drawImage(bmp, 0, 0, m.iw, m.ih); bmp.close();
    return { bytes: await this.encode(c, forceJpeg), width: m.iw, height: m.ih };
  }
  /** scroll the page one screen at a time, screenshot each screen and stitch them (like GoFullPage) */
  async fullShots(maxH: number): Promise<{ bytes: Uint8Array[]; chunks: { y: number; height: number }[]; width: number; height: number; total: number }> {
    const info = await this.ev<{ iw: number; ih: number; total: number }>(() => {
      document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
      return { iw: window.innerWidth, ih: window.innerHeight, total: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, window.innerHeight) };
    });
    const height = Math.min(info.total, maxH);
    const frames: { y: number; bmp: ImageBitmap }[] = [];
    try {
      let y = 0;
      for (let n = 0; n < 400; n++) {
        this.check();
        const sy = await this.ev<number>((t: number) => { window.scrollTo(0, t); return Math.round(window.scrollY); }, y);
        await sleep(n === 0 ? 120 : 220);
        frames.push({ y: sy, bmp: await this.snap() });
        if (n === 0) await this.ev(() => {
          document.querySelectorAll<HTMLElement>('*').forEach((el) => {
            const p = getComputedStyle(el).position;
            if (p === 'fixed') { el.setAttribute('data-mlr-fx', el.style.visibility || '-'); el.style.visibility = 'hidden'; }
            else if (p === 'sticky') { el.setAttribute('data-mlr-st', el.style.position || '-'); el.style.position = 'static'; }
          });
        }).catch(() => undefined);
        if (sy + info.ih >= height) break;
        if (n > 0 && sy <= frames[n - 1].y) break;
        y = sy + info.ih;
      }
    } finally {
      await this.ev(() => {
        document.querySelectorAll<HTMLElement>('[data-mlr-fx]').forEach((el) => { const v = el.getAttribute('data-mlr-fx'); el.style.visibility = v === '-' ? '' : v!; el.removeAttribute('data-mlr-fx'); });
        document.querySelectorAll<HTMLElement>('[data-mlr-st]').forEach((el) => { const v = el.getAttribute('data-mlr-st'); el.style.position = v === '-' ? '' : v!; el.removeAttribute('data-mlr-st'); });
        window.scrollTo(0, 0);
      }).catch(() => undefined);
    }
    const bytes: Uint8Array[] = []; const chunks: { y: number; height: number }[] = [];
    try {
      for (let y0 = 0; y0 < height; y0 += CHUNK) {
        const h = Math.min(CHUNK, height - y0);
        const c = new OffscreenCanvas(info.iw, h); const g = c.getContext('2d')!;
        g.fillStyle = '#fff'; g.fillRect(0, 0, info.iw, h);
        for (const f of frames) if (f.y + info.ih > y0 && f.y < y0 + h) g.drawImage(f.bmp, 0, f.y - y0, info.iw, info.ih);
        bytes.push(await this.encode(c)); chunks.push({ y: y0, height: h });
      }
    } finally { frames.forEach((f) => f.bmp.close()); }
    return { bytes, chunks, width: info.iw, height, total: info.total };
  }
  async hash(): Promise<string> {
    const d = await crypto.subtle.digest('SHA-1', (await this.viewportShot(true)).bytes as BufferSource);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ------------------------------------------------------------ storing screenshots
  async capture(e: QueueEntry, finalUrl: string, pageName: string, category: PageCategory, device: Device, state: string, kind: StateKind, status: number | null, full: boolean, stateSeq: number) {
    await this.ev(() => window.scrollTo(0, 0)).catch(() => undefined);
    let chunks: { y: number; height: number }[] = [];
    let bytes: Uint8Array[] = [];
    let height = 0, width = 0, truncated = false;
    if (full) {
      const r = await this.fullShots(this.o.maxPageHeight);
      ({ bytes, chunks, height, width } = r); truncated = r.total > this.o.maxPageHeight;
    } else {
      const r = await this.viewportShot();
      bytes = [r.bytes]; chunks = [{ y: 0, height: r.height }]; height = r.height; width = r.width;
    }
    const vp = { width, height: this.ih || this.vp(device).height };
    const shotType = kind === 'default' ? 'full' : kind === 'viewport' ? 'viewport' : 'interaction';
    let base = shotFileName(pageName, device, state, shotType).replace(/\.png$/, '');
    for (let n = 2; this.names.has(base.toLowerCase()); n++) base = base.replace(/(_\d+)?$/, '') + '_' + n;
    this.names.add(base.toLowerCase());
    const chunkFiles = bytes.map((b, k) => { const f = `images/${base}${bytes.length > 1 ? '_part' + (k + 1) : ''}.${this.ext}`; this.files.set(f, b); return f; });
    this.items.push({
      id: `i${++this.itemSeq}`, url: e.url, finalUrl, pageName, category, device, viewport: vp, state, stateKind: kind, http: status, captureStatus: 'captured',
      width, height, chunks, truncated: truncated || undefined, discoverySeq: e.seq, stateSeq, sources: [e.source], depth: e.depth, shotType,
      elementType: ELEMENT_LABEL[kind] || undefined, fileName: `${base}.${this.ext}`, chunkFiles,
    });
    if (kind !== 'default' && kind !== 'viewport') this.interactions++;
    if (truncated) this.review.add(`${finalUrl} (${device}): page is taller than ${this.o.maxPageHeight}px and was cut off`);
  }

  // ------------------------------------------------------------ discovery
  enqueue(raw: string, depth: number, source: string, base?: string): boolean {
    const n = normalizeUrl(raw, base);
    if (!n) return false;
    if (!this.same(n)) { this.externals.add(n); return false; }
    if (!isCrawlablePath(n) || this.known.has(n)) return false;
    if (this.o.respectRobots && this.robots && !this.robots.allowed(new URL(n).pathname + new URL(n).search)) return false;
    const u = new URL(n);
    if (u.search && [...this.known.keys()].filter((k) => k.startsWith(u.origin + u.pathname + '?')).length >= 8) return false;
    if (depth > this.o.maxDepth || this.known.size >= this.o.maxPages * 3) return false;
    const e = { url: n, depth, source, seq: this.seq++ };
    this.known.set(n, e); this.queue.push(e);
    return true;
  }
  async text(url: string): Promise<{ status: number; text: string } | null> {
    try {
      const c = new AbortController(); const t = setTimeout(() => c.abort(), 10000); // (network timeout only)
      const r = await fetch(url, { signal: c.signal, redirect: 'follow', credentials: 'omit' });
      clearTimeout(t);
      if (!this.same(r.url)) return null;
      return { status: r.status, text: r.status < 400 ? await r.text() : '' };
    } catch { return null; }
  }
  async sitemaps() {
    const origin = new URL(this.start).origin;
    const todo = [...(this.robots?.sitemaps ?? []), origin + '/sitemap.xml', origin + '/sitemap_index.xml'];
    const done = new Set<string>(); let fetched = 0;
    while (todo.length && fetched < 25) {
      this.check();
      const sm = todo.shift()!; const n = normalizeUrl(sm);
      if (!n || done.has(n) || !this.same(n)) continue;
      done.add(n);
      const r = await this.text(sm); fetched++;
      if (!r || r.status >= 400 || !/<(urlset|sitemapindex)[\s>]/i.test(r.text)) continue;
      const { urls, sitemaps } = parseSitemap(r.text);
      todo.push(...sitemaps);
      let added = 0; for (const u of urls) if (this.enqueue(u, 1, 'sitemap.xml')) added++;
      this.ui.log(`Sitemap ${sm}: ${urls.length} URL(s), ${added} new.`);
    }
  }
  async harvest(e: QueueEntry, finalUrl: string, info: PageInfo) {
    const raw = await this.ev<{ links: { href: string; src: string }[]; crumbs: string[]; forms: number; multi: number }>(() => {
      const srcOf = (el: Element) =>
        el.closest('[aria-label*=breadcrumb i],.breadcrumb,.breadcrumbs,[class*=breadcrumb]') ? 'breadcrumb' :
        el.closest('.pagination,[class*=pagination],[rel=next]') ? 'pagination' :
        el.closest('footer') ? 'footer' : el.closest('header') ? 'header' : el.closest('nav') ? 'navigation' : 'link';
      const links: { href: string; src: string }[] = [];
      document.querySelectorAll('a[href],area[href]').forEach((a) => links.push({ href: (a as HTMLAnchorElement).href, src: srcOf(a) }));
      document.querySelectorAll('link[rel=next],link[rel=prev]').forEach((a) => links.push({ href: (a as HTMLLinkElement).href, src: 'pagination' }));
      const crumbs: string[] = [];
      document.querySelector('[aria-label*=breadcrumb i],.breadcrumb,.breadcrumbs,[class*=breadcrumb]')?.querySelectorAll('a[href]').forEach((a) => crumbs.push((a as HTMLAnchorElement).href));
      const forms = Array.from(document.querySelectorAll('form'));
      const multi = forms.filter((f) => f.querySelectorAll('fieldset').length > 1 || !!f.querySelector('[class*=step i],[data-step],[aria-label*=step i]')).length;
      return { links, crumbs, forms: forms.length, multi };
    }).catch(() => ({ links: [], crumbs: [], forms: 0, multi: 0 }));
    info.forms = Math.max(info.forms, raw.forms); info.multiStepForms = Math.max(info.multiStepForms, raw.multi);
    const seen = new Set(info.links.map((l) => l.to + '|' + l.src));
    for (const l of raw.links) {
      const n = normalizeUrl(l.href, finalUrl);
      if (!n) continue;
      const internal = this.same(n);
      const fk = fileKindOf(n);
      if (fk) { if (!info.files.some((f) => f.url === n)) info.files.push({ url: n, kind: fk as FileKind, external: !internal }); continue; }
      if (!isCrawlablePath(n)) continue;
      if (!internal) { if (!info.externals.includes(n)) info.externals.push(n); this.externals.add(n); continue; }
      const k = n + '|' + l.src;
      if (!seen.has(k)) { seen.add(k); info.links.push({ to: n, src: l.src }); }
    }
    if (!info.breadcrumb.length) for (const c of raw.crumbs) { const n = normalizeUrl(c, finalUrl); if (n && this.same(n)) info.breadcrumb.push(n); }
    for (const l of info.links) this.enqueue(l.to, e.depth + 1, l.src, finalUrl);
  }

  /** Cookie notice: screenshot it, then click Reject all / Decline (else Later / Close, else Accept) so the page is captured without the banner. Popups shown on load are captured too. */
  async cookies(e: QueueEntry, finalUrl: string, pageName: string, category: PageCategory, device: Device, status: number | null, record: boolean) {
    try {
      await sleep(600);
      const ovs = await this.ev<{ kind: 'cookie' | 'popup'; label: string }[]>(detectOverlays).catch(() => []);
      const peek = await this.ev<{ clicked: string; stage: string }>(rejectCookies, true).catch(() => ({ clicked: '', stage: '' }));
      if (ovs.some((o) => o.kind === 'cookie') || peek.clicked) {
        if (record) await this.capture(e, finalUrl, pageName, category, device, 'Cookie notice', 'cookie', status, false, 0).catch((err) => this.note(finalUrl, device, 'Cookie notice', 'failed', (err as Error).message.split('\n')[0]));
        for (let round = 0; round < 3; round++) {
          const r = await this.ev<{ clicked: string; stage: string }>(rejectCookies, false).catch(() => ({ clicked: '', stage: '' }));
          if (!r.clicked) break;
          if (round === 0 && record) this.ui.log(`Cookie notice on ${new URL(finalUrl).pathname || '/'} (${device}): clicked "${r.clicked}".`);
          await sleep(900);
        }
        if ((await this.ev<{ kind: string }[]>(detectOverlays).catch(() => [])).some((o) => o.kind === 'cookie')) this.note(finalUrl, device, 'Cookie notice', 'unsupported', 'no Reject / Decline / Later / Accept button was found (it may be inside an iframe), banner left open');
      }
      if (record) {
        const pops = (await this.ev<{ kind: 'cookie' | 'popup'; label: string }[]>(detectOverlays).catch(() => [])).filter((o) => o.kind === 'popup');
        for (const ov of pops) {
          await this.capture(e, finalUrl, pageName, category, device, ov.label, 'popup', status, false, 0).catch((err) => this.note(finalUrl, device, ov.label, 'failed', (err as Error).message.split('\n')[0]));
        }
        if (pops.length) {
          await this.ev(() => { for (const t of ['keydown', 'keyup']) document.dispatchEvent(new KeyboardEvent(t, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); document.querySelector<HTMLElement>('[role=dialog] [aria-label*=close i],[aria-modal=true] [aria-label*=close i],[class*=modal] [class*=close],[class*=popup] [class*=close]')?.click(); }).catch(() => undefined);
          await sleep(500);
        }
      }
    } catch (err) { if (err instanceof Cancelled) throw err; }
  }

  // ------------------------------------------------------------ dark mode (site's own theme switch)
  private noDark = false;
  /** Tries the site's own light/dark switch. Returns a snapshot id to undo, or '' when the site has none. */
  async enableDark(): Promise<boolean> {
    if (this.noDark) return false;
    const ok = await this.ev<boolean>(async () => {
      const lum = () => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(document.body).backgroundColor); const h = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(document.documentElement).backgroundColor);
        const pick = (x: RegExpExecArray | null) => (x && (x[4] === undefined || Number(x[4]) > 0.05) ? x : null); const c = pick(m) || pick(h); return c ? (0.2126 * +c[1] + 0.7152 * +c[2] + 0.0722 * +c[3]) : 255; };
      const sig = () => `${document.documentElement.className}|${document.body.className}|${document.documentElement.getAttribute('data-theme')}|${document.documentElement.getAttribute('data-bs-theme')}|${document.documentElement.style.colorScheme}`;
      const before = lum(), sigBefore = sig();
      const changed = () => lum() < before - 40 || (/dark|night/i.test(sig()) && sig() !== sigBefore);
      const vis = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      const label = (el: Element) => `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.id} ${typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : ''} ${el.getAttribute('data-testid') ?? ''}`.slice(0, 200);
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const cands = Array.from(document.querySelectorAll('button,[role=switch],[role=button],[role=menuitem],a,label,input[type=checkbox]')).filter((el) => vis(el) && /dark|night|theme|appearance|colou?r.?scheme|mode/i.test(label(el)) && !/^\s*(light|system|auto)\s*(mode|theme)?\s*$/i.test(el.textContent ?? '') && !/darkroom|accord|model|moderate|remode/i.test(label(el))).slice(0, 5);
      for (const el of cands) {
        (el as HTMLElement).click(); await wait(900);
        if (changed()) return true;
        const opt = Array.from(document.querySelectorAll('button,[role=menuitem],[role=option],li,a,label')).find((o) => vis(o) && /^\s*dark( mode| theme)?\s*$/i.test(o.textContent ?? ''));
        if (opt) { (opt as HTMLElement).click(); await wait(900); if (changed()) return true; }
        (el as HTMLElement).click(); await wait(300); // undo a failed attempt
      }
      return false;
    }).catch(() => false);
    if (!ok) { this.noDark = true; this.ui.log('No light/dark switch found on this site – only the default mode is captured.'); }
    return !!ok;
  }
  async snapStorage() {
    return this.ev<string>(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie })).catch(() => '');
  }
  async restoreStorage(snap: string) {
    if (!snap) return;
    await this.ev((j: string) => {
      const o = JSON.parse(j) as { l: Record<string, string>; s: Record<string, string>; c: string };
      localStorage.clear(); for (const k in o.l) localStorage.setItem(k, o.l[k]);
      sessionStorage.clear(); for (const k in o.s) sessionStorage.setItem(k, o.s[k]);
      const old = new Map(o.c.split('; ').filter(Boolean).map((x) => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)] as [string, string]; }));
      for (const x of document.cookie.split('; ').filter(Boolean)) { const k = x.slice(0, x.indexOf('=')); if (!old.has(k)) document.cookie = `${k}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`; }
      old.forEach((v, k) => { document.cookie = `${k}=${v}; path=/`; });
    }, snap).catch(() => undefined);
  }

  // ------------------------------------------------------------ one URL, three devices
  async processUrl(e: QueueEntry) {
    this.visited.add(e.url);
    const info: PageInfo = { url: e.url, finalUrl: e.url, title: '', http: null, category: categorize(e.url, this.start, null), depth: e.depth, sources: [e.source], discoverySeq: e.seq, links: [], breadcrumb: [], files: [], externals: [], forms: 0, multiStepForms: 0 };
    let finalUrl = e.url, pageName = '', category: PageCategory = info.category, status: number | null = null;
    const primary = this.devices[0];
    for (const device of this.devices) {
      this.check();
      this.ui.progress(`${new URL(e.url).pathname || '/'} – ${device}`);
      await this.setDevice(device);
      try { await this.goto(e.url); } catch (err) {
        if (device === primary) { info.error = (err as Error).message.split('\n')[0]; this.pages.set(info.url, info); return; }
        this.ui.log(`${e.url} (${device}): ${(err as Error).message}`); continue;
      }
      const mime = this.nav.mime;
      if (device === primary && mime && !/html|xml/i.test(mime)) { this.ui.log(`Skipped non-HTML resource: ${e.url}`); return; }
      const now = normalizeUrl(await this.ev<string>(() => location.href)) ?? e.url;
      if (!this.same(now)) { this.ui.log(`Redirected outside the site, skipped: ${e.url}`); if (device === primary) return; continue; }
      if (device === primary) {
        finalUrl = now; status = this.nav.status; info.http = status; info.finalUrl = now;
        if (now !== e.url) { info.redirectTo = now; this.visited.add(now); }
      }
      await this.prepare(device === primary);
      await this.harvest(e, finalUrl, info);
      if (device === primary) {
        info.title = (await this.ev<string>(() => document.title).catch(() => '')).trim();
        category = categorize(finalUrl, this.start, status); info.category = category;
        pageName = pageNameFromUrl(finalUrl, info.title, category);
        const canon = await this.ev<string>(() => document.querySelector('link[rel=canonical]')?.getAttribute('href') ?? '').catch(() => '');
        const cn = canon ? normalizeUrl(canon, finalUrl) : null;
        if (cn && this.same(cn)) { info.canonical = cn; if (cn !== finalUrl) { this.enqueue(cn, e.depth + 1, 'canonical'); info.duplicateOf = cn; } }
        if (finalUrl !== e.url) { if (!info.duplicateOf) info.duplicateOf = finalUrl; if (this.pages.has(finalUrl)) info.duplicateOf = finalUrl; }
        if (!info.duplicateOf && (status ?? 200) < 400) {
          const fp = await this.ev<string>(() => {
            const t = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
            if (t.length < 150) return '';
            let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
            return `${t.length}:${h}:${document.title}`;
          }).catch(() => '');
          if (fp) {
            const same = this.fingerprints.get(fp);
            if (same && same !== finalUrl) { info.duplicateOf = same; this.ui.log(`Repeated page, not captured again: ${new URL(finalUrl).pathname || '/'} (same content as ${new URL(same).pathname || '/'})`); }
            else this.fingerprints.set(fp, finalUrl);
          }
        }
        this.pages.set(info.url, info);
        // duplicates and error pages are recorded but not screenshotted
        if (info.duplicateOf || (status ?? 200) >= 400) return;
      }
      const wantLight = this.o.themes.includes('light') || !this.o.themes.includes('dark');
      const snap = this.o.themes.includes('dark') ? await this.snapStorage() : '';
      if (wantLight) {
        await this.cookies(e, finalUrl, pageName, category, device, status, true);
        this.ui.progress(`${new URL(finalUrl).pathname || '/'} – ${device}: full page`);
        await this.capture(e, finalUrl, pageName, category, device, 'Default', 'default', status, true, 0);
        try { await this.capture(e, finalUrl, pageName, category, device, 'Viewport', 'viewport', status, false, 0); } catch (err) { this.ui.log(`Viewport capture failed: ${(err as Error).message}`); }
      }
      if (this.o.themes.includes('dark')) {
        if (!wantLight) await this.cookies(e, finalUrl, pageName, category, device, status, true);
        this.ui.progress(`${new URL(finalUrl).pathname || '/'} – ${device}: dark mode`);
        try {
          if (await this.enableDark()) {
            await this.ev(() => window.scrollTo(0, 0)).catch(() => undefined);
            await this.capture(e, finalUrl, pageName, category, device, 'Dark mode', 'default', status, true, 1);
          }
        } catch (err) { if (err instanceof Cancelled) throw err; this.ui.log(`Dark mode capture failed: ${(err as Error).message}`); }
        await this.restoreStorage(snap);
      }
    }
    if (this.o.interactions) this.interQueue.push({ e, finalUrl, pageName, category, status });
    this.ui.log(`Page ${this.pages.size}: ${new URL(finalUrl).pathname || '/'} – ${info.links.length} internal link(s) found, ${this.queue.length} page(s) waiting.`);
  }

  /** phase 2: interactions (menus, tabs, accordions, popups …) on every page that was captured in phase 1 */
  async interactPage(it: { e: QueueEntry; finalUrl: string; pageName: string; category: PageCategory; status: number | null }) {
    for (const device of this.devices) {
      this.check();
      this.ui.progress(`${new URL(it.finalUrl).pathname || '/'} – ${device}: interactions`);
      await this.setDevice(device);
      try { await this.goto(it.finalUrl); } catch (err) { this.ui.log(`${it.finalUrl} (${device}): ${(err as Error).message}`); continue; }
      await this.prepare(false);
      await this.cookies(it.e, it.finalUrl, it.pageName, it.category, device, it.status, false);
      await this.interact(it.e, it.finalUrl, it.pageName, it.category, device, it.status);
    }
  }

  // ------------------------------------------------------------ interactions
  private note(url: string, device: string, name: string, status: 'failed' | 'unsupported', reason: string) { this.notes.push({ url, device, name, status, reason }); this.review.add(`${url} (${device}): "${name}" – ${reason}`); }
  private async click(idx: number, hover: boolean): Promise<boolean> {
    return this.ev<boolean>((i: number, hv: boolean) => {
      const el = document.querySelector(`[data-mlr-cand="${i}"]`) as HTMLElement | null;
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) el.dispatchEvent(new MouseEvent(t, o));
      if (!hv) {
        for (const t of ['pointerdown', 'mousedown']) el.dispatchEvent(new MouseEvent(t, o));
        el.focus?.();
        for (const t of ['pointerup', 'mouseup']) el.dispatchEvent(new MouseEvent(t, o));
        el.click();
      }
      return true;
    }, idx, hover);
  }
  private async interact(e: QueueEntry, finalUrl: string, pageName: string, category: PageCategory, device: Device, status: number | null) {
    const isMobile = device !== 'desktop';
    const base = async (withHash = false) => { await this.ev(() => window.scrollTo(0, 0)).catch(() => undefined); return { sig: await this.ev<string>(domSignature), hash: withHash ? await this.hash() : '' }; };
    const recollect = async (): Promise<Candidate[]> => withOccurrence(await this.ev(collectCandidates, isMobile));
    let seqNo = 1;
    const cap = (label: string, kind: StateKind, full: boolean) => this.capture(e, finalUrl, pageName, category, device, label, kind, status, full, seqNo++);
    const reload = async () => { await this.goto(finalUrl); await this.prepare(false); };
    try {
      await sleep(600);
      let baseline = await base(true);
      const hashStable = (await base(true)).hash === baseline.hash;
      const rebase = async () => { const b = await base(false); b.hash = hashStable ? (await this.hash()) : ''; return b; };
      const cands = await recollect();
      let tested = 0;
      for (const c of cands) {
        this.check();
        if (tested >= this.o.maxInteractionsPerPage) { this.review.add(`${finalUrl} (${device}): more interactions found than the limit of ${this.o.maxInteractionsPerPage}`); break; }
        tested++;
        this.ui.progress(`Testing: ${c.label} (${device})`);
        try {
          const fresh = (await recollect()).find((x) => x.kind === c.kind && x.label === c.label && x.occurrence === c.occurrence);
          if (!fresh) { this.note(finalUrl, device, c.label, 'unsupported', 'control could not be found again after the page changed'); continue; }
          if (fresh.kind === 'form') {
            await this.ev((i: number) => { const f = document.querySelector(`[data-mlr-cand="${i}"]`); f?.querySelectorAll<HTMLInputElement>('[required],[aria-required=true]').forEach((x) => { x.focus(); x.dispatchEvent(new Event('input', { bubbles: true })); x.blur(); }); }, fresh.idx);
          } else if (!(await this.click(fresh.idx, fresh.hover))) {
            await this.ev((i: number) => (document.querySelector(`[data-mlr-cand="${i}"]`) as HTMLElement | null)?.click(), fresh.idx);
          }
          await sleep(500);
          const cur = normalizeUrl((await chrome.tabs.get(this.tabId)).url || '');
          if (!cur || !this.same(cur) || cur !== finalUrl) {
            this.note(finalUrl, device, c.label, 'unsupported', !cur || !this.same(cur) ? 'leads to another website – not opened' : 'opens another page – captured as its own page');
            if (cur && this.same(cur)) this.enqueue(cur, e.depth + 1, 'interaction');
            await reload(); baseline = await rebase(); continue;
          }
          const nowSig = await this.ev<string>(domSignature);
          const now = { sig: nowSig, hash: nowSig === baseline.sig && hashStable ? await this.hash() : '' };
          if (!(now.sig !== baseline.sig || (hashStable && now.hash !== baseline.hash))) this.note(finalUrl, device, c.label, 'unsupported', 'no visible change after operating it');
          else {
            const h = await this.pageHeight();
            const heightChanged = Math.abs(h - (Number(baseline.sig.split('|')[2]) || h)) > 50;
            const full = ['tab', 'accordion', 'carousel', 'filter', 'form'].includes(c.kind) || (heightChanged && !['popup', 'dropdown', 'search', 'lightbox', 'cookie'].includes(c.kind));
            await cap(c.label, c.kind, full);
          }
          await this.ev(() => { const a = document.activeElement as HTMLElement | null; for (const t of ['keydown', 'keyup']) for (const el of [a, document, document.body]) el?.dispatchEvent(new KeyboardEvent(t, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true })); document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 0, clientY: 0 })); }).catch(() => undefined);
          await sleep(200);
          if ((await this.ev<string>(domSignature).catch(() => '')) !== baseline.sig) { await reload(); baseline = await rebase(); }
        } catch (err) {
          if (err instanceof Cancelled) throw err;
          this.note(finalUrl, device, c.label, 'failed', (err as Error).message.split('\n')[0]);
          await reload().catch(() => undefined); baseline = await rebase().catch(() => baseline);
        }
      }
    } catch (err) { if (err instanceof Cancelled) throw err; this.note(finalUrl, device, 'interaction discovery', 'failed', (err as Error).message.split('\n')[0]); }
  }

  /** one page must never kill the whole scan: recover from a detached/taken-over browser tab once, otherwise record the error and move on */
  async safeProcess(e: QueueEntry) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await this.processUrl(e); this.failures = 0; return; } catch (err) {
        if (err instanceof Cancelled) throw err;
        const msg = (err as Error).message.split('\n')[0];
        const detached = /different extension|No tab with id|No window|Cannot access|Frame with ID|The tab was closed/i.test(msg);
        this.ui.log(`${e.url}: ${msg}${attempt === 0 && detached ? ' – reconnecting and retrying' : ''}`);
        if (attempt === 0 && detached) { try { await this.recover(); continue; } catch (r) { this.ui.log(`Could not reconnect: ${(r as Error).message.split('\n')[0]}`); } }
        if (!this.pages.has(e.url)) this.pages.set(e.url, { url: e.url, finalUrl: e.url, title: '', http: null, category: categorize(e.url, this.start, null), depth: e.depth, sources: [e.source], discoverySeq: e.seq, links: [], breadcrumb: [], files: [], externals: [], forms: 0, multiStepForms: 0, error: msg });
        if (++this.failures >= 3) throw new Error(`Stopped after 3 failures in a row. Last error: ${msg}`);
        return;
      }
    }
  }

  // ------------------------------------------------------------ main
  async run() {
    this.ui.log(`Scanning ${this.start} (same origin only, no forms are submitted).`);
    const origin = new URL(this.start).origin;
    try {
      await this.open();
      if (this.o.respectRobots) {
        const r = await this.text(origin + '/robots.txt');
        if (r && r.status < 400 && r.text) { this.robots = parseRobots(r.text); this.ui.log('robots.txt loaded and will be respected.'); }
      }
      const delay = Math.max(this.o.crawlDelayMs, this.robots?.crawlDelayMs ?? 0);
      if (!this.enqueue(this.start, 0, 'start')) this.ui.log('The start address was not queued (blocked by robots.txt or not a crawlable page).');
      await this.sitemaps();
      this.queue.sort((a, b) => (a.depth === 0 ? -1 : b.depth === 0 ? 1 : a.seq - b.seq));
      let first = true;
      while ((this.queue.length && this.pages.size < this.o.maxPages) || this.interQueue.length) {
        this.check();
        if (this.queue.length && this.pages.size < this.o.maxPages) {
          const e = this.queue.shift()!;
          if (this.visited.has(e.url)) continue;
          this.phase = 'Pages';
          if (!first) await sleep(delay);
          first = false;
          await this.safeProcess(e);
          this.done++;
        } else {
          const it = this.interQueue.shift()!;
          this.phase = 'Interactions';
          try { await this.interactPage(it); } catch (err) { if (err instanceof Cancelled) throw err; this.ui.log(`${it.finalUrl}: interactions stopped – ${(err as Error).message.split('\n')[0]}`); }
        }
      }
    } catch (e) { if (!(e instanceof Cancelled)) throw e; this.ui.log('Scan stopped before any page finished.'); }
    finally { await this.close(); }
  }

  build(): Uint8Array {
    const pkg: ExtPackage = { format: 'mlr-extension-package', version: 1, start: this.start, host: new URL(this.start).hostname, createdAt: new Date().toISOString(), imageFormat: this.o.png ? 'png' : 'jpg', pages: [...this.pages.values()], items: this.items, notes: this.notes, review: [...this.review] };
    const list = [{ name: 'scan.json', data: new TextEncoder().encode(JSON.stringify(pkg)) }, ...[...this.files].map(([name, data]) => ({ name, data }))];
    return zipStore(list);
  }
}

// ---------------------------------------------------------------- UI
let job: Job | null = null;
let zipBlob: Blob | null = null; let zipName = '';
const val = (id: string, d: number) => { const v = Number(($(id) as HTMLInputElement).value); return Number.isFinite(v) && v > 0 ? v : d; };
function fail(m: string) { $('err').innerHTML = `<div class="msg err">${m.replace(/</g, '&lt;')}</div>`; }
function stats() {
  if (!job) return;
  $('sP').textContent = String(job.pages.size); $('sS').textContent = String(job.items.length); $('sI').textContent = String(job.interactions); $('sX').textContent = String(job.externals.size); $('sF').textContent = String(job.notes.length);
  const pct = Math.min(99, Math.round((job.done / Math.max(1, Math.min(job.o.maxPages, job.known.size))) * 100));
  ($('bar') as HTMLElement).style.width = pct + '%';
}
const logLines: string[] = [];
function download() {
  if (!zipBlob) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(zipBlob); a.download = zipName; document.body.appendChild(a); a.click(); a.remove();
}
async function start() {
  $('err').innerHTML = '';
  let u: URL;
  try { u = new URL(($('url') as HTMLInputElement).value.trim().replace(/\/robots\.txt\/?$/i, '/')); if (!/^https?:$/.test(u.protocol)) throw new Error('x'); } catch { return fail('Enter the homepage address starting with http:// or https://, e.g. https://example.com'); }
  if (!(['desktop', 'tablet', 'mobile'] as const).some((d) => ($('d_' + d) as HTMLInputElement).checked)) return fail('Select at least one device: Desktop, Tablet or Mobile.');
  if (!(['light', 'dark'] as const).some((t) => ($('t_' + t) as HTMLInputElement).checked)) return fail('Select Light mode, Dark mode or both.');
  const o: Opts = {
    ...DEFAULT_SCAN, url: u.href, png: ($('o_png') as HTMLInputElement).checked, interactions: ($('o_inter') as HTMLInputElement).checked, respectRobots: ($('o_robots') as HTMLInputElement).checked,
    devices: (['desktop', 'tablet', 'mobile'] as const).filter((d) => ($('d_' + d) as HTMLInputElement).checked),
    maxDepth: val('o_depth', 5), maxPages: val('o_pages', 50), pageTimeoutMs: val('o_timeout', 30) * 1000, crawlDelayMs: val('o_delay', 500),
    desktop: { width: val('o_dw', 1440), height: val('o_dh', 900) }, tablet: { width: val('o_tw', 768), height: val('o_th', 1024) }, mobile: { width: val('o_mw', 390), height: val('o_mh', 844) },
    approvedHosts: [],
    themes: (['light', 'dark'] as const).filter((t) => ($('t_' + t) as HTMLInputElement).checked),
  };
  $('s1').hidden = true; $('s2').hidden = false; ($('dl') as HTMLElement).hidden = true; ($('again') as HTMLElement).hidden = true; ($('cancel') as HTMLElement).hidden = false; $('done').innerHTML = ''; logLines.length = 0; $('log').textContent = '';
  job = new Job(u.href, o, {
    log: (m) => { logLines.push(m); $('log').textContent = logLines.slice(-8).join('\n'); },
    progress: (n) => { $('now').textContent = n; stats(); },
  });
  const onRemoved = (id: number) => { if (job && id === job.windowId && !job.closing) { job.ui.log('The capture window was closed. Stopping and saving what was captured so far.'); job.cancelled = true; } };
  chrome.windows.onRemoved.addListener(onRemoved);
  const t = setInterval(stats, 700);
  let error = '';
  try { await job.run(); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  clearInterval(t); chrome.windows.onRemoved.removeListener(onRemoved);
  stats(); ($('bar') as HTMLElement).style.width = '100%'; ($('cancel') as HTMLElement).hidden = true; ($('again') as HTMLElement).hidden = false;
  if (!job.items.length) { $('now').textContent = 'No screenshots were captured.'; $('done').innerHTML = `<div class="msg err"><b>Nothing could be captured.</b><br>${(error || (job.cancelled ? 'The scan was cancelled or the browser disconnected the capture tool.' : 'The site did not open in the capture window.')).replace(/</g, '&lt;')}<br><small>${logLines.slice(-6).join('<br>').replace(/</g, '&lt;').replace(/&lt;br>/g, '<br>')}</small></div>`; return; }
  try {
    zipBlob = new Blob([job.build() as BlobPart], { type: 'application/zip' });
    zipName = `MLR_Website_Capture_${u.hostname}_${new Date().toISOString().slice(0, 10)}.zip`;
    $('now').textContent = job.cancelled ? 'Cancelled – partial package ready.' : 'Finished.';
    $('done').innerHTML = `<div class="msg ok"><b>${job.pages.size}</b> page(s), <b>${job.items.length}</b> screenshot(s), <b>${job.interactions}</b> interaction state(s). Drop <b>${zipName}</b> into the MLR Page Creator plugin (Live Website → Import extension package).${error ? '<br>Stopped early: ' + error.replace(/</g, '&lt;') : ''}</div>`;
    ($('dl') as HTMLElement).hidden = false; download();
  } catch (e) { $('done').innerHTML = `<div class="msg err">Could not build the package: ${(e instanceof Error ? e.message : String(e)).replace(/</g, '&lt;')}</div>`; }
}
$('start').addEventListener('click', () => void start());
$('cancel').addEventListener('click', () => { if (job) job.cancelled = true; $('now').textContent = 'Cancelling…'; });
$('dl').addEventListener('click', download);
$('again').addEventListener('click', () => { $('s2').hidden = true; $('s1').hidden = false; });
const q = new URLSearchParams(location.search).get('u');
if (q) { try { ($('url') as HTMLInputElement).value = new URL(q).origin + '/'; } catch { /* ignore */ } }
void safeName;
