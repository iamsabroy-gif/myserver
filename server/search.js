// Finds words inside text files and PDFs. The index sits in its own file, which
// can be deleted at any time: it's rebuilt from your files.
import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { kindOf } from '../public/js/kinds.js';

const VERSION = 1;
const MAX = { text: 5e6, pdf: 60e6 };
const MAX_WORDS = 2e6;

/** Lower case without accents, each letter staying in its place. */
const fold = (t) => t.replace(/[\u00c0-\u024f\u1e00-\u1eff]/g, (c) => c.normalize('NFD')[0]).toLowerCase();
/** The part of a text where most of the words are close together, each between \x01 and \x02.
 *  SQLite can do this too, but takes minutes when a word is in a long file many times. */
export function excerpt(body, words) {
  const text = body.normalize('NFC').replace(/[\x01\x02]/g, ' '), plain = fold(text);
  const want = words.map((w) => fold(w.normalize('NFC')));
  const word = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(${want.sort((a, b) => b.length - a.length).join('|')})[\\p{L}\\p{N}\\p{M}]*`, 'gu');
  const hits = [];
  for (let m; hits.length < 1000 && (m = word.exec(plain));) hits.push({ at: m.index, end: word.lastIndex, word: m[1] });
  if (!hits.length) return null;
  const near = (h) => hits.filter((x) => x.at >= h.at && x.end <= h.at + 130);
  let best = [];
  for (const h of hits.slice(0, 200)) {
    const n = near(h);
    if (new Set(n.map((x) => x.word)).size > new Set(best.map((x) => x.word)).size) best = n;
  }
  if (!best.length) best = [hits[0]];
  // Whole words at both ends.
  const from = best[0].at < 30 ? 0 : best[0].at - 30 + Math.max(0, text.slice(best[0].at - 30, best[0].at).search(/\s/));
  let to = Math.min(text.length, Math.max(best.at(-1).end, best[0].at + 130));
  if (to < text.length) to = Math.max(best.at(-1).end, text.slice(0, to).search(/\s\S*$/));
  let out = from ? '…' : '', at = from;
  for (const h of best) { out += `${text.slice(at, h.at)}\x01${text.slice(h.at, h.end)}\x02`; at = h.end; }
  return `${out}${text.slice(at, to)}${to < text.length ? '…' : ''}`.replace(/\s+/g, ' ').trim();
}

function openIndex(file) {
  const db = new DatabaseSync(file);
  if (db.prepare('PRAGMA user_version').get().user_version !== VERSION) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS words;
      CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, sig TEXT NOT NULL);
      CREATE VIRTUAL TABLE words USING fts5(body, tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co Mn Mc'");
      PRAGMA user_version = ${VERSION};
    `);
  }
  db.exec('PRAGMA synchronous = NORMAL');
  db.prepare('SELECT count(*) FROM files, words LIMIT 1').get(); // fails now, rather than later, if it's damaged
  return db;
}

export function openSearch(dataDir, files) {
  const file = path.join(dataDir, 'index.db');
  let db;
  try {
    db = openIndex(file);
  } catch {
    for (const end of ['', '-wal', '-shm']) rmSync(file + end, { force: true });
    db = openIndex(file);
  }
  const q = {
    all: db.prepare('SELECT id, path, sig FROM files'),
    add: db.prepare('INSERT INTO files (path, sig) VALUES (?, ?)'),
    addWords: db.prepare('INSERT INTO words (rowid, body) VALUES (?, ?)'),
    drop: db.prepare('DELETE FROM files WHERE id = ?'),
    dropWords: db.prepare('DELETE FROM words WHERE rowid = ?'),
    find: db.prepare('SELECT id, path FROM words JOIN files ON files.id = words.rowid WHERE words MATCH ? AND substr(path, 1, length(?)) = ? ORDER BY rank LIMIT ?'),
    body: db.prepare('SELECT substr(body, 1, ?) AS text FROM words WHERE rowid = ?'),
  };
  let running = null, closed = false, worker = null;
  let took = 0, last = 0;

  /** Text of a PDF, or '' if it has none or takes too long. */
  function readPdf(abs) {
    worker ??= new Worker(new URL('./pdftext.js', import.meta.url), { workerData: 'pdftext', resourceLimits: { maxOldGenerationSizeMb: 700 } });
    const w = worker;
    w.unref();
    return new Promise((done) => {
      const finish = (text) => {
        clearTimeout(timer);
        // Named one by one: removing all would cut the worker's own wiring too.
        for (const e of ['message', 'error', 'exit']) w.removeAllListeners(e);
        done(text);
      };
      const failed = () => {
        if (worker === w) worker = null;
        finish('');
        w.on('error', () => {}).terminate();
      };
      const timer = setTimeout(failed, 20_000);
      w.on('message', finish).on('error', failed).on('exit', failed);
      w.postMessage(abs);
    });
  }
  async function readText(abs, kind) {
    if (kind === 'pdf') return readPdf(abs);
    const b = await fs.readFile(abs);
    const wide = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : null;
    if (!wide && b.subarray(0, 8000).includes(0)) return '';
    return new TextDecoder(wide ?? 'utf-8').decode(b);
  }

  async function update() {
    const known = new Map(q.all.all().map((f) => [f.path, f]));
    const queue = [files.root];
    while (queue.length && !closed) {
      const dir = queue.pop();
      for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (closed) return;
        if (d.name.startsWith('.') || d.name === 'node_modules') continue;
        const abs = path.join(dir, d.name);
        if (d.isDirectory()) queue.push(abs);
        const kind = d.isFile() ? kindOf(d) : null;
        if (!Object.hasOwn(MAX, kind ?? '')) continue;
        const s = await fs.stat(abs).catch(() => null);
        if (!s || s.size > MAX[kind]) continue;
        const rel = path.relative(files.root, abs).split(path.sep).join('/');
        const sig = `${s.mtimeMs}-${s.size}`, old = known.get(rel);
        known.delete(rel);
        if (old?.sig === sig) continue;
        const text = (await readText(abs, kind).catch(() => '')).slice(0, MAX_WORDS);
        if (closed) return;
        db.exec('BEGIN');
        if (old) { q.drop.run(old.id); q.dropWords.run(old.id); }
        q.addWords.run(q.add.run(rel, sig).lastInsertRowid, text);
        db.exec('COMMIT');
      }
    }
    if (closed) return;
    db.exec('BEGIN');
    for (const f of known.values()) { q.drop.run(f.id); q.dropWords.run(f.id); }
    db.exec('COMMIT');
  }
  const refresh = () => (running ??= (async () => {
    const start = Date.now();
    await update().catch((e) => { if (!closed) console.error('Reading files for search failed:', e.message); });
    last = Date.now();
    took = last - start;
    running = null;
  })());
  // With very many files, looking at them all for each letter you type is too much.
  const freshen = () => (!running && took > 300 && Date.now() - last < took * 10 ? Promise.resolve() : refresh());

  const timer = setInterval(refresh, 15 * 60_000);
  const first = setTimeout(refresh, 5000);
  timer.unref();
  first.unref();
  return {
    refresh,
    /** Files with all of these words. The last letters of a word may be missing. */
    async find(text, under = '', limit = 20) {
      const words = String(text).slice(0, 200).match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
      if (words.join('').length < 2) return { found: [], more: false };
      // Pick up the latest changes first, but don't keep anyone waiting for a big first read.
      const done = await Promise.race([freshen().then(() => true), new Promise((r) => setTimeout(r, 1200, false))]);
      if (closed) return { found: [], more: false };
      const found = [], match = words.map((w) => `"${w}"*`).join(' AND ');
      for (const r of q.find.all(match, under, under, limit)) {
        const e = await files.resolve(r.path).then(files.entry).catch(() => null);
        if (!e) continue;
        const read = (n) => excerpt(q.body.get(n, r.id).text, words);
        found.push({ ...e, snippet: read(200_000) ?? read(MAX_WORDS) ?? '' });
      }
      return { found, more: !done };
    },
    close() {
      closed = true;
      clearInterval(timer);
      clearTimeout(first);
      worker?.terminate();
      db.close();
    },
  };
}
