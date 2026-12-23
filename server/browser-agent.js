// Runs in the browser container (see docker-compose.yml). The server connects through a socket
// file that both containers see, which no web page can reach, and gets a Chrome to itself.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { findChrome, runChrome } from './chrome.js';

const dir = process.env.BROWSER_DIR ?? '/browser';
const file = path.join(dir, 'agent.sock');
let now = null;

const server = net.createServer((s) => {
  s.on('error', () => {});
  const start = () => {
    if (s.destroyed) return;
    const p = now = runChrome(findChrome(), dir);
    s.pipe(p.toChrome);
    p.fromChrome.pipe(s);
    p.on('error', () => s.destroy());
    p.on('exit', (code, signal) => { if (code || (signal && signal !== 'SIGKILL')) console.error(p.why()); if (now === p) now = null; s.destroy(); });
    s.on('close', () => setTimeout(() => p.kill('SIGKILL'), 2000).unref());
  };
  // Two can't share a profile, so the one before has to be gone.
  if (now) { now.once('exit', start); now.kill('SIGKILL'); } else start();
});
fs.rmSync(file, { force: true });
server.listen(file, () => { fs.chmodSync(file, 0o600); console.log('The browser is ready'); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { now?.kill(); fs.rmSync(file, { force: true }); process.exit(0); });
