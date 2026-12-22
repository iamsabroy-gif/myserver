import { api, dirname, kindOf } from './api.js';
import { h, icon, picture, iconButton, attempt } from './ui.js';
import { taskList } from './wm.js';
import { applyLook } from './wallpaper.js';
import { FolderView, openFiles, openTrash } from './files.js';
import { openEditor, openFile } from './apps.js';
import { openSettings } from './settings.js';

const APPS = [
  { name: 'Files', pic: 'files', run: () => openFiles() },
  { name: 'Text editor', pic: 'editor', run: () => openEditor() },
  { name: 'Settings', pic: 'settings', run: openSettings },
  { name: 'Trash', pic: 'trash', run: openTrash },
];

let look = {};
try { look = JSON.parse(localStorage.getItem('look')) ?? {}; } catch { /* start fresh */ }
applyLook(look);

const desktop = document.getElementById('desktop');
const taskbar = document.getElementById('taskbar');
let started = false;
let signingIn = false;

async function start() {
  applyLook((await attempt(() => api.get('/api/settings'))) ?? look);
  if (started) return window.dispatchEvent(new Event('files-changed'));
  started = true;
  const view = new FolderView({ openDir: (p) => openFiles(p) });
  view.el.setAttribute('aria-label', 'Desktop');
  desktop.append(
    h('div.shortcuts', {}, APPS.map((a) => h('button.item', { type: 'button', onclick: a.run }, h('span.pic-box', {}, picture(a.pic)), h('span.name', {}, a.name)))),
    view.el);
  view.path = 'Desktop';
  view.load('Desktop');
  // A file dropped where nothing accepts it would otherwise replace the whole page.
  for (const t of ['dragover', 'drop']) window.addEventListener(t, (e) => e.preventDefault());

  const clock = h('time.clock', {});
  const tick = () => {
    const d = new Date();
    clock.textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    clock.title = d.toLocaleDateString([], { dateStyle: 'full' });
  };
  tick();
  setInterval(tick, 5000);
  taskbar.append(launcher(), taskList, clock);
  desktop.hidden = taskbar.hidden = false;
}

function launcher() {
  const input = h('input', { type: 'search', placeholder: 'Search apps and files', 'aria-label': 'Search apps and files', autocomplete: 'off' });
  const results = h('div.results', {});
  const panel = h('div.launcher', { hidden: true }, input, results, h('div.launcher-foot', {},
    h('button', { type: 'button', onclick: async () => { if (await attempt(() => api.post('/api/logout'))) location.reload(); } }, icon('power'), 'Sign out')));
  const btn = iconButton('search', 'Open an app or search', () => show(panel.hidden), { 'aria-expanded': 'false' });
  btn.classList.add('launch');

  const show = (on) => {
    panel.hidden = !on;
    btn.setAttribute('aria-expanded', on);
    if (on) { input.value = ''; search(); input.focus(); }
  };
  const row = (pic, name, sub, run) => h('button', { type: 'button', onclick: () => { show(false); run(); } }, picture(pic), h('span', {}, name, sub && h('small', {}, sub)));
  let timer, ticket;
  const search = () => {
    const text = input.value.trim().toLowerCase();
    const apps = APPS.filter((a) => a.name.toLowerCase().includes(text)).map((a) => row(a.pic, a.name, null, a.run));
    results.replaceChildren(...apps);
    clearTimeout(timer);
    const mine = (ticket = {});
    if (!text) return;
    timer = setTimeout(async () => {
      const found = (await attempt(() => api.search(text))) ?? [];
      if (mine !== ticket) return;
      results.append(...found.map((f) => row(kindOf(f), f.name, dirname(f.path) || 'Home', () => (f.dir ? openFiles(f.path) : openFile(f)))));
      if (!results.children.length) results.append(h('p.empty', {}, 'Nothing found.'));
    }, 200);
  };
  input.addEventListener('input', search);
  panel.addEventListener('keydown', (e) => {
    const all = [input, ...results.querySelectorAll('button')];
    const i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { show(false); btn.focus(); }
    else if (e.key === 'ArrowDown') all[Math.min(i + 1, all.length - 1)].focus();
    else if (e.key === 'ArrowUp') all[Math.max(i - 1, 0)].focus();
    else if (e.key === 'Enter' && i === 0) all[1]?.click();
    else return;
    e.preventDefault();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) show(false);
  }, true);
  return h('div.launch-wrap', {}, btn, panel);
}

function signIn(needsSetup) {
  if (signingIn) return;
  signingIn = true;
  const error = h('p.error', { role: 'alert' });
  const code = needsSetup && h('input', { required: true, autocomplete: 'off', placeholder: 'Setup code', 'aria-label': 'Setup code' });
  const password = h('input', {
    type: 'password', required: true, minLength: needsSetup ? 10 : 1,
    autocomplete: needsSetup ? 'new-password' : 'current-password',
    placeholder: needsSetup ? 'Choose a password (10 characters or more)' : 'Password', 'aria-label': 'Password',
  });
  const button = h('button.primary', {}, needsSetup ? 'Set password' : 'Sign in');
  // On top of the open windows rather than instead of them, so if a session
  // runs out while you're writing, nothing is lost.
  const box = h('dialog.sign-in', { oncancel: (e) => e.preventDefault() }, h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      button.disabled = true;
      error.textContent = '';
      try {
        await api.post(needsSetup ? '/api/setup' : '/api/login', { code: code && code.value, password: password.value });
        signingIn = false;
        box.remove();
        await start();
      } catch (err) {
        error.textContent = err.message;
        password.select();
      } finally {
        button.disabled = false;
      }
    },
  }, h('h1', {}, needsSetup ? 'Set up your server' : 'Welcome back'),
  needsSetup && h('p', {}, 'Copy the setup code from the server’s log. It proves this server is yours.'),
  h('input', { type: 'text', autocomplete: 'username', value: 'me', hidden: true }),
  code, password, error, button));
  document.body.append(box);
  box.showModal();
  (code || password).focus();
}

window.addEventListener('signed-out', () => signIn(false));

try {
  const s = await api.get('/api/state');
  s.signedIn ? await start() : signIn(s.needsSetup);
} catch (e) {
  document.getElementById('toasts').append(h('div.toast.error', {}, `${e.message}. `, h('button', { onclick: () => location.reload() }, 'Try again')));
}
