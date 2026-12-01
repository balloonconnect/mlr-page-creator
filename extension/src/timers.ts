let w: Worker | null = null; let n = 0; const waiting = new Map<number, () => void>();
export function sleep(ms: number): Promise<void> {
  if (!w) { w = new Worker('timer-worker.js'); w.onmessage = (e) => { waiting.get(e.data)?.(); waiting.delete(e.data); }; }
  return new Promise((r) => { const id = ++n; waiting.set(id, r); w!.postMessage({ id, ms }); });
}
