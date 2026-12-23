// Everything except the files themselves: password, sessions, settings, the trash
// index, installed apps and app data. All in one SQLite file.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 32, SCRYPT)).toString('hex')}`;
}
export async function matchesPassword(password, saved) {
  const [salt, hash] = saved.split(':').map((s) => Buffer.from(s, 'hex'));
  return timingSafeEqual(hash, await scrypt(password, salt, 32, SCRYPT));
}

export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS trash (
      id TEXT PRIMARY KEY, path TEXT NOT NULL, dir INTEGER NOT NULL,
      size INTEGER NOT NULL, deleted INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS docs (name TEXT PRIMARY KEY, rev INTEGER NOT NULL, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS media (path TEXT PRIMARY KEY, sig TEXT NOT NULL, info TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS versions (id TEXT PRIMARY KEY, path TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL, saved INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS versions_path ON versions (path, saved);
    CREATE TABLE IF NOT EXISTS labels (path TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY (path, label));
    CREATE TABLE IF NOT EXISTS shares (
      token TEXT PRIMARY KEY, path TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
      password TEXT NOT NULL, opened INTEGER NOT NULL DEFAULT 0
    );
  `);
  // Columns added since the first version.
  const has = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
  for (const c of ['created INTEGER', 'seen INTEGER', 'agent TEXT']) {
    if (!has.includes(c.split(' ')[0])) db.exec(`ALTER TABLE sessions ADD COLUMN ${c}`);
  }
  const q = {
    get: db.prepare('SELECT value FROM kv WHERE key = ?'),
    set: db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    del: db.prepare('DELETE FROM kv WHERE key = ?'),
    addSession: db.prepare('INSERT INTO sessions (token_hash, expires, created, seen, agent) VALUES (?, ?, ?, ?, ?)'),
    session: db.prepare('SELECT seen FROM sessions WHERE token_hash = ? AND expires > ?'),
    seen: db.prepare('UPDATE sessions SET seen = ? WHERE token_hash = ?'),
    sessions: db.prepare('SELECT * FROM sessions WHERE expires > ? ORDER BY seen DESC'),
    endOthers: db.prepare('DELETE FROM sessions WHERE token_hash <> ?'),
    endSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    expireSessions: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
    endAll: db.prepare('DELETE FROM sessions'),
    addTrash: db.prepare('INSERT INTO trash VALUES (?, ?, ?, ?, ?)'),
    listTrash: db.prepare('SELECT * FROM trash ORDER BY deleted DESC'),
    getTrash: db.prepare('SELECT * FROM trash WHERE id = ?'),
    delTrash: db.prepare('DELETE FROM trash WHERE id = ?'),
    doc: db.prepare('SELECT rev, value FROM docs WHERE name = ?'),
    addDoc: db.prepare('INSERT OR IGNORE INTO docs VALUES (?, 1, ?)'),
    saveDoc: db.prepare('UPDATE docs SET rev = rev + 1, value = ? WHERE name = ? AND rev = ?'),
    delDoc: db.prepare('DELETE FROM docs WHERE name = ?'),
    apps: db.prepare('SELECT value FROM apps ORDER BY rowid'),
    app: db.prepare('SELECT value FROM apps WHERE id = ?'),
    saveApp: db.prepare('INSERT INTO apps VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value'),
    delApp: db.prepare('DELETE FROM apps WHERE id = ?'),
    media: db.prepare('SELECT info FROM media WHERE path = ? AND sig = ?'),
    saveMedia: db.prepare('INSERT INTO media VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET sig = excluded.sig, info = excluded.info'),
  };
  const BELOW = "(path = :from OR substr(path, 1, length(:from) + 1) = :from || '/')";
  Object.assign(q, {
    addVersion: db.prepare('INSERT INTO versions VALUES (?, ?, ?, ?, ?)'),
    versions: db.prepare('SELECT * FROM versions WHERE path = ? ORDER BY saved DESC, rowid DESC'),
    allVersions: db.prepare('SELECT id, saved FROM versions'),
    version: db.prepare('SELECT * FROM versions WHERE id = ?'),
    delVersion: db.prepare('DELETE FROM versions WHERE id = ?'),
    versionsBelow: db.prepare(`SELECT id FROM versions WHERE ${BELOW}`),
    addShare: db.prepare('INSERT INTO shares (token, path, created, expires, password) VALUES (?, ?, ?, ?, ?)'),
    shares: db.prepare('SELECT * FROM shares ORDER BY created DESC'),
    share: db.prepare('SELECT * FROM shares WHERE token = ?'),
    delShare: db.prepare('DELETE FROM shares WHERE token = ?'),
    countShare: db.prepare('UPDATE shares SET opened = opened + 1 WHERE token = ?'),
    dropShares: db.prepare(`DELETE FROM shares WHERE ${BELOW}`),
    addLabel: db.prepare('INSERT OR IGNORE INTO labels VALUES (?, ?)'),
    delLabel: db.prepare('DELETE FROM labels WHERE path = ? AND label = ?'),
    labels: db.prepare("SELECT path, label FROM labels WHERE path NOT LIKE '/%' ORDER BY rowid"),
    labelsOf: db.prepare('SELECT label FROM labels WHERE path = ? ORDER BY rowid'),
    dropLabels: db.prepare(`DELETE FROM labels WHERE ${BELOW}`),
    moves: ['versions', 'shares', 'labels'].map((t) => db.prepare(`UPDATE OR REPLACE ${t} SET path = :to || substr(path, length(:from) + 1) WHERE ${BELOW}`)),
  });
  const get = (key) => q.get.get(key)?.value ?? null;
  const set = (key, value) => q.set.run(key, value);

  const store = {
    get, set,
    remove: (key) => q.del.run(key),
    hasPassword: () => get('password') !== null,

    // One-time code, printed in the server log, that proves whoever sets the password owns the server.
    setupCode() {
      let code = get('setup_code');
      if (!code) set('setup_code', (code = randomBytes(5).toString('hex')));
      return code;
    },
    checkSetupCode: (code) =>
      timingSafeEqual(Buffer.from(sha256(String(code).trim())), Buffer.from(sha256(store.setupCode()))),

    async setPassword(password) {
      set('password', await hashPassword(password));
      q.del.run('setup_code');
      q.endAll.run();
    },
    async checkPassword(password) {
      const saved = get('password');
      return !!saved && matchesPassword(password, saved);
    },
    resetPassword() {
      for (const k of ['password', 'twofactor', 'trusted', 'push']) q.del.run(k);
      q.del.run('setup_code');
      q.endAll.run();
    },

    createSession(agent = '') {
      const now = Date.now();
      q.expireSessions.run(now);
      const token = randomBytes(32).toString('base64url');
      q.addSession.run(sha256(token), now + SESSION_MS, now, now, String(agent).slice(0, 300));
      return token;
    },
    validSession(token) {
      if (!token) return false;
      const id = sha256(token), now = Date.now();
      const s = q.session.get(id, now);
      if (s && now - (s.seen ?? 0) > 60_000) q.seen.run(now, id);
      return !!s;
    },
    // Devices are named by the hash of their token, which can't be used to sign in.
    sessionId: (token) => (token ? sha256(token) : ''),
    listSessions: (token) => q.sessions.all(Date.now()).map((s) => ({ id: s.token_hash, created: s.created, seen: s.seen, agent: s.agent ?? '', current: s.token_hash === sha256(token) })),
    endSessionById: (id) => q.endSession.run(id),
    endOtherSessions: (token) => q.endOthers.run(sha256(token)),
    endSession: (token) => token && q.endSession.run(sha256(token)),

    settings: () => JSON.parse(get('settings') ?? '{}'),
    saveSettings: (s) => set('settings', JSON.stringify(s)),

    addTrash: (t) => q.addTrash.run(t.id, t.path, t.dir ? 1 : 0, t.size, t.deleted),
    listTrash: () => q.listTrash.all().map((t) => ({ ...t, dir: !!t.dir })),
    getTrash: (id) => q.getTrash.get(id),
    removeTrash: (id) => q.delTrash.run(id),

    // Earlier versions and shared links belong to a path, and move along with it.
    // What's in the Trash has the path "/trash/<id>", which no real file can have.
    movePaths: (from, to) => q.moves.forEach((m) => m.run({ from, to })),
    /** Forget everything at or below a path. Returns the ids of versions to delete. */
    dropPaths(from) {
      const ids = q.versionsBelow.all({ from }).map((v) => v.id);
      ids.forEach((id) => q.delVersion.run(id));
      q.dropShares.run({ from });
      q.dropLabels.run({ from });
      return ids;
    },
    setLabel: (path, label, on) => (on ? q.addLabel : q.delLabel).run(path, label),
    labels: () => q.labels.all(),
    labelsOf: (path) => q.labelsOf.all(path).map((l) => l.label),
    addVersion: (v) => q.addVersion.run(v.id, v.path, v.size, v.mtime, v.saved),
    listVersions: (path) => q.versions.all(path),
    allVersions: () => q.allVersions.all(),
    getVersion: (id) => q.version.get(id),
    removeVersion: (id) => q.delVersion.run(id),
    addShare: (s) => q.addShare.run(s.token, s.path, s.created, s.expires, s.password),
    listShares: () => q.shares.all(),
    getShare: (token) => q.share.get(token),
    removeShare: (token) => q.delShare.run(token),
    countShare: (token) => q.countShare.run(token),

    // App data. Every save names the revision it started from, so two open tabs
    // can't silently undo each other's changes.
    doc(name) {
      const d = q.doc.get(name);
      return d ? { rev: d.rev, data: JSON.parse(d.value) } : { rev: 0, data: null };
    },
    /** New revision number, or null if someone else saved first. */
    saveDoc(name, rev, data) {
      const value = JSON.stringify(data);
      const { changes } = rev === 0 ? q.addDoc.run(name, value) : q.saveDoc.run(value, name, rev);
      return changes ? rev + 1 : null;
    },
    removeDoc: (name) => q.delDoc.run(name),

    listApps: () => q.apps.all().map((a) => JSON.parse(a.value)),
    getApp(id) {
      const a = q.app.get(id);
      return a ? JSON.parse(a.value) : null;
    },
    saveApp(app) {
      q.saveApp.run(app.id, JSON.stringify(app));
      return app;
    },
    removeApp: (id) => q.delApp.run(id),

    mediaInfo(path, sig) {
      const m = q.media.get(path, sig);
      return m ? JSON.parse(m.info) : null;
    },
    saveMediaInfo: (path, sig, info) => q.saveMedia.run(path, sig, JSON.stringify(info)),

    /** A copy for backups, without anything that would let its finder in elsewhere. */
    copyTo(file) {
      db.prepare('VACUUM INTO ?').run(file);
      const copy = new DatabaseSync(file);
      copy.exec("DELETE FROM sessions; DELETE FROM shares; DELETE FROM kv WHERE key IN ('ai_key', 'trusted', 'push', 'vapid'); VACUUM;");
      copy.close();
    },
    close: () => db.close(),
  };
  return store;
}
