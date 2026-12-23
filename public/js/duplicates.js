// Finds files that are exactly the same, so the extra copies can go.
import { api, dirname, filesChanged, formatSize, formatDate, kindOf } from './api.js';
import { h, attempt, picture, toast } from './ui.js';
import { openWindow } from './wm.js';
import { openFile } from './apps.js';

let win = null;
export function openDuplicates() {
  if (win) return win.focus();
  const body = h('div.dupes', {});
  const status = h('span.grow', {});
  const chosen = new Set();
  let groups = [];
  const paint = () => {
    const size = groups.reduce((n, g) => n + g.size * g.files.filter((f) => chosen.has(f.path)).length, 0);
    const spare = groups.reduce((n, g) => n + g.size * (g.files.length - 1), 0);
    status.textContent = chosen.size ? `${chosen.size} chosen, ${formatSize(size)}` : groups.length ? `Extra copies take up ${formatSize(spare)}` : '';
    remove.disabled = !chosen.size;
    extra.disabled = !groups.length;
    for (const g of body.querySelectorAll('.dupe')) {
      const boxes = [...g.querySelectorAll('input')];
      const left = boxes.filter((b) => !b.checked);
      // One copy always stays.
      for (const b of boxes) b.disabled = left.length === 1 && left[0] === b;
    }
  };
  const draw = () => {
    body.replaceChildren(...(groups.length ? groups.map((g) => h('section.dupe', {}, h('h3', {}, g.files[0].name, h('small', {}, `${g.files.length} copies, ${formatSize(g.size)} each`)),
      g.files.map((f) => h('label.trash-item', {}, h('input', { type: 'checkbox', checked: chosen.has(f.path), onchange: (e) => { e.target.checked ? chosen.add(f.path) : chosen.delete(f.path); paint(); } }), picture(kindOf(f)),
        h('div', {}, h('strong', {}, f.name), h('small', {}, `${dirname(f.path) || 'Home'}, changed ${formatDate(f.mtime)}`)), h('button', { type: 'button', onclick: () => openFile(f) }, 'Open')))))
      : [h('p.empty', {}, 'No two files are the same.')]));
    paint();
  };
  const find = async () => {
    chosen.clear();
    groups = [];
    paint();
    body.replaceChildren(h('p.empty', {}, 'Comparing your files. This can take a few minutes if there are many big ones.'));
    const found = await attempt(() => api.get('/api/duplicates'));
    if (!found) return body.replaceChildren(h('p.empty', {}, 'That didn’t work. Close this window and try again.'));
    groups = found;
    draw();
  };
  const extra = h('button', { type: 'button', onclick: () => { chosen.clear(); for (const g of groups) for (const f of g.files.slice(1)) chosen.add(f.path); draw(); } }, 'Choose all but the oldest');
  const remove = h('button.danger', { type: 'button', onclick: async () => {
    remove.disabled = true;
    const n = chosen.size;
    if (await attempt(() => api.post('/api/trash', { paths: [...chosen] }))) toast(`${n === 1 ? '1 copy' : `${n} copies`} moved to Trash`);
    filesChanged();
    find();
  } }, 'Move to Trash');
  win = openWindow({ title: 'Duplicate files', app: 'files', width: 680, height: 520, state: () => null, content: h('div.column', {}, h('div.toolbar', {}, status, extra, remove), body), onClose: () => { win = null; } });
  find();
}
