// Budget: what came in, what went out, and how much is left in each category this month.
import { Doc } from './api.js';
import { h, iconButton, attempt, dialog, menu, promptBox, toast } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { dateText } from './dates.js';
import { currentLook } from './wallpaper.js';
import { today } from './tasks.js';

// Amounts are whole cents, so adding them up never goes wrong. Spending is below zero.
export const doc = new Doc('budget', { currency: '$', categories: ['Food', 'Home', 'Transport', 'Health', 'Fun', 'Other'].map((name) => ({ name, limit: 0 })), entries: [] });
export const money = (n) => `${n < 0 ? '−' : ''}${doc.data.currency}${(Math.abs(n) / 100).toLocaleString(currentLook().locale || undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "1,234.5" and "1.234,50" are both 123450; null if it isn't an amount. */
export function cents(text) {
  let t = text.replace(/[^\d.,]/g, '');
  const at = Math.max(t.lastIndexOf('.'), t.lastIndexOf(','));
  // The last mark is the decimal one, unless exactly three digits follow it.
  if (at >= 0 && (t.length - at - 1 !== 3 || (t.match(/[.,]/g).length === 1 && /^0?[.,]/.test(t)))) t = `${t.slice(0, at).replace(/[.,]/g, '')}.${t.slice(at + 1)}`;
  else t = t.replace(/[.,]/g, '');
  const n = Math.round(Number(t) * 100);
  return t && Number.isSafeInteger(n) && n > 0 ? n : null;
}
export const monthOf = (k) => { const all = doc.data.entries.filter((e) => e.date.startsWith(k)); const sum = (l) => l.reduce((n, e) => n + e.amount, 0); return { all, in: sum(all.filter((e) => e.amount > 0)), out: -sum(all.filter((e) => e.amount < 0)), spent: (cat) => -sum(all.filter((e) => e.cat === cat && e.amount < 0)) }; };

const edit = (item) => dialog((done) => {
  const amount = h('input', { value: item ? (Math.abs(item.amount) / 100).toFixed(2) : '', required: true, inputMode: 'decimal', placeholder: '0.00', oninput: () => amount.setCustomValidity('') }), date = h('input', { type: 'date', value: item?.date ?? today(), required: true });
  const kind = h('select', { onchange: () => { cat.disabled = kind.value === 'in'; } }, h('option', { value: 'out' }, 'Spent'), h('option', { value: 'in', selected: item?.amount > 0 }, 'Received'));
  const names = [...new Set([...doc.data.categories.map((c) => c.name), item?.cat].filter(Boolean))], cat = h('select', { disabled: item?.amount > 0 }, names.map((c) => h('option', { value: c, selected: c === (item?.cat ?? localStorage.getItem('budget-cat')) }, c)));
  const note = h('input', { value: item?.note ?? '', maxLength: 200, placeholder: 'What for' });
  const field = (l, el) => h('label.field', {}, h('span', {}, l), el);
  queueMicrotask(() => amount.focus());
  return h('form.form', { onsubmit: (e) => {
    e.preventDefault();
    const n = cents(amount.value);
    if (!n) { amount.setCustomValidity('Type an amount, such as 12.50'); return amount.reportValidity(); }
    if (kind.value === 'out') localStorage.setItem('budget-cat', cat.value);
    done({ id: item?.id ?? crypto.randomUUID(), date: date.value, amount: kind.value === 'in' ? n : -n, cat: kind.value === 'in' ? '' : cat.value, note: note.value.trim() });
  } }, h('h2', {}, item ? 'Edit' : 'New entry'), h('div.pair', {}, field('Kind', kind), field(`Amount (${doc.data.currency})`, amount)), h('div.pair', {}, field('Category', cat), field('Date', date)), field('Note', note),
  h('div.actions', {}, item && h('button.danger.left', { type: 'button', onclick: () => done('remove') }, 'Delete'), h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
});
async function change(item) {
  const what = await edit(item);
  if (what) attempt(() => doc.update((d) => { d.entries = d.entries.filter((e) => e.id !== (item ?? what).id); if (what !== 'remove') d.entries.push(what); }));
}

export const openBudget = appWindow('budget', () => {
  let month = today().slice(0, 7);
  const body = h('div.budget', {}), title = h('strong.heading', {});
  const move = (n) => { const [y, m] = month.split('-').map(Number), d = new Date(Date.UTC(y, m - 1 + n, 1)); month = d.toISOString().slice(0, 7); draw(); };
  const draw = () => {
    const m = monthOf(month), { categories } = doc.data, limits = categories.reduce((n, c) => n + c.limit, 0);
    title.textContent = dateText(new Date(`${month}-15T12:00`), { month: 'long', year: 'numeric' });
    const names = [...new Set([...categories.map((c) => c.name), ...m.all.map((e) => e.cat).filter(Boolean)])];
    const fact = (label, value, more) => h('div', {}, h('small', {}, label), h('strong', {}, value), more && h('small', {}, more));
    const entries = [...m.all].sort((a, b) => b.date.localeCompare(a.date));
    body.replaceChildren(h('div.budget-facts', {}, fact('Received', money(m.in)), fact('Spent', money(m.out), limits > 0 && `of ${money(limits)} planned`), fact('Difference', money(m.in - m.out))),
      h('h3', {}, 'Categories'), ...names.map((name) => {
        const limit = categories.find((c) => c.name === name)?.limit ?? 0, spent = m.spent(name), over = limit > 0 && spent > limit;
        return h('button.budget-cat', { type: 'button', className: `budget-cat${over ? ' over' : ''}`, onclick: () => setLimit(name, limit) }, h('span', {}, name), h('span', {}, limit ? `${money(spent)} of ${money(limit)}${over ? `, ${money(spent - limit)} over` : ''}` : money(spent)), limit > 0 && h('progress', { max: limit, value: Math.min(spent, limit), 'aria-label': name }));
      }), h('button', { type: 'button', onclick: addCategory }, 'Add a category'),
      h('h3', {}, 'Entries'), ...entries.map((e) => h('button.budget-row', { type: 'button', onclick: () => change(e) }, h('small', {}, dateText(new Date(`${e.date}T12:00`), { month: 'short', day: 'numeric' })), h('span', {}, e.note || e.cat || 'Received', e.note && e.cat && h('small', {}, e.cat)), h('b', { className: e.amount > 0 ? 'plus' : '' }, `${e.amount > 0 ? '+' : ''}${money(e.amount)}`))), ...(entries.length ? [] : [h('p.empty', {}, 'Nothing this month yet.')]));
  };
  async function setLimit(name, limit) {
    const t = await promptBox({ title: `Monthly limit for ${name} (0 for none)`, value: limit ? (limit / 100).toFixed(2) : '', button: 'Set' });
    if (t === null || t === undefined) return;
    const n = cents(t) ?? 0;
    attempt(() => doc.update((d) => { const c = d.categories.find((x) => x.name === name); if (c) c.limit = n; else d.categories.push({ name, limit: n }); }));
  }
  async function addCategory() { const name = (await promptBox({ title: 'New category', any: true, button: 'Add' }))?.trim().slice(0, 40); if (name && !doc.data.categories.some((c) => c.name === name)) attempt(() => doc.update((d) => { d.categories.push({ name, limit: 0 }); })); }
  function save() {
    // A leading = + - or @ would run as a formula in a spreadsheet.
    const q = (t) => `"${(/^[=+\-@\t]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
    const rows = [...doc.data.entries].sort((a, b) => a.date.localeCompare(b.date)).map((e) => [e.date, (e.amount / 100).toFixed(2), q(e.cat), q(e.note)].join(','));
    const url = URL.createObjectURL(new Blob([`\ufeffDate,Amount,Category,Note\n${rows.join('\n')}\n`], { type: 'text/csv' }));
    h('a', { href: url, download: 'budget.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  const more = iconButton('sliders', 'Options', () => { const r = more.getBoundingClientRect(); menu(r.left, r.bottom + 4, [
    { label: 'Currency sign…', run: async () => { const c = (await promptBox({ title: 'Currency sign', any: true, value: doc.data.currency, button: 'Use' }))?.trim().slice(0, 5); if (c) attempt(() => doc.update((d) => { d.currency = c; })); } },
    { label: 'Remove a category…', run: () => { const free = doc.data.categories; menu(r.left, r.bottom + 4, free.map((c) => ({ label: c.name, run: async () => { await attempt(() => doc.update((d) => { d.categories = d.categories.filter((x) => x.name !== c.name); })); toast('Removed. Entries that used it are kept.'); } })), more); }, disabled: doc.data.categories.length < 2 },
    { label: 'Export all as .csv', disabled: !doc.data.entries.length, run: save }], more); });
  const handle = h('div.toolbar.solo', {}, iconButton('back', 'Previous month', () => move(-1)), iconButton('forward', 'Next month', () => move(1)), title, h('span.grow', {}), more, iconButton('plus', 'New entry', () => change()));
  doc.addEventListener('change', draw);
  window.addEventListener('region-changed', draw);
  openWindow({ title: 'Budget', app: 'budget', width: 560, height: 620, handle, content: h('div.column.solid', {}, handle, body), onClose: () => { doc.removeEventListener('change', draw); window.removeEventListener('region-changed', draw); } });
  draw();
  attempt(() => doc.refresh());
});
