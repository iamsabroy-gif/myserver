// Earlier versions of a file: look at them, download them or put one back.
import { api, filesChanged, formatDate, formatSize, kindOf } from './api.js';
import { h, attempt, dialog, toast } from './ui.js';

const PEEK = 200_000;
/** Resolves to true if a version was put back. */
export const openHistory = (item) => dialog((done) => {
  const list = h('div.version-list', { role: 'listbox', 'aria-label': 'Versions' });
  const stage = h('div.version-stage', {}, h('p.empty', {}, 'Loading…'));
  const restore = h('button.primary', { type: 'button', disabled: true }, 'Restore');
  const save = h('a.button', { hidden: true }, 'Download');
  const kind = /\.[ct]sv$/i.test(item.name) ? 'text' : kindOf(item);
  let shown;
  const show = async (v, b) => {
    shown = v;
    for (const x of list.children) x.setAttribute('aria-selected', x === b);
    restore.disabled = false;
    const src = `/api/versions/raw?id=${v.id}`;
    save.hidden = false;
    save.href = `${src}&download`;
    if (kind === 'image') return stage.replaceChildren(h('img', { src, alt: '' }));
    if (kind !== 'text') return stage.replaceChildren(h('p.empty', {}, 'No preview for this kind of file. You can download this version to look at it.'));
    const r = await fetch(src, { headers: { Range: `bytes=0-${PEEK - 1}` } }).catch(() => null);
    if (shown !== v) return;
    if (!r?.ok) return stage.replaceChildren(h('p.empty', {}, 'This version couldn’t be loaded.'));
    stage.replaceChildren(h('pre', { tabIndex: 0 }, new TextDecoder().decode(await r.arrayBuffer()), v.size > PEEK && '\n\n… Download it to see the rest.'));
  };
  restore.onclick = async () => {
    restore.disabled = true;
    if (!(await attempt(() => api.post('/api/versions/restore', { id: shown.id })))) return void (restore.disabled = false);
    filesChanged();
    toast('Restored. What it replaced is now in the list of versions.');
    done(true);
  };
  attempt(() => api.get(`/api/versions?path=${encodeURIComponent(item.path)}`)).then((all) => {
    if (!all?.length) return stage.replaceChildren(h('p.empty', {}, 'No earlier versions yet. One is kept each time this file is replaced or saved with changes.'));
    list.append(...all.map((v) => {
      const b = h('button', { type: 'button', role: 'option', onclick: () => show(v, b) }, h('strong', {}, formatDate(v.mtime)), h('small', {}, formatSize(v.size)));
      return b;
    }));
    show(all[0], list.firstChild);
  });
  return h('div.versions', {}, h('h2', {}, `Earlier versions of “${item.name}”`), h('div.version-body', {}, list, stage),
    h('div.actions', {}, h('small.grow', {}, 'The last 50 are kept, for 90 days.'), save, h('button', { type: 'button', onclick: () => done(false) }, 'Close'), restore));
});
