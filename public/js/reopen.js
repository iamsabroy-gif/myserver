// Brings back the windows that were open last time, where they were.
import { api, dirname } from './api.js';
import { windows, placeNext, goSpace } from './wm.js';
import { openFile } from './apps.js';
import { openFiles } from './files.js';
import { openBrowser } from './browser.js';
import { openSettings } from './settings.js';
import { currentLook } from './wallpaper.js';

// Each tab remembers its own windows; a new tab starts with the latest ones.
const KEY = 'windows';
let timer, watching = false;

function save() {
  const list = windows().map((w) => ({ app: w.app, state: w.state(), ...w.geometry() })).filter((w) => w.state !== null).sort((a, b) => a.z - b.z);
  const text = JSON.stringify(list);
  sessionStorage.setItem(KEY, text);
  localStorage.setItem(KEY, text);
}
export function forgetWindows() {
  watching = false;
  clearTimeout(timer);
  for (const s of [sessionStorage, localStorage]) s.removeItem(KEY);
}

/** Open one window again. Quietly does nothing if what it showed is gone. */
async function reopen({ app, state }, apps) {
  if (app === 'files') return openFiles(state ?? '');
  if (app === 'settings') return openSettings(state);
  if (app === 'editor' || app === 'viewer' || app === 'spreadsheet') {
    const all = await api.list(dirname(state)).catch(() => []);
    const item = all.find((i) => i.path === state && !i.dir);
    return item && openFile(item, all, app === 'editor');
  }
  if (app === 'browser') return openBrowser(true, { id: state });
  const a = apps.find((x) => x.id === app);
  // A web link opens a browser tab, which nobody asked for just now.
  if (a && !a.hidden && !app.startsWith('app:link-')) return a.run(true);
}

export async function restoreWindows(apps) {
  let list = [];
  const space = Number(sessionStorage.getItem('space')) || 0;
  try { list = JSON.parse(sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY)) ?? []; } catch { /* start with none */ }
  if (currentLook().reopen !== false) {
    for (const w of list.slice(-20)) {
      const before = windows().length;
      placeNext(w);
      await Promise.race([Promise.resolve(reopen(w, apps)).catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
      placeNext(null);
      if (w.minimised && windows().length > before) windows().at(-1).minimise();
    }
  }
  goSpace(space);
  watching = true;
  for (const e of ['windows-changed', 'windows-moved']) {
    window.addEventListener(e, () => { clearTimeout(timer); timer = setTimeout(() => watching && save(), 300); });
  }
  window.addEventListener('pagehide', () => watching && save());
}
