// Window manager: dragging, resizing, snapping, stacking and minimising.
// Sends 'windows-changed' whenever the Dock or menu bar may need repainting.
import { h } from './ui.js';
import { currentLook, calm, dockHides } from './wallpaper.js';

const layer = document.getElementById('windows');
const wins = [];
let z = 1;
let active = null;
export const windows = () => [...wins];
export const activeWindow = () => active;
const changed = () => window.dispatchEvent(new Event('windows-changed'));

const small = () => matchMedia('(max-width: 700px)').matches;
// Kept clear below new and docked windows.
const dockSpace = () => (small() ? 0 : dockHides() ? 6 : (currentLook().dockSize ?? 48) + 36);
const area = () => ({ w: layer.clientWidth, h: layer.clientHeight - dockSpace() });

function drag(e, onMove, onEnd = () => {}) {
  if (e.button !== 0) return;
  e.preventDefault(); // no text selection; focus is handled by the window itself
  const t = e.currentTarget;
  t.setPointerCapture(e.pointerId);
  const stop = () => {
    t.removeEventListener('pointermove', onMove);
    t.removeEventListener('lostpointercapture', stop);
    onEnd();
  };
  t.addEventListener('pointermove', onMove);
  t.addEventListener('lostpointercapture', stop);
}

const preview = h('div.snap-preview', { hidden: true });
layer.append(preview);

let placed = null;
/** Where the next window goes, as an earlier geometry() gave it. */
export const placeNext = (g) => { placed = g; };
const moved = () => window.dispatchEvent(new Event('windows-moved'));

/** state() says what's needed to open the window again after a reload: null if it can't be. */
export function openWindow({ title, app, pic = app, content, width = 760, height = 500, handle, canClose, onClose, state = () => undefined }) {
  const a = area();
  const n = wins.length % 6;
  const rect = {
    w: Math.min(width, a.w - 24), h: Math.min(height, a.h - 24),
  };
  rect.x = Math.max(0, Math.min((a.w - rect.w) / 2 + n * 28 - 60, a.w - rect.w));
  rect.y = Math.max(0, Math.min((a.h - rect.h) / 2 + n * 28 - 60, a.h - rect.h));
  let mode = null; // null | 'max' | 'left' | 'right'
  if (placed) {
    // The screen may be smaller than last time.
    Object.assign(rect, placed.rect, { w: Math.min(placed.rect.w, a.w), h: Math.min(placed.rect.h, a.h) });
    mode = placed.mode;
    placed = null;
  }

  const titleEl = h('span.title', {}, title);
  const btn = (name, label, onclick) =>
    h('button', { type: 'button', title: label, 'aria-label': label, onclick, className: `light ${name}` });
  // A window with its own toolbar (handle) is dragged by that, with the buttons laid over its corner.
  const bar = h('header.titlebar', {}, h('div.lights', {},
    btn('close', 'Close', () => win.close()),
    btn('min', 'Minimise', () => win.minimise()),
    btn('max', 'Zoom', () => win.toggleZoom())), !handle && titleEl);
  const el = h('section.window', { tabIndex: -1, 'aria-label': title }, bar, h('div.body', {}, content));
  el.classList.toggle('unified', !!handle);

  function place() {
    const { w, h: ah } = area();
    const r = mode === 'max' ? { x: 0, y: 0, w, h: ah }
      : mode === 'left' ? { x: 0, y: 0, w: w / 2, h: ah }
      : mode === 'right' ? { x: w / 2, y: 0, w: w / 2, h: ah } : rect;
    el.classList.toggle('docked', !!mode);
    Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  }

  let motion = null;
  const slide = (up) => {
    if (calm()) return null;
    const away = { transform: `translate(${innerWidth / 2 - el.offsetLeft - el.offsetWidth / 2}px, ${innerHeight - el.offsetTop - el.offsetHeight / 2}px) scale(.08)`, opacity: 0 };
    const here = { transform: 'none', opacity: 1 };
    return el.animate(up ? [away, here] : [here, away], { duration: 260, easing: 'cubic-bezier(.3, 0, .2, 1)' });
  };

  const win = {
    el, app, pic, title, state, minimised: false,
    geometry: () => ({ rect, mode, z: Number(el.style.zIndex), minimised: win.minimised }),
    place() {
      const { w, h: ah } = area();
      rect.x = Math.max(80 - rect.w, Math.min(rect.x, w - 80));
      rect.y = Math.max(0, Math.min(rect.y, ah - 40));
      place();
    },
    setMode(m) { mode = m; place(); moved(); },
    toggleZoom() { win.setMode(mode ? null : 'max'); },
    setTitle(t) {
      if (t === win.title) return;
      win.title = titleEl.textContent = t;
      el.setAttribute('aria-label', t);
      changed();
    },
    focus() {
      const wasMinimised = win.minimised;
      win.minimised = el.hidden = false;
      motion?.cancel();
      if (wasMinimised) motion = slide(true);
      el.style.zIndex = ++z;
      if (active !== win) {
        active = win;
        wins.forEach((x) => x.paint());
        changed();
      }
      if (!el.contains(document.activeElement)) (el.querySelector('[data-autofocus]') ?? el).focus({ preventScroll: true });
    },
    paint() {
      el.classList.toggle('active', win === active);
    },
    minimise() {
      win.minimised = true;
      motion?.cancel();
      motion = slide(false);
      const hide = () => { if (win.minimised) el.hidden = true; };
      motion ? motion.finished.then(hide, () => {}) : hide();
      win.blur();
    },
    blur() {
      active = null;
      const next = wins.filter((x) => x !== win && !x.minimised).sort((p, r) => r.el.style.zIndex - p.el.style.zIndex)[0];
      if (next) next.focus();
      else wins.forEach((x) => x.paint());
      changed();
    },
    async close() {
      if (canClose && !(await canClose())) return;
      if (!wins.includes(win)) return;
      wins.splice(wins.indexOf(win), 1);
      el.remove();
      onClose?.();
      win.blur();
    },
  };

  el.addEventListener('pointerdown', () => win.focus(), true);
  const grab = handle ?? bar;
  grab.classList.add('grab');
  grab.addEventListener('dblclick', (e) => !e.target.closest('button') && (currentLook().titleClick === 'minimise' ? win.minimise() : currentLook().titleClick !== 'none' && win.toggleZoom()));
  grab.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || small()) return;
    const sx = e.clientX, sy = e.clientY;
    let grabX = sx - el.offsetLeft;
    const grabY = sy - el.offsetTop;
    let snap = null, pulled = false;
    drag(e, (m) => {
      if (!pulled && Math.hypot(m.clientX - sx, m.clientY - sy) < 5) return;
      pulled = true;
      if (mode) {
        // Pull a docked window loose, keeping the pointer over its title bar.
        grabX = (grabX / el.offsetWidth) * rect.w;
        mode = null;
      }
      rect.x = m.clientX - grabX;
      rect.y = m.clientY - grabY;
      win.place();
      const a = area();
      snap = m.clientX < 8 ? 'left' : m.clientX > a.w - 8 ? 'right' : m.clientY < layer.offsetTop ? 'max' : null;
      preview.hidden = !snap;
      preview.className = `snap-preview ${snap}`;
    }, () => {
      preview.hidden = true;
      if (snap) win.setMode(snap);
      moved();
    });
  });

  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const grip = h('div', { className: `grip ${dir}` });
    grip.addEventListener('pointerdown', (e) => {
      const s = { x: e.clientX, y: e.clientY, r: { ...rect } };
      drag(e, (m) => {
        const dx = m.clientX - s.x, dy = Math.max(m.clientY, layer.offsetTop) - s.y;
        if (dir.includes('e')) rect.w = Math.max(280, s.r.w + dx);
        if (dir.includes('s')) rect.h = Math.max(180, s.r.h + dy);
        if (dir.includes('w')) { rect.w = Math.max(280, s.r.w - dx); rect.x = s.r.x + s.r.w - rect.w; }
        if (dir.includes('n')) { rect.h = Math.max(180, s.r.h - dy); rect.y = s.r.y + s.r.h - rect.h; }
        place();
      }, moved);
    });
    el.append(grip);
  }

  wins.push(win);
  layer.append(el);
  win.place();
  win.focus();
  return win;
}

for (const e of ['resize', 'look-changed']) window.addEventListener(e, () => wins.forEach((w) => w.place()));
// Clicking inside an embedded PDF doesn't reach us as a click, only as lost focus.
window.addEventListener('blur', () => setTimeout(() => {
  if (document.activeElement?.tagName !== 'IFRAME') return;
  wins.find((w) => w !== active && w.el.contains(document.activeElement))?.focus();
}));
