/**
 * Live Website to MLR – shared types and pure helpers.
 * Used by the capture service (Node), the plugin UI (iframe) and the plugin main thread.
 * No DOM / Node / Figma access in this file so it is unit-testable.
 */
import type { DeviceType } from './messages';

export type StateKind = 'default' | 'nav' | 'dropdown' | 'hamburger' | 'search' | 'popup' | 'cookie' | 'tab' | 'accordion' | 'carousel' | 'form' | 'filter' | 'lightbox' | 'manual' | 'viewport';
export type PageCategory = 'homepage' | 'inner' | 'landing' | 'sitemap' | 'error' | 'legal' | 'contact' | 'about' | 'blog' | 'product' | 'category';
export type CaptureStatus = 'captured' | 'failed' | 'pending';

export interface ScanOptions {
  url: string;
  desktop: { width: number; height: number };
  tablet: { width: number; height: number };
  mobile: { width: number; height: number };
  /** devices to capture (default: all three) */
  devices: Array<'desktop' | 'tablet' | 'mobile'>;
  /** colour modes to capture (dark is captured only when the site has a theme switch) */
  themes: Array<'light' | 'dark'>;
  maxDepth: number;
  maxPages: number;
  crawlDelayMs: number;
  pageTimeoutMs: number;
  retries: number;
  respectRobots: boolean;
  /** extra hostnames explicitly approved by the user (exact match) */
  approvedHosts: string[];
  interactions: boolean;
  maxInteractionsPerPage: number;
  /** cap for one full-page screenshot, in CSS px */
  maxPageHeight: number;
}

export const DEFAULT_SCAN: Readonly<ScanOptions> = Object.freeze({
  url: '',
  desktop: { width: 1440, height: 900 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
  devices: ['desktop', 'tablet', 'mobile'] as ScanOptions['devices'],
  themes: ['light'] as ScanOptions['themes'],
  maxDepth: 5,
  maxPages: 200,
  crawlDelayMs: 500,
  pageTimeoutMs: 30000,
  retries: 2,
  respectRobots: true,
  approvedHosts: [],
  interactions: true,
  maxInteractionsPerPage: 12,
  maxPageHeight: 40000,
});

export interface ShotChunk {
  y: number;
  height: number;
}

/** One screenshot of one URL, in one viewport, in one interaction state. */
export interface WebItem {
  id: string;
  /** requested/normalised URL */
  url: string;
  finalUrl: string;
  pageName: string;
  category: PageCategory;
  device: DeviceType;
  viewport: { width: number; height: number };
  state: string; // 'Default' or the interaction description
  stateKind: StateKind;
  http: number | null;
  captureStatus: CaptureStatus;
  error?: string;
  /** full captured size (CSS px == image px) */
  width: number;
  height: number;
  chunks: ShotChunk[];
  truncated?: boolean;
  /** order in which the URL was discovered (0-based) */
  discoverySeq: number;
  /** order of the capture inside its URL+device (0 = default) */
  stateSeq: number;
  sources: string[];
  depth: number;
  shotType: 'full' | 'viewport' | 'interaction';
  /** element type that was operated (e.g. 'hamburger menu', 'accordion'); empty for plain page shots */
  elementType?: string;
  /** descriptive file name, e.g. Homepage_Desktop_Full.png */
  fileName: string;
}

/** One row of the crawl inventory (Screaming-Frog style). */
export interface PageInfo {
  url: string;
  finalUrl: string;
  title: string;
  http: number | null;
  category: PageCategory;
  depth: number;
  sources: string[];
  canonical?: string;
  /** set when this URL is a duplicate (redirect or canonical points to another page) */
  duplicateOf?: string;
  discoverySeq: number;
  error?: string;
  /** where the page was redirected to (finalUrl differs from url) */
  redirectTo?: string;
  /** internal outgoing links in document order */
  links: { to: string; src: string }[];
  /** breadcrumb trail (internal URLs, root first) when the page has one */
  breadcrumb: string[];
  /** documents / images / videos linked from this page (never downloaded) */
  files: { url: string; kind: FileKind; external: boolean }[];
  /** external pages linked from this page (never crawled) */
  externals: string[];
  forms: number;
  multiStepForms: number;
}
export type FileKind = 'pdf' | 'document' | 'image' | 'video' | 'other';
export interface CrawlSummary { total: number; duplicates: number; errors: number; skippedExternal: number; skippedByRobots: number; discoveredBySource: Record<string, number>; cancelled: boolean }

export interface InteractionReport {
  discovered: number;
  tested: number;
  captured: number;
  unsupported: number;
  failed: number;
}

export interface ScanSummary {
  uniqueUrls: number;
  desktopShots: number;
  mobileShots: number;
  interactionShots: number;
  failedCaptures: number;
  interactions: InteractionReport;
  errorPages: Record<string, 'captured' | 'not discovered'>;
  manualReview: string[];
  skippedExternal: number;
  skippedByRobots: number;
  discoveredBySource: Record<string, number>;
  cancelled: boolean;
}

export type JobEvent =
  | { t: 'log'; msg: string }
  | { t: 'progress'; url: string; device: string; operation: string; pages: number; shots: number; interactions: number; failed: number; pct: number }
  | { t: 'page'; page: PageInfo }
  | { t: 'crawl-done'; summary: CrawlSummary }
  | { t: 'note'; url: string; device: string; name: string; status: 'failed' | 'unsupported'; reason: string }
  | { t: 'item'; item: WebItem }
  | { t: 'item-update'; item: WebItem }
  | { t: 'remove'; url: string }
  | { t: 'done'; summary: ScanSummary }
  | { t: 'error'; message: string };

export interface JobStatus {
  status: 'running' | 'done' | 'cancelled' | 'error';
  events: JobEvent[];
  next: number;
}

// ------------------------------------------------------------------ URLs

const TRACKING = /^(utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_ga|_gl|igshid|yclid|ref_src|spm|cmpid|hsa_.+|hsctatracking|__hs.+)$/i;
const SKIP_EXT = /\.(pdf|zip|rar|7z|gz|tar|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|mp3|mp4|m4a|mov|avi|wmv|webm|wav|ogg|docx?|xlsx?|pptx?|csv|xml|json|txt|css|js|map|woff2?|ttf|otf|eot|exe|dmg|apk|msi|bin)$/i;

/** Normalises a URL for de-duplication. Returns null if it is not a crawlable http(s) page URL. */
export function normalizeUrl(raw: string, base?: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim(), base);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  u.username = '';
  u.password = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
  const keep: [string, string][] = [];
  u.searchParams.forEach((v, k) => {
    if (!TRACKING.test(k)) keep.push([k, v]);
  });
  keep.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  u.search = '';
  for (const [k, v] of keep) u.searchParams.append(k, v);
  // collapse duplicate slashes and a trailing slash (except root)
  u.pathname = u.pathname.replace(/\/{2,}/g, '/');
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
  return u.toString();
}

export function isCrawlablePath(url: string): boolean {
  try {
    return !SKIP_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Same site = same hostname ignoring a leading "www.", same port, and http/https counted as one (sites link both). Other hostnames only when approved. */
export function isSameOrigin(url: string, startUrl: string, approvedHosts: string[] = []): boolean {
  try {
    const a = new URL(url);
    const b = new URL(startUrl);
    if (a.origin === b.origin) return true;
    const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
    const web = (u: URL) => u.protocol === 'http:' || u.protocol === 'https:';
    if (web(a) && web(b) && bare(a.hostname) === bare(b.hostname) && a.port === b.port && (a.protocol === b.protocol || a.port === '')) return true;
    return approvedHosts.some((h) => h.toLowerCase() === a.hostname.toLowerCase() && a.protocol === b.protocol);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ classification

export function categorize(url: string, startUrl: string, status: number | null): PageCategory {
  let p = '/';
  try {
    p = new URL(url).pathname.toLowerCase();
  } catch {
    /* keep default */
  }
  if (status !== null && status >= 400) return 'error';
  try {
    const s = new URL(startUrl);
    const u = new URL(url);
    if (u.origin === s.origin && (p === '/' || p === s.pathname.toLowerCase().replace(/\/$/, '') || p === '/index.html')) return 'homepage';
  } catch {
    /* ignore */
  }
  if (/sitemap/.test(p)) return 'sitemap';
  if (/(privacy|terms|cookie|legal|policy|disclaimer|gdpr)/.test(p)) return 'legal';
  if (/contact|get-in-touch|enquir/.test(p)) return 'contact';
  if (/about|who-we-are|our-story|team/.test(p)) return 'about';
  if (/(landing|campaign|promo|lp\/|offer)/.test(p)) return 'landing';
  if (/(blog|news|article|post|insight|stories)/.test(p)) return 'blog';
  if (/(product|service|solution|shop|item|pricing)/.test(p)) return 'product';
  if (/(categor|collection|topics?)/.test(p)) return 'category';
  return 'inner';
}

export function pageNameFromUrl(url: string, title: string | null, category: PageCategory): string {
  if (category === 'homepage') return 'Homepage';
  let seg = '';
  try {
    const u = new URL(url);
    seg = u.pathname.split('/').filter(Boolean).pop() ?? u.hostname;
    seg = decodeURIComponent(seg).replace(/\.[a-z0-9]{2,5}$/i, '');
  } catch {
    seg = url;
  }
  const pretty = seg
    .replace(/[-_+]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  if (category === 'error' && (!pretty || /^\d+$/.test(pretty))) return 'Error page';
  return pretty || (title ?? 'Page');
}

// ------------------------------------------------------------------ robots.txt & sitemaps

export interface Robots {
  allowed(path: string): boolean;
  crawlDelayMs: number | null;
  sitemaps: string[];
}

/** Minimal robots.txt parser (group for "*" and for our own agent; longest match wins, Allow beats Disallow on ties). */
export function parseRobots(text: string, agent = 'mlrpagecreator'): Robots {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[]; delay: number | null }[] = [];
  const sitemaps: string[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const val = line.slice(i + 1).trim();
    if (key === 'sitemap') {
      if (val) sitemaps.push(val);
      continue;
    }
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [], delay: null };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === 'allow' || key === 'disallow') {
      if (val === '' && key === 'disallow') continue; // empty Disallow = allow all
      cur.rules.push({ allow: key === 'allow', path: val });
    } else if (key === 'crawl-delay') {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) cur.delay = n * 1000;
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.includes(a)));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  const toRe = (p: string) => {
    const anchored = p.endsWith('$');
    const body = (anchored ? p.slice(0, -1) : p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + body + (anchored ? '$' : ''));
  };
  return {
    sitemaps,
    crawlDelayMs: chosen.find((g) => g.delay !== null)?.delay ?? null,
    allowed(path: string) {
      let best: { allow: boolean; len: number } | null = null;
      for (const r of rules) {
        if (toRe(r.path).test(path)) {
          const len = r.path.replace(/\*/g, '').length;
          if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
        }
      }
      return best ? best.allow : true;
    },
  };
}

/** Extracts <loc> URLs from a sitemap or sitemap-index document. */
export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const urls: string[] = [];
  const sitemaps: string[] = [];
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const re = /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const v = m[1].replace(/&amp;/g, '&');
    (isIndex ? sitemaps : urls).push(v);
  }
  return { urls, sitemaps };
}

// ------------------------------------------------------------------ naming & ordering

export type PdfOrder = 'desktop-mobile' | 'paired' | 'discovery' | 'custom';

export const pad3 = (n: number) => String(n).padStart(3, '0');

export function safeName(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join('') || 'Page'
  );
}

/** "001_Homepage_Desktop", "005_Homepage_Desktop_MenuOpen" */
export function mlrFrameName(n: number, item: Pick<WebItem, 'pageName' | 'device' | 'state' | 'stateKind'>): string {
  const dev = item.device === 'mobile' ? 'Mobile' : item.device === 'tablet' ? 'Tablet' : 'Desktop';
  const st = item.stateKind === 'default' ? '' : '_' + safeName(item.state);
  return `${pad3(n)}_${safeName(item.pageName)}_${dev}${st}`;
}

type Ord = Pick<WebItem, 'device' | 'discoverySeq' | 'stateSeq' | 'url'>;

/** Desktop followed by mobile; discovery order inside each group. */
export function orderDesktopThenMobile<T extends Ord>(items: T[]): T[] {
  return stable(items, (a, b) => dev(a) - dev(b) || a.discoverySeq - b.discoverySeq || a.stateSeq - b.stateSeq);
}
/** Desktop and mobile paired by URL: URL (discovery order) -> desktop states -> mobile states. */
export function orderPaired<T extends Ord>(items: T[]): T[] {
  return stable(items, (a, b) => a.discoverySeq - b.discoverySeq || dev(a) - dev(b) || a.stateSeq - b.stateSeq);
}
/** Original website discovery order (default states of each URL first, then its interaction states). */
export function orderDiscovery<T extends Ord>(items: T[]): T[] {
  return stable(items, (a, b) => a.discoverySeq - b.discoverySeq || a.stateSeq - b.stateSeq || dev(a) - dev(b));
}
const dev = (a: Ord) => (a.device === 'mobile' ? 2 : a.device === 'tablet' ? 1 : 0);
function stable<T>(items: T[], cmp: (a: T, b: T) => number): T[] {
  return items.map((x, i) => ({ x, i })).sort((a, b) => cmp(a.x, b.x) || a.i - b.i).map((v) => v.x);
}

export function orderItems<T extends Ord & { id: string }>(items: T[], mode: PdfOrder, custom: string[] = []): T[] {
  if (mode === 'desktop-mobile') return orderDesktopThenMobile(items);
  if (mode === 'discovery') return orderDiscovery(items);
  if (mode === 'custom') {
    const pos = new Map(custom.map((id, i) => [id, i]));
    const base = orderPaired(items);
    return stable(base, (a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
  }
  return orderPaired(items);
}

const EXT_KIND: [RegExp, FileKind][] = [
  [/\.pdf$/i, 'pdf'], [/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv|txt|zip|rar)$/i, 'document'],
  [/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?)$/i, 'image'], [/\.(mp4|webm|mov|avi|mkv|m4v|mp3|wav|ogg)$/i, 'video'],
];
/** File type of a linked resource by extension; null for ordinary pages. */
export function fileKindOf(url: string): FileKind | null {
  try {
    const p = new URL(url).pathname;
    for (const [r, k] of EXT_KIND) if (r.test(p)) return k;
    return null;
  } catch {
    return null;
  }
}
/** "Homepage_Desktop_Full.png", "Homepage_Mobile_Hamburger.png" */
export function shotFileName(pageName: string, device: string, state: string, shotType: 'full' | 'viewport' | 'interaction'): string {
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const part = shotType === 'full' ? 'Full' : shotType === 'viewport' ? 'Viewport' : safeName(state);
  return `${safeName(pageName)}_${cap(device)}_${part}.png`;
}

/** Which Figma section a generated frame belongs to. */
export function groupOf(item: Pick<WebItem, 'device' | 'stateKind'>): 'Desktop' | 'Tablet' | 'Mobile' | 'Interaction States' {
  if (item.stateKind !== 'default' && item.stateKind !== 'viewport') return 'Interaction States';
  return item.device === 'mobile' ? 'Mobile' : item.device === 'tablet' ? 'Tablet' : 'Desktop';
}

/** Interaction kinds that are overlays and belong on "Website Popups & Modals". */
export const POPUP_KINDS: readonly StateKind[] = ['popup', 'cookie', 'lightbox'];
export const ELEMENT_LABEL: Record<StateKind, string> = {
  default: '', viewport: '', nav: 'navigation', dropdown: 'dropdown menu', hamburger: 'hamburger menu', search: 'search panel', popup: 'popup / modal', cookie: 'cookie banner',
  tab: 'tabs', accordion: 'accordion', carousel: 'carousel', form: 'form', filter: 'filter panel', lightbox: 'image lightbox', manual: 'manual capture',
};

export function websitePdfName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `Website_MLR_Submission_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.pdf`;
}

export const WEB_OUTPUT_PAGE_NAME = 'Website MLR Submission';
