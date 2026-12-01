import type { PageInfo, WebItem } from './website';
export interface PackageNote { url: string; device: string; name: string; status: 'failed' | 'unsupported'; reason: string }
export type PackageItem = WebItem & { chunkFiles: string[] };
/** scan.json inside the zip produced by the browser extension and imported by the Figma plugin. */
export interface ExtPackage {
  format: 'mlr-extension-package';
  version: 1;
  start: string;
  host: string;
  createdAt: string;
  imageFormat: 'jpg' | 'png';
  pages: PageInfo[];
  items: PackageItem[];
  notes: PackageNote[];
  review: string[];
}
