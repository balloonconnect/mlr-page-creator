import test from 'node:test';
import assert from 'node:assert/strict';
import { groupOf, isSameOrigin, mlrFrameName, normalizeUrl, orderItems, pageNameFromUrl, parseRobots, parseSitemap, websitePdfName, categorize, isCrawlablePath } from '../src/shared/website';

test('normalizeUrl: strips tracking params and fragments, sorts query, removes trailing slash', () => {
  assert.equal(normalizeUrl('https://Example.com/about/?utm_source=x&b=2&a=1#team'), 'https://example.com/about?a=1&b=2');
  assert.equal(normalizeUrl('/x', 'https://example.com/a/b'), 'https://example.com/x');
  assert.equal(normalizeUrl('mailto:a@b.c'), null);
  assert.equal(normalizeUrl('javascript:void(0)'), null);
  assert.equal(normalizeUrl('https://example.com/?fbclid=1'), 'https://example.com/');
});
test('isSameOrigin: scheme + host + port; approved hosts only when listed', () => {
  const s = 'https://example.com';
  assert.ok(isSameOrigin('https://example.com/a', s));
  assert.ok(isSameOrigin('http://example.com/a', s)); // http/https variants of one site
  assert.ok(isSameOrigin('https://www.example.com/a', s) && isSameOrigin('https://example.com/a', 'https://www.example.com/'));
  assert.ok(!isSameOrigin('https://www.example.com.evil.com/a', s));
  assert.ok(!isSameOrigin('https://example.com:8443/a', s));
  assert.ok(!isSameOrigin('https://blog.example.com/a', s));
  assert.ok(isSameOrigin('https://blog.example.com/a', s, ['blog.example.com']));
  assert.ok(!isSameOrigin('https://facebook.com/acme', s));
});
test('isCrawlablePath', () => {
  assert.ok(isCrawlablePath('https://e.com/about'));
  assert.ok(!isCrawlablePath('https://e.com/a.zip'));
  assert.ok(!isCrawlablePath('https://e.com/files/brochure.pdf'));
});
test('parseRobots: longest match wins, allow wins ties, crawl-delay, sitemaps', () => {
  const r = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\nCrawl-delay: 2\nSitemap: https://e.com/sitemap.xml\n');
  assert.equal(r.allowed('/private/area'), false);
  assert.equal(r.allowed('/private/open/x'), true);
  assert.equal(r.allowed('/about'), true);
  assert.equal(r.crawlDelayMs, 2000);
  assert.deepEqual(r.sitemaps, ['https://e.com/sitemap.xml']);
});
test('parseSitemap: urls and nested sitemaps', () => {
  const a = parseSitemap('<urlset><url><loc>https://e.com/a</loc></url><url><loc>https://e.com/b</loc></url></urlset>');
  assert.deepEqual(a.urls, ['https://e.com/a', 'https://e.com/b']);
  const b = parseSitemap('<sitemapindex><sitemap><loc>https://e.com/s2.xml</loc></sitemap></sitemapindex>');
  assert.deepEqual(b.sitemaps, ['https://e.com/s2.xml']);
});
test('frame names follow the 001_Page_Device[_State] pattern', () => {
  assert.equal(mlrFrameName(1, { pageName: 'Homepage', device: 'desktop', state: 'Default', stateKind: 'default' }), '001_Homepage_Desktop');
  assert.equal(mlrFrameName(2, { pageName: 'Homepage', device: 'mobile', state: 'Default', stateKind: 'default' }), '002_Homepage_Mobile');
  assert.equal(mlrFrameName(5, { pageName: 'Homepage', device: 'desktop', state: 'Menu open', stateKind: 'hamburger' }), '005_Homepage_Desktop_MenuOpen');
});
const mk = (id: string, device: 'desktop' | 'mobile', d: number, s: number) => ({ id, device, discoverySeq: d, stateSeq: s, url: 'u' + d });
const items = [mk('a', 'mobile', 0, 0), mk('b', 'desktop', 1, 0), mk('c', 'desktop', 0, 1), mk('d', 'desktop', 0, 0), mk('e', 'mobile', 1, 0)];
test('ordering modes', () => {
  assert.deepEqual(orderItems(items, 'desktop-mobile').map((i) => i.id), ['d', 'c', 'b', 'a', 'e']);
  assert.deepEqual(orderItems(items, 'paired').map((i) => i.id), ['d', 'c', 'a', 'b', 'e']);
  assert.deepEqual(orderItems(items, 'discovery').map((i) => i.id), ['d', 'a', 'c', 'b', 'e']);
  assert.deepEqual(orderItems(items, 'custom', ['e', 'a']).map((i) => i.id).slice(0, 2), ['e', 'a']);
});
test('groups, categories, names', () => {
  assert.equal(groupOf({ device: 'desktop', stateKind: 'default' }), 'Desktop');
  assert.equal(groupOf({ device: 'mobile', stateKind: 'default' }), 'Mobile');
  assert.equal(groupOf({ device: 'mobile', stateKind: 'popup' }), 'Interaction States');
  assert.equal(categorize('https://e.com/', 'https://e.com/', 200), 'homepage');
  assert.equal(categorize('https://e.com/x', 'https://e.com/', 404), 'error');
  assert.equal(pageNameFromUrl('https://e.com/', 'Acme', 'homepage'), 'Homepage');
  assert.match(websitePdfName(new Date(2026, 10, 25)), /^Website_MLR_Submission_2026-11-25\.pdf$/);
});
