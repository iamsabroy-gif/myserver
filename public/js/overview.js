// Ways to get from one window to another: all of them side by side, and a switcher like Alt+Tab.
import { h, iconButton, picture } from './ui.js';
import { windows, activeWindow, windowName, goSpace, currentSpace, spaceCount } from './wm.js';
import { currentLook, dockHides } from './wallpaper.js';

const layer = document.getElementById('windows');
let shown = null; // {el, tiles: [{w, b}], cols}

/** Every window on this desktop, made small enough to see at once. */
export function overview() {
  if (shown) return leave();
  endSwitch(false);
  shown = { el: h('div.overview', { role: 'dialog', 'aria-label': 'All windows', tabIndex: -1 }), tiles: [], cols: 1, before: document.activeElement };
  shown.el.addEventListener('click', (e) => e.target === shown?.el && leave());
  shown.el.addEventListener('keydown', keys);
  layer.after(shown.el);
  document.documentElement.classList.add('in-overview');
  arrange();
  window.addEventListener('windows-changed', changed);
  window.addEventListener('resize', arrange);
  // Before the Dock does what was clicked.
  document.getElementById('dock').addEventListener('click', toDock, true);
}
const toDock = (e) => e.target.closest('button') && leave(activeWindow());
const settle = (w) => { w.el.classList.remove('tiled'); w.el.style.transform = ''; w.el.hidden = w.minimised || w.space !== currentSpace(); };
function arrange() {
  if (!shown) return;
  const all = windows().filter((w) => w.space === currentSpace());
  for (const w of windows()) if (!all.includes(w)) settle(w);
  const spaces = spaceCount() > 1 && h('div.overview-spaces', {}, Array.from({ length: spaceCount() }, (_, i) => {
    const n = windows().filter((w) => w.space === i).length;
    return h('button', { type: 'button', 'aria-pressed': i === currentSpace(), onclick: () => { goSpace(i, false); arrange(); } }, `Desktop ${i + 1}`, h('small', {}, n === 1 ? '1 window' : `${n} windows`));
  }));
  const gap = innerWidth < 700 ? 14 : 30, label = 30, top = spaces ? 56 : 8;
  const W = layer.clientWidth - gap, H = layer.clientHeight - top - (innerWidth <= 700 ? 70 : dockHides() ? 10 : (currentLook().dockSize ?? 48) + 36) - gap;
  const sizes = all.map((w) => { w.el.hidden = false; return { x: w.el.offsetLeft, y: w.el.offsetTop, w: w.el.offsetWidth, h: w.el.offsetHeight }; });
  const fit = (s, cols) => Math.min(1, (W / cols - gap) / s.w, (H / Math.ceil(all.length / cols) - gap - label) / s.h);
  let cols = 1, best = 0;
  for (let c = 1; c <= all.length; c++) { const sum = sizes.reduce((n, s) => n + s.w * s.h * fit(s, c) ** 2, 0); if (sum > best) { best = sum; cols = c; } }
  const rows = Math.ceil(all.length / cols), cw = W / cols, ch = H / rows;
  const tiles = all.map((w, i) => {
    const s = sizes[i], k = Math.max(0.05, fit(s, cols)), row = Math.floor(i / cols), inRow = Math.min(cols, all.length - row * cols);
    const x = gap / 2 + (W - inRow * cw) / 2 + (i % cols) * cw + (cw - s.w * k) / 2, y = gap / 2 + top + row * ch + (ch - label - s.h * k) / 2;
    w.el.classList.add('tiled');
    w.el.style.transform = `translate(${x - s.x}px, ${y - s.y}px) scale(${k})`;
    const b = h('button.win-tile', { type: 'button', 'aria-label': windowName(w), onclick: () => leave(w) }, h('span', {}, picture(w.pic), h('b', {}, windowName(w)), w.minimised && h('small', {}, 'Minimised')));
    const tile = h('div.win-box', {}, b, iconButton('close', `Close ${windowName(w)}`, async () => {
      shown.closing = true; // the next window comes to the front, which isn't a reason to leave
      await w.close();
      if (shown) { shown.closing = false; arrange(); }
    }, { tabIndex: -1 }));
    Object.assign(tile.style, { left: `${x}px`, top: `${y + layer.offsetTop - shown.el.offsetTop}px`, width: `${s.w * k}px`, height: `${s.h * k}px` });
    return { w, b, tile };
  });
  Object.assign(shown, { tiles, cols });
  shown.el.replaceChildren(...[spaces, ...tiles.map((t) => t.tile), !all.length && h('p.empty', {}, 'No windows are open on this desktop.')].filter(Boolean));
  (tiles.find((t) => t.w === activeWindow()) ?? tiles[0])?.b.focus({ preventScroll: true });
  if (!tiles.length) shown.el.focus();
}
/** Something else happened to the windows, such as a click in the Dock. */
function changed() {
  if (!shown || shown.closing) return;
  const mine = windows().filter((w) => w.space === currentSpace());
  if (mine.some((w) => !shown.tiles.some((t) => t.w === w)) || mine.length !== shown.tiles.length || document.activeElement?.closest('.window')) leave(activeWindow());
}
function leave(w) {
  if (!shown) return;
  const { el, before } = shown;
  shown = null;
  window.removeEventListener('windows-changed', changed);
  window.removeEventListener('resize', arrange);
  document.getElementById('dock').removeEventListener('click', toDock, true);
  document.documentElement.classList.remove('in-overview');
  if (w) w.minimised = false; // it's in view already, so it shouldn't fly up from the Dock
  el.remove();
  for (const x of windows()) {
    if (!x.el.classList.contains('tiled')) continue;
    if (x.minimised || x.space !== currentSpace()) settle(x);
    else {
      x.el.style.transform = 'none';
      setTimeout(() => { if (!shown) settle(x); }, 260);
    }
  }
  if (w) w.focus();
  else before?.focus?.({ preventScroll: true });
}
function keys(e) {
  const i = shown.tiles.findIndex((t) => t.b === document.activeElement);
  const n = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -shown.cols, ArrowDown: shown.cols }[e.key];
  if (e.key === 'Escape') leave();
  else if (n) shown.tiles[Math.max(0, Math.min(i + n, shown.tiles.length - 1))]?.b.focus();
  else return;
  e.preventDefault();
}

// ---- the switcher: hold Ctrl, press the key until you're there, let go
let turn = null; // {el, all, i}
export function switchWindow(by, keysHeld) {
  if (shown) leave();
  if (!turn) {
    const all = windows().sort((a, b) => b.el.style.zIndex - a.el.style.zIndex); // latest first
    if (!all.length) return;
    turn = { el: h('div.switcher', { role: 'listbox', 'aria-label': 'Windows', tabIndex: -1 }), all, i: activeWindow() ? 0 : -1, before: document.activeElement };
    if (activeWindow()) { all.splice(all.indexOf(activeWindow()), 1); all.unshift(activeWindow()); }
    turn.el.append(...all.map((w, i) => h('button', { type: 'button', role: 'option', tabIndex: -1, onclick: () => { turn.i = i; endSwitch(true); } }, picture(w.pic), h('span', {}, windowName(w)))));
    document.body.append(turn.el);
    turn.el.focus();
    window.addEventListener('keyup', up, true);
    window.addEventListener('keydown', esc, true);
    window.addEventListener('blur', lost);
  }
  turn.i = (turn.i + by + turn.all.length) % turn.all.length;
  [...turn.el.children].forEach((b, i) => { b.setAttribute('aria-selected', i === turn.i); if (i === turn.i) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
  if (!keysHeld) endSwitch(true);
}
const up = (e) => { if (!e.ctrlKey && !e.altKey && !e.metaKey) endSwitch(true); };
const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endSwitch(false); } };
const lost = () => endSwitch(false);
function endSwitch(go) {
  if (!turn) return;
  const { el, all, i, before } = turn;
  turn = null;
  window.removeEventListener('keyup', up, true);
  window.removeEventListener('keydown', esc, true);
  window.removeEventListener('blur', lost);
  el.remove();
  if (go && windows().includes(all[i])) all[i].focus();
  else before?.focus?.({ preventScroll: true });
}
