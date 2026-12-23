import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync, deflateSync, crc32 } from 'node:zlib';
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';
import { parsePmset } from '../server/system.js';
import { totp, base32 } from '../server/twofactor.js';
import { encrypt } from '../server/push.js';
import http from 'node:http';
import { exif } from '../server/media.js';
import { excerpt } from '../server/search.js';
import { pdfText } from '../server/pdftext.js';
import { zoneNamed, ringing } from '../public/js/when.js';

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
  assert.equal(photos.find((p) => p.name === 'broken.jpg').taken, undefined);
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

// ---- two-factor sign-in ----

test('two-factor sign-in', async () => {
  // The example from RFC 6238
  assert.equal(totp(Buffer.from('12345678901234567890'), Math.floor(1111111109 / 30)), '081804');
  assert.equal(base32(Buffer.from('foobar')), 'MZXW6YTBOI');

  const own = await fs.mkdtemp(path.join(os.tmpdir(), 'two-'));
  const a = await createApp({ dataDir: own });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  const jar = {};
  const go = async (url, body, cookies = jar) => {
    const r = await fetch(`http://127.0.0.1:${a.server.address().port}${url}`, {
      method: 'POST', body: JSON.stringify(body ?? {}),
      headers: { 'x-myserver': '1', cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); v ? cookies[k] = v : delete cookies[k]; }
    return { status: r.status, ...(await r.json()) };
  };
  await go('/api/setup', { code: a.store.setupCode(), password: PW });
  const other = {};
  await go('/api/login', { password: PW }, other);
  assert.equal((await go('/api/2fa', { action: 'start', password: 'no' })).status, 403);
  await go('/api/2fa', { action: 'start', password: PW });
  assert.equal((await go('/api/2fa', { action: 'enable', code: '12' })).status, 403);
  const { secret } = await go('/api/2fa', { action: 'start', password: PW });
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = () => Math.floor(Date.now() / 30000);
  const { codes } = await go('/api/2fa', { action: 'enable', code: totp(key, step() - 1) });
  assert.equal(codes.length, 10);
  assert.equal((await go('/api/lock', {}, other)).status, 401, 'other devices are signed out');

  const fresh = {};
  assert.deepEqual(await go('/api/login', { password: PW }, fresh), { status: 200, needCode: true });
  assert.deepEqual(fresh, {}, 'no session yet');
  const code = totp(key, step());
  assert.equal((await go('/api/login', { password: PW, code: '000000' === code ? '111111' : '000000' }, fresh)).status, 403);
  assert.equal((await go('/api/login', { password: PW, code, trust: true }, fresh)).ok, true);
  assert.equal((await go('/api/login', { password: PW, code }, {})).status, 403, 'a code works once');
  assert.equal((await go('/api/login', { password: PW, code: codes[0] }, {})).ok, true);
  assert.equal((await go('/api/login', { password: PW, code: codes[0] }, {})).status, 403, 'so does a recovery code');

  delete fresh.sid;
  assert.equal((await go('/api/login', { password: PW }, fresh)).ok, true, 'a trusted device skips the code');
  await go('/api/lock');
  assert.equal((await go('/api/login', { password: PW })).ok, true, 'and so does unlocking');
  await go('/api/logout');
  assert.equal((await go('/api/login', { password: PW })).needCode, true, 'but not signing in after signing out');
  await go('/api/sessions/end', {}, fresh);
  delete fresh.sid;
  assert.equal((await go('/api/login', { password: PW }, fresh)).needCode, true, 'signing devices out ends trust');
  assert.equal((await go('/api/login', { password: PW, code: codes[1] })).ok, true);
  await go('/api/2fa', { action: 'disable', password: PW });
  assert.equal((await go('/api/login', { password: PW }, {})).ok, true);
  a.server.closeAllConnections();
  await new Promise((r) => a.server.close(r));
  await fs.rm(own, { recursive: true });
});

test('guessing codes runs into the same limit as guessing passwords', async () => {
  const own = await fs.mkdtemp(path.join(os.tmpdir(), 'two-'));
  const a = await createApp({ dataDir: own });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  await a.store.setPassword(PW);
  a.store.set('twofactor', JSON.stringify({ secret: '00'.repeat(20), used: 9e9, codes: [] }));
  const seen = [];
  for (let i = 0; i < 12; i++) {
    seen.push((await fetch(`http://127.0.0.1:${a.server.address().port}/api/login`, { method: 'POST', headers: { 'x-myserver': '1' }, body: JSON.stringify({ password: PW, ...(i % 2 && { code: '123456' }) }) })).status);
  }
  assert.deepEqual(seen.slice(-2), [429, 429]);
  a.store.resetPassword();
  assert.equal(a.store.get('twofactor') ?? null, null, 'resetting the password also turns this off');
  a.server.closeAllConnections();
  await new Promise((r) => a.server.close(r));
  await fs.rm(own, { recursive: true });
});

// ---- zip ----

test('folders download as a zip, and zips unpack again', async () => {
  const z = path.join(dir, 'files', 'Zipme');
  await fs.mkdir(path.join(z, 'empty'), { recursive: true });
  await fs.mkdir(path.join(z, 'sub'), { recursive: true });
  const noise = Buffer.from(Array.from({ length: 700_000 }, (_, i) => (i * i * 31 + i) >> 3 & 255));
  await fs.writeFile(path.join(z, 'sub', 'é ü.bin'), noise);
  await fs.writeFile(path.join(z, 'zero.txt'), '');
  await fs.symlink('/etc/passwd', path.join(z, 'link'));
  const { token } = await (await call('POST', '/api/zip/prepare', { paths: ['Zipme'] })).json();
  const r = await call('GET', `/api/zip?token=${token}`);
  assert.match(r.headers.get('content-disposition'), /Zipme\.zip/);
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'zip-'));
  await fs.writeFile(path.join(out, 'a.zip'), Buffer.from(await r.arrayBuffer()));
  assert.equal((await call('GET', `/api/zip?token=${token}`)).status, 404, 'a link works once');
  // Someone else's reader has to agree with ours.
  execFileSync('python3', ['-I', '-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;z.extractall(sys.argv[2])', path.join(out, 'a.zip'), out]);
  assert.deepEqual(await fs.readFile(path.join(out, 'Zipme/sub/é ü.bin')), noise);
  assert.deepEqual((await fs.readdir(path.join(out, 'Zipme'))).sort(), ['empty', 'sub', 'zero.txt']);

  assert.equal((await (await call('POST', '/api/zip', { paths: ['Zipme'] })).json()).path, 'Zipme.zip');
  assert.equal((await (await call('POST', '/api/unzip', { path: 'Zipme.zip' })).json()).path, 'Zipme (1)');
  assert.deepEqual(await fs.readFile(path.join(dir, 'files/Zipme (1)/sub/é ü.bin')), noise);
  // And ours has to read someone else's.
  await fs.writeFile(path.join(dir, 'files', 'Two.zip'), zip([{ name: 'a.txt', data: 'A' }, { name: 'b/c.txt', data: 'C' }]));
  assert.equal((await (await call('POST', '/api/unzip', { path: 'Two.zip' })).json()).path, 'Two');
  assert.equal(await fs.readFile(path.join(dir, 'files/Two/b/c.txt'), 'utf8'), 'C');
  await fs.rm(out, { recursive: true });
});

test('zips that are unsafe or broken leave nothing behind', async () => {
  const good = zip([{ name: 'a.txt', data: 'hello hello hello' }]);
  const broken = Buffer.from(good);
  broken[36] ^= 255;
  const cases = [
    zip([{ name: '../../evil.txt', data: 'x' }]), zip([{ name: '/abs.txt', data: 'x' }]), zip([{ name: 'a\\..\\..\\evil.txt', data: 'x' }]),
    zip([{ name: 'a', data: 'x' }, { name: 'a/b', data: 'x' }]), broken, good.subarray(0, good.length - 30), Buffer.from('not a zip'), Buffer.alloc(0),
  ];
  const before = await names('');
  for (const [i, c] of cases.entries()) {
    await fs.writeFile(path.join(dir, 'files', 'bad.zip'), c);
    const r = await call('POST', '/api/unzip', { path: 'bad.zip' });
    assert.equal(r.status, 400, `case ${i}: ${await r.text()}`);
  }
  await fs.rm(path.join(dir, 'files', 'bad.zip'));
  assert.deepEqual(await names(''), before);
  assert.deepEqual(await fs.readdir(path.join(dir, 'tmp')), []);
});

// ---- automatic backups ----

test('automatic backups run when due, keep a few, and notice a missing drive', async () => {
  const drive = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-'));
  const put = (c) => call('PUT', '/api/system/backups', { every: 1, keep: 3, dir: '', ...c });
  for (const d of ['relative', path.join(dir, 'files'), dir, '/does/not/exist']) assert.equal((await put({ dir: d })).status, 400, d);
  const older = [1, 2, 3, 4].map((n) => `myserver-auto-2020-01-0${n}-000000.tar`);
  for (const n of [...older, 'my own.tar', 'myserver-backup-2020-01-01.tar']) await fs.writeFile(path.join(drive, n), 'x');
  assert.equal((await put({ dir: drive })).status, 200); // never made one, so it starts right away
  await app.backups.run();
  let s = await (await call('GET', '/api/system/backups')).json();
  assert.equal(s.list.length, 3);
  assert.deepEqual((await fs.readdir(drive)).filter((n) => !n.startsWith('myserver-auto')).sort(), ['.myserver-backups', 'my own.tar', 'myserver-backup-2020-01-01.tar']);
  assert.match(execFileSync('tar', ['-tf', path.join(drive, s.name)]).toString(), /data\/myserver\.db/);
  assert.equal(app.backups.tick(), undefined, 'not due yet');
  app.store.set('backup_state', JSON.stringify({ last: Date.now() - 25 * 3600e3 }));
  await fs.rm(path.join(drive, '.myserver-backups'));
  await app.backups.tick();
  s = await (await call('GET', '/api/system/backups')).json();
  assert.match(s.error, /Is the drive connected/);
  assert.equal(app.backups.tick(), undefined, 'waits before trying again');
  await call('PUT', '/api/settings', {});
  assert.equal((await (await call('GET', '/api/system/backups')).json()).every, 1, 'resetting settings leaves backups on');
  await put({ every: 0 });
  await call('POST', '/api/system/backups');
  s = await (await call('GET', '/api/system/backups')).json();
  assert.ok(s.list.length === 1 && !s.error && s.folder.endsWith('backups'));
  await fs.rm(drive, { recursive: true });
});

// ---- earlier versions ----

test('overwriting keeps the earlier version, which follows the file', async () => {
  const put = (body, more = '') => call('PUT', `/api/write?path=Documents/v.txt&overwrite${more}`, body);
  const list = async (p = 'Documents/v.txt') => (await call('GET', `/api/versions?path=${q(p)}`)).json();
  await put('one');
  assert.deepEqual(await list(), []);
  await put('two');
  await put('three');
  assert.equal((await list()).length, 2);
  const [newest, oldest] = await list();
  assert.equal(await (await call('GET', `/api/versions/raw?id=${newest.id}`)).text(), 'two');
  assert.equal((await call('POST', '/api/versions/restore', { id: oldest.id })).status, 200);
  assert.equal(await fs.readFile(path.join(dir, 'files/Documents/v.txt'), 'utf8'), 'one');
  assert.equal(await (await call('GET', `/api/versions/raw?id=${(await list())[0].id}`)).text(), 'three', 'what it replaced is kept too');

  await put('typing 1', '&auto');
  await put('typing 12', '&auto');
  assert.equal((await list()).length, 3, 'typing doesn’t fill the list');
  await put('', '&auto');
  assert.equal((await list()).length, 4, 'unless a lot disappears');

  await call('POST', '/api/move', { from: 'Documents', to: 'Docs %_' });
  assert.equal((await list('Docs %_/v.txt')).length, 4);
  await call('POST', '/api/move', { from: 'Docs %_', to: 'Documents' });
  await call('POST', '/api/trash', { paths: ['Documents/v.txt'] });
  assert.equal((await list()).length, 0);
  assert.equal((await call('GET', `/api/versions/raw?id=${oldest.id}`)).status, 404);
  const [t] = await (await call('GET', '/api/trash')).json();
  await call('POST', '/api/trash/restore', { ids: [t.id] });
  assert.equal((await list()).length, 4);
  for (let i = 0; i < 60; i++) await put(`n${i}`);
  assert.equal((await list()).length, 50);
  assert.equal((await fs.readdir(path.join(dir, 'versions'))).length, app.store.allVersions().length, 'nothing is left behind');
  await call('POST', '/api/trash', { paths: ['Documents/v.txt'] });
  const [u] = await (await call('GET', '/api/trash')).json();
  await call('POST', '/api/trash/delete', { ids: [u.id] });
  assert.equal(app.store.allVersions().filter((v) => app.store.getVersion(v.id).path.includes('v.txt') || app.store.getVersion(v.id).path.includes(u.id)).length, 0);
  assert.equal((await fs.readdir(path.join(dir, 'versions'))).length, app.store.allVersions().length);
});

// ---- shared links ----

test('a shared link opens only what was shared', async () => {
  const f = path.join(dir, 'files');
  await fs.mkdir(path.join(f, 'Shared/sub'), { recursive: true });
  await fs.writeFile(path.join(f, 'Shared/a.txt'), 'hello');
  await fs.writeFile(path.join(f, 'Shared/sub/b.html'), '<script>1</script>');
  await fs.writeFile(path.join(f, 'Shared2.txt'), 'private');
  await fs.symlink(path.join(f, 'Shared2.txt'), path.join(f, 'Shared/link.txt'));
  await fs.symlink(path.join(f, 'Documents'), path.join(f, 'Shared/dirlink'));
  assert.equal((await call('POST', '/api/shares', { path: '', days: 0 })).status, 400);
  const { token } = await (await call('POST', '/api/shares', { path: 'Shared', days: 7 })).json();
  const see = (what, opts = {}) => fetch(`${base}/s/${token}/${what}`, opts); // no cookie
  const l = await (await see('list')).json();
  assert.deepEqual(l.items.map((i) => i.name).sort(), ['a.txt', 'sub']);
  assert.equal(await (await see('raw?path=a.txt')).text(), 'hello');
  assert.match((await see('raw?path=sub/b.html')).headers.get('content-disposition'), /^attachment/);
  for (const p of ['../Shared2.txt', 'sub/../../Shared2.txt', 'link.txt', 'dirlink', 'dirlink/v.txt', 'nope']) assert.ok((await see(`raw?path=${q(p)}`)).status >= 400, p);
  assert.equal((await see('list?path=dirlink')).status, 404);
  assert.equal((await fetch(`${base}/api/list?path=Shared`)).status, 401, 'nothing else opens up');
  assert.equal((await fetch(`${base}/s/${'x'.repeat(22)}/list`)).status, 404);
  assert.equal((await fetch(`${base}/s/${token}`)).headers.get('content-type'), 'text/html; charset=utf-8');
  await fs.writeFile(path.join(dir, 's.zip'), Buffer.from(await (await see('zip')).arrayBuffer()));
  assert.ok(!execFileSync('unzip', ['-l', path.join(dir, 's.zip')]).toString().includes('link'));

  await call('POST', '/api/move', { from: 'Shared', to: 'Documents/Moved' });
  assert.equal((await (await see('list')).json()).name, 'Moved', 'follows a move');
  await call('POST', '/api/trash', { paths: ['Documents/Moved'] });
  assert.equal((await see('list')).status, 404, 'stops in the Trash');
  await fs.mkdir(path.join(f, 'Documents/Moved'));
  assert.equal((await see('list')).status, 404, 'and isn’t taken over by a new folder');
  const [t] = await (await call('GET', '/api/trash')).json();
  await call('POST', '/api/trash/restore', { ids: [t.id] });
  assert.equal((await see('list')).status, 200);
  assert.equal((await (await call('GET', '/api/shares')).json())[0].opened, 3);
  await call('POST', '/api/shares/remove', { token });
  assert.equal((await see('list')).status, 404);
});

test('a shared link can have a password and an end date', async () => {
  await fs.writeFile(path.join(dir, 'files/pw.txt'), 'secret');
  const { token } = await (await call('POST', '/api/shares', { path: 'pw.txt', days: 1, password: 'open sesame' })).json();
  const to = (what, headers = {}, body) => fetch(`${base}/s/${token}/${what}`, { headers, ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  assert.equal((await to('list')).status, 401);
  assert.equal((await to('raw')).status, 401);
  assert.equal((await to('raw', { cookie: `share=${'0'.repeat(64)}` })).status, 401);
  assert.equal((await to('open', { 'x-myserver': '1' }, { password: 'no' })).status, 403);
  const r = await to('open', { 'x-myserver': '1' }, { password: 'open sesame' });
  const jar = r.headers.get('set-cookie');
  assert.match(jar, new RegExp(`HttpOnly; SameSite=Strict; Path=/s/${token}`));
  assert.equal(await (await to('raw', { cookie: jar.split(';')[0] })).text(), 'secret');
  const real = Date.now;
  Date.now = () => real() + 16 * 60_000; // earlier tests used up some attempts
  const tries = [];
  for (let i = 0; i < 11; i++) tries.push((await to('open', { 'x-myserver': '1' }, { password: 'no' })).status);
  assert.equal(tries.at(-1), 429);
  assert.equal((await call('POST', '/api/2fa', { action: 'disable', password: 'wrong' })).status, 403, 'visitors can’t lock the owner out');
  Date.now = real;
  assert.equal((await (await call('GET', '/api/shares')).json()).find((s) => s.token === token).password, true, 'the hash stays on the server');
  Date.now = () => real() + 2 * 864e5;
  try { assert.equal((await to('raw', { cookie: jar.split(';')[0] })).status, 404); } finally { Date.now = real; }
});

// ---- words inside files ----

test('search finds words inside text files and PDFs', async () => {
  const f = path.join(dir, 'files');
  await fs.mkdir(path.join(f, 'Notes'), { recursive: true });
  await fs.writeFile(path.join(f, 'Notes/trip.md'), '# Trip\nWe stay at the Café Zebra near the আমার সোনার বাংলা station');
  await fs.writeFile(path.join(f, 'data.csv'), 'zebra crossing\0binary');
  // A small PDF by hand: one compressed page, one plain, split words and an escape.
  const content = 'BT /F1 12 Tf 72 700 Td (Quarter\\154y) Tj 60 0 Td (zeb) Tj [(ra) -400 (herd)] TJ T* ET';
  const z = deflateSync(Buffer.from(content));
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj\n2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1/Resources<</Font<</F1 5 0 R>>>>>> endobj\n3 0 obj <</Type/Page/Parent 2 0 R/Contents 4 0 R>> endobj\n5 0 obj <</Type/Font/Subtype/Type1/BaseFont/Helvetica>> endobj\n4 0 obj <</Filter/FlateDecode/Length ${z.length}>> stream\n`), z, Buffer.from('\nendstream endobj\ntrailer <</Root 1 0 R>>')]);
  assert.equal(pdfText(pdf).trim(), 'Quarterly zebra herd');
  await fs.writeFile(path.join(f, 'report.pdf'), pdf);
  await fs.writeFile(path.join(f, 'broken.pdf'), Buffer.concat([pdf.subarray(0, 300), Buffer.alloc(50)]));
  const find = async (w, under = '') => (await (await call('GET', `/api/search/text?q=${q(w)}&under=${q(under)}`)).json()).found;
  await app.search.refresh();
  assert.deepEqual((await find('zebr')).map((r) => r.path).sort(), ['Notes/trip.md', 'report.pdf']);
  assert.match((await find('cafe zebra'))[0].snippet, /\x01Café\x02 \x01Zebra\x02/);
  assert.equal((await find('সোনার')).length, 1);
  assert.deepEqual((await find('zebra', 'Notes/')).map((r) => r.path), ['Notes/trip.md']);
  assert.deepEqual(await find('" OR * NOT ('), []);
  await call('POST', '/api/move', { from: 'report.pdf', to: 'Documents/r2.pdf' });
  await fs.writeFile(path.join(f, 'Notes/trip.md'), 'nothing here');
  assert.deepEqual((await find('zebra')).map((r) => r.path), ['Documents/r2.pdf']);
});

// ---- notifications ----

test('excerpts show where the words are', () => {
  const text = `${'filler words here '.repeat(40)}the budget. ${'more filler '.repeat(40)}the Résumé and the budgets for May ${'end '.repeat(80)}`;
  const s = excerpt(text, ['budget', 'resume']);
  assert.match(s, /^….* the \x01Résumé\x02 and the \x01budgets\x02 for May end .*…$/);
  assert.ok(s.length < 220);
  assert.equal(excerpt('nothing', ['budget']), null);
  assert.equal(excerpt('cat', ['cat']), '\x01cat\x02');
  const start = Date.now();
  excerpt('spam '.repeat(400_000), ['spam', 'sp']);
  assert.ok(Date.now() - start < 1500);
});

test('tags follow a file and are forgotten with it', async () => {
  await call('PUT', '/api/write?path=Documents/tagged.txt', 'x');
  assert.equal((await call('POST', '/api/labels', { paths: ['Documents/tagged.txt'], label: 'red', on: true })).status, 200);
  assert.equal((await call('POST', '/api/labels', { paths: ['Documents/tagged.txt'], label: 'nope', on: true })).status, 400);
  await call('POST', '/api/move', { from: 'Documents/tagged.txt', to: 'Documents/t2.txt' });
  const red = async () => (await (await call('GET', '/api/labels?label=red')).json()).map((f) => f.path);
  assert.deepEqual(await red(), ['Documents/t2.txt']);
  const listed = (await (await call('GET', '/api/list?path=Documents')).json()).find((f) => f.name === 't2.txt');
  assert.deepEqual(listed.labels, ['red']);
  await call('POST', '/api/trash', { paths: ['Documents/t2.txt'] });
  assert.deepEqual(await red(), []);
  const t = (await (await call('GET', '/api/trash')).json()).find((x) => x.path === 'Documents/t2.txt');
  await call('POST', '/api/trash/restore', { ids: [t.id] });
  assert.deepEqual(await red(), ['Documents/t2.txt']);
  await call('POST', '/api/labels', { paths: ['Documents/t2.txt'], label: 'red', on: false });
  assert.deepEqual(await red(), []);
});

test('duplicates are found by content, not by name or size', async () => {
  const big = 'a'.repeat(70_000);
  for (const [n, body] of [['d1.bin', `${big}1`], ['d2.bin', `${big}1`], ['d3.bin', `${big}2`]]) await call('PUT', `/api/write?path=Dup/${n}`, body);
  const groups = await (await call('GET', '/api/duplicates')).json();
  const mine = groups.filter((g) => g.files.some((f) => f.path.startsWith('Dup/')));
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].files.map((f) => f.name).sort(), ['d1.bin', 'd2.bin']);
});

test('a big upload carries on where it stopped', async () => {
  const start = async (more) => (await call('POST', '/api/upload', { path: 'Big/movie.bin', size: 10, mtime: 1e12, ...more })).json();
  const { id, have } = await start();
  assert.equal(have, 0);
  const put = (at, body) => call('PUT', `/api/upload?id=${id}&at=${at}`, body);
  assert.equal((await (await put(0, 'hello')).json()).have, 5);
  assert.equal((await put(0, 'hello')).status, 409);
  assert.equal((await start()).have, 5);
  const last = await (await put(5, 'world')).json();
  assert.equal(last.made.path, 'Big/movie.bin');
  assert.equal(last.made.mtime, 1e12);
  assert.equal(await (await call('GET', '/api/raw?path=Big/movie.bin')).text(), 'helloworld');
  assert.equal((await put(10, 'x')).status, 410);
  const b = await start();
  assert.equal(b.have, 0);
  assert.equal((await call('PUT', `/api/upload?id=${b.id}&at=0`, 'far too long for this')).status, 400);
  assert.equal((await call('POST', '/api/upload', { path: '../x', size: 3 })).status >= 400, true);
});

test('photos say where they were taken', () => {
  // A TIFF block with one GPS table: 22° 34' 12" N, 88° 21' 36" E
  const t = Buffer.alloc(140);
  t.write('MM\0*', 0, 'latin1'); t.writeUInt32BE(8, 4);
  t.writeUInt16BE(1, 8); t.writeUInt16BE(0x8825, 10); t.writeUInt16BE(4, 12); t.writeUInt32BE(1, 14); t.writeUInt32BE(26, 18);
  t.writeUInt16BE(4, 26);
  const put = (i, tag, type, n, v) => { const o = 28 + i * 12; t.writeUInt16BE(tag, o); t.writeUInt16BE(type, o + 2); t.writeUInt32BE(n, o + 4); typeof v === 'string' ? t.write(v, o + 8, 'latin1') : t.writeUInt32BE(v, o + 8); };
  put(0, 1, 2, 2, 'N\0'); put(1, 2, 5, 3, 90); put(2, 3, 2, 2, 'E\0'); put(3, 4, 5, 3, 114);
  [22, 34, 12, 88, 21, 36].forEach((n, i) => { t.writeUInt32BE(n, 90 + i * 8 - (i > 2 ? 0 : 0)); t.writeUInt32BE(1, 94 + i * 8); });
  const app1 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, t.length + 8]), Buffer.from('Exif\0\0', 'latin1'), t]);
  assert.deepEqual(exif(app1), { lat: 22.57, lon: 88.36 });
  const heic = Buffer.concat([Buffer.from('\0\0\0\x18ftypheic', 'latin1'), Buffer.alloc(50), Buffer.from('Exif\0\0', 'latin1'), t]);
  assert.deepEqual(exif(heic), { lat: 22.57, lon: 88.36 });
  assert.deepEqual(exif(Buffer.from('not a photo')), {});
});

test('feeds are fetched and decoded', async () => {
  const s = http.createServer((req, res) => {
    if (req.url === '/bad') return res.writeHead(500).end();
    res.setHeader('content-type', 'application/xml');
    res.end(Buffer.from('<?xml version="1.0" encoding="iso-8859-1"?><rss>caf\u00e9</rss>', 'latin1'));
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}`;
  assert.match((await (await call('POST', '/api/feed', { url: `${at}/x` })).json()).text, /café/);
  assert.equal((await call('POST', '/api/feed', { url: `${at}/bad` })).status, 502);
  assert.equal((await call('POST', '/api/feed', { url: 'file:///etc/passwd' })).status, 400);
  s.close();
});

test('push messages are encrypted as RFC 8291 says', () => {
  const b = (s) => Buffer.from(s, 'base64url');
  const out = encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, b('DGv6ra1nlYgDCS1FRnbzlw'), b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('time zones and clock changes', () => {
  const ny = zoneNamed('America/New_York');
  assert.equal(ny.at('2026-12-24', '09:00'), Date.parse('2026-12-24T14:00Z'));
  assert.equal(ny.at('2026-07-04', '09:00'), Date.parse('2026-07-04T13:00Z'));
  assert.equal(ny.at('2026-03-08', '02:30'), Date.parse('2026-03-08T07:30Z'), 'a time that’s skipped still comes');
  assert.equal(ny.at('2026-03-08', '03:30'), Date.parse('2026-03-08T07:30Z'));
  assert.equal(ny.day(Date.parse('2026-01-01T03:00Z')), '2025-12-31');
  assert.equal(zoneNamed('Asia/Kolkata').at('2026-12-24', '09:00'), Date.parse('2026-12-24T03:30Z'));
  const at = Date.parse('2026-12-24T14:00Z');
  const alarm = { on: true, id: 'a', time: '09:00', days: [4] };
  assert.equal(ringing({ alarms: [alarm] }, at - 1, at, ny).length, 1);
  assert.equal(ringing({ alarms: [{ ...alarm, days: [5] }] }, at - 1, at, ny).length, 0);
  assert.equal(ringing({ alarms: [{ ...alarm, days: [], date: '2026-12-24' }], timers: [{ id: 't', end: at }] }, at - 1, at, ny).length, 2);
  assert.equal(ringing({ alarms: [alarm] }, at, at + 9e4, ny).length, 0, 'once only');
});

test('reminders reach devices, once, in their own time zone', async () => {
  const own = await fs.mkdtemp(path.join(os.tmpdir(), 'push-'));
  const sent = [];
  let answer = 201;
  const a = await createApp({ dataDir: own, pushFetch: async (url, o) => { sent.push({ url, ...o }); return new Response(null, { status: answer }); } });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  await a.store.setPassword(PW);
  const go = async (url, body, session) => (await fetch(`http://127.0.0.1:${a.server.address().port}${url}`, { method: 'POST', headers: { 'x-myserver': '1', cookie: `sid=${session}` }, body: JSON.stringify(body) }));
  const [one, other] = [a.store.createSession('phone'), a.store.createSession('mac')];
  const device = createECDH('prime256v1');
  device.generateKeys();
  const keys = { p256dh: device.getPublicKey('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') };
  assert.equal((await go('/api/push', { endpoint: 'http://push.test/1', keys, zone: 'Asia/Kolkata' }, one)).status, 400);
  assert.equal((await go('/api/push', { endpoint: 'https://push.test/1', keys, zone: 'Nowhere/X' }, one)).status, 400);
  assert.equal((await go('/api/push', { endpoint: 'https://push.test/1', keys, zone: 'Asia/Kolkata' }, one)).status, 200);
  assert.equal((await go('/api/push', { endpoint: 'https://push.test/2', keys, zone: 'America/New_York' }, other)).status, 200);
  const start = Date.now() + 864e5;
  const day = zoneNamed('Asia/Kolkata').day(start);
  a.store.saveDoc('calendar', 0, { events: [{ title: 'broken', date: 'x', start: '09:00' }, { title: 'Dentist', date: day, start: '23:30', remind: '10' }] });
  const at = zoneNamed('Asia/Kolkata').at(day, '23:20');
  await a.push.tick(at - 1000);
  sent.length = 0;
  await a.push.tick(at + 1000);
  await a.push.tick(at + 11_000);
  assert.deepEqual(sent.map((s) => s.url), ['https://push.test/1']);
  // Read it the way the phone would.
  const m = sent[0].body, salt = m.subarray(0, 16), theirs = m.subarray(21, 86);
  const secret = hkdfSync('sha256', device.computeSecret(theirs), Buffer.alloc(16, 7), Buffer.concat([Buffer.from('WebPush: info\0'), device.getPublicKey(), theirs]), 32);
  const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12)));
  d.setAuthTag(m.subarray(-16));
  const text = d.update(m.subarray(86, -16)).toString().slice(0, -1);
  assert.equal(JSON.parse(text).title, 'Dentist');
  // And check the signature as the push service would.
  const [, t, k] = /^vapid t=(.+), k=(.+)$/.exec(sent[0].headers.Authorization);
  const [h1, h2, sig] = t.split('.'), pub = Buffer.from(k, 'base64url');
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${h1}.${h2}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(h2, 'base64url')).aud, 'https://push.test');

  // Do Not Disturb holds back reminders, but not a timer you set.
  a.store.saveSettings({ quiet: true });
  a.store.saveDoc('calendar', 1, { events: [{ title: 'Hush', date: day, start: '23:31', remind: '0' }] });
  a.store.saveDoc('clock', 0, { timers: [{ id: 't', label: 'Tea', end: at + 660_000 }], alarms: [] });
  sent.length = 0;
  await a.push.tick(at + 665_000);
  assert.equal(sent.length, 2, 'the timer, on both devices');

  await go('/api/sessions/end', {}, other);
  assert.equal(a.push.list().length, 1, 'signing a device out also stops its notifications');
  answer = 410;
  await go('/api/push/test', { id: a.push.list()[0].id }, other);
  assert.equal(a.push.list().length, 0, 'a browser that’s gone is forgotten');
  a.server.closeAllConnections();
  await new Promise((r) => a.server.close(r));
  await fs.rm(own, { recursive: true });
});
