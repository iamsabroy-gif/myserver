// The Browser app: Chrome runs here without a window. Its picture goes to your device, and
// your clicks and typing come back.
import fs from 'node:fs/promises';
import { constants, createReadStream, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import { HttpError } from './files.js';
import { CAPTURE, findChrome, hasScreen, openChrome, showChrome } from './chrome.js';
import { ownChrome } from './getchrome.js';
import { acceptSocket } from './ws.js';
import { openHistory, fileFor, pictureType } from './webhistory.js';

const IDLE = 10 * 60_000, MAX_TABS = 40, WORLD = 'myserver';
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const num = (v, lo, hi, d = lo) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
const text = (v, n = 2000) => String(v ?? '').slice(0, n);
/** Only real web pages: file:// and the like would show things outside your files folder. */
export function webAddress(v) {
  try { const u = new URL(text(v, 20_000)); return ['http:', 'https:'].includes(u.protocol) && u.hostname ? u.href : null; } catch { return null; }
}

// Runs next to each page, where the page can't see it. Lists and right-click menus are drawn by
// Chrome's own window, which nobody sees here, so they're passed on.
function inPage() {
  const tell = (m) => globalThis.toServer(JSON.stringify(m));
  let list = null, cursor = '', over = '';
  const names = (s) => [...s.options].slice(0, 2000).map((o, i) => ({ i, text: (o.label || o.text).slice(0, 200), off: o.disabled || !!o.parentElement.disabled, group: o.parentElement.label ?? '' }));
  const show = (e, s) => {
    if (!s || s.disabled || s.multiple || s.size > 1) return;
    e.preventDefault();
    s.focus();
    list = s;
    tell({ t: 'select', options: names(s), at: s.selectedIndex });
  };
  addEventListener('mousedown', (e) => { if (e.button === 0) show(e, e.composedPath()[0]?.closest?.('select')); }, true);
  addEventListener('keydown', (e) => { if ([' ', 'Enter'].includes(e.key) || (e.altKey && e.key === 'ArrowDown')) show(e, e.composedPath()[0]?.closest?.('select')); }, true);
  globalThis.choose = (i) => {
    if (!list?.options[i] || list.selectedIndex === i) return;
    list.selectedIndex = i;
    for (const t of ['input', 'change']) list.dispatchEvent(new Event(t, { bubbles: true, composed: true }));
  };
  addEventListener('mousemove', (e) => {
    const el = e.composedPath()[0];
    if (el?.nodeType !== 1) return;
    const a = el.closest('a[href]'), to = a ? String(a.href?.baseVal ?? a.href).slice(0, 500) : '';
    if (to !== over) tell({ t: 'over', v: (over = to) });
    let c = getComputedStyle(el).cursor.split(',').at(-1).trim();
    if (c === 'auto') c = typing(el) ? 'text' : 'default';
    if (c !== cursor) tell({ t: 'cursor', v: (cursor = c) });
  }, { passive: true });
  if (window === top) {
    let title = '';
    let icon = null;
    const look = () => {
      if (document.title !== title) tell({ t: 'title', v: (title = document.title) });
      if (document.readyState === 'loading') return;
      const all = [...document.querySelectorAll('link[rel~=icon i][href]')], size = (l) => (/svg/.test(l.type) ? 64 : parseInt(l.sizes[0], 10) || 16);
      const v = all.sort((a, b) => Math.abs(size(a) - 48) - Math.abs(size(b) - 48))[0]?.href ?? new URL('/favicon.ico', location.href).href;
      if (v !== icon) tell({ t: 'icon', v: (icon = v) });
    };
    addEventListener('DOMContentLoaded', look);
    setInterval(look, 1000);
  }
  const typing = (el) => !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/.test(el.type)));
  addEventListener('focusin', (e) => tell({ t: 'field', on: typing(e.composedPath()[0]) }), true);
  addEventListener('focusout', (e) => { if (!e.relatedTarget) tell({ t: 'field', on: false }); }, true);
  addEventListener('playing', (e) => { const r = e.target.tagName === 'VIDEO' && e.target.getBoundingClientRect(); if (r && r.width * r.height > 30_000) tell({ t: 'playing' }); }, true);
  addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const el = e.composedPath()[0], a = el?.closest?.('a[href]'), at = document.activeElement;
    const field = at && (at.isContentEditable || /^(INPUT|TEXTAREA)$/.test(at.tagName));
    tell({ t: 'menu', link: a ? String(a.href?.baseVal ?? a.href) : '', image: el?.tagName === 'IMG' ? el.currentSrc : '', chosen: !!String(getSelection()) || (field && at.selectionStart !== at.selectionEnd), field: !!field });
  });
}
const SCRIPT = `(${inPage})()`;
// Only the page itself knows what's selected in it. Passwords stay there.
const SELECTED = `(() => { let d = document; try { while (d.activeElement?.contentDocument) d = d.activeElement.contentDocument; } catch {} const a = d.activeElement; if (/^(INPUT|TEXTAREA)$/.test(a?.tagName) && a.type !== 'password' && a.selectionStart !== null) return a.value.slice(a.selectionStart, a.selectionEnd); return String(d.getSelection()); })()`;

export function openBrowser({ dataDir, files, enabled = true, socket = null, validSession, chrome: given = process.env.CHROME_PATH, source }) {
  // With a container of its own, Chrome and the server share only this one folder.
  const dir = socket ? path.dirname(socket) : path.join(dataDir, 'browser');
  // Chrome is the server's own copy, unless someone says otherwise or there's none for this kind of computer.
  const own = ownChrome(path.join(dir, 'app'), source);
  const program = () => given || own.find() || (own.possible ? null : findChrome());
  const history = openHistory(fileFor(dataDir));
  const remembered = path.join(dataDir, 'browser-tabs.json');
  const tickets = new Map(), clients = new Set(), tabs = new Map(), sessions = new Map(), shut = new Map(), wanted = new Map(), going = new Map();
  let chrome = null, starting = null, mac = false, agent = '', idle = null, lastWin = null, downs = [], saved = null, stopped = false;

  let cap = null, real = null, numbers = 0;

  // ---- which tabs each window had, to bring them back after a restart
  const load = async () => (saved ??= await fs.readFile(remembered, 'utf8').then(JSON.parse).catch(() => ({})));
  let saving = null;
  const remember = () => { clearTimeout(saving); saving = setTimeout(write, 500); saving.unref(); };
  async function write() {
    clearTimeout(saving);
    if (!saved) return;
    if (chrome) for (const w of new Set([...tabs.values()].map((t) => t.win))) {
      const mine = ofWin(w);
      if (w) { delete saved[w]; saved[w] = { urls: mine.map((t) => webAddress(t.url) ?? '').slice(0, MAX_TABS), at: Math.max(0, mine.findIndex((t) => t.id === shownIn.get(w))) }; }
    }
    for (const w of Object.keys(saved).slice(0, -20)) delete saved[w];
    await fs.writeFile(`${remembered}.new`, JSON.stringify(saved), { mode: 0o600 }).then(() => fs.rename(`${remembered}.new`, remembered)).catch(() => {});
  }
  const shownIn = new Map(); // window → id of the tab in front
  const ofWin = (w) => [...tabs.values()].filter((t) => t.win === w);
  const watching = (tab) => [...clients].filter((c) => c.win === tab.win && shownIn.get(tab.win) === tab.id);

  async function start() {
    if (stopped) throw new Error('The server is stopping');
    if (chrome) return chrome;
    return (starting ??= (async () => {
      await fs.mkdir(path.join(dir, 'down'), { recursive: true });
      await history.load();
      if (!socket && !given && !real) await own.tidy();
      const c = await openChrome({ exe: socket ? null : program(), dir, socket, onEvent, onEnd: (why) => { if (chrome === c || !chrome) ended(why); } });
      if (!socket && !given) own.refresh();
      const v = await c.send('Browser.getVersion');
      agent = v.userAgent.replace('HeadlessChrome', 'Chrome');
      mac = /Macintosh/.test(agent);
      await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      await c.send('Target.setDiscoverTargets', { discover: true });
      await c.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: path.join(dir, 'down'), eventsEnabled: true });
      chrome = c;
      // Pages come first. If this takes long, sound starts working a little later.
      const heard = listen().catch((e) => { cap = null; if (chrome === c) console.error('Browser has no sound:', e.message); });
      await Promise.race([heard, new Promise((r) => { setTimeout(r, 5000); })]);
      return c;
    })().finally(() => { starting = null; }));
  }
  function ended(why) {
    chrome = cap = null;
    for (const m of [tabs, sessions, wanted, going, shownIn, shut]) m.clear();
    for (const c of clients) { c.ready = false; c.held = null; if (!real) c.ws.send({ t: 'gone', why }); }
  }
  async function halt() {
    await write();
    await history.save();
    const c = chrome;
    chrome = cap = null;
    await c?.close();
    ended('Chrome was closed.');
  }
  const rest = () => {
    clearTimeout(idle);
    // Tabs come back from their addresses, so nothing much is lost by freeing the memory.
    if (!clients.size && chrome) { idle = setTimeout(() => { if (!clients.size) halt(); }, IDLE); idle.unref(); }
  };

  // ---- sound and video. Our own extension in server/capture gets them from Chrome.
  async function listen() {
    // A normal window of the same profile switches it off and remembers that, so it starts afresh.
    await chrome.send('Extensions.uninstall', { id: CAPTURE.id }).catch(() => {});
    const { id } = await chrome.send('Extensions.loadUnpacked', { path: CAPTURE.path });
    const { targetId } = await chrome.send('Target.createTarget', { url: `chrome-extension://${id}/capture.html`, newWindow: true });
    const tab = tabs.get(targetId);
    tabs.delete(targetId);
    cap = { session: tab.session };
    for (let i = 0; ; i++) { // until its script is there
      const r = await chrome.send('Runtime.evaluate', { expression: 'typeof film' }, cap.session).catch(() => null);
      if (r?.result?.value === 'function') break;
      if (i > 50) throw new Error('The capture page didn’t load');
      await new Promise((w) => { setTimeout(w, 50); });
    }
    chrome.tell('Runtime.addBinding', { name: 'toServer' }, cap.session);
  }
  const tellCap = (fn, ...a) => { if (cap) chrome?.tell('Runtime.evaluate', { expression: `${fn}(${a.map((x) => JSON.stringify(x)).join()})` }, cap.session); };
  const KINDS = { key: 1, delta: 2, opus: 3, pcm: 4 };
  /** What goes to the device: kind, tab, sound rate, time in ms, and then the data. */
  function packet(kind, tab, m) {
    const head = Buffer.alloc(15);
    head[0] = KINDS[kind];
    head.writeUInt16BE(tab.no, 1);
    head.writeUInt32BE(m.rate ?? 0, 3);
    head.writeDoubleBE(m.at, 7);
    return Buffer.concat([head, Buffer.from(m.d, 'base64')]);
  }
  function captured(m) {
    if (m.t === 'trouble') return console.error('Browser sound and video:', text(m.why, 300));
    const tab = tabs.get(m.id), c = tab && clientOf(tab.win);
    if (!tab) return;
    if (m.t === 'audible') { tab.audible = m.on; return list(tab.win); }
    if (m.t === 'opus' || m.t === 'pcm') { if (c?.ready && !tab.muted && c.ws.waiting < 1e6) c.ws.send(packet(m.t, tab, m)); return; }
    if (!tab.film) return;
    if (m.t === 'novideo') { tab.noFilm = true; return photo(tab); }
    if (m.t === 'still') return photo(tab);
    if (!c?.ready || shownIn.get(tab.win) !== tab.id) return;
    if (m.t === 'filming') { tab.film = { sent: 0, live: false }; c.ws.send({ t: 'film', no: tab.no, codec: m.codec, w: m.w, h: m.h }); }
    if (m.t === 'video') {
      if (!tab.film.live) { tab.film.live = true; chrome.tell('Page.stopScreencast', {}, tab.session); c.held = c.next = null; }
      tab.film.sent++;
      c.ws.send(packet(m.key ? 'key' : 'delta', tab, m));
    }
  }
  /** Changes from single pictures to video, for as long as there's a lot of movement. */
  function film(tab) {
    const c = clientOf(tab.win);
    if (!cap || tab.film || tab.noFilm || !c?.codecs.length || c.paused || shownIn.get(tab.win) !== tab.id) return;
    tab.film = { sent: 0, live: false };
    tellCap('film', tab.id, c.codecs);
  }
  /** And back: single pictures are sharper. */
  function photo(tab, start = true) {
    if (!tab?.film) return;
    tab.film = null;
    clientOf(tab.win)?.ws.send({ t: 'photo' });
    tab.drawn = [];
    tellCap('film', tab.id, null);
    if (start && shownIn.get(tab.win) === tab.id) cast(tab);
  }

  // ---- what Chrome tells
  async function prepare(session, tab) {
    const t = (m, p) => chrome?.tell(m, p, session);
    t('Page.enable');
    t('Runtime.enable');
    t('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    t('Runtime.addBinding', { name: 'toServer', executionContextName: WORLD });
    t('Page.addScriptToEvaluateOnNewDocument', { source: SCRIPT, worldName: WORLD, runImmediately: true });
    t('Page.setInterceptFileChooserDialog', { enabled: true });
    if (session === tab.session) t('FedCm.enable', { disableRejectionDelay: true });
    // Nobody can touch a key or a fingerprint reader here, so sites should offer another way right away.
    t('WebAuthn.enable', { enableUI: false });
    personal(session, tab.win ?? lastWin);
    t('Runtime.runIfWaitingForDebugger');
  }
  /** The language and time zone of your device rather than the server's. */
  function personal(session, win) {
    const c = clientOf(win);
    chrome?.tell('Emulation.setUserAgentOverride', { userAgent: agent, acceptLanguage: c?.lang, userAgentMetadata: metadata() }, session);
    if (c?.zone) chrome?.tell('Emulation.setTimezoneOverride', { timezoneId: c.zone }, session);
  }
  const metadata = () => { const v = /Chrome\/([\d.]+)/.exec(agent)?.[1] ?? '0', brands = (x) => [{ brand: 'Chromium', version: x }, { brand: 'Not_A Brand', version: '99' }]; return { brands: brands(v.split('.')[0]), fullVersionList: brands(v), platform: mac ? 'macOS' : 'Linux', platformVersion: '', architecture: '', model: '', mobile: false }; };
  const clientOf = (w) => [...clients].filter((c) => c.win === w).at(-1);

  function onEvent(method, p, session) {
    if (!chrome && !starting) return; // it's closing
    if (cap && session === cap.session) { if (method === 'Runtime.bindingCalled') captured(JSON.parse(p.payload)); return; }
    if (method === 'Target.attachedToTarget') return attached(p, session);
    if (method === 'Target.detachedFromTarget') { sessions.delete(p.sessionId); return; }
    if (method === 'Target.targetDestroyed') return gone(p.targetId);
    if (method === 'Target.targetInfoChanged') {
      const tab = tabs.get(p.targetInfo.targetId);
      if (tab && tab.url !== p.targetInfo.url) { Object.assign(tab, { url: p.targetInfo.url, title: '' }); steps(tab); }
      return;
    }
    if (method === 'Browser.downloadWillBegin') return downloading(p);
    if (method === 'Browser.downloadProgress') return downloaded(p);
    const tab = sessions.get(session);
    if (!tab) return;
    const main = session === tab.session;
    if (method === 'Page.screencastFrame') return picture(tab, p);
    if (method === 'Page.frameNavigated' && p.frame.id === tab.id) { tab.failed = !!p.frame.unreachableUrl; tab.loading = true; }
    if (method === 'Page.frameStartedLoading' && p.frameId === tab.id) { tab.loading = true; list(tab.win); }
    if (method === 'Page.frameStoppedLoading' && p.frameId === tab.id) { tab.loading = false; steps(tab); }
    if (method === 'Page.navigatedWithinDocument' && main) steps(tab);
    if (method === 'Runtime.bindingCalled' && p.name === 'toServer') {
      let m;
      try { m = JSON.parse(text(p.payload, 1e6)); } catch { return; }
      if (m?.t === 'title' && main) { tab.title = text(m.v, 200); if (!tab.failed) history.rename(tab.url, tab.title); return list(tab.win); }
      if (m?.t === 'icon' && main) return siteIcon(tab, text(m.v, 200_000)).catch(() => {});
      if (m?.t === 'playing') { if (shownIn.get(tab.win) === tab.id) film(tab); return; }
      if (!['cursor', 'select', 'menu', 'field', 'over'].includes(m?.t)) return;
      if (m.t === 'select') tab.list = { session, context: p.executionContextId };
      for (const c of watching(tab)) c.ws.send(m);
    }
    // "Continue with Google" and the like, when the browser itself asks which account.
    if (method === 'FedCm.dialogShown') {
      if (p.dialogType === 'AutoReauthn') return;
      tab.accounts = { t: 'accounts', id: p.dialogId, kind: p.dialogType, title: text(p.title, 300), about: text(p.subtitle, 300), list: (p.accounts ?? []).slice(0, 20).map((a) => ({ name: text(a.name, 200), email: text(a.email, 200) })) };
      for (const c of watching(tab)) c.ws.send(tab.accounts);
    }
    if (method === 'FedCm.dialogClosed') { tab.accounts = null; for (const c of watching(tab)) c.ws.send({ t: 'accounts' }); }
    if (method === 'Page.javascriptDialogOpening') { tab.dialog = { t: 'dialog', session, type: p.type, message: text(p.message), value: text(p.defaultPrompt), site: p.url && URL.canParse(p.url) ? new URL(p.url).host : '' }; ask(tab); }
    if (method === 'Page.javascriptDialogClosed') tab.dialog = null;
    if (method === 'Page.fileChooserOpened') { tab.picker = { session, node: p.backendNodeId }; for (const c of watching(tab)) c.ws.send({ t: 'pick' }); }
    if (method === 'Inspector.targetCrashed') { tab.crashed = true; tab.loading = false; list(tab.win); }
  }
  const ask = (tab) => { if (tab.dialog) for (const c of watching(tab)) { const { session: _, ...m } = tab.dialog; c.ws.send(m); } };
  function attached({ sessionId, targetInfo: i }, parent) {
    const from = sessions.get(parent);
    if (i.type === 'page') {
      const opener = tabs.get(i.openerId);
      const tab = { id: i.targetId, session: sessionId, win: wanted.get(i.targetId) ?? opener?.win ?? null, url: i.url, title: '', no: (numbers = (numbers + 1) % 65536), drawn: [], loading: false, back: false, forward: false };
      tabs.set(tab.id, tab);
      sessions.set(sessionId, tab);
      prepare(sessionId, tab);
      if (wanted.delete(tab.id)) return;
      const by = opener ?? tabs.get(shownIn.get(lastWin)), quiet = by?.quiet > Date.now() - 2000;
      const arrive = (w) => { tab.win = w; if (by?.win === w) { moveAfter(tab, by); tab.opener = by.id; } if (quiet) list(w); else show(w, tab.id); };
      // Give newTab() a moment to say it's one of its own. Otherwise a page opened it.
      setTimeout(() => {
        if (!tabs.has(tab.id) || tab.first) return;
        if (opener) return arrive(opener.win);
        if (tab.win) return;
        if (lastWin && i.url !== 'about:blank') arrive(lastWin);
        else if (!opener) { tab.first = true; chrome?.tell('Target.closeTarget', { targetId: tab.id }); } // the empty one Chrome starts with
      }, opener ? 0 : 300);
      return;
    }
    if (i.type === 'iframe' && from) { sessions.set(sessionId, from); return prepare(sessionId, from); }
    chrome?.tell('Runtime.runIfWaitingForDebugger', {}, sessionId);
    chrome?.tell('Target.detachFromTarget', { sessionId }, parent);
  }
  function gone(id) {
    const tab = tabs.get(id);
    if (!tab) return;
    const mine = ofWin(tab.win), at = mine.indexOf(tab);
    tabs.delete(id);
    tellCap('drop', id);
    sessions.delete(tab.session);
    if (!tab.win) return;
    if (webAddress(tab.url)) shut.set(tab.win, [...(shut.get(tab.win) ?? []), { url: tab.url, at }].slice(-20));
    if (shownIn.get(tab.win) === id) {
      shownIn.delete(tab.win);
      const next = tabs.get(tab.opener) ?? mine[at + 1] ?? mine[at - 1];
      if (next) return show(tab.win, next.id);
      if (clientOf(tab.win)) { for (const c of clients) if (c.win === tab.win) c.ws.send({ t: 'empty' }); }
    }
    list(tab.win);
  }
  async function steps(tab) {
    const h = await chrome?.send('Page.getNavigationHistory', {}, tab.session).catch(() => null);
    if (h) Object.assign(tab, { back: h.currentIndex > 0, forward: h.currentIndex < h.entries.length - 1, entries: h.entries, at: h.currentIndex, title: tab.title || h.entries[h.currentIndex]?.title || '' });
    const url = webAddress(tab.url);
    if (url && !tab.loading && !tab.failed && tab.seen !== url) { tab.seen = url; history.visit(url, tab.title); }
    if (url && (tab.zoom ?? 1) !== history.zoom(url)) { tab.zoom = history.zoom(url); if (shownIn.get(tab.win) === tab.id) cast(tab); }
    list(tab.win);
    remember();
  }
  /** Fetched by Chrome, so that it looks to the site like any other visit. */
  async function siteIcon(tab, href) {
    const site = webAddress(tab.url), host = site && new URL(site).host;
    if (!host || tab.failed) return;
    let b = null;
    if (/^data:image\//.test(href)) b = Buffer.from(...(/;base64,/.test(href) ? [href.split(',')[1], 'base64'] : [decodeURIComponent(href.slice(href.indexOf(',') + 1))]));
    else if (webAddress(href)) {
      const { resource: r } = await chrome.send('Network.loadNetworkResource', { frameId: tab.id, url: webAddress(href), options: { disableCache: false, includeCredentials: false } }, tab.session);
      if (!r.success || !r.stream) return;
      const parts = [];
      for (let size = 0; ;) {
        const p = await chrome.send('IO.read', { handle: r.stream }, tab.session);
        parts.push(Buffer.from(p.data, p.base64Encoded ? 'base64' : 'utf8'));
        if ((size += parts.at(-1).length) > 150_000) { parts.length = 0; break; }
        if (p.eof) break;
      }
      chrome.tell('IO.close', { handle: r.stream }, tab.session);
      b = Buffer.concat(parts);
    }
    const type = b?.length && pictureType(b);
    if (!type) return;
    history.setIcon(host, b, type);
    icons++;
    list(tab.win);
  }
  let icons = 0; // counts up when one changes, so that devices ask again
  function list(w) {
    const m = { t: 'tabs', shown: shownIn.get(w), icons, list: ofWin(w).map(({ id, url, title, loading, back, forward, crashed, zoom, audible, muted, no }) => ({ no, audible, muted, zoom: zoom ?? 1, id, url: text(/^(https?|about):/.test(url) ? url : ''), title: text(title, 200), loading, back, forward, crashed })) };
    for (const c of clients) if (c.win === w) c.ws.send(m);
  }

  /** Puts a tab after another, as a page's own new tabs go next to it. */
  function moveAfter(tab, prev) {
    const all = [...tabs.values()].filter((t) => t !== tab);
    all.splice(prev ? all.indexOf(prev) + 1 : 0, 0, tab);
    tabs.clear();
    for (const t of all) tabs.set(t.id, t);
  }

  // ---- pictures. Chrome waits for each to be taken before it draws more, so nothing piles up on a slow connection.
  function picture(tab, { data, sessionId, metadata: { pageScaleFactor } }) {
    tab.scale = pageScaleFactor || 1;
    const who = watching(tab).filter((c) => !c.paused);
    const next = () => chrome?.tell('Page.screencastFrameAck', { sessionId }, tab.session);
    if (!who.length) return next();
    if (tab.film?.live) return next();
    const now = Date.now();
    tab.drawn = [...tab.drawn.filter((t) => t > now - 1000), now];
    if (tab.drawn.length > 12) film(tab);
    const jpeg = Buffer.from(data, 'base64');
    for (const c of who) { if (c.out < 2) { c.out++; c.ws.send(jpeg); } else c.held = jpeg; }
    if (who.some((c) => c.out < 2)) next();
    else who[0].next = next;
  }
  function taken(c) {
    c.out = Math.max(0, c.out - 1);
    if (c.held) { c.out++; c.ws.send(c.held); c.held = null; }
    c.next?.();
    c.next = null;
  }
  function cast(tab) {
    const c = clientOf(tab.win);
    if (!c || !chrome) return;
    c.next?.();
    c.next = c.held = null;
    const t = (m, p) => chrome.tell(m, p, tab.session);
    t('Emulation.setDeviceMetricsOverride', { width: Math.round(c.w / (tab.zoom ?? 1)), height: Math.round(c.h / (tab.zoom ?? 1)), deviceScaleFactor: 0, mobile: c.touch && c.w < 600 });
    t('Emulation.setTouchEmulationEnabled', { enabled: false });
    t('Emulation.setFocusEmulationEnabled', { enabled: true });
    t('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: c.dark ? 'dark' : 'light' }] });
    t('Page.stopScreencast');
    tellCap('size', tab.id, Math.round(c.w * c.dpr), Math.round(c.h * c.dpr));
    if (c.paused) return photo(tab, false);
    if (tab.film?.live) return; // size() above starts it again with the new size
    if (!c.paused) t('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: Math.round(c.w * c.dpr), maxHeight: Math.round(c.h * c.dpr) });
  }
  function show(w, id) {
    const tab = tabs.get(id), old = tabs.get(shownIn.get(w));
    if (!tab || tab.win !== w) return;
    if (old && old !== tab) { photo(old, false); chrome?.tell('Page.stopScreencast', {}, old.session); if (!tab.opener) tab.opener = old.id; }
    shownIn.set(w, id);
    chrome?.tell('Target.activateTarget', { targetId: id });
    cast(tab);
    list(w);
    ask(tab);
    if (tab.accounts) for (const c of watching(tab)) c.ws.send(tab.accounts);
    remember();
  }
  async function newTab(w, url = '', front = true) {
    if (tabs.size >= MAX_TABS) throw new Error(`${MAX_TABS} tabs are open. Close some first.`);
    // A window of its own, or Chrome would draw only one tab at a time.
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    const tab = tabs.get(targetId);
    if (tab) { tab.win = w; tab.first = true; } else wanted.set(targetId, w);
    if (front) show(w, targetId); else list(w);
    if (webAddress(url)) go(tabs.get(targetId), webAddress(url));
    return tab;
  }
  async function go(tab, url, guess) {
    if (!tab || !url) return;
    tab.crashed = false;
    const r = await chrome.send('Page.navigate', { url }, tab.session).catch(() => null);
    // "example.com" is tried with https first. A few old sites, and things at home, have only http.
    if (guess && r?.errorText && /SSL|CONNECTION_(REFUSED|RESET|CLOSED)|CERT/.test(r.errorText)) chrome?.tell('Page.navigate', { url: url.replace(/^https:/, 'http:') }, tab.session);
  }

  // ---- files
  const tellDowns = () => { for (const c of clients) if (c.ready) c.ws.send({ t: 'downloads', list: downs.map(({ guid, win, sent, ...d }) => ({ ...d, id: guid })) }); };
  function downloading({ guid, suggestedFilename, url }) {
    const name = text(suggestedFilename, 200).replace(/[/\\\0]/g, '-').replace(/^\.+/, '') || 'download';
    const d = { guid, name, site: URL.canParse(url) ? new URL(url).host : '', state: 'going', got: 0, total: 0, at: Date.now(), sent: 0 };
    going.set(guid, d);
    downs = [d, ...downs].slice(0, 30);
    tellDowns();
  }
  async function downloaded({ guid, state, receivedBytes, totalBytes }) {
    const d = going.get(guid);
    if (!d || !/^[\w-]+$/.test(guid)) return;
    Object.assign(d, { got: receivedBytes, total: totalBytes });
    if (state === 'inProgress') { if (Date.now() - d.sent > 250) { d.sent = Date.now(); tellDowns(); } return; }
    going.delete(guid);
    const from = path.join(dir, 'down', guid);
    if (state === 'completed') {
      try {
        if (!(await fs.lstat(from)).isFile()) throw new Error('Not a file');
        const f = await files.write(`Downloads/${d.name}`, createReadStream(from, { flags: constants.O_RDONLY | constants.O_NOFOLLOW }));
        Object.assign(d, { state: 'done', name: f.name, path: f.path });
      } catch (e) { d.state = 'failed'; console.error('Saving a download failed:', e.message); }
    } else d.state = d.stopped ? 'stopped' : 'failed';
    await fs.rm(from, { force: true }).catch(() => {});
    tellDowns();
  }
  /** The page as a PDF, in Downloads. */
  async function savePdf(tab) {
    const { data } = await chrome.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true }, tab.session);
    const name = (tab.title || 'Page').replace(/[/\\\0:]/g, '-').replace(/^\.+/, '').slice(0, 100) || 'Page';
    const f = await files.write(`Downloads/${name}.pdf`, Readable.from([Buffer.from(data, 'base64')]));
    downs = [{ guid: randomUUID(), name: f.name, path: f.path, site: new URL(tab.url).host, state: 'done', got: f.size, total: f.size, at: Date.now() }, ...downs].slice(0, 30);
    tellDowns();
  }
  async function pick(tab, name) {
    const p = tab.picker;
    tab.picker = null;
    if (!p || typeof name !== 'string') return;
    let abs = await files.resolve(name);
    if (!(await fs.stat(abs)).isFile()) throw new Error('Choose a file');
    if (socket) {
      const own = path.join(dir, `up-${randomUUID()}`);
      await fs.mkdir(own, { mode: 0o755 });
      const to = path.join(own, path.basename(abs));
      await fs.copyFile(abs, to, constants.COPYFILE_EXCL);
      await fs.chmod(to, 0o644);
      abs = to;
      setTimeout(() => fs.rm(own, { recursive: true, force: true }).catch(() => {}), 60 * 60_000).unref();
    }
    await chrome.send('DOM.setFileInputFiles', { files: [abs], backendNodeId: p.node }, p.session);
  }

  // ---- what you do
  const BUTTONS = ['left', 'middle', 'right', 'back', 'forward'];
  /** ⌘ on your keyboard is Ctrl to Chrome on Linux, and the other way round. */
  const main = (mod, apple) => (!mac && mod & 4 ? (mod & ~4) | 2 : mac && mod & 2 && !apple ? (mod & ~2) | 4 : mod);
  function mouse(tab, m) {
    const type = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased', wheel: 'mouseWheel' }[m.k];
    if (!type) return;
    const k = (tab.scale ?? 1) * (tab.zoom ?? 1); // on a phone, pages made for bigger screens are shown smaller
    const p = { type, x: num(m.x, 0, 10_000) / k, y: num(m.y, 0, 10_000) / k, modifiers: main(num(m.mod, 0, 15) | 0, m.apple), buttons: num(m.bs, 0, 31) | 0, button: BUTTONS[m.b] ?? 'none', clickCount: num(m.n, 0, 3) | 0 };
    // A link opened with the middle button or ⌘ waits in the background, unless Shift is down too.
    if (m.k === 'up') tab.quiet = (m.b === 1 || m.mod & 6) && !(m.mod & 8) ? Date.now() : 0;
    if (m.k === 'wheel') Object.assign(p, { deltaX: num(m.dx, -5000, 5000, 0) / k, deltaY: num(m.dy, -5000, 5000, 0) / k });
    chrome.tell('Input.dispatchMouseEvent', p, tab.session);
  }
  function key(tab, m) {
    const mod = main(num(m.mod, 0, 15) | 0, m.apple), typed = !(mod & (mac ? 4 : 2)) && !(mod & 1 && !mac) && m.k === 'down' ? (m.key === 'Enter' ? '\r' : [...text(m.key, 8)].length === 1 ? m.key : '') : '';
    chrome.tell('Input.dispatchKeyEvent', {
      type: m.k === 'up' ? 'keyUp' : typed ? 'keyDown' : 'rawKeyDown', key: text(m.key, 40), code: text(m.code, 40), windowsVirtualKeyCode: num(m.kc, 0, 255) | 0,
      modifiers: mod, autoRepeat: m.rep === true, location: num(m.loc, 0, 3) | 0, text: typed || undefined, unmodifiedText: typed || undefined, commands: m.k === 'down' ? commands(m, mod) : undefined,
    }, tab.session);
  }
  async function copy(tab, cut, c) {
    let found = '';
    for (const [s, t] of sessions) {
      if (t !== tab || found) continue;
      found = (await chrome.send('Runtime.evaluate', { expression: SELECTED, returnByValue: true }, s).catch(() => null))?.result?.value;
    }
    if (typeof found !== 'string' || !found) return;
    c.ws.send({ t: 'copied', text: found.slice(0, 1e6) });
    if (cut) chrome.tell('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, commands: mac ? ['deleteForward'] : undefined }, tab.session);
  }
  function commands({ code }, mod) {
    const shift = mod & 8, main = mod & (mac ? 4 : 2);
    if (main && code === 'KeyA') return ['selectAll'];
    if (main && code === 'KeyZ') return [shift ? 'redo' : 'undo'];
    if (!mac) return undefined;
    // On a Mac these come from the system, not from Chrome, so without a window nothing would happen.
    const by = main ? 2 : mod & 1 ? 1 : 0, and = shift ? 'AndModifySelection' : '';
    const move = { ArrowLeft: ['moveLeft', 'moveWordLeft', 'moveToLeftEndOfLine'], ArrowRight: ['moveRight', 'moveWordRight', 'moveToRightEndOfLine'], ArrowUp: ['moveUp', 'moveToBeginningOfParagraph', 'moveToBeginningOfDocument'], ArrowDown: ['moveDown', 'moveToEndOfParagraph', 'moveToEndOfDocument'], Home: Array(3).fill('moveToLeftEndOfLine'), End: Array(3).fill('moveToRightEndOfLine') }[code];
    if (move) return [move[by] + and];
    const wipe = { Backspace: ['deleteBackward', 'deleteWordBackward', 'deleteToBeginningOfLine'], Delete: ['deleteForward', 'deleteWordForward', 'deleteToEndOfLine'] }[code];
    return wipe && [wipe[by]];
  }

  /** Sign in on the server's own screen, for sites that don't accept a Chrome without a window. */
  async function onScreen(url) {
    if (!hasScreen() || socket || real) return;
    real = 'starting';
    await chrome?.send('Extensions.uninstall', { id: CAPTURE.id }).catch(() => {});
    await halt();
    if (stopped) return;
    const p = real = showChrome(program(), dir, webAddress(url) ?? 'about:blank');
    const over = () => { if (real !== p) return; real = null; for (const c of clients) c.ws.send({ t: 'back' }); };
    p.on('error', over);
    p.on('exit', over);
    for (const c of clients) c.ws.send({ t: 'onscreen' });
  }
  async function offScreen() {
    const p = real;
    if (!p?.kill) return;
    const done = new Promise((ok) => { p.once('exit', ok); });
    p.kill(); // Chrome saves everything first
    const hard = setTimeout(() => p.kill('SIGKILL'), 8000);
    await done;
    clearTimeout(hard);
  }

  const views = (c, m) => { c.w = Math.round(num(m.w, 200, 4000, 1000)); c.h = Math.round(num(m.h, 150, 4000, 700)); c.dpr = num(m.dpr, 1, 2, 1); c.dark = m.dark === true; c.touch = m.touch === true; };
  async function hello(c, m) {
    if (!/^[\w-]{8,64}$/.test(m.win)) throw new Error('Invalid request');
    c.win = m.win;
    c.lang = /^[\w,;=.\- ]{2,200}$/.test(m.lang) ? m.lang : undefined;
    c.zone = /^[\w/+-]{2,60}$/.test(m.zone) ? m.zone : undefined;
    views(c, m);
    c.codecs = (Array.isArray(m.codecs) ? m.codecs : []).filter((x) => /^[\w.]{3,30}$/.test(x)).slice(0, 5);
    if (real) return c.ws.send({ t: 'onscreen' });
    lastWin = c.win;
    clearTimeout(idle);
    await Promise.all([load(), start()]);
    // One device at a time. Two of different sizes would pull the page back and forth.
    for (const o of clients) if (o !== c && o.win === c.win) o.ws.close(4001);
    c.ready = true;
    tellCap('plainSound', m.opus !== true);
    c.ws.send({ t: 'can', screen: hasScreen() && !socket });
    tellDowns();
    for (const t of ofWin(c.win)) { photo(t, false); t.noFilm = false; }
    if (ofWin(c.win).length) return show(c.win, shownIn.get(c.win) ?? ofWin(c.win)[0].id);
    const before = m.fresh ? null : saved[c.win];
    if (before?.urls?.length) {
      for (const u of before.urls) { const t = await newTab(c.win, u, false); if (t) t.seen = u; } // it isn't another visit
      return show(c.win, (ofWin(c.win)[before.at] ?? ofWin(c.win)[0]).id);
    }
    await newTab(c.win, m.url);
  }
  async function message(c, m) {
    if (m.t === 'hello') return hello(c, m);
    if (m.t === 'ack') return taken(c);
    if (m.t === 'offscreen') return offScreen();
    if (!c.ready || !chrome) return;
    lastWin = c.win;
    const tab = tabs.get(shownIn.get(c.win)), one = tabs.get(m.tab)?.win === c.win ? tabs.get(m.tab) : null;
    if (m.t === 'new') return newTab(c.win, m.url, m.front !== false);
    if (m.t === 'show') return one && show(c.win, one.id);
    if (m.t === 'mute' && one) { one.muted = !one.muted; return list(c.win); }
    if (m.t === 'close') return one && chrome.tell('Target.closeTarget', { targetId: one.id });
    if (m.t === 'end') { for (const t of ofWin(c.win)) chrome.tell('Target.closeTarget', { targetId: t.id }); await load(); delete saved[c.win]; for (const t of ofWin(c.win)) t.win = null; shownIn.delete(c.win); remember(); return; }
    if (m.t === 'move' && one) { const mine = ofWin(c.win).filter((t) => t !== one); moveAfter(one, mine[num(m.to, 0, mine.length) - 1] ?? null); remember(); return list(c.win); }
    if (m.t === 'reopen') { const last = shut.get(c.win)?.pop(); if (!last) return; const t = await newTab(c.win, last.url), mine = ofWin(c.win).filter((x) => x !== t); if (t) moveAfter(t, mine[last.at - 1] ?? null); return list(c.win); }
    if (m.t === 'cancel') { const d = going.get(m.id); if (d) { d.stopped = true; chrome.tell('Browser.cancelDownload', { guid: d.guid }); } return; }
    if (m.t === 'forget') { downs = downs.filter((d) => d.state === 'going'); return tellDowns(); }
    if (!tab) return;
    if (m.t === 'got') { if (tab.film?.live) tellCap('got', tab.id, num(m.n, 0, tab.film.sent) | 0); return; }
    if (m.t === 'key') { if (tab.film) tellCap('film', tab.id, c.codecs); return; }
    if (m.t === 'novideo') { c.codecs = []; return photo(tab); }
    if (m.t === 'account') { const a = tab.accounts; tab.accounts = null; if (!a || a.id !== m.id) return; if (m.i >= 0 && a.kind === 'AccountChooser') return chrome.tell('FedCm.selectAccount', { dialogId: a.id, accountIndex: num(m.i, 0, a.list.length - 1) | 0 }, tab.session); if (m.i >= 0 && a.kind === 'ConfirmIdpLogin') return chrome.tell('FedCm.clickDialogButton', { dialogId: a.id, dialogButton: 'ConfirmIdpLoginContinue' }, tab.session); return chrome.tell('FedCm.dismissDialog', { dialogId: a.id, triggerCooldown: false }, tab.session); }
    if (m.t === 'screen') return onScreen(tab.url);
    if (m.t === 'pdf') return webAddress(tab.url) ? savePdf(tab) : undefined;
    if (m.t === 'zoom') { if (!webAddress(tab.url)) return; const i = ZOOMS.indexOf(tab.zoom ?? 1); tab.zoom = m.by ? ZOOMS[num(i + Math.sign(m.by), 0, ZOOMS.length - 1)] : 1; history.setZoom(tab.url, tab.zoom); cast(tab); return list(c.win); }
    if (m.t === 'size') { views(c, m); return cast(tab); }
    if (m.t === 'pause') { c.paused = m.on === true; c.out = 0; return cast(tab); }
    // Until a page's question is answered, Chrome takes nothing else.
    if (m.t === 'dialog') { const d = tab.dialog; tab.dialog = null; return d && chrome.tell('Page.handleJavaScriptDialog', { accept: m.ok === true, promptText: text(m.text) }, d.session); }
    if (m.t === 'm') return mouse(tab, m);
    if (m.t === 'k') return key(tab, m);
    if (m.t === 'text') return chrome.tell('Input.insertText', { text: text(m.v, 1e6) }, tab.session);
    if (m.t === 'copy') return copy(tab, m.cut === true, c);
    if (m.t === 'go') return go(tab, webAddress(m.url), m.guess === true);
    if (m.t === 'home') return chrome.tell('Page.navigate', { url: 'about:blank' }, tab.session);
    if (m.t === 'step') { const e = tab.entries?.[tab.at + (m.by < 0 ? -1 : 1)]; return e && chrome.tell('Page.navigateToHistoryEntry', { entryId: e.id }, tab.session); }
    if (m.t === 'reload') { if (tab.crashed) return go(tab, webAddress(tab.url)); return chrome.tell('Page.reload', {}, tab.session); }
    if (m.t === 'stop') return chrome.tell('Page.stopLoading', {}, tab.session);
    if (m.t === 'choose' && tab.list) return chrome.tell('Runtime.evaluate', { expression: `choose(${num(m.i, 0, 1e5) | 0})`, contextId: tab.list.context }, tab.list.session);
    if (m.t === 'pick') return pick(tab, m.path);
    if (m.t === 'find') { const r = await chrome.send('Runtime.evaluate', { expression: `window.find(${JSON.stringify(text(m.q, 200))}, false, ${m.back === true}, true)`, returnByValue: true }, tab.session); return c.ws.send({ t: 'found', ok: r.result?.value === true }); }
  }

  const check = () => { for (const c of clients) if (!validSession(c.token)) c.ws.close(4003); };
  const timer = setInterval(check, 10_000);
  timer.unref();
  return {
    status: () => (!enabled ? { ready: false, why: 'off' } : socket ? { ready: existsSync(socket), why: 'missing' } : program() ? { ready: true }
      : own.possible ? { ready: false, why: 'install', ...own.status() } : { ready: false, why: 'missing' }),
    install() {
      if (!enabled || socket || given || !own.possible) throw new HttpError(400, 'Nothing to install here');
      own.install().catch(() => {}); // status() tells how it goes
    },
    /** Lets the page connect once, within 30 seconds. Getting one takes a request that no other site can make. */
    ticket(token) {
      if (!enabled) throw new HttpError(403, 'The browser is turned off');
      for (const [k, t] of tickets) if (t.until < Date.now()) tickets.delete(k);
      const id = randomUUID();
      tickets.set(id, { token, until: Date.now() + 30_000 });
      return { ticket: id };
    },
    connect(req, sock, head, url, token) {
      const t = tickets.get(url.searchParams.get('ticket'));
      tickets.delete(url.searchParams.get('ticket'));
      const ws = t && t.until > Date.now() && t.token === token && validSession(token) && acceptSocket(req, sock, head);
      if (!ws) return sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      const c = { ws, token, codecs: [], win: null, out: 0, held: null, next: null, paused: false, ready: false };
      clients.add(c);
      ws.onmessage = (m) => message(c, m).catch((e) => ws.send({ t: m.t === 'hello' ? 'gone' : 'error', why: e instanceof HttpError || chrome || m.t === 'hello' ? e.message : 'Chrome stopped.' }));
      ws.onclose = () => {
        clients.delete(c);
        c.next?.();
        const tab = tabs.get(shownIn.get(c.win));
        if (tab && !clientOf(c.win)) { photo(tab, false); chrome?.tell('Page.stopScreencast', {}, tab.session); }
        rest();
      };
    },
    check,
    halt,
    history: async (url) => (url.searchParams.has('top') ? history.top() : url.searchParams.has('suggest') ? history.suggest(text(url.searchParams.get('suggest'), 300)) : history.list(text(url.searchParams.get('q'), 300))),
    forget: (url) => history.remove(text(url, 20_000)),
    async icon(res, host) {
      await history.load();
      const [type, data] = history.icon(host)?.split(';') ?? [];
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox"); // an SVG opened by itself is a page
      res.setHeader('Cache-Control', 'private, max-age=3600');
      if (type) res.setHeader('Content-Type', type);
      res.writeHead(type ? 200 : 204).end(type && Buffer.from(data, 'base64'));
    },
    /** Cookies, sign-ins, history and open tabs. */
    async clear() {
      await offScreen();
      await halt();
      for (const f of await fs.readdir(path.join(dir, 'profile')).catch(() => [])) await fs.rm(path.join(dir, 'profile', f), { recursive: true, force: true, maxRetries: 5 });
      saved = {};
      downs = downs.filter((d) => d.state === 'going');
      await history.clear();
      await fs.rm(remembered, { force: true });
    },
    async close() { stopped = true; clearInterval(timer); clearTimeout(idle); for (const c of clients) c.ws.close(1001); await own.close(); await halt(); await offScreen(); },
  };
}
