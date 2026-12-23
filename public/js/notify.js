// Notifications: calendar and task reminders, messages from installed apps, and
// the panel behind the clock. The server sends the same reminders to devices where
// that's turned on (push.js).
import { h, picture, toast } from './ui.js';
import { currentLook } from './wallpaper.js';
import { api } from './api.js';
import { deviceLook, mainVolume } from './prefs.js';
import { dateText, here } from './dates.js';
import { reminders as dueBetween, ringing, isQuiet } from './when.js';
import { pushing, keepPush } from './push.js';
import * as clock from './clock.js';
import * as calendar from './calendar.js';
import * as tasks from './tasks.js';

export const SOUNDS = {
  chime: { name: 'Chime', notes: [[880, 0, 0.5], [1318.5, 0.12, 0.7]], type: 'sine' },
  drop: { name: 'Drop', notes: [[700, 0, 0.16, 280]], type: 'sine' },
  pluck: { name: 'Pluck', notes: [[587.3, 0, 0.3]], type: 'triangle' },
  knock: { name: 'Knock', notes: [[190, 0, 0.09, 90], [190, 0.15, 0.09, 90]], type: 'triangle' },
};
const ALARM = { notes: [0, 0.18, 0.36, 0.54].map((t) => [t % 0.36 ? 1175 : 988, t, 0.16]), type: 'triangle' };
let ctx;
export const playSound = (id = currentLook().sound ?? 'chime') => play(Object.hasOwn(SOUNDS, id) && SOUNDS[id]);
function play(s) {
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

export const quiet = () => isQuiet(currentLook(), here.clock(Date.now()));

let history = [];
try { history = JSON.parse(localStorage.getItem('notices')) ?? []; } catch { /* start fresh */ }
const keep = (list) => {
  history = list.slice(0, 40);
  localStorage.setItem('notices', JSON.stringify(history));
  window.dispatchEvent(new Event('notices-changed'));
};

/** The computer's own notification, for when this page isn't in front. */
function outside(title, body, run) {
  // With push on, the server's message is already on its way to this device.
  if (!document.hidden || pushing() || !deviceLook().desktopAlerts || window.Notification?.permission !== 'granted') return;
  const n = new Notification(title, { body, icon: '/favicon.svg' });
  n.onclick = () => { window.focus(); n.close(); run?.(); };
}

/** app decides whether it's muted; run opens whatever the notification is about; seen: only list it. */
export function notify({ app, title, body = '', run, seen = false }) {
  if (currentLook().muted?.includes(app)) return;
  keep([{ app, title, body, at: Date.now() }, ...history]);
  if (seen || quiet()) return;
  toast(body ? `${title}: ${body}` : title, run && { action: { label: 'Show', run } });
  playSound();
  outside(title, body, run);
}

/** An alarm or timer: rings for a minute or until you stop it, also during Do Not Disturb. */
function ring({ app, title, body }) {
  if (currentLook().muted?.includes(app)) return;
  keep([{ app, title, body, at: Date.now() }, ...history]);
  let n = 0;
  play(ALARM);
  const sound = setInterval(() => (++n < 40 ? play(ALARM) : clearInterval(sound)), 1500);
  toast(`${title}: ${body}`, { stay: true, action: { label: 'Stop', run: () => clearInterval(sound) } });
  outside(title, body, RUN.clock);
}
let lastRing = 0;
async function checkClock() {
  const now = Date.now();
  // Shared by all tabs, like the reminders below.
  const from = Math.max(Number(localStorage.getItem('rang')) || now - 2000, now - 10 * MIN);
  localStorage.setItem('rang', now);
  if (now <= from || (document.querySelector('.sign-in') && !document.documentElement.classList.contains('locked'))) return;
  if (!ringing(clock.doc.data, from, now, here).length) return;
  // It may have been stopped on another device since.
  await clock.doc.refresh().catch(() => {});
  if (lastRing < now) ringing(clock.doc.data, from, now, here).forEach(ring);
  lastRing = now;
}

const MIN = 60_000;
/** The same rules as the server's, in this device's time zone. */
export const reminders = (events, todo, from, to, look = {}) => dueBetween(events, todo, from, to, look, here);

const RUN = { calendar: calendar.openCalendar, tasks: tasks.openTasks, clock: clock.openClock, backup: () => window.dispatchEvent(new CustomEvent('open-settings', { detail: 'backup' })) };
function check() {
  if (document.documentElement.classList.contains('locked') || document.querySelector('.sign-in')) return;
  const now = Date.now();
  // Shared by all tabs, so only one of them speaks up. Anything missed in the
  // last 12 hours is still announced.
  const from = Math.max(Number(localStorage.getItem('reminded')) || now - MIN, now - 12 * 60 * MIN);
  localStorage.setItem('reminded', now);
  for (const r of reminders(calendar.doc.data.events, tasks.doc.data.tasks, from, now, currentLook())) notify({ ...r, run: RUN[r.app], seen: now - from > 2 * MIN && pushing() });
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
  // Also after unlocking, or signing out later wouldn't stop them: that's a new session.
  const keep = () => keepPush().catch(() => {});
  keep();
  window.addEventListener('signed-in', keep);
  checkBackups();
  setInterval(checkBackups, 30 * MIN);
  const refresh = () => Promise.all([calendar.doc.refresh(), tasks.doc.refresh(), clock.doc.refresh()]).catch(() => {});
  await refresh();
  check();
  setInterval(check, 15_000);
  setInterval(checkClock, 1000);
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
