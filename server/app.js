import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { openStore, SESSION_MS } from './store.js';
import { openFiles, HttpError } from './files.js';
import { openApps } from './apps.js';
import { openMedia } from './media.js';
import { openAi } from './ai.js';
import { openTerminals } from './terminal.js';
import { openSystem } from './system.js';
import { sendBackup } from './backup.js';
import { RESTART } from './supervise.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const SAMPLES = fileURLToPath(new URL('../samples', import.meta.url));
const MIN_PASSWORD = 10;

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
};

// Types the browser may show in place. Everything else, HTML above all, is sent
// as a download so an uploaded page can't run with access to your session.
const INLINE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg',
  flac: 'audio/flac', aac: 'audio/aac', pdf: 'application/pdf',
};

const PAGE_CSP = [
  "default-src 'self'", "img-src 'self' data: blob:", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

// The terminal component adds its own <style> tags, so it gets a page of its own.
const TERMINAL_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const WELCOME = `Welcome to your server.

- Drag files from your computer onto the desktop or any folder to upload them.
- Right-click (or press and hold on a phone) for rename, copy, download and more.
- Drag a window to the left or right edge to fill half the screen.
- Deleted files go to the Trash until you empty it.
- Change the wallpaper and colours in Settings.

This is an ordinary text file. Edit it, or throw it away.
`;

export async function createApp({ dataDir, terminal = false, stop }) {
  await fs.mkdir(dataDir, { recursive: true });
  const firstRun = !(await fs.stat(path.join(dataDir, 'files')).catch(() => null));
  const store = openStore(path.join(dataDir, 'myserver.db'));
  const files = await openFiles(dataDir, store);
  await fs.mkdir(path.join(files.root, 'Desktop'), { recursive: true });
  if (firstRun) {
    for (const d of ['Documents', 'Pictures', 'Music', 'Videos']) await fs.mkdir(path.join(files.root, d));
    await fs.writeFile(path.join(files.root, 'Desktop', 'Welcome.txt'), WELCOME);
  }

  const apps = await openApps(dataDir, SAMPLES, store);
  const media = await openMedia(dataDir, files, store);
  const ai = openAi(store);
  const terminals = openTerminals(terminal);
  const system = openSystem(dataDir, files, store);
  const boot = randomUUID();

  // ---- password guessing: 10 failures per address, then a 15 minute wait
  const attempts = new Map();
  function countAttempt(req) {
    const key = req.socket.remoteAddress;
    const now = Date.now();
    for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const a = attempts.get(key) ?? { n: 0, until: now + 15 * 60_000 };
    if (a.n >= 10) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    a.n++;
    attempts.set(key, a);
    return () => attempts.delete(key);
  }

  const cookieToken = (req) => /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];

  function setCookie(req, res, token) {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    const age = token ? SESSION_MS / 1000 : 0;
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure}`);
  }

  function newPassword(p) {
    if (typeof p !== 'string' || p.length < MIN_PASSWORD) {
      throw new HttpError(400, `Use at least ${MIN_PASSWORD} characters`);
    }
    if (p.length > 1000) throw new HttpError(400, 'That password is too long');
    return p;
  }

  async function readBody(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      if ((size += c.length) > limit) throw new HttpError(413, 'Request too large');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
  async function readJson(req, limit = 1024 * 1024) {
    const raw = await readBody(req, limit);
    try {
      const body = JSON.parse(raw.toString() || '{}');
      if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch { /* fall through */ }
    throw new HttpError(400, 'Invalid request');
  }

  const listOf = (v) => {
    if (!Array.isArray(v)) throw new HttpError(400, 'Invalid request');
    return v;
  };

  async function sendFile(req, res, url) {
    const abs = await files.resolve(url.searchParams.get('path') ?? '');
    const s = await fs.stat(abs);
    if (!s.isFile()) throw new HttpError(400, 'Not a file');
    const type = INLINE_TYPES[path.extname(abs).slice(1).toLowerCase()];
    const inline = type && !url.searchParams.has('download');
    const etag = `"${s.mtimeMs}-${s.size}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Mtime', String(s.mtimeMs));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', type ?? 'application/octet-stream');
    res.setHeader('Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(abs)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`);
    // Chrome's PDF viewer refuses to run in a sandbox; a PDF can't script this page anyway.
    res.setHeader('Content-Security-Policy',
      type === 'application/pdf' ? "frame-ancestors 'self'" : "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();

    let start = 0;
    let end = s.size - 1;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const rangeStillValid = !req.headers['if-range'] || req.headers['if-range'] === etag;
    if (range && (range[1] || range[2]) && rangeStillValid) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, s.size - Number(range[2]));
      }
      if (start > end) {
        res.setHeader('Content-Range', `bytes */${s.size}`);
        return res.writeHead(416).end();
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${s.size}`);
    }
    res.setHeader('Content-Length', s.size ? end - start + 1 : 0);
    if (req.method === 'HEAD' || !s.size) return res.end();
    await pipeline(createReadStream(abs, { start, end }), res);
  }

  // Routes that work before signing in.
  const open = {
    'GET /api/state': (req) => ({ needsSetup: !store.hasPassword(), signedIn: store.validSession(cookieToken(req)), boot }),
    'POST /api/setup': async (req, res) => {
      const { code, password } = await readJson(req);
      if (store.hasPassword()) throw new HttpError(409, 'A password is already set');
      const ok = countAttempt(req);
      if (!store.checkSetupCode(code)) throw new HttpError(403, 'That setup code isn’t right. Check the server log.');
      await store.setPassword(newPassword(password));
      ok();
      setCookie(req, res, store.createSession(req.headers['user-agent']));
    },
    'POST /api/login': async (req, res) => {
      const { password } = await readJson(req);
      const ok = countAttempt(req);
      if (!(await store.checkPassword(String(password)))) throw new HttpError(403, 'Wrong password');
      ok();
      setCookie(req, res, store.createSession(req.headers['user-agent']));
    },
  };

  const priv = {
    'POST /api/logout': (req, res) => {
      store.endSession(cookieToken(req));
      terminals.closeAll();
      setCookie(req, res, '');
    },
    // Unlike signing out, this leaves terminals running for when you come back.
    'POST /api/lock': (req, res) => {
      store.endSession(cookieToken(req));
      setCookie(req, res, '');
    },
    'GET /api/sessions': (req) => store.listSessions(cookieToken(req)),
    'POST /api/sessions/end': async (req) => {
      const { id } = await readJson(req);
      if (id === undefined) store.endOtherSessions(cookieToken(req));
      else store.endSessionById(String(id));
    },
    'POST /api/password': async (req, res) => {
      const { current, password } = await readJson(req);
      const ok = countAttempt(req);
      if (!(await store.checkPassword(String(current)))) throw new HttpError(403, 'Your current password isn’t right');
      ok();
      await store.setPassword(newPassword(password)); // also signs out every other device
      setCookie(req, res, store.createSession(req.headers['user-agent']));
    },
    'GET /api/settings': () => store.settings(),
    'PUT /api/settings': async (req) => {
      store.saveSettings(await readJson(req));
      system.apply();
    },
    'GET /api/disk': () => files.disk(),
    'GET /api/list': (req, res, url) => files.list(url.searchParams.get('path') ?? ''),
    'GET /api/search': (req, res, url) => files.search(url.searchParams.get('q') ?? ''),
    'GET /api/raw': sendFile,
    'HEAD /api/raw': sendFile,
    'PUT /api/write': (req, res, url) => {
      const m = url.searchParams.get('ifMtime');
      return files.write(url.searchParams.get('path') ?? '', req, {
        overwrite: url.searchParams.has('overwrite'),
        ifMtime: m === null ? null : Number(m),
        mtime: Number(url.searchParams.get('mtime')),
      });
    },
    'POST /api/mkdir': async (req) => files.mkdir((await readJson(req)).path),
    'POST /api/move': async (req) => {
      const { from, to } = await readJson(req);
      return files.move(from, to);
    },
    'POST /api/copy': async (req) => {
      const { from, toDir } = await readJson(req);
      return files.copy(from, toDir);
    },
    'GET /api/trash': () => store.listTrash(),
    'POST /api/trash': async (req) => {
      for (const p of listOf((await readJson(req)).paths)) await files.trash(p);
    },
    'POST /api/trash/restore': async (req) => {
      for (const id of listOf((await readJson(req)).ids)) await files.restore(id);
    },
    'POST /api/trash/delete': async (req) => {
      for (const id of listOf((await readJson(req)).ids)) await files.deleteForever(id);
    },
  };

  function power(res, code) {
    if (!stop) throw new HttpError(501, 'Not available');
    res.setHeader('Connection', 'close');
    res.on('finish', () => {
      terminals.closeAll();
      stop(code);
    });
  }

  const docName = (url) => {
    const name = url.searchParams.get('name') ?? '';
    if (!/^(calendar|tasks|bookmarks|app:[a-z0-9-]+)$/.test(name)) throw new HttpError(400, 'Invalid request');
    return name;
  };
  Object.assign(priv, {
    'GET /api/doc': (req, res, url) => store.doc(docName(url)),
    'PUT /api/doc': async (req, res, url) => {
      const { rev, data } = await readJson(req, 5e6);
      if (!Number.isInteger(rev) || rev < 0 || !data || typeof data !== 'object') throw new HttpError(400, 'Invalid request');
      const next = store.saveDoc(docName(url), rev, data);
      if (next === null) throw new HttpError(409, 'This was changed somewhere else');
      return { rev: next };
    },

    'GET /api/media': (req, res, url) => media.list(url.searchParams.get('kind') ?? ''),
    'GET /api/thumb': (req, res, url) => media.getThumb(url.searchParams.get('path') ?? '', res),
    'PUT /api/thumb': async (req, res, url) => media.saveThumb(url.searchParams.get('path') ?? '', await readBody(req, 300e3)),

    'GET /api/apps': async () => ({ installed: apps.list(), samples: await apps.samples(), terminal: terminals.enabled }),
    'POST /api/apps/upload': (req) => apps.stageUpload(req),
    'POST /api/apps/url': async (req) => apps.stageUrl((await readJson(req)).url),
    'POST /api/apps/sample': async (req) => apps.stageSample((await readJson(req)).id),
    'POST /api/apps/install': async (req) => apps.install((await readJson(req)).token),
    'POST /api/apps/link': async (req) => apps.addLink(await readJson(req)),
    'POST /api/apps/uninstall': async (req) => {
      const { id, deleteData } = await readJson(req);
      return apps.uninstall(id, { deleteData: deleteData === true });
    },

    'POST /api/apps/permissions': async (req) => {
      const { id, permissions } = await readJson(req);
      return apps.setPermissions(id, permissions);
    },

    'GET /api/system': () => system.info(server.address()),
    'GET /api/system/usage': () => system.usage(),
    'POST /api/system/previews': () => system.clearPreviews(),
    'GET /api/system/backup': (req, res) => sendBackup(dataDir, store, res),
    'GET /api/system/update': () => system.checkUpdate(),
    'POST /api/system/update': () => system.update(),
    'POST /api/system/restart': (req, res) => power(res, RESTART),
    'POST /api/system/shutdown': (req, res) => power(res, 0),

    'GET /api/ai': () => ai.status(),
    'PUT /api/ai/key': async (req) => ai.setKey((await readJson(req)).key),
    'POST /api/ai/chat': async (req, res) => ai.chat(await readJson(req, 20e6), res),

    'POST /api/term': async (req) => terminals.start(await readJson(req)),
    'GET /api/term/stream': (req, res, url) => terminals.stream(url.searchParams.get('id'), res),
    'POST /api/term/input': async (req) => terminals.input(await readJson(req)),
    'POST /api/term/resize': async (req) => terminals.resize(await readJson(req)),
  });

  async function serveStatic(req, res, url) {
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
    const abs = path.join(PUBLIC, rel);
    const type = STATIC_TYPES[path.extname(abs)];
    if (!abs.startsWith(PUBLIC + path.sep) || !type || rel.includes('\0')) throw new HttpError(404, 'Not found');
    const body = await fs.readFile(abs);
    res.setHeader('Content-Security-Policy', rel === 'terminal.html' ? TERMINAL_CSP : PAGE_CSP);
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'no-cache');
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!url.pathname.startsWith('/api/')) {
      if (!reading) throw new HttpError(405, 'Method not allowed');
      if (url.pathname.startsWith('/app/')) return apps.serve(req, res, url.pathname);
      return serveStatic(req, res, url);
    }
    // Another site can't add this header without permission we never give,
    // so it can't make changes using your session.
    if (!reading && req.headers['x-myserver'] !== '1') throw new HttpError(403, 'Forbidden');
    const key = `${req.method} ${url.pathname}`;
    let route = Object.hasOwn(open, key) ? open[key] : null;
    if (!route) {
      if (!store.validSession(cookieToken(req))) throw new HttpError(401, 'Please sign in');
      route = Object.hasOwn(priv, key) ? priv[key] : null;
    }
    if (!route) throw new HttpError(404, 'Not found');
    const result = await route(req, res, url);
    if (res.writableEnded || res.headersSent) return;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(result ?? { ok: true }));
  }

  const FS_ERRORS = {
    ENOENT: [404, 'That file or folder no longer exists'],
    ENOTDIR: [400, 'Not a folder'],
    EEXIST: [409, 'That name is already taken'],
    ENAMETOOLONG: [400, 'That name is too long'],
    ENOSPC: [507, 'The server’s disk is full'],
    EISDIR: [404, 'Not found'],
    EACCES: [403, 'The server isn’t allowed to access that file'],
    EPERM: [403, 'The server isn’t allowed to access that file'],
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent || req.destroyed && !req.complete) return res.destroy();
      let [status, message] = e instanceof HttpError ? [e.status, e.message] : FS_ERRORS[e.code] ?? [500, 'Something went wrong on the server'];
      if (e instanceof URIError) [status, message] = [400, 'Invalid address'];
      if (status === 500) console.error(e);
      for (const h of ['Content-Security-Policy', 'Content-Length', 'Content-Range', 'Content-Disposition', 'ETag']) res.removeHeader(h);
      // Don't sit through the rest of a large upload we've already refused.
      if (!req.complete) res.setHeader('Connection', 'close');
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: message }));
    });
  });
  server.requestTimeout = 0; // the default would cut off uploads after 5 minutes
  server.on('close', () => {
    system.close();
    terminals.closeAll();
    store.close();
  });
  return { server, store };
}
