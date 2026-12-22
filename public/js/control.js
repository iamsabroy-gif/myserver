// Control Centre, plus what works in the background: Night Shift and brightness,
// keeping the screen on, locking when you're away, and the screen saver.
import { api, rawUrl } from './api.js';
import { h, icon, attempt, toast } from './ui.js';
import { currentLook } from './wallpaper.js';
import { saveLook, saveDevice, deviceLook } from './prefs.js';
import { between, dateText } from './dates.js';
import { quiet } from './notify.js';

const root = document.documentElement;

// ---- a panel under the menu bar
let closePanel = () => {};
export function panel(anchor, label, build) {
  const again = anchor.getAttribute('aria-expanded') === 'true';
  closePanel();
  if (again) return;
  const el = h('div.panel', { role: 'dialog', 'aria-label': label, tabIndex: -1 });
  const outside = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePanel(); };
  const blurred = () => closePanel(); // a click inside an app's frame
  closePanel = () => {
    closePanel = () => {};
    el.remove();
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('blur', blurred);
  };
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePanel(); anchor.focus(); } });
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('blur', blurred);
  anchor.setAttribute('aria-expanded', 'true');
  el.append(build(() => closePanel()));
  document.body.append(el);
  el.focus();
}

export const isDark = () => currentLook().theme === 'dark' || (currentLook().theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
export const nightOn = () => {
  const l = currentLook();
  return l.night === 'on' || (l.night === 'auto' && between(l.nightFrom ?? '20:00', l.nightTo ?? '07:00'));
};

export function controlPanel(close) {
  const el = h('div.control', {});
  const tile = (pic, label, on, run) => h('button.tile', { type: 'button', 'aria-pressed': on, onclick: run }, h('span.dot', {}, icon(pic)), label);
  const slider = (pic, label, value, min, set) => h('label.slide', {}, icon(pic), h('input', { type: 'range', min, max: 1, step: 0.01, value, 'aria-label': label, oninput: (e) => set(Number(e.target.value)) }));
  const draw = () => {
    const focused = [...el.querySelectorAll('button')].indexOf(document.activeElement);
    el.replaceChildren(h('div.tiles', {},
      // Turning it off by hand during the quiet hours also turns the schedule off.
      tile('moon', 'Do Not Disturb', quiet(), () => saveLook(quiet() ? { quiet: false, quietAuto: false } : { quiet: true })),
      tile('contrast', 'Dark Mode', isDark(), () => saveLook({ theme: isDark() ? 'light' : 'dark' })),
      tile('sun', 'Night Shift', nightOn(), () => saveLook({ night: nightOn() ? 'off' : 'on' })),
      tile('coffee', 'Keep Screen On', deviceLook().stayOn, () => { saveDevice({ stayOn: !deviceLook().stayOn }); }),
      document.fullscreenEnabled && tile('expand', 'Full Screen', !!document.fullscreenElement, async () => { await attempt(() => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen())); draw(); }),
      tile('lock', 'Lock Screen', false, () => { close(); lock(); })),
    slider('sun', 'Brightness', deviceLook().brightness, 0.3, (brightness) => saveDevice({ brightness })),
    slider('sound', 'Volume', deviceLook().muted ? 0 : deviceLook().volume, 0, (volume) => saveDevice({ volume, muted: false })));
    if (focused >= 0) el.querySelectorAll('button')[focused]?.focus();
  };
  draw();
  const events = ['look-changed', 'device-changed'];
  const watch = () => {
    if (!el.isConnected) for (const e of events) window.removeEventListener(e, watch);
    // Redrawing would pull a slider out from under your finger.
    else if (document.activeElement.type !== 'range') draw();
  };
  for (const e of events) window.addEventListener(e, watch);
  return el;
}

// ---- brightness and Night Shift: one coloured sheet over everything
const sheet = h('div', { id: 'sheet' });
function tint() {
  const b = deviceLook().brightness;
  const w = nightOn() ? currentLook().warmth ?? 0.5 : 0;
  sheet.hidden = b >= 1 && !w;
  sheet.style.backgroundColor = `rgb(${255 * b} ${255 * b * (1 - 0.28 * w)} ${255 * b * (1 - 0.62 * w)})`;
  root.classList.toggle('tinted', !sheet.hidden);
  // Dialogs are drawn above everything else, so they need it separately.
  root.style.setProperty('--tint-filter', `brightness(${b}) sepia(${w * 0.55})`);
}

// ---- keep the screen on
let wake = null;
async function stayOn() {
  const want = deviceLook().stayOn && !document.hidden;
  if (!want) {
    wake?.release();
    wake = null;
  } else if (!wake) {
    if (!navigator.wakeLock) {
      saveDevice({ stayOn: false });
      return toast('This browser can only keep the screen on over HTTPS or on the server itself', { error: true });
    }
    wake = 'asking';
    wake = await navigator.wakeLock.request('screen').catch(() => null); // refused on low battery
    wake?.addEventListener('release', () => { wake = null; });
  }
}

// ---- locking
const tabs = new BroadcastChannel('session');
/** Ends the session on the server too, so reloading the page doesn't get around it. */
export async function lock() {
  if (root.classList.contains('locked')) return;
  hideSaver();
  root.classList.add('locked');
  // Let apps finish saving while the session still works.
  const saving = [];
  window.dispatchEvent(new CustomEvent('before-lock', { detail: saving }));
  await Promise.race([Promise.allSettled(saving), new Promise((r) => setTimeout(r, 2000))]);
  try {
    await api.post('/api/lock');
  } catch (e) {
    if (e.status !== 401) {
      root.classList.remove('locked');
      return toast(`Couldn’t lock: ${e.message}`, { error: true });
    }
  }
  tabs.postMessage('lock');
  window.dispatchEvent(new Event('signed-out'));
}
export function unlocked(tell = true) {
  root.classList.remove('locked');
  localStorage.setItem('active', Date.now());
  if (tell) tabs.postMessage('unlock');
}
tabs.onmessage = ({ data }) => {
  if (data === 'lock') {
    hideSaver();
    root.classList.add('locked');
    window.dispatchEvent(new Event('signed-out'));
  } else window.dispatchEvent(new Event('unlocked-elsewhere'));
};

// ---- being away
let wrote = 0;
let saver = null;
const lastActive = () => Number(localStorage.getItem('active')) || Date.now();
const awayFor = () => (Date.now() - lastActive()) / 60_000;
function active() {
  if (Date.now() - wrote < 2000 && !saver) return;
  // The laptop may have been asleep: lock before counting this as activity.
  if (due()) return;
  wrote = Date.now();
  localStorage.setItem('active', wrote);
  hideSaver();
}
function due() {
  const { lockAfter } = currentLook();
  if (!lockAfter || awayFor() < lockAfter || root.classList.contains('locked') || document.querySelector('.sign-in')) return false;
  lock();
  return true;
}
function tick() {
  tint();
  if ([...document.querySelectorAll('video')].some((v) => !v.paused)) return active();
  if (due()) return;
  const { saver: kind, saverAfter = 5 } = currentLook();
  if (kind && kind !== 'none' && !saver && !document.hidden && awayFor() >= saverAfter) showSaver(kind);
}
export function showSaver(kind) {
  hideSaver();
  const time = h('div.saver-clock', {});
  const photo = h('div.saver-photo', {});
  saver = h('div.saver', { 'aria-hidden': 'true' }, photo, time);
  const me = saver;
  document.body.append(saver);
  let pictures = [];
  const move = () => {
    time.textContent = dateText(new Date(), { hour: 'numeric', minute: '2-digit' });
    // Never in one spot for long, which is what protects a screen.
    time.style.left = `${8 + Math.random() * 50}%`;
    time.style.top = `${10 + Math.random() * 65}%`;
    const p = pictures[Math.floor(Math.random() * pictures.length)];
    if (!p) return;
    const img = new Image();
    img.onload = () => { if (saver === me) photo.style.backgroundImage = `url("${img.src}")`; };
    img.src = `${rawUrl(p.path)}&v=${p.mtime}`;
  };
  move();
  saver.timer = setInterval(move, 10_000);
  if (kind === 'photos') api.get('/api/media?kind=image').then((all) => { pictures = all.filter((p) => !/\.hei[cf]$/i.test(p.name)); if (saver === me) move(); }, () => {});
}
function hideSaver() {
  if (!saver) return;
  clearInterval(saver.timer);
  saver.remove();
  saver = null;
}

/** Call once signed in. */
export function startBackground() {
  document.body.append(sheet);
  if (!due()) localStorage.setItem('active', Date.now());
  for (const t of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(t, active, { capture: true, passive: true });
  window.addEventListener('app-activity', active);
  document.addEventListener('visibilitychange', () => { due(); stayOn(); });
  window.addEventListener('look-changed', tint);
  window.addEventListener('device-changed', () => { tint(); stayOn(); });
  window.addEventListener('keydown', (e) => {
    // e.code, because Option changes the letter on a Mac.
    if (e.ctrlKey && e.altKey && e.code === 'KeyL') { e.preventDefault(); lock(); }
  });
  setInterval(tick, 5000);
  tint();
  stayOn();
}
