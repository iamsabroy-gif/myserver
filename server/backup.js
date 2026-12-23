// Sends everything as one .tar file. Written here rather than by running `tar`,
// whose options differ between macOS, Alpine and Windows.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { HttpError } from './files.js';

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

const FOLDERS = ['files', 'trash', 'versions', 'apps'];

/** Everything as a .tar, given to write() piece by piece. */
async function writeBackup(dataDir, store, write) {
  const copy = path.join(dataDir, 'tmp', `backup-${randomUUID()}.db`);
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
  try {
    store.copyTo(copy);
    await write(entry('data/', '5', { mtime: Date.now() }));
    await add(copy, 'data/myserver.db');
    for (const d of FOLDERS) await add(path.join(dataDir, d), `data/${d}`);
    await write(Buffer.alloc(1024));
  } finally {
    await fs.rm(copy, { force: true });
  }
}

export async function sendBackup(dataDir, store, res) {
  let gone = false;
  res.on('close', () => { gone = true; });
  res.writeHead(200, {
    'Content-Type': 'application/x-tar', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="myserver-backup-${new Date().toISOString().slice(0, 10)}.tar"`,
  });
  await writeBackup(dataDir, store, async (b) => {
    if (gone) throw Object.assign(new Error('Download cancelled'), { code: 'ERR_STREAM_PREMATURE_CLOSE' });
    if (!res.write(b)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
  });
  res.end();
}

// ---- automatic backups

const OURS = /^myserver-auto-\d{4}-\d\d-\d\d-\d{6}\.tar$/;
const MARK = '.myserver-backups';
const HOUR = 3600_000;

export function openBackups(dataDir, store) {
  const standard = path.join(path.resolve(dataDir), 'backups');
  // Kept apart from the other settings, so resetting those can't switch backups off.
  const config = () => ({ every: 0, keep: 7, dir: '', ...JSON.parse(store.get('backup') ?? '{}') });
  const state = () => JSON.parse(store.get('backup_state') ?? '{}');
  let running = null, closed = false;

  /** The folder to use, or an error that says what to do about it. */
  async function folder() {
    const { dir } = config();
    if (!dir) {
      await fs.mkdir(standard, { recursive: true });
      return standard;
    }
    // Without the mark this isn't the folder that was chosen: an unplugged drive
    // often leaves an empty folder behind, on the server's own disk.
    if (!(await fs.stat(path.join(dir, MARK)).catch(() => null))) throw new HttpError(400, `The backup folder “${dir}” isn’t there. Is the drive connected?`);
    return dir;
  }
  const listIn = async (dir) => (await fs.readdir(dir).catch(() => [])).filter((n) => OURS.test(n)).sort().reverse();

  async function sizeOf(dir) {
    let n = 0;
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) n += await sizeOf(abs);
      else n += (await fs.lstat(abs).catch(() => null))?.size ?? 0;
      n += 1024; // headers
    }
    return n;
  }

  async function make() {
    let part;
    try {
      const dir = await folder();
      for (const f of await fs.readdir(dir)) if (f.endsWith('.part') && OURS.test(f.slice(0, -5))) await fs.rm(path.join(dir, f), { force: true });
      let need = (await fs.stat(path.join(dataDir, 'myserver.db'))).size * 2;
      for (const d of FOLDERS) need += await sizeOf(path.join(dataDir, d));
      const disk = await fs.statfs(dir);
      if (disk.bavail * disk.bsize < need + 200e6) throw new HttpError(507, 'There isn’t enough free space for another backup');
      const d = new Date(), two = (n) => String(n).padStart(2, '0');
      const name = `myserver-auto-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.tar`;
      part = path.join(dir, `${name}.part`);
      const f = await fs.open(part, 'w', 0o600);
      try {
        await writeBackup(dataDir, store, (b) => {
          if (closed) throw new Error('The server is stopping');
          return f.writeFile(b);
        });
        await f.sync();
      } finally {
        await f.close();
      }
      await fs.rename(part, path.join(dir, name));
      if (!closed) store.set('backup_state', JSON.stringify({ last: Date.now(), name }));
      // Older ones go only once the new one is safely there.
      for (const old of (await listIn(dir)).slice(config().keep)) await fs.rm(path.join(dir, old), { force: true });
    } catch (e) {
      if (part) await fs.rm(part, { force: true }).catch(() => {});
      if (closed) return;
      const why = e instanceof HttpError ? e.message : e.code === 'ENOSPC' ? 'The backup disk is full'
        : ['EACCES', 'EPERM', 'EROFS'].includes(e.code) ? 'The server isn’t allowed to write to the backup folder' : `The backup failed: ${e.message}`;
      console.error(why);
      store.set('backup_state', JSON.stringify({ ...state(), error: why, tried: Date.now() }));
      throw e instanceof HttpError ? e : new HttpError(500, why);
    }
  }

  const backups = {
    async status() {
      const c = config(), dir = c.dir || standard;
      const list = [];
      for (const name of await listIn(dir)) {
        const s = await fs.stat(path.join(dir, name)).catch(() => null);
        if (s) list.push({ name, size: s.size, made: s.mtimeMs });
      }
      return { ...c, folder: dir, ...state(), running: !!running, list };
    },
    async configure({ every, keep, dir }) {
      if (![0, 1, 7].includes(every) || ![3, 7, 14, 30].includes(keep) || typeof dir !== 'string' || dir.includes('\0')) throw new HttpError(400, 'Invalid request');
      let to = dir.trim().replace(/^~(?=\/|$)/, homedir());
      if (to && to !== config().dir) {
        if (!path.isAbsolute(to)) throw new HttpError(400, 'Give the full path of the folder, starting with “/”');
        to = await fs.realpath(to).catch(() => { throw new HttpError(400, 'That folder doesn’t exist on the server. Create it first.'); });
        if (!(await fs.stat(to)).isDirectory()) throw new HttpError(400, 'That isn’t a folder');
        const home = await fs.realpath(dataDir);
        if (to === home || to.startsWith(home + path.sep)) throw new HttpError(400, 'Choose a folder outside the server’s own data folder');
        await fs.writeFile(path.join(to, MARK), 'This folder holds automatic backups made by myserver.\n')
          .catch(() => { throw new HttpError(400, 'The server isn’t allowed to write to that folder'); });
      }
      store.set('backup', JSON.stringify({ every, keep, dir: to }));
      const { error, tried, ...rest } = state(); // give the new settings a clean start
      store.set('backup_state', JSON.stringify(rest));
      backups.tick();
      return backups.status();
    },
    /** Make one now. If one is already being made, wait for that. */
    run: () => (running ??= make().finally(() => { running = null; })),
    /** Make one if it's time. After a failure, try again in an hour. */
    tick() {
      const { every } = config(), { last = 0, tried = 0 } = state();
      const now = Date.now();
      // Half an hour early is fine, so a daily backup doesn't creep later each day.
      if (every && !running && now - last >= every * 24 * HOUR - HOUR / 2 && now - tried >= HOUR) return backups.run().catch(() => {});
    },
    close() {
      closed = true;
      clearInterval(timer);
      clearTimeout(first);
    },
  };
  const timer = setInterval(backups.tick, 10 * 60_000);
  const first = setTimeout(backups.tick, 60_000);
  timer.unref();
  first.unref();
  return backups;
}
