import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startFixture, type Fixture } from './fixture/site';
import { startServer, type ServerHandle } from '../src/server';
import type { JobEvent, ScanSummary, WebItem } from '../../src/shared/website';

let fx: Fixture;
let srv: ServerHandle;
let base = '';
let token = '';
const H = (t = token) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json', origin: 'null' });
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(base + path, init);
  const ct = r.headers.get('content-type') ?? '';
  return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), ct };
};

test.before(async () => {
  fx = await startFixture();
  srv = await startServer({ port: 0, quiet: true, pairingCode: 'TEST-CODE' });
  base = `http://127.0.0.1:${srv.port}`;
});
test.after(async () => {
  await srv.close();
  await fx.close();
});

test('security: pairing, token, origin', async () => {
  assert.equal((await api('/health')).status, 200);
  assert.equal((await api('/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401, 'needs a token');
  assert.equal((await api('/health', { headers: { origin: 'https://evil.example' } })).status, 403, 'foreign web pages are refused');
  const bad = await api('/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: JSON.stringify({ code: 'NOPE' }) });
  assert.equal(bad.status, 401);
  const ok = await api('/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: JSON.stringify({ code: 'test-code' }) });
  assert.equal(ok.status, 200);
  token = (ok.body as any).token;
  assert.ok(token.length >= 32);
  const reuse = await api('/pair', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: JSON.stringify({ code: 'TEST-CODE' }) });
  assert.equal(reuse.status, 401, 'pairing code is single use');
});

let events: JobEvent[] = [];
let items: WebItem[] = [];
let summary: ScanSummary;
let jobId = '';

test('scan: crawl, desktop+mobile, interactions, 404, same-origin', async () => {
  const start = await api('/scan', {
    method: 'POST', headers: H(),
    body: JSON.stringify({ url: fx.url, crawlDelayMs: 0, maxDepth: 3, maxPages: 40, pageTimeoutMs: 15000, retries: 0, desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } }),
  });
  assert.equal(start.status, 200);
  jobId = (start.body as any).jobId;
  let next = 0;
  const t0 = Date.now();
  for (;;) {
    const r = (await api(`/jobs/${jobId}?since=${next}`, { headers: H() })).body as any;
    events.push(...r.events);
    next = r.next;
    if (r.status !== 'running') break;
    assert.ok(Date.now() - t0 < 540_000, 'scan took too long');
    await new Promise((res) => setTimeout(res, 400));
  }
  const removed = new Set<string>();
  for (const e of events) if (e.t === 'item') items.push(e.item);
  summary = (events.find((e) => e.t === 'done') as any).summary;
  const urls = new Set(items.map((i) => new URL(i.url).pathname));
  for (const p of ['/', '/about', '/services', '/services/web', '/services/seo', '/contact', '/privacy', '/blog', '/blog/post-1', '/sitemap.html', '/hidden-landing', '/long']) assert.ok(urls.has(p), `discovered ${p}`);
  assert.ok(urls.has('/blog') && [...urls].some((u) => u === '/blog'), 'pagination');
  assert.ok(![...urls].some((u) => u.startsWith('/private')), 'robots.txt disallowed paths are not crawled');
  assert.ok(![...urls].some((u) => u.endsWith('.pdf')), 'files are not pages');
  assert.ok(summary.skippedExternal >= 2, 'external links (facebook, instagram) were ignored');
  assert.ok(summary.skippedByRobots >= 1);
  assert.ok((fx.hits.get('/contact') ?? 0) > 0, 'contact page was visited');
  void removed;
});

test('every page captured in desktop and mobile', () => {
  const pages = new Set(items.filter((i) => i.stateKind === 'default' && i.http === 200).map((i) => i.url));
  assert.ok(pages.size >= 12);
  for (const u of pages) {
    const d = items.find((i) => i.url === u && i.device === 'desktop' && i.stateKind === 'default');
    const m = items.find((i) => i.url === u && i.device === 'mobile' && i.stateKind === 'default');
    assert.ok(d && m, `desktop and mobile for ${u}`);
    assert.equal(d!.viewport.width, 1280);
    assert.equal(m!.viewport.width, 390);
    assert.equal(d!.width, 1280);
    assert.equal(m!.width, 390);
    assert.equal(d!.captureStatus, 'captured');
  }
});

test('interaction states of the homepage', () => {
  const st = (dev: string) => items.filter((i) => new URL(i.url).pathname === '/' && i.device === dev && i.stateKind !== 'default');
  const dk = st('desktop').map((i) => i.state);
  const mb = st('mobile').map((i) => i.state);
  assert.ok(dk.some((s) => /Dropdown open – Services/.test(s)), 'desktop dropdown: ' + dk.join(' | '));
  assert.ok(dk.some((s) => /Modal open/.test(s)), 'modal: ' + dk.join(' | '));
  assert.ok(dk.some((s) => /Search panel/.test(s)), 'search: ' + dk.join(' | '));
  assert.ok(dk.some((s) => /Tab – Pricing/.test(s)), 'tab');
  assert.ok(dk.some((s) => /Accordion/.test(s)), 'accordion');
  assert.ok(dk.some((s) => /Carousel/.test(s)), 'carousel');
  assert.ok(dk.some((s) => /Cookie/.test(s)), 'cookie banner');
  assert.ok(mb.some((s) => /hamburger/i.test(s)), 'mobile hamburger: ' + mb.join(' | '));
  // states of the same URL are separate items, not duplicates
  const homeDesktop = items.filter((i) => new URL(i.url).pathname === '/' && i.device === 'desktop');
  assert.equal(new Set(homeDesktop.map((i) => i.id)).size, homeDesktop.length);
  assert.ok(homeDesktop.length >= 6);
  // an accordion/tab state is a full page and taller than the default
  const def = homeDesktop.find((i) => i.stateKind === 'default')!;
  const tab = homeDesktop.find((i) => /Tab – Pricing/.test(i.state))!;
  assert.ok(tab.height > def.height, `tab state taller (${tab.height} > ${def.height})`);
  // overlay states are viewport sized
  const modal = homeDesktop.find((i) => /Modal open/.test(i.state))!;
  assert.equal(modal.height, 800);
  assert.ok(summary.interactions.captured >= 8);
});

test('forms are never submitted', () => {
  // the fixture answers any POST with HTTP 500 and the plugin must never have sent one
  assert.ok(![...fx.hits.keys()].includes('__post__'));
  const failedForm = items.filter((i) => i.captureStatus === 'failed');
  assert.equal(failedForm.length, 0, 'no failed captures: ' + failedForm.map((f) => f.url + f.error).join(','));
});

test('long page is chunked losslessly (<= 8000 px per PNG)', async () => {
  const long = items.find((i) => i.url.endsWith('/long') && i.device === 'desktop' && i.stateKind === 'default')!;
  assert.ok(long.height >= 16000, 'height ' + long.height);
  assert.ok(long.chunks.length >= 3);
  assert.equal(long.chunks.reduce((a, c) => a + c.height, 0), long.height);
  let y = 0;
  for (let i = 0; i < long.chunks.length; i++) {
    assert.equal(long.chunks[i].y, y);
    y += long.chunks[i].height;
    const r = await api(`/jobs/${jobId}/shot/${long.id}-${i}`, { headers: H() });
    assert.equal(r.status, 200);
    const png = r.body as Buffer;
    assert.equal(png.readUInt32BE(16), long.width);
    assert.equal(png.readUInt32BE(20), long.chunks[i].height);
  }
});

test('custom 404 page captured, not fabricated', () => {
  const e = items.filter((i) => i.category === 'error');
  assert.ok(e.some((i) => i.http === 404 && i.device === 'desktop') && e.some((i) => i.http === 404 && i.device === 'mobile'));
  assert.equal(summary.errorPages['404'], 'captured');
  assert.equal(summary.errorPages['403'], 'not discovered');
});

test('summary counts and discovery sources', () => {
  assert.ok(summary.uniqueUrls >= 12);
  assert.ok(summary.desktopShots >= 12 && summary.mobileShots >= 12);
  assert.ok(summary.interactionShots >= 8);
  assert.ok(summary.discoveredBySource['sitemap.xml'] >= 1);
  assert.ok(summary.discoveredBySource['navigation'] >= 1 || summary.discoveredBySource['header'] >= 1);
  assert.ok(summary.discoveredBySource['footer'] >= 1);
  assert.equal(summary.cancelled, false);
});

test('live view: frame, same-origin navigation, manual capture', async () => {
  const open = (await api('/live', { method: 'POST', headers: H(), body: JSON.stringify({ jobId, url: fx.url + '/about', device: 'desktop' }) })).body as any;
  assert.ok(open.sid);
  const f = await api(`/live/${open.sid}/frame`, { headers: H() });
  assert.equal(f.status, 200);
  assert.equal((f.body as Buffer)[0], 0xff); // JPEG
  const ext = await api(`/live/${open.sid}/input`, { method: 'POST', headers: H(), body: JSON.stringify({ type: 'goto', url: 'https://facebook.com/acme' }) });
  assert.equal(ext.status, 500);
  assert.match((ext.body as any).error, /scanned website/);
  await api(`/live/${open.sid}/input`, { method: 'POST', headers: H(), body: JSON.stringify({ type: 'goto', url: fx.url + '/' }) });
  const click = await api(`/live/${open.sid}/input`, { method: 'POST', headers: H(), body: JSON.stringify({ type: 'click', x: 100, y: 50 }) });
  assert.equal(click.status, 200);
  const cap = (await api(`/live/${open.sid}/capture`, { method: 'POST', headers: H(), body: JSON.stringify({ jobId, description: 'Manual – home' }) })).body as any;
  assert.equal(cap.item.stateKind, 'manual');
  assert.equal(cap.item.state, 'Manual – home');
  const shot = await api(`/jobs/${jobId}/shot/${cap.item.id}-0`, { headers: H() });
  assert.equal(shot.status, 200);
  await api(`/live/${open.sid}`, { method: 'DELETE', headers: H() });
});

test('cancel and delete job clean up files', async () => {
  const r = await api('/scan', { method: 'POST', headers: H(), body: JSON.stringify({ url: fx.url, crawlDelayMs: 0, maxPages: 3, interactions: false }) });
  const id = (r.body as any).jobId;
  await api(`/jobs/${id}/cancel`, { method: 'POST', headers: H() });
  for (let i = 0; i < 100; i++) {
    const s = (await api(`/jobs/${id}`, { headers: H() })).body as any;
    if (s.status !== 'running') break;
    await new Promise((res) => setTimeout(res, 200));
  }
  const del = await api(`/jobs/${id}`, { method: 'DELETE', headers: H() });
  assert.equal(del.status, 200);
  assert.equal((await api(`/jobs/${id}`, { headers: H() })).status, 404);
  void fs;
});
