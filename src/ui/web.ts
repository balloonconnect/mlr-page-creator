/**
 * Website Crawler & MLR Extraction.
 *
 *   URL -> crawl -> interactions -> desktop/tablet/mobile screens -> sitemap + inventory -> MLR bleed pages -> PDF
 *
 * The browser work (crawling, screenshots, interactions) is done by the local capture helper (Playwright + Chrome).
 * This module is only the UI: it drives the helper, keeps the pixels, and hands them to the EXISTING MLR engine
 * (main thread: tiles -> JPG -> bleed frames; UI: pdf-lib).
 */
import { $, esc, fmt, send, shared } from './common';
import { buildLayout, countTiles, sectionCount, validateSettings } from '../shared/geometry';
import type { ResultRow, ToUi, UiOp, WebGenItem } from '../shared/messages';
import { DEFAULT_SCAN, JobEvent, PageInfo, PdfOrder, POPUP_KINDS, ShotChunk, WebItem, groupOf, mlrFrameName, orderItems, orderPaired, websitePdfName } from '../shared/website';
import { SiteModel, SitemapLayout, buildSite, layoutSitemap } from '../shared/site';
import { Inventory, SUMMARY_LABELS, SUMMARY_TITLES, buildInventory, inventoryCsv } from '../shared/inventory';
import { buildMigrationPackage } from '../shared/migration';
import { loadChunked } from './imageEngine';
import { PageRecord, buildPdf } from './pdfGenerator';
import { inventoryPdf, sitemapPdf } from './reports';
import { sortDesktopFirst } from '../shared/ordering';
import { unzip } from '../shared/zip';
import type { ExtPackage } from '../shared/package';
import { shotFileName } from '../shared/website';

type WebOp = Extract<UiOp, { op: 'loadWebSource' | 'beginWeb' | 'commitWeb' | 'discardWeb' }>;
export const isWebOp = (op: UiOp): op is WebOp => op.op === 'loadWebSource' || op.op === 'beginWeb' || op.op === 'commitWeb' || op.op === 'discardWeb';

/** Records being built (shared with main.ts so the common encodeTile op finds them). */
export const building = new Map<string, PageRecord>();
const committed = new Map<string, PageRecord>();
const committedMeta = new Map<string, WebItem>();
/** screenshot pixels: lossless PNG chunks (<= 8000 px high) per item */
const shots = new Map<string, Uint8Array[]>();
const thumbs = new Map<string, string>();

interface Hooks { goStep: (n: number) => void; openSettings: () => void; refreshNav: () => void; refreshSettings: () => void; getFigmaPages: () => PageRecord[] }
let hooks: Hooks;

type Note = { url: string; device: string; name: string; status: string; reason: string };
const S = {
  step: 1,
  start: '',
  host: '',
  pages: new Map<string, PageInfo>(),
  items: new Map<string, WebItem>(),
  sel: new Set<string>(),
  notes: [] as Note[],
  site: null as SiteModel | null,
  layout: null as SitemapLayout | null,
  inv: null as Inventory | null,
  scanning: false,
  cancel: false,
  logs: [] as string[],
  errors: [] as string[],
  cur: '',
  stages: [{ s: 'wait', p: 0, t: '' }, { s: 'wait', p: 0, t: '' }, { s: 'wait', p: 0, t: '' }, { s: 'wait', p: 0, t: '' }, { s: 'wait', p: 0, t: '' }] as { s: 'wait' | 'run' | 'done'; p: number; t: string }[],
  tab: 'pages' as 'pages' | 'shots' | 'inter' | 'map' | 'inv',
  helper: { token: '', port: 7842, job: '' },
  running: false,
  pass: 'mlr' as 'mlr' | 'screens',
  passes: [] as ('mlr' | 'screens')[],
  reports: 0,
  results: new Map<string, ResultRow>(),
  order: 'desktop-mobile' as PdfOrder,
  withFigma: false,
  exporting: false,
  seq: 0,
};
const STAGE_NAMES = ['Crawl & discovery', 'Interaction detection', 'Screenshot capture', 'Sitemap generation', 'Page inventory'];
const log = (m: string) => { S.logs.push(m); if (S.logs.length > 200) S.logs.shift(); };
const pathOf = (u: string) => { try { const x = new URL(u); return (x.pathname + x.search) || '/'; } catch { return u; } };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- navigation (shared 5-step flow: Scan · Review · Settings · Generate · PDF)
export function enabledStep(k: number): boolean {
  if (k === 1) return true;
  if (k <= 4) return S.items.size > 0;
  return committed.size > 0;
}
/** called by the shared navigation when a website step is shown */
export function renderStep(k: number) {
  if (k === 2) renderResults();
  if (k === 4) renderGenerate();
  if (k === 5) renderOutput();
}
const go = (step: number) => hooks.goStep(step);
const showNav = () => hooks.refreshNav();

// ---------------------------------------------------------------- 1. import
function resetScan() {
  S.pages.clear(); S.items.clear(); S.sel.clear(); S.notes = []; S.site = null; S.layout = null; S.inv = null; S.logs = []; S.errors = []; S.cur = '';
  S.stages.forEach((s) => { s.s = 'wait'; s.p = 0; s.t = ''; });
  shots.clear(); committed.clear(); committedMeta.clear(); building.clear(); S.results.clear();
  thumbs.forEach((u) => URL.revokeObjectURL(u)); thumbs.clear();
}

// ---- import the zip made by the browser extension
async function importPackage(file: File) {
  const st = $('pkgState');
  try {
    st.textContent = 'Reading package…';
    const files = await unzip(new Uint8Array(await file.arrayBuffer()));
    const raw = files.get('scan.json');
    if (!raw) throw new Error('This zip has no scan.json. Use the zip created by the MLR Page Capture extension.');
    const pkg = JSON.parse(new TextDecoder().decode(raw)) as ExtPackage;
    if (pkg.format !== 'mlr-extension-package' || pkg.version !== 1) throw new Error('This package was made by a different version of the extension.');
    resetScan();
    S.start = pkg.start; S.host = pkg.host;
    pkg.pages.forEach((p) => S.pages.set(p.url, p));
    S.notes = pkg.notes.slice();
    for (const it of pkg.items) {
      const bytes = it.chunkFiles.map((f) => { const b = files.get(f); if (!b) throw new Error(`Missing image ${f} in the package.`); return b; });
      const id = 's' + ++S.seq;
      const { chunkFiles: _cf, ...rest } = it;
      S.items.set(id, { ...rest, id } as WebItem); shots.set(id, bytes);
      if (it.shotType !== 'viewport') S.sel.add(id);
    }
    if (!S.items.size) throw new Error('The package contains no screenshots.');
    S.site = buildSite([...S.pages.values()], S.start); S.layout = layoutSitemap(S.site); S.inv = buildInventory([...S.pages.values()], S.site, [...S.items.values()]);
    st.textContent = `Imported ${pkg.pages.length} page(s), ${S.items.size} screenshot(s) from ${pkg.host}.`;
    go(2);
  } catch (e) {
    st.innerHTML = `<span class="msg err" style="display:block;margin:0">${esc(e instanceof Error ? e.message : String(e))}</span>`;
  }
}

// ---------------------------------------------------------------- 3. results
const chosen = () => orderPaired([...S.items.values()].filter((i) => S.sel.has(i.id) && i.captureStatus === 'captured'));
const itemsOf = (url: string) => [...S.items.values()].filter((i) => i.url === url);
function thumb(id: string): string {
  let u = thumbs.get(id);
  if (!u) { const p = shots.get(id)?.[0]; if (!p) return ''; u = URL.createObjectURL(new Blob([p as BlobPart], { type: 'image/png' })); thumbs.set(id, u); }
  return u;
}
function renderResults() {
  const all = [...S.items.values()];
  const cnt = (d: string) => all.filter((i) => i.device === d && i.shotType === 'full' && i.stateKind === 'default').length;
  $('rP').textContent = String(S.pages.size); $('rD').textContent = String(cnt('desktop')); $('rT').textContent = String(cnt('tablet')); $('rM').textContent = String(cnt('mobile'));
  $('rI').textContent = String(all.filter((i) => i.shotType === 'interaction').length);
  $('rSel').textContent = `${chosen().length} screen(s) selected`;
  ($('rNext') as HTMLButtonElement).disabled = chosen().length === 0;
  const tabN: Record<string, [string, number]> = { pages: ['Pages', S.pages.size], shots: ['Captures', all.filter((i) => i.shotType !== 'interaction').length], inter: ['Interactions', all.filter((i) => i.shotType === 'interaction').length], map: ['Sitemap', S.site?.order.length ?? 0], inv: ['Inventory', S.pages.size] };
  document.querySelectorAll('#rTabs button').forEach((b) => { const t = (b as HTMLElement).dataset.t!; b.classList.toggle('on', t === S.tab); b.innerHTML = `${tabN[t][0]}<span class="pill">${tabN[t][1]}</span>`; });
  const box = $('rBody');
  const pages = [...S.pages.values()].sort((a, b) => a.discoverySeq - b.discoverySeq);
  if (S.tab === 'pages') {
    box.innerHTML = `<div class="list">${pages.map((p) => {
      const its = itemsOf(p.url); const on = its.length > 0 && its.every((i) => S.sel.has(i.id) || i.shotType === 'viewport');
      const n = S.site?.nodes.get(p.url);
      const flags = [p.duplicateOf ? (p.redirectTo ? 'redirect' : 'duplicate') : '', n?.status === 'orphan' ? 'orphan' : '', n?.status === 'broken' ? 'broken' : ''].filter(Boolean).join(' · ');
      const th = its.find((i) => i.device === 'desktop' && i.stateKind === 'default') ?? its[0];
      return `<label class="item w" style="grid-template-columns:22px 64px minmax(0,1fr) auto"><input type="checkbox" data-pg="${esc(p.url)}" ${on ? 'checked' : ''} ${its.length ? '' : 'disabled'}/><span class="thumb ${th ? '' : 'empty'}">${th ? `<img loading="lazy" src="${thumb(th.id)}" alt=""/>` : ''}</span><span class="nm" title="${esc(p.url)}"><b>${esc(n?.name ?? p.title)}</b><small>${esc(pathOf(p.url))} · ${esc(p.category)}${flags ? ' · ' + flags : ''}</small></span><span class="act">${p.error ? 'error' : p.http ?? '–'}</span></label>`;
    }).join('')}</div>`;
    box.querySelectorAll('[data-pg]').forEach((c) => c.addEventListener('change', () => {
      const ch = (c as HTMLInputElement).checked;
      itemsOf((c as HTMLElement).dataset.pg!).forEach((i) => { if (ch && i.shotType !== 'viewport') S.sel.add(i.id); else if (!ch) S.sel.delete(i.id); });
      renderResults();
    }));
  } else if (S.tab === 'shots') {
    box.innerHTML = `<div class="hint" style="margin:6px 0">Viewport screens are off by default (they repeat the top of the full page). Tick them to include.</div><div class="list" style="max-height:420px;overflow:auto">${pages.map((p) => {
      const its = itemsOf(p.url).sort((a, b) => a.stateSeq - b.stateSeq);
      if (!its.length) return '';
      return `<div class="item w" style="background:var(--bg2);grid-template-columns:minmax(0,1fr)"><span class="nm"><b>${esc(S.site?.nodes.get(p.url)?.name ?? p.title)}</b> <small>${esc(p.url)}</small></span></div>` + its.map((i) => `<label class="item w" style="grid-template-columns:22px 64px minmax(0,1fr) auto;padding-left:14px"><input type="checkbox" data-sh="${i.id}" ${S.sel.has(i.id) ? 'checked' : ''}/><span class="thumb"><img loading="lazy" src="${thumb(i.id)}" alt=""/></span><span class="nm" title="${esc(i.fileName)}">${esc(i.fileName)}<small>${esc(i.device)} · ${esc(i.shotType)} · ${fmt(i.width)} × ${fmt(i.height)} px${i.truncated ? ' · cut at limit' : ''}</small></span><span class="act">${esc(i.captureStatus)}</span></label>`).join('');
    }).join('')}</div>`;
    box.querySelectorAll('[data-sh]').forEach((c) => c.addEventListener('change', () => { const id = (c as HTMLElement).dataset.sh!; if ((c as HTMLInputElement).checked) S.sel.add(id); else S.sel.delete(id); renderResultsHead(); }));
  } else if (S.tab === 'inter') {
    const its = all.filter((i) => i.shotType === 'interaction').sort((a, b) => a.discoverySeq - b.discoverySeq || a.stateSeq - b.stateSeq);
    box.innerHTML = `<div class="list">${its.map((i) => `<label class="item w"><input type="checkbox" data-sh="${i.id}" ${S.sel.has(i.id) ? 'checked' : ''}/><span class="nm" title="${esc(i.url)}"><b>${esc(i.state)}</b><small>${esc(i.pageName)} · ${esc(pathOf(i.url))} · ${esc(i.elementType ?? i.stateKind)} · ${esc(i.device)} · ${esc(i.fileName)}</small></span><span class="act"></span></label>`).join('') || '<div class="hint" style="padding:8px">No interactions were detected.</div>'}</div>`
      + (S.notes.length ? `<div class="msg warn"><b>Not tested / failed (${S.notes.length}):</b><br>${S.notes.slice(0, 40).map((n) => `• ${esc(pathOf(n.url))} (${esc(n.device)}) “${esc(n.name)}” – ${esc(n.status)}: ${esc(n.reason)}`).join('<br>')}</div>` : '');
    box.querySelectorAll('[data-sh]').forEach((c) => c.addEventListener('change', () => { const id = (c as HTMLElement).dataset.sh!; if ((c as HTMLInputElement).checked) S.sel.add(id); else S.sel.delete(id); renderResultsHead(); }));
  } else if (S.tab === 'map' && S.site) {
    const m = S.site; const BADGE: Record<string, string> = { normal: '', orphan: ' [orphan]', broken: ' [broken]', redirect: ' [redirect]' };
    box.innerHTML = `<div class="list" style="max-height:300px;overflow:auto">${m.order.map((u) => { const n = m.nodes.get(u)!; return `<div class="item w" style="grid-template-columns:minmax(0,1fr) auto;padding-left:${8 + n.level * 14}px"><span class="nm" title="${esc(u)}"><b>${esc(n.name)}</b>${BADGE[n.status]}<small>${esc(pathOf(u))}</small></span><span class="act">${n.http ?? '–'}</span></div>`; }).join('')}</div>`
      + (m.orphans.length ? `<div class="msg warn"><b>Orphan pages (${m.orphans.length}):</b><br>${m.orphans.map((u) => esc(pathOf(u))).join('<br>')}</div>` : '')
      + (m.broken.length ? `<div class="msg err"><b>Broken internal links (${m.broken.length}):</b><br>${m.broken.map((b) => `${esc(pathOf(b.url))} (${b.http ?? 'error'}) ← ${b.from.map((f) => esc(pathOf(f))).join(', ') || 'sitemap only'}`).join('<br>')}</div>` : '')
      + `<div class="msg"><b>External links (${m.externals.length}) – recorded, never crawled:</b><br>${[...new Set(m.externals.map((e) => e.host))].slice(0, 20).map(esc).join('<br>')}</div>`;
  } else if (S.tab === 'inv' && S.inv) {
    const s = S.inv.summary;
    box.innerHTML = SUMMARY_LABELS.map((blk, bi) => `<div class="msg"><b>${SUMMARY_TITLES[bi]}</b><br>${blk.map(([l, k]) => `${l}: <b>${esc(String(s[k]))}</b>`).join(' · ')}</div>`).join('');
  } else box.innerHTML = '';
  ($('rAll')).hidden = ($('rNone')).hidden = !(S.tab === 'shots' || S.tab === 'pages' || S.tab === 'inter');
}
function renderResultsHead() { $('rSel').textContent = `${chosen().length} screen(s) selected`; ($('rNext') as HTMLButtonElement).disabled = chosen().length === 0; }

// ---------------------------------------------------------------- 4. generate MLR
const targetPage = (_i: WebItem) => 'Website Screens';
const rank = (i: WebItem) => (i.stateKind === 'cookie' ? 0 : i.stateKind === 'popup' && /shown on load/i.test(i.state) ? 1 : i.stateKind === 'default' ? 2 : i.stateKind === 'viewport' ? 3 : 4 + i.stateSeq);
function genItems(): WebGenItem[] {
  return chosen().map((i, k) => ({ id: i.id, n: k + 1, frameName: mlrFrameName(k + 1, i), device: i.device, seq: k + 1, width: i.width, height: i.height, url: i.url, state: i.state, stateKind: i.stateKind, pageName: i.pageName, group: groupOf(i), order: rank(i), targetPage: targetPage(i), fileName: i.fileName, shotType: i.shotType }));
}
function renderGenerate() {
  const list = chosen(); const st = shared.settings;
  const splits = list.filter((i) => sectionCount(i.width, i.height, st) > 1).length;
  const nPages = new Set(list.map((i) => i.url)).size;
  $('bSummary').textContent = list.length ? `${list.length} screenshot(s) from ${nPages} page(s). Each page becomes ONE MLR frame with its Desktop flow, Tablet flow and Mobile flow one below the other (and one PDF page).${splits ? ` ${splits} screenshot(s) are wider or taller than the section limit and will be split.` : ''}` : 'Nothing selected. Go back to Review and select screenshots.';
  $('bSettings').innerHTML = `JPG ${st.jpgQuality}% · ${st.strokeWidth}px ${esc(st.strokeColor)} outside stroke · ${st.padding}px padding · max section ${fmt(st.maxSectionWidth)} × ${fmt(st.maxSectionHeight ?? 12000)} px · ${st.sectionGap}px gap · ${esc(st.background)} background`;
  ($('bBtn') as HTMLButtonElement).disabled = S.running || list.length === 0;
}
function setProg(art: string, op: string, pct: number, done: number, fail: number) {
  const n = S.passes.length || 1; const k = Math.max(0, S.passes.indexOf(S.pass));
  const total = Math.round(((k + pct / 100) / n) * 100);
  $('bBar').style.width = total + '%'; $('bPct').textContent = total + '%'; $('bArt').textContent = art || '–'; $('bNow').textContent = `${S.pass === 'mlr' ? 'MLR frames' : 'Website screens'}: ${op}`;
  $('bDone').textContent = String(done); $('bFail2').textContent = String(fail);
  const tot = chosen().length; $('bCount').textContent = `${done + fail} of ${tot} items processed`; $('bRemain').textContent = String(Math.max(0, tot - done - fail));
}
export const isRunning = () => S.running;
export function generateNow() { startGenerate(); }
const recentW: { name: string; ok: boolean }[] = [];
function renderRecentW() { $('bRecent').innerHTML = recentW.length ? recentW.slice(0, 5).map((r) => `<div class="rr"><span title="${esc(r.name)}">${esc(r.name)}</span><span class="tag ${r.ok ? 'ok' : 'bad'}" style="flex:none">${r.ok ? 'Created' : 'Export failed'}</span></div>`).join('') : '<div class="hint" style="padding:10px 14px;margin:0">Nothing yet.</div>'; }
function startGenerate() {
  const errs = validateSettings(shared.settings);
  if (errs.length) return void ($('bErr').innerHTML = `<div class="msg err">${errs.map(esc).join('<br>')} Fix them in Settings.</div>`);
  if (!genItems().length || S.running) return;
  S.running = true; S.results.clear(); recentW.length = 0; renderRecentW();
  $('bErr').innerHTML = ''; $('bFail').innerHTML = '';
  ($('bBtn') as HTMLButtonElement).disabled = true; ($('backW') as HTMLButtonElement).disabled = true; $('bCancel').hidden = false;
  S.passes = ['mlr']; if (($('g_screens') as HTMLInputElement).checked) S.passes.push('screens');
  S.reports = 0;
  runPass(0);
}
function runPass(k: number) {
  S.pass = S.passes[k];
  setProg('', 'Starting…', 0, 0, 0);
  send({ type: 'web-generate', items: genItems(), settings: shared.settings, replaceExisting: true, profile: S.pass });
}
function endRun() { S.running = false; ($('backW') as HTMLButtonElement).disabled = false; $('bCancel').hidden = true; ($('bCancel') as HTMLButtonElement).disabled = false; renderGenerate(); showNav(); }
function finishAll() {
  endRun();
  $('bBar').style.width = '100%'; $('bPct').textContent = '100%'; $('bNow').textContent = 'Finished.';
  go(5);
}
export function onMessage(m: ToUi) {
  switch (m.type) {
    case 'web-progress': setProg(m.artboard, m.operation, m.percent, m.completed, m.failed); return;
    case 'web-row': {
      S.results.set(S.pass + m.row.id, m.row);
      recentW.unshift({ name: m.row.name, ok: m.row.status === 'done' }); renderRecentW();
      const bad = [...S.results.values()].filter((r) => r.status === 'failed');
      $('bFail').innerHTML = bad.length ? `<div class="msg err"><b>${bad.length} screenshot(s) failed and were NOT included:</b><br>${bad.map((r) => `• ${esc(r.name)} – ${esc(r.error ?? 'unknown error')}`).join('<br>')}</div>` : '';
      return;
    }
    case 'web-finished': {
      $('bDone').textContent = String(m.completed); $('bFail2').textContent = String(m.failed);
      if (m.cancelled) { $('bNow').textContent = `Cancelled. ${m.completed} frame(s) kept.`; endRun(); return; }
      const k = S.passes.indexOf(S.pass);
      if (k + 1 < S.passes.length) return runPass(k + 1);
      if (($('g_reports') as HTMLInputElement).checked && S.layout && S.inv) {
        $('bNow').textContent = 'Creating Sitemap Audit and Page Inventory…'; S.reports = 2;
        send({ type: 'web-sitemap', layout: S.layout, host: S.host });
        send({ type: 'web-inventory', inventory: S.inv, host: S.host });
        return;
      }
      finishAll();
      return;
    }
    case 'web-output':
      if (!m.ok) $('bFail').innerHTML += `<div class="msg err">${esc(m.message)}</div>`;
      if (--S.reports <= 0) finishAll();
      return;
    case 'web-error':
      $('bErr').innerHTML = `<div class="msg err">${esc(m.message)}</div>`;
      $('bNow').textContent = 'Stopped.';
      endRun();
      return;
  }
}

// ---------------------------------------------------------------- 5. output + exports
export function orderedRecords(): PageRecord[] {
  const metas = [...committed.keys()].map((id) => committedMeta.get(id)!).filter(Boolean);
  return orderItems(metas, S.order).map((m) => committed.get(m.id)!);
}
const figmaRecords = () => sortDesktopFirst(hooks.getFigmaPages(), (r) => ({ device: r.device, seq: r.seq }));
function renderOutput() {
  const nf = hooks.getFigmaPages().length;
  ($('pdfOrder') as HTMLSelectElement).value = S.order;
  ($('pdfFigma') as HTMLInputElement).disabled = nf === 0;
  $('pdfFigmaTxt').textContent = nf ? `Also append the ${nf} Figma MLR page(s) generated in this session` : 'No Figma MLR pages generated in this session to combine';
  $('pdfCount').textContent = `${committed.size} website MLR page(s) – one PDF page per website page (desktop, tablet and mobile flows).`;
  ($('xComb') as HTMLButtonElement).disabled = nf === 0 || committed.size === 0;
  ($('xInvCsv') as HTMLButtonElement).disabled = ($('xInvPdf') as HTMLButtonElement).disabled = !S.inv;
  ($('xMapPdf') as HTMLButtonElement).disabled = !S.layout; ($('xMig') as HTMLButtonElement).disabled = !S.site;
}
function download(data: Uint8Array | string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  $('exStatus').innerHTML = `<div class="msg ok"><b>${esc(name)}</b> exported.</div>`;
  send({ type: 'notify', message: `Exported ${name}` });
}
const stamp = () => websitePdfName().replace(/^Website_MLR_Submission_/, '').replace(/\.pdf$/, '');
export async function exportPdf(combined: boolean) {
  if (S.exporting) return;
  S.exporting = true; $('exStatus').innerHTML = ''; $('exBar').style.width = '0%';
  try {
    const web = orderedRecords();
    const fig = combined ? figmaRecords() : [];
    const recs = [...web, ...fig];
    const bytes = await buildPdf(recs, shared.settings, (d, t, n) => { $('exBar').style.width = Math.round((d / t) * 100) + '%'; $('exStatus').innerHTML = `<div class="hint">Building page ${Math.min(d + 1, t)} of ${t}${n ? ' – ' + esc(n) : ''}</div>`; });
    $('exBar').style.width = '100%';
    download(bytes, combined ? websitePdfName().replace('Website_', 'Combined_') : websitePdfName(), 'application/pdf');
  } catch (e) {
    $('exStatus').innerHTML = `<div class="msg err"><b>PDF export failed.</b> ${esc(e instanceof Error ? e.message : String(e))}</div>`;
  } finally { S.exporting = false; }
}
async function safe(fn: () => Promise<void> | void) { try { await fn(); } catch (e) { $('exStatus').innerHTML = `<div class="msg err">${esc(e instanceof Error ? e.message : String(e))}</div>`; } }

/** a website-page MLR record is ordered like the page's desktop default screenshot */
function flowMeta(url: string, id: string): WebItem | undefined {
  const list = [...S.items.values()].filter((i) => i.url === url);
  const m = list.find((i) => i.device === 'desktop' && i.stateKind === 'default') ?? list[0];
  return m ? { ...m, id, device: 'desktop', stateSeq: 0 } : undefined;
}

// ---------------------------------------------------------------- ops from the main thread
export async function handleWebOp(op: WebOp): Promise<unknown> {
  switch (op.op) {
    case 'beginWeb':
      building.set(op.itemId, { artboardId: op.itemId, name: op.name, device: op.device, seq: op.seq, layout: op.layout, jpg: op.layout.sections.map(() => []) });
      return null;
    case 'loadWebSource': {
      const png = shots.get(op.itemId);
      if (!png) throw new Error('This screenshot is no longer available. Run the scan again.');
      await loadChunked(op.sourceId, png);
      return null;
    }
    case 'commitWeb': {
      const r = building.get(op.itemId);
      const it = S.items.get(op.itemId) ?? (op.itemId.startsWith('flow:') ? flowMeta(op.itemId.slice(5), op.itemId) : undefined);
      if (!r || !it) throw new Error('Nothing to commit for this screenshot.');
      building.delete(op.itemId);
      if (S.pass === 'mlr') { committed.set(op.itemId, r); committedMeta.set(op.itemId, { ...it }); } // the "screens" pass only creates Figma frames
      return null;
    }
    case 'discardWeb':
      building.delete(op.itemId);
      return null;
  }
}

// ---------------------------------------------------------------- init
export function init(h: Hooks) {
  hooks = h;
  $('pkgFile').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void importPackage(f); (e.target as HTMLInputElement).value = ''; });
  document.querySelectorAll('#rTabs button').forEach((b) => b.addEventListener('click', () => { S.tab = (b as HTMLElement).dataset.t as typeof S.tab; renderResults(); }));
  $('rAll').addEventListener('click', () => {
    const ids = S.tab === 'inter' ? [...S.items.values()].filter((i) => i.shotType === 'interaction') : [...S.items.values()].filter((i) => S.tab === 'shots' || i.shotType !== 'viewport');
    ids.forEach((i) => S.sel.add(i.id)); renderResults();
  });
  $('rNone').addEventListener('click', () => { [...S.items.values()].forEach((i) => { if (S.tab !== 'inter' || i.shotType === 'interaction') S.sel.delete(i.id); }); renderResults(); });
  $('rNext').addEventListener('click', () => hooks.openSettings());
  $('bBtn').addEventListener('click', startGenerate);
  $('bCancel').addEventListener('click', () => { ($('bCancel') as HTMLButtonElement).disabled = true; $('bNow').textContent = 'Cancelling after the current step…'; send({ type: 'cancel' }); });
  $('pdfOrder').addEventListener('change', (e) => { S.order = (e.target as HTMLSelectElement).value as PdfOrder; });
  $('xComb').addEventListener('click', () => void exportPdf(true));
  $('xInvCsv').addEventListener('click', () => void safe(() => { if (S.inv) download(inventoryCsv(S.inv), `Page_Inventory_${stamp()}.csv`, 'text/csv'); }));
  $('xInvPdf').addEventListener('click', () => void safe(async () => { if (S.inv) download(await inventoryPdf(S.inv, S.host), `Page_Inventory_${stamp()}.pdf`, 'application/pdf'); }));
  $('xMapPdf').addEventListener('click', () => void safe(async () => { if (S.layout) download(await sitemapPdf(S.layout, S.host), `Sitemap_Audit_${stamp()}.pdf`, 'application/pdf'); }));
  $('xMig').addEventListener('click', () => void safe(() => { if (S.site && S.inv) download(JSON.stringify(buildMigrationPackage(S.site, S.inv, [...S.items.values()]), null, 2), `Migration_Data_${stamp()}.json`, 'application/json'); }));
  $('oAgain').addEventListener('click', () => { go(1); });
  void countTiles; void buildLayout; void ({} as ShotChunk);
}
