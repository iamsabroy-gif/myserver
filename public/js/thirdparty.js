// Runs an installed app in a sandboxed frame and answers its requests. This is
// where permissions are enforced: the app itself has no way to reach the server.
import { api, Doc, filesChanged, join, dirname, basename, kindOf } from './api.js';
import { h, dialog, promptBox, attempt, picture } from './ui.js';
import { openWindow } from './wm.js';
import { notify } from './notify.js';

/** Let the person choose one of their files. Resolves to its path, or null. */
export function chooseFile(appName, accept = () => true) {
  return dialog((done) => {
    const list = h('div.picker', {});
    const where = h('p', {});
    const go = async (path) => {
      const items = await attempt(() => api.list(path));
      if (!items) return;
      where.textContent = path || 'Home';
      items.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
      list.replaceChildren(...[path && { name: 'Up one folder', path: dirname(path), dir: true }, ...items.filter((i) => i.dir || accept(i))].filter(Boolean).map((i) =>
        h('button', { type: 'button', onclick: () => (i.dir ? go(i.path) : done(i.path)) }, picture(kindOf(i)), i.name)));
    };
    go('');
    return h('div', {}, h('h2', {}, `Choose a file for ${appName}`), where, list, h('div.actions', {}, h('button', { type: 'button', onclick: () => done(null) }, 'Cancel')));
  });
}

const text = (v, what, max = 1000) => {
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be text`);
  return v;
};
const body = (v) => {
  if (v instanceof Blob) return v;
  if (typeof v === 'string' || v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return new Blob([v]);
  throw new Error('Contents must be text, a Blob or bytes');
};

export function openInstalled(app) {
  if (app.kind === 'link') return void window.open(app.url, '_blank', 'noopener,noreferrer');
  const may = (p) => app.permissions.includes(p);
  // Files picked by hand are open to the app until its window closes, no permission needed.
  const chosen = new Set();
  const store = new Doc(`app:${app.id}`, {});
  const loaded = store.load();
  loaded.catch(() => {});
  let lastNote = 0;

  const methods = {
    'storage.get': async (key) => { await loaded; return Object.hasOwn(store.data, text(key, 'Key')) ? store.data[key] : null; },
    'storage.keys': async () => { await loaded; return Object.keys(store.data); },
    'storage.set': async (key, value) => {
      text(key, 'Key');
      const plain = JSON.parse(JSON.stringify(value ?? null));
      await loaded;
      await store.update((d) => { Object.defineProperty(d, key, { value: plain, enumerable: true, configurable: true, writable: true }); });
    },
    'storage.remove': async (key) => { text(key, 'Key'); await loaded; await store.update((d) => { delete d[key]; }); },

    'files.open': async () => {
      const path = await chooseFile(app.name);
      if (!path) return null;
      chosen.add(path);
      return { name: basename(path), path, blob: await (await api.raw(path)).blob() };
    },
    'files.save': async (name, contents) => {
      const data = body(contents);
      const to = await promptBox({ title: `Save from ${app.name} in Documents as`, value: text(name, 'Name', 200).replace(/[/\\\0]/g, '-'), button: 'Save', selectStem: true });
      if (!to) return null;
      const r = await api.save(join('Documents', to), data);
      chosen.add(r.path);
      filesChanged();
      return { name: r.name, path: r.path };
    },
    'files.read': async (path) => {
      if (!may('files:read') && !chosen.has(text(path, 'Path'))) throw new Error('This app isn’t allowed to read that file');
      return (await api.raw(text(path, 'Path'))).blob();
    },
    'files.write': async (path, contents) => {
      if (!may('files:write') && !chosen.has(text(path, 'Path'))) throw new Error('This app isn’t allowed to change that file');
      const r = await api.save(text(path, 'Path'), body(contents), { overwrite: true });
      filesChanged();
      return { name: r.name, path: r.path };
    },
    'files.list': async (path = '') => {
      if (!may('files:read')) throw new Error('This app isn’t allowed to see your files');
      return api.list(text(path, 'Path'));
    },
    notify: (t) => {
      if (Date.now() - lastNote < 1000) return;
      lastNote = Date.now();
      notify({ app: `app:${app.id}`, title: app.name, body: text(t, 'Message', 300), run: () => win.focus() });
    },
    setTitle: (t) => win.setTitle(`${app.name}: ${text(t, 'Title', 200)}`),
    theme: () => {
      const s = getComputedStyle(document.documentElement);
      const set = document.documentElement.dataset.theme;
      const dark = set === 'dark' || (set !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
      return { dark, accent: s.getPropertyValue(dark ? '--accent-d' : '--accent-l').trim() };
    },
  };

  const frame = h('iframe.fill', {
    title: app.name, 'data-autofocus': '',
    sandbox: `allow-scripts allow-forms allow-modals allow-downloads${may('network') ? ' allow-popups' : ''}`,
    src: `/app/${app.key}/`,
  });
  const answer = async (e) => {
    if (e.source !== frame.contentWindow || e.data?.myserver !== 1) return;
    if (e.data.active) return void window.dispatchEvent(new Event('app-activity'));
    const { id, method, args } = e.data;
    let msg;
    try {
      if (!Object.hasOwn(methods, method) || !Array.isArray(args)) throw new Error('No such request');
      msg = { result: await methods[method](...args) };
    } catch (err) {
      msg = { error: err.message || 'Something went wrong' };
    }
    frame.contentWindow?.postMessage({ myserver: 1, id, ...msg }, '*');
  };
  window.addEventListener('message', answer);
  const win = openWindow({
    title: app.name, app: `app:${app.id}`, pic: app.icon ? `/app/${app.key}/${app.icon}` : 'web', width: app.width ?? 760, height: (app.height ?? 520) + 38, content: frame,
    onClose: () => window.removeEventListener('message', answer),
  });
}
