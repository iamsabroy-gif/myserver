import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

let dir, app, base, cookie;
const PW = 'correct horse battery';

const call = (method, url, body, headers = {}) =>
  fetch(base + url, {
    method,
    headers: { 'x-myserver': '1', ...(cookie && { cookie }), ...headers },
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });
const q = encodeURIComponent;
const names = async (p) => (await (await call('GET', `/api/list?path=${q(p)}`)).json()).map((e) => e.name).sort();

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myserver-'));
  app = await createApp({ dataDir: dir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => {
  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
  await fs.rm(dir, { recursive: true });
});

test('setup needs the code from the log and a long enough password', async () => {
  assert.equal((await call('GET', '/api/list?path=')).status, 401);
  assert.equal((await call('POST', '/api/setup', { code: 'nope', password: PW })).status, 403);
  const code = app.store.setupCode();
  assert.equal((await call('POST', '/api/setup', { code, password: 'short' })).status, 400);
  const r = await call('POST', '/api/setup', { code, password: PW });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('POST', '/api/setup', { code, password: PW })).status, 409);
});

test('changes without the custom header are refused', async () => {
  const r = await fetch(base + '/api/mkdir', { method: 'POST', headers: { cookie }, body: '{"path":"x"}' });
  assert.equal(r.status, 403);
});

test('paths and links cannot leave the files folder', async () => {
  await fs.writeFile(path.join(dir, 'secret.txt'), 'secret');
  await fs.symlink(dir, path.join(dir, 'files', 'escape'));
  await fs.symlink(path.join(dir, 'new.txt'), path.join(dir, 'files', 'dangling'));
  for (const p of ['../secret.txt', 'Documents/../../secret.txt', 'escape/secret.txt', 'a\0b']) {
    assert.ok([400, 403].includes((await call('GET', `/api/raw?path=${q(p)}`)).status), p);
    assert.ok([400, 403].includes((await call('PUT', `/api/write?path=${q(p)}&overwrite`, 'x')).status), p);
  }
  assert.equal((await call('POST', '/api/copy', { from: 'Documents', toDir: 'escape' })).status, 403);
  assert.equal((await call('POST', '/api/mkdir', { path: 'dangling/x' })).status, 403);
  assert.equal(await fs.readFile(path.join(dir, 'secret.txt'), 'utf8'), 'secret');
  // The links themselves can still be thrown away.
  assert.equal((await call('POST', '/api/trash', { paths: ['escape', 'dangling'] })).status, 200);
  assert.equal(await fs.readFile(path.join(dir, 'secret.txt'), 'utf8'), 'secret');
});

test('static files cannot leave the public folder', async () => {
  assert.equal((await call('GET', '/%2e%2e%2fserver%2findex.js')).status, 404);
  assert.equal((await call('GET', '/%zz')).status, 400);
});

test('uploads never overwrite, even at the same moment', async () => {
  const n = 12;
  const rs = await Promise.all(Array.from({ length: n }, (_, i) => call('PUT', '/api/write?path=Race/n.txt', `body ${i}`)));
  assert.ok(rs.every((r) => r.ok));
  const expected = ['n.txt', ...Array.from({ length: n - 1 }, (_, i) => `n (${i + 1}).txt`)];
  assert.deepEqual(await names('Race'), expected.sort());
  const bodies = await Promise.all(expected.map((f) => fs.readFile(path.join(dir, 'files/Race', f), 'utf8')));
  assert.equal(new Set(bodies).size, n);
});

test('saving detects a change made elsewhere', async () => {
  const { mtime } = await (await call('PUT', '/api/write?path=e.txt', 'one')).json();
  const saved = await call('PUT', `/api/write?path=e.txt&overwrite&ifMtime=${mtime}`, 'two');
  assert.equal(saved.status, 200);
  await fs.utimes(path.join(dir, 'files/e.txt'), 1, 1);
  assert.equal((await call('PUT', `/api/write?path=e.txt&overwrite&ifMtime=${mtime}`, 'three')).status, 409);
  assert.equal(await (await call('GET', '/api/raw?path=e.txt')).text(), 'two');
});

test('ranges', async () => {
  await call('PUT', '/api/write?path=r.mp3', '0123456789');
  const get = (range) => call('GET', '/api/raw?path=r.mp3', undefined, { range });
  let r = await get('bytes=2-4');
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 2-4/10');
  assert.equal(await r.text(), '234');
  assert.equal(await (await get('bytes=-3')).text(), '789');
  assert.equal(await (await get('bytes=7-')).text(), '789');
  assert.equal((await get('bytes=50-')).status, 416);
});

test('uploaded web pages are never shown as pages', async () => {
  await call('PUT', '/api/write?path=x.html', '<script>1</script>');
  const r = await call('GET', '/api/raw?path=x.html');
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  assert.match(r.headers.get('content-security-policy'), /^sandbox/);
});

test('move and copy', async () => {
  await call('POST', '/api/mkdir', { path: 'A' });
  await call('PUT', '/api/write?path=A/f.txt', 'f');
  assert.equal((await call('POST', '/api/move', { from: 'A', to: 'A/B' })).status, 400);
  assert.equal((await call('POST', '/api/copy', { from: 'A', toDir: 'A' })).status, 400);
  assert.equal((await call('POST', '/api/move', { from: 'A', to: 'Documents' })).status, 409);
  assert.equal((await call('POST', '/api/move', { from: 'Desktop', to: 'D' })).status, 400);
  assert.equal((await (await call('POST', '/api/copy', { from: 'A', toDir: '' })).json()).path, 'A (1)');
  assert.equal((await call('POST', '/api/move', { from: 'A (1)', to: 'Documents/A' })).status, 200);
  assert.deepEqual(await names('Documents/A'), ['f.txt']);
});

test('trash, restore and delete forever', async () => {
  await call('PUT', '/api/write?path=T/t.txt', 'old');
  await call('POST', '/api/trash', { paths: ['T/t.txt'] });
  await call('PUT', '/api/write?path=T/t.txt', 'new');
  const find = async () => (await (await call('GET', '/api/trash')).json()).find((t) => t.path === 'T/t.txt');
  const { id } = await find();
  assert.equal((await call('POST', '/api/trash/restore', { ids: [id] })).status, 200);
  assert.deepEqual(await names('T'), ['t (1).txt', 't.txt']);
  await call('POST', '/api/trash', { paths: ['T/t.txt'] });
  await call('POST', '/api/trash/delete', { ids: [(await find()).id, '../files'] });
  assert.equal(await find(), undefined);
  assert.deepEqual(await names('T'), ['t (1).txt']);
});

test('search', async () => {
  const r = await (await call('GET', '/api/search?q=WELCOME')).json();
  assert.deepEqual(r.map((e) => e.path), ['Desktop/Welcome.txt']);
});

test('changing the password signs out other devices; guessing is limited', async () => {
  const old = cookie;
  const r = await call('POST', '/api/password', { current: PW, password: 'a brand new password' });
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/disk')).status, 200);
  assert.equal((await call('GET', '/api/disk', undefined, { cookie: old })).status, 401);
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/api/login', { password: 'x' })).status, 403);
  assert.equal((await call('POST', '/api/login', { password: 'a brand new password' })).status, 429);
  assert.equal((await call('GET', '/api/disk')).status, 200);
});
