// Third-party apps. A package is a zip holding app.json and ordinary web files.
// Its pages run in a sandbox: they have no access to your session or your files
// except through requests that the desktop checks (public/js/thirdparty.js).
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './files.js';
import { readZip } from './zip.js';

const MAX_ZIP = 25e6;
export const PERMISSIONS = ['files:read', 'files:write', 'network'];

const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', json: 'application/json', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
  mp4: 'video/mp4', webm: 'video/webm', wasm: 'application/wasm',
};
const extOf = (p) => path.extname(p).slice(1).toLowerCase();

function webUrl(v) {
  let u;
  try { u = new URL(String(v).trim()); } catch { throw new HttpError(400, 'That isn’t a web address'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'Only http and https addresses work');
  return u;
}

/** Check app.json and keep only the fields we know. */
function readPackage(files) {
  const found = [...files.keys()].filter((p) => p === 'app.json' || p.endsWith('/app.json'))
    .sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!found) throw new HttpError(400, 'This isn’t an app for this server: it has no app.json');
  const base = found.slice(0, -'app.json'.length);
  const mine = new Map([...files].filter(([p]) => p.startsWith(base)).map(([p, d]) => [p.slice(base.length), d]));
  const fail = (why) => { throw new HttpError(400, `The app’s app.json has a problem: ${why}`); };
  let m;
  try { m = JSON.parse(mine.get('app.json').toString()); } catch { fail('it isn’t valid JSON'); }
  if (!m || typeof m !== 'object') fail('it isn’t valid JSON');
  const text = (k, max, needed) => {
    if (m[k] === undefined && !needed) return '';
    if (typeof m[k] !== 'string' || !m[k].trim() || m[k].length > max) fail(`“${k}” is missing or too long`);
    return m[k].trim();
  };
  const app = {
    id: text('id', 41, true), name: text('name', 40, true), version: text('version', 30), author: text('author', 80),
    description: text('description', 300), entry: text('entry', 200) || 'index.html', icon: text('icon', 200),
    permissions: m.permissions ?? [],
  };
  if (!/^[a-z0-9][a-z0-9-]*$/.test(app.id)) fail('“id” may only use a–z, 0–9 and -');
  if (!Array.isArray(app.permissions) || app.permissions.some((p) => !PERMISSIONS.includes(p))) fail('it asks for a permission that doesn’t exist');
  app.permissions = PERMISSIONS.filter((p) => app.permissions.includes(p));
  if (extOf(app.entry) !== 'html' || !mine.has(app.entry)) fail('its “entry” page isn’t in the package');
  if (app.icon && (!mine.has(app.icon) || !['png', 'svg', 'jpg', 'jpeg', 'webp'].includes(extOf(app.icon)))) fail('its “icon” isn’t in the package');
  for (const k of ['width', 'height']) if (Number.isFinite(m[k])) app[k] = Math.max(240, Math.min(1600, m[k]));
  return { app, files: mine };
}

async function download(url) {
  // A GitHub project page works too: fetch the zip of its main branch.
  const gh = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.href);
  const from = gh ? `https://codeload.github.com/${gh[1]}/${gh[2]}/zip/HEAD` : url.href;
  let r;
  try {
    r = await fetch(from, { signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new HttpError(502, 'Couldn’t download from that address');
  }
  if (!r.ok) throw new HttpError(502, `Couldn’t download from that address (it answered ${r.status})`);
  return collect(r.body);
}

async function collect(stream) {
  const chunks = [];
  let n = 0;
  for await (const c of stream) {
    if ((n += c.length) > MAX_ZIP) throw new HttpError(413, 'That app is too big (the limit is 25 MB)');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function openApps(dataDir, samplesDir, store) {
  const dir = path.join(dataDir, 'apps');
  await fs.mkdir(dir, { recursive: true });
  let staged = null; // the one package waiting for a yes

  async function stage(files) {
    const pkg = readPackage(files);
    staged = { token: randomUUID(), ...pkg };
    const old = store.getApp(pkg.app.id);
    return { token: staged.token, app: pkg.app, replaces: old ? { name: old.name, version: old.version, permissions: old.permissions ?? [] } : null };
  }

  async function sampleFiles(id) {
    if (!/^[a-z0-9-]+$/.test(id)) throw new HttpError(404, 'No such app');
    const base = path.join(samplesDir, id);
    const out = new Map();
    for (const f of await fs.readdir(base)) out.set(f, await fs.readFile(path.join(base, f)));
    return out;
  }

  return {
    list: () => store.listApps(),
    stageUpload: async (stream) => stage(readZip(await collect(stream))),
    stageUrl: async (url) => stage(readZip(await download(webUrl(url)))),
    stageSample: async (id) => stage(await sampleFiles(String(id))),
    async samples() {
      const ids = await fs.readdir(samplesDir).catch(() => []);
      return Promise.all(ids.map(async (id) => readPackage(await sampleFiles(id)).app));
    },

    async install(token) {
      if (!staged || staged.token !== token) throw new HttpError(409, 'That install has expired. Please start again.');
      const { app, files } = staged;
      staged = null;
      const fresh = path.join(dir, `.new-${randomUUID()}`);
      try {
        for (const [p, data] of files) {
          const to = path.join(fresh, p);
          await fs.mkdir(path.dirname(to), { recursive: true });
          await fs.writeFile(to, data);
        }
        await fs.rm(path.join(dir, app.id), { recursive: true, force: true });
        await fs.rename(fresh, path.join(dir, app.id));
      } catch (e) {
        await fs.rm(fresh, { recursive: true, force: true });
        throw e;
      }
      // The key makes the app's address unguessable: its files are served without a session.
      return store.saveApp({ ...app, requested: app.permissions, kind: 'package', key: randomBytes(18).toString('base64url') });
    },

    addLink({ name, url }) {
      const u = webUrl(url);
      const label = String(name ?? '').trim().slice(0, 40) || u.hostname;
      return store.saveApp({ id: `link-${randomBytes(5).toString('hex')}`, kind: 'link', name: label, url: u.href });
    },

    /** Take back permissions, or return ones it asked for when installed. */
    setPermissions(id, list) {
      const app = store.getApp(String(id));
      if (app?.kind !== 'package' || !Array.isArray(list)) throw new HttpError(404, 'That app isn’t installed');
      const requested = app.requested ?? app.permissions;
      return store.saveApp({ ...app, requested, permissions: requested.filter((p) => list.includes(p)) });
    },

    async uninstall(id, { deleteData }) {
      const app = store.getApp(String(id));
      if (!app) throw new HttpError(404, 'That app isn’t installed');
      store.removeApp(app.id);
      if (app.kind === 'package') await fs.rm(path.join(dir, app.id), { recursive: true, force: true });
      if (deleteData) store.removeDoc(`app:${app.id}`);
    },

    /** GET /app/<key>/<file> */
    async serve(req, res, pathname) {
      const [, , key, ...rest] = pathname.split('/').map(decodeURIComponent);
      const app = store.listApps().find((a) => a.kind === 'package' && a.key === key);
      const rel = rest.join('/') || app?.entry;
      if (!app || rel.includes('\0') || rel.split(/[/\\]/).includes('..')) throw new HttpError(404, 'Not found');
      const host = req.headers.host ?? '';
      if (!/^[\w.-]+(:\d+)?$/.test(host)) throw new HttpError(400, 'Unknown address');
      const body = await fs.readFile(path.join(dir, app.id, rel));
      const net = app.permissions.includes('network');
      const own = `${host}/app/${key}/ ${host}/app-sdk.js data: blob:${net ? ' https:' : ''}`;
      res.setHeader('Content-Security-Policy', [
        // No allow-same-origin: this is what separates the app from the rest of the desktop.
        `sandbox allow-scripts allow-forms allow-modals allow-downloads${net ? ' allow-popups' : ''}`,
        `default-src ${own} 'unsafe-inline' 'unsafe-eval'`,
        `connect-src ${own}${net ? ' wss:' : ''}`,
        "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
      ].join('; '));
      // The sandbox makes the app a stranger to its own files, so modules and fonts need this.
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Type', TYPES[extOf(rel)] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.end(req.method === 'HEAD' ? undefined : body);
    },
  };
}
