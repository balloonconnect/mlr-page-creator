import type { LayoutPlan, Settings } from './geometry';
import type { StateKind } from './website';
import type { Inventory } from './inventory';
import type { SitemapLayout } from './site';

export type DeviceType = 'desktop' | 'tablet' | 'mobile';

export interface ArtboardInfo {
  id: string;
  name: string;
  pageId: string;
  pageName: string;
  pageIndex: number;
  /** global sequence (page order, then frame order) */
  seq: number;
  device: DeviceType;
  width: number;
  height: number;
  splitRequired: boolean;
  sections: number;
}

export interface PageSummary {
  id: string;
  name: string;
  /** number of top-level frames; null while still being counted */
  frames: number | null;
}

/** One website screenshot to turn into an MLR frame (pixels stay in the UI; main only sees metadata). */
export interface WebGenItem {
  id: string;
  /** sequential number used in the frame name (paired-by-URL order) */
  n: number;
  frameName: string;
  device: DeviceType;
  seq: number;
  width: number;
  height: number;
  url: string;
  state: string;
  stateKind: StateKind;
  pageName: string;
  group: 'Desktop' | 'Tablet' | 'Mobile' | 'Interaction States';
  /** position inside its flow: cookie notice, popup, default, viewport, then interactions in capture order */
  order: number;
  /** Website Screens profile: target Figma page and card caption */
  targetPage?: string;
  fileName?: string;
  shotType?: string;
}

export interface ScanResult {
  pageCount: number;
  artboards: ArtboardInfo[];
}

export type ResultStatus = 'done' | 'failed';
export interface ResultRow {
  id: string;
  name: string;
  device: DeviceType;
  status: ResultStatus;
  error?: string;
  layout?: LayoutPlan;
  outputFrameId?: string;
}

// ---- UI -> main ----
export type ToMain =
  | { type: 'list-pages' }
  | { type: 'thumbs'; ids: string[] }
  | { type: 'locate'; id: string }
  | { type: 'resize'; width: number; height: number }
  | { type: 'scan'; settings: Settings; pageId: string | 'all' }
  | { type: 'generate'; ids: string[]; devices: Record<string, DeviceType>; seqs?: Record<string, number>; settings: Settings; replaceExisting: boolean }
  | { type: 'cancel' }
  | { type: 'web-generate'; items: WebGenItem[]; settings: Settings; replaceExisting: boolean; profile?: 'mlr' | 'screens' }
  | { type: 'web-sitemap'; layout: SitemapLayout; host: string }
  | { type: 'web-inventory'; inventory: Inventory; host: string }
  | { type: 'web-open'; page: string }
  | { type: 'web-open-output' }
  | { type: 'open-external'; url: string }
  | { type: 'store-set'; key: string; value: unknown }
  | { type: 'store-get'; key: string }
  | { type: 'open-output' }
  | { type: 'notify'; message: string; error?: boolean }
  | { type: 'rpc-result'; reqId: number; ok: boolean; data?: unknown; error?: string };

// ---- main -> UI ----
export type ToUi =
  | { type: 'pages'; pages: PageSummary[] }
  | { type: 'thumb'; id: string; png: Uint8Array | null }
  | { type: 'scan-progress'; done: number; total: number; pageName: string }
  | { type: 'scan-result'; result: ScanResult }
  | { type: 'scan-error'; message: string }
  | { type: 'duplicates'; names: string[] }
  | { type: 'gen-progress'; artboard: string; operation: string; percent: number; completed: number; failed: number; total: number }
  | { type: 'gen-row'; row: ResultRow }
  | { type: 'gen-finished'; cancelled: boolean; completed: number; failed: number }
  | { type: 'gen-error'; message: string }
  | { type: 'web-duplicates'; names: string[] }
  | { type: 'web-progress'; artboard: string; operation: string; percent: number; completed: number; failed: number; total: number }
  | { type: 'web-row'; row: ResultRow }
  | { type: 'web-finished'; cancelled: boolean; completed: number; failed: number }
  | { type: 'web-error'; message: string }
  | { type: 'web-output'; what: 'sitemap' | 'inventory'; ok: boolean; message: string }
  | { type: 'store-value'; key: string; value: unknown }
  | { type: 'rpc'; reqId: number; op: UiOp };

/** Image work that must run in the UI iframe (Canvas / pdf-lib live there). */
export type UiOp =
  | { op: 'beginArtboard'; artboardId: string; name: string; device: DeviceType; seq: number; layout: LayoutPlan }
  | { op: 'discardArtboard'; artboardId: string }
  | { op: 'loadSource'; sourceId: string; png: Uint8Array }
  | { op: 'releaseSource'; sourceId: string }
  | {
      op: 'encodeTile';
      artboardId: string;
      sourceId: string;
      section: number;
      tile: number;
      srcX: number;
      srcY: number;
      width: number;
      height: number;
      quality: number;
      background: string;
    }
  | { op: 'commitArtboard'; artboardId: string }
  | { op: 'loadWebSource'; sourceId: string; itemId: string }
  | { op: 'beginWeb'; itemId: string; name: string; device: DeviceType; seq: number; layout: LayoutPlan }
  | { op: 'commitWeb'; itemId: string }
  | { op: 'discardWeb'; itemId: string };
