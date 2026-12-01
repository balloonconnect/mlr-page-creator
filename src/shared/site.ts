/** Page hierarchy + visual sitemap model. Pure functions, shared by the plugin UI and the tests. */
import type { FileKind, PageInfo } from './website';

export type NodeStatus = 'normal' | 'orphan' | 'broken' | 'redirect';
export interface SiteNode {
  url: string;
  name: string;
  http: number | null;
  type: string;
  status: NodeStatus;
  parent: string | null;
  children: string[];
  /** depth in the generated hierarchy (home = 0) */
  level: number;
  duplicateOf?: string;
  redirectTo?: string;
}
export interface ExternalRef { url: string; host: string; kind: FileKind | 'page'; from: string[] }
export interface SiteModel {
  root: string;
  nodes: Map<string, SiteNode>;
  /** hierarchy order (depth first); orphans are listed separately */
  order: string[];
  orphans: string[];
  broken: { url: string; http: number | null; from: string[] }[];
  redirects: { from: string; to: string }[];
  externals: ExternalRef[];
  inlinks: Map<string, { from: string; src: string }[]>;
}

const GLOBAL_SRC = new Set(['navigation', 'header', 'footer']);
const isBad = (p: PageInfo) => (p.http !== null && p.http >= 400) || !!p.error;
const pathOf = (u: string) => { try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; } catch { return u; } };
export const displayName = (p: PageInfo): string => (p.title || '').split(/\s[|–—-]\s/)[0].trim() || (pathOf(p.url) === '/' ? 'Homepage' : decodeURIComponent(pathOf(p.url).split('/').pop() || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));

export function buildSite(pages: PageInfo[], start: string): SiteModel {
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  const byFinal = new Map<string, PageInfo>();
  for (const p of pages) if (!byFinal.has(p.finalUrl)) byFinal.set(p.finalUrl, p);
  const resolve = (u: string) => byUrl.get(u) ?? byFinal.get(u);
  const root = (resolve(start) ?? pages[0])?.url ?? start;

  // ---- inbound links between crawled pages
  const inlinks = new Map<string, { from: string; src: string }[]>();
  for (const p of pages) {
    for (const l of p.links) {
      const t = resolve(l.to);
      if (!t || t.url === p.url) continue;
      const list = inlinks.get(t.url) ?? [];
      if (!list.some((x) => x.from === p.url && x.src === l.src)) list.push({ from: p.url, src: l.src });
      inlinks.set(t.url, list);
    }
  }
  // links that appear on at least half of all pages are site-wide chrome (main menu, footer): they say nothing about hierarchy
  const chromeFrom = new Map<string, Set<string>>();
  for (const [t, list] of inlinks) chromeFrom.set(t, new Set(list.filter((x) => GLOBAL_SRC.has(x.src)).map((x) => x.from)));
  const isChrome = (t: string) => (chromeFrom.get(t)?.size ?? 0) >= Math.max(2, Math.ceil(pages.length * 0.5));

  // ---- parents
  const level = new Map<string, number>();
  {
    // BFS depth over real links from home
    level.set(root, 0);
    const q = [root];
    while (q.length) {
      const u = q.shift()!;
      for (const l of byUrl.get(u)?.links ?? []) {
        const t = resolve(l.to);
        if (t && !level.has(t.url)) { level.set(t.url, level.get(u)! + 1); q.push(t.url); }
      }
    }
  }
  const pathAncestors = (u: string): string[] => {
    const segs = pathOf(u).split('/').filter(Boolean);
    const out: string[] = [];
    for (let i = segs.length - 1; i >= 1; i--) {
      const cand = [...byUrl.keys()].find((k) => pathOf(k) === '/' + segs.slice(0, i).join('/') && new URL(k).search === '');
      if (cand) out.push(cand);
    }
    return out;
  };
  const parent = new Map<string, string | null>();
  const orphanSet = new Set<string>();
  for (const p of pages) {
    if (p.url === root) { parent.set(p.url, null); continue; }
    const ins = (inlinks.get(p.url) ?? []).filter((x) => x.from !== p.url);
    if (ins.length === 0) { orphanSet.add(p.url); parent.set(p.url, null); continue; }
    let par: string | null = null;
    // 1. breadcrumb
    const crumbs = p.breadcrumb.map((c) => resolve(c)?.url).filter((c): c is string => !!c && c !== p.url);
    if (crumbs.length) par = crumbs[crumbs.length - 1];
    // 2. real (non-site-wide) links pointing at the page
    if (!par && !isChrome(p.url)) {
      const real = ins.filter((x) => !GLOBAL_SRC.has(x.src) && x.src !== 'pagination').map((x) => x.from);
      if (real.length) {
        const anc = new Set(pathAncestors(p.url));
        par = real.find((r) => anc.has(r)) ?? [...real].sort((a, b) => (level.get(a) ?? 99) - (level.get(b) ?? 99))[0];
      }
    }
    // 3. URL structure
    if (!par) par = pathAncestors(p.url)[0] ?? null;
    // 4. the page that discovered it first / home
    if (!par) par = [...ins].sort((a, b) => (level.get(a.from) ?? 99) - (level.get(b.from) ?? 99))[0]?.from ?? root;
    parent.set(p.url, par);
  }
  // break cycles: anything that cannot reach the root through its parents is attached to home
  for (const p of pages) {
    if (orphanSet.has(p.url) || p.url === root) continue;
    const seen = new Set<string>([p.url]);
    let cur = parent.get(p.url) ?? null;
    let ok = false;
    while (cur) {
      if (cur === root) { ok = true; break; }
      if (seen.has(cur) || orphanSet.has(cur)) break;
      seen.add(cur);
      cur = parent.get(cur) ?? null;
    }
    if (!ok) parent.set(p.url, root);
  }

  // ---- nodes
  const nodes = new Map<string, SiteNode>();
  for (const p of pages) {
    const status: NodeStatus = isBad(p) ? 'broken' : p.redirectTo ? 'redirect' : orphanSet.has(p.url) ? 'orphan' : 'normal';
    nodes.set(p.url, { url: p.url, name: displayName(p), http: p.http, type: p.category, status, parent: parent.get(p.url) ?? null, children: [], level: 0, duplicateOf: p.duplicateOf, redirectTo: p.redirectTo });
  }
  for (const n of nodes.values()) if (n.parent && nodes.has(n.parent)) nodes.get(n.parent)!.children.push(n.url);
  const seqOf = (u: string) => byUrl.get(u)?.discoverySeq ?? 0;
  for (const n of nodes.values()) n.children.sort((a, b) => seqOf(a) - seqOf(b));
  const order: string[] = [];
  const walk = (u: string, lv: number) => { const n = nodes.get(u)!; n.level = lv; order.push(u); n.children.forEach((c) => walk(c, lv + 1)); };
  if (nodes.has(root)) walk(root, 0);
  const orphans = [...orphanSet].filter((u) => nodes.has(u)).sort((a, b) => seqOf(a) - seqOf(b));
  for (const u of orphans) { const n = nodes.get(u)!; n.level = 0; }

  // ---- reports
  const broken = pages.filter(isBad).map((p) => ({ url: p.url, http: p.http, from: (inlinks.get(p.url) ?? []).map((x) => x.from) }));
  const redirects = pages.filter((p) => p.redirectTo).map((p) => ({ from: p.url, to: p.redirectTo! }));
  const ext = new Map<string, ExternalRef>();
  const addExt = (url: string, kind: ExternalRef['kind'], from: string) => {
    const e = ext.get(url) ?? { url, host: (() => { try { return new URL(url).hostname; } catch { return url; } })(), kind, from: [] };
    if (!e.from.includes(from)) e.from.push(from);
    ext.set(url, e);
  };
  for (const p of pages) { p.externals.forEach((u) => addExt(u, 'page', p.url)); p.files.filter((f) => f.external).forEach((f) => addExt(f.url, f.kind, p.url)); }
  return { root, nodes, order, orphans, broken, redirects, externals: [...ext.values()], inlinks };
}

// ================= layout (outline tree, left to right) =================
export const STATUS_STYLE: Record<string, { fill: string; stroke: string; label: string }> = {
  normal: { fill: '#FFFFFF', stroke: '#2B6CB0', label: 'Normal page' },
  orphan: { fill: '#FFF4E0', stroke: '#DD8A00', label: 'Orphan page' },
  broken: { fill: '#FDE8E8', stroke: '#D12A2A', label: 'Broken link' },
  redirect: { fill: '#EAE6FB', stroke: '#6B4FD8', label: 'Redirect' },
  external: { fill: '#EDEDED', stroke: '#6E6E6E', label: 'External destination' },
};
export const BOX = { w: 300, h: 76, gapY: 28, colW: 380, pad: 80 };
export interface LaidNode { url: string; name: string; sub: string; status: NodeStatus | 'external'; x: number; y: number; w: number; h: number }
export interface SitemapLayout { nodes: LaidNode[]; lines: { x1: number; y1: number; x2: number; y2: number }[][]; width: number; height: number; groups: { title: string; x: number; y: number }[] }

const sub = (n: SiteNode, short: (u: string) => string) => `${short(n.url)}  ·  ${n.http ?? '–'}${n.redirectTo ? '  →  ' + short(n.redirectTo) : ''}${n.duplicateOf && !n.redirectTo ? '  ·  duplicate' : ''}`;
const shortPath = (u: string) => { try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch { return u; } };

export function layoutSitemap(m: SiteModel): SitemapLayout {
  const out: LaidNode[] = [];
  const lines: SitemapLayout['lines'] = [];
  const groups: SitemapLayout['groups'] = [];
  const pos = new Map<string, LaidNode>();
  let row = 0;
  const place = (u: string) => {
    const n = m.nodes.get(u)!;
    const ln: LaidNode = { url: u, name: n.name, sub: sub(n, shortPath), status: n.status, x: BOX.pad + n.level * BOX.colW, y: BOX.pad + 60 + row * (BOX.h + BOX.gapY), w: BOX.w, h: BOX.h };
    row++;
    pos.set(u, ln); out.push(ln);
    for (const c of n.children) {
      place(c);
      const a = ln, b = pos.get(c)!;
      const mx = a.x + a.w + 40;
      lines.push([{ x1: a.x + a.w, y1: a.y + a.h / 2, x2: mx, y2: a.y + a.h / 2 }, { x1: mx, y1: a.y + a.h / 2, x2: mx, y2: b.y + b.h / 2 }, { x1: mx, y1: b.y + b.h / 2, x2: b.x, y2: b.y + b.h / 2 }]);
    }
  };
  if (m.nodes.has(m.root)) place(m.root);
  groups.push({ title: 'Site hierarchy', x: BOX.pad, y: BOX.pad });
  let width = BOX.pad * 2 + (Math.max(0, ...[...m.nodes.values()].map((n) => n.level)) + 1) * BOX.colW;
  // orphan pages and external destinations: separate columns to the right
  const colX = width;
  let r2 = 0;
  if (m.orphans.length) {
    groups.push({ title: 'Orphan pages (no internal link points to them)', x: colX, y: BOX.pad });
    for (const u of m.orphans) { const n = m.nodes.get(u)!; out.push({ url: u, name: n.name, sub: sub(n, shortPath), status: n.status === 'normal' ? 'orphan' : n.status, x: colX, y: BOX.pad + 60 + r2++ * (BOX.h + BOX.gapY), w: BOX.w, h: BOX.h }); }
    width = colX + BOX.colW;
  }
  const hosts = new Map<string, { n: number; from: Set<string> }>();
  for (const e of m.externals) { const h = hosts.get(e.host) ?? { n: 0, from: new Set<string>() }; h.n++; e.from.forEach((f) => h.from.add(f)); hosts.set(e.host, h); }
  if (hosts.size) {
    const x3 = width; let r3 = 0;
    groups.push({ title: 'External destinations (not crawled)', x: x3, y: BOX.pad });
    for (const [host, h] of [...hosts].slice(0, 60)) out.push({ url: host, name: host, sub: `${h.n} link(s) from ${h.from.size} page(s)`, status: 'external', x: x3, y: BOX.pad + 60 + r3++ * (BOX.h + BOX.gapY), w: BOX.w, h: BOX.h });
    width = x3 + BOX.colW;
  }
  const height = BOX.pad * 2 + 60 + Math.max(row, r2, hosts.size > 0 ? Math.min(60, hosts.size) : 0) * (BOX.h + BOX.gapY);
  return { nodes: out, lines, width: width + BOX.pad, height, groups };
}
