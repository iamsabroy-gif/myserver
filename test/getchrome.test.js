// The server's own copy of Chrome, with a small stand-in for Google's download.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { ownChrome, unpack } from '../server/getchrome.js';

const PLATFORM = { 'darwin-arm64': 'mac-arm64', 'darwin-x64': 'mac-x64', 'linux-x64': 'linux64', 'linux-arm64': 'linux-arm64' }[`${process.platform}-${process.arch}`];
const PROGRAM = process.platform === 'darwin' ? 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' : 'chrome';
/** files: [name, text, mode] */
function zip(files) {
  const body = [], list = [];
  let at = 0;
  for (const [name, text, mode = 0o100644] of files) {
    const n = Buffer.from(name), d = Buffer.from(text), z = deflateRawSync(d), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(d), 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(mode * 65536, 38); c.writeUInt32LE(at, 42);
    body.push(h, n, z); list.push(c, n);
    at += 30 + n.length + z.length;
  }
  const l = Buffer.concat(list), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(l.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...body, l, e]);
}

let dir, site, source, version = '100.0.1.2', data, md5 = null;
const chrome = (code = 0) => zip([[`chrome-x/${PROGRAM}`, `#!/bin/sh\nexit ${code}\n`, 0o100755], ['chrome-x/a/real.txt', 'hello'], ['chrome-x/link', 'a/real.txt', 0o120755]]);
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'myserver-c-'));
  site = http.createServer((q, s) => {
    if (q.url === '/feed') return s.end(JSON.stringify({ channels: { Stable: { version, downloads: { chrome: [{ platform: PLATFORM, url: `${source.from}chrome.zip` }] } } } }));
    s.setHeader('x-goog-hash', `md5=${md5 ?? createHash('md5').update(data).digest('base64')}`);
    s.end(data);
  });
  await new Promise((r) => { site.listen(0, '127.0.0.1', r); });
  const from = `http://127.0.0.1:${site.address().port}/`;
  source = { feed: `${from}feed`, from };
});
after(async () => { site.close(); site.closeAllConnections(); await fs.rm(dir, { recursive: true, force: true }); });

test('Chrome is installed, updated, and never replaced by a broken one', { skip: !PLATFORM && 'no Chrome for this computer' }, async () => {
  const at = path.join(dir, 'app'), own = ownChrome(at, source), notes = async () => JSON.parse(await fs.readFile(path.join(at, 'current.json')));
  assert.equal(own.find(), null);
  data = chrome();
  md5 = 'AAAAAAAAAAAAAAAAAAAAAA==';
  await assert.rejects(own.install(), /damaged/);
  assert.match(own.status().failed, /damaged/);
  md5 = null;
  await own.install();
  assert.equal(own.find(), path.join(at, '100.0.1.2', 'chrome-x', PROGRAM));
  assert.equal(await fs.readFile(path.join(at, '100.0.1.2', 'chrome-x', 'link'), 'utf8'), 'hello');
  assert.equal(ownChrome(at, source).find(), own.find()); // after a restart

  version = '100.0.10.0'; data = chrome(3);
  await assert.rejects(own.install(), /doesn’t start/);
  assert.match(own.find(), /100\.0\.1\.2/);
  version = '99.9.9.9'; data = chrome();
  await own.install(); // older, so nothing happens
  assert.match(own.find(), /100\.0\.1\.2/);
  version = '100.0.10.0';
  await own.install();
  assert.match(own.find(), /100\.0\.10\.0/);
  await own.tidy();
  assert.deepEqual((await fs.readdir(at)).sort(), ['100.0.10.0', 'current.json']);
  assert.equal((await notes()).version, '100.0.10.0');
});

test('a zip can’t write outside its folder', async () => {
  for (const [i, files] of [[['../out', 'x']], [['/out', 'x']], [['a', '../../out', 0o120755]], [['a', '/etc', 0o120755]]].entries()) {
    const f = path.join(dir, `${i}.zip`);
    await fs.writeFile(f, zip(files));
    await assert.rejects(unpack(f, path.join(dir, `un${i}`)), /damaged/);
  }
  await assert.rejects(fs.access(path.join(dir, 'out')));
});
