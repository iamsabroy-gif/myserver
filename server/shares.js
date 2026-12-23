// Links that let someone without a password open one file or folder. They can
// only look and download. A link follows its file when you move or rename it.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './files.js';
import { zipOf } from './archive.js';
import { hashPassword, matchesPassword } from './store.js';

const GONE = () => new HttpError(404, 'This link doesn’t work any more');

export function openShares(store, files) {
  const live = (s) => (s && (!s.expires || s.expires > Date.now()) ? s : null);
  // Proves this visitor typed the password. Changes if the password does.
  const pass = (s) => createHmac('sha256', s.password).update(s.token).digest('hex');

  /** The real path of something in a share. Links inside it can't lead out of it. */
  async function find(share, rel = '') {
    if (share.path.startsWith('/')) throw GONE(); // in the Trash
    if (typeof rel !== 'string' || rel.split('/').includes('..')) throw new HttpError(400, 'Invalid path');
    const base = await files.resolve(share.path);
    const abs = rel ? await files.resolve(`${share.path}/${rel}`) : base;
    const [realBase, real] = await Promise.all([fs.realpath(base), fs.realpath(abs)]).catch(() => { throw GONE(); });
    if (real !== realBase && !real.startsWith(realBase + path.sep)) throw GONE();
    return abs;
  }

  return {
    async list() {
      const out = [];
      for (const s of store.listShares()) {
        if (!live(s)) { store.removeShare(s.token); continue; }
        const there = await find(s).then(files.entry).catch(() => null);
        out.push({ ...s, password: !!s.password, name: s.path.split('/').at(-1), missing: !there, dir: !!there?.dir });
      }
      return out;
    },
    async create({ path: rel, days, password }) {
      if (![0, 1, 7, 30].includes(days) || (password && (typeof password !== 'string' || password.length > 200))) throw new HttpError(400, 'Invalid request');
      const abs = await files.resolve(rel);
      if (abs === files.root) throw new HttpError(400, 'Choose a file or folder to share');
      const { path: clean } = await files.entry(abs);
      const token = randomBytes(16).toString('base64url');
      store.addShare({ token, path: clean, created: Date.now(), expires: days ? Date.now() + days * 864e5 : 0, password: password ? await hashPassword(password) : '' });
      return { token };
    },
    remove: (token) => { store.removeShare(String(token)); },

    /** Answer a request below /s/<token>/. Nobody has signed in here. */
    async serve(req, res, url, { sendFile, attachment, readJson, countAttempt }) {
      const m = /^\/s\/([\w-]{22})\/(open|list|raw|zip)$/.exec(url.pathname);
      const share = m && live(store.getShare(m[1]));
      if (!share || !(await find(share).then(fs.stat).catch(() => null))) throw GONE();
      res.setHeader('X-Robots-Tag', 'noindex');
      const what = m[2];
      if ((what === 'open') !== (req.method === 'POST')) throw new HttpError(405, 'Method not allowed');
      if (what === 'open') {
        // Counted per link, so visitors can't lock you out of your own sign-in.
        const ok = countAttempt(`share ${share.token}`);
        if (share.password && !(await matchesPassword(String((await readJson(req)).password), share.password))) throw new HttpError(403, 'Wrong password');
        ok();
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        if (share.password) res.setHeader('Set-Cookie', `share=${pass(share)}; HttpOnly; SameSite=Strict; Path=/s/${share.token}${secure}`);
        return { ok: true };
      }
      if (share.password) {
        const given = Buffer.from(/(?:^|;\s*)share=([0-9a-f]{64})/.exec(req.headers.cookie ?? '')?.[1] ?? '');
        const want = Buffer.from(pass(share));
        if (given.length !== want.length || !timingSafeEqual(given, want)) throw new HttpError(401, 'This link needs a password');
      }
      const rel = url.searchParams.get('path') ?? '';
      const abs = await find(share, rel);
      if (what === 'raw') return sendFile(req, res, abs, url.searchParams.has('download'));
      const s = await fs.stat(abs);
      if (what === 'zip') {
        if (!s.isDirectory()) throw new HttpError(400, 'Not a folder');
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', attachment(`${path.basename(abs)}.zip`));
        return pipeline(zipOf([abs]), res);
      }
      if (!rel) store.countShare(share.token);
      const name = path.basename(share.path);
      if (!s.isDirectory()) return { name, dir: false, size: s.size, mtime: s.mtimeMs };
      const items = [];
      for (const d of await fs.readdir(abs, { withFileTypes: true })) {
        if (!(d.isFile() || d.isDirectory()) || d.name === '.DS_Store') continue;
        const f = await fs.stat(path.join(abs, d.name)).catch(() => null);
        if (f) items.push({ name: d.name, dir: d.isDirectory(), size: d.isDirectory() ? 0 : f.size, mtime: f.mtimeMs });
      }
      return { name, dir: true, items };
    },
  };
}
