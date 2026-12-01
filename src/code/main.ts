import { DEFAULT_SETTINGS, Settings, buildFlowLayout, buildLayout, countTiles, validateSettings } from '../shared/geometry';
import type { DeviceType, ResultRow, ToMain, ToUi, UiOp, WebGenItem } from '../shared/messages';
import { WEB_OUTPUT_PAGE_NAME } from '../shared/website';
import { CancelledError, UserError, describeError } from './errors';
import { cleanupTempSlices, canExportWhole, exportRegion, exportWhole, pageOf } from './exporter';
import { OUTPUT_PAGE_NAME, listPages, scanDocument } from './scanner';
import { sortDesktopFirst } from '../shared/ordering';
import { CardInfo, SCREENS_PAGE, SITEMAP_PAGE, createInventoryPage, createSitemapAudit, isScreenCard, layoutScreensPage, wrapScreenCard } from './websiteOutput';
import { TileImage, createOutputFrame, findExisting, findExistingWeb, findOutputPage, getOrCreateOutputPage, layoutFlowPages, layoutOutputPage, layoutWebPage, removeNodes } from './outputGenerator';

figma.showUI(__html__, { width: 500, height: 800, themeColors: true });

const post = (m: ToUi) => figma.ui.postMessage(m);

// ---------- RPC to the UI iframe (Canvas / pdf-lib live there) ----------
let rpcSeq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
function callUi<T = unknown>(op: UiOp): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const reqId = ++rpcSeq;
    pending.set(reqId, { resolve, reject });
    post({ type: 'rpc', reqId, op });
  });
}

// ---------- state ----------
let running = false;
let cancelRequested = false;
const checkCancel = () => {
  if (cancelRequested) throw new CancelledError();
};

figma.ui.onmessage = async (msg: ToMain) => {
  switch (msg.type) {
    case 'rpc-result': {
      const p = pending.get(msg.reqId);
      if (!p) return;
      pending.delete(msg.reqId);
      msg.ok ? p.resolve(msg.data) : p.reject(new Error(msg.error || 'UI operation failed'));
      return;
    }
    case 'cancel':
      cancelRequested = true;
      return;
    case 'notify':
      figma.notify(msg.message, { error: msg.error });
      return;
    case 'open-output': {
      const page = findOutputPage();
      if (!page) return figma.notify(`The "${OUTPUT_PAGE_NAME}" page does not exist yet. Generate MLR pages first.`, { error: true });
      await figma.setCurrentPageAsync(page);
      await page.loadAsync();
      if (page.children.length) figma.viewport.scrollAndZoomIntoView(page.children);
      return;
    }
    case 'web-sitemap': {
      try {
        const r = await createSitemapAudit(msg.layout, msg.host);
        post({ type: 'web-output', what: 'sitemap', ok: true, message: `Sitemap Audit created with ${r.nodes} node(s).` });
      } catch (e) { post({ type: 'web-output', what: 'sitemap', ok: false, message: describeError(e) }); }
      return;
    }
    case 'web-inventory': {
      try {
        const r = await createInventoryPage(msg.inventory, msg.host);
        post({ type: 'web-output', what: 'inventory', ok: true, message: `Page Inventory created with ${r.rows} row(s).` });
      } catch (e) { post({ type: 'web-output', what: 'inventory', ok: false, message: describeError(e) }); }
      return;
    }
    case 'web-open': {
      const page = figma.root.children.find((p) => p.name === msg.page);
      if (!page) return figma.notify(`The "${msg.page}" page does not exist yet.`, { error: true });
      await figma.setCurrentPageAsync(page);
      await page.loadAsync();
      if (page.children.length) figma.viewport.scrollAndZoomIntoView(page.children);
      return;
    }
    case 'web-open-output': {
      const page = figma.root.children.find((p) => p.name === WEB_OUTPUT_PAGE_NAME);
      if (!page) return figma.notify(`The "${WEB_OUTPUT_PAGE_NAME}" page does not exist yet. Build the website MLR pages first.`, { error: true });
      await figma.setCurrentPageAsync(page);
      await page.loadAsync();
      if (page.children.length) figma.viewport.scrollAndZoomIntoView(page.children);
      return;
    }
    case 'open-external':
      if (/^https?:\/\//i.test(msg.url)) figma.openExternal(msg.url);
      return;
    case 'store-set':
      try {
        await figma.clientStorage.setAsync(msg.key, msg.value);
      } catch (_e) {
        /* storage is best effort */
      }
      return;
    case 'store-get':
      post({ type: 'store-value', key: msg.key, value: await figma.clientStorage.getAsync(msg.key).catch(() => undefined) });
      return;
    case 'web-generate':
      if (running) return post({ type: 'web-error', message: 'A generation run is already in progress.' });
      running = true;
      cancelRequested = false;
      try {
        await webGenerate(msg.items, msg.settings, msg.replaceExisting, msg.profile ?? 'mlr');
      } catch (e) {
        post({ type: 'web-error', message: describeError(e) });
      } finally {
        running = false;
      }
      return;
    case 'thumbs':
      void sendThumbs(msg.ids);
      return;
    case 'locate': {
      try {
        const n = await figma.getNodeByIdAsync(msg.id);
        if (!n || n.type === 'DOCUMENT' || n.type === 'PAGE') return figma.notify('That frame no longer exists. Rescan the file.', { error: true });
        let p: BaseNode | null = n;
        while (p && p.type !== 'PAGE') p = p.parent;
        if (p) await figma.setCurrentPageAsync(p as PageNode);
        figma.currentPage.selection = [n as SceneNode];
        figma.viewport.scrollAndZoomIntoView([n as SceneNode]);
      } catch (e) { figma.notify(describeError(e), { error: true }); }
      return;
    }
    case 'resize':
      figma.ui.resize(Math.round(Math.min(1100, Math.max(420, msg.width))), Math.round(Math.min(1200, Math.max(480, msg.height))));
      return;
    case 'list-pages':
      try {
        await listPages((pages) => post({ type: 'pages', pages }));
      } catch (e) {
        post({ type: 'scan-error', message: describeError(e) });
      }
      return;
    case 'scan': {
      try {
        if (figma.root.children.length === 0) throw new UserError('This file has no pages to scan.');
        const result = await scanDocument(msg.settings, msg.pageId, (done, total, pageName) =>
          post({ type: 'scan-progress', done, total, pageName }),
        );
        if (result.artboards.length === 0) {
          throw new UserError('No top-level frames were found. Hidden frames, components, component sets and nested layers are ignored on purpose.');
        }
        post({ type: 'scan-result', result });
      } catch (e) {
        post({ type: 'scan-error', message: describeError(e) });
      }
      return;
    }
    case 'generate':
      if (running) return post({ type: 'gen-error', message: 'A generation run is already in progress.' });
      running = true;
      cancelRequested = false;
      try {
        await generate(msg.ids, msg.devices, msg.seqs ?? {}, msg.settings, msg.replaceExisting);
      } catch (e) {
        post({ type: 'gen-error', message: describeError(e) });
      } finally {
        running = false;
      }
      return;
  }
};

// ---------- thumbnails (small previews for the Review cards; one at a time, never during a run) ----------
let thumbRun = 0;
async function sendThumbs(ids: string[]) {
  const mine = ++thumbRun; // a newer request cancels this one
  for (const id of ids) {
    if (mine !== thumbRun) return;
    while (running) { await new Promise((r) => setTimeout(r, 400)); if (mine !== thumbRun) return; }
    let png: Uint8Array | null = null;
    try {
      const n = await figma.getNodeByIdAsync(id);
      if (n && 'exportAsync' in n) png = await (n as FrameNode).exportAsync({ format: 'PNG', constraint: { type: 'WIDTH', value: 160 } });
    } catch { png = null; }
    post({ type: 'thumb', id, png });
  }
}

// ---------- generation ----------
async function generate(
  ids: string[],
  devices: Record<string, DeviceType>,
  seqs: Record<string, number>,
  settings: Settings,
  replaceExisting: boolean,
) {
  if (ids.length === 0) throw new UserError('No artboards selected. Select at least one artboard first.');
  const errs = validateSettings({ ...DEFAULT_SETTINGS, ...settings });
  if (errs.length) throw new UserError(errs.join(' '));

  // Resolve nodes up-front so a missing frame fails loudly instead of being skipped.
  const nodes: FrameNode[] = [];
  for (const id of ids) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || n.type !== 'FRAME') throw new UserError('A selected artboard no longer exists or is not a frame. Re-scan the file and select again.');
    nodes.push(n);
  }
  // Submission order: all desktop artboards first, then mobile; original sequence inside each group.
  const deviceOf = (id: string): DeviceType => devices[id] ?? 'desktop';
  const seqOf = (id: string) => seqs[id] ?? ids.indexOf(id);
  const ordered = sortDesktopFirst(nodes, (n) => ({ device: deviceOf(n.id), seq: seqOf(n.id) }));
  nodes.splice(0, nodes.length, ...ordered);

  // Duplicate MLR output
  const names = new Map(nodes.map((n) => [n.id, n.name]));
  const existing = await findExisting(ids, names);
  if (existing.length && !replaceExisting) {
    post({ type: 'duplicates', names: existing.map((e) => e.name) });
    return;
  }

  const plans = nodes.map((n) => buildLayout(n.width, n.height, settings));
  const totalSteps = plans.reduce((a, p) => a + countTiles(p) + 1, 0);
  let doneSteps = 0;
  let completed = 0;
  let failed = 0;
  const progress = (artboard: string, operation: string) =>
    post({
      type: 'gen-progress',
      artboard,
      operation,
      percent: Math.min(100, Math.round((doneSteps / totalSteps) * 100)),
      completed,
      failed,
      total: ids.length,
    });

  if (existing.length) removeNodes(existing);
  const outPage = await getOrCreateOutputPage();
  let cancelled = false;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const layout = plans[i];
    const device = deviceOf(node.id);
    const row: ResultRow = { id: node.id, name: node.name, device, status: 'done', layout };
    try {
      checkCancel();
      cleanupTempSlices(pageOf(node));
      await callUi({ op: 'beginArtboard', artboardId: node.id, name: node.name, device, seq: seqOf(node.id), layout });
      const images = await processArtboard(node, layout, settings, (op) => {
        doneSteps++;
        progress(node.name, op);
      });
      progress(node.name, 'Creating Figma output frame');
      const frame = createOutputFrame(outPage, node.id, node.name, layout, images, settings, device, seqOf(node.id));
      await callUi({ op: 'commitArtboard', artboardId: node.id });
      doneSteps++;
      completed++;
      row.outputFrameId = frame.id;
    } catch (e) {
      await callUi({ op: 'discardArtboard', artboardId: node.id }).catch(() => undefined);
      doneSteps += countTiles(layout) + 1; // keep the bar honest
      if (e instanceof CancelledError) {
        cancelled = true;
        break;
      }
      failed++;
      row.status = 'failed';
      row.error = describeError(e);
      row.layout = undefined;
    }
    post({ type: 'gen-row', row });
    progress(node.name, 'Done');
  }

  layoutOutputPage(outPage); // row 1 desktop, row 2 mobile
  post({ type: 'gen-finished', cancelled, completed, failed });
  if (cancelled) figma.notify('MLR generation cancelled. Completed pages were kept.');
  else if (failed) figma.notify(`MLR generation finished with ${failed} failed artboard(s). See the plugin for details.`, { error: true });
  else figma.notify(`Created ${completed} MLR page(s) on "${OUTPUT_PAGE_NAME}".`);
}

/** Exports an artboard, hands pixels to the UI for crop + JPG encode, returns the JPG tiles. */
async function processArtboard(
  node: FrameNode,
  layout: ReturnType<typeof buildLayout>,
  s: Settings,
  tick: (operation: string) => void,
): Promise<TileImage[]> {
  const w = layout.originalWidth;
  const h = layout.originalHeight;
  const images: TileImage[] = [];
  const common = { quality: s.jpgQuality, background: s.background };

  let wholePng: Uint8Array | null = null;
  if (canExportWhole(w, h)) {
    try {
      wholePng = await exportWhole(node, w, h);
    } catch (e) {
      if (e instanceof UserError) throw e;
      wholePng = null; // fall back to exact-region export below
    }
  }
  checkCancel();

  const wholeId = `whole-${node.id}`;
  if (wholePng) await callUi({ op: 'loadSource', sourceId: wholeId, png: wholePng });
  try {
    for (const sec of layout.sections) {
      for (let ti = 0; ti < sec.tiles.length; ti++) {
        checkCancel();
        const t = sec.tiles[ti];
        const label = `Section ${sec.index + 1}/${layout.sections.length}, tile ${ti + 1}/${sec.tiles.length}`;
        let sourceId = wholeId;
        let srcX = sec.srcX + t.x;
        let srcY = sec.srcY + t.y;
        if (!wholePng) {
          tick(`Exporting ${label}`);
          const png = await exportRegion(node, { x: srcX, y: srcY, width: t.width, height: t.height });
          sourceId = `tile-${node.id}-${sec.index}-${ti}`;
          await callUi({ op: 'loadSource', sourceId, png });
          srcX = 0;
          srcY = 0;
        }
        try {
          const res = await callUi<{ jpg: Uint8Array }>({
            op: 'encodeTile',
            artboardId: node.id,
            sourceId,
            section: sec.index,
            tile: ti,
            srcX,
            srcY,
            width: t.width,
            height: t.height,
            ...common,
          });
          images.push({ section: sec.index, tile: ti, jpg: res.jpg });
        } finally {
          if (!wholePng) await callUi({ op: 'releaseSource', sourceId });
        }
        if (wholePng) tick(`Encoding JPG – ${label}`);
        else tick(`Encoded JPG – ${label}`);
      }
    }
  } finally {
    if (wholePng) await callUi({ op: 'releaseSource', sourceId: wholeId }).catch(() => undefined);
  }
  return images;
}


// ---------- Live Website to MLR ----------
const webKey = (i: Pick<WebGenItem, 'url' | 'device' | 'state'>) => `${i.url}|${i.device}|${i.state}`;

async function webGenerate(items: WebGenItem[], settings: Settings, replaceExisting: boolean, profile: 'mlr' | 'screens' = 'mlr') {
  if (items.length === 0) throw new UserError('No website screenshots selected. Select at least one in the Pages step.');
  const errs = validateSettings({ ...DEFAULT_SETTINGS, ...settings });
  if (errs.length) throw new UserError(errs.join(' '));

  const screens = profile === 'screens';
  // "Website Screens": plain full-size images (no padding / stroke / splitting) on their own pages, same JPG engine
  const eff: Settings = screens ? { ...settings, padding: 0, strokeWidth: 0, sectionGap: 0, maxSectionWidth: 16000, maxSectionHeight: 40000 } : settings;
  const keys = new Set(items.map(webKey));
  const pageNames = [...new Set(items.map((i) => (screens ? SCREENS_PAGE : WEB_OUTPUT_PAGE_NAME)))];
  let existing: SceneNode[] = [];
  for (const pn of pageNames) {
    const pg = figma.root.children.find((p) => p.name === pn);
    if (!pg) continue;
    await pg.loadAsync();
    existing.push(...(screens ? pg.findAll((n) => n.type === 'FRAME' && isScreenCard(n) && keys.has(n.getPluginData('mlrKey'))) : await findExistingWeb(pg, keys)));
  }
  if (existing.length && !replaceExisting && !screens) {
    post({ type: 'web-duplicates', names: existing.map((e) => e.name) });
    return;
  }
  removeNodes(existing);
  const outPage = await getOrCreateOutputPage(WEB_OUTPUT_PAGE_NAME);

  const plans = items.map((it) => buildLayout(it.width, it.height, eff));
  const totalSteps = plans.reduce((a, p) => a + countTiles(p) + 1, 0);
  let doneSteps = 0;
  let completed = 0;
  let failed = 0;
  let cancelled = false;
  const progress = (name: string, operation: string) =>
    post({ type: 'web-progress', artboard: name, operation, percent: Math.min(100, Math.round((doneSteps / totalSteps) * 100)), completed, failed, total: items.length });

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const layout = plans[i];
    const row: ResultRow = { id: it.id, name: it.frameName, device: it.device, status: 'done', layout };
    try {
      checkCancel();
      await callUi({ op: 'beginWeb', itemId: it.id, name: it.frameName, device: it.device, seq: it.seq, layout });
      progress(it.frameName, 'Loading screenshot');
      const sourceId = `web-${it.id}`;
      await callUi({ op: 'loadWebSource', sourceId, itemId: it.id });
      const images: TileImage[] = [];
      try {
        for (const sec of layout.sections) {
          for (let ti = 0; ti < sec.tiles.length; ti++) {
            checkCancel();
            const t = sec.tiles[ti];
            const res = await callUi<{ jpg: Uint8Array }>({
              op: 'encodeTile', artboardId: it.id, sourceId, section: sec.index, tile: ti,
              srcX: sec.srcX + t.x, srcY: sec.srcY + t.y, width: t.width, height: t.height, quality: settings.jpgQuality, background: eff.background,
            });
            images.push({ section: sec.index, tile: ti, jpg: res.jpg });
            doneSteps++;
            progress(it.frameName, `Encoding JPG – section ${sec.index + 1}/${layout.sections.length}, tile ${ti + 1}/${sec.tiles.length}`);
          }
        }
      } finally {
        await callUi({ op: 'releaseSource', sourceId }).catch(() => undefined);
      }
      progress(it.frameName, 'Creating Figma frame');
      const targetPage = screens ? await getOrCreateOutputPage(SCREENS_PAGE) : outPage;
      let frame = createOutputFrame(targetPage, `web:${it.id}`, it.frameName, layout, images, eff, it.device, it.seq, screens
        ? { frameName: 'Screenshot' }
        : { frameName: it.frameName, data: { mlrKind: 'web', mlrKey: webKey(it), mlrUrl: it.url, mlrState: it.state, mlrStateKind: it.stateKind, mlrPage: it.pageName, mlrGroup: it.group, mlrN: String(it.n) } });
      if (screens) {
        const info: CardInfo = { stateKind: it.stateKind, pageName: it.pageName, url: it.url, device: it.device, shotType: it.shotType ?? 'full', state: it.state, captured: new Date().toISOString().slice(0, 10), fileName: it.fileName ?? it.frameName + '.png' };
        const card = await wrapScreenCard(targetPage, frame, info, webKey(it), it.n);
        frame = card;
      }
      await callUi({ op: 'commitWeb', itemId: it.id });
      doneSteps++;
      completed++;
      row.outputFrameId = frame.id;
    } catch (e) {
      await callUi({ op: 'discardWeb', itemId: it.id }).catch(() => undefined);
      doneSteps += countTiles(layout) + 1;
      if (e instanceof CancelledError) {
        cancelled = true;
        break;
      }
      failed++;
      row.status = 'failed';
      row.error = describeError(e);
      row.layout = undefined;
    }
    post({ type: 'web-row', row });
    progress(it.frameName, 'Done');
  }
  if (screens) { for (const pn of pageNames) { const pg = figma.root.children.find((p) => p.name === pn); if (pg) layoutScreensPage(pg); } } else layoutWebPage(outPage);
  post({ type: 'web-finished', cancelled, completed, failed });
  if (cancelled) figma.notify('Website MLR generation cancelled. Completed pages were kept.');
  else if (failed) figma.notify(`Website MLR finished with ${failed} failed screenshot(s).`, { error: true });
  else figma.notify(screens ? `Created ${completed} website screen(s).` : `Created ${completed} website MLR frame(s) on "${WEB_OUTPUT_PAGE_NAME}".`);
}

/**
 * Website MLR pages: ONE MLR frame per website page. Inside it the Desktop flow, the Tablet flow and the Mobile flow sit one below the other;
 * each flow shows its screenshots (cookie notice, popups, default page, menus / tabs / accordions opened …) side by side.
 * Same Figma Design rules: JPG, outside stroke, padding, section gap, max section size, white background.
 */
async function webGenerateFlows(items: WebGenItem[], settings: Settings, replaceExisting: boolean) {
  const order: string[] = [];
  const byUrl = new Map<string, WebGenItem[]>();
  for (const it of items) { if (!byUrl.has(it.url)) { byUrl.set(it.url, []); order.push(it.url); } byUrl.get(it.url)!.push(it); }
  const outPage = await getOrCreateOutputPage(WEB_OUTPUT_PAGE_NAME);
  await outPage.loadAsync();
  const urls = new Set(order);
  const existing = outPage.findAll((n) => n.type === 'FRAME' && n.getPluginData('mlrKind') === 'web' && urls.has(n.getPluginData('mlrUrl')));
  if (existing.length && !replaceExisting) { post({ type: 'web-duplicates', names: existing.map((e) => e.name) }); return; }
  removeNodes(existing);

  const DEV = ['desktop', 'tablet', 'mobile'] as const;
  const plans = order.map((u) => {
    const list = byUrl.get(u)!;
    const flows = DEV.map((d) => list.filter((i) => i.device === d).sort((a, b) => a.order - b.order));
    const label = (i: WebGenItem) => `${i.device.charAt(0).toUpperCase() + i.device.slice(1)} – ${i.state}`;
    return { url: u, flat: flows.flat(), layout: buildFlowLayout(flows.map((f) => f.map((i) => ({ name: label(i), width: i.width, height: i.height }))), settings) };
  });
  const totalSteps = plans.reduce((a, p) => a + countTiles(p.layout) + 1, 0);
  let doneSteps = 0, completed = 0, failed = 0, cancelled = false;
  const progress = (name: string, operation: string) =>
    post({ type: 'web-progress', artboard: name, operation, percent: Math.min(100, Math.round((doneSteps / totalSteps) * 100)), completed, failed, total: plans.length });

  for (let g = 0; g < plans.length; g++) {
    const { url, flat, layout } = plans[g];
    const pageName = flat[0]?.pageName ?? 'Page';
    const frameName = `${String(g + 1).padStart(3, '0')}_${pageName.replace(/[^\w-]+/g, '_')}_MLR`;
    const gid = `flow:${url}`;
    const row: ResultRow = { id: gid, name: frameName, device: 'desktop', status: 'done', layout };
    try {
      checkCancel();
      await callUi({ op: 'beginWeb', itemId: gid, name: frameName, device: 'desktop', seq: g + 1, layout });
      const images: TileImage[] = [];
      for (let k = 0; k < flat.length; k++) {
        const secs = layout.sections.filter((x) => x.itemIndex === k);
        if (!secs.length) continue;
        const sourceId = `web-${flat[k].id}`;
        progress(frameName, `Loading ${flat[k].device} – ${flat[k].state}`);
        await callUi({ op: 'loadWebSource', sourceId, itemId: flat[k].id });
        try {
          for (const sec of secs) {
            for (let ti = 0; ti < sec.tiles.length; ti++) {
              checkCancel();
              const t = sec.tiles[ti];
              const res = await callUi<{ jpg: Uint8Array }>({
                op: 'encodeTile', artboardId: gid, sourceId, section: sec.index, tile: ti,
                srcX: sec.srcX + t.x, srcY: sec.srcY + t.y, width: t.width, height: t.height, quality: settings.jpgQuality, background: settings.background,
              });
              images.push({ section: sec.index, tile: ti, jpg: res.jpg });
              doneSteps++;
              progress(frameName, `Encoding JPG – ${flat[k].device} ${flat[k].state}`);
            }
          }
        } finally { await callUi({ op: 'releaseSource', sourceId }).catch(() => undefined); }
      }
      progress(frameName, 'Creating Figma frame');
      const frame = createOutputFrame(outPage, `web:${gid}`, frameName, layout, images, settings, 'desktop', g + 1, {
        frameName, sectionNames: layout.sections.map((x) => x.name),
        data: { mlrKind: 'web', mlrKey: `flow|${url}`, mlrUrl: url, mlrPage: pageName, mlrGroup: 'Desktop', mlrN: String(g + 1) },
      });
      await callUi({ op: 'commitWeb', itemId: gid });
      doneSteps++; completed++;
      row.outputFrameId = frame.id;
    } catch (e) {
      await callUi({ op: 'discardWeb', itemId: gid }).catch(() => undefined);
      doneSteps += countTiles(layout) + 1;
      if (e instanceof CancelledError) { cancelled = true; break; }
      failed++; row.status = 'failed'; row.error = describeError(e); row.layout = undefined;
    }
    post({ type: 'web-row', row });
    progress(frameName, 'Done');
  }
  layoutFlowPages(outPage);
  post({ type: 'web-finished', cancelled, completed, failed });
  if (cancelled) figma.notify('Website MLR generation cancelled. Completed pages were kept.');
  else if (failed) figma.notify(`Website MLR finished with ${failed} failed page(s).`, { error: true });
  else figma.notify(`Created ${completed} website MLR page(s) on "${WEB_OUTPUT_PAGE_NAME}".`);
}
