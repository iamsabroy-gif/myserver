// Small cards on the desktop: calendar, tasks and how the server is doing.
import { api, formatSize } from './api.js';
import { h, menu, attempt } from './ui.js';
import { currentLook } from './wallpaper.js';
import { saveLook } from './prefs.js';
import { dateText, firstDay } from './dates.js';
import * as calendar from './calendar.js';
import * as tasks from './tasks.js';
import * as clocks from './clock.js';
import * as habits from './habits.js';
import * as budget from './budget.js';
import * as news from './news.js';
import { openImages } from './apps.js';
import { showThumb } from './thumbs.js';

export const WIDGETS = { calendar: 'Calendar', tasks: 'Tasks', server: 'Server status', clock: 'Clock', habits: 'Habits', budget: 'Budget', news: 'News', photo: 'Photo of the day' };
export const widgetsOn = () => currentLook().widgets ?? ['calendar', 'tasks', 'server'];
export const toggleWidget = (id) => saveLook({ widgets: Object.keys(WIDGETS).filter((w) => (w === id) !== widgetsOn().includes(w)) });
const settings = (pane) => window.dispatchEvent(new CustomEvent('open-settings', { detail: pane }));

function month(el) {
  const now = new Date(), day = calendar.key(now), week0 = firstDay();
  const lead = (new Date(now.getFullYear(), now.getMonth(), 1).getDay() - week0 + 7) % 7;
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const { events } = calendar.doc.data;
  const today = events.filter((e) => calendar.occurs(e, day)).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
  const cell = (n) => {
    const k = `${day.slice(0, 8)}${String(n).padStart(2, '0')}`;
    return h('span', { className: `${k === day ? 'today' : ''}${events.some((e) => calendar.occurs(e, k)) ? ' planned' : ''}` }, String(n));
  };
  el.replaceChildren(h('button.widget-head', { type: 'button', onclick: calendar.openCalendar }, h('strong', {}, dateText(now, { weekday: 'long' })), dateText(now, { day: 'numeric', month: 'long' })),
    h('div.mini', { 'aria-hidden': 'true' }, Array.from({ length: 7 }, (_, i) => h('b', {}, dateText(new Date(2026, 1, 1 + week0 + i), { weekday: 'narrow' }))), Array.from({ length: lead }, () => h('span', {})), Array.from({ length: days }, (_, i) => cell(i + 1))),
    ...today.slice(0, 3).map((e) => h('p', {}, h('small', {}, e.start ? calendar.clock(e.start) : 'All day'), e.title)), ...(today.length > 3 ? [h('p', {}, h('small', {}, `and ${today.length - 3} more`))] : []));
}
function todo(el) {
  const open = tasks.doc.data.tasks.filter((t) => !t.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  const day = tasks.today();
  el.replaceChildren(h('button.widget-head', { type: 'button', onclick: tasks.openTasks }, h('strong', {}, 'Tasks'), open.length ? `${open.length} to do` : ''),
    ...open.slice(0, 5).map((t) => h('label', {}, h('input', { type: 'checkbox', onchange: () => attempt(() => tasks.doc.update((d) => { const x = d.tasks.find((y) => y.id === t.id); if (x) x.done = true; })) }),
      h('span', {}, t.text), t.due && t.due <= day && h('small', { className: t.due < day ? 'late' : '' }, t.due < day ? 'Overdue' : 'Today'))),
    ...(open.length ? [] : [h('p', {}, h('small', {}, 'Nothing to do.'))]));
}

const head = (run, name, more) => h('button.widget-head', { type: 'button', onclick: () => run() }, h('strong', {}, name), more);
const line = (text) => h('p', {}, h('small', {}, text));
function time(el) {
  const now = new Date(), show = (timeZone) => { try { return dateText(now, { hour: 'numeric', minute: '2-digit', timeZone }); } catch { return ''; } };
  el.replaceChildren(head(clocks.openClock, 'Clock'), h('div.widget-time', {}, show()), ...clocks.doc.data.zones.slice(0, 4).map((z) => h('div.widget-meter', {}, h('span', {}, String(z.name ?? z.zone ?? z).split('/').at(-1).replace(/_/g, ' ')), h('small', {}, show(z.zone ?? z)))));
}
function habit(el) {
  const now = tasks.today(), { items } = habits.doc.data;
  el.replaceChildren(head(habits.openHabits, 'Habits', items.length ? `${items.filter((i) => i.done.includes(now)).length} of ${items.length}` : ''),
    ...items.slice(0, 6).map((i) => h('label', {}, h('input', { type: 'checkbox', checked: i.done.includes(now), onchange: () => habits.toggle(i.id, now) }), h('span', {}, i.name))), ...(items.length ? [] : [line('No habits yet.')]));
}
function spending(el) {
  const m = budget.monthOf(tasks.today().slice(0, 7)), limit = budget.doc.data.categories.reduce((n, c) => n + c.limit, 0);
  el.replaceChildren(head(budget.openBudget, 'Budget', 'This month'), h('div.widget-meter', {}, h('span', {}, 'Spent'), h('small', {}, limit ? `${budget.money(m.out)} of ${budget.money(limit)}` : budget.money(m.out)), limit > 0 && h('progress', { max: limit, value: Math.min(m.out, limit), 'aria-label': 'Spent' })), h('div.widget-meter', {}, h('span', {}, 'Received'), h('small', {}, budget.money(m.in))));
}
function headlines(el) {
  const list = news.latest(4);
  el.replaceChildren(head(news.openNews, 'News'), ...list.map((a) => h('button.widget-line', { type: 'button', onclick: () => news.showArticle(a) }, a.title)), ...(list.length ? [] : [line(news.doc.data.feeds.length ? 'Nothing new.' : 'Add a site in News.')]));
}
async function photo(el) {
  const all = (await api.get('/api/media?kind=image').catch(() => [])).filter((p) => !/\.svg$/i.test(p.name)).sort((a, b) => a.path.localeCompare(b.path));
  // The same one all day, on every device.
  const pick = all.length && all[[...tasks.today()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % all.length];
  if (pick && el.dataset.path === pick.path) return;
  el.dataset.path = pick ? pick.path : '';
  el.classList.toggle('widget-photo', !!pick);
  el.replaceChildren(pick ? h('button', { type: 'button', 'aria-label': `Open ${pick.name}`, onclick: () => openImages(pick, all) }, showThumb(h('img', { alt: '', draggable: false }), pick, () => {})) : line('No photos yet.'));
}
const MORE = { clock: [time, clocks.doc], habits: [habit, habits.doc], budget: [spending, budget.doc], news: [headlines, news.doc], photo: [photo] };

export function startWidgets() {
  const el = document.getElementById('widgets');
  const cards = {};
  const server = { set: () => {} };
  const make = (id) => {
    const card = h('section.widget', { 'aria-label': WIDGETS[id], oncontextmenu: (e) => { e.preventDefault(); menu(e.clientX, e.clientY, [{ label: `Hide ${WIDGETS[id]}`, run: () => toggleWidget(id) }, { label: 'Choose widgets…', run: () => settings('dock') }]); } });
    if (id === 'server') {
      const meter = (name) => { const bar = h('progress', { max: 1, value: 0, 'aria-label': name }), text = h('small', {}); return { el: h('div.widget-meter', {}, h('span', {}, name), text, bar), set: (v, t) => { bar.value = v; text.textContent = t; } }; };
      const cpu = meter('Processor'), memory = meter('Memory'), disk = meter('Disk');
      card.append(h('button.widget-head', { type: 'button', onclick: () => settings('about') }, h('strong', {}, 'Server')), cpu.el, memory.el, disk.el);
      server.set = (s) => {
        cpu.set(s.load, `${Math.round(s.load * 100)}%`);
        memory.set(s.memory.used / s.memory.total, `${Math.round((s.memory.used / s.memory.total) * 100)}%`);
        disk.set(1 - s.disk.free / s.disk.total, `${formatSize(s.disk.free)} free`);
      };
    }
    return card;
  };
  const paint = () => {
    if (cards.calendar) month(cards.calendar);
    if (cards.tasks) todo(cards.tasks);
    for (const [id, [draw]] of Object.entries(MORE)) if (cards[id]) draw(cards[id]);
  };
  const showing = () => el.offsetParent !== null || getComputedStyle(el).display !== 'none';
  let polling;
  const poll = async () => {
    clearTimeout(polling);
    if (cards.server && showing() && !document.hidden && !document.querySelector('.sign-in')) {
      const s = await api.get('/api/system').catch(() => null);
      if (s) server.set(s);
    }
    clearTimeout(polling);
    polling = setTimeout(poll, 10_000);
  };
  // What the extra widgets show is loaded only when they're on.
  const fresh = async () => {
    if (document.hidden || document.querySelector('.sign-in')) return;
    await Promise.all(Object.entries(MORE).map(([id, [, doc]]) => cards[id] && doc?.refresh().catch(() => {})));
    if (cards.news) news.refresh();
  };
  let before = '';
  const arrange = () => {
    const on = widgetsOn();
    if (on.join() !== before) {
      before = on.join();
      for (const id of Object.keys(cards)) delete cards[id];
      for (const id of on) if (Object.hasOwn(WIDGETS, id)) cards[id] = make(id);
      el.replaceChildren(...Object.values(cards));
      document.documentElement.classList.toggle('has-widgets', Object.keys(cards).length > 0);
      poll();
      fresh();
    }
    paint();
  };
  el.hidden = false;
  arrange();
  for (const e of ['look-changed', 'region-changed']) window.addEventListener(e, arrange);
  for (const d of [calendar.doc, tasks.doc]) d.addEventListener('change', paint);
  for (const [id, [draw, doc]] of Object.entries(MORE)) doc?.addEventListener('change', () => cards[id] && draw(cards[id]));
  news.onNews(() => cards.news && headlines(cards.news));
  window.addEventListener('files-changed', () => cards.photo && photo(cards.photo));
  setInterval(() => cards.clock && time(cards.clock), 5000);
  setInterval(fresh, 5 * 60_000);
  document.addEventListener('visibilitychange', fresh);
  let day = tasks.today();
  setInterval(() => { if (day !== tasks.today()) { day = tasks.today(); paint(); } }, 20_000);
}
