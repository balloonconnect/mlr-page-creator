import { DEFAULT_SETTINGS, Settings, buildLayout, sectionCount, pdfFileName, pdfPageGeometry, validateSettings } from '../shared/geometry';
import type { ArtboardInfo, DeviceType, PageSummary, ResultRow, ScanResult, ToMain, ToUi, UiOp } from '../shared/messages';
import { encodeTile, loadSource, releaseAllSources, releaseSource } from './imageEngine';
import { sortDesktopFirst } from '../shared/ordering';
import { PageRecord, buildPdf } from './pdfGenerator';

import { $, esc, fmt, send, shared } from './common';
import * as web from './web';

// ---------------- state ----------------
const state = {
  get settings(): Settings { return shared.settings; },
  set settings(v: Settings) { shared.settings = v; },
  scan: null as ScanResult | null,
  pages: [] as PageSummary[],
  pageId: 'all' as string,
  selected: new Set<string>(),
  deviceOverride: {} as Record<string, DeviceType>,
  filter: 'all' as 'all' | 'desktop' | 'tablet' | 'mobile' | 'oversized',
  running: false,
  results: new Map<string, ResultRow>(),
  step: 1,
  exporting: false,
  lastPdf: null as { url: string; name: string } | null,
  q: '',
  thumbs: new Map<string, string>(),
  recent: [] as { name: string; ok: boolean }[],
  total: 0,
};
const building = new Map<string, PageRecord>();
const committed = new Map<string, PageRecord>();

const deviceOf = (a: ArtboardInfo): DeviceType => state.deviceOverride[a.id] ?? a.device;

// ---------------- navigation ----------------
const STEPS = ['Scan', 'Review', 'Settings', 'Generate', 'PDF'];
const SECTION = [1, 2, 3, 4, 6]; // Figma pages: step -> section id (the old Preview/Output screen is no longer a step)
const WEB_SECTION = ['s1', 'w3', 's3', 'w4', 's6']; // website .zip: step -> section element id
let source: 'figma' | 'web' = 'figma';
let curStep = 1;
function stepEnabled(sec: number): boolean {
  if (sec === 1 || sec === 3) return true;
  if (sec === 2 || sec === 4) return !!state.scan;
  if (sec === 5 || sec === 6) return committed.size > 0;
  return false;
}
const enabledStep = (n: number) => (source === 'web' ? web.enabledStep(n) : stepEnabled(SECTION[n - 1]));
function renderNav() {
  // progress indicator only: moving between steps is done with the action buttons at the bottom
  $('nav').innerHTML = STEPS.map((n, k) => {
    const on = k + 1 === curStep, done = k + 1 < curStep && enabledStep(k + 1);
    return `<div role="listitem" class="st ${on ? 'active' : done ? 'done' : 'todo'}" ${on ? 'aria-current="step"' : ''}><b>${done ? '✓' : k + 1}</b>${n}</div>`;
  }).join('');
}
/** one shared flow for both sources; only Scan, Review, Generate and PDF show source-specific content */
let lastMain = 1; // the step under the Settings sheet
let sheetForward = false; // true: "Done" continues to Generate; false: "Done" returns to the step underneath
function goStep(n: number) {
  if (n === 3 && curStep !== 3) lastMain = curStep;
  curStep = n;
  if (n !== 3) $('main').scrollTop = 0;
  const secs = source === 'web' ? WEB_SECTION : SECTION.map((k) => 's' + k);
  const sec = secs[n - 1];
  const under = n === 3 ? secs[lastMain - 1] : '';
  document.querySelectorAll('#main > section').forEach((x) => ((x as HTMLElement).hidden = x.id !== sec && x.id !== under));
  $('scrim').hidden = n !== 3; $('toast').hidden = true; $('exMenu').hidden = true;
  if (n === 3) fillSettings();
  $('srcFigma').hidden = source !== 'figma'; $('srcWeb').hidden = source !== 'web';
  $('scanBtn').hidden = source !== 'figma'; $('pickZip').hidden = source !== 'web';
  ($('set_frameOrder').closest('.field') as HTMLElement).hidden = source === 'web';
  document.querySelectorAll<HTMLInputElement>('input[name=src]').forEach((r) => (r.checked = r.value === source));
  document.querySelectorAll('.srccard').forEach((c) => c.classList.toggle('on', (c.querySelector('input') as HTMLInputElement).value === source));
  $('webExtras').hidden = source !== 'web'; $('oAgain').hidden = source !== 'web'; $('moreBtn').hidden = source !== 'web';
  $('pdfHint').textContent = source === 'web' ? 'Order: desktop, tablet, then mobile.' : 'Order: desktop first, then mobile.';
  if (source === 'web') { web.renderStep(n); if (n === 5) { renderPreview(); renderExport(); } }
  else { if (n === 2) renderList(); if (n === 4) renderGenSummary(); if (n === 5) { renderPreview(); renderExport(); } }
  scanButtons();
  renderNav();
}
function openSettings(forward: boolean) { sheetForward = forward; goStep(3); }
/** old calls pass a Figma section id */
function go(sectionId: number) { goStep(Math.max(1, SECTION.indexOf(sectionId) + 1)); }

// ---------------- 1. scan ----------------
let autoScan = false;
function startScan(auto: boolean) {
  autoScan = auto;
  $('scanErr').innerHTML = '';
  $('scanStatus').textContent = auto ? 'Reading your Figma file…' : 'Scanning…';
  ($('scanBtn') as HTMLButtonElement).disabled = true;
  send({ type: 'scan', settings: state.settings, pageId: state.pageId });
}
function scanButtons() {
  const done = !!state.scan;
  $('scanBtn').textContent = done ? 'Review selection →' : 'Scan File';
  $('rescanBtn').hidden = !done || source !== 'figma';
}
$('scanBtn').addEventListener('click', () => (state.scan ? go(2) : startScan(false)));
$('rescanBtn').addEventListener('click', () => startScan(true));

function renderPageSelect() {
  const sel = $('pageSelect') as HTMLSelectElement;
  const label = (p: PageSummary) => `${p.name}${p.frames === null ? '' : ' · ' + p.frames + ' frame' + (p.frames === 1 ? '' : 's')}`;
  sel.innerHTML =
    `<option value="all">All pages (${state.pages.length})</option>` +
    state.pages.map((p) => `<option value="${esc(p.id)}">${esc(label(p))}</option>`).join('');
  // keep the choice if the page still exists, otherwise fall back to all pages
  state.pageId = state.pages.some((p) => p.id === state.pageId) ? state.pageId : 'all';
  sel.value = state.pageId;
}
$('pageSelect').addEventListener('change', (e) => {
  state.pageId = (e.target as HTMLSelectElement).value;
  state.scan = null; state.selected = new Set(); state.deviceOverride = {};
  scanButtons(); renderNav();
  startScan(true); // read the chosen page(s) straight away – the counts below fill in without pressing Scan
});

function renderScanStats() {
  const s = state.scan;
  if (!s) return;
  const n = (d: DeviceType) => s.artboards.filter((a) => deviceOf(a) === d).length;
  $('stPages').textContent = String(s.pageCount);
  $('stArt').textContent = String(s.artboards.length);
  $('stDesk').textContent = String(n('desktop'));
  $('stTab').textContent = String(n('tablet'));
  $('stMob').textContent = String(n('mobile'));
}

// ---------------- 2. review ----------------
const needsReview = (a: ArtboardInfo) => sectionCount(a.width, a.height, state.settings) > 1;
const matches = (a: ArtboardInfo, f: typeof state.filter) => f === 'all' || (f === 'oversized' ? needsReview(a) : deviceOf(a) === f);
function visibleArtboards(): ArtboardInfo[] {
  if (!state.scan) return [];
  const q = state.q.trim().toLowerCase();
  return state.scan.artboards.filter((a) => matches(a, state.filter) && (!q || (a.name + ' ' + a.pageName).toLowerCase().includes(q)));
}
function renderFilters() {
  const all = state.scan?.artboards ?? [];
  const defs: [typeof state.filter, string][] = [['all', 'All'], ['desktop', 'Desktop'], ['tablet', 'Tablet'], ['mobile', 'Mobile'], ['oversized', 'Oversized']];
  $('filters').innerHTML = defs.map(([k, l]) => `<button role="tab" aria-selected="${state.filter === k}" class="${state.filter === k ? 'on' : ''}" data-f="${k}">${l}<span class="pill">${all.filter((a) => matches(a, k)).length}</span></button>`).join('');
  $('filters').querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      state.filter = (b as HTMLElement).dataset.f as typeof state.filter;
      renderList();
    }),
  );
}
function artboardCard(a: ArtboardInfo): string {
  const dev = deviceOf(a), review = needsReview(a), on = state.selected.has(a.id);
  let mw = a.width, mh = a.height;
  try { const L = buildLayout(a.width, a.height, state.settings); mw = L.mlrWidth; mh = L.mlrHeight; } catch { /* invalid settings are reported on the Settings sheet */ }
  const t = state.thumbs.get(a.id);
  const label = review ? (on ? 'Split kept' : 'Keep split') : on ? 'Included' : 'Include';
  return `<div class="acard ${review ? 'review' : ''} ${on ? '' : 'off'}" data-card="${a.id}">
    <label style="grid-row:1/span 2"><input type="checkbox" data-id="${a.id}" ${on ? 'checked' : ''} aria-label="Include ${esc(a.name)}"/></label>
    <div class="thumb ${t ? '' : 'empty'}" data-th="${a.id}" style="grid-row:1/span 2">${t ? `<img src="${t}" alt="Preview of ${esc(a.name)}"/>` : ''}</div>
    <div class="meta"><b title="${esc(a.name)}">${esc(a.name)}</b><small>${esc(a.pageName)} · seq ${a.seq + 1}</small></div>
    <div class="badges"><span class="tag dev" data-dev="${a.id}" title="Click to switch Desktop / Tablet / Mobile">${dev === 'desktop' ? 'Desktop' : dev === 'tablet' ? 'Tablet' : 'Mobile'}</span>${review ? `<span class="tag split">Split ×${sectionCount(a.width, a.height, state.settings)}</span>` : ''}</div>
    <div class="sizes"><span>${fmt(a.width)} × ${fmt(a.height)}</span><i>→</i><b>${fmt(mw)} × ${fmt(mh)} px</b></div>
    <div class="btns"><button class="btn small" data-act="ignore" ${on ? '' : 'disabled'}>Ignore</button><button class="btn small" data-act="locate">Locate</button><button class="btn small ${on ? 'on' : 'primary'}" data-act="include" aria-pressed="${on}">${label}</button></div></div>`;
}
function renderList() {
  renderFilters();
  const all = state.scan?.artboards ?? [];
  const items = visibleArtboards();
  const review = all.filter(needsReview).length, safe = all.length - review;
  $('ready').innerHTML = `<div class="ring ${review ? 'warn' : ''}">${safe}/${all.length}</div><div class="rt"><b>Ready to generate</b><span>${safe} safe · ${review} needs review</span></div><button class="btn small" id="selAll">Select all</button>`;
  $('selAll').addEventListener('click', () => { items.forEach((a) => state.selected.add(a.id)); renderList(); });
  const rv = items.filter(needsReview), ok = items.filter((a) => !needsReview(a));
  $('list').innerHTML =
    (rv.length ? `<div class="grp">Needs review · ${rv.length}</div>${rv.map(artboardCard).join('')}` : '') +
    (ok.length ? `<div class="grp">Ready · ${ok.length}</div>${ok.map(artboardCard).join('')}` : '') ||
    '<div class="hint" style="padding:12px 0">Nothing matches this search or filter.</div>';
  updateCount();
}
$('list').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  const card = t.closest('[data-card]') as HTMLElement | null;
  if (!card || !state.scan) return;
  const id = card.dataset.card!;
  const a = state.scan.artboards.find((x) => x.id === id);
  if (!a) return;
  const dev = t.closest('[data-dev]');
  if (dev) {
    state.deviceOverride[id] = deviceOf(a) === 'desktop' ? 'tablet' : deviceOf(a) === 'tablet' ? 'mobile' : 'desktop';
    renderScanStats(); renderList(); return;
  }
  const act = (t.closest('[data-act]') as HTMLElement | null)?.dataset.act;
  if (act === 'locate') return send({ type: 'locate', id });
  if (act === 'ignore') { state.selected.delete(id); renderList(); }
  if (act === 'include') { state.selected.add(id); renderList(); }
});
$('list').addEventListener('change', (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.type !== 'checkbox' || !el.dataset.id) return;
  el.checked ? state.selected.add(el.dataset.id) : state.selected.delete(el.dataset.id);
  renderList();
});
$('q').addEventListener('input', (e) => { state.q = (e.target as HTMLInputElement).value; renderList(); });
function updateCount() {
  const sel = (state.scan?.artboards ?? []).filter((a) => state.selected.has(a.id));
  const splits = sel.filter(needsReview).length;
  $('selCount').textContent = `${sel.length} selected`;
  $('selSub').textContent = splits ? `${splits} will split` : '';
  ($('toSettings') as HTMLButtonElement).disabled = sel.length === 0;
}
$('selNone').addEventListener('click', () => {
  visibleArtboards().forEach((a) => state.selected.delete(a.id));
  renderList();
});
$('toSettings').addEventListener('click', () => { if (state.selected.size) openSettings(true); });
$('setClose').addEventListener('click', () => goStep(lastMain));
document.querySelectorAll<HTMLElement>('[data-back]').forEach((b) => b.addEventListener('click', () => { if (state.running || web.isRunning()) return; goStep(Number(b.dataset.back)); }));
$('scrim').addEventListener('click', () => goStep(lastMain));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && curStep === 3) goStep(lastMain); });

// ---------------- 3. settings ----------------
const NUM_KEYS = ['jpgQuality', 'strokeWidth', 'padding', 'maxSectionWidth', 'maxSectionHeight', 'sectionGap'] as const;
const STR_KEYS = ['strokeColor', 'background', 'splitDirection', 'frameOrder'] as const;
function fillSettings() {
  const s = state.settings;
  NUM_KEYS.forEach((k) => (($('set_' + k) as HTMLInputElement).value = String(s[k])));
  STR_KEYS.forEach((k) => (($('set_' + k) as HTMLInputElement).value = String(s[k])));
  $('setErr').innerHTML = '';
}
function readSettings() {
  const next = { ...state.settings } as Record<string, unknown>;
  NUM_KEYS.forEach((k) => (next[k] = Number(($('set_' + k) as HTMLInputElement).value)));
  STR_KEYS.forEach((k) => (next[k] = ($('set_' + k) as HTMLInputElement).value));
  state.settings = next as unknown as Settings;
  const errs = validateSettings(state.settings);
  $('setErr').innerHTML = errs.length ? `<div class="msg err">${errs.map(esc).join('<br>')}</div>` : '';
}
[...NUM_KEYS, ...STR_KEYS].forEach((k) => $('set_' + k).addEventListener('input', readSettings));
$('restore').addEventListener('click', () => {
  state.settings = { ...DEFAULT_SETTINGS };
  fillSettings();
});
[...NUM_KEYS, ...STR_KEYS].forEach((k) => $('set_' + k).addEventListener('change', () => { if (curStep === 3 && lastMain === 2 && source === 'figma') renderList(); }));

$('settingsNext').addEventListener('click', () => {
  readSettings();
  if (validateSettings(state.settings).length) return; // errors are already shown above
  if (!sheetForward) return goStep(lastMain);
  goStep(4);
  if (source === 'web') web.generateNow(); else startGenerate(false); // "Done" on the sheet starts the build
});

// ---------------- 4. generate ----------------
function selectedIds(): string[] {
  // keep original document sequence
  return (state.scan?.artboards ?? []).filter((a) => state.selected.has(a.id)).map((a) => a.id);
}
function renderGenSummary() {
  const ids = selectedIds();
  const arts = state.scan?.artboards.filter((a) => ids.includes(a.id)) ?? [];
  const splits = arts.filter((a) => sectionCount(a.width, a.height, state.settings) > 1).length;
  $('genSummary').textContent = ids.length
    ? `${ids.length} artboard(s) selected (${splits} need splitting). Each becomes one MLR frame and one PDF page. Order: desktop first, then mobile.`
    : 'No artboards selected. Go to “Select” and pick at least one.';
  ($('genBtn') as HTMLButtonElement).disabled = state.running || ids.length === 0;
}
function startGenerate(replaceExisting: boolean) {
  const errs = validateSettings(state.settings);
  if (errs.length) {
    $('genErr').innerHTML = `<div class="msg err">${errs.map(esc).join('<br>')} Fix them in Settings.</div>`;
    return;
  }
  const ids = selectedIds();
  if (!ids.length) {
    $('genErr').innerHTML = '<div class="msg err">No artboards selected. Select at least one artboard first.</div>';
    return;
  }
  if (state.running) return; // prevent duplicate processing
  state.running = true;
  $('genErr').innerHTML = '';
  $('failList').innerHTML = '';
  $('dupBox').hidden = true;
  ids.forEach((id) => {
    state.results.delete(id);
  });
  ($('genBtn') as HTMLButtonElement).disabled = true; ($('backGen') as HTMLButtonElement).disabled = true;
  $('cancelBtn').hidden = false;
  state.recent = []; state.total = ids.length; renderRecent('recent');
  setGenProgress('', 'Starting…', 0, 0, 0);
  const arts = (state.scan?.artboards ?? []).filter((a) => ids.includes(a.id));
  const devices: Record<string, DeviceType> = {};
  const seqs: Record<string, number> = {};
  arts.forEach((a) => {
    devices[a.id] = deviceOf(a);
    seqs[a.id] = a.seq;
  });
  send({ type: 'generate', ids, devices, seqs, settings: state.settings, replaceExisting });
}
$('genBtn').addEventListener('click', () => startGenerate(false));
$('dupReplace').addEventListener('click', () => startGenerate(true));
$('dupKeep').addEventListener('click', () => {
  $('dupBox').hidden = true;
  $('genNow').textContent = 'Cancelled – existing MLR frames were kept.';
});
$('cancelBtn').addEventListener('click', () => {
  ($('cancelBtn') as HTMLButtonElement).disabled = true;
  $('genNow').textContent = 'Cancelling after the current step…';
  send({ type: 'cancel' });
});
function renderRecent(boxId: string) {
  $(boxId).innerHTML = state.recent.length
    ? state.recent.slice(0, 5).map((r) => `<div class="rr"><span title="${esc(r.name)}">${esc(r.name)}</span><span class="tag ${r.ok ? 'ok' : 'bad'}" style="flex:none">${r.ok ? 'Created' : 'Export failed'}</span></div>`).join('')
    : '<div class="hint" style="padding:10px 14px;margin:0">Nothing yet.</div>';
}
function setGenProgress(art: string, op: string, pct: number, done: number, fail: number) {
  $('gCount').textContent = `${done + fail} of ${state.total} items processed`;
  $('gRemain').textContent = String(Math.max(0, state.total - done - fail));
  $('genBar').style.width = pct + '%';
  $('gPct').textContent = pct + '%';
  $('gArt').textContent = art || '–';
  $('gArt').title = art;
  $('genNow').textContent = op;
  $('gDone').textContent = String(done);
  $('gFail').textContent = String(fail);
}
function endRun() {
  state.running = false; ($('backGen') as HTMLButtonElement).disabled = false;
  $('cancelBtn').hidden = true;
  ($('cancelBtn') as HTMLButtonElement).disabled = false;
  renderGenSummary();
  renderNav();
}
function renderFailures() {
  const bad = [...state.results.values()].filter((r) => r.status === 'failed');
  $('failList').innerHTML = bad.length
    ? `<div class="msg err"><b>${bad.length} artboard(s) failed and were NOT included:</b><br>${bad.map((r) => `• ${esc(r.name)} – ${esc(r.error ?? 'unknown error')}`).join('<br>')}</div>`
    : '';
}

// ---------------- 5. preview ----------------
/** PDF / preview order: all desktop bleed pages first, then mobile; original sequence inside each group. */
function sorted(): PageRecord[] {
  return sortDesktopFirst([...committed.values()], (r) => ({ device: r.device, seq: r.seq }));
}
function renderPreview() {
  const recs = source === 'web' ? web.orderedRecords() : sorted();
  const rows = recs.map((r) => {
    const L = r.layout;
    const a = state.scan?.artboards.find((x) => x.id === r.artboardId);
    const dev = r.device;
    const secs = L.sections
      .map((s) => `<rect x="${s.pageX}" y="${s.pageY}" width="${s.width}" height="${s.height}" fill="#cfd8e3" stroke="#000" stroke-width="${Math.max(L.mlrWidth / 150, 2)}"/>`)
      .join('');
    const g = pdfPageGeometry(L.mlrWidth, L.mlrHeight);
    return `<div class="card"><svg viewBox="0 0 ${L.mlrWidth} ${L.mlrHeight}" preserveAspectRatio="xMidYMid meet"><rect width="${L.mlrWidth}" height="${L.mlrHeight}" fill="#fff"/>${secs}</svg>
      <dl><div class="ttl">${esc(r.name)}</div>
      <dt>Device</dt><dd>${dev === 'desktop' ? 'Desktop' : dev === 'tablet' ? 'Tablet' : 'Mobile'}</dd>
      <dt>Original</dt><dd>${fmt(L.originalWidth)} × ${fmt(L.originalHeight)} px</dd>
      <dt>Final MLR</dt><dd><b>${fmt(L.mlrWidth)} × ${fmt(L.mlrHeight)} px</b></dd>
      <dt>Sections</dt><dd>${L.sections.length} ${L.sections.length > 1 ? '(' + L.sections.map((s) => fmt(s.width)).join(' + ') + ')' : ''}</dd>
      <dt>Padding</dt><dd>${L.padding} px</dd><dt>Gap</dt><dd>${L.gaps ? L.gap + ' px × ' + L.gaps : '–'}</dd><dt>Stroke</dt><dd>${L.strokeWidth} px</dd></dl>
      ${g.exceedsViewerLimit ? `<div class="msg warn" style="grid-column:1/-1;margin:0">PDF page is larger than 14,400 pt, so it is written with PDF UserUnit = ${g.userUnit}. Physical size and pixels are unchanged; use Acrobat or a viewer that supports UserUnit.</div>` : ''}</div>`;
  });
  $('previewList').innerHTML = rows.join('') || '<div class="hint">Nothing generated yet.</div>';
}


// ---------------- 6. export ----------------
let toastTimer = 0;
function showToast(msg: string) {
  const t = $('toast'); t.textContent = '✓ ' + msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (t.hidden = true), 4500);
}
function renderOutCards() {
  const st = state.settings;
  const cards = source === 'web'
    ? [['mlr', 'Website MLR Submission', `${web.orderedRecords().length} bleed frames · JPG ${st.jpgQuality}% · ${st.padding} px padding · ${st.strokeWidth} px stroke`], ['screens', 'Website Screens', 'All devices, popups & interactions'], ['map', 'Sitemap Audit & Page Inventory', 'Pages, links and orphan checks']]
    : [['mlr', 'MLR Submission', `${committed.size} bleed frames · JPG ${st.jpgQuality}% · ${st.padding} px padding · ${st.strokeWidth} px stroke`]];
  $('outCards').innerHTML = cards.map(([k, t, sub]) => `<button class="ocard" data-open="${k}"><span class="t"><b>${esc(t)}</b><small>${esc(sub)}</small></span><span class="tag ok">READY</span><span aria-hidden="true">↗</span></button>`).join('');
  $('doneTitle').textContent = 'Your review pages are ready.';
}
$('outCards').addEventListener('click', (e) => {
  const k = ((e.target as HTMLElement).closest('[data-open]') as HTMLElement | null)?.dataset.open;
  if (k === 'screens') send({ type: 'web-open', page: 'Website Screens' });
  else if (k === 'map') send({ type: 'web-open', page: 'Sitemap Audit & Page Inventory' });
  else if (k === 'mlr') send(source === 'web' ? { type: 'web-open-output' } : { type: 'open-output' });
});
$('moreBtn').addEventListener('click', (e) => { e.stopPropagation(); const m = $('exMenu'); m.hidden = !m.hidden; $('moreBtn').setAttribute('aria-expanded', String(!m.hidden)); });
$('exMenu').addEventListener('click', () => { $('exMenu').hidden = true; });
document.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('#exMenu,#moreBtn')) $('exMenu').hidden = true; });
function renderExport() {
  renderOutCards();
  const total = source === 'web' ? web.orderedRecords().length : committed.size;
  $('exPages').textContent = String(total);
  $('exArt').textContent = String(total);
  ($('exportBtn') as HTMLButtonElement).disabled = state.exporting || total === 0;
  const bad = [...state.results.values()].filter((r) => r.status === 'failed').length;
  if (bad && !state.lastPdf)
    $('exStatus').innerHTML = `<div class="msg warn">${bad} artboard(s) failed earlier and will be missing from the PDF.</div>`;
}
$('exportBtn').addEventListener('click', async () => {
  if (source === 'web') return void web.exportPdf(false);
  if (state.exporting) return;
  state.exporting = true;
  ($('exportBtn') as HTMLButtonElement).disabled = true;
  $('exStatus').innerHTML = '';
  $('exBar').style.width = '0%';
  try {
    const recs = sorted();
    const bytes = await buildPdf(recs, state.settings, (done, total, name) => {
      $('exBar').style.width = Math.round((done / total) * 100) + '%';
      $('exStatus').innerHTML = `<div class="hint">Building page ${Math.min(done + 1, total)} of ${total}${name ? ' – ' + esc(name) : ''}</div>`;
    });
    const name = pdfFileName();
    if (state.lastPdf) URL.revokeObjectURL(state.lastPdf.url);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
    state.lastPdf = { url, name };
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    $('exBar').style.width = '100%';
    $('exStatus').innerHTML = `<div class="msg ok"><b>Success.</b> ${recs.length} page(s), ${(bytes.length / 1048576).toFixed(1)} MB – <b>${esc(name)}</b>.<br>
      <a href="${url}" download="${esc(name)}">Download again</a></div>`;
    send({ type: 'notify', message: `Exported ${name}` });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    $('exStatus').innerHTML = `<div class="msg err"><b>PDF export failed.</b> ${esc(m)}${/memory|allocation/i.test(m) ? '<br>Try exporting fewer artboards at a time.' : ''}</div>`;
  } finally {
    state.exporting = false;
    renderExport();
  }
});

// ---------------- messages from the plugin main thread ----------------
async function handleOp(op: UiOp): Promise<unknown> {
  if (web.isWebOp(op)) return web.handleWebOp(op);
  switch (op.op) {
    case 'beginArtboard':
      committed.delete(op.artboardId);
      building.set(op.artboardId, { artboardId: op.artboardId, name: op.name, device: op.device, seq: op.seq, layout: op.layout, jpg: op.layout.sections.map(() => []) });
      return null;
    case 'discardArtboard':
      building.delete(op.artboardId);
      return null;
    case 'commitArtboard': {
      const r = building.get(op.artboardId);
      if (!r) throw new Error('Nothing to commit for this artboard.');
      building.delete(op.artboardId);
      committed.set(op.artboardId, r);
      return null;
    }
    case 'loadSource':
      await loadSource(op.sourceId, op.png);
      return null;
    case 'releaseSource':
      releaseSource(op.sourceId);
      return null;
    case 'encodeTile': {
      const rec = building.get(op.artboardId) ?? web.building.get(op.artboardId);
      if (!rec) throw new Error('Internal error: artboard is not being built.');
      const jpg = await encodeTile(op.sourceId, op.srcX, op.srcY, op.width, op.height, op.quality, op.background);
      rec.jpg[op.section][op.tile] = jpg;
      return { jpg };
    }
  }
}

window.onmessage = async (ev: MessageEvent) => {
  const m = ev.data?.pluginMessage as ToUi | undefined;
  if (!m) return;
  switch (m.type) {
    case 'rpc':
      try {
        const data = await handleOp(m.op);
        send({ type: 'rpc-result', reqId: m.reqId, ok: true, data });
      } catch (e) {
        send({ type: 'rpc-result', reqId: m.reqId, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      return;
    case 'pages':
      state.pages = m.pages;
      renderPageSelect();
      if (!state.scan && !autoScan) startScan(true); // auto-read when the plugin opens
      return;
    case 'thumb': {
      if (!m.png) return;
      const old = state.thumbs.get(m.id); if (old) URL.revokeObjectURL(old);
      const url = URL.createObjectURL(new Blob([m.png as BlobPart], { type: 'image/png' }));
      state.thumbs.set(m.id, url);
      document.querySelectorAll<HTMLElement>(`[data-th="${m.id}"]`).forEach((el) => { el.classList.remove('empty'); el.innerHTML = `<img src="${url}" alt="Page preview"/>`; });
      return;
    }
    case 'scan-progress':
      $('scanBar').style.width = Math.round((m.done / Math.max(m.total, 1)) * 100) + '%';
      $('scanStatus').textContent = m.pageName ? `Scanning page ${m.done + 1} of ${m.total}: ${m.pageName}` : 'Finishing…';
      return;
    case 'scan-result':
      state.scan = m.result;
      state.selected = new Set(m.result.artboards.map((a) => a.id)); // the design starts with everything selected
      state.deviceOverride = {}; state.q = ''; ($('q') as HTMLInputElement).value = '';
      state.thumbs.forEach((u) => URL.revokeObjectURL(u)); state.thumbs.clear();
      send({ type: 'thumbs', ids: m.result.artboards.map((a) => a.id) });
      ($('scanBtn') as HTMLButtonElement).disabled = false;
      $('scanBar').style.width = '100%';
      $('scanStatus').textContent = `Found ${m.result.artboards.length} artboard(s). Continue to Review.`;
      renderScanStats();
      scanButtons();
      renderNav();
      if (!autoScan) go(2);
      autoScan = false;
      return;
    case 'scan-error':
      ($('scanBtn') as HTMLButtonElement).disabled = false;
      $('scanBar').style.width = '0%';
      $('scanStatus').textContent = '';
      autoScan = false;
      $('scanErr').innerHTML = `<div class="msg err">${esc(m.message)}</div>`;
      return;
    case 'web-duplicates':
    case 'web-progress':
    case 'web-row':
    case 'web-output':
    case 'web-finished':
    case 'web-error':
    case 'store-value':
      web.onMessage(m);
      return;
    case 'duplicates':
      endRun();
      $('dupBox').hidden = false;
      $('dupText').innerHTML = `MLR output already exists for ${m.names.length} selected artboard(s):<br>${m.names.slice(0, 6).map((n) => '• ' + esc(n)).join('<br>')}${m.names.length > 6 ? '<br>…' : ''}<br>Replacing deletes only those generated frames on the “MLR Submission” page.`;
      setGenProgress('', 'Waiting for your decision…', 0, 0, 0);
      return;
    case 'gen-progress':
      state.total = m.total;
      setGenProgress(m.artboard, m.operation, m.percent, m.completed, m.failed);
      return;
    case 'gen-row':
      state.results.set(m.row.id, m.row);
      state.recent.unshift({ name: m.row.name, ok: m.row.status === 'done' });
      renderRecent('recent');
      renderFailures();
      return;
    case 'gen-finished':
      $('genBar').style.width = '100%';
      $('gPct').textContent = m.cancelled ? $('gPct').textContent : '100%';
      $('genNow').textContent = m.cancelled
        ? `Cancelled. ${m.completed} page(s) kept.`
        : `Finished: ${m.completed} completed, ${m.failed} failed.`;
      $('gDone').textContent = String(m.completed);
      $('gFail').textContent = String(m.failed);
      endRun();
      if (m.completed > 0) { go(6); showToast(`${m.completed} MLR frame${m.completed === 1 ? '' : 's'} created`); }
      return;
    case 'gen-error':
      $('genErr').innerHTML = `<div class="msg err">${esc(m.message)}</div>`;
      $('genNow').textContent = 'Stopped.';
      endRun();
      return;
  }
};

window.addEventListener('beforeunload', releaseAllSources);

// ---------------- resizable window ----------------
{
  const grip = $('grip');
  let start: { x: number; y: number; w: number; h: number } | null = null;
  grip.addEventListener('pointerdown', (e) => {
    start = { x: e.clientX, y: e.clientY, w: window.innerWidth, h: window.innerHeight };
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', (e) => {
    if (!start) return;
    send({ type: 'resize', width: start.w + (e.clientX - start.x), height: start.h + (e.clientY - start.y) });
  });
  const end = () => (start = null);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

// ---------------- init ----------------
fillSettings();
go(1);
send({ type: 'list-pages' });
web.init({ goStep, openSettings: () => openSettings(true), refreshNav: renderNav, refreshSettings: fillSettings, getFigmaPages: () => [...committed.values()] });

// ---------------- source choice (on the Scan step): Figma pages | Website .zip ----------------
document.querySelectorAll<HTMLInputElement>('input[name=src]').forEach((r) =>
  r.addEventListener('change', () => { if (r.checked) { source = r.value as 'figma' | 'web'; goStep(1); } }),
);
$('pickZip').addEventListener('click', () => $('pkgFile').click());

// ---------------- light / dark toggle ----------------
{
  const root = document.documentElement;
  const apply = (dark: boolean) => {
    root.classList.toggle('figma-dark', dark); root.dataset.theme = dark ? 'dark' : 'light';
    const b = $('themeBtn'); b.setAttribute('aria-pressed', String(dark)); b.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode'); b.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    $('themeSun').style.display = dark ? '' : 'none'; $('themeMoon').style.display = dark ? 'none' : '';
  };
  const stored = (() => { try { return localStorage.getItem('mlr-theme'); } catch { return null; } })();
  apply(stored ? stored === 'dark' : root.classList.contains('figma-dark') || matchMedia('(prefers-color-scheme: dark)').matches);
  $('themeBtn').addEventListener('click', () => { const d = !root.classList.contains('figma-dark'); apply(d); try { localStorage.setItem('mlr-theme', d ? 'dark' : 'light'); } catch { /* optional */ } send({ type: 'store-set', key: 'theme', value: d ? 'dark' : 'light' }); });
}
