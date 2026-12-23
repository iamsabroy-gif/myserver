// What someone sees when they open a shared link. They haven't signed in, so this
// only talks to the addresses below /s/<token>/.
import { h, picture } from './ui.js';
import { formatSize, kindOf } from './kinds.js';

const base = location.pathname.replace(/\/$/, '');
const main = document.getElementById('shared');
const q = encodeURIComponent;
const raw = (path, download) => `${base}/raw?path=${q(path)}${download ? '&download' : ''}`;
const date = (ms) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(ms);
const collator = new Intl.Collator(undefined, { numeric: true });

async function ask(what, body) {
  const r = await fetch(`${base}/${what}`, body && { method: 'POST', headers: { 'x-myserver': '1' }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) throw new Error('The server can’t be reached right now');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong'), { status: r.status });
  return data;
}
const card = (...children) => main.replaceChildren(h('div.share-card', {}, children));

function password() {
  const input = h('input', { type: 'password', required: true, autocomplete: 'off', placeholder: 'Password', 'aria-label': 'Password' });
  const error = h('p.error', { role: 'alert' });
  card(h('h1', {}, 'This link needs a password'), h('p', {}, 'Ask the person who sent it to you.'), h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      try { await ask('open', { password: input.value }); show(); } catch (err) { error.textContent = err.message; input.select(); }
    },
  }, input, error, h('button.primary', {}, 'Open')));
  input.focus();
}

function file(f) {
  const kind = kindOf(f), src = raw('');
  const view = kind === 'image' ? h('img', { src, alt: f.name, onerror: (e) => e.target.remove() }) : kind === 'video' || kind === 'audio' ? h(kind, { src, controls: true }) : null;
  card(view ?? picture(kind), h('h1', {}, f.name), h('p', {}, `${formatSize(f.size)}, changed ${date(f.mtime)}`),
    h('div.share-actions', {}, h('a.button.primary', { href: raw('', true), download: f.name }, 'Download'), kind === 'pdf' && h('a.button', { href: src, target: '_blank', rel: 'noopener' }, 'Open')));
}

function folder(f, path) {
  const parts = path ? path.split('/') : [];
  const to = (p) => `#${p.split('/').map(q).join('/')}`;
  f.items.sort((a, b) => b.dir - a.dir || collator.compare(a.name, b.name));
  main.replaceChildren(h('div.share-list', {},
    h('header', {}, h('h1', {}, parts.length ? h('a', { href: '#' }, f.name) : f.name, parts.map((p, i) => [' › ', i < parts.length - 1 ? h('a', { href: to(parts.slice(0, i + 1).join('/')) }, p) : p])),
      f.items.length > 0 && h('a.button.primary', { href: `${base}/zip?path=${q(path)}` }, 'Download all')),
    f.items.map((i) => {
      const p = path ? `${path}/${i.name}` : i.name;
      return h('div.share-row', {}, picture(kindOf(i)),
        h('a', i.dir ? { href: to(p) } : { href: raw(p), target: '_blank', rel: 'noopener' }, h('strong', {}, i.name), h('small', {}, i.dir ? 'Folder' : `${formatSize(i.size)}, ${date(i.mtime)}`)),
        h('a.button', { href: i.dir ? `${base}/zip?path=${q(p)}` : raw(p, true), 'aria-label': `Download ${i.name}` }, 'Download'));
    }), !f.items.length && h('p.empty', {}, 'This folder is empty.')));
}

async function show() {
  const path = location.hash.slice(1).split('/').map(decodeURIComponent).join('/');
  try {
    const f = await ask(`list?path=${q(path)}`);
    document.title = f.name;
    f.dir ? folder(f, path) : file(f);
  } catch (e) {
    if (e.status === 401) return password();
    card(h('h1', {}, e.message), h('p', {}, e.status === 404 ? 'It may have ended, or the file was removed. Ask the person who sent it for a new one.' : 'Try again in a moment.'));
  }
}
window.addEventListener('hashchange', show);
show();
