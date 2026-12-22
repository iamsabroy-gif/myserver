// Third-party apps load this to talk to the desktop. See docs/APPS.md.
(() => {
  let n = 0;
  const waiting = new Map();
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || e.data.myserver !== 1) return;
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.error) w.reject(new Error(e.data.error));
    else w.resolve(e.data.result);
  });
  const call = (method, ...args) => new Promise((resolve, reject) => {
    const id = ++n;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ myserver: 1, id, method, args }, '*');
  });
  // Tell the desktop you're still here, so it doesn't lock while you use the app.
  let last = 0;
  for (const t of ['pointermove', 'pointerdown', 'keydown']) {
    addEventListener(t, () => {
      if (Date.now() - last < 5000) return;
      last = Date.now();
      parent.postMessage({ myserver: 1, active: true }, '*');
    }, { capture: true, passive: true });
  }
  const group = (name, methods) => Object.fromEntries(methods.map((m) => [m, (...a) => call(`${name}.${m}`, ...a)]));
  window.myserver = Object.freeze({
    storage: group('storage', ['get', 'set', 'remove', 'keys']),
    files: group('files', ['open', 'save', 'read', 'write', 'list']),
    notify: (text) => call('notify', text),
    setTitle: (text) => call('setTitle', text),
    theme: () => call('theme'),
  });
})();
