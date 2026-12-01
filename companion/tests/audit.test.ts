import test from 'node:test';
import assert from 'node:assert/strict';
import { startFixture, type Fixture } from './fixture/site';
import { startServer, type ServerHandle } from '../src/server';
import type { JobEvent, PageInfo, WebItem } from '../../src/shared/website';
import { buildSite, layoutSitemap } from '../../src/shared/site';
import { buildInventory, inventoryCsv } from '../../src/shared/inventory';

let fx: Fixture, fx2: Fixture, srv: ServerHandle, base = '', token = '';
const H = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: 'null' });
const get = async (p: string) => (await fetch(base + p, { headers: H() })).json() as Promise<any>;
const post = async (p: string, b: unknown) => (await fetch(base + p, { method: 'POST', headers: H(), body: JSON.stringify(b) })).json() as Promise<any>;

async function waitFor(job: string, endType: 'crawl-done' | 'done', timeout = 180000): Promise<JobEvent[]> {
  const all: JobEvent[] = []; let since = 0; const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const r = await get(`/jobs/${job}?since=${since}`); since = r.next; all.push(...r.events);
    if (all.some((e) => e.t === endType)) return all;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('timeout');
}
async function crawl(url: string) {
  const j = await post('/scan', { url, mode: 'crawl', maxDepth: 4, maxPages: 40, crawlDelayMs: 0 });
  const ev = await waitFor(j.jobId, 'crawl-done');
  return { job: j.jobId as string, pages: ev.filter((e): e is Extract<JobEvent, { t: 'page' }> => e.t === 'page').map((e) => e.page) };
}

test.before(async () => {
  fx = await startFixture(); fx2 = await startFixture({ sitemap: false });
  srv = await startServer({ port: 0, quiet: true, pairingCode: 'AUDIT-0001' });
  base = `http://127.0.0.1:${srv.port}`;
  const r = await fetch(base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: JSON.stringify({ code: 'AUDIT-0001' }) });
  token = ((await r.json()) as any).token;
});
test.after(async () => { await srv.close(); await fx.close(); await fx2.close(); });

test('crawl: internal only, hierarchy, broken, redirect, orphan, externals', async () => {
  const { pages } = await crawl(fx.url + '/');
  const urls = pages.map((p) => p.url);
  assert.ok(urls.every((u) => u.startsWith(fx.url)), 'external websites are never crawled');
  const by = (path: string) => pages.find((p) => p.url === fx.url + path)!;
  assert.equal(by('/missing-page').http, 404);
  assert.ok(by('/old-team').redirectTo?.endsWith('/about/leadership'));
  assert.ok(!urls.some((u) => u.includes('/private')), 'robots.txt disallow respected');
  const site = buildSite(pages, fx.url + '/');
  assert.equal(site.nodes.get(fx.url + '/about/our-story')!.parent, fx.url + '/about');
  assert.equal(site.nodes.get(fx.url + '/services/web')!.parent, fx.url + '/services');
  assert.equal(site.nodes.get(fx.url + '/about')!.parent, site.root);
  assert.ok(site.orphans.includes(fx.url + '/hidden-landing'), 'sitemap-only page is an orphan');
  assert.deepEqual(site.broken.map((b) => b.url), [fx.url + '/missing-page']);
  assert.ok(site.broken[0].from.includes(fx.url + '/about'));
  assert.equal(site.redirects.length, 1);
  assert.ok(site.externals.some((e) => e.host === 'facebook.com') && site.externals.some((e) => e.url === 'https://example.org/report.pdf' && e.kind === 'pdf'));
  const inv = buildInventory(pages, site, []);
  assert.equal(inv.summary.brokenLinks, 1);
  assert.equal(inv.summary.orphanPages, 2); // hidden-landing and long exist only in sitemap.xml
  assert.ok(site.orphans.includes(fx.url + '/long'));
  assert.equal(inv.summary.redirects, 1);
  assert.equal(inv.summary.videoLinks, 1);
  assert.ok(inv.summary.documentLinks >= 2, 'brochure.pdf (internal) + report.pdf (external) recorded, never downloaded');
  assert.ok(inv.summary.forms >= 2);
  const lay = layoutSitemap(site);
  assert.equal(lay.nodes.filter((n) => n.status === 'external').length > 0, true);
  assert.ok(inventoryCsv(inv).split('\r\n')[0].startsWith('Page name,URL'));
  assert.equal(fx.hits.get('/files/brochure.pdf') ?? 0, 0, 'documents are not downloaded');
  assert.equal(fx.hits.get('/media/intro.mp4') ?? 0, 0);
});

test('crawl without XML sitemap finds pages through links', async () => {
  const { pages } = await crawl(fx2.url + '/');
  const urls = pages.map((p) => p.url.replace(fx2.url, ''));
  for (const u of ['/', '/about', '/services/web', '/blog/post-1', '/about/our-story']) assert.ok(urls.includes(u), u);
  assert.ok(!urls.includes('/hidden-landing'));
});

test('capture: desktop + tablet + mobile, full + viewport, interactions with metadata', async () => {
  const { job, pages } = await crawl(fx.url + '/');
  const chosen = [fx.url + '/', fx.url + '/about'];
  await post(`/jobs/${job}/capture`, { urls: chosen, interactions: true });
  const ev = await waitFor(job, 'done');
  const items = ev.filter((e): e is Extract<JobEvent, { t: 'item' }> => e.t === 'item').map((e) => e.item) as WebItem[];
  for (const d of ['desktop', 'tablet', 'mobile']) {
    assert.ok(items.some((i) => i.device === d && i.shotType === 'full' && i.stateKind === 'default' && i.url === fx.url + '/'), d + ' full');
    assert.ok(items.some((i) => i.device === d && i.shotType === 'viewport' && i.url === fx.url + '/'), d + ' viewport');
  }
  assert.equal(items.find((i) => i.device === 'tablet' && i.shotType === 'full')!.width, 768);
  assert.ok(items.some((i) => i.fileName === 'Homepage_Desktop_Full.png' || /^Acme_Home|Homepage_Desktop_Full/.test(i.fileName)));
  const ham = items.find((i) => i.device === 'mobile' && i.stateKind === 'hamburger');
  assert.ok(ham && ham.elementType === 'hamburger menu' && /Mobile/.test(ham.fileName), 'mobile hamburger captured with metadata');
  assert.ok(items.some((i) => i.shotType === 'interaction' && i.device === 'desktop'));
  const inv = buildInventory(pages, buildSite(pages, fx.url + '/'), items);
  assert.ok(inv.summary.tabletScreens >= 2);
  assert.ok(inv.summary.viewportShots >= 6 && inv.summary.hamburgers >= 1);
  const row = inv.rows.find((r) => r.url === fx.url + '/')!;
  assert.deepEqual([row.desktop, row.tablet, row.mobile], ['captured', 'captured', 'captured']);
  assert.equal(fx.hits.get('/contact')! >= 0, true);
});
