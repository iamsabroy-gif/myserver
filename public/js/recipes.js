// Recipes: write your own or bring one in from a web page, and change how many it's for.
import { api, Doc } from './api.js';
import { h, iconButton, attempt, dialog, toast, promptBox, confirmBox } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import * as tasks from './tasks.js';

const doc = new Doc('recipes', { items: [] }); // {id, name, serves, minutes, ingredients: [], steps: [], notes, source}
const lines = (v) => v.split('\n').map((l) => l.trim()).filter(Boolean);
const PARTS = { '½': 1 / 2, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 1 / 4, '¾': 3 / 4, '⅕': 1 / 5, '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8 };
const amount = (t) => { const m = /^(\d+)\s+(\d+)\/(\d+)$|^(\d+)\/(\d+)$|^(\d*)\s*([½⅓⅔¼¾⅕⅛⅜⅝⅞])$|^(\d+(?:[.,]\d+)?)$/.exec(t); return m[1] ? +m[1] + m[2] / m[3] : m[4] ? m[4] / m[5] : m[7] ? Number(m[6] || 0) + PARTS[m[7]] : Number(m[8].replace(',', '.')); };
const say = (n) => {
  const whole = Math.floor(n + 0.02), rest = n - whole;
  if (rest < 0.03) return String(whole);
  const part = Object.entries(PARTS).find(([, v]) => Math.abs(v - rest) < 0.02);
  return part && n < 20 ? `${whole || ''}${part[0]}` : String(Math.round(n * (n < 10 ? 100 : 1)) / (n < 10 ? 100 : 1));
};
/** "1 1/2 cups flour" times 2 is "3 cups flour". Only the amount at the start changes, or both ends of "2-3 eggs". */
export function scaled(line, times) {
  const N = '(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d*\\s*[½⅓⅔¼¾⅕⅛⅜⅝⅞]|\\d+(?:[.,]\\d+)?)';
  if (times === 1) return line;
  return line.replace(new RegExp(`^(${N})(?:(\\s*[-–]\\s*)(${N}))?`), (_, a, dash, b) => say(amount(a.trim()) * times) + (b ? dash + say(amount(b.trim()) * times) : ''));
}
const minutes = (t) => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/.exec(t ?? ''); return m ? (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0; };
const text = (v) => new DOMParser().parseFromString(String(v ?? ''), 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
/** The recipe a web page describes for search engines, or null. */
export function fromPage(html, url) {
  const page = new DOMParser().parseFromString(html, 'text/html'), all = [];
  const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if ([v['@type']].flat().includes('Recipe')) all.push(v); else { walk(v['@graph']); walk(v.mainEntity); } } };
  for (const s of page.querySelectorAll('script[type="application/ld+json"]')) { try { walk(JSON.parse(s.textContent)); } catch { /* some pages have broken ones */ } }
  const r = all[0];
  if (!r) return null;
  const steps = (v) => (typeof v === 'string' ? v.split(/\n+|(?<=<\/p>)/).map(text) : Array.isArray(v) ? v.flatMap(steps) : v?.itemListElement ? steps(v.itemListElement) : [text(v?.text ?? v?.name)]).filter(Boolean);
  return { name: text(r.name).slice(0, 200) || 'Recipe', serves: Number(/\d+/.exec([r.recipeYield].flat().join(' '))?.[0]) || 4, minutes: minutes(r.totalTime) || minutes(r.prepTime) + minutes(r.cookTime), ingredients: [r.recipeIngredient ?? r.ingredients ?? []].flat().map(text).filter(Boolean), steps: steps(r.recipeInstructions), notes: '', source: url };
}

const edit = (r) => dialog((done) => {
  const field = (label, el) => h('label.field', {}, h('span', {}, label), el);
  const name = h('input', { value: r?.name ?? '', required: true, maxLength: 200 }), serves = h('input', { type: 'number', min: 1, max: 100, value: r?.serves ?? 4, required: true }), time = h('input', { type: 'number', min: 0, max: 9999, value: r?.minutes || '' });
  const ingredients = h('textarea', { rows: 8, value: r?.ingredients.join('\n') ?? '', placeholder: '200 g flour\n2 eggs' }), steps = h('textarea', { rows: 8, value: r?.steps.join('\n') ?? '' }), notes = h('textarea', { rows: 2, value: r?.notes ?? '' });
  queueMicrotask(() => name.focus());
  return h('form.form.wide-form', { onsubmit: (e) => { e.preventDefault(); if (name.value.trim()) done({ id: r?.id ?? crypto.randomUUID(), name: name.value.trim(), serves: Number(serves.value), minutes: Number(time.value) || 0, ingredients: lines(ingredients.value), steps: lines(steps.value), notes: notes.value.trim(), source: r?.source ?? '' }); } },
    h('h2', {}, r?.id ? 'Edit recipe' : 'New recipe'), field('Name', name), h('div.pair', {}, field('For how many', serves), field('Minutes', time)), h('div.pair', {}, field('Ingredients, one per line', ingredients), field('Steps, one per line', steps)), field('Notes', notes),
    h('div.actions', {}, h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
});

export const openRecipes = appWindow('recipes', () => {
  let chosen = null, serves = null;
  const list = h('div.side-list', {}), card = h('div.recipe', {});
  const filter = h('input', { type: 'search', placeholder: 'Search recipes', 'aria-label': 'Search recipes', 'data-autofocus': '', oninput: () => draw() });
  const change = async (r) => { const next = await edit(r); if (next && (await attempt(async () => { await doc.update((d) => { const i = d.items.findIndex((x) => x.id === next.id); if (i < 0) d.items.push(next); else d.items[i] = next; }); return true; }))) { chosen = next.id; serves = null; draw(); } };
  const bring = async () => {
    const url = await promptBox({ title: 'Address of a page with a recipe', any: true, button: 'Get recipe' });
    if (!url) return;
    const note = toast('Reading the page…', { stay: true });
    const r = await attempt(async () => { const p = await api.post('/api/feed', { url: /^https?:/i.test(url) ? url : `https://${url}` }); const found = fromPage(p.text, p.url); if (!found) throw new Error('No recipe was found on that page. You can still copy it over by hand.'); return found; });
    note.remove();
    if (r) change(r);
  };
  const shop = (r, times) => attempt(async () => {
    await tasks.doc.refresh();
    await tasks.doc.update((d) => {
      let l = d.lists.find((x) => x.name === 'Shopping');
      if (!l) d.lists.push(l = { id: crypto.randomUUID(), name: 'Shopping' });
      for (const i of r.ingredients) d.tasks.push({ id: crypto.randomUUID(), text: scaled(i, times).slice(0, 500), due: '', done: false, list: l.id });
    });
    toast('Added to the Shopping list in Tasks', { action: { label: 'Show', run: tasks.openTasks } });
  });
  const draw = () => {
    const want = filter.value.trim().toLowerCase(), all = [...doc.data.items].sort((a, b) => a.name.localeCompare(b.name));
    const shown = all.filter((r) => [r.name, ...r.ingredients, r.notes].join('\n').toLowerCase().includes(want));
    list.replaceChildren(...shown.map((r) => h('button', { type: 'button', className: r.id === chosen ? 'here' : '', onclick: () => { chosen = r.id; serves = null; draw(); } }, h('strong', {}, r.name), h('small', {}, [r.minutes > 0 && `${r.minutes} min`, `for ${r.serves}`].filter(Boolean).join(', ')))),
      ...(shown.length ? [] : [h('p.empty', {}, want ? 'Nothing found.' : 'No recipes yet.')]));
    const r = all.find((x) => x.id === chosen);
    content.classList.toggle('has-note', !!r);
    if (!r) return card.replaceChildren(h('p.empty', {}, 'Choose a recipe.'));
    const n = serves ?? r.serves, times = n / r.serves, step = (by) => () => { serves = Math.max(1, n + by); draw(); };
    const had = new Set([...card.querySelectorAll('input:checked')].map((i) => i.value));
    card.replaceChildren(...[h('h2', {}, r.name), h('div.recipe-facts', {}, r.minutes > 0 && h('span', {}, `${r.minutes} min`), h('span.serves', {}, iconButton('min', 'For fewer', step(-1)), `For ${n}`, iconButton('plus', 'For more', step(1))), r.source && h('a', { href: /^https?:/.test(r.source) ? r.source : undefined, target: '_blank', rel: 'noopener noreferrer' }, 'Original page')),
      h('h3', {}, 'Ingredients'), h('ul.recipe-list', {}, r.ingredients.map((i) => h('li', {}, h('label', {}, h('input', { type: 'checkbox', value: `${r.id}${i}`, checked: had.has(`${r.id}${i}`) }), h('span', {}, scaled(i, times)))))),
      r.ingredients.length > 0 && h('button', { type: 'button', onclick: () => shop(r, times) }, 'Add to shopping list'),
      h('h3', {}, 'Steps'), h('ol', {}, r.steps.map((s) => h('li', {}, s))), r.notes && h('h3', {}, 'Notes'), r.notes && h('p', {}, r.notes),
      h('div.presets', {}, h('button', { type: 'button', onclick: () => change(r) }, 'Edit'), h('button.danger', { type: 'button', onclick: async () => { if (await confirmBox({ title: `Delete “${r.name}”?`, buttons: [{ label: 'Delete', value: true, danger: true }] })) { chosen = null; attempt(() => doc.update((d) => { d.items = d.items.filter((x) => x.id !== r.id); })); } } }, 'Delete'))].filter(Boolean));
  };
  const handle = h('div.toolbar', {}, h('strong.heading', {}, 'Recipes'), iconButton('download', 'Get one from a web page', bring), iconButton('plus', 'New recipe', () => change()));
  const content = h('div.split', {}, h('aside.places', {}, filter, list), handle, h('div.pane', {}, h('button.back', { type: 'button', onclick: () => { chosen = null; draw(); } }, '‹ Recipes'), card));
  doc.addEventListener('change', draw);
  openWindow({ title: 'Recipes', app: 'recipes', width: 820, height: 580, handle, content, onClose: () => doc.removeEventListener('change', draw) });
  draw();
  attempt(() => doc.refresh());
});
