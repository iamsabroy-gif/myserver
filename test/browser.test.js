// The Browser app. The parts that need Chrome are skipped where it isn't installed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { webAddress } from '../server/browser.js';
import { findChrome } from '../server/chrome.js';
import { openHistory, pictureType } from '../server/webhistory.js';

let dir, app, base, cookie, site, at;
const call = (method, url, body, headers = {}) => fetch(base + url, { method, headers: { 'x-myserver': '1', cookie, ...headers }, body: body && JSON.stringify(body) });
/** Connects like the page does. Node's own WebSocket can't send cookies, so this speaks just enough itself. */
async function live(ticket, headers = {}) {
  const u = new URL(base), got = [], waiting = [];
  const req = http.request({ host: u.hostname, port: u.port, path: `/api/browser/live?ticket=${ticket}`, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', cookie, ...headers } });
  req.end();
  const [res, socket] = await new Promise((r) => { req.on('upgrade', (a, b) => r([a, b])); req.on('response', (a) => r([a, null])); });
  if (!socket) return { status: res.statusCode };
  let buf = Buffer.alloc(0), closed = false;
  const tell = (m) => { got.push(m); for (const w of [...waiting]) if (w.want(m)) { waiting.splice(waiting.indexOf(w), 1); w.done(m); } };
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      let n = buf[1] & 127, i = 2;
      if (n === 126) { n = buf.readUInt16BE(2); i = 4; } else if (n === 127) { n = Number(buf.readBigUInt64BE(2)); i = 10; }
      if (buf.length < i + n) return;
      const op = buf[0] & 15, data = buf.subarray(i, i + n);
      buf = buf.subarray(i + n);
      if (op === 1) tell(JSON.parse(data)); else if (op === 2 && data[0] < 5) tell({ t: ['', 'video', 'video', 'opus', 'pcm'][data[0]], key: data[0] === 1, data: Buffer.from(data.subarray(15)) }); else if (op === 2) { tell({ t: 'picture', jpeg: Buffer.from(data) }); send({ t: 'ack' }); } else if (op === 8) { closed = true; tell({ t: 'closed', code: data.readUInt16BE(0) }); }
    }
  });
  socket.on('error', () => {});
  const raw = (text, masked = true) => {
    const b = Buffer.from(text), h = Buffer.alloc(4), mask = Buffer.from([1, 2, 3, 4]);
    h[0] = 0x81; h[1] = (masked ? 128 : 0) | 126; h.writeUInt16BE(b.length, 2);
    socket.write(masked ? Buffer.concat([h, mask, b.map((c, i) => c ^ mask[i & 3])]) : Buffer.concat([h, b]));
  };
  const send = (m) => raw(JSON.stringify(m));
  return { status: res.statusCode, accept: res.headers['sec-websocket-accept'], got, raw, send, get closed() { return closed; }, end: () => socket.destroy(),
    next: (want) => new Promise((done, fail) => { const w = { want, done }; waiting.push(w); setTimeout(() => fail(new Error(`never came: ${want}\n${got.filter((g) => g.t !== 'picture').slice(-5).map((g) => JSON.stringify(g)).join('\n')}`)), 10_000).unref(); }) };
}
const ticket = async () => (await (await call('POST', '/api/browser', {})).json()).ticket;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myserver-b-'));
  app = await createApp({ dataDir: dir, browser: { chrome: findChrome() } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const r = await call('POST', '/api/setup', { code: app.store.setupCode(), password: 'correct horse battery' }, { cookie: '' });
  cookie = r.headers.get('set-cookie').split(';')[0];
  site = http.createServer((q, s) => {
    if (q.url === '/file') { s.setHeader('content-disposition', 'attachment; filename=".hidden.txt"'); s.setHeader('content-type', 'application/octet-stream'); return s.end('from the web'); }
    s.setHeader('content-type', 'text/html');
    if (q.url === '/loud') return s.end(`<title>Loud</title><canvas id="c" width="600" height="400"></canvas><script>
      let n = 0; (function f() { const x = c.getContext('2d'); x.fillStyle = 'hsl(' + n++ * 7 + ' 90% 50%)'; x.fillRect(0, 0, 600, 400); requestAnimationFrame(f); })();
      onmousedown = () => { const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(); g.gain.value = 0.5; o.connect(g).connect(a.destination); o.start(); };</script>`);
    s.end(`<title>Page ${q.url}</title><body style="background:#0a0">hello`);
  });
  await new Promise((r2) => site.listen(0, '127.0.0.1', r2));
  at = `http://127.0.0.1:${site.address().port}`;
});
after(async () => {
  await app.browser.close();
  for (const s of [app.server, site]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  await fs.rm(dir, { recursive: true, maxRetries: 5 });
});

test('only web addresses are opened', () => {
  assert.equal(webAddress('https://example.com/a b'), 'https://example.com/a%20b');
  for (const bad of ['file:///etc/passwd', 'chrome://settings', 'view-source:https://a.b', 'javascript:alert(1)', 'data:text/html,x', 'example.com', '', null, {}]) assert.equal(webAddress(bad), null, String(bad));
});

test('the live connection needs a session and a ticket that works once', async () => {
  assert.equal((await call('POST', '/api/browser', {}, { cookie: '' })).status, 401);
  assert.equal((await fetch(`${base}/api/browser`, { method: 'POST', headers: { cookie }, body: '{}' })).status, 403);
  assert.equal((await live('nope')).status, 403);
  assert.equal((await live(await ticket(), { cookie: 'sid=other' })).status, 403);
  const t = await ticket(), s = await live(t);
  assert.equal(s.status, 101);
  assert.equal(s.accept, 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  assert.equal((await live(t)).status, 403);
  // Browsers always mask what they send
  const end = s.next((m) => m.t === 'closed');
  s.raw('{"t":"hello"}', false);
  assert.equal((await end).code, 1002);
});

test('visited pages can be found, ranked and removed', async () => {
  const file = path.join(dir, 'h.json'), a = openHistory(file);
  await a.load();
  for (let i = 0; i < 3; i++) a.visit('https://www.example.com/', 'Example');
  a.visit('https://news.example.org/story?id=1', 'A story about example.com');
  a.setZoom('https://www.example.com/x', 1.25);
  await a.save();
  const b = openHistory(file);
  assert.deepEqual((await b.list()).map((p) => p.n), [1, 3]);
  assert.equal((await b.suggest('exam'))[0].url, 'https://www.example.com/');
  assert.equal((await b.list('story example')).length, 1);
  assert.equal(b.zoom('https://www.example.com/other'), 1.25);
  assert.deepEqual((await b.top()).map((p) => p.url), ['https://www.example.com/', 'https://news.example.org/story?id=1']);
  await b.remove('https://www.example.com/');
  assert.equal((await openHistory(file).list()).length, 1);
  assert.equal(pictureType(Buffer.from('<html><script>')), null);
  assert.equal(pictureType(Buffer.from('<?xml version="1.0"?><svg xmlns="x">')), 'image/svg+xml');
});

test('a tab’s sound and moving picture come through', { skip: !findChrome() && 'Chrome isn’t installed' }, async () => {
  const w = await live(await ticket());
  const filming = w.next((m) => m.t === 'film');
  w.send({ t: 'hello', win: 'window-loud', w: 900, h: 600, dpr: 1, fresh: true, url: `${at}/loud`, codecs: ['vp8'], opus: false });
  assert.equal((await filming).codec, 'vp8');
  assert.ok((await w.next((m) => m.t === 'video')).data.length);
  const sound = w.next((m) => m.t === 'pcm' && m.data.some((b, i) => i % 2 && Math.abs(m.data.readInt16LE(i - 1)) > 8000));
  const speaker = w.next((m) => m.t === 'tabs' && m.list.some((t) => t.audible));
  for (const k of ['move', 'down', 'up']) w.send({ t: 'm', k, x: 100, y: 100, b: 0, bs: k === 'down' ? 1 : 0, n: 1, mod: 0 });
  await sound;
  const tab = (await speaker).list.find((t) => t.audible);
  const muted = w.next((m) => m.t === 'tabs' && m.list.some((t) => t.muted));
  w.send({ t: 'mute', tab: tab.id });
  await muted;
  const from = w.got.length;
  await new Promise((r) => { setTimeout(r, 400); });
  assert.equal(w.got.slice(from).filter((m) => m.t === 'pcm').length, 0);
  w.send({ t: 'end' });
  w.end();
});

test('pages are shown, tabs come back, downloads are saved and signing out ends it', { skip: !findChrome() && 'Chrome isn’t installed' }, async () => {
  const win = 'window-one', hello = { t: 'hello', win, w: 800, h: 600, dpr: 1, lang: 'nl', zone: 'Asia/Kolkata' };
  let s = await live(await ticket());
  let up = s.next((m) => m.t === 'tabs' && m.shown);
  s.send(hello);
  await up;
  up = s.next((m) => m.t === 'tabs' && m.list[0]?.title === 'Page /one' && !m.list[0].loading);
  const pic = s.next((m) => m.t === 'picture');
  s.send({ t: 'go', url: `${at}/one` });
  await up;
  assert.equal((await pic).jpeg.readUInt16BE(0), 0xffd8);
  up = s.next((m) => m.t === 'tabs' && m.list.length === 2 && m.list[1].title === 'Page /two');
  s.send({ t: 'new', url: `${at}/two` });
  await up;
  s.send({ t: 'go', url: 'file:///etc/passwd' });
  up = s.next((m) => m.t === 'downloads' && m.list[0]?.state === 'done');
  s.send({ t: 'go', url: `${at}/file` });
  const d = (await up).list[0];
  assert.equal(d.path, 'Downloads/hidden.txt');
  assert.equal(await fs.readFile(path.join(dir, 'files', d.path), 'utf8'), 'from the web');
  s.end();

  await app.browser.halt(); // as after a while with nobody watching
  s = await live(await ticket());
  up = s.next((m) => m.t === 'tabs' && m.list.length === 2 && m.list.every((t) => t.title));
  s.send(hello);
  assert.deepEqual((await up).list.map((t) => t.title), ['Page /one', 'Page /two']);
  assert.deepEqual((await (await call('GET', '/api/browser/history?q=page')).json()).map((p) => p.n).sort(), [1, 1]);

  const other = await live(await ticket()), end = s.next((m) => m.t === 'closed');
  other.send({ t: 'hello', win: 'window-two', w: 800, h: 600 });
  await call('POST', '/api/logout', {});
  assert.equal((await end).code, 4003);
  assert.equal(((await fs.stat(path.join(dir, 'browser', 'profile'))).mode & 0o777), 0o700);
});
