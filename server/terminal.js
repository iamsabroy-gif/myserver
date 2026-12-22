// The Terminal app. Off unless the server was started with TERMINAL=1, because
// it gives whoever is signed in the same power as the account running the server.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { HttpError } from './files.js';

const HELPER = fileURLToPath(new URL('./terminal.py', import.meta.url));
const size = (v, d) => (Number.isInteger(v) && v > 1 && v < 1000 ? v : d);

export function openTerminals(enabled) {
  const live = new Map();
  const get = (id) => live.get(id) ?? (() => { throw new HttpError(404, 'That terminal has ended'); })();
  const check = () => { if (!enabled) throw new HttpError(403, 'Terminal is turned off'); };
  const close = (id) => { live.get(id)?.proc.stdin.end(); };

  return {
    enabled,
    start({ cols, rows }) {
      check();
      if (live.size >= 3) throw new HttpError(409, 'Three terminals are already open. Close one first.');
      const id = randomUUID();
      const proc = spawn('python3', [HELPER, String(size(cols, 80)), String(size(rows, 24))], { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'] });
      const t = { proc, res: null, waiting: [] };
      live.set(id, t);
      const send = (line) => (t.res ? t.res.write(line) : t.waiting.push(line));
      proc.stdin.on('error', () => {});
      proc.stdout.on('data', (d) => send(`data: ${d.toString('base64')}\n\n`));
      const done = (why) => {
        if (!live.delete(id)) return;
        send(`event: end\ndata: ${why}\n\n`);
        t.res?.end();
      };
      proc.on('error', () => done('Terminal needs Python 3 on the server'));
      proc.stdout.on('close', () => done('Ended'));
      // Nobody came to watch: don't leave a shell running.
      setTimeout(() => t.res || close(id), 15_000).unref();
      return { id };
    },
    stream(id, res) {
      const t = get(id);
      if (t.res) throw new HttpError(409, 'That terminal is already open');
      t.res = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write(t.waiting.join('') || ':\n\n');
      res.on('close', () => close(id));
    },
    input({ id, data }) { get(id).proc.stdin.write(`${JSON.stringify({ i: String(data) })}\n`); },
    resize({ id, cols, rows }) { get(id).proc.stdin.write(`${JSON.stringify({ r: [size(cols, 80), size(rows, 24)] })}\n`); },
    closeAll: () => [...live.keys()].forEach(close),
  };
}
