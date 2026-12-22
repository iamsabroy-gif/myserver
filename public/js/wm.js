// Window manager: dragging, resizing, snapping, stacking and the taskbar list.
import { h, icon, picture } from './ui.js';

const layer = document.getElementById('windows');
const wins = [];
let z = 1;
let active = null;
export const taskList = h('div.tasks', {});

const small = () => matchMedia('(max-width: 700px)').matches;
const area = () => ({ w: layer.clientWidth, h: layer.clientHeight });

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

export function openWindow({ title, pic, content, width = 760, height = 500, canClose, onClose }) {
  const a = area();
  const n = wins.length % 6;
  const rect = {
    w: Math.min(width, a.w - 24), h: Math.min(height, a.h - 24),
  };
  rect.x = Math.max(0, Math.min((a.w - rect.w) / 2 + n * 28 - 60, a.w - rect.w));
  rect.y = Math.max(0, Math.min((a.h - rect.h) / 2 + n * 28 - 60, a.h - rect.h));
  let mode = null; // null | 'max' | 'left' | 'right'

  const titleEl = h('span.title', {}, title);
  const btn = (name, label, onclick) =>
    h('button.win-btn', { type: 'button', title: label, 'aria-label': label, onclick, className: `win-btn ${name}` }, icon(name));
  const bar = h('header.titlebar', {}, picture(pic), titleEl,
    btn('min', 'Minimise', () => win.minimise()),
    btn('max', 'Maximise', () => win.setMode(mode ? null : 'max')),
    btn('close', 'Close', () => win.close()));
  const el = h('section.window', { tabIndex: -1, 'aria-label': title }, bar, h('div.body', {}, content));
  const task = h('button.task', { type: 'button', title, onclick: () => (win === active ? win.minimise() : win.focus()) },
    picture(pic), h('span', {}, title));

  function place() {
    const { w, h: ah } = area();
    const r = mode === 'max' ? { x: 0, y: 0, w, h: ah }
      : mode === 'left' ? { x: 0, y: 0, w: w / 2, h: ah }
      : mode === 'right' ? { x: w / 2, y: 0, w: w / 2, h: ah } : rect;
    el.classList.toggle('docked', !!mode);
    Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  }

  const win = {
    el,
    place() {
      const { w, h: ah } = area();
      rect.x = Math.max(80 - rect.w, Math.min(rect.x, w - 80));
      rect.y = Math.max(0, Math.min(rect.y, ah - 40));
      place();
    },
    setMode(m) { mode = m; place(); },
    setTitle(t) {
      titleEl.textContent = t;
      task.lastChild.textContent = t;
      task.title = t;
      el.setAttribute('aria-label', t);
    },
    focus() {
      el.hidden = false;
      el.style.zIndex = ++z;
      if (active !== win) {
        active = win;
        wins.forEach((x) => x.paint());
      }
      if (!el.contains(document.activeElement)) (el.querySelector('[data-autofocus]') ?? el).focus({ preventScroll: true });
    },
    paint() {
      el.classList.toggle('active', win === active);
      task.classList.toggle('active', win === active);
      task.setAttribute('aria-pressed', win === active);
    },
    minimise() { el.hidden = true; win.blur(); },
    blur() {
      active = null;
      const next = wins.filter((x) => x !== win && !x.el.hidden).sort((p, r) => r.el.style.zIndex - p.el.style.zIndex)[0];
      if (next) next.focus();
      else wins.forEach((x) => x.paint());
    },
    async close() {
      if (canClose && !(await canClose())) return;
      if (!wins.includes(win)) return;
      wins.splice(wins.indexOf(win), 1);
      el.remove();
      task.remove();
      onClose?.();
      win.blur();
    },
  };

  el.addEventListener('pointerdown', () => win.focus(), true);
  bar.addEventListener('dblclick', (e) => !e.target.closest('button') && win.setMode(mode ? null : 'max'));
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || small()) return;
    const sx = e.clientX, sy = e.clientY;
    let grabX = sx - el.offsetLeft;
    const grabY = sy - el.offsetTop;
    let snap = null, moved = false;
    drag(e, (m) => {
      if (!moved && Math.hypot(m.clientX - sx, m.clientY - sy) < 5) return;
      moved = true;
      if (mode) {
        // Pull a docked window loose, keeping the pointer over its title bar.
        grabX = (grabX / el.offsetWidth) * rect.w;
        mode = null;
      }
      rect.x = m.clientX - grabX;
      rect.y = m.clientY - grabY;
      win.place();
      const a = area();
      snap = m.clientX < 8 ? 'left' : m.clientX > a.w - 8 ? 'right' : m.clientY < 4 ? 'max' : null;
      preview.hidden = !snap;
      preview.className = `snap-preview ${snap}`;
    }, () => {
      preview.hidden = true;
      if (snap) win.setMode(snap);
    });
  });

  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const grip = h('div', { className: `grip ${dir}` });
    grip.addEventListener('pointerdown', (e) => {
      const s = { x: e.clientX, y: e.clientY, r: { ...rect } };
      drag(e, (m) => {
        const dx = m.clientX - s.x, dy = Math.max(m.clientY, 0) - s.y;
        if (dir.includes('e')) rect.w = Math.max(280, s.r.w + dx);
        if (dir.includes('s')) rect.h = Math.max(180, s.r.h + dy);
        if (dir.includes('w')) { rect.w = Math.max(280, s.r.w - dx); rect.x = s.r.x + s.r.w - rect.w; }
        if (dir.includes('n')) { rect.h = Math.max(180, s.r.h - dy); rect.y = s.r.y + s.r.h - rect.h; }
        place();
      });
    });
    el.append(grip);
  }

  wins.push(win);
  layer.append(el);
  taskList.append(task);
  win.place();
  win.focus();
  return win;
}

window.addEventListener('resize', () => wins.forEach((w) => w.place()));
// Clicking inside an embedded PDF doesn't reach us as a click, only as lost focus.
window.addEventListener('blur', () => setTimeout(() => {
  if (document.activeElement?.tagName !== 'IFRAME') return;
  wins.find((w) => w !== active && w.el.contains(document.activeElement))?.focus();
}));
