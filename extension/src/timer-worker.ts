// Timers in a worker are not throttled when the controlling tab is in the background.
self.onmessage = (e: MessageEvent<{ id: number; ms: number }>) => { const { id, ms } = e.data; setTimeout(() => (self as unknown as Worker).postMessage(id), ms); };
