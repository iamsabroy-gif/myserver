// The pages you visited in Browser, with their icons and zoom.
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX = 3000, MAX_ICONS = 600;
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const bare = (u) => u.replace(/^https?:\/\/(www\.)?/, '').toLowerCase();

/** What kind of picture this is, or null. Sites aren't always honest about it. */
export function pictureType(b) {
  const s = b.subarray(0, 400).toString('latin1');
  if (s.startsWith('\x89PNG')) return 'image/png';
  if (s.startsWith('\0\0\x01\0')) return 'image/x-icon';
  if (s.startsWith('GIF8')) return 'image/gif';
  if (s.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'image/webp';
  return /<svg[\s>]/i.test(s) ? 'image/svg+xml' : null;
}

export function openHistory(file) {
  let data = null, timer = null;
  const load = async () => (data ??= await fs.readFile(file, 'utf8').then((t) => { const d = JSON.parse(t); return { pages: new Map(d.pages.map((p) => [p.url, p])), icons: new Map(d.icons), zoom: d.zoom }; }).catch(() => ({ pages: new Map(), icons: new Map(), zoom: {} })));
  async function save() {
    clearTimeout(timer);
    timer = null;
    if (!data) return;
    await fs.writeFile(`${file}.new`, JSON.stringify({ pages: [...data.pages.values()], icons: [...data.icons], zoom: data.zoom }), { mode: 0o600 });
    await fs.rename(`${file}.new`, file);
  }
  const later = () => { if (!timer) { timer = setTimeout(() => save().catch(() => {}), 3000); timer.unref(); } };
  return {
    load,
    visit(url, title) {
      const p = data.pages.get(url) ?? { url, n: 0 };
      data.pages.delete(url); // the latest goes to the end
      data.pages.set(url, { ...p, title: title || p.title || '', n: p.n + 1, at: Date.now() });
      if (data.pages.size > MAX) data.pages.delete(data.pages.keys().next().value);
      later();
    },
    rename(url, title) { const p = data.pages.get(url); if (p && title) { p.title = title; later(); } },
    icon: (host) => data?.icons.get(host),
    setIcon(host, bytes, type) {
      data.icons.delete(host);
      data.icons.set(host, `${type};${bytes.toString('base64')}`);
      if (data.icons.size > MAX_ICONS) data.icons.delete(data.icons.keys().next().value);
      later();
    },
    zoom: (url) => data.zoom[hostOf(url)] ?? 1,
    setZoom(url, z) { const h = hostOf(url); if (z === 1) delete data.zoom[h]; else data.zoom[h] = z; later(); },
    /** Newest first. With words, all of them have to be in the title or address. */
    async list(q = '') {
      await load();
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      return [...data.pages.values()].reverse().filter((p) => words.every((w) => `${p.title} ${p.url}`.toLowerCase().includes(w))).slice(0, 500);
    },
    /** For the address field: sites that begin with what's typed come first, then those you visit most. */
    async suggest(q) {
      const typed = bare(q.trim());
      if (!typed) return [];
      const score = (p) => (bare(p.url).startsWith(typed) ? 1000 : 0) + (bare(p.url).replace(/\/$/, '') === typed ? 1000 : 0) + Math.min(p.n, 50) * 5 - (Date.now() - p.at) / 864e5 - p.url.length / 20;
      return (await this.list(q)).sort((a, b) => score(b) - score(a)).slice(0, 6);
    },
    /** One page of each of the sites you visit most. */
    async top() {
      await load();
      const by = new Map();
      for (const p of data.pages.values()) {
        const h = hostOf(p.url), s = by.get(h) ?? { n: 0, best: p };
        s.n += p.n;
        // The front page if you've been there, or else what you opened most.
        if (new URL(p.url).pathname === '/' && !new URL(p.url).search ? new URL(s.best.url).pathname !== '/' || p.n >= s.best.n : new URL(s.best.url).pathname !== '/' && p.n > s.best.n) s.best = p;
        by.set(h, s);
      }
      return [...by.values()].sort((a, b) => b.n - a.n).slice(0, 10).map((s) => s.best);
    },
    async remove(url) { await load(); data.pages.delete(url); await save(); },
    async clear() { clearTimeout(timer); timer = null; data = { pages: new Map(), icons: new Map(), zoom: {} }; await fs.rm(file, { force: true }); },
    save: () => (timer ? save().catch(() => {}) : undefined),
  };
}
export const fileFor = (dataDir) => path.join(dataDir, 'browser-history.json');
