// Photos: every picture in your files, newest first.
import { api } from './api.js';
import { h, iconButton, attempt, picture } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { openImages } from './apps.js';
import { pickFiles } from './files.js';
import { showThumb } from './thumbs.js';
import { dateText } from './dates.js';
import { photoMap } from './map.js';

export const openPhotos = appWindow('photos', () => {
  let win;
  const body = h('div.photos', { tabIndex: 0, 'data-autofocus': '' });
  const count = h('span.grow', {}, 'Looking for photos…');
  let seen = '', places = [], map = null;
  const views = h('div.views', { role: 'group', 'aria-label': 'View' }, ['Library', 'Places'].map((n) => h('button', { type: 'button', 'aria-pressed': n === 'Library', onclick: (e) => {
    for (const b of views.children) b.setAttribute('aria-pressed', b === e.currentTarget);
    const on = n === 'Places';
    if (on && !map) { map = photoMap((p, all) => openImages(p, all)); body.after(map.el); map.set(places); }
    if (map) map.el.hidden = !on;
    body.hidden = on;
    label();
  } }, n)));
  const label = () => { const n = body.hidden ? places.length : total; count.textContent = body.hidden && !n ? 'None of your photos say where they were taken' : `${n} ${n === 1 ? 'photo' : 'photos'}${body.hidden ? ' with a place' : ''}`; };
  let total = 0;
  const load = async () => {
    const all = await attempt(() => api.get('/api/media?kind=image'));
    if (!all) return;
    for (const p of all) p.date = p.taken ?? p.mtime;
    all.sort((a, b) => b.date - a.date);
    const now = all.map((p) => `${p.path}|${p.mtime}`).join('\n');
    if (now === seen && all.length) return; // leave the scroll position alone
    seen = now;
    total = all.length;
    places = all.filter((p) => p.lat !== undefined);
    map?.set(places);
    label();
    const groups = new Map();
    for (const p of all) {
      const k = dateText(p.date, { month: 'long', year: 'numeric' });
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p);
    }
    body.replaceChildren(...[...groups].flatMap(([k, ps]) => [h('h2', {}, k), h('div.photo-grid', {}, ps.map((p) =>
      h('button', { type: 'button', title: p.name, 'aria-label': p.name, onclick: () => openImages(p, all) },
        showThumb(h('img', { loading: 'lazy', alt: '', draggable: false }), p, (img) => img.replaceWith(picture('image'))))))]),
    ...(all.length ? [] : [h('p.empty', {}, 'No photos yet. Add some here, or drop them into any folder.')]));
  };
  window.addEventListener('files-changed', load);
  win = openWindow({
    title: 'Photos', app: 'photos', width: 900, height: 600,
    content: h('div.column', {}, h('div.toolbar', {}, views, count, iconButton('upload', 'Add photos to Pictures', () => pickFiles('Pictures', 'image/*'))), body),
    onClose: () => { window.removeEventListener('files-changed', load); map?.stop(); },
  });
  load();
});
