// Habits: tick off what you did each day, and see how long you've kept it up.
import { Doc } from './api.js';
import { h, iconButton, attempt, dialog, confirmBox } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { dateText, firstDay } from './dates.js';
import { addDays, weekday } from './when.js';
import { today } from './tasks.js';

export const doc = new Doc('habits', { items: [] }); // items: {id, name, goal: days a week, done: ['2026-12-23', …]}
const day = (k) => new Date(`${k}T12:00`);
const weekStart = (k, first) => addDays(k, -((weekday(k) - first + 7) % 7));
/** Days in a row for a daily habit, otherwise weeks in a row that reached the goal. Today and this week don't break it while they're still going. */
export function streak({ goal, done }, now, first = 1) {
  const did = new Set(done);
  let n = 0;
  if (goal >= 7) {
    let k = did.has(now) ? now : addDays(now, -1);
    for (; did.has(k); k = addDays(k, -1)) n++;
    return n;
  }
  const enough = (w) => Array.from({ length: 7 }, (_, i) => addDays(w, i)).filter((k) => did.has(k)).length >= goal;
  let w = weekStart(now, first);
  if (enough(w)) n++;
  for (w = addDays(w, -7); enough(w); w = addDays(w, -7)) n++;
  return n;
}
export const toggle = (id, k) => attempt(() => doc.update((d) => { const x = d.items.find((i) => i.id === id); if (x) x.done = x.done.includes(k) ? x.done.filter((y) => y !== k) : [...x.done, k].sort(); }));

const edit = (item) => dialog((done) => {
  const name = h('input', { value: item?.name ?? '', required: true, maxLength: 100, placeholder: 'Read for 20 minutes' });
  const goal = h('select', {}, [7, 6, 5, 4, 3, 2, 1].map((n) => h('option', { value: n, selected: n === (item?.goal ?? 7) }, n === 7 ? 'Every day' : n === 1 ? 'Once a week' : `${n} days a week`)));
  queueMicrotask(() => name.focus());
  return h('form.form', { onsubmit: (e) => { e.preventDefault(); if (name.value.trim()) done({ name: name.value.trim(), goal: Number(goal.value) }); } }, h('h2', {}, item ? 'Edit habit' : 'New habit'),
    h('label.field', {}, h('span', {}, 'What'), name), h('label.field', {}, h('span', {}, 'How often'), goal),
    h('div.actions', {}, item && h('button.danger.left', { type: 'button', onclick: () => done('remove') }, 'Delete'), h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
});
async function change(item) {
  const what = await edit(item);
  if (!what) return;
  if (what === 'remove') { if (await confirmBox({ title: `Delete “${item.name}” and its history?`, buttons: [{ label: 'Delete', value: true, danger: true }] })) attempt(() => doc.update((d) => { d.items = d.items.filter((i) => i.id !== item.id); })); return; }
  attempt(() => doc.update((d) => { if (item) Object.assign(d.items.find((i) => i.id === item.id) ?? {}, what); else d.items.push({ id: crypto.randomUUID(), ...what, done: [] }); }));
}

export const openHabits = appWindow('habits', () => {
  let back = 0; // weeks ago
  const body = h('div.habits', {});
  const title = h('strong.heading', {});
  const draw = () => {
    const now = today(), start = addDays(weekStart(now, firstDay()), -7 * back), days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    title.textContent = back ? `${dateText(day(days[0]), { month: 'short', day: 'numeric' })} – ${dateText(day(days[6]), { month: 'short', day: 'numeric' })}` : 'This week';
    next.disabled = !back;
    body.replaceChildren(...(doc.data.items.length ? [h('div.habit-row.head', {}, h('span', {}), days.map((k) => h('small', { className: k === now ? 'now' : '' }, dateText(day(k), { weekday: 'narrow' }), h('b', {}, String(Number(k.slice(8))))))),
      ...doc.data.items.map((i) => {
        const n = streak(i, now, firstDay()), month = i.done.filter((k) => k > addDays(now, -30) && k <= now).length;
        return h('div.habit-row', {}, h('button.plain', { type: 'button', 'aria-label': `Edit ${i.name}`, onclick: () => change(i) }, h('strong', {}, i.name), h('small', {}, `${n ? `${n} ${i.goal >= 7 ? (n === 1 ? 'day' : 'days') : n === 1 ? 'week' : 'weeks'} in a row, ` : ''}${month} in the last 30 days`)),
          days.map((k) => h('button.habit-day', { type: 'button', disabled: k > now, 'aria-pressed': i.done.includes(k), 'aria-label': `${i.name}, ${dateText(day(k), { weekday: 'long', day: 'numeric', month: 'long' })}`, onclick: () => toggle(i.id, k) }, i.done.includes(k) ? '✓' : '')));
      })] : [h('p.empty', {}, 'No habits yet. Add something you want to do regularly.')]));
  };
  const next = iconButton('forward', 'Next week', () => { back--; draw(); });
  const handle = h('div.toolbar.solo', {}, iconButton('back', 'Previous week', () => { back++; draw(); }), next, title, h('span.grow', {}), iconButton('plus', 'New habit', () => change()));
  const timer = setInterval(() => { if (last !== today()) { last = today(); draw(); } }, 30_000);
  let last = today();
  doc.addEventListener('change', draw);
  window.addEventListener('region-changed', draw);
  openWindow({ title: 'Habits', app: 'habits', width: 640, height: 440, handle, content: h('div.column.solid', {}, handle, body), onClose: () => { clearInterval(timer); doc.removeEventListener('change', draw); window.removeEventListener('region-changed', draw); } });
  draw();
  attempt(() => doc.refresh());
});
