// Sends everything as one .tar file. Written here rather than by running `tar`,
// whose options differ between macOS, Alpine and Windows.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);

function header(name, type, { size = 0, mtime = 0, link = '' }) {
  const b = Buffer.alloc(512);
  const oct = (n, at, len) => b.write(`${Math.floor(n).toString(8).padStart(len - 1, '0')}\0`, at, 'latin1');
  b.write(name.toString('latin1'), 0, 100, 'latin1');
  oct(type === '5' ? 0o755 : 0o644, 100, 8);
  oct(0, 108, 8);
  oct(0, 116, 8);
  oct(Math.min(size, 0o77777777777), 124, 12);
  oct(Math.max(0, mtime / 1000), 136, 12);
  b.write(type, 156);
  b.write(link.toString('latin1'), 157, 100, 'latin1');
  b.write('ustar\x0000', 257, 'latin1');
  b.fill(' ', 148, 156);
  b.write(`${b.reduce((a, c) => a + c, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return b;
}

/** Header for one entry, preceded by an extended one if anything doesn't fit the old format. */
function entry(name, type, info) {
  const n = Buffer.from(name), link = Buffer.from(info.link ?? '');
  const extra = [];
  const add = (k, v) => {
    const rest = Buffer.byteLength(` ${k}=${v}\n`);
    let len = rest;
    while (len !== rest + String(len).length) len = rest + String(len).length; // the length counts its own digits
    extra.push(Buffer.from(`${len} ${k}=${v}\n`));
  };
  if (n.length > 100 || n.some((c) => c > 126)) add('path', name);
  if (link.length > 100 || link.some((c) => c > 126)) add('linkpath', info.link);
  if (info.size > 0o77777777777) add('size', info.size);
  const own = header(n, type, { ...info, link });
  if (!extra.length) return own;
  const body = Buffer.concat(extra);
  return Buffer.concat([header(Buffer.from('extended'), 'x', { size: body.length }), body, pad(body.length), own]);
}

export async function sendBackup(dataDir, store, res) {
  const copy = path.join(dataDir, 'tmp', `backup-${randomUUID()}.db`);
  let gone = false;
  res.on('close', () => { gone = true; });
  const write = async (b) => {
    if (gone) throw Object.assign(new Error('Download cancelled'), { code: 'ERR_STREAM_PREMATURE_CLOSE' });
    if (!res.write(b)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
  };
  try {
    store.copyTo(copy);
    res.writeHead(200, {
      'Content-Type': 'application/x-tar', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="myserver-backup-${new Date().toISOString().slice(0, 10)}.tar"`,
    });
    const add = async (abs, name) => {
      const s = await fs.lstat(abs).catch(() => null);
      if (!s) return; // deleted since we listed the folder
      const mtime = s.mtimeMs;
      if (s.isSymbolicLink()) return write(entry(name, '2', { mtime, link: await fs.readlink(abs) }));
      if (s.isDirectory()) {
        await write(entry(`${name}/`, '5', { mtime }));
        for (const f of await fs.readdir(abs)) await add(path.join(abs, f), `${name}/${f}`);
        return;
      }
      if (!s.isFile()) return;
      const f = await fs.open(abs);
      try {
        await write(entry(name, '0', { mtime, size: s.size }));
        // Exactly the promised number of bytes, even if the file changes meanwhile.
        for (let left = s.size; left > 0;) {
          const { buffer, bytesRead } = await f.read(Buffer.alloc(Math.min(left, 1 << 18)));
          const part = bytesRead ? buffer.subarray(0, bytesRead) : buffer.fill(0);
          await write(part);
          left -= part.length;
        }
        await write(pad(s.size));
      } finally {
        await f.close();
      }
    };
    await write(entry('data/', '5', { mtime: Date.now() }));
    await add(copy, 'data/myserver.db');
    for (const d of ['files', 'trash', 'apps']) await add(path.join(dataDir, d), `data/${d}`);
    res.end(Buffer.alloc(1024));
  } finally {
    await fs.rm(copy, { force: true });
  }
}
