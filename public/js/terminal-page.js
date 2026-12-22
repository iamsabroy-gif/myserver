import { Terminal } from '/vendor/xterm.mjs';
import { FitAddon } from '/vendor/addon-fit.mjs';

const term = new Terminal({ fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#16171b' } });
const fit = new FitAddon();
term.loadAddon(fit);
term.open(document.getElementById('t'));
fit.fit();
term.focus();
window.addEventListener('focus', () => term.focus());
for (const t of ['keydown', 'pointermove']) window.addEventListener(t, () => parent.dispatchEvent(new Event('app-activity')), true);

const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'x-myserver': '1' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
};

try {
  const { id } = await post('/api/term', { cols: term.cols, rows: term.rows });
  const stream = new EventSource(`/api/term/stream?id=${id}`);
  let ended = false;
  const end = (why) => {
    if (ended) return;
    ended = true;
    stream.close();
    if (why === 'Ended') return window.dispatchEvent(new Event('terminal-ended'));
    term.write(`\r\n\x1b[33m${why}\x1b[0m\r\n`);
  };
  stream.onmessage = (e) => term.write(Uint8Array.from(atob(e.data), (c) => c.charCodeAt(0)));
  stream.addEventListener('end', (e) => end(e.data));
  stream.onerror = () => end('Disconnected. Close this window and open Terminal again.');

  // One request at a time keeps keystrokes in order; typing meanwhile is batched.
  let typed = '', sending = false;
  term.onData(async (d) => {
    typed += d;
    if (sending) return;
    sending = true;
    try {
      while (typed && !ended) {
        const data = typed;
        typed = '';
        await post('/api/term/input', { id, data });
      }
    } catch (e) {
      end(e.message);
    } finally {
      sending = false;
    }
  });
  term.onResize(({ cols, rows }) => ended || post('/api/term/resize', { id, cols, rows }).catch(() => {}));
  new ResizeObserver(() => fit.fit()).observe(document.getElementById('t'));
} catch (e) {
  term.write(`\x1b[31m${e.message}\x1b[0m\r\n`);
}
