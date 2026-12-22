import { api } from './api.js';
import { h, attempt } from './ui.js';
import { openWindow } from './wm.js';

export async function openTerminal() {
  const s = await attempt(() => api.get('/api/apps'));
  if (!s) return;
  if (!s.terminal) {
    openWindow({
      title: 'Terminal', app: 'terminal', width: 520, height: 320,
      content: h('div.settings', {}, h('h2', {}, 'Terminal is turned off'),
        h('p', {}, 'It gives anyone who is signed in here full use of the account that runs this server, including everything outside your files folder. Turn it on only if nobody else can reach this server.'),
        h('p', {}, 'Stop the server and start it again like this:'), h('pre.proposal', {}, 'TERMINAL=1 npm start')),
    });
    return;
  }
  const frame = h('iframe.fill', { src: '/terminal.html', title: 'Terminal', 'data-autofocus': '' });
  const win = openWindow({ title: 'Terminal', app: 'terminal', width: 720, height: 440, content: h('div.term', {}, frame) });
  frame.addEventListener('load', () => frame.contentWindow.addEventListener('terminal-ended', () => win.close()));
}
