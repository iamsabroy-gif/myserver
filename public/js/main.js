import { api, dirname, kindOf } from './api.js';
import { h, picture, attempt, snippet } from './ui.js';
import { startShell } from './shell.js';
import { windows } from './wm.js';
import { applyLook, currentLook } from './wallpaper.js';
import { FolderView, openFiles, openTrash } from './files.js';
import { openEditor, openFile } from './apps.js';
import { openSettings, PANES } from './settings.js';
import { loadLook, avatar } from './prefs.js';
import { dateText } from './dates.js';
import { startReminders } from './notify.js';
import { startBackground, unlocked } from './control.js';
import { openNotes } from './notes.js';
import { openPhotos } from './photos.js';
import { openMusic } from './music.js';
import { openCalendar } from './calendar.js';
import { openTasks } from './tasks.js';
import { openBookmarks } from './bookmarks.js';
import { openCalculator, answer } from './calc.js';
import { openClock } from './clock.js';
import { openContacts } from './contacts.js';
import { startWidgets } from './widgets.js';
import { startShortcuts } from './shortcuts.js';
import { copyText } from './share.js';
import { openAssistant } from './assistant.js';
import { openTerminal } from './terminal.js';
import { restoreWindows } from './reopen.js';
import { openBrowser } from './browser.js';
import { openNews } from './news.js';
import { openHabits } from './habits.js';
import { openRecipes } from './recipes.js';
import { openBudget } from './budget.js';
import { openRecorder } from './recorder.js';
import { openStore, installedApps, loadApps } from './store.js';

// 'run' shows the app, and run(true) opens another window of it, unless there's only ever 'one'.
const APPS = [
  { id: 'files', name: 'Files', run: () => openFiles() },
  { id: 'notes', name: 'Notes', run: openNotes },
  { id: 'photos', name: 'Photos', run: openPhotos },
  { id: 'music', name: 'Music', run: openMusic },
  { id: 'calendar', name: 'Calendar', run: openCalendar },
  { id: 'tasks', name: 'Tasks', run: openTasks },
  { id: 'browser', name: 'Browser', run: openBrowser },
  { id: 'bookmarks', name: 'Bookmarks', run: openBookmarks },
  { id: 'contacts', name: 'Contacts', run: openContacts },
  { id: 'clock', name: 'Clock', run: openClock },
  { id: 'calculator', name: 'Calculator', run: openCalculator },
  { id: 'news', name: 'News', run: openNews },
  { id: 'habits', name: 'Habits', run: openHabits },
  { id: 'recipes', name: 'Recipes', run: openRecipes },
  { id: 'budget', name: 'Budget', run: openBudget },
  { id: 'recorder', name: 'Voice Recorder', run: openRecorder },
  { id: 'assistant', name: 'Assistant', run: openAssistant },
  { id: 'spreadsheet', name: 'Spreadsheet', run: () => import('./sheet.js').then((m) => m.openSheet()) },
  { id: 'editor', name: 'Text Editor', run: () => openEditor() },
  { id: 'terminal', name: 'Terminal', run: openTerminal },
  { id: 'store', name: 'App Store', run: openStore, one: true },
  { id: 'settings', name: 'Settings', run: () => openSettings(), one: true },
  // Listed in the Dock only while a file is open in it.
  { id: 'viewer', name: 'Viewer', hidden: true },
  { id: 'trash', name: 'Trash', run: openTrash, one: true },
];
/** Built-in apps followed by the ones you installed. */
const allApps = () => [...APPS, ...installedApps()];

let look = {};
try { look = JSON.parse(localStorage.getItem('look')) ?? {}; } catch { /* start fresh */ }
applyLook(look);

const desktop = document.getElementById('desktop');
let started = false;
let signingIn = false;

async function start() {
  await attempt(loadLook);
  if (started) return ['signed-in', 'files-changed'].forEach((e) => window.dispatchEvent(new Event(e)));
  started = true;
  const view = new FolderView({ openDir: (p) => openFiles(p) });
  view.el.setAttribute('aria-label', 'Desktop');
  desktop.append(view.el);
  view.path = 'Desktop';
  view.load('Desktop');
  // A file dropped where nothing accepts it would otherwise replace the whole page.
  for (const t of ['dragover', 'drop']) window.addEventListener(t, (e) => e.preventDefault());

  await attempt(loadApps);
  const search = spotlight();
  startShell(allApps, search);
  startShortcuts({ search, apps: allApps });
  desktop.hidden = false;
  window.addEventListener('open-settings', (e) => openSettings(e.detail));
  startBackground();
  await restoreWindows(allApps());
  for (const id of currentLook().startup ?? []) if (!windows().some((w) => w.app === id)) allApps().find((a) => a.id === id)?.run?.();
  startReminders();
  startWidgets();
  const wanted = new URLSearchParams(location.search).get('open');
  if (wanted !== null) {
    history.replaceState(null, '', '/');
    openNotice(wanted);
  }
}
/** A notification was clicked. */
function openNotice(id) {
  if (id === 'settings' || id === 'backup') openSettings(id === 'backup' ? 'backup' : 'notices');
  else APPS.find((a) => a.id === id)?.run?.();
}
navigator.serviceWorker?.addEventListener('message', (e) => started && e.data?.open !== undefined && openNotice(e.data.open));

/** The search panel. Returns a function that opens or closes it. */
function spotlight() {
  const input = h('input', { type: 'search', placeholder: 'Search apps and files', 'aria-label': 'Search apps and files', autocomplete: 'off' });
  const results = h('div.results', {});
  const panel = h('div.spotlight', { hidden: true, role: 'dialog', 'aria-label': 'Search' }, input, results);
  let before;
  const show = (on = panel.hidden) => {
    if (on === !panel.hidden) return;
    panel.hidden = !on;
    if (on) {
      before = document.activeElement;
      input.value = '';
      search();
      input.focus();
    } else before?.focus?.({ preventScroll: true });
  };
  const row = (pic, name, sub, run) => h('button', { type: 'button', onclick: () => { show(false); run(); } }, picture(pic), h('span', {}, name, sub && h('small', {}, sub)));
  let timer, ticket;
  const search = () => {
    const text = input.value.trim().toLowerCase();
    results.replaceChildren(...allApps().filter((a) => a.run && a.name.toLowerCase().includes(text)).map((a) => row(a.pic ?? a.id, a.name, null, a.run)),
      ...(text ? PANES.filter((p) => `${p.name} ${p.words}`.toLowerCase().includes(text)).map((p) => row('settings', p.name, 'Settings', () => openSettings(p.id))) : []));
    const sum = /^[\d\s.,+\-*/×÷−^%()√π]*\d[\d\s.,+\-*/×÷−^%()√π]*$/.test(text) && /\d.*[+\-*/×÷−^%]|√/.test(text) ? answer(text) : null;
    if (sum !== null) results.prepend(row('calculator', `= ${sum}`, 'Copy the result', () => copyText(sum)));
    clearTimeout(timer);
    const mine = (ticket = {});
    if (!text) return;
    timer = setTimeout(async () => {
      const found = (await attempt(() => api.search(text))) ?? [];
      if (mine !== ticket) return;
      results.append(...found.map((f) => row(kindOf(f), f.name, dirname(f.path) || 'Home', () => (f.dir ? openFiles(f.path) : openFile(f)))));
      const inside = await api.searchText(text).catch(() => ({ found: [] }));
      if (mine !== ticket) return;
      const names = new Set(found.map((f) => f.path));
      results.append(...inside.found.filter((f) => !names.has(f.path)).map((f) => row(kindOf(f), f.name, snippet(f.snippet), () => openFile(f))));
      if (inside.more) results.append(h('p.empty', {}, 'Still reading your files. There may be more in a moment.'));
      else if (!results.children.length) results.append(h('p.empty', {}, 'Nothing found.'));
    }, 200);
  };
  input.addEventListener('input', search);
  panel.addEventListener('keydown', (e) => {
    const all = [input, ...results.querySelectorAll('button')];
    const i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') show(false);
    else if (e.key === 'ArrowDown') all[Math.min(i + 1, all.length - 1)].focus();
    else if (e.key === 'ArrowUp') all[Math.max(i - 1, 0)].focus();
    else if (e.key === 'Enter' && i === 0) all[1]?.click();
    else return;
    e.preventDefault();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !e.target.closest('.search-btn')) show(false);
  }, true);
  document.body.append(panel);
  return show;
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
  // Shown once the password is right, if two-factor sign-in is on.
  const otp = h('input', { autocomplete: 'one-time-code', inputMode: 'text', autocapitalize: 'off', spellcheck: false, maxLength: 20, placeholder: 'Code from your app', 'aria-label': 'Code from your app' });
  const trust = h('input', { type: 'checkbox' });
  const second = h('div.second', { hidden: true }, otp, h('label', {}, trust, 'Don’t ask on this device for 30 days'), h('small', {}, 'No phone at hand? Type one of your recovery codes instead.'));
  const look = currentLook();
  const done = async () => {
    window.removeEventListener('unlocked-elsewhere', done);
    unlocked(false);
    signingIn = false;
    box.remove();
    await start();
  };
  // Signed in from another tab: this one can carry on too.
  window.addEventListener('unlocked-elsewhere', done);
  const button = h('button.primary', {}, needsSetup ? 'Set password' : 'Sign in');
  // On top of the open windows rather than instead of them, so if a session
  // runs out while you're writing, nothing is lost.
  const box = h('dialog.sign-in', { oncancel: (e) => e.preventDefault() }, h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      button.disabled = true;
      error.textContent = '';
      try {
        const r = await api.post(needsSetup ? '/api/setup' : '/api/login', {
          code: needsSetup ? code.value : second.hidden ? undefined : otp.value, password: password.value, trust: trust.checked,
        });
        if (r.needCode) {
          password.hidden = true;
          second.hidden = false;
          otp.required = true;
          return otp.focus();
        }
        unlocked();
        await done();
      } catch (err) {
        error.textContent = err.message;
        (second.hidden ? password : otp).select();
      } finally {
        button.disabled = false;
      }
    },
  }, h('div.big-clock', {}, dateText(new Date(), { hour: 'numeric', minute: '2-digit' })),
  avatar(look),
  h('h1', {}, needsSetup ? 'Set up your server' : look.name || 'Welcome back'),
  needsSetup && h('p', {}, 'Copy the setup code from the server’s log. It proves this server is yours.'),
  h('input', { type: 'text', autocomplete: 'username', value: 'me', hidden: true }),
  code, password, second, error, button,
  look.lockMessage && !needsSetup && h('p.lock-message', {}, look.lockMessage)));
  document.body.append(box);
  box.showModal();
  (code || password).focus();
}

window.addEventListener('signed-out', () => signIn(false));

// Browsers only allow this over HTTPS or on the server itself.
navigator.serviceWorker?.register('/sw.js').catch(() => {});

try {
  const s = await api.get('/api/state');
  s.signedIn ? await start() : signIn(s.needsSetup);
} catch (e) {
  document.getElementById('toasts').append(h('div.toast.error', {}, `${e.message}. `, h('button', { onclick: () => location.reload() }, 'Try again')));
}
