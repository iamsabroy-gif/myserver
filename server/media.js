// Finds every photo or song and reads the date and place taken, or title and artist.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { HttpError } from './files.js';

const EXT = {
  image: new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.heic', '.heif']),
  audio: new Set(['.mp3', '.m4a', '.wav', '.ogg', '.opus', '.flac', '.aac']),
};

async function head(abs, bytes) {
  const f = await fs.open(abs);
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
}

/** When and where a photo was taken: {taken, lat, lon}, each only if known. */
export function exif(b) {
  try {
    if (b.toString('latin1', 4, 8) === 'ftyp') {
      // HEIC, as iPhones make: the same block, somewhere near the start.
      for (const mark of ['Exif\0\0MM\0*', 'Exif\0\0II*\0']) {
        const at = b.indexOf(mark, 0, 'latin1');
        if (at > 0) return readExif(b.subarray(at + 6));
      }
      return {};
    }
    if (b.readUInt16BE(0) !== 0xffd8) return {};
    let at = 2;
    while (b[at] === 0xff && b[at + 1] !== 0xda) {
      if (b[at + 1] === 0xe1 && b.toString('latin1', at + 4, at + 8) === 'Exif') {
        return readExif(b.subarray(at + 10));
      }
      at += 2 + b.readUInt16BE(at + 2);
    }
  } catch { /* cut short or damaged */ }
  return {};
}
function readExif(t) {
  const out = {};
  const le = t.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  /** Where a tag's value is, or null. */
  const find = (ifd, tag) => {
    for (let i = 0, n = u16(ifd); i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return ifd + 2 + i * 12 + 8;
    return null;
  };
  const ptr = (ifd, tag) => { const v = find(ifd, tag); return v && u32(v); };
  try {
    const sub = ptr(u32(4), 0x8769);
    const where = sub && ptr(sub, 0x9003);
    const m = where && /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(t.toString('latin1', where, where + 19));
    const ms = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
    if (ms > 0) out.taken = ms;
  } catch { /* cut short */ }
  try {
    const gps = ptr(u32(4), 0x8825);
    const angle = (ref, tag, minus) => {
      const r = find(gps, ref), v = ptr(gps, tag);
      if (!r || !v) return NaN;
      const part = (i) => { const d = u32(v + i * 8 + 4); return d ? u32(v + i * 8) / d : i ? 0 : NaN; };
      return (part(0) + part(1) / 60 + part(2) / 3600) * (String.fromCharCode(t[r]) === minus ? -1 : 1);
    };
    const lat = gps ? angle(1, 2, 'S') : NaN, lon = gps ? angle(3, 4, 'W') : NaN;
    // Cameras without a fix write zeroes.
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) Object.assign(out, { lat: +lat.toFixed(5), lon: +lon.toFixed(5) });
  } catch { /* cut short */ }
  return out;
}

/** Title, artist, album and track from an MP3's ID3v2 tag. */
export function id3(b) {
  const out = {};
  try {
    if (b.toString('latin1', 0, 3) !== 'ID3' || b[3] < 3) return out;
    const sync = (o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
    const end = Math.min(b.length, 10 + sync(6));
    let at = 10;
    if (b[5] & 0x40) at += b[3] === 4 ? sync(10) : 4 + b.readUInt32BE(10);
    const want = { TIT2: 'title', TPE1: 'artist', TALB: 'album', TRCK: 'track' };
    while (at + 10 < end && b[at]) {
      const size = b[3] === 4 ? sync(at + 4) : b.readUInt32BE(at + 4);
      const key = want[b.toString('latin1', at, at + 4)];
      if (key && at + 10 + size <= end) {
        const enc = b[at + 10];
        const raw = b.subarray(at + 11, at + 10 + size);
        const label = ['latin1', 'utf-16', 'utf-16be', 'utf-8'][enc] ?? 'utf-8';
        const text = new TextDecoder(label === 'utf-16' && raw[0] === 0xfe ? 'utf-16be' : label).decode(raw).split('\0')[0].replace('\ufeff', '').trim();
        if (text) out[key] = key === 'track' ? parseInt(text, 10) || undefined : text;
      }
      at += 10 + size;
    }
  } catch { /* cut short or damaged */ }
  return out;
}

export async function openMedia(dataDir, files, store) {
  const thumbs = path.join(dataDir, 'thumbs');
  await fs.mkdir(thumbs, { recursive: true });
  // Previews of files that have since changed or gone are never asked for again; clear old ones.
  for (const f of await fs.readdir(thumbs)) {
    const s = await fs.stat(path.join(thumbs, f)).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 180 * 864e5) await fs.rm(path.join(thumbs, f), { force: true });
  }

  async function thumbFile(rel) {
    const abs = await files.resolve(rel);
    const s = await fs.stat(abs);
    if (!s.isFile()) throw new HttpError(400, 'Not a file');
    return path.join(thumbs, createHash('sha256').update(`${rel}|${s.mtimeMs}|${s.size}`).digest('hex'));
  }

  return {
    async list(kind) {
      const exts = Object.hasOwn(EXT, kind) ? EXT[kind] : null;
      if (!exts) throw new HttpError(400, 'Invalid request');
      const out = [];
      const queue = [files.root];
      while (queue.length) {
        const dir = queue.pop();
        for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const abs = path.join(dir, d.name);
          if (d.isDirectory()) queue.push(abs);
          else if (d.isFile() && !d.name.startsWith('.') && exts.has(path.extname(d.name).toLowerCase())) {
            const e = await files.entry(abs).catch(() => null);
            if (!e) continue;
            const sig = `${e.mtime}-${e.size}${kind === 'image' ? '-2' : ''}`; // 2: with the place
            let info = store.mediaInfo(e.path, sig);
            if (!info) {
              const b = await head(abs, 256 * 1024).catch(() => Buffer.alloc(0));
              info = kind === 'image' ? exif(b) : id3(b);
              store.saveMediaInfo(e.path, sig, info);
            }
            out.push({ ...e, ...info });
          }
        }
      }
      return out;
    },

    // Previews are made by the browser, which can already decode every format it
    // can show, and kept here so each is only made once.
    async getThumb(rel, res) {
      const data = await fs.readFile(await thumbFile(rel)).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
      res.setHeader('Cache-Control', data ? 'private, max-age=31536000, immutable' : 'no-store');
      if (!data) return res.writeHead(204).end();
      res.setHeader('Content-Type', 'image/jpeg');
      res.end(data);
    },
    async saveThumb(rel, body) {
      if (body[0] !== 0xff || body[1] !== 0xd8) throw new HttpError(400, 'Not a JPEG');
      await fs.writeFile(await thumbFile(rel), body);
    },
  };
}
