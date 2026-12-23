// Notifications on this device while the desktop is closed. The server sends
// them; the service worker (sw.js) shows them.
import { api } from './api.js';

const ID = 'push';
/** Is it on for this browser? */
export const pushing = () => !!localStorage.getItem(ID);
/** Why this browser can't do it, or null if it can. */
export function pushProblem() {
  if (!window.isSecureContext) return 'This needs an HTTPS address, for example through Tailscale. See “Reaching it from other devices” in the README';
  if (window.PushManager && navigator.serviceWorker) return null;
  if (/iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'On iPhone and iPad, first add the desktop to your Home Screen (see Use as an App), then open it from there';
  return 'This browser can’t do this';
}
export const deviceName = (ua) => {
  const os = /iPhone|iPad|Android|CrOS/.exec(ua)?.[0] ?? (/Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '');
  const app = /Edg\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return app && os ? `${app} on ${os}` : app || os || 'Unknown device';
};
const current = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();
const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function register() {
  const { key } = await api.get('/api/push');
  let sub = await current();
  // The server's key changes if it was set up again or restored from a backup.
  if (sub?.options.applicationServerKey && text(sub.options.applicationServerKey) !== key) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { id } = await api.post('/api/push', { ...sub.toJSON(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, name: deviceName(navigator.userAgent) });
  localStorage.setItem(ID, id);
}
export async function turnOnPush() {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Your browser is blocking notifications from this page. Allow them in its settings.');
  try {
    await register();
  } catch (e) {
    throw e.status ? e : new Error(`Your browser couldn’t turn this on: ${e.message}`);
  }
}
export async function turnOffPush() {
  const id = localStorage.getItem(ID);
  localStorage.removeItem(ID);
  await Promise.all([api.post('/api/push/remove', { id }), current().then((s) => s?.unsubscribe())]);
}
export const testPush = () => api.post('/api/push/test', { id: localStorage.getItem(ID) });
/** At each start: this device may be in another time zone now, or signed in afresh. */
export async function keepPush() {
  if (!pushing() || pushProblem()) return;
  if (Notification.permission !== 'granted') return localStorage.removeItem(ID);
  await register();
}
