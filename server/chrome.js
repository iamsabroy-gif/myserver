// Starts Chrome without a window and passes messages to and from it. They go through a
// pipe rather than a network port, so no web page or other program can reach it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAC = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'];
const LINUX = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];

/** A Chrome that's installed on this computer, or null. The server normally uses its own, see getchrome.js. */
export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const all = process.platform === 'darwin' ? ['/Applications', `${process.env.HOME}/Applications`].flatMap((d) => MAC.map((n) => `${d}/${n}.app/Contents/MacOS/${n}`))
    : (process.env.PATH ?? '').split(':').filter(Boolean).flatMap((d) => LINUX.map((n) => path.join(d, n)));
  return all.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) ?? null;
}

export const CAPTURE = { id: 'elmbeldhckpihgdgjlcclkmnkoaddbdn', path: fileURLToPath(new URL('./capture', import.meta.url)) };
const always = () => [
  // Its own store for saved sign-ins, so that nothing asks for the keychain where nobody can answer.
  '--password-store=basic', '--use-mock-keychain',
  // Web pages can take over the whole account without the sandbox, so it's only off when someone says so.
  ...(process.env.BROWSER_SANDBOX === 'off' ? ['--no-sandbox'] : []),
];
/** Whether this computer has a screen to show a normal window on. */
export const hasScreen = () => process.platform === 'darwin' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
/** A normal Chrome window on the server's own screen, with the same sign-ins and nothing steering it. */
export function showChrome(exe, dir, url) {
  return spawn(exe, [`--user-data-dir=${path.join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check', ...always(), url], { stdio: 'ignore' });
}

/** Runs Chrome with its profile in dir. Returns the process, with its two pipes as .toChrome and .fromChrome. */
export function runChrome(exe, dir) {
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  // Left behind if Chrome was cut off. Only this server uses the profile.
  for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fs.rmSync(path.join(profile, f), { force: true });
  const proc = spawn(exe, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--force-device-scale-factor=2', '--window-size=1280,800', '--deny-permission-prompts',
    // Lets our own extension in server/capture take a tab's sound and picture.
    '--enable-unsafe-extension-debugging', `--allowlisted-extension-id=${CAPTURE.id}`,
    ...always(), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let said = '';
  proc.stderr.on('data', (d) => { said = (said + d).slice(-4000); });
  for (const s of proc.stdio) s?.on('error', () => {});
  proc.why = () => (/sandbox/i.test(said) ? 'Chrome’s sandbox can’t start on this server. See “Browser” in the README.' : `Chrome stopped. ${said.split('\n').filter((l) => /ERROR|FATAL|rror:/.test(l) && !/dbus/.test(l)).at(-1) ?? ''}`.trim().slice(0, 300));
  return Object.assign(proc, { toChrome: proc.stdio[3], fromChrome: proc.stdio[4] });
}

/** Connects to Chrome, here or in a container of its own. Returns {send(method, params, session), on(event), closed} */
export async function openChrome({ exe, dir, socket, onEvent, onEnd }) {
  let out, into, stop, exited, why = () => 'Chrome stopped.';
  if (socket) {
    const s = net.connect(socket);
    await new Promise((r, j) => { s.once('connect', r); s.once('error', () => j(new Error('The browser container isn’t running. See “Browser” in the README.'))); });
    out = into = s;
    stop = () => s.destroy();
  } else {
    if (!exe) throw new Error('Chrome isn’t installed on this server');
    const p = runChrome(exe, dir);
    [out, into, why] = [p.toChrome, p.fromChrome, p.why];
    stop = () => p.kill('SIGKILL');
    exited = new Promise((r) => { p.once('exit', r); p.once('error', r); }); // only then is the profile free
    p.on('error', () => end());
    p.on('exit', () => setTimeout(end, 50));
  }
  const waiting = new Map();
  let n = 0, rest = [], over = false;
  function end() {
    if (over) return;
    over = true;
    const e = new Error(why());
    for (const [, reject] of waiting.values()) reject(e);
    waiting.clear();
    onEnd(e.message);
  }
  into.on('data', (d) => {
    for (let i; (i = d.indexOf(0)) >= 0; d = d.subarray(i + 1)) {
      const text = Buffer.concat([...rest, d.subarray(0, i)]).toString();
      rest = [];
      let m;
      try { m = JSON.parse(text); } catch { continue; }
      if (!m.id) { onEvent(m.method, m.params, m.sessionId); continue; }
      const [resolve, reject] = waiting.get(m.id) ?? [];
      waiting.delete(m.id);
      m.error ? reject?.(new Error(m.error.message)) : resolve?.(m.result);
    }
    if (d.length) rest.push(d);
  });
  into.on('close', end);
  into.on('error', end);
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (over) return reject(new Error('Chrome stopped.'));
    waiting.set(++n, [resolve, reject]);
    out.write(`${JSON.stringify({ id: n, method, params, sessionId })}\0`);
  });
  return {
    send,
    /** For when the answer doesn't matter. */
    tell: (...a) => { send(...a).catch(() => {}); },
    get over() { return over; },
    async close() {
      if (over) return;
      const done = exited ?? new Promise((r) => { into.once('close', r); });
      send('Browser.close').catch(() => {}); // it saves cookies first
      await Promise.race([done, new Promise((r) => { setTimeout(r, 3000); })]);
      if (!over) stop();
      end();
    },
  };
}
