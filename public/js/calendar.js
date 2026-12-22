import { Doc } from './api.js';
import { h, iconButton, attempt, dialog } from './ui.js';
import { openWindow } from './wm.js';
import { dateText, firstDay } from './dates.js';

export const doc = new Doc('calendar', { events: [] });
const pad = (n) => String(n).padStart(2, '0');
// Days are plain "2026-12-22" text throughout, so time zones can't shift them.
export const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const REPEATS = { none: 'Never', daily: 'Every day', weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' };

/** Does this event fall on this day? Repeats on the 31st use the last day of shorter months. */
export function occurs(ev, k) {
  if (k === ev.date) return true;
  if (k < ev.date || !ev.repeat || ev.repeat === 'none') return false;
  if (ev.repeat === 'daily') return true;
  const a = parse(ev.date), b = parse(k);
  if (ev.repeat === 'weekly') return a.getDay() === b.getDay();
  if (ev.repeat === 'yearly' && a.getMonth() !== b.getMonth()) return false;
  const last = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate();
  return b.getDate() === Math.min(a.getDate(), last);
}

export const clock = (t) => dateText(new Date(`2000-01-01T${t}`), { hour: 'numeric', minute: '2-digit' });
export const REMINDERS = { '': 'As set in Settings', none: 'None', 0: 'When it starts', 5: '5 minutes before', 10: '10 minutes before', 30: '30 minutes before', 60: '1 hour before', 1440: '1 day before' };

const field = (label, el) => h('label.field', {}, h('span', {}, label), el);
async function edit(ev, isNew) {
  const what = await dialog((done) => {
    const title = h('input', { value: ev.title, required: true, maxLength: 200 });
    const date = h('input', { type: 'date', value: ev.date, required: true });
    const start = h('input', { type: 'time', value: ev.start ?? '' });
    const end = h('input', { type: 'time', value: ev.end ?? '' });
    const repeat = h('select', {}, Object.entries(REPEATS).map(([v, l]) => h('option', { value: v, selected: v === (ev.repeat ?? 'none') }, l)));
    const remind = h('select', {}, ['', 'none', '0', '5', '10', '30', '60', '1440'].map((v) => h('option', { value: v, selected: v === (ev.remind ?? '') }, REMINDERS[v])));
    const notes = h('textarea', { rows: 3, value: ev.notes ?? '' });
    queueMicrotask(() => title.focus());
    const check = () => end.setCustomValidity(end.value && !start.value ? 'Add a start time too' : end.value && end.value < start.value ? 'The end is before the start' : '');
    start.oninput = end.oninput = check;
    return h('form.form', {
      onsubmit: (e) => {
        e.preventDefault();
        done({ save: { ...ev, title: title.value.trim() || 'Untitled', date: date.value, start: start.value, end: end.value, repeat: repeat.value, remind: remind.value, notes: notes.value } });
      },
    }, h('h2', {}, isNew ? 'New event' : 'Edit event'), field('Title', title), field('Date', date),
    h('div.pair', {}, field('Starts', start), field('Ends', end)), h('div.pair', {}, field('Repeat', repeat), field('Reminder', remind)), field('Notes', notes),
    h('div.actions', {}, !isNew && h('button.danger.left', { type: 'button', onclick: () => done({ remove: true }) }, ev.repeat && ev.repeat !== 'none' ? 'Delete all repeats' : 'Delete'),
      h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
  });
  if (!what) return;
  await attempt(() => doc.update((d) => {
    const i = d.events.findIndex((e) => e.id === ev.id);
    if (what.remove) { if (i >= 0) d.events.splice(i, 1); }
    else if (i >= 0) d.events[i] = what.save;
    else d.events.push(what.save);
  }));
}

let win = null;
export function openCalendar() {
  if (win) return win.focus();
  let shown = new Date();
  shown.setDate(1);
  const heading = h('strong.heading', {});
  const grid = h('div.month', {});
  const add = (date) => edit({ id: crypto.randomUUID(), title: '', date, start: '', end: '', repeat: 'none', notes: '' }, true);
  const move = (n) => { shown = new Date(shown.getFullYear(), shown.getMonth() + n, 1); draw(); };
  const draw = () => {
    const week0 = firstDay();
    const now = key(new Date());
    heading.textContent = dateText(shown, { month: 'long', year: 'numeric' });
    const lead = (shown.getDay() - week0 + 7) % 7;
    const days = new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate();
    const cells = Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => new Date(shown.getFullYear(), shown.getMonth(), i - lead + 1));
    grid.replaceChildren(
      ...cells.slice(0, 7).map((d) => h('div.dow', {}, dateText(d, { weekday: 'short' }))),
      ...cells.map((d) => {
        const k = key(d);
        const events = doc.data.events.filter((e) => occurs(e, k)).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
        return h('div', { className: `day${d.getMonth() !== shown.getMonth() ? ' other' : ''}${k === now ? ' today' : ''}`, onclick: (e) => e.target.closest('.event') || add(k) },
          h('button.num', { type: 'button', 'aria-label': `Add an event on ${dateText(d, { dateStyle: 'full' })}` }, String(d.getDate())),
          events.map((ev) => h('button.event', { type: 'button', title: ev.notes || ev.title, onclick: () => edit(ev) }, ev.start && h('span', {}, clock(ev.start)), ev.title)));
      }));
  };
  const handle = h('div.toolbar.solo', {}, heading, iconButton('back', 'Previous month', () => move(-1)),
    h('button', { type: 'button', onclick: () => { shown = new Date(); shown.setDate(1); draw(); } }, 'Today'), iconButton('forward', 'Next month', () => move(1)),
    iconButton('plus', 'New event', () => add(key(new Date()))));
  doc.addEventListener('change', draw);
  window.addEventListener('region-changed', draw);
  win = openWindow({
    title: 'Calendar', app: 'calendar', width: 860, height: 620, handle, content: h('div.column.solid', {}, handle, grid),
    onClose: () => { win = null; doc.removeEventListener('change', draw); window.removeEventListener('region-changed', draw); },
  });
  draw();
  attempt(() => doc.load());
}
