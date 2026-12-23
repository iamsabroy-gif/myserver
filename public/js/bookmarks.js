import { Doc } from './api.js';
import { h, iconButton, attempt, dialog } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { openUrl } from './browser.js';

export const doc = new Doc('bookmarks', { items: [] });

/** "example.com" → a full address, or null if it isn't a web address. */
export function address(v) {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
    return ['http:', 'https:'].includes(u.protocol) && u.hostname ? u : null;
  } catch {
    return null;
  }
}

async function edit(item) {
  const what = await dialog((done) => {
    const url = h('input', { value: item?.url ?? '', required: true, placeholder: 'example.com', inputMode: 'url', autocapitalize: 'off', oninput: () => url.setCustomValidity('') });
    const title = h('input', { value: item?.title ?? '', placeholder: 'Same as the address', maxLength: 200 });
    const group = h('input', { value: item?.group ?? '', placeholder: 'None', maxLength: 60, list: 'groups' });
    const groups = h('datalist', { id: 'groups' }, [...new Set(doc.data.items.map((i) => i.group).filter(Boolean))].map((g) => h('option', { value: g })));
    queueMicrotask(() => url.focus());
    const field = (label, el) => h('label.field', {}, h('span', {}, label), el);
    return h('form.form', {
      onsubmit: (e) => {
        e.preventDefault();
        const u = address(url.value.trim());
        if (!u) { url.setCustomValidity('That isn’t a web address'); return url.reportValidity(); }
        done({ save: { id: item?.id ?? crypto.randomUUID(), url: u.href, title: title.value.trim() || u.hostname, group: group.value.trim() } });
      },
    }, h('h2', {}, item ? 'Edit bookmark' : 'New bookmark'), field('Address', url), field('Name', title), field('Group', group), groups,
    h('div.actions', {}, item && h('button.danger.left', { type: 'button', onclick: () => done({ remove: true }) }, 'Delete'),
      h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
  });
  if (!what) return;
  await attempt(() => doc.update((d) => {
    const i = item ? d.items.findIndex((x) => x.id === item.id) : -1;
    if (what.remove) { if (i >= 0) d.items.splice(i, 1); }
    else if (i >= 0) d.items[i] = what.save;
    else d.items.push(what.save);
  }));
}

export const openBookmarks = appWindow('bookmarks', () => {
  let win;
  const body = h('div.marks', {});
  const filter = h('input', { type: 'search', placeholder: 'Search bookmarks', 'aria-label': 'Search bookmarks', 'data-autofocus': '', oninput: () => draw() });
  const draw = () => {
    const want = filter.value.trim().toLowerCase();
    const items = doc.data.items.filter((i) => `${i.title} ${i.url} ${i.group}`.toLowerCase().includes(want));
    const groups = [...new Set(items.map((i) => i.group))].sort((a, b) => !a - !b || a.localeCompare(b));
    body.replaceChildren(...groups.flatMap((g) => [
      groups.length > 1 && h('h2', {}, g || 'Other'),
      h('div.mark-grid', {}, items.filter((i) => i.group === g).map((i) => h('div.mark-card', {},
        // Checked again here: this opens whatever is stored.
        h('a', { href: address(i.url)?.href, target: '_blank', rel: 'noopener noreferrer' }, h('b', { 'aria-hidden': 'true' }, [...i.title][0].toUpperCase()), h('span', {}, h('strong', {}, i.title), h('small', {}, address(i.url)?.hostname ?? ''))),
        iconButton('globe', `Open ${i.title} in Browser`, () => openUrl(address(i.url)?.href)),
        iconButton('pencil', `Edit ${i.title}`, () => edit(i))))),
    ]).filter(Boolean), ...(items.length ? [] : [h('p.empty', {}, want ? 'Nothing found.' : 'No bookmarks yet.')]));
  };
  doc.addEventListener('change', draw);
  win = openWindow({
    title: 'Bookmarks', app: 'bookmarks', width: 700, height: 480,
    content: h('div.column', {}, h('div.toolbar', {}, filter, iconButton('plus', 'New bookmark', () => edit())), body),
    onClose: () => { doc.removeEventListener('change', draw); },
  });
  draw();
  attempt(() => doc.load());
});
