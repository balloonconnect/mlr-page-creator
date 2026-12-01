
window.__out = [];
window.addEventListener('message', e => { const m = e.data && e.data.pluginMessage; if (m) window.__out.push(m); });
window.fromMain = m => window.postMessage({ pluginMessage: m }, '*');
window.rpcId = 1000;
window.rpc = (op) => new Promise(res => { const id = ++window.rpcId;
  const h = e => { const m = e.data && e.data.pluginMessage; if (m && m.type === 'rpc-result' && m.reqId === id) { window.removeEventListener('message', h); res(m); } };
  window.addEventListener('message', h); window.fromMain({ type: 'rpc', reqId: id, op }); });
undefined;
