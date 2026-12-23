// Everything that touches the user's files. Paths from the browser are always
// relative to the files folder and use "/"; "" is the top folder.
import fs from 'node:fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createHash, randomUUID } from 'node:crypto';
import { zipOf, unzipTo } from './archive.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const exists = (p) => fs.lstat(p).then(() => true, () => false);
const KEEP_VERSIONS = 50, VERSION_DAYS = 90, MAX_VERSION = 100e6;
const isInside = (parent, child) => child === parent || child.startsWith(parent + path.sep);

export async function openFiles(dataDir, store) {
  const mk = async (name) => {
    const dir = path.join(dataDir, name);
    await fs.mkdir(dir, { recursive: true });
    return fs.realpath(dir);
  };
  const root = await mk('files');
  const trashDir = await mk('trash');
  const versionDir = await mk('versions');
  const tmpDir = await mk('tmp');
  // Leftovers from uploads that were cut off by a restart.
  for (const f of await fs.readdir(tmpDir)) await fs.rm(path.join(tmpDir, f), { recursive: true, force: true });

  /** Turn a browser path into a real one, refusing anything that leaves the files folder. */
  async function resolve(rel, { followLast = true } = {}) {
    if (typeof rel !== 'string' || rel.includes('\0')) throw new HttpError(400, 'Invalid path');
    const parts = rel.split('/').filter((p) => p && p !== '.');
    const abs = path.join(root, ...parts);
    if (parts.includes('..') || !isInside(root, abs)) throw new HttpError(400, 'Invalid path');
    // A symlink could still point outside, so check the deepest part that exists.
    let probe = followLast || abs === root ? abs : path.dirname(abs);
    for (;;) {
      const real = await fs.realpath(probe).catch(() => null);
      if (real) {
        if (!isInside(root, real)) throw new HttpError(403, 'That link points outside your files');
        break;
      }
      // A dangling link would otherwise look like a path that doesn't exist yet.
      const s = await fs.lstat(probe).catch(() => null);
      if (s?.isSymbolicLink()) throw new HttpError(403, 'That link is broken');
      if (s) continue; // created a moment ago by another request: check it again
      probe = path.dirname(probe);
    }
    return abs;
  }

  const relative = (abs) => path.relative(root, abs).split(path.sep).join('/');

  async function resolveMovable(rel) {
    const abs = await resolve(rel, { followLast: false });
    if (abs === root || relative(abs) === 'Desktop') throw new HttpError(400, 'This folder can’t be moved or deleted');
    if (!(await exists(abs))) throw new HttpError(404, `“${path.basename(abs)}” no longer exists`);
    return abs;
  }

  /** "photo.jpg" → "photo (1).jpg" if the name is taken. */
  async function freeName(abs) {
    const { dir, name, ext } = path.parse(abs);
    let candidate = abs;
    for (let i = 1; await exists(candidate); i++) candidate = path.join(dir, `${name} (${i})${ext}`);
    return candidate;
  }

  async function entry(abs) {
    const s = await fs.stat(abs);
    return { name: path.basename(abs), path: relative(abs), dir: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, mtime: s.mtimeMs };
  }

  /** Set a file aside, just before it's replaced. auto: saved by itself while typing. */
  async function keepVersion(abs, newSize, auto) {
    const s = await fs.lstat(abs);
    if (!s.isFile() || !s.size || s.size > MAX_VERSION) return;
    const rel = relative(abs), all = store.listVersions(rel);
    // Typing saves every moment: one version per ten minutes is plenty, unless a lot disappears at once.
    if (auto && all[0] && Date.now() - all[0].saved < 600_000 && newSize > s.size * 0.7) return;
    const id = randomUUID();
    // A second name for the same bytes takes no time or space. Not every disk can do that.
    await fs.link(abs, path.join(versionDir, id)).catch(() => fs.copyFile(abs, path.join(versionDir, id)));
    store.addVersion({ id, path: rel, size: s.size, mtime: s.mtimeMs, saved: Date.now() });
    for (const v of all.slice(KEEP_VERSIONS - 1)) await dropVersion(v.id);
  }
  async function dropVersion(id) {
    store.removeVersion(id);
    await fs.rm(path.join(versionDir, id), { force: true });
  }
  async function forget(from) {
    for (const id of store.dropPaths(from)) await fs.rm(path.join(versionDir, id), { force: true });
  }

  let looking = null;
  async function sizeOf(abs) {
    const s = await fs.lstat(abs);
    if (!s.isDirectory()) return s.size;
    let total = 0;
    for (const n of await fs.readdir(abs)) total += await sizeOf(path.join(abs, n));
    return total;
  }

  return {
    root,
    resolve,
    entry,

    async list(rel) {
      const abs = await resolve(rel);
      const names = await fs.readdir(abs);
      const items = await Promise.all(names.map((n) => entry(path.join(abs, n)).catch(() => null)));
      return items.filter(Boolean);
    },

    async mkdir(rel) {
      const abs = await resolve(rel);
      if (await exists(abs)) throw new HttpError(409, `“${path.basename(abs)}” already exists`);
      await fs.mkdir(abs, { recursive: true });
      return entry(abs);
    },

    /**
     * Save a request body to a file. It goes to a temporary file first, so a
     * dropped connection never leaves a half-written file behind.
     * from: a finished file to move into place instead of a request body.
     * overwrite=false picks a free name; ifMtime refuses to clobber newer changes.
     */
    async write(rel, stream, { overwrite = false, ifMtime = null, mtime = null, auto = false, from = null } = {}) {
      let abs = await resolve(rel, { followLast: false });
      if (abs === root) throw new HttpError(400, 'Invalid path');
      const tmp = from ?? path.join(tmpDir, randomUUID());
      try {
        if (!from) await pipeline(stream, createWriteStream(tmp, { flags: 'wx' }));
        await fs.mkdir(path.dirname(abs), { recursive: true });
        if (overwrite) {
          const old = await fs.stat(abs).catch(() => null);
          if (old?.isDirectory()) throw new HttpError(409, 'A folder with that name already exists');
          if (ifMtime !== null && old && old.mtimeMs !== ifMtime) {
            throw new HttpError(409, 'This file was changed somewhere else since you opened it');
          }
          if (old) {
            await fs.chmod(tmp, old.mode);
            const { size } = await fs.stat(tmp);
            // Better to save without a version than not to save.
            await keepVersion(abs, size, auto).catch((e) => console.error('Keeping an earlier version failed:', e.message));
          }
        } else {
          // Claim the name before moving into place: two uploads may want the same one.
          const wanted = abs;
          for (;;) {
            abs = await freeName(wanted);
            try {
              await (await fs.open(abs, 'wx')).close();
              break;
            } catch (e) {
              if (e.code !== 'EEXIST') throw e;
            }
          }
        }
        // Uploads keep the date they had on your device.
        if (mtime > 0 && mtime < Date.now()) await fs.utimes(tmp, new Date(), new Date(mtime));
        await fs.rename(tmp, abs);
      } catch (e) {
        if (!from) await fs.rm(tmp, { force: true });
        throw e;
      }
      return entry(abs);
    },

    async move(from, to) {
      const src = await resolveMovable(from);
      const dest = await resolve(to, { followLast: false });
      if (src === dest) return entry(dest);
      if (isInside(src, dest)) throw new HttpError(400, 'A folder can’t be moved into itself');
      if (await exists(dest)) throw new HttpError(409, `“${path.basename(dest)}” already exists there`);
      await fs.rename(src, dest);
      store.movePaths(relative(src), relative(dest));
      return entry(dest);
    },

    async copy(from, toDir) {
      const src = await resolve(from);
      const dir = await resolve(toDir);
      if (src === root || isInside(src, dir)) throw new HttpError(400, 'A folder can’t be copied into itself');
      const dest = await freeName(path.join(dir, path.basename(src)));
      await fs.cp(src, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
      return entry(dest);
    },

    async trash(rel) {
      const abs = await resolveMovable(rel);
      const s = await fs.lstat(abs);
      const id = randomUUID();
      const item = { id, path: relative(abs), dir: s.isDirectory(), size: await sizeOf(abs), deleted: Date.now() };
      store.addTrash(item);
      try {
        await fs.rename(abs, path.join(trashDir, id));
        store.movePaths(item.path, `/trash/${id}`);
      } catch (e) {
        store.removeTrash(id);
        throw e;
      }
    },

    async restore(id) {
      const item = store.getTrash(id);
      if (!item) throw new HttpError(404, 'That item is no longer in the trash');
      const wanted = await resolve(item.path, { followLast: false });
      await fs.mkdir(path.dirname(wanted), { recursive: true });
      const dest = await freeName(wanted);
      await fs.rename(path.join(trashDir, id), dest);
      store.movePaths(`/trash/${id}`, relative(dest));
      store.removeTrash(id);
      return entry(dest);
    },

    async deleteForever(id) {
      // Only ids we know about ever reach the filesystem.
      if (!store.getTrash(id)) return;
      await fs.rm(path.join(trashDir, id), { recursive: true, force: true });
      await forget(`/trash/${id}`);
      store.removeTrash(id);
    },

    async versions(rel) {
      return store.listVersions(relative(await resolve(rel, { followLast: false }))).map(({ id, size, mtime, saved }) => ({ id, size, mtime, saved }));
    },
    versionFile(id) {
      const v = store.getVersion(String(id));
      if (!v || v.path.startsWith('/')) throw new HttpError(404, 'That version is no longer kept');
      return { path: v.path, file: path.join(versionDir, v.id) };
    },
    /** Put a version back. What it replaces becomes a version itself. */
    async restoreVersion(id) {
      const v = this.versionFile(id);
      await fs.access(v.file);
      return this.write(v.path, createReadStream(v.file), { overwrite: true });
    },
    async clearVersions() {
      for (const v of store.allVersions()) await dropVersion(v.id);
    },
    /** Delete versions that are too old, and files nothing refers to. */
    async tidyVersions() {
      for (const v of store.allVersions()) if (v.saved < Date.now() - VERSION_DAYS * 864e5) await dropVersion(v.id);
      for (const f of await fs.readdir(versionDir)) {
        const s = await fs.stat(path.join(versionDir, f)).catch(() => null);
        if (s && Date.now() - s.ctimeMs > 3600_000 && !store.getVersion(f)) await fs.rm(path.join(versionDir, f), { force: true });
      }
    },

    /** Groups of files with exactly the same contents, the biggest waste of space first. */
    duplicates() {
      // Looking twice at once would only be slower.
      return (looking ??= (async () => {
        const sizes = new Map();
        const queue = [root];
        while (queue.length) {
          const dir = queue.pop();
          for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (d.name.startsWith('.')) continue;
            const abs = path.join(dir, d.name);
            if (d.isDirectory()) queue.push(abs);
            else if (d.isFile()) {
              const s = await fs.stat(abs).catch(() => null);
              if (s?.size) sizes.set(s.size, [...(sizes.get(s.size) ?? []), abs]);
            }
          }
        }
        const hash = async (abs, end) => {
          const sum = createHash('sha256');
          for await (const c of createReadStream(abs, { end })) sum.update(c);
          return sum.digest('hex');
        };
        const split = async (list, end) => {
          const by = new Map();
          for (const abs of list) {
            const k = await hash(abs, end).catch(() => null);
            if (k) by.set(k, [...(by.get(k) ?? []), abs]);
          }
          return [...by.values()].filter((l) => l.length > 1);
        };
        const out = [];
        for (const [size, list] of sizes) {
          if (list.length < 2) continue;
          // Most files differ early on, so few have to be read to the end.
          for (const start of await split(list, 65_535)) {
            for (const same of size > 65_536 ? await split(start, Infinity) : [start]) {
              const files = (await Promise.all(same.map((a) => entry(a).catch(() => null)))).filter(Boolean).sort((a, b) => a.mtime - b.mtime);
              if (files.length > 1) out.push({ size, files });
            }
          }
        }
        return out.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1)).slice(0, 500);
      })().finally(() => { looking = null; }));
    },

    async search(query, limit = 50) {
      const needle = query.trim().toLowerCase();
      const found = [];
      if (!needle) return found;
      const queue = [root];
      while (queue.length && found.length < limit) {
        const dir = queue.shift();
        for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const abs = path.join(dir, d.name);
          if (d.isDirectory()) queue.push(abs); // links are not followed, so no loops
          if (d.name.toLowerCase().includes(needle)) {
            const e = await entry(abs).catch(() => null);
            if (e) found.push(e);
            if (found.length >= limit) break;
          }
        }
      }
      return found;
    },

    /** Zip some files or folders next to them. */
    async zip(paths) {
      const from = await Promise.all(paths.map((p) => resolve(p)));
      if (!from.length || from.includes(root)) throw new HttpError(400, 'Nothing to zip');
      const name = from.length === 1 ? `${path.basename(from[0])}.zip` : 'Archive.zip';
      return this.write(relative(path.join(path.dirname(from[0]), name)), zipOf(from));
    },
    async unzip(rel) {
      const abs = await resolve(rel);
      const tmp = path.join(tmpDir, randomUUID());
      await fs.mkdir(tmp);
      try {
        await unzipTo(abs, tmp, (await this.disk()).free);
        const top = await fs.readdir(tmp);
        if (!top.length) throw new HttpError(400, 'That zip is empty');
        // One thing inside comes out as itself, several get a folder named after the zip.
        const [src, name] = top.length === 1 ? [path.join(tmp, top[0]), top[0]] : [tmp, path.basename(abs).replace(/\.zip$/i, '') || 'Unzipped'];
        const dest = await freeName(path.join(path.dirname(abs), name));
        await fs.rename(src, dest);
        return entry(dest);
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    },

    async disk() {
      const s = await fs.statfs(root);
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
    },
  };
}
