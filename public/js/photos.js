// Photos: every picture in your files, newest first.
import { api } from './api.js';
import { h, iconButton, attempt, picture } from './ui.js';
import { openWindow } from './wm.js';
import { openImages } from './apps.js';
import { pickFiles } from './files.js';
import { showThumb } from './thumbs.js';

const month = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });

let win = null;
export function openPhotos() {
  if (win) return win.focus();
  const body = h('div.photos', { tabIndex: 0, 'data-autofocus': '' });
  const count = h('span.grow', {}, 'Looking for photos…');
  let seen = '';
  const load = async () => {
    const all = await attempt(() => api.get('/api/media?kind=image'));
    if (!all) return;
    for (const p of all) p.date = p.taken ?? p.mtime;
    all.sort((a, b) => b.date - a.date);
    const now = all.map((p) => `${p.path}|${p.mtime}`).join('\n');
    if (now === seen && all.length) return; // leave the scroll position alone
    seen = now;
    count.textContent = all.length === 1 ? '1 photo' : `${all.length} photos`;
    const groups = new Map();
    for (const p of all) {
      const k = month.format(p.date);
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
    content: h('div.column', {}, h('div.toolbar', {}, count, iconButton('upload', 'Add photos to Pictures', () => pickFiles('Pictures', 'image/*'))), body),
    onClose: () => { win = null; window.removeEventListener('files-changed', load); },
  });
  load();
}
