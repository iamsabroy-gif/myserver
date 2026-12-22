// A small, strict zip reader. It refuses anything it doesn't fully understand.
import { inflateRawSync, crc32 } from 'node:zlib';
import { HttpError } from './files.js';

const bad = (why) => new HttpError(400, `That zip can’t be used: ${why}`);

/** Returns Map(path → Buffer). Never yields a path that could climb out of a folder. */
export function readZip(buf, { maxFiles = 2000, maxBytes = 100e6 } = {}) {
  let end = buf.length - 22;
  const stop = Math.max(0, end - 0xffff);
  while (end >= stop && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < stop) throw bad('it isn’t a zip file');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  if (count > maxFiles) throw bad('it has too many files');
  const out = new Map();
  let left = maxBytes;
  try {
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(at) !== 0x02014b50) throw bad('it’s damaged');
      const flags = buf.readUInt16LE(at + 8), method = buf.readUInt16LE(at + 10), crc = buf.readUInt32LE(at + 16);
      const packed = buf.readUInt32LE(at + 20), size = buf.readUInt32LE(at + 24);
      const nameLen = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
      const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
      at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
      if (name.endsWith('/') || name.startsWith('__MACOSX/') || name.endsWith('.DS_Store')) continue;
      if (/[\\\0]/.test(name) || name.split('/').some((p) => !p || p === '.' || p === '..')) throw bad('it has an unsafe file name');
      if (flags & 1) throw bad('it’s password protected');
      if (method !== 0 && method !== 8) throw bad('it uses an unsupported kind of compression');
      if (size > left) throw bad('it’s too big once unpacked');
      if (buf.readUInt32LE(local) !== 0x04034b50) throw bad('it’s damaged');
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + packed);
      // The declared size can lie, so the limit is enforced while unpacking too.
      const data = method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : raw;
      if (data.length !== size || crc32(data) !== crc) throw bad('it’s damaged');
      left -= size;
      out.set(name, data);
    }
  } catch (e) {
    throw e instanceof HttpError ? e : bad('it’s damaged');
  }
  return out;
}
