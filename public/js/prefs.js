// Where settings live. Most are kept on the server and follow you to every
// device; volume, brightness and text size belong to the device you're on.
import { api } from './api.js';
import { applyLook, currentLook } from './wallpaper.js';
import { h, toast } from './ui.js';

let pending = null, timer;
let loaded = false;

/** Get settings from the server. Until that has worked nothing is saved, so defaults can't replace yours. */
export async function loadLook() {
  const s = await api.get('/api/settings');
  loaded = true;
  if (!pending) applyLook(s);
  window.dispatchEvent(new Event('look-changed'));
}
export function saveLook(change) {
  const next = { ...currentLook(), ...change };
  applyLook(next);
  window.dispatchEvent(new Event('look-changed'));
  if (!loaded) return toast('Settings couldn’t be loaded, so this change won’t be kept', { error: true });
  pending = next;
  clearTimeout(timer);
  timer = setTimeout(flush, 250); // a slider sends many changes
}
window.addEventListener('before-lock', (e) => e.detail.push(flush()));
async function flush() {
  clearTimeout(timer);
  const s = pending;
  pending = null;
  if (s) await api.put('/api/settings', s).catch((e) => toast(`Couldn’t save settings: ${e.message}`, { error: true }));
}
window.addEventListener('pagehide', () => {
  if (pending) fetch('/api/settings', { method: 'PUT', keepalive: true, headers: { 'x-myserver': '1' }, body: JSON.stringify(pending) });
  pending = null;
});

const DEVICE = { volume: 1, muted: false, brightness: 1, textSize: 1, stayOn: false, desktopAlerts: false };
let device = { ...DEVICE };
try { device = { ...DEVICE, ...JSON.parse(localStorage.getItem('device')) }; } catch { /* start fresh */ }
export const deviceLook = () => device;
export function saveDevice(change) {
  device = { ...device, ...change };
  localStorage.setItem('device', JSON.stringify(device));
  applyDevice();
  window.dispatchEvent(new Event('device-changed'));
}
export function resetDevice() { saveDevice(DEVICE); }
function applyDevice() {
  const root = document.documentElement;
  root.classList.toggle('zoomed', device.textSize !== 1);
  root.style.setProperty('--zoom', device.textSize);
}
applyDevice();

export const mainVolume = () => (device.muted ? 0 : device.volume);
/** Keep a player at the main volume. own() is the player's own level. Call the result to stop. */
export function followVolume(el, own = () => 1) {
  const apply = () => { el.volume = mainVolume() * own(); };
  apply();
  window.addEventListener('device-changed', apply);
  return Object.assign(() => window.removeEventListener('device-changed', apply), { apply });
}

/** Your picture, or your initial. */
export function avatar(look = currentLook()) {
  if (/^data:image\/jpeg;base64,/.test(look.avatar ?? '')) return h('img.avatar', { src: look.avatar, alt: '' });
  if (look.name) return h('span.avatar.initial', { 'aria-hidden': 'true' }, [...look.name][0].toUpperCase());
  return h('img.avatar', { src: '/favicon.svg', alt: '' });
}
