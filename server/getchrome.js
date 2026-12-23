// The server's own copy of Chrome, so that nothing has to be installed on the computer it runs on.
// It's "Chrome for Testing", which Google publishes for programs to download. It doesn't update
// itself, so this looks for a new version once a day. Each version gets a folder of its own.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync, accessSync, constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';

const FEED = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json';
const FROM = 'https://storage.googleapis.com/';
const DAY = 24 * 3600e3, MOST = 2e9;
const PLATFORM = { 'darwin-arm64': 'mac-arm64', 'darwin-x64': 'mac-x64', 'linux-x64': 'linux64', 'linux-arm64': 'linux-arm64' }[`${process.platform}-${process.arch}`];
const PROGRAM = process.platform === 'darwin' ? 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' : 'chrome';
// Google's builds need glibc, which Alpine Linux doesn't have.
const works = () => !!PLATFORM && (process.platform !== 'linux' || !!process.report.getReport().header.glibcVersionRuntime);
const newer = (a, b) => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)); const i = x.findIndex((n, k) => n !== y[k]); return i >= 0 && x[i] > (y[i] ?? 0); };

/** Unpacks a zip file into a new folder, with its links and permissions, which a Mac app can't do without. */
export async function unpack(file, to) {
  const bad = () => new Error('The download is damaged. Try again.');
  const f = await fs.open(file);
  try {
    const { size: all } = await f.stat();
    const read = async (at, n) => { const b = Buffer.alloc(n); if (at < 0 || (await f.read(b, 0, n, at)).bytesRead !== n) throw bad(); return b; };
    const tailAt = Math.max(0, all - 65_557), tail = await read(tailAt, all - tailAt), end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) throw bad();
    const list = await read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12)), links = [];
    let left = MOST;
    for (let i = 0; i < list.length;) {
      if (list.readUInt32LE(i) !== 0x02014b50) throw bad();
      const method = list.readUInt16LE(i + 10), crc = list.readUInt32LE(i + 16), packed = list.readUInt32LE(i + 20), size = list.readUInt32LE(i + 24);
      const n = list.readUInt16LE(i + 28), mode = list.readUInt32LE(i + 38) >>> 16, local = list.readUInt32LE(i + 42), name = list.toString('utf8', i + 46, i + 46 + n);
      i += 46 + n + list.readUInt16LE(i + 30) + list.readUInt16LE(i + 32);
      const parts = name.replace(/\/$/, '').split('/');
      if (/[\\\0]/.test(name) || parts.some((p) => !p || p === '.' || p === '..') || ![0, 8].includes(method) || (left -= size) < 0) throw bad();
      const at = path.join(to, ...parts);
      if (name.endsWith('/')) { await fs.mkdir(at, { recursive: true }); continue; }
      await fs.mkdir(path.dirname(at), { recursive: true });
      const head = await read(local, 30), start = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      let sum = 0, got = 0;
      const check = new Transform({ transform(d, _, next) { sum = crc32(d, sum); got += d.length; next(got > size ? bad() : null, d); } });
      const from = packed ? createReadStream(file, { start, end: start + packed - 1 }) : Readable.from([]);
      const link = (mode & 0o170000) === 0o120000;
      const out = link ? new Transform({ transform(d, _, next) { next(null, d); } }) : createWriteStream(at, { flags: 'wx', mode: mode & 0o111 ? 0o755 : 0o644 });
      const said = [];
      if (link) out.on('data', (d) => said.push(d));
      await pipeline(from, ...(method === 8 ? [createInflateRaw()] : []), check, out);
      if (got !== size || sum !== crc) throw bad();
      if (link) links.push([at, Buffer.concat(said).toString()]);
    }
    // Last, so that nothing is ever written through one.
    for (const [at, target] of links) {
      if (path.isAbsolute(target) || path.relative(to, path.resolve(path.dirname(at), target)).startsWith('..')) throw bad();
      await fs.symlink(target, at);
    }
  } finally { await f.close(); }
}

export function ownChrome(dir, { feed = FEED, from = FROM } = {}) {
  const note = path.join(dir, 'current.json');
  let now = null, going = null, step = null, failed = null, stop = null;
  try { now = JSON.parse(readFileSync(note, 'utf8')); } catch { /* not installed yet */ }
  const program = (n = now) => (n && /^[\d.]+$/.test(n.version) ? path.join(dir, n.version, n.folder, PROGRAM) : null);
  const save = async (n) => { await fs.writeFile(`${note}.new`, JSON.stringify(n)); await fs.rename(`${note}.new`, note); now = n; };

  const get = async (url, signal) => {
    const r = await fetch(url, { signal }).catch((e) => { throw signal.aborted ? e : new Error('The server can’t reach Google to download it. Check its internet connection.'); });
    if (!r.ok) throw new Error(`Google answered with an error (${r.status}). Try again later.`);
    return r;
  };
  async function fetchIt(signal) {
    const { version, downloads } = (await (await get(feed, signal)).json()).channels.Stable;
    const url = downloads.chrome.find((d) => d.platform === PLATFORM)?.url;
    if (!/^[\d.]+$/.test(version) || !url?.startsWith(from)) throw new Error('Google’s list of versions has changed. Update your server and try again.');
    if (now && exists() && !newer(version, now.version)) return save({ ...now, checked: Date.now() });
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const space = await fs.statfs(dir);
    if (space.bavail * space.bsize < 1e9) throw new Error('There isn’t enough free space. It needs 1 GB while it installs.');
    const work = path.join(dir, `new-${randomUUID()}`), file = path.join(work, 'chrome.zip');
    await fs.mkdir(work);
    try {
      const r = await get(url, signal), md5 = createHash('md5');
      step = { doing: 'download', got: 0, total: Number(r.headers.get('content-length')) || 0 };
      await pipeline(Readable.fromWeb(r.body), new Transform({ transform(d, _, next) { md5.update(d); step.got += d.length; next(step.got > MOST ? new Error('The download is too big.') : null, d); } }), createWriteStream(file), { signal })
        .catch((e) => { throw signal.aborted || e.message === 'The download is too big.' || e.code === 'ENOSPC' ? e : new Error('The download was cut off. Try again.'); });
      const want = /md5=([\w+/=]+)/.exec(r.headers.get('x-goog-hash') ?? '')?.[1];
      if ((step.total && step.got !== step.total) || (want && md5.digest('base64') !== want)) throw new Error('The download is damaged. Try again.');
      step = { doing: 'unpack' };
      await unpack(file, path.join(work, 'app'));
      await fs.rm(file);
      signal.throwIfAborted();
      const folder = (await fs.readdir(path.join(work, 'app')))[0];
      // Starts it once, so that a broken copy never takes the place of a working one.
      await new Promise((ok, no) => {
        execFile(path.join(work, 'app', folder, PROGRAM), ['--version'], { timeout: 60_000 }, (e, out, err) => {
          const lib = /loading shared libraries: ([^:\s]+)/.exec(err)?.[1];
          if (!e) ok(); else no(new Error(lib ? `This server is missing something Chrome needs (${lib}). See “Browser” in the README.` : 'Chrome was downloaded, but it doesn’t start on this server.'));
        });
      });
      await fs.rm(path.join(dir, version), { recursive: true, force: true });
      await fs.rename(path.join(work, 'app'), path.join(dir, version));
      await save({ version, folder, checked: Date.now() });
    } finally { await fs.rm(work, { recursive: true, force: true, maxRetries: 3 }); }
  }
  const exists = () => { const p = program(); try { accessSync(p, constants.X_OK); return true; } catch { return false; } };
  function install() {
    return (going ??= (async () => {
      failed = null;
      stop = new AbortController();
      step = { doing: 'download', got: 0, total: 0 };
      try { await fetchIt(stop.signal); } catch (e) { if (!stop.signal.aborted) failed = e.code === 'ENOSPC' ? 'The server’s disk is full.' : e.message; throw e; }
    })().finally(() => { going = step = null; }));
  }
  return {
    possible: works(),
    /** Where the program is, or null when it isn't installed. */
    find: () => (exists() ? program() : null),
    install,
    /** Looks for a new version once a day. It's used the next time Chrome starts. */
    refresh() { if (now && Date.now() - (now.checked ?? 0) > DAY) install().catch((e) => { if (!stop.signal.aborted) console.error('Browser update:', e.message); }); },
    /** Removes older versions and leftovers. Only for when Chrome isn't running. */
    async tidy() {
      if (going) return;
      for (const f of await fs.readdir(dir).catch(() => [])) if (/^(new-.*|[\d.]+)$/.test(f) && f !== now?.version) await fs.rm(path.join(dir, f), { recursive: true, force: true }).catch(() => {});
    },
    status: () => ({ version: now?.version ?? null, installing: step, failed }),
    async close() { stop?.abort(); await going?.catch(() => {}); },
  };
}
