import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync, crc32 } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';
import { parsePmset } from '../server/system.js';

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

// ---- apps ----

/** Build a zip by hand, so tests can also make ones no normal tool would. */
function zip(entries) {
  const locals = [], centrals = [];
  let at = 0;
  for (const { name, data = '', size, crc } of entries) {
    const raw = Buffer.from(data), packed = deflateRawSync(raw), n = Buffer.from(name);
    const fields = Buffer.alloc(16);
    fields.writeUInt32LE(crc ?? crc32(raw), 0);
    fields.writeUInt32LE(packed.length, 4);
    fields.writeUInt32LE(size ?? raw.length, 8);
    fields.writeUInt16LE(n.length, 12);
    const l = Buffer.alloc(14);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(8, 8);
    const c = Buffer.alloc(16);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    const local = Buffer.concat([l, fields, n, packed]);
    locals.push(local);
    centrals.push(Buffer.concat([c, fields, tail, n]));
    at += local.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}
const upload = (buf) => fetch(`${base}/api/apps/upload`, { method: 'POST', headers: { cookie, 'x-myserver': '1' }, body: buf });
const manifest = (more) => ({ name: 'demo-main/app.json', data: JSON.stringify({ id: 'demo', name: 'Demo', ...more }) });

test('two tabs cannot overwrite each other’s app data', async () => {
  const url = '/api/doc?name=tasks';
  assert.deepEqual(await (await call('GET', url)).json(), { rev: 0, data: null });
  assert.equal((await (await call('PUT', url, { rev: 0, data: { a: 1 } })).json()).rev, 1);
  assert.equal((await call('PUT', url, { rev: 0, data: { a: 2 } })).status, 409);
  assert.equal((await (await call('PUT', url, { rev: 1, data: { a: 3 } })).json()).rev, 2);
  assert.equal((await call('GET', '/api/doc?name=ai_key')).status, 400);
});

test('an app installs, is served in a sandbox, updates and uninstalls', async () => {
  const pkg = (more) => zip([manifest(more), { name: 'demo-main/index.html', data: '<p>hi' }, { name: 'demo-main/js/a.js', data: '1' }]);
  const staged = await (await upload(pkg({ permissions: ['files:read'] }))).json();
  assert.deepEqual(staged.app.permissions, ['files:read']);
  assert.equal((await (await call('GET', '/api/apps')).json()).installed.length, 0, 'nothing is installed before you agree');
  assert.equal((await call('POST', '/api/apps/install', { token: 'other' })).status, 409);
  const app1 = await (await call('POST', '/api/apps/install', { token: staged.token })).json();

  // Served without a cookie, because a sandboxed page can't send one.
  const page = await fetch(`${base}/app/${app1.key}/`);
  assert.equal(await page.text(), '<p>hi');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /^sandbox allow-scripts/);
  assert.doesNotMatch(csp, /allow-same-origin|https:|allow-popups/);
  for (const p of [`/app/${app1.key}/..%2f..%2fmyserver.db`, `/app/${app1.key}/%2e%2e/x`, '/app/wrong/index.html', `/app/${app1.key}/js`]) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }

  const update = await (await upload(pkg({ version: '2', permissions: ['network'] }))).json();
  assert.deepEqual(update.replaces.permissions, ['files:read']);
  const app2 = await (await call('POST', '/api/apps/install', { token: update.token })).json();
  assert.notEqual(app2.key, app1.key);
  assert.match((await fetch(`${base}/app/${app2.key}/`)).headers.get('content-security-policy'), /connect-src [^;]*https:/);

  await call('PUT', '/api/doc?name=app:demo', { rev: 0, data: { x: 1 } });
  assert.equal((await call('POST', '/api/apps/uninstall', { id: 'demo' })).status, 200);
  assert.deepEqual((await (await call('GET', '/api/doc?name=app:demo')).json()).data, { x: 1 });
  assert.equal((await fetch(`${base}/app/${app2.key}/`)).status, 404);
  assert.deepEqual(await fs.readdir(path.join(dir, 'apps')), []);
});

test('bad app packages are refused', async () => {
  const page = { name: 'demo-main/index.html', data: 'x' };
  for (const [why, buf] of Object.entries({
    'not a zip': Buffer.from('hello'),
    'climbs out': zip([manifest(), page, { name: '../../evil.js', data: 'x' }]),
    absolute: zip([manifest(), page, { name: '/etc/evil', data: 'x' }]),
    'lies about size': zip([manifest(), page, { name: 'big', data: Buffer.alloc(1e6), size: 10 }]),
    'claims to be huge': zip([manifest(), page, { name: 'big', data: 'x', size: 4e9 }]),
    'wrong checksum': zip([manifest(), page, { name: 'f', data: 'x', crc: 1 }]),
    'no app.json': zip([page]),
    'bad id': zip([manifest({ id: '../x' }), page]),
    'unknown permission': zip([manifest({ permissions: ['everything'] }), page]),
    'missing page': zip([manifest()]),
    'odd icon': zip([manifest({ icon: 'index.html' }), page]),
  })) assert.equal((await upload(buf)).status, 400, why);
  assert.equal((await call('POST', '/api/apps/url', { url: 'file:///etc/passwd' })).status, 400);
  assert.equal((await call('POST', '/api/apps/link', { url: 'javascript:alert(1)' })).status, 400);
});

test('photo dates and song tags are read, and previews are kept', async () => {
  const tiff = Buffer.alloc(64);
  tiff.write('II*\0', 0, 'latin1');
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt32LE(26, 18);
  tiff.writeUInt16LE(1, 26); tiff.writeUInt16LE(0x9003, 28); tiff.writeUInt32LE(44, 36);
  tiff.write('2019:07:04 10:30:00\0', 44, 'latin1');
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 72]), Buffer.from('Exif\0\0'), tiff, Buffer.from([0xff, 0xda])]);
  const frame = (id, text) => Buffer.concat([Buffer.from(id), Buffer.from([0, 0, 0, text.length + 1, 0, 0, 3]), Buffer.from(text)]);
  const tags = Buffer.concat([frame('TIT2', 'Blue'), frame('TPE1', 'Somebody')]);
  const mp3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, tags.length]), tags]);
  await fs.writeFile(path.join(dir, 'files/Pictures/p.jpg'), jpg);
  await fs.writeFile(path.join(dir, 'files/Music/s.mp3'), mp3);
  await fs.writeFile(path.join(dir, 'files/Pictures/broken.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff]));

  const photos = await (await call('GET', '/api/media?kind=image')).json();
  assert.equal(photos.find((p) => p.name === 'p.jpg').taken, new Date(2019, 6, 4, 10, 30).getTime());
  assert.equal(photos.find((p) => p.name === 'broken.jpg').taken, null);
  const song = (await (await call('GET', '/api/media?kind=audio')).json()).find((s) => s.name === 's.mp3');
  assert.equal(song.title, 'Blue');
  assert.equal(song.artist, 'Somebody');

  const url = '/api/thumb?path=Pictures/p.jpg';
  assert.equal((await call('GET', url)).status, 204);
  const put = (body) => fetch(base + url, { method: 'PUT', headers: { cookie, 'x-myserver': '1' }, body });
  assert.equal((await put(Buffer.from('<script>'))).status, 400);
  assert.equal((await put(jpg)).status, 200);
  assert.equal((await call('GET', url)).headers.get('content-type'), 'image/jpeg');
  assert.equal((await call('GET', '/api/thumb?path=../myserver.db')).status, 400);
});

test('the AI key is never handed back, and Terminal is off by default', async () => {
  const key = 'sk-ant-test-0123456789abcdef';
  assert.equal((await call('PUT', '/api/ai/key', { key })).status, 200);
  const status = await (await call('GET', '/api/ai')).text();
  assert.deepEqual(JSON.parse(status).ready, true);
  for (const u of ['/api/ai', '/api/state', '/api/apps']) assert.doesNotMatch(await (await call('GET', u)).text(), /sk-ant/);
  await call('PUT', '/api/ai/key', { key: '' });
  assert.equal((await call('POST', '/api/term', { cols: 80, rows: 24 })).status, 403);
  for (const u of ['/api/term/stream?id=x', '/api/apps', '/api/media?kind=image', '/api/doc?name=tasks']) assert.equal((await fetch(base + u)).status, 401, u);
});

// ---- settings ----

test('devices are listed and can be signed out; locking ends the session', async () => {
  const other = `sid=${app.store.createSession('Other/1')}`;
  const as = (c) => call('GET', '/api/settings', undefined, { cookie: c });
  const all = await (await call('GET', '/api/sessions')).json();
  assert.equal(all.filter((s) => s.current).length, 1);
  await call('POST', '/api/sessions/end', { id: all.find((s) => s.agent === 'Other/1').id });
  assert.equal((await as(other)).status, 401);
  const third = `sid=${app.store.createSession()}`;
  assert.equal((await call('POST', '/api/lock', {}, { cookie: third })).status, 200);
  assert.equal((await as(third)).status, 401);
  assert.equal((await as(cookie)).status, 200);
});

test('app permissions can be taken back but never widened', async () => {
  const staged = await (await upload(zip([manifest({ permissions: ['files:read'] }), { name: 'demo-main/index.html', data: 'x' }]))).json();
  await call('POST', '/api/apps/install', { token: staged.token });
  const set = async (permissions) => (await (await call('POST', '/api/apps/permissions', { id: 'demo', permissions })).json()).permissions;
  assert.deepEqual(await set([]), []);
  assert.deepEqual(await set(['files:read', 'network']), ['files:read']);
  await call('POST', '/api/apps/uninstall', { id: 'demo', deleteData: true });
});

test('a backup holds everything except sessions and the AI key', async () => {
  const long = `${'long name '.repeat(15)}é.txt`;
  await call('PUT', `/api/write?path=${q(`Documents/${long}`)}`, 'long');
  await fs.writeFile(path.join(dir, 'files/Documents/exact.bin'), Buffer.alloc(1024, 7));
  const key = 'sk-ant-test-backup-0123456789';
  await call('PUT', '/api/ai/key', { key });
  const r = await call('GET', '/api/system/backup');
  assert.match(r.headers.get('content-disposition'), /myserver-backup-.*\.tar/);
  const tar = Buffer.from(await r.arrayBuffer());
  assert.ok(!tar.includes(key), 'the key is not in there, even in unused space');
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-'));
  await fs.writeFile(path.join(out, 'b.tar'), tar);
  execFileSync('tar', ['-xf', 'b.tar'], { cwd: out });
  assert.equal(await fs.readFile(path.join(out, 'data/files/Documents', long), 'utf8'), 'long');
  assert.deepEqual(await fs.readFile(path.join(out, 'data/files/Documents/exact.bin')), Buffer.alloc(1024, 7));
  const again = await createApp({ dataDir: path.join(out, 'data') });
  assert.equal(again.store.get('password'), app.store.get('password'));
  assert.equal(again.store.listSessions('x').length, 0);
  again.server.emit('close');
  assert.deepEqual((await fs.readdir(path.join(dir, 'tmp'))), []);
  await fs.rm(out, { recursive: true });
  await call('PUT', '/api/ai/key', { key: '' });
});

test('old Trash is only emptied if you ask for it', async () => {
  for (const [id, age] of [['old', 40], ['new', 1]]) {
    await fs.writeFile(path.join(dir, 'trash', id), 'x');
    app.store.addTrash({ id, path: `${id}.txt`, dir: false, size: 1, deleted: Date.now() - age * 864e5 });
  }
  const ids = async () => (await (await call('GET', '/api/trash')).json()).map((t) => t.id).filter((i) => ['old', 'new'].includes(i));
  await call('PUT', '/api/settings', {});
  assert.deepEqual(await ids(), ['new', 'old']);
  await call('PUT', '/api/settings', { trashDays: 30 });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await ids(), ['new']);
  await call('PUT', '/api/settings', {});
});

test('system status and storage', async () => {
  const s = await (await call('GET', '/api/system')).json();
  assert.ok(s.memory.used > 0 && s.memory.used < s.memory.total && s.load >= 0 && s.load <= 1);
  const u = await (await call('GET', '/api/system/usage')).json();
  assert.ok(u.kinds.documents > 0 && u.largest[0].size >= u.largest.at(-1).size);
  assert.deepEqual(parsePmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t85%; discharging; 4:10 remaining"), { percent: 85, charging: false });
  assert.deepEqual(parsePmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t99%; charging; 0:10 remaining"), { percent: 99, charging: true });
  assert.equal(parsePmset("Now drawing from 'AC Power'"), null);
  for (const u2 of ['/api/system', '/api/system/backup', '/api/sessions', '/api/system/update']) assert.equal((await fetch(base + u2)).status, 401, u2);
});

test('a database from the first version still opens', async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'old-'));
  const db = new DatabaseSync(path.join(d, 'myserver.db'));
  db.exec("CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL); INSERT INTO sessions VALUES ('abc', 9e15)");
  db.close();
  const old = await createApp({ dataDir: d });
  assert.equal(old.store.listSessions('x').length, 1);
  assert.ok(old.store.validSession(old.store.createSession('me')));
  old.server.emit('close');
  await fs.rm(d, { recursive: true });
});
