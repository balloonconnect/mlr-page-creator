import { DEFAULT_SETTINGS, Settings } from '../shared/geometry';
import type { ToMain } from '../shared/messages';

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const send = (m: ToMain) => parent.postMessage({ pluginMessage: m }, '*');
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
export const fmt = (n: number) => n.toLocaleString('en-US');

/** MLR settings are shared by both workflows. */
export const shared = { settings: { ...DEFAULT_SETTINGS } as Settings };
