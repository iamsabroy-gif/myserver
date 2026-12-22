// Password, sessions, settings and the trash index, all in one SQLite file.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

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
  `);
  const q = {
    get: db.prepare('SELECT value FROM kv WHERE key = ?'),
    set: db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    del: db.prepare('DELETE FROM kv WHERE key = ?'),
    addSession: db.prepare('INSERT INTO sessions VALUES (?, ?)'),
    session: db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires > ?'),
    endSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    expireSessions: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
    endAll: db.prepare('DELETE FROM sessions'),
    addTrash: db.prepare('INSERT INTO trash VALUES (?, ?, ?, ?, ?)'),
    listTrash: db.prepare('SELECT * FROM trash ORDER BY deleted DESC'),
    getTrash: db.prepare('SELECT * FROM trash WHERE id = ?'),
    delTrash: db.prepare('DELETE FROM trash WHERE id = ?'),
  };
  const get = (key) => q.get.get(key)?.value ?? null;
  const set = (key, value) => q.set.run(key, value);

  const store = {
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
      const salt = randomBytes(16);
      const hash = await scrypt(password, salt, 32, SCRYPT);
      set('password', `${salt.toString('hex')}:${hash.toString('hex')}`);
      q.del.run('setup_code');
      q.endAll.run();
    },
    async checkPassword(password) {
      const saved = get('password');
      if (!saved) return false;
      const [salt, hash] = saved.split(':').map((s) => Buffer.from(s, 'hex'));
      return timingSafeEqual(hash, await scrypt(password, salt, 32, SCRYPT));
    },
    resetPassword() {
      q.del.run('password');
      q.del.run('setup_code');
      q.endAll.run();
    },

    createSession() {
      q.expireSessions.run(Date.now());
      const token = randomBytes(32).toString('base64url');
      q.addSession.run(sha256(token), Date.now() + SESSION_MS);
      return token;
    },
    validSession: (token) => !!token && !!q.session.get(sha256(token), Date.now()),
    endSession: (token) => token && q.endSession.run(sha256(token)),

    settings: () => JSON.parse(get('settings') ?? '{}'),
    saveSettings: (s) => set('settings', JSON.stringify(s)),

    addTrash: (t) => q.addTrash.run(t.id, t.path, t.dir ? 1 : 0, t.size, t.deleted),
    listTrash: () => q.listTrash.all().map((t) => ({ ...t, dir: !!t.dir })),
    getTrash: (id) => q.getTrash.get(id),
    removeTrash: (id) => q.delTrash.run(id),
    close: () => db.close(),
  };
  return store;
}
