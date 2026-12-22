// App Store: add, update and remove third-party apps.
import { api } from './api.js';
import { h, picture, attempt, confirmBox, dialog, toast } from './ui.js';
import { openWindow, windows } from './wm.js';
import { openInstalled } from './thirdparty.js';

let state = { installed: [], samples: [] };
const picOf = (a) => (a.kind === 'package' && a.icon ? `/app/${a.key}/${a.icon.split('/').map(encodeURIComponent).join('/')}` : 'web');
export const installedApps = () => state.installed.map((a) => ({ id: `app:${a.id}`, name: a.name, pic: picOf(a), run: () => openInstalled(a) }));
export const packages = () => state.installed.filter((a) => a.kind === 'package');
export async function loadApps() {
  state = await api.get('/api/apps');
  window.dispatchEvent(new Event('apps-changed'));
}

export const ASKS = {
  'files:read': 'See and read all your files, without asking each time',
  'files:write': 'Create and change any of your files, without asking each time',
  network: 'Use the internet. It could send out anything it can see',
};

async function review({ token, app, replaces }) {
  const added = replaces ? app.permissions.filter((p) => !replaces.permissions.includes(p)) : [];
  const yes = await dialog((done) => h('div', {},
    h('h2', {}, replaces ? `Update “${app.name}”?` : `Install “${app.name}”?`),
    h('p', {}, [app.version && `Version ${app.version}`, app.author && `by ${app.author}`].filter(Boolean).join(' '), replaces?.version && ` (you have ${replaces.version})`),
    app.description && h('p', {}, app.description),
    app.permissions.length ? [h('p', {}, h('strong', {}, 'It wants to:')), h('ul.asks', {}, app.permissions.map((p) => h('li', {}, ASKS[p], added.includes(p) && h('b', {}, ' (new)'))))]
      : h('p', {}, 'It needs no special permissions. It can only open or save files you choose yourself.'),
    app.permissions.length > 0 && h('p', {}, 'Only continue if you trust whoever made it.'),
    h('div.actions', {}, h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'), h('button.primary', { type: 'button', onclick: () => done(true) }, replaces ? 'Update' : 'Install'))));
  if (!yes) return;
  // An open copy would still be running the old version.
  for (const w of windows()) if (w.app === `app:${app.id}`) await w.close();
  if (!(await attempt(() => api.post('/api/apps/install', { token })))) return;
  await attempt(loadApps);
  toast(`“${app.name}” is ${replaces ? 'updated' : 'installed'}`);
}

let win = null;
export function openStore() {
  if (win) return win.focus();
  const body = h('div.settings', {});
  const busy = async (form, job) => {
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    const staged = await attempt(job);
    buttons.forEach((b) => { b.disabled = false; });
    if (staged) await review(staged);
    return staged;
  };

  const pick = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: async () => {
    const [f] = pick.files;
    pick.value = '';
    if (f) busy(fromFile, async () => {
      const r = await fetch('/api/apps/upload', { method: 'POST', headers: { 'x-myserver': '1' }, body: f });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      return data;
    });
  } });
  const fromFile = h('div', {}, h('button', { type: 'button', onclick: () => pick.click() }, 'Choose a zip file…'), pick);
  const url = h('input', { placeholder: 'https://github.com/someone/their-app', 'aria-label': 'Address of the app', required: true, inputMode: 'url', autocapitalize: 'off' });
  const fromUrl = h('form.pair', { onsubmit: async (e) => { e.preventDefault(); if (await busy(fromUrl, () => api.post('/api/apps/url', { url: url.value }))) url.value = ''; } }, url, h('button', {}, 'Get'));
  const site = h('input', { placeholder: 'http://localhost:8096', 'aria-label': 'Website address', required: true, inputMode: 'url', autocapitalize: 'off' });
  const siteName = h('input', { placeholder: 'Name', 'aria-label': 'Name', maxLength: 40 });
  const link = h('form.pair', { onsubmit: async (e) => {
    e.preventDefault();
    if (!(await attempt(() => api.post('/api/apps/link', { name: siteName.value, url: site.value })))) return;
    link.reset();
    attempt(loadApps);
  } }, site, siteName, h('button', {}, 'Add'));

  const remove = async (a) => {
    const what = await confirmBox({
      title: `Remove “${a.name}”?`, text: a.kind === 'package' ? 'You can keep its settings in case you install it again. Files it saved stay either way.' : undefined,
      buttons: a.kind === 'package' ? [{ label: 'Remove, keep settings', value: 'keep' }, { label: 'Remove everything', value: 'all', danger: true }] : [{ label: 'Remove', value: 'all', danger: true }],
    });
    if (!what) return;
    for (const w of windows()) if (w.app === `app:${a.id}`) await w.close();
    await attempt(() => api.post('/api/apps/uninstall', { id: a.id, deleteData: what === 'all' }));
    attempt(loadApps);
  };
  const row = (a, pic, ...buttons) => h('div.app-row', {}, picture(pic), h('div', {}, h('strong', {}, a.name), h('small', {}, a.description || a.url || '')), buttons);
  const mine = h('div', {}), samples = h('div', {});
  const draw = () => {
    mine.replaceChildren(...(state.installed.length ? state.installed.map((a) => row(a, picOf(a),
      h('button', { type: 'button', onclick: () => openInstalled(a) }, 'Open'), h('button.danger', { type: 'button', onclick: () => remove(a) }, 'Remove'))) : [h('p', {}, 'Nothing installed yet.')]));
    samples.replaceChildren(...state.samples.map((a) => {
      const have = state.installed.some((i) => i.id === a.id);
      return row(a, 'store', h('button', { type: 'button', disabled: have, onclick: (e) => busy(e.target.parentNode, () => api.post('/api/apps/sample', { id: a.id })) }, have ? 'Installed' : 'Install'));
    }));
  };
  body.append(
    h('h2', {}, 'Installed'), mine,
    h('h2', {}, 'Included with your server'), samples,
    h('h2', {}, 'Add an app package'), h('p', {}, 'Apps made for this server, as a zip file or a GitHub project. They run walled off from the rest of your desktop, and you see what they ask for before they’re installed.'), fromUrl, fromFile,
    h('h2', {}, 'Add a website or another service'), h('p', {}, 'Anything with a web address, such as Jellyfin or Home Assistant on this machine. It gets an icon and opens in a new tab.'), link);
  window.addEventListener('apps-changed', draw);
  draw();
  win = openWindow({ title: 'App Store', app: 'store', width: 640, height: 620, content: body, onClose: () => { win = null; window.removeEventListener('apps-changed', draw); } });
  attempt(loadApps);
}
