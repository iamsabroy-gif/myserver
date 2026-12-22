// Zipping and unzipping files on disk. Both stream, so size isn't limited by memory.
import fs from 'node:fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import path from 'node:path';
import { createDeflateRaw, createInflateRaw, crc32 } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './files.js';

const BIG = 0xffffffff;
/** Wait until a stream takes more, or is gone. */
const room = (s) => new Promise((done) => {
  const go = () => { s.off('drain', go).off('close', go); done(); };
  s.on('drain', go).on('close', go);
  if (s.destroyed) go();
});
const PACKED = /\.(jpe?g|png|gif|webp|avif|heic|heif|mp4|m4v|mov|webm|mkv|mp3|m4a|aac|ogg|opus|flac|zip|gz|tgz|bz2|xz|7z|rar|pdf|docx|xlsx|pptx)$/i;

function dosTime(ms) {
  const d = new Date(Math.min(Math.max(ms, Date.UTC(1980, 0, 2)), Date.UTC(2107, 11, 30)));
  return ((d.getFullYear() - 1980) << 25 | (d.getMonth() + 1) << 21 | d.getDate() << 16 | d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1) >>> 0;
}
const fromDos = (n) => new Date((n >>> 25) + 1980, ((n >>> 21) & 15) - 1, (n >>> 16) & 31, (n >>> 11) & 31, (n >>> 5) & 63, (n & 31) * 2);

/** The bytes of a zip holding these files and folders (real paths). Links are left out. */
export async function* zipOf(roots) {
  const central = [];
  let at = 0;
  const out = (b) => { at += b.length; return b; };

  async function* add(abs, name) {
    const s = await fs.lstat(abs).catch(() => null);
    if (!s || !(s.isFile() || s.isDirectory())) return;
    const dir = s.isDirectory();
    const nameBytes = Buffer.from(dir ? `${name}/` : name);
    const large = s.size > 0xf0000000; // near the limit of the old format, before the final size is known
    const e = { nameBytes, time: dosTime(s.mtimeMs), at, dir, crc: 0, packed: 0, size: 0, large };
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(large ? 45 : 20, 4);
    head.writeUInt16LE(dir ? 0x800 : 0x808, 6); // names are UTF-8; sizes follow the data
    head.writeUInt16LE(dir ? 0 : 8, 8);
    head.writeUInt32LE(e.time, 10);
    head.writeUInt16LE(nameBytes.length, 26);
    let extra = Buffer.alloc(0);
    if (large) {
      extra = Buffer.alloc(20);
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(16, 2);
      head.writeUInt32LE(BIG, 18);
      head.writeUInt32LE(BIG, 22);
      head.writeUInt16LE(20, 28);
    }
    yield out(Buffer.concat([head, nameBytes, extra]));
    central.push(e);
    if (dir) {
      for (const f of (await fs.readdir(abs)).sort()) yield* add(path.join(abs, f), `${name}/${f}`);
      return;
    }
    // The declared size decides the format, so a file still growing is cut off there.
    const source = s.size ? createReadStream(abs, { end: s.size - 1, highWaterMark: 1 << 17 }) : null;
    const deflate = createDeflateRaw({ level: PACKED.test(name) ? 1 : 6 });
    const feeding = (async () => {
      if (source) {
        for await (const c of source) {
          e.crc = crc32(c, e.crc);
          e.size += c.length;
          if (!deflate.write(c)) await room(deflate);
          if (deflate.destroyed) return;
        }
      }
      deflate.end();
    })().catch((err) => deflate.destroy(err));
    try {
      for await (const c of deflate) {
        e.packed += c.length;
        yield out(c);
      }
    } finally {
      source?.destroy();
      deflate.destroy();
    }
    await feeding;
    const tail = Buffer.alloc(large ? 24 : 16);
    tail.writeUInt32LE(0x08074b50, 0);
    tail.writeUInt32LE(e.crc, 4);
    if (large) {
      tail.writeBigUInt64LE(BigInt(e.packed), 8);
      tail.writeBigUInt64LE(BigInt(e.size), 16);
    } else {
      tail.writeUInt32LE(e.packed, 8);
      tail.writeUInt32LE(e.size, 12);
    }
    yield out(tail);
  }

  for (const r of roots) yield* add(r, path.basename(r));

  const start = at;
  for (const e of central) {
    const wide = [];
    if (e.size >= BIG || e.large) wide.push(e.size);
    if (e.packed >= BIG || e.large) wide.push(e.packed);
    if (e.at >= BIG) wide.push(e.at);
    const extra = Buffer.alloc(wide.length ? 4 + wide.length * 8 : 0);
    if (wide.length) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(wide.length * 8, 2);
      wide.forEach((n, i) => extra.writeBigUInt64LE(BigInt(n), 4 + i * 8));
    }
    const b = Buffer.alloc(46);
    b.writeUInt32LE(0x02014b50, 0);
    b.writeUInt16LE(0x0300 | 45, 4); // made on Unix, so the permissions below count
    b.writeUInt16LE(wide.length ? 45 : 20, 6);
    b.writeUInt16LE(e.dir ? 0x800 : 0x808, 8);
    b.writeUInt16LE(e.dir ? 0 : 8, 10);
    b.writeUInt32LE(e.time, 12);
    b.writeUInt32LE(e.crc, 16);
    b.writeUInt32LE(e.packed >= BIG || e.large ? BIG : e.packed, 20);
    b.writeUInt32LE(e.size >= BIG || e.large ? BIG : e.size, 24);
    b.writeUInt16LE(e.nameBytes.length, 28);
    b.writeUInt16LE(extra.length, 30);
    b.writeUInt32LE((e.dir ? 0o40755 << 16 | 16 : 0o100644 << 16) >>> 0, 38);
    b.writeUInt32LE(Math.min(e.at, BIG), 42);
    yield out(Buffer.concat([b, e.nameBytes, extra]));
  }
  const size = at - start, n = central.length;
  if (n >= 0xffff || start >= BIG || size >= BIG) {
    const b = Buffer.alloc(76);
    b.writeUInt32LE(0x06064b50, 0);
    b.writeBigUInt64LE(44n, 4);
    b.writeUInt16LE(45, 12);
    b.writeUInt16LE(45, 14);
    b.writeBigUInt64LE(BigInt(n), 24);
    b.writeBigUInt64LE(BigInt(n), 32);
    b.writeBigUInt64LE(BigInt(size), 40);
    b.writeBigUInt64LE(BigInt(start), 48);
    b.writeUInt32LE(0x07064b50, 56);
    b.writeBigUInt64LE(BigInt(at), 64);
    b.writeUInt32LE(1, 72);
    yield out(b);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(n, 0xffff), 8);
  end.writeUInt16LE(Math.min(n, 0xffff), 10);
  end.writeUInt32LE(Math.min(size, BIG), 12);
  end.writeUInt32LE(Math.min(start, BIG), 16);
  yield out(end);
}

const bad = (why) => new HttpError(400, `That zip can’t be unpacked: ${why}`);
const DAMAGED = 'it’s damaged';

async function readList(fd, fileSize) {
  const read = async (at, len) => {
    if (at < 0 || len < 0 || at + len > fileSize) throw bad(DAMAGED);
    const b = Buffer.alloc(len);
    if (len && (await fd.read(b, 0, len, at)).bytesRead !== len) throw bad(DAMAGED);
    return b;
  };
  const tailAt = Math.max(0, fileSize - 22 - 0xffff);
  const tail = await read(tailAt, fileSize - tailAt);
  const i = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (i < 0 || i + 22 > tail.length) throw bad('it isn’t a zip file');
  let count = tail.readUInt16LE(i + 10), size = tail.readUInt32LE(i + 12), at = tail.readUInt32LE(i + 16);
  if (count === 0xffff || size === BIG || at === BIG) {
    const where = await read(tailAt + i - 20, 20).catch(() => null);
    if (where?.readUInt32LE(0) === 0x07064b50) {
      const b = await read(Number(where.readBigUInt64LE(8)), 56);
      if (b.readUInt32LE(0) !== 0x06064b50) throw bad(DAMAGED);
      [count, size, at] = [32, 40, 48].map((o) => Number(b.readBigUInt64LE(o)));
    }
  }
  if (count > 200_000 || size > 100e6) throw bad('it has too many files');
  const list = await read(at, size);
  const entries = [];
  for (let p = 0, k = 0; k < count; k++) {
    if (p + 46 > list.length || list.readUInt32LE(p) !== 0x02014b50) throw bad(DAMAGED);
    const e = {
      flags: list.readUInt16LE(p + 8), method: list.readUInt16LE(p + 10), time: list.readUInt32LE(p + 12), crc: list.readUInt32LE(p + 16),
      packed: list.readUInt32LE(p + 20), size: list.readUInt32LE(p + 24), at: list.readUInt32LE(p + 42),
    };
    const n = list.readUInt16LE(p + 28), x = list.readUInt16LE(p + 30);
    const raw = list.subarray(p + 46, p + 46 + n);
    try { e.name = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { e.name = raw.toString('latin1'); }
    for (let q = p + 46 + n; q + 4 <= p + 46 + n + x;) {
      const id = list.readUInt16LE(q), len = list.readUInt16LE(q + 2);
      if (id === 1) {
        let o = q + 4;
        for (const key of ['size', 'packed', 'at']) {
          if (e[key] !== BIG) continue;
          if (o + 8 > q + 4 + len) throw bad(DAMAGED);
          e[key] = Number(list.readBigUInt64LE(o));
          o += 8;
        }
      }
      q += 4 + len;
    }
    p += 46 + n + x + list.readUInt16LE(p + 32);
    e.name = e.name.replaceAll('\\', '/'); // some Windows programs write these
    e.dir = e.name.endsWith('/');
    if (e.name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(e.name)) continue;
    e.parts = e.name.split('/').filter((s, j, all) => !(e.dir && j === all.length - 1));
    if (!e.parts.length || e.parts.some((s) => !s || s === '.' || s === '..') || e.name.includes('\0')) throw bad('it has an unsafe file name');
    if (e.flags & 1) throw bad('it’s password protected');
    if (!e.dir && e.method !== 0 && e.method !== 8) throw bad('it uses an unsupported kind of compression');
    entries.push(e);
  }
  return { entries, read };
}

/** Unpack into an empty folder. Every link in the zip becomes a plain file, so nothing can point outside. */
export async function unzipTo(file, dir, free) {
  const fd = await fs.open(file);
  try {
    const { entries, read } = await readList(fd, (await fd.stat()).size);
    if (entries.reduce((n, e) => n + e.size, 0) > free) throw new HttpError(507, 'There isn’t enough free space to unpack that');
    for (const e of entries) {
      const to = path.join(dir, ...e.parts);
      await fs.mkdir(e.dir ? to : path.dirname(to), { recursive: true });
      if (e.dir) continue;
      const head = await read(e.at, 30);
      if (head.readUInt32LE(0) !== 0x04034b50) throw bad(DAMAGED);
      const start = e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      let size = 0, crc = 0;
      const check = async function* (source) {
        for await (const c of source) {
          // The declared size can lie, so it's enforced while unpacking too.
          if ((size += c.length) > e.size) throw bad(DAMAGED);
          crc = crc32(c, crc);
          yield c;
        }
      };
      const packed = e.packed ? createReadStream(file, { start, end: start + e.packed - 1 }) : [];
      const target = createWriteStream(to, { flags: 'wx' });
      await (e.method === 8 ? pipeline(packed, createInflateRaw(), check, target) : pipeline(packed, check, target));
      if (size !== e.size || crc !== e.crc) throw bad(DAMAGED);
      const when = fromDos(e.time);
      if (when.getTime() < Date.now()) await fs.utimes(to, when, when).catch(() => {});
    }
  } catch (e) {
    if (e instanceof HttpError || e.code === 'ENOSPC') throw e;
    if (e.code === 'EEXIST' || e.code === 'ENOTDIR' || e.code === 'EISDIR') throw bad('two things in it have the same name');
    if (e.code === 'ENAMETOOLONG') throw bad('it has a file name that’s too long');
    throw e.code?.startsWith('Z_') ? bad(DAMAGED) : e;
  } finally {
    await fd.close();
  }
}
