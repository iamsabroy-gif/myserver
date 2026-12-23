// Browser: a real Chrome that runs on the server. This shows its picture and sends clicks and typing back.
import { api } from './api.js';
import { h, icon, iconButton, menu, dialog, confirmBox, promptBox, toast, attempt } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { doc as marks, address, openBookmarks } from './bookmarks.js';
import { chooseFile } from './thirdparty.js';
import { openFiles } from './files.js';
import { copyText } from './share.js';
import { abilities, webPlayer } from './webplayer.js';

const SEARCH = { DuckDuckGo: 'https://duckduckgo.com/?q=', Google: 'https://www.google.com/search?q=', Bing: 'https://www.bing.com/search?q=', Startpage: 'https://www.startpage.com/sp/search?query=' };
const engine = () => (Object.hasOwn(SEARCH, localStorage.getItem('search-engine') ?? '') ? localStorage.getItem('search-engine') : 'DuckDuckGo');
const apple = /Mac|iP(hone|ad|od)/.test(navigator.platform);
const touch = matchMedia('(pointer: coarse)').matches;
// In a browser, ⌘T and the like belong to the browser this desktop is in, so there's a second set that gets here.
const combo = (k) => (apple ? `⌃${k}` : `Alt ${k.replace('⇧', 'Shift ')}`);

/** What was typed in the address field: an address, or words to search for. */
export function whereTo(typed) {
  const v = typed.trim();
  if (/^https?:\/\//i.test(v)) return { url: address(v)?.href };
  const local = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i.test(v);
  if (local) return { url: address(`http://${v}`)?.href };
  if (!/\s/.test(v) && /^[^/?#@]+\.[^\s/?#.\d][^\s/?#.]*(:\d+)?([/?#]|$)/.test(v)) { const u = address(`https://${v}`); if (u) return { url: u.href, guess: true }; }
  return { url: SEARCH[engine()] + encodeURIComponent(v) };
}

let later = null;
/** Shows a web page in a new tab of the Browser window that was used last. */
export function openUrl(url) {
  if (!url) return;
  later = url;
  openBrowser();
  window.dispatchEvent(new Event('browser-open'));
}

export const openBrowser = appWindow('browser', ({ id = crypto.randomUUID() } = {}) => {
  let ws = null, tabs = [], shown = null, closed = false, tries = 0, retry = null, paused = false, busy = Promise.resolve(), asking = null, first = later;
  later = null;
  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  const tab = () => tabs.find((t) => t.id === shown);

  // ---- the parts of the window
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  // Typing goes into an invisible field, so that phone keyboards and other scripts work.
  const keys = h('textarea.web-keys', { 'aria-label': 'Web page', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, tabIndex: 0 });
  const cover = h('div.web-cover', { hidden: true }), page = h('div.web-page', { hidden: true }), over = h('div.web-over', { hidden: true });
  const view = h('div.web-view', {}, canvas, keys, over, page, cover);
  let inside = null; // 'start' or 'history', when one of our own pages is over the web page
  const go = (v) => {
    if (!v.trim()) return;
    const to = whereTo(v);
    if (!to.url) return toast('That isn’t a web address', { error: true });
    visit(to);
  };
  const visit = (to) => { if (inside === 'history') { inside = null; draw(); } send({ t: 'go', ...to }); if (!touch) keys.focus(); else document.activeElement?.blur(); };

  const strip = h('div.web-tabs', { role: 'tablist', 'aria-label': 'Tabs' });
  const top = h('div.web-top', {}, strip, iconButton('plus', `New tab (${combo('T')})`, () => fresh(), { 'aria-label': 'New tab' }), h('div.grow'));
  const back = iconButton('back', 'Back', () => send({ t: 'step', by: -1 })), forward = iconButton('forward', 'Forward', () => send({ t: 'step', by: 1 }));
  const again = iconButton('update', 'Reload', () => send({ t: 'reload' })), halt = iconButton('close', 'Stop loading', () => send({ t: 'stop' }));
  const home = iconButton('home', 'New tab page', () => send({ t: 'home' }));
  const field = h('input', { 'aria-label': 'Address or search', placeholder: 'Search or type an address', inputMode: 'url', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list' });
  const safe = h('span.web-safe', {}), star = iconButton('star', 'Add to Bookmarks', () => mark()), size100 = h('button.web-zoom', { type: 'button', title: 'Back to 100%', hidden: true, onclick: () => send({ t: 'zoom', by: 0 }) });
  const ideas = h('div.web-ideas', { role: 'listbox', 'aria-label': 'Suggestions', hidden: true });
  const form = h('form.web-address', { onsubmit: (e) => { e.preventDefault(); const pick = chosen >= 0 ? options[chosen] : null; hideIdeas(); if (pick) pick.run(); else go(field.value); } }, safe, field, size100, star, ideas);
  const loads = iconButton('download', 'Downloads', () => showLoads());
  const more = iconButton('dots', 'Menu', () => options1());
  const typing = iconButton('keyboard', 'Show the keyboard', () => { keys.blur(); keys.focus(); });
  const bar = h('div.web-bar', {}, back, forward, again, halt, home, form, touch && typing, loads, more);
  const marksBar = h('div.web-marks', { role: 'toolbar', 'aria-label': 'Bookmarks' });
  const line = h('div.web-line', { hidden: true });
  const content = h('div.column.solid.web', {}, top, bar, marksBar, line, view);

  const here = () => (tab()?.url && tab().url !== 'about:blank' ? tab().url : '');
  const brief = () => (inside === 'history' ? 'History' : here().replace(/^https?:\/\/(www\.)?/, '').replace(/^([^/?#]+)\/$/, '$1'));
  const fresh = () => { send({ t: 'new' }); aim = !touch; };
  let aim = !touch; // put the cursor in the address field once the new tab is there
  const mark = () => attempt(async () => {
    const t = tab();
    await marks.refresh();
    const had = marks.data.items.some((i) => i.url === t.url);
    await marks.update((d) => { if (had) d.items = d.items.filter((i) => i.url !== t.url); else d.items.push({ id: crypto.randomUUID(), url: t.url, title: (t.title || new URL(t.url).hostname).slice(0, 200), group: '' }); });
    toast(had ? 'Removed from Bookmarks' : 'Added to Bookmarks');
  });
  const siteIcon = (url) => {
    let host = '';
    try { host = new URL(url).host; } catch { /* none */ }
    if (!host) return h('i.web-icon', {}, icon('network'));
    const el = h('i.web-icon', {}, h('b', {}, host.replace(/^www\./, '')[0].toUpperCase()));
    const img = h('img', { alt: '', src: `/api/browser/icon?site=${encodeURIComponent(host)}&v=${iconsAt}`, onload: () => el.replaceChildren(img) });
    return el;
  };
  let iconsAt = 0;

  // ---- suggestions while typing an address
  let options = [], chosen = -1, asked = 0, typed = '';
  const hideIdeas = () => { asked++; options = []; chosen = -1; ideas.hidden = true; field.ariaExpanded = 'false'; };
  async function suggest() {
    const q = field.value.trim(), mine = ++asked;
    typed = field.value;
    if (!q) return hideIdeas();
    const found = await api.get(`/api/browser/history?suggest=${encodeURIComponent(q)}`).catch(() => []);
    if (mine !== asked || document.activeElement !== field) return;
    const words = q.toLowerCase().split(/\s+/), to = whereTo(q), search = to.url?.startsWith(SEARCH[engine()]), seen = new Set();
    const others = tabs.filter((t) => t.id !== shown && t.url !== 'about:blank' && words.every((w) => `${t.title} ${t.url}`.toLowerCase().includes(w))).slice(0, 2);
    for (const t of others) seen.add(t.url);
    const saved = marks.data.items.filter((i) => words.every((w) => `${i.title} ${i.url}`.toLowerCase().includes(w))).slice(0, 3);
    options = [
      { icon: icon(search ? 'search' : 'network'), text: q, note: search ? `Search with ${engine()}` : 'Open this address', run: () => go(q) },
      ...others.map((t) => ({ icon: siteIcon(t.url), text: name(t), note: 'Switch to this tab', url: t.url, run: () => { const empty = !here() && shown; send({ t: 'show', tab: t.id }); if (empty) send({ t: 'close', tab: empty }); keys.focus(); } })),
      ...[...saved.map((i) => ({ ...i, url: address(i.url)?.href, star: true })), ...found].filter((i) => i.url && !seen.has(i.url) && seen.add(i.url)).slice(0, 7).map((i) => ({ icon: i.star ? icon('star') : siteIcon(i.url), text: i.title || plain(i.url), note: plain(i.url), url: i.url, run: () => visit({ url: i.url }) })),
      !search && { icon: icon('search'), text: q, note: `Search with ${engine()}`, run: () => visit({ url: SEARCH[engine()] + encodeURIComponent(q) }) },
    ].filter(Boolean);
    chosen = -1;
    ideas.replaceChildren(...options.map((o, i) => h('button', { type: 'button', role: 'option', tabIndex: -1, 'aria-selected': 'false', onpointerdown: (e) => e.preventDefault(), onclick: () => { hideIdeas(); o.run(); }, onpointermove: () => pickIdea(i, false) }, o.icon, h('span', {}, o.text), h('small', {}, o.note))));
    ideas.hidden = false;
    field.ariaExpanded = 'true';
  }
  function pickIdea(i, write = true) {
    chosen = i;
    [...ideas.children].forEach((el, n) => { el.ariaSelected = String(n === i); });
    if (write) field.value = i < 0 ? typed : options[i].url ?? options[i].text;
  }
  field.addEventListener('input', suggest);
  field.addEventListener('focus', () => { if (here() && inside !== 'history') field.value = here(); else if (inside === 'history') field.value = ''; field.select(); setTimeout(() => document.activeElement === field && field.select()); });
  field.addEventListener('blur', () => { hideIdeas(); field.value = brief(); });
  field.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && options.length) { e.preventDefault(); const n = options.length + 1; pickIdea(((chosen + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n) % n) - 1); }
    if (e.key === 'Escape') { e.stopPropagation(); if (!ideas.hidden) hideIdeas(); else { field.value = brief(); keys.focus(); } }
    // Alt+Enter opens it in a new tab
    if (e.key === 'Enter' && e.altKey) { e.preventDefault(); const to = whereTo(field.value); if (to.url) send({ t: 'new', url: to.url }); }
  });

  // ---- the menu
  function options1() {
    const r = more.getBoundingClientRect(), z = Math.round((tab()?.zoom ?? 1) * 100), small = !forward.offsetParent, web = !!here();
    const open = (items) => menu(r.right - 250, r.bottom + 4, items, more);
    open([
      ...(small ? [{ label: 'Forward', disabled: forward.disabled, run: () => forward.click() }, { label: 'Reload', disabled: !web, run: () => again.click() }, { label: star.title, disabled: !web, run: mark }, null] : []),
      { label: 'New tab', keys: combo('T'), run: fresh }, { label: 'New window', keys: combo('N'), run: () => openBrowser(true) }, { label: 'Reopen closed tab', keys: combo('⇧T'), run: () => send({ t: 'reopen' }) }, null,
      { label: 'History', keys: apple ? '⌘Y' : 'Ctrl H', run: showHistory }, { label: 'Downloads', run: showLoads }, { label: 'Bookmarks', run: () => openBookmarks() },
      { label: `${marksShown() ? 'Hide' : 'Show'} the bookmarks bar`, run: () => { localStorage.setItem('web-marks', marksShown() ? 'off' : 'on'); drawMarks(); } }, null,
      { label: 'Zoom in', keys: `${z}%  ${apple ? '⌘' : 'Ctrl '}+`, disabled: !web, run: () => send({ t: 'zoom', by: 1 }) }, { label: 'Zoom out', keys: `${apple ? '⌘' : 'Ctrl '}−`, disabled: !web, run: () => send({ t: 'zoom', by: -1 }) }, null,
      { label: 'Find on this page…', keys: apple ? '⌘F' : 'Ctrl F', disabled: !web, run: find }, { label: 'Save page as PDF', disabled: !web, run: () => { send({ t: 'pdf' }); } },
      { label: 'Copy the address', disabled: !web, run: () => copyText(here()) }, ...(screen ? [{ label: 'Sign in on the server’s screen…', disabled: !web, run: onServer }] : []), { label: 'Open on this device', disabled: !web, run: () => window.open(here(), '_blank', 'noopener,noreferrer') }, null,
      { label: `Search engine: ${engine()}`, run: () => open(Object.keys(SEARCH).map((n) => ({ label: `${n === engine() ? '✓ ' : ''}${n}`, run: () => { localStorage.setItem('search-engine', n); inside = null; draw(); } }))) },
      { label: 'Clear browsing data…', danger: true, run: wipe },
    ]);
  }
  async function onServer() {
    if (await confirmBox({ title: 'Sign in on the server’s screen?', text: 'For sites that don’t let you sign in here. This page opens in a normal Chrome window on the computer the server runs on. Sign in there, then come back. Your tabs here close for a moment and return.', buttons: [{ label: 'Open there', value: true }] })) send({ t: 'screen' });
  }
  async function wipe() {
    if (!(await confirmBox({ title: 'Clear browsing data?', text: 'This signs you out of every website in this browser, and clears its history and open tabs. Downloads and bookmarks stay.', buttons: [{ label: 'Clear', value: true, danger: true }] }))) return;
    if (await attempt(() => api.post('/api/browser/clear', {}).then(() => true))) { toast('Browsing data cleared'); inside = null; tries = 0; connect(); }
  }

  // ---- downloads
  let downs = null, loadsBox = null;
  const bytes = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  const loadRows = () => (downs?.length ? downs.map((d) => h('div.web-load', {}, icon('documents'), h('div', {}, h('strong', {}, d.name), d.state === 'going' && h('progress', { ...(d.total ? { max: d.total, value: d.got } : {}), 'aria-label': d.name }),
    h('small', {}, { going: d.total ? `${bytes(d.got)} of ${bytes(d.total)}` : bytes(d.got), done: `${bytes(d.total || d.got)}${d.site ? ` from ${d.site}` : ''}`, failed: 'Didn’t finish', stopped: 'Cancelled' }[d.state])),
  d.state === 'going' ? iconButton('close', `Cancel ${d.name}`, () => send({ t: 'cancel', id: d.id })) : d.state === 'done' && iconButton('eye', `Show ${d.name} in Files`, () => { hideLoads(); openFiles('Downloads'); })))
    : [h('p.empty', {}, 'Files you download appear here, and in Files → Downloads.')]);
  const outside = (e) => { if (!loadsBox?.contains(e.target) && !loads.contains(e.target)) hideLoads(); };
  function hideLoads() { loadsBox?.remove(); loadsBox = null; document.removeEventListener('pointerdown', outside, true); }
  function showLoads() {
    if (loadsBox) return hideLoads();
    loadsBox = h('div.web-loads', { role: 'dialog', 'aria-label': 'Downloads', tabIndex: -1, onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); hideLoads(); loads.focus(); } } }, h('h2', {}, 'Downloads'), h('div', {}, loadRows()),
      h('div.actions', {}, h('button', { type: 'button', onclick: () => send({ t: 'forget' }) }, 'Clear list'), h('button', { type: 'button', onclick: () => { hideLoads(); openFiles('Downloads'); } }, 'Open Downloads')));
    view.append(loadsBox);
    loadsBox.focus();
    document.addEventListener('pointerdown', outside, true);
  }

  // ---- our own pages: new tab, and history
  const row = (p, drop) => h('div.web-past', {}, h('time', {}, new Date(p.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })), siteIcon(p.url), h('button.link', { type: 'button', title: p.url, onclick: () => visit({ url: p.url }) }, h('strong', {}, p.title || plain(p.url)), h('small', {}, new URL(p.url).host)), iconButton('close', `Remove ${p.title || p.url}`, drop));
  async function showHistory() {
    inside = 'history';
    hideLoads();
    const list = h('div', {}), look = h('input', { type: 'search', placeholder: 'Search history', 'aria-label': 'Search history', oninput: () => fill() });
    page.replaceChildren(h('div.web-history', {}, h('header', {}, h('h1', {}, 'History'), look, h('button', { type: 'button', onclick: wipe }, 'Clear browsing data…')), list));
    draw();
    look.focus();
    let n = 0;
    async function fill() {
      const mine = ++n, all = await attempt(() => api.get(`/api/browser/history?q=${encodeURIComponent(look.value)}`));
      if (mine !== n || !all) return;
      let day = '';
      list.replaceChildren(...(all.length ? all.flatMap((p) => {
        const d = new Date(p.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }), title = d !== day && h('h2', {}, d);
        day = d;
        const r1 = row(p, () => attempt(async () => { await api.post('/api/browser/forget', { url: p.url }); r1.remove(); }));
        return [title, r1].filter(Boolean);
      }) : [h('p.empty', {}, look.value ? 'Nothing found' : 'Pages you visit appear here.')]));
    }
    fill();
  }
  let startAt = '';
  async function drawStart() {
    const stamp = `${shown} ${marks.rev} ${engine()} ${iconsAt}`;
    if (stamp === startAt && page.querySelector('.web-start')) return;
    const kept = page.querySelector('.web-search input')?.value ?? '', held = page.contains(document.activeElement);
    startAt = stamp;
    const tiles = h('div.web-tiles', {}), ask = h('input', { 'aria-label': 'Search the web', placeholder: `Search with ${engine()} or type an address`, autocomplete: 'off', autocapitalize: 'off', spellcheck: false, value: kept });
    page.replaceChildren(h('div.web-start', {}, h('form.web-search', { onsubmit: (e) => { e.preventDefault(); go(ask.value); } }, icon('search'), ask), tiles));
    if (held) ask.focus();
    const top = await api.get('/api/browser/history?top').catch(() => []);
    const all = [...top, ...marks.data.items.map((i) => ({ title: i.title, url: address(i.url)?.href })).filter((i) => i.url && !top.some((x) => plain(x.url) === plain(i.url)))].slice(0, 10);
    tiles.replaceChildren(...(all.length ? all.map((i) => h('button', { type: 'button', title: i.url, onclick: () => visit({ url: i.url }) }, siteIcon(i.url), h('span', {}, i.title || plain(i.url)))) : [h('p.empty', {}, 'Sites you visit often appear here.')]));
  }

  // ---- finding words
  const finder = h('input', { type: 'search', placeholder: 'Find on this page', 'aria-label': 'Find on this page', oninput: () => finder.classList.remove('none'), onkeydown: (e) => { if (e.key === 'Escape') { findBar.hidden = true; keys.focus(); } } });
  const look = (dir) => finder.value && send({ t: 'find', q: finder.value, back: dir < 0 });
  const findBar = h('form.web-find', { hidden: true, onsubmit: (e) => { e.preventDefault(); look(1); } }, finder, iconButton('back', 'Previous', () => look(-1)), iconButton('forward', 'Next', () => look(1)), iconButton('close', 'Close', () => { findBar.hidden = true; keys.focus(); }));
  view.append(findBar);
  let win = null;
  function find() { findBar.hidden = false; finder.focus(); finder.select(); }

  // ---- drawing
  const marksShown = () => localStorage.getItem('web-marks') !== 'off';
  function drawMarks() {
    const all = marks.data.items;
    marksBar.hidden = !marksShown() || !all.length;
    if (marksBar.hidden || marksBar.dataset.at === `${marks.rev} ${iconsAt}`) return;
    marksBar.dataset.at = `${marks.rev} ${iconsAt}`;
    const open = (i, e) => { const u = address(i.url)?.href; if (!u) return; if (e.ctrlKey || e.metaKey || e.button === 1) send({ t: 'new', url: u, front: false }); else visit({ url: u }); };
    const one = (i) => h('button', { type: 'button', title: `${i.title}\n${i.url}`, onclick: (e) => open(i, e), onauxclick: (e) => e.button === 1 && open(i, e) }, siteIcon(address(i.url)?.href ?? ''), h('span', {}, i.title));
    const groups = [...new Set(all.map((i) => i.group).filter(Boolean))];
    marksBar.replaceChildren(...all.filter((i) => !i.group).map(one), ...groups.map((g) => { const b = h('button', { type: 'button', onclick: () => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 3, all.filter((i) => i.group === g).map((i) => ({ label: i.title, run: () => visit({ url: address(i.url)?.href }) })), b); } }, h('i.web-icon', {}, icon('newfolder')), h('span', {}, g)); return b; }));
  }
  const shapes = new Map(); // the tabs' elements stay, so that a click isn't lost when something changes
  let dragging = null;
  function tabFor(t) {
    let s = shapes.get(t.id);
    if (!s) {
      const pic = h('span.web-pic', {}), label = h('span', {}), loud = iconButton('sound', 'Mute tab', () => send({ t: 'mute', tab: t.id })), b = h('button', { type: 'button', role: 'tab' }, pic, label), shut = iconButton('close', 'Close tab', () => send({ t: 'close', tab: t.id }));
      const el = h('div.web-tab', { onauxclick: (e) => { if (e.button === 1) send({ t: 'close', tab: t.id }); }, onmousedown: (e) => { if (e.button === 1) e.preventDefault(); }, oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); tabMenu(t.id, e); } }, b, loud, shut);
      const front = () => { if (shown !== t.id || inside === 'history') { inside = null; send({ t: 'show', tab: t.id }); } if (!touch) keys.focus(); };
      b.addEventListener('click', front);
      b.addEventListener('pointerdown', (e) => { if (e.button || e.pointerType === 'touch') return; front(); dragging = { id: t.id, x: e.clientX, el, moved: false }; b.setPointerCapture(e.pointerId); });
      b.addEventListener('pointermove', (e) => {
        if (dragging?.el !== el || (!dragging.moved && Math.abs(e.clientX - dragging.x) < 6)) return;
        dragging.moved = true;
        el.classList.add('moving');
        const others = [...strip.children].filter((x) => x !== el), before = others.find((x) => { const r = x.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
        if ((before ?? null) !== el.nextElementSibling) { if (before) before.before(el); else strip.append(el); }
      });
      for (const k of ['pointerup', 'pointercancel']) b.addEventListener(k, () => { if (dragging?.el !== el) return; el.classList.remove('moving'); if (dragging.moved) send({ t: 'move', tab: t.id, to: [...strip.children].indexOf(el) }); dragging = null; keys.focus(); });
      s = { el, b, pic, label, loud, shut, at: '' };
      shapes.set(t.id, s);
    }
    const n = name(t), at = t.loading ? 'loading' : `${t.url && t.url !== 'about:blank' ? new URL(t.url).host : ''} ${iconsAt}`;
    if (s.at !== at) { s.at = at; s.pic.replaceChildren(t.loading ? h('i.web-busy', {}) : siteIcon(t.url)); }
    s.label.textContent = n;
    s.loud.hidden = !t.audible && !t.muted;
    s.loud.classList.toggle('off', !!t.muted);
    s.loud.title = s.loud.ariaLabel = t.muted ? 'Unmute tab' : 'Mute tab';
    s.b.title = n;
    s.shut.title = s.shut.ariaLabel = `Close ${n}`;
    s.b.ariaSelected = String(t.id === shown);
    s.el.classList.toggle('here', t.id === shown);
    return s.el;
  }
  const tabMenu = (id, e) => menu(e.clientX, e.clientY, [
    { label: 'New tab', run: fresh }, { label: 'Duplicate', run: () => { const t = tabs.find((x) => x.id === id); send({ t: 'new', url: t?.url }); } }, { label: tabs.find((x) => x.id === id)?.muted ? 'Unmute tab' : 'Mute tab', run: () => send({ t: 'mute', tab: id }) }, { label: 'Reopen closed tab', run: () => send({ t: 'reopen' }) }, null,
    { label: 'Close', run: () => send({ t: 'close', tab: id }) }, { label: 'Close other tabs', disabled: tabs.length < 2, run: () => { send({ t: 'show', tab: id }); for (const t of tabs) if (t.id !== id) send({ t: 'close', tab: t.id }); } },
    { label: 'Close tabs to the right', disabled: tabs.at(-1)?.id === id, run: () => { for (const t of tabs.slice(tabs.findIndex((x) => x.id === id) + 1)) send({ t: 'close', tab: t.id }); } },
  ], strip);
  const draw = () => {
    const t = tab(), web = here();
    if (!dragging) {
      const els = tabs.map(tabFor);
      for (const [id, s] of shapes) if (!tabs.some((x) => x.id === id)) { s.el.remove(); shapes.delete(id); }
      els.forEach((el, i) => { if (strip.children[i] !== el) strip.insertBefore(el, strip.children[i] ?? null); });
    }
    back.disabled = !t?.back;
    forward.disabled = !t?.forward;
    again.hidden = !!t?.loading;
    halt.hidden = !t?.loading;
    line.hidden = !t?.loading;
    if (inside !== 'history') inside = t && !web && !t.loading ? 'start' : null;
    page.hidden = !inside;
    if (inside === 'start') drawStart();
    if (document.activeElement !== field) field.value = brief();
    const plainHttp = web.startsWith('http:'), marked = marks.data.items.some((i) => i.url === t?.url), kind = !web || inside === 'history' ? 'search' : plainHttp ? 'warn' : 'lock';
    if (safe.dataset.kind !== kind) { safe.dataset.kind = kind; safe.replaceChildren(icon(kind), kind === 'warn' ? h('span', {}, 'Not secure') : ''); safe.title = { search: '', warn: 'Others on the way can read and change what this site sends and receives', lock: 'The connection is encrypted' }[kind]; }
    star.classList.toggle('marked', marked);
    star.title = star.ariaLabel = marked ? 'Remove from Bookmarks' : 'Add to Bookmarks';
    star.hidden = !web || inside === 'history';
    size100.hidden = !web || (t?.zoom ?? 1) === 1;
    size100.textContent = `${Math.round((t?.zoom ?? 1) * 100)}%`;
    drawMarks();
    win?.setTitle(t && web ? name(t) : 'Browser');
    if (aim && t && !web && !t.loading) { aim = false; field.focus(); }
    if (t?.crashed) tell('This page stopped working.', 'Reload', () => { cover.hidden = true; send({ t: 'reload' }); });
  };
  const plain = (u) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/^([^/?#]+)\/$/, '$1');
  const name = (t) => t.title || (t.url && t.url !== 'about:blank' ? plain(t.url) : 'New tab');
  const tell = (text, label, run) => { cover.replaceChildren(h('p', {}, text), label ? h('button', { type: 'button', onclick: run }, label) : ''); cover.hidden = false; };
  const put = (img, w = img.width, height = img.height) => {
    if (canvas.width !== w || canvas.height !== height) { canvas.width = w; canvas.height = height; }
    canvas.getContext('2d').drawImage(img, 0, 0, w, height);
  };
  const player = webPlayer({ send, draw: (f) => put(f, f.displayWidth, f.displayHeight) });
  async function paint(blob) {
    try {
      const img = await createImageBitmap(blob);
      if (!player.filming) put(img); // a late one, from before the video
      img.close();
    } catch { /* one lost picture doesn't matter */ }
    send({ t: 'ack' });
  }

  let choosing = null;
  // ---- the connection
  const size = () => ({ w: view.clientWidth, h: view.clientHeight, dpr: devicePixelRatio, touch, dark: getComputedStyle(document.documentElement).colorScheme === 'dark' || (getComputedStyle(document.documentElement).colorScheme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches) });
  async function connect() {
    clearTimeout(retry);
    if (closed) return;
    const old = ws;
    ws = null;
    old?.close();
    if (!tries) tell('Starting the browser…');
    let ticket;
    try {
      const s = await api.get('/api/browser');
      if (!s.ready) return s.why === 'install' ? getIt(s) : setUp(s.why);
      if (cover.querySelector('progress')) tell('Starting the browser…');
      ({ ticket } = await api.post('/api/browser', {}));
    } catch { return wait(); }
    if (closed) return;
    const mine = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/browser/live?ticket=${ticket}`);
    mine.binaryType = 'arraybuffer';
    const can = await abilities();
    let why = null, was = false;
    const greet = () => send({ t: 'hello', win: id, ...can, ...size(), lang: navigator.languages.map((l, i) => (i ? `${l};q=${Math.max(0.1, 1 - i / 10).toFixed(1)}` : l)).slice(0, 9).join(','), zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (mine.readyState === 1) greet(); else mine.onopen = greet;
    mine.onmessage = ({ data }) => {
      if (mine !== ws) return;
      if (typeof data !== 'string') {
        if (new Uint8Array(data, 0, 1)[0] < 5) return player.take(data);
        if (!tab()?.crashed) cover.hidden = true;
        busy = busy.then(() => paint(new Blob([data], { type: 'image/jpeg' })));
        return;
      }
      const m = JSON.parse(data);
      if (m.t === 'gone') { why = m.why; tell(m.why, 'Start again', () => { tries = 0; connect(); }); mine.close(); }
      if (m.t === 'tabs' && !was) { was = true; tries = 0; paused = false; watch(); if (first) { send(tabs.length || m.list.some((t) => t.url !== 'about:blank') ? { t: 'new', url: first } : { t: 'go', url: first }); first = null; } }
      from[m.t]?.(m);
    };
    mine.onclose = (e) => {
      if (mine !== ws || closed || why) return;
      if (e.code === 4001) return tell('This window is open on another page or device.', 'Use it here', () => { tries = 0; connect(); });
      wait();
    };
  }
  function wait() {
    if (closed) return;
    tell(tries ? 'Can’t reach the server. Trying again…' : 'Connecting…');
    // Not while the screen is locked: it would only be refused.
    retry = setTimeout(function next() { if (document.documentElement.classList.contains('locked')) { retry = setTimeout(next, 1000); return; } connect(); }, Math.min(15_000, 500 * 2 ** tries++));
  }
  /** The server gets its own copy of Chrome, once. */
  function getIt(s) {
    tell('');
    const go = async () => { try { await api.post('/api/browser/install', {}); } catch (e) { toast(e.message, { error: true }); } connect(); };
    if (!s.installing) {
      return cover.replaceChildren(h('h2', {}, 'Set up Browser'), h('p', {}, s.failed || 'Your server downloads its own browser from Google, about 200 MB, and keeps it up to date. You don’t need Chrome on your computer.'),
        h('button.primary', { type: 'button', onclick: go }, s.failed ? 'Try again' : 'Install'));
    }
    const { doing, got, total } = s.installing, mb = (n) => Math.round(n / 1e6);
    cover.replaceChildren(h('h2', {}, 'Installing Browser…'), h('progress', doing === 'download' && total ? { max: total, value: got, 'aria-label': 'Download' } : { 'aria-label': 'Working' }),
      h('p', {}, doing === 'unpack' ? 'Unpacking. This takes a moment.' : total ? `${mb(got)} of ${mb(total)} MB` : 'Starting the download'));
    tries = 1; // don't flash "Starting…" at each look
    retry = setTimeout(connect, 700);
  }
  function setUp(why) {
    tell('');
    cover.replaceChildren(h('h2', {}, why === 'off' ? 'Browser is turned off' : 'Browser needs Chrome on the server'),
      h('p', {}, why === 'off' ? 'The server was started with BROWSER=0.' : 'Install Google Chrome or Chromium on the computer the server runs on, then try again. With Docker, see “Browser” in the README.'), h('button', { type: 'button', onclick: () => connect() }, 'Try again'));
  }
  let screen = false;
  const from = {
    film(m) { player.start(m); },
    photo() { player.stop(); },
    can(m) { screen = m.screen; },
    onscreen() { cover.replaceChildren(h('h2', {}, 'Open on the server’s own screen'), h('p', {}, 'Sign in there, in the normal Chrome window that just opened. When you’re done, click below. You stay signed in here.'), h('button.primary', { type: 'button', onclick: () => { tell('Getting your tabs back…'); send({ t: 'offscreen' }); } }, 'I’m done')); cover.hidden = false; },
    back() { tries = 0; connect(); },
    accounts(m) {
      choosing?.();
      if (!m.id) return;
      const pick = (i) => { choosing = null; box?.(); send({ t: 'account', id: m.id, i }); keys.focus(); };
      let box;
      dialog((done) => { box = choosing = done; return h('div.web-accounts', {}, h('h2', {}, m.title || 'Sign in'), m.about && h('p', {}, m.about),
        ...m.list.map((a, i) => h('button', { type: 'button', onclick: () => pick(i) }, h('strong', {}, a.name || a.email), h('small', {}, a.email))),
        h('div.actions', {}, h('button', { type: 'button', onclick: () => pick(-1) }, m.kind === 'Error' ? 'Close' : 'Cancel'), m.kind === 'ConfirmIdpLogin' && h('button.primary', { type: 'button', onclick: () => pick(0) }, 'Continue'))); })
        .then(() => { if (choosing === box) { choosing = null; send({ t: 'account', id: m.id, i: -1 }); } });
    },
    tabs(m) { tabs = m.list; if (shown !== m.shown) { asking?.(); findBar.hidden = true; } const sw = shown !== m.shown; if (sw) busy = busy.then(() => { canvas.width = canvas.width; }); if (sw) { over.hidden = true; player.stop(); choosing?.(); if (inside) inside = null; } shown = m.shown; iconsAt = m.icons; draw(); },
    // Phones show their keyboard only for a field. iPhones want a tap on the button for it as well.
    field(m) { if (touch) { if (m.on) keys.focus(); else keys.blur(); } typing && (typing.ariaPressed = m.on); },
    empty() { win.close(); },
    cursor(m) { canvas.style.cursor = CSS.supports('cursor', m.v) ? m.v : ''; keys.style.cursor = canvas.style.cursor; },
    copied(m) { copyText(m.text); },
    found(m) { finder.classList.toggle('none', !m.ok); },
    error(m) { toast(m.why, { error: true }); },
    downloads(m) {
      const before = downs;
      downs = m.list;
      loads.classList.toggle('busy', downs.some((d) => d.state === 'going'));
      if (loadsBox) loadsBox.children[1].replaceChildren(...loadRows());
      else if (before && downs[0] && !before.some((d) => d.id === downs[0].id)) showLoads();
      if (before) for (const d of downs) if (d.state === 'failed' && before.some((x) => x.id === d.id && x.state === 'going')) toast(`${d.name} wasn’t downloaded`, { error: true });
    },
    over(m) { over.hidden = !m.v || touch; over.textContent = m.v; },
    select(m) {
      let group = '';
      menu(last.cx, last.cy, m.options.flatMap((o) => { const title = o.group && o.group !== group ? [{ label: o.group, disabled: true, run() {} }] : []; group = o.group; return [...title, { label: `${o.i === m.at ? '✓ ' : ''}${o.text}`, disabled: o.off, run: () => { send({ t: 'choose', i: o.i }); keys.focus(); } }]; }), view);
    },
    menu(m) {
      const items = [m.link && { label: 'Open link in new tab', run: () => send({ t: 'new', url: m.link, front: false }) }, m.link && { label: 'Copy link', run: () => copyText(m.link) }, m.image && { label: 'Open picture in new tab', run: () => send({ t: 'new', url: m.image }) },
        m.chosen && { label: 'Copy', run: () => send({ t: 'copy' }) }, m.field && { label: 'Paste', run: paste }].filter(Boolean);
      menu(last.cx, last.cy, [...items, ...(items.length ? [null] : []), { label: 'Back', disabled: !tab()?.back, run: () => send({ t: 'step', by: -1 }) }, { label: 'Reload', run: () => send({ t: 'reload' }) }], view);
    },
    async pick() { const path = await chooseFile(tab()?.url ? new URL(tab().url).hostname : 'this page'); send({ t: 'pick', path: path ?? null }); keys.focus(); },
    async dialog(m) {
      if (asking) return;
      const site = m.site || 'This page';
      const r = m.type === 'prompt' ? await promptBox({ title: `${site}: ${m.message}`, value: m.value, button: 'OK', any: true })
        : await dialog((done) => { asking = done; return h('div', {}, h('h2', {}, m.type === 'beforeunload' ? 'Leave this page?' : site), h('p.web-says', {}, m.type === 'beforeunload' ? 'Changes you made may not be saved.' : m.message),
          h('div.actions', {}, m.type !== 'alert' && h('button', { type: 'button', onclick: () => done(false) }, 'Cancel'), h('button.primary', { type: 'button', onclick: () => done(true) }, m.type === 'beforeunload' ? 'Leave' : 'OK'))); });
      asking = null;
      send({ t: 'dialog', ok: m.type === 'prompt' ? r !== undefined : m.type === 'alert' || r === true, text: typeof r === 'string' ? r : '' });
      keys.focus();
    },
  };

  // ---- mouse and fingers
  const last = { x: 0, y: 0, cx: 0, cy: 0, n: 0, at: 0, b: 0 };
  const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  const point = (e) => { const r = view.getBoundingClientRect(), k = view.clientWidth / r.width; Object.assign(last, { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k, cx: e.clientX, cy: e.clientY }); return { x: last.x, y: last.y }; };
  const mouse = (k, e, more) => send({ t: 'm', k, ...point(e), mod: mods(e), apple, ...more });
  let moving = null, finger = null, glide = 0;
  keys.addEventListener('pointerdown', (e) => {
    cancelAnimationFrame(glide);
    if (e.pointerType === 'touch') { if (!finger) finger = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, at: e.timeStamp, vx: 0, vy: 0, hold: setTimeout(() => { if (finger && !finger.moved) { finger.held = true; tap(e, 2); } }, 550) }; keys.setPointerCapture(e.pointerId); return; }
    if (moving) { send(moving); moving = null; }
    last.n = e.timeStamp - last.at < 450 && e.button === last.b && Math.hypot(e.clientX - last.cx, e.clientY - last.cy) < 6 && last.n < 3 ? last.n + 1 : 1;
    Object.assign(last, { at: e.timeStamp, b: e.button });
    keys.setPointerCapture(e.pointerId);
    keys.focus({ preventScroll: true });
    if (e.button > 2) return e.preventDefault(); // back and forward buttons act when let go
    mouse('down', e, { b: e.button, bs: e.buttons, n: last.n });
  });
  keys.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') {
      if (finger?.id !== e.pointerId || finger.held) return;
      const dx = finger.x - e.clientX, dy = finger.y - e.clientY, dt = Math.max(1, e.timeStamp - finger.at);
      if (!finger.moved && Math.hypot(e.clientX - finger.x0, e.clientY - finger.y0) < 9) return;
      finger.moved = true;
      Object.assign(finger, { x: e.clientX, y: e.clientY, at: e.timeStamp, vx: 0.6 * finger.vx + (0.4 * dx) / dt, vy: 0.6 * finger.vy + (0.4 * dy) / dt });
      return roll(e, dx, dy);
    }
    if (!moving) requestAnimationFrame(() => { if (moving) send(moving); moving = null; });
    moving = { t: 'm', k: 'move', ...point(e), mod: mods(e), bs: e.buttons, b: e.buttons & 1 ? 0 : e.buttons & 2 ? 2 : e.buttons & 4 ? 1 : -1 };
  });
  const lift = (e) => {
    if (e.pointerType === 'touch') {
      if (finger?.id !== e.pointerId) return;
      const f = finger;
      finger = null;
      clearTimeout(f.hold);
      if (f.held || e.type === 'pointercancel') return;
      if (!f.moved) return tap(e, 0);
      let { vx, vy } = f, was = performance.now();
      if (e.timeStamp - f.at < 60) glide = requestAnimationFrame(function on(now) { const dt = Math.min(40, now - was); was = now; roll(e, vx * dt, vy * dt); vx *= 0.996 ** dt; vy *= 0.996 ** dt; if (Math.hypot(vx, vy) > 0.03) glide = requestAnimationFrame(on); });
      return;
    }
    if (moving) { send(moving); moving = null; }
    if (e.button > 2) return send({ t: 'step', by: e.button === 3 ? -1 : 1 });
    mouse('up', e, { b: e.button, bs: e.buttons, n: last.n });
  };
  for (const t of ['pointerup', 'pointercancel']) keys.addEventListener(t, lift);
  const tap = (e, b) => { mouse('move', e, { b: -1 }); mouse('down', e, { b, bs: b ? 2 : 1, n: 1 }); mouse('up', e, { b, bs: 0, n: 1 }); };
  keys.addEventListener('touchend', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false }); // or every tap would open the keyboard
  let rolled = null;
  const roll = (e, dx, dy) => { if (!rolled) requestAnimationFrame(() => { send(rolled); rolled = null; }); rolled = { t: 'm', k: 'wheel', ...point(e), mod: mods(e), dx: (rolled?.dx ?? 0) + dx, dy: (rolled?.dy ?? 0) + dy }; };
  keys.addEventListener('wheel', (e) => { e.preventDefault(); const k = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? view.clientHeight : 1; roll(e, e.deltaX * k, e.deltaY * k); }, { passive: false });
  for (const t of ['contextmenu', 'dragstart', 'drop']) keys.addEventListener(t, (e) => { e.preventDefault(); e.stopPropagation(); });

  // ---- keyboard
  const paste = async () => { const v = await navigator.clipboard?.readText().catch(() => null); if (v) send({ t: 'text', v }); else if (v !== '') toast(`Press ${apple ? '⌘' : 'Ctrl+'}V to paste`); keys.focus(); };
  const key = (e, k) => send({ t: 'k', k, key: e.key, code: e.code, kc: e.keyCode, loc: e.location, mod: mods(e), rep: e.repeat, apple });
  const reset = () => { keys.value = '  '; keys.setSelectionRange(2, 2); }; // so that a phone's delete key has something to delete
  const down = new Set();
  keys.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || e.key === 'Unidentified' || e.key === 'Dead') return;
    const main = apple ? e.metaKey : e.ctrlKey, k = e.key.toLowerCase();
    if (main && !e.altKey) {
      if (k === 'v') return; // arrives as a paste, with the text
      const own = { c: () => send({ t: 'copy' }), x: () => send({ t: 'copy', cut: true }) }[k];
      if (own) { e.preventDefault(); return own(); }
    }
    e.preventDefault();
    down.add(e.code);
    key(e, 'down');
  });
  // These work anywhere in the window, also from the address field.
  content.addEventListener('keydown', (e) => {
    const main = apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.altKey, second = apple ? e.ctrlKey && !e.metaKey : e.altKey && !e.ctrlKey, code = e.code.replace(/^(Key|Digit|Numpad)/, '');
    const step = (n) => { const i = tabs.findIndex((t) => t.id === shown); if (tabs.length) { inside = null; send({ t: 'show', tab: tabs[(i + n + tabs.length) % tabs.length].id }); } };
    const either = { T: () => (e.shiftKey ? send({ t: 'reopen' }) : fresh()), W: () => (tabs.length ? send({ t: 'close', tab: shown }) : win.close()), N: () => openBrowser(true) }[code];
    const zoom = (by) => send({ t: 'zoom', by });
    const act = (main || second) && either ? either
      : main ? { L: () => field.focus(), F: find, R: () => send({ t: 'reload' }), D: () => here() && mark(), J: showLoads, H: !apple && showHistory, Y: apple && showHistory, 0: () => zoom(0), Equal: () => zoom(1), Add: () => zoom(1), Minus: () => zoom(-1), Subtract: () => zoom(-1), BracketLeft: () => send({ t: 'step', by: -1 }), BracketRight: () => send({ t: 'step', by: 1 }), Tab: () => step(e.shiftKey ? -1 : 1), 9: () => tabs.length && send({ t: 'show', tab: tabs.at(-1).id }) }[code] ?? (/^[1-8]$/.test(code) && tabs[code - 1] && (() => send({ t: 'show', tab: tabs[code - 1].id })))
      : e.ctrlKey && code === 'Tab' ? () => step(e.shiftKey ? -1 : 1)
      : e.altKey && !apple && !e.ctrlKey && /^Arrow(Left|Right)$/.test(code) ? () => send({ t: 'step', by: code === 'ArrowLeft' ? -1 : 1 })
      : code === 'F5' ? () => send({ t: 'reload' }) : code === 'Escape' && tab()?.loading && document.activeElement === keys ? () => send({ t: 'stop' }) : null;
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  }, true);
  keys.addEventListener('keyup', (e) => { if (down.delete(e.code)) key(e, 'up'); });
  keys.addEventListener('paste', (e) => { e.preventDefault(); const v = e.clipboardData.getData('text/plain'); if (v) send({ t: 'text', v }); });
  let composing = false;
  const entered = (e) => {
    if (composing) return;
    if (e.inputType?.startsWith('deleteContent')) for (const k of ['down', 'up']) send({ t: 'k', k, key: 'Backspace', code: 'Backspace', kc: 8, mod: 0, apple });
    else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') for (const k of ['down', 'up']) send({ t: 'k', k, key: 'Enter', code: 'Enter', kc: 13, mod: 0, apple });
    else if (e.data) send({ t: 'text', v: e.data });
    reset();
  };
  keys.addEventListener('input', entered);
  keys.addEventListener('compositionstart', () => { composing = true; });
  keys.addEventListener('compositionend', (e) => { composing = false; if (e.data) send({ t: 'text', v: e.data }); reset(); });
  reset();

  // ---- only while it can be seen
  let visible = true, timer;
  const watch = () => { const p = document.hidden || !visible; if (p !== paused) { paused = p; send({ t: 'pause', on: p }); } };
  const eye = new IntersectionObserver((l) => { visible = l.at(-1).isIntersecting; watch(); });
  const resized = () => { clearTimeout(timer); timer = setTimeout(() => view.clientWidth && send({ t: 'size', ...size() }), 120); };
  const sized = new ResizeObserver(resized);
  const more2 = () => { if (!later || wins.at(-1) !== me) return; const url = later; later = null; if (tabs.length) { send(here() ? { t: 'new', url } : { t: 'go', url }); } else first = url; };
  const me = {};
  wins.push(me);
  marks.addEventListener('change', draw);
  window.addEventListener('look-changed', resized);
  window.addEventListener('browser-open', more2);
  document.addEventListener('visibilitychange', watch);

  win = openWindow({
    title: 'Browser', app: 'browser', width: 1180, height: 780, handle: top, content, state: () => id,
    onClose: () => {
      closed = true;
      hideLoads();
      clearTimeout(retry);
      send({ t: 'end' });
      player.close();
      ws?.close();
      wins.splice(wins.indexOf(me), 1);
      eye.disconnect();
      sized.disconnect();
      marks.removeEventListener('change', draw);
      window.removeEventListener('look-changed', resized);
      window.removeEventListener('browser-open', more2);
      document.removeEventListener('visibilitychange', watch);
    },
  });
  win.el.addEventListener('pointerdown', () => { wins.push(...wins.splice(wins.indexOf(me), 1)); }, true);
  eye.observe(view);
  sized.observe(view);
  draw();
  connect();
  marks.refresh().catch(() => {});
});
const wins = []; // the one used last comes last
