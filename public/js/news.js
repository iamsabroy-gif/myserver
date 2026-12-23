// News: articles from the feeds (RSS and Atom) that most news sites and blogs offer.
import { api, Doc } from './api.js';
import { h, iconButton, attempt, toast, menu, promptBox } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { dateText } from './dates.js';

export const doc = new Doc('news', { feeds: [], read: [] });
const EXAMPLES = [['BBC News', 'https://feeds.bbci.co.uk/news/world/rss.xml'], ['NASA', 'https://www.nasa.gov/feed/'], ['Hacker News', 'https://hnrss.org/frontpage']];
const KEEP_READ = 3000;

// What a feed says is only ever shown as text, so nothing in it can run or load anything.
const plain = (html) => {
  const d = new DOMParser().parseFromString(html ?? '', 'text/html');
  d.querySelectorAll('script, style, noscript, template').forEach((e) => e.remove());
  d.querySelectorAll('br').forEach((e) => e.replaceWith('\n'));
  d.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, pre, tr, figure').forEach((e) => e.append('\n\n'));
  return d.body.textContent.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n\n').trim();
};
const web = (u, base) => { try { const x = new URL(u, base); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
const kids = (el, ...names) => [...el.children].filter((c) => names.includes(c.localName));
const textOf = (el, ...names) => { for (const n of names) { const k = kids(el, n)[0]; if (k?.textContent.trim()) return k.textContent.trim(); } return ''; };

/** Returns {title, items: [{id, title, link, date, text}]}, {find: address} for a web page that names its feed, or null. */
export function readFeed(text, url) {
  const x = new DOMParser().parseFromString(text.trim(), 'text/xml'), root = x.documentElement;
  if (!x.querySelector('parsererror') && ['rss', 'feed', 'RDF'].includes(root.localName)) {
    const top = root.localName === 'feed' ? root : kids(root, 'channel')[0] ?? root;
    const items = (root.localName === 'RDF' ? kids(root, 'item') : kids(top, 'item', 'entry')).slice(0, 100).map((i) => {
      const links = kids(i, 'link'), a = links.find((l) => l.hasAttribute('href') && (l.getAttribute('rel') ?? 'alternate') === 'alternate') ?? links[0];
      const guid = textOf(i, 'guid', 'id'), link = web(a?.getAttribute('href') ?? a?.textContent.trim() ?? '', url) ?? web(guid);
      const date = Date.parse(textOf(i, 'pubDate', 'published', 'updated', 'date'));
      const bodyText = plain(textOf(i, 'encoded', 'content') || textOf(i, 'description', 'summary'));
      return { id: guid || link || textOf(i, 'title'), title: plain(textOf(i, 'title')) || bodyText.slice(0, 80) || 'Untitled', link, date: Number.isNaN(date) ? 0 : date, text: bodyText.slice(0, 50_000) };
    });
    return { title: plain(textOf(top, 'title')) || new URL(url).hostname, items };
  }
  const page = new DOMParser().parseFromString(text, 'text/html').querySelector('link[rel~=alternate][type="application/rss+xml"], link[rel~=alternate][type="application/atom+xml"]');
  const find = page && web(page.getAttribute('href'), url);
  return find ? { find } : null;
}
async function get(address) {
  let url = address;
  for (let i = 0; i < 2; i++) {
    const r = await api.post('/api/feed', { url }), feed = readFeed(r.text, r.url);
    if (!feed) break;
    if (!feed.find) return { ...feed, url };
    url = feed.find;
  }
  throw new Error('No news feed was found at that address');
}

let articles = [], problems = new Map(), fetched = 0, going = null; // shared by all News windows and the widget
const bus = new EventTarget(), tell = () => bus.dispatchEvent(new Event('change'));
export const onNews = (fn) => bus.addEventListener('change', fn);
export function refresh(force) {
  if (going) return going;
  if (!force && Date.now() - fetched < 10 * 60_000) return Promise.resolve();
  going = (async () => {
    const todo = [...doc.data.feeds], next = [];
    problems = new Map();
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let f; (f = todo.shift());) {
        try { next.push(...(await get(f.url)).items.map((a) => ({ ...a, feed: f.id }))); } catch (e) { problems.set(f.id, e.message); next.push(...articles.filter((a) => a.feed === f.id)); }
      }
    }));
    const known = new Set();
    articles = next.filter((a) => !known.has(a.id) && known.add(a.id)).sort((a, b) => b.date - a.date);
    fetched = Date.now();
  })().finally(() => { going = null; tell(); });
  tell();
  return going;
}
export const latest = (n) => { const on = new Set(doc.data.feeds.map((f) => f.id)), read = new Set(doc.data.read); return articles.filter((a) => on.has(a.feed) && !read.has(a.id)).slice(0, n); };
let wanted = null;
export const showArticle = (a) => { wanted = a.id; openNews(); bus.dispatchEvent(new Event('show')); };

export const openNews = appWindow('news', () => {
  let feed = 'all', open = null;
  const list = h('div.news-list', {}), page = h('article.news-page', { tabIndex: 0 }), side = h('div.side-list', {}), state = h('span', { role: 'status' });
  const mark = (ids) => attempt(() => doc.update((d) => { const s = new Set(d.read); ids.forEach((i) => s.add(i)); d.read = [...s].slice(-KEEP_READ); }));
  const add = async (address) => {
    address ??= await promptBox({ title: 'Address of a news site, blog or feed', any: true, button: 'Add' });
    if (!address) return;
    const url = web(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`);
    if (!url) return toast('That isn’t a web address', { error: true });
    const note = toast('Looking for news there…', { stay: true });
    await attempt(async () => {
      const f = await get(url);
      if (doc.data.feeds.some((x) => x.url === f.url)) throw new Error('You already have that one');
      await doc.update((d) => { d.feeds.push({ id: crypto.randomUUID(), url: f.url, title: f.title.slice(0, 100) }); });
      await going;
      refresh(true);
    });
    note.remove();
  };
  const show = (a) => {
    open = a;
    content.classList.toggle('has-note', !!a);
    if (a && !doc.data.read.includes(a.id)) mark([a.id]);
    draw();
    page.scrollTop = 0;
  };
  const draw = () => {
    const { feeds } = doc.data, read = new Set(doc.data.read), on = new Set(feeds.map((f) => f.id));
    if (feed !== 'all' && !on.has(feed)) feed = 'all';
    const mine = articles.filter((a) => on.has(a.feed));
    const row = (id, name) => { const n = mine.filter((a) => (id === 'all' || a.feed === id) && !read.has(a.id)).length; return h('button.news-feed', { type: 'button', className: `news-feed${id === feed ? ' here' : ''}`, title: problems.get(id) ?? '', onclick: () => { feed = id; open = null; content.classList.remove('has-note'); draw(); }, oncontextmenu: (e) => { if (id === 'all') return; e.preventDefault(); feedMenu(id, e.clientX, e.clientY); } }, h('span.grow-name', {}, problems.has(id) ? `⚠ ${name}` : name), n > 0 && h('small', {}, String(n))); };
    side.replaceChildren(row('all', 'All news'), ...feeds.map((f) => row(f.id, f.title)), h('button.news-feed', { type: 'button', onclick: () => add() }, '+ Add a site'));
    const shown = mine.filter((a) => feed === 'all' || a.feed === feed).slice(0, 300), name = (a) => feeds.find((f) => f.id === a.feed)?.title ?? '';
    const when = (a) => (a.date ? dateText(a.date, Date.now() - a.date < 864e5 && a.date <= Date.now() ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' }) : '');
    list.replaceChildren(...shown.map((a) => h('button', { type: 'button', className: `${read.has(a.id) ? 'read' : ''}${open?.id === a.id ? ' here' : ''}`, onclick: () => show(a) }, h('strong', {}, a.title), h('small', {}, [name(a), when(a)].filter(Boolean).join(', ')))),
      ...(shown.length ? [] : [feeds.length ? h('p.empty', {}, going ? 'Getting the news…' : problems.get(feed) ?? 'Nothing here.') : h('div.news-start', {}, h('p', {}, 'Add the sites you like to read. Most news sites and blogs work.'), EXAMPLES.map(([n, u]) => h('button', { type: 'button', onclick: () => add(u) }, n)), h('button.primary', { type: 'button', onclick: () => add() }, 'Another site…'))]));
    state.textContent = going ? 'Updating…' : '';
    page.replaceChildren(...(open ? [h('button.back', { type: 'button', onclick: () => show(null) }, '‹ News'), h('h1', {}, open.title), h('p.soft', {}, [name(open), open.date && dateText(open.date, { dateStyle: 'full', timeStyle: 'short' })].filter(Boolean).join(', ')), ...open.text.split('\n\n').filter(Boolean).map((t) => h('p', {}, t)), open.link && h('a.button', { href: open.link, target: '_blank', rel: 'noopener noreferrer' }, 'Read on the site')].filter(Boolean) : [h('p.empty', {}, shown.length ? 'Choose an article.' : '')]));
  };
  const feedMenu = (id, x, y) => menu(x, y, [
    { label: 'Rename…', run: async () => { const t = await promptBox({ title: 'Name', any: true, value: doc.data.feeds.find((f) => f.id === id).title, button: 'Rename' }); if (t) attempt(() => doc.update((d) => { d.feeds.find((f) => f.id === id).title = t; })); } },
    { label: 'Remove', danger: true, run: () => attempt(() => doc.update((d) => { d.feeds = d.feeds.filter((f) => f.id !== id); })) },
  ]);
  const more = iconButton('sliders', 'Options', () => { const r = more.getBoundingClientRect(); menu(r.left, r.bottom + 4, [{ label: 'Mark all as read', run: () => mark(articles.filter((a) => feed === 'all' || a.feed === feed).map((a) => a.id)) }, ...(feed === 'all' ? [] : [{ label: 'Remove this site', danger: true, run: () => attempt(() => doc.update((d) => { d.feeds = d.feeds.filter((f) => f.id !== feed); })) }])], more); });
  const handle = h('div.toolbar', {}, h('strong.heading', {}, 'News'), state, iconButton('update', 'Get the latest', () => refresh(true)), more, iconButton('plus', 'Add a site', () => add()));
  const content = h('div.split.news', {}, h('aside.places', {}, side), handle, h('div.pane.news-pane', {}, list, page));
  const pick = () => { const a = articles.find((x) => x.id === wanted); if (a) { wanted = null; show(a); } };
  for (const t of [bus, doc]) t.addEventListener('change', draw);
  bus.addEventListener('show', pick);
  const timer = setInterval(() => !document.hidden && refresh(), 60_000);
  openWindow({ title: 'News', app: 'news', width: 980, height: 600, handle, content, onClose: () => { clearInterval(timer); bus.removeEventListener('show', pick); for (const t of [bus, doc]) t.removeEventListener('change', draw); } });
  draw();
  attempt(async () => { await doc.refresh(); await refresh(); pick(); });
});
