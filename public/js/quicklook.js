// Quick Look: press Space on a file to peek at it without opening it.
import { api, rawUrl, kindOf, formatSize, formatDate } from './api.js';
import { h, icon, iconButton, picture } from './ui.js';
import { followVolume } from './prefs.js';

const PEEK = 100_000;
let now = null; // {el, item, open, release}

export const looking = () => !!now;
export function closeLook() {
  if (!now) return;
  now.release?.();
  now.el.remove();
  document.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('keydown', keys, true);
  now = null;
}
const outside = (e) => { if (!now.el.contains(e.target)) closeLook(); };
const keys = (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  closeLook();
};

/** open(item) opens it properly. Calling this again shows another file in the same panel. */
export function look(item, open) {
  if (now?.item.path === item.path) return;
  const isNew = !now;
  if (isNew) {
    now = { el: h('div.quicklook', { role: 'dialog', 'aria-label': 'Quick Look' }) };
    document.body.append(now.el);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', keys, true);
  }
  now.release?.();
  Object.assign(now, { item, release: null });
  const stage = h('div.look-stage', {});
  now.el.replaceChildren(
    h('header', {}, iconButton('close', 'Close', closeLook), h('strong', {}, item.name),
      h('button', { type: 'button', onclick: () => { closeLook(); open(item); } }, 'Open')),
    stage);
  fill(stage, item);
}

const facts = (item, more) => h('div.look-facts', {}, picture(kindOf(item)),
  h('div', {}, h('h2', {}, item.name), h('p', {}, more ?? formatSize(item.size)), h('p', {}, `Changed ${formatDate(item.mtime)}`)));

async function fill(stage, item) {
  const kind = kindOf(item);
  const mine = () => now?.item === item;
  const plain = (more) => { if (mine()) stage.replaceChildren(facts(item, more)); };
  const src = `${rawUrl(item.path)}&v=${item.mtime}`;
  if (kind === 'image') return stage.append(h('img', { src, alt: item.name, onerror: () => plain() }));
  if (kind === 'video' || kind === 'audio') {
    const player = h(kind, { src, controls: true, autoplay: true, onerror: () => plain() });
    const stop = followVolume(player);
    now.release = () => { player.pause(); stop(); };
    return stage.append(kind === 'audio' ? facts(item) : '', player);
  }
  if (kind === 'pdf') return stage.append(h('iframe', { src, title: item.name }));
  if (kind === 'folder') {
    plain('…');
    const inside = await api.list(item.path).catch(() => null);
    return plain(inside ? (inside.length === 1 ? '1 item' : `${inside.length} items`) : 'Couldn’t read this folder');
  }
  if (kind === 'word' && item.size < 20e6) {
    plain();
    const doc = await import('./docx.js').then(async (m) => m.readDocx(await (await fetch(src)).arrayBuffer())).catch(() => null);
    if (!doc) return;
    if (!mine()) return doc.free();
    now.release = doc.free;
    return stage.replaceChildren(h('article.prose.look-page', { tabIndex: 0 }, doc.nodes));
  }
  if ((kind === 'text' || /\.[ct]sv$/i.test(item.name)) && item.size) {
    const r = await fetch(src, { headers: { Range: `bytes=0-${PEEK - 1}` } }).catch(() => null);
    if (!r?.ok) return plain();
    const text = new TextDecoder().decode(await r.arrayBuffer());
    if (mine()) stage.replaceChildren(h('pre', { tabIndex: 0 }, text, item.size > PEEK && h('em', {}, '\n\n… open the file to see the rest')));
    return;
  }
  plain();
}
