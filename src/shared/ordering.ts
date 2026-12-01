import type { DeviceType } from './messages';

/**
 * Submission order: every desktop artboard first, then every mobile artboard.
 * Inside each group the original document sequence (`seq`) is preserved.
 */
export function sortDesktopFirst<T>(items: T[], get: (t: T) => { device: DeviceType; seq: number }): T[] {
  return items
    .map((item, i) => ({ item, i, k: get(item) }))
    .sort((a, b) => {
      const da = a.k.device === 'mobile' ? 2 : a.k.device === 'tablet' ? 1 : 0;
      const db = b.k.device === 'mobile' ? 2 : b.k.device === 'tablet' ? 1 : 0;
      return da - db || a.k.seq - b.k.seq || a.i - b.i;
    })
    .map((x) => x.item);
}
