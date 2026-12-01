/** Page inventory report (counts + per-page table) and CSV. Pure functions. */
import type { SiteModel } from './site';
import type { PageInfo, WebItem } from './website';

export interface InventorySummary {
  homepage: string;
  uniquePages: number;
  internalUrls: number;
  externalLinks: number;
  brokenLinks: number;
  orphanPages: number;
  redirects: number;
  desktopScreens: number;
  tabletScreens: number;
  mobileScreens: number;
  fullPageShots: number;
  viewportShots: number;
  interactionShots: number;
  popups: number;
  modals: number;
  navigation: number;
  hamburgers: number;
  dropdowns: number;
  accordions: number;
  tabs: number;
  forms: number;
  multiStepFlows: number;
  documentLinks: number;
  imageLinks: number;
  videoLinks: number;
  externalLinkCount: number;
}
export type ShotStatus = 'captured' | 'failed' | 'not captured';
export interface InventoryRow {
  name: string;
  url: string;
  type: string;
  parent: string;
  http: string;
  desktop: ShotStatus;
  tablet: ShotStatus;
  mobile: ShotStatus;
  interactions: number;
  status: string;
}
export interface Inventory { summary: InventorySummary; rows: InventoryRow[] }
export interface UntestedInteraction { url: string; device: string; name: string; status: string; reason: string }

export function buildInventory(pages: PageInfo[], site: SiteModel, items: WebItem[]): Inventory {
  const captured = items.filter((i) => i.captureStatus === 'captured');
  const kind = (k: string) => captured.filter((i) => i.stateKind === k).length;
  const internalFiles = new Set<string>(), externalUrls = new Set<string>();
  const filesByKind = { doc: new Set<string>(), image: new Set<string>(), video: new Set<string>() };
  for (const p of pages) {
    p.externals.forEach((u) => externalUrls.add(u));
    for (const f of p.files) {
      if (f.external) externalUrls.add(f.url); else internalFiles.add(f.url);
      if (f.kind === 'pdf' || f.kind === 'document') filesByKind.doc.add(f.url);
      else if (f.kind === 'image') filesByKind.image.add(f.url);
      else if (f.kind === 'video') filesByKind.video.add(f.url);
    }
  }
  const nonDup = pages.filter((p) => !p.duplicateOf && !p.redirectTo);
  const interactionItems = captured.filter((i) => i.shotType === 'interaction');
  const isModal = (i: WebItem) => i.stateKind === 'popup' && /modal|dialog|lightbox|login|sign|register/i.test(i.state);
  const summary: InventorySummary = {
    homepage: site.root,
    uniquePages: nonDup.length + pages.filter((p) => p.url === site.root && (p.duplicateOf || p.redirectTo)).length,
    internalUrls: pages.length + internalFiles.size,
    externalLinks: externalUrls.size,
    brokenLinks: site.broken.length,
    orphanPages: site.orphans.length,
    redirects: site.redirects.length,
    desktopScreens: captured.filter((i) => i.device === 'desktop' && i.shotType === 'full' && i.stateKind === 'default').length,
    tabletScreens: captured.filter((i) => i.device === 'tablet' && i.shotType === 'full' && i.stateKind === 'default').length,
    mobileScreens: captured.filter((i) => i.device === 'mobile' && i.shotType === 'full' && i.stateKind === 'default').length,
    fullPageShots: captured.filter((i) => i.shotType === 'full').length,
    viewportShots: captured.filter((i) => i.shotType === 'viewport').length,
    interactionShots: interactionItems.length,
    popups: captured.filter((i) => (i.stateKind === 'popup' || i.stateKind === 'cookie') && !isModal(i)).length,
    modals: captured.filter(isModal).length,
    navigation: kind('nav'),
    hamburgers: kind('hamburger'),
    dropdowns: kind('dropdown'),
    accordions: kind('accordion'),
    tabs: kind('tab'),
    forms: pages.reduce((a, p) => a + p.forms, 0),
    multiStepFlows: pages.reduce((a, p) => a + p.multiStepForms, 0),
    documentLinks: filesByKind.doc.size,
    imageLinks: filesByKind.image.size,
    videoLinks: filesByKind.video.size,
    externalLinkCount: externalUrls.size,
  };
  const st = (url: string, device: string): ShotStatus => {
    const mine = items.filter((i) => i.url === url && i.device === device && i.shotType === 'full' && i.stateKind === 'default');
    if (mine.some((i) => i.captureStatus === 'captured')) return 'captured';
    return mine.length ? 'failed' : 'not captured';
  };
  const rows: InventoryRow[] = pages.map((p) => {
    const n = site.nodes.get(p.url);
    const parent = n?.parent ? site.nodes.get(n.parent)?.name ?? '' : '';
    return {
      name: n?.name ?? p.title, url: p.url, type: p.category, parent, http: p.http === null ? (p.error ? 'error' : '') : String(p.http),
      desktop: st(p.url, 'desktop'), tablet: st(p.url, 'tablet'), mobile: st(p.url, 'mobile'),
      interactions: interactionItems.filter((i) => i.url === p.url).length, status: n?.status ?? 'normal',
    };
  });
  return { summary, rows };
}

export const SUMMARY_LABELS: [string, keyof InventorySummary][][] = [
  [['Homepage URL', 'homepage'], ['Unique pages', 'uniquePages'], ['Internal URLs', 'internalUrls'], ['External links', 'externalLinks'], ['Broken links', 'brokenLinks'], ['Orphan pages', 'orphanPages'], ['Redirects', 'redirects']],
  [['Desktop screens', 'desktopScreens'], ['Tablet screens', 'tabletScreens'], ['Mobile screens', 'mobileScreens'], ['Full-page screenshots', 'fullPageShots'], ['Viewport screenshots', 'viewportShots'], ['Interaction screenshots', 'interactionShots']],
  [['Popups', 'popups'], ['Modals', 'modals'], ['Navigation states', 'navigation'], ['Hamburger menus', 'hamburgers'], ['Dropdowns', 'dropdowns'], ['Accordions', 'accordions'], ['Tabs', 'tabs'], ['Forms', 'forms'], ['Multi-step flows', 'multiStepFlows']],
  [['PDF / document links', 'documentLinks'], ['Image links', 'imageLinks'], ['Video links', 'videoLinks'], ['External links', 'externalLinkCount']],
];
export const SUMMARY_TITLES = ['Website overview', 'Screenshot inventory', 'Interactive inventory', 'Content inventory'];
export const ROW_HEADERS = ['Page name', 'URL', 'Page type', 'Parent page', 'HTTP status', 'Desktop', 'Tablet', 'Mobile', 'Interactions'];
export const rowCells = (r: InventoryRow) => [r.name, r.url, r.type, r.parent, r.http, r.desktop, r.tablet, r.mobile, String(r.interactions)];

const q = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export function inventoryCsv(inv: Inventory): string {
  // spreadsheet formula injection guard: cells that start with = + - @ are prefixed
  const safe = (v: string) => (/^[=+\-@]/.test(v) ? "'" + v : v);
  return [ROW_HEADERS, ...inv.rows.map(rowCells)].map((r) => r.map((c) => q(safe(c))).join(',')).join('\r\n') + '\r\n';
}
