// Notifications: calendar and task reminders, messages from installed apps, and
// the panel behind the clock. Reminders need the desktop open in some tab.
import { h, picture, toast } from './ui.js';
import { currentLook } from './wallpaper.js';
import { api } from './api.js';
import { deviceLook, mainVolume } from './prefs.js';
import { between, dateText } from './dates.js';
import * as calendar from './calendar.js';
import * as tasks from './tasks.js';

export const SOUNDS = {
  chime: { name: 'Chime', notes: [[880, 0, 0.5], [1318.5, 0.12, 0.7]], type: 'sine' },
  drop: { name: 'Drop', notes: [[700, 0, 0.16, 280]], type: 'sine' },
  pluck: { name: 'Pluck', notes: [[587.3, 0, 0.3]], type: 'triangle' },
  knock: { name: 'Knock', notes: [[190, 0, 0.09, 90], [190, 0.15, 0.09, 90]], type: 'triangle' },
};
let ctx;
export function playSound(id = currentLook().sound ?? 'chime') {
  const s = Object.hasOwn(SOUNDS, id) && SOUNDS[id];
  const volume = mainVolume() * (currentLook().alertVolume ?? 0.7);
  if (!s || !volume) return;
  ctx ??= new AudioContext();
  ctx.resume();
  for (const [hz, at, length, slideTo] of s.notes) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + 0.02 + at;
    o.type = s.type;
    o.frequency.setValueAtTime(hz, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + length);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume * 0.4, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + length + 0.05);
  }
}

export function quiet() {
  const l = currentLook();
  return !!l.quiet || (!!l.quietAuto && between(l.quietFrom ?? '22:00', l.quietTo ?? '07:00'));
}

let history = [];
try { history = JSON.parse(localStorage.getItem('notices')) ?? []; } catch { /* start fresh */ }
const keep = (list) => {
  history = list.slice(0, 40);
  localStorage.setItem('notices', JSON.stringify(history));
  window.dispatchEvent(new Event('notices-changed'));
};

/** app decides whether it's muted; run opens whatever the notification is about. */
export function notify({ app, title, body = '', run }) {
  if (currentLook().muted?.includes(app)) return;
  keep([{ app, title, body, at: Date.now() }, ...history]);
  if (quiet()) return;
  toast(body ? `${title}: ${body}` : title, run && { action: { label: 'Show', run } });
  playSound();
  if (document.hidden && deviceLook().desktopAlerts && window.Notification?.permission === 'granted') {
    const n = new Notification(title, { body, icon: '/favicon.svg' });
    n.onclick = () => { window.focus(); n.close(); run?.(); };
  }
}

const MIN = 60_000;
const at = (day, time) => new Date(`${day}T${time}`).getTime();
/** Everything to be reminded of after `from` and up to `to` (both in ms). */
export function reminders(events, todo, from, to, look = {}) {
  const out = [];
  const morning = look.remindAt ?? '09:00';
  if (look.remindEvents !== false) {
    for (const ev of events) {
      const lead = ev.remind === 'none' ? null : Number(ev.remind || (look.remindBefore ?? 10));
      if (lead === null) continue;
      // Look at each day an event could be on and still be announced now.
      const last = calendar.key(new Date(to + lead * MIN));
      for (let d = new Date(from); calendar.key(d) <= last; d.setDate(d.getDate() + 1)) {
        const day = calendar.key(d);
        if (!calendar.occurs(ev, day)) continue;
        // All-day events are announced in the morning, that day or the day before.
        const when = ev.start ? at(day, ev.start) - lead * MIN : at(day, morning) - (lead >= 1440 ? 1440 * MIN : 0);
        if (when > from && when <= to) out.push({ app: 'calendar', title: ev.title, body: ev.start ? dateText(at(day, ev.start), { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : dateText(at(day, morning), { weekday: 'long', month: 'short', day: 'numeric' }) });
      }
    }
  }
  if (look.remindTasks !== false) {
    for (const t of todo) {
      if (t.done || !t.due) continue;
      const when = at(t.due, morning);
      if (when > from && when <= to) out.push({ app: 'tasks', title: t.text, body: 'Due today' });
    }
  }
  return out;
}

const RUN = { calendar: calendar.openCalendar, tasks: tasks.openTasks, backup: () => window.dispatchEvent(new CustomEvent('open-settings', { detail: 'backup' })) };
function check() {
  if (document.documentElement.classList.contains('locked') || document.querySelector('.sign-in')) return;
  const now = Date.now();
  // Shared by all tabs, so only one of them speaks up. Anything missed in the
  // last 12 hours is still announced.
  const from = Math.max(Number(localStorage.getItem('reminded')) || now - MIN, now - 12 * 60 * MIN);
  localStorage.setItem('reminded', now);
  for (const r of reminders(calendar.doc.data.events, tasks.doc.data.tasks, from, now, currentLook())) notify({ ...r, run: RUN[r.app] });
}
/** Say so once when an automatic backup fails, since nobody would notice otherwise. */
async function checkBackups() {
  if (document.querySelector('.sign-in')) return;
  const s = await api.get('/api/system/backups').catch(() => null);
  if (!s?.error || !s.every || localStorage.getItem('backup-error') === String(s.tried)) return;
  localStorage.setItem('backup-error', s.tried);
  notify({ app: 'backup', title: 'Automatic backup failed', body: s.error, run: RUN.backup });
}
export async function startReminders() {
  checkBackups();
  setInterval(checkBackups, 30 * MIN);
  const refresh = () => Promise.all([calendar.doc.refresh(), tasks.doc.refresh()]).catch(() => {});
  await refresh();
  check();
  setInterval(check, 15_000);
  setInterval(() => !document.documentElement.classList.contains('locked') && !document.querySelector('.sign-in') && refresh(), 5 * MIN);
}

/** Contents of the panel that opens from the clock. */
export function noticePanel(close) {
  const el = h('div.notices', {});
  const draw = () => {
    const day = tasks.today();
    const events = calendar.doc.data.events.filter((e) => calendar.occurs(e, day)).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
    const due = tasks.doc.data.tasks.filter((t) => !t.done && t.due && t.due <= day);
    const line = (pic, title, sub, run) => h('button.notice', { type: 'button', onclick: () => { close(); run?.(); } }, picture(pic), h('span', {}, h('strong', {}, title), sub && h('small', {}, sub)));
    el.replaceChildren(
      h('h2', {}, dateText(new Date(), { weekday: 'long', month: 'long', day: 'numeric' })),
      ...events.map((e) => line('calendar', e.title, e.start ? calendar.clock(e.start) : 'All day', RUN.calendar)),
      ...due.map((t) => line('tasks', t.text, t.due < day ? 'Overdue' : 'Due today', RUN.tasks)),
      ...(events.length || due.length ? [] : [h('p', {}, 'Nothing planned today.')]),
      h('div.notices-head', {}, h('h2', {}, 'Notifications'), history.length > 0 && h('button', { type: 'button', onclick: () => { keep([]); draw(); } }, 'Clear')),
      ...history.map((n) => line(n.app === 'backup' ? 'settings' : Object.hasOwn(RUN, n.app) ? n.app : 'store', n.title, `${n.body ? `${n.body} · ` : ''}${dateText(n.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, RUN[n.app])),
      ...(history.length ? [] : [h('p', {}, quiet() ? 'Do Not Disturb is on.' : 'No notifications.')]));
  };
  draw();
  return el;
}
