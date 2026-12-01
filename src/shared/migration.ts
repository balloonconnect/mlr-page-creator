/**
 * Migration Support – deliberately independent from crawling and MLR generation.
 * It only packages the discovered inventory, sitemap and screenshot references so a future migration plan can build on them.
 * It defines no migration actions and never touches the source website.
 */
import type { Inventory } from './inventory';
import type { SiteModel } from './site';
import type { WebItem } from './website';

export const MIGRATION_VERSION = 1;
export interface MigrationPackage {
  version: number;
  generatedAt: string;
  note: string;
  homepage: string;
  pages: { url: string; name: string; type: string; parent: string | null; http: number | null; status: string; screenshots: { file: string; device: string; state: string; type: string }[] }[];
  summary: Inventory['summary'];
  /** reserved for the migration plan once its requirements are defined */
  plan: null;
}
export function buildMigrationPackage(site: SiteModel, inv: Inventory, items: WebItem[], now = new Date()): MigrationPackage {
  return {
    version: MIGRATION_VERSION,
    generatedAt: now.toISOString(),
    note: 'Inventory snapshot for future migration planning. No migration actions are defined and the source website was not modified.',
    homepage: site.root,
    pages: [...site.nodes.values()].map((n) => ({
      url: n.url, name: n.name, type: n.type, parent: n.parent, http: n.http, status: n.status,
      screenshots: items.filter((i) => i.url === n.url && i.captureStatus === 'captured').map((i) => ({ file: i.fileName, device: i.device, state: i.state, type: i.shotType })),
    })),
    summary: inv.summary,
    plan: null,
  };
}
