import { Doc } from './api.js';
import { h, iconButton, attempt, dialog, toast, menu, confirmBox } from './ui.js';
import { openWindow } from './wm.js';
import { dateText } from './dates.js';
import { readVcards, writeVcards } from './vcard.js';

const doc = new Doc('contacts', { items: [] });
const lines = (v) => v.split('\n').map((l) => l.trim()).filter(Boolean);
const initials = (name) => { const w = name.trim().split(/\s+/); return ([...w[0]][0] + (w.length > 1 ? [...w.at(-1)][0] : '')).toUpperCase(); };
const birthday = (b) => { const [y, m, d] = b.split('-').map(Number); return dateText(new Date(y === 1604 ? 2024 : y, m - 1, d), { month: 'long', day: 'numeric', ...(y !== 1604 && { year: 'numeric' }) }); };

const edit = (c) => dialog((done) => {
  const field = (label, el) => h('label.field', {}, h('span', {}, label), el);
  const area = (value, rows, more) => h('textarea', { value, rows, ...more });
  const name = h('input', { value: c?.name ?? '', required: true, maxLength: 200 });
  const company = h('input', { value: c?.company ?? '', maxLength: 200 });
  const phones = area(c?.phones.join('\n') ?? '', 2, { inputMode: 'tel' }), emails = area(c?.emails.join('\n') ?? '', 2, { inputMode: 'email', autocapitalize: 'off' });
  const address = area(c?.address ?? '', 3), notes = area(c?.notes ?? '', 3);
  const born = h('input', { type: 'date', value: c?.birthday ?? '' });
  queueMicrotask(() => name.focus());
  return h('form.form', {
    onsubmit: (e) => {
      e.preventDefault();
      if (!name.value.trim()) return;
      done({ id: c?.id ?? crypto.randomUUID(), name: name.value.trim(), company: company.value.trim(), phones: lines(phones.value), emails: lines(emails.value), address: address.value.trim(), birthday: born.value, notes: notes.value.trim() });
    },
  }, h('h2', {}, c ? 'Edit contact' : 'New contact'), field('Name', name), field('Company', company), h('div.pair', {}, field('Phone numbers, one per line', phones), field('Email addresses, one per line', emails)),
  h('div.pair', {}, field('Address', address), field('Notes', notes)), field('Birthday', born),
  h('div.actions', {}, h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
});

let win = null;
export function openContacts() {
  if (win) return win.focus();
  let chosen = null;
  const list = h('div.side-list', { role: 'list' });
  const filter = h('input', { type: 'search', placeholder: 'Search contacts', 'aria-label': 'Search contacts', 'data-autofocus': '', oninput: () => draw() });
  const card = h('div.contact', {});
  const change = async (c) => {
    const next = await edit(c);
    if (!next) return;
    if (await attempt(async () => { await doc.update((d) => { d.items = [...d.items.filter((x) => x.id !== next.id), next]; }); return true; })) { chosen = next.id; draw(); }
  };
  const remove = async (c) => {
    if (await confirmBox({ title: `Delete “${c.name}”?`, buttons: [{ label: 'Delete', value: true, danger: true }] })) { chosen = null; attempt(() => doc.update((d) => { d.items = d.items.filter((x) => x.id !== c.id); })); }
  };
  const pick = h('input', { type: 'file', accept: '.vcf,text/vcard', multiple: true, hidden: true, onchange: () => attempt(async () => {
    const found = (await Promise.all([...pick.files].map(async (f) => readVcards(await f.text())))).flat();
    pick.value = '';
    if (!found.length) throw new Error('There are no contacts in that file');
    let added;
    await doc.update((d) => {
      const same = (c) => JSON.stringify([c.name, c.company, c.phones, c.emails]);
      const known = new Set(d.items.map(same));
      added = found.filter((c) => !known.has(same(c)) && known.add(same(c)));
      d.items.push(...added.map((c) => ({ ...c, id: crypto.randomUUID() })));
    });
    toast(`${added.length === 1 ? '1 contact' : `${added.length} contacts`} added${added.length < found.length ? `, ${found.length - added.length} already here` : ''}`);
  }) });
  const save = () => {
    const url = URL.createObjectURL(new Blob([writeVcards(doc.data.items)], { type: 'text/vcard' }));
    h('a', { href: url, download: 'contacts.vcf' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const more = iconButton('sliders', 'Import and export', () => {
    const r = more.getBoundingClientRect();
    menu(r.left, r.bottom + 4, [{ label: 'Import .vcf file…', run: () => pick.click() }, { label: 'Export all as .vcf', disabled: !doc.data.items.length, run: save }], more);
  });
  const draw = () => {
    const want = filter.value.trim().toLowerCase();
    const all = [...doc.data.items].sort((a, b) => a.name.localeCompare(b.name));
    const shown = all.filter((c) => [c.name, c.company, ...c.phones, ...c.phones.map((p) => p.replace(/\D/g, '')), ...c.emails, c.notes].join('\n').toLowerCase().includes(want));
    list.replaceChildren(...shown.map((c) => h('button', { type: 'button', className: c.id === chosen ? 'here' : '', onclick: () => { chosen = c.id; draw(); } }, h('strong', {}, c.name), c.company && c.company !== c.name && h('small', {}, c.company))),
      ...(shown.length ? [] : [h('p.empty', {}, want ? 'Nothing found.' : 'No contacts yet. Add one, or import a .vcf file from your phone or mail program.')]));
    const c = all.find((x) => x.id === chosen);
    content.classList.toggle('has-note', !!c);
    if (!c) return card.replaceChildren(h('p.empty', {}, 'Choose a contact.'));
    const part = (label, ...value) => h('div.contact-part', {}, h('small', {}, label), value);
    card.replaceChildren(h('header', {}, h('b.initials', { 'aria-hidden': 'true' }, initials(c.name)), h('div', {}, h('h2', {}, c.name), c.company && h('p', {}, c.company))),
      ...[c.phones.length > 0 && part('Phone', c.phones.map((p) => h('a', { href: `tel:${p.replace(/[^\d+*#,]/g, '')}` }, p))),
        c.emails.length > 0 && part('Email', c.emails.map((e) => h('a', { href: `mailto:${encodeURIComponent(e).replace('%40', '@')}` }, e))),
        c.address && part('Address', h('p', {}, c.address)), c.birthday && part('Birthday', h('p', {}, birthday(c.birthday))), c.notes && part('Notes', h('p', {}, c.notes))].filter(Boolean),
      h('div.presets', {}, h('button', { type: 'button', onclick: () => change(c) }, 'Edit'), h('button.danger', { type: 'button', onclick: () => remove(c) }, 'Delete')));
  };
  const handle = h('div.toolbar', {}, h('strong.heading', {}, 'Contacts'), more, iconButton('plus', 'New contact', () => change()));
  const content = h('div.split', {}, h('aside.places', {}, filter, list), handle, h('div.pane', {}, h('button.back', { type: 'button', onclick: () => { chosen = null; draw(); } }, '‹ Contacts'), card, pick));
  doc.addEventListener('change', draw);
  win = openWindow({ title: 'Contacts', app: 'contacts', width: 760, height: 500, handle, content, onClose: () => { win = null; doc.removeEventListener('change', draw); } });
  draw();
  attempt(() => doc.refresh());
}
