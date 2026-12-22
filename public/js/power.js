// Restarting and shutting down the server, and signing out.
import { api } from './api.js';
import { h, attempt, confirmBox } from './ui.js';
import { unsaved } from './apps.js';
import { forgetWindows } from './reopen.js';

function cover(title, text) {
  const d = h('dialog.sign-in.cover', { oncancel: (e) => e.preventDefault() }, h('h1', {}, title), h('p', {}, text));
  document.body.append(d);
  d.showModal();
  return d;
}
const leave = () => { unsaved.clear(); location.reload(); };

/** Wait for a different run of the server to answer, then load the page again. */
export async function comeBack(boot, title = 'Restarting…') {
  const d = cover(title, 'This page comes back by itself.');
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 700));
    const s = await api.get('/api/state').catch(() => null);
    if (s && s.boot !== boot) return leave();
  }
  d.replaceChildren(h('h1', {}, 'The server hasn’t come back'), h('p', {}, 'Look at the window it runs in for an error message, or start it again with “npm start”.'), h('button', { type: 'button', onclick: leave }, 'Try again'));
}
const warning = () => (unsaved.size ? 'You have unsaved changes. They will be lost.' : 'Uploads, downloads and terminals that are still running will stop.');

export async function restartServer() {
  if (!(await confirmBox({ title: 'Restart the server?', text: warning(), buttons: [{ label: 'Restart', value: true, danger: unsaved.size > 0 }] }))) return;
  await attempt(async () => {
    const { boot } = await api.get('/api/state');
    await api.post('/api/system/restart');
    await comeBack(boot);
  });
}
export async function shutDownServer() {
  const s = await attempt(() => api.get('/api/system'));
  if (!s) return;
  if (s.docker) return void confirmBox({ title: 'This server runs in Docker', text: 'Docker would start it again straight away. To stop it, run “docker compose stop” on the server.', buttons: [] });
  if (!(await confirmBox({ title: 'Shut down the server?', text: `It can only be started again on the computer it runs on. That computer itself stays on. ${warning()}`, buttons: [{ label: 'Shut Down', value: true, danger: true }] }))) return;
  if (!(await attempt(() => api.post('/api/system/shutdown')))) return;
  unsaved.clear();
  cover('The server is off', 'Start it again with “npm start” on the computer it runs on, then reload this page.');
}
export async function signOut() {
  if (!(await attempt(() => api.post('/api/logout')))) return;
  // The next person at this browser shouldn't see your name or reminders.
  for (const k of ['notices', 'look']) localStorage.removeItem(k);
  forgetWindows();
  location.reload();
}
