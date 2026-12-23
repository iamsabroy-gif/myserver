// Small cards on the desktop: calendar, tasks and how the server is doing.
import { api, formatSize } from './api.js';
import { h, menu, attempt } from './ui.js';
import { currentLook } from './wallpaper.js';
import { saveLook } from './prefs.js';
import { dateText, firstDay } from './dates.js';
import * as calendar from './calendar.js';
import * as tasks from './tasks.js';

export const WIDGETS = { calendar: 'Calendar', tasks: 'Tasks', server: 'Server status' };
export const widgetsOn = () => currentLook().widgets ?? Object.keys(WIDGETS);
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
    }
    paint();
  };
  el.hidden = false;
  arrange();
  for (const e of ['look-changed', 'region-changed']) window.addEventListener(e, arrange);
  for (const d of [calendar.doc, tasks.doc]) d.addEventListener('change', paint);
  let day = tasks.today();
  setInterval(() => { if (day !== tasks.today()) { day = tasks.today(); paint(); } }, 20_000);
}
