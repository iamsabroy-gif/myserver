// Writes, draws and signs on PDFs. pdf.js shows the pages and pdf-lib puts the marks into the file.
import { Doc } from './api.js';
import { h, iconButton, menu, dialog, attempt, toast, confirmBox } from './ui.js';
import { openWindow } from './wm.js';
import { fileDoc, readFile } from './filedoc.js';
import { openHistory } from './history.js';

const HOME = '/vendor/pdf/';
const signature = new Doc('signature', { ink: null }); // {w, h, lines: [[x, y, x, y, …], …]}
const PEN = { Black: '#1d1d1f', Blue: '#1d4ed8', Red: '#d62718', Green: '#1a8a3c' };
const MARKER = { Yellow: '#ffe14a', Green: '#9be86b', Pink: '#ff9ecb', Blue: '#8fd0ff' };
const FONT = 'Helvetica, Arial, sans-serif';
const svg = (tag, attrs, ...children) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...children); return e; };
const path = (l, at = (x, y) => [x, y]) => { let d = ''; for (let i = 0; i < l.length; i += 2) { const [x, y] = at(l[i], l[i + 1]); d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`; } return l.length === 2 ? `${d}l.01 0` : d; };

/** Ask for a signature, drawn with the pointer. */
const drawSignature = () => dialog((done) => {
  const lines = [];
  const pad = svg('svg', { viewBox: '0 0 480 180', class: 'sign-pad', role: 'img', 'aria-label': 'Draw your signature here' });
  const at = (e) => { const r = pad.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 480, ((e.clientY - r.top) / r.height) * 180]; };
  let line = null, el;
  pad.addEventListener('pointerdown', (e) => { e.preventDefault(); pad.setPointerCapture(e.pointerId); lines.push(line = at(e)); el = svg('path', { d: path(line) }); pad.append(el); save.disabled = false; });
  pad.addEventListener('pointermove', (e) => { if (line) { for (const c of e.getCoalescedEvents?.() ?? [e]) line.push(...at(c)); el.setAttribute('d', path(line)); } });
  for (const t of ['pointerup', 'pointercancel']) pad.addEventListener(t, () => { line = null; });
  const save = h('button.primary', { type: 'button', disabled: true, onclick: () => {
    const xs = lines.flatMap((l) => l.filter((_, i) => i % 2 === 0)), ys = lines.flatMap((l) => l.filter((_, i) => i % 2)), x = Math.min(...xs) - 3, y = Math.min(...ys) - 3;
    done({ w: Math.max(...xs) - x + 3, h: Math.max(...ys) - y + 3, lines: lines.map((l) => l.map((v, i) => Math.round((v - (i % 2 ? y : x)) * 10) / 10)) });
  } }, 'Save signature');
  return h('div.form', {}, h('h2', {}, 'Your signature'), h('p', {}, 'Draw it with a finger, a pen or the mouse. It’s kept on your server for next time.'), pad,
    h('div.actions', {}, h('button.left', { type: 'button', onclick: () => { lines.length = 0; pad.replaceChildren(); save.disabled = true; } }, 'Clear'), h('button', { type: 'button', onclick: () => done() }, 'Cancel'), save));
});

export async function openMarkup(item) {
  const file = await readFile(item);
  if (!file) return;
  const note = toast('Opening…', { stay: true });
  const pdfjs = await attempt(() => import(`${HOME}pdf.min.mjs`));
  if (!pdfjs) return note.remove();
  pdfjs.GlobalWorkerOptions.workerSrc = `${HOME}pdf.worker.min.mjs`;
  const loading = pdfjs.getDocument({ data: file.bytes.slice(0), cMapUrl: `${HOME}cmaps/`, cMapPacked: true, standardFontDataUrl: `${HOME}standard_fonts/`, wasmUrl: HOME, useWasm: false });
  const pdf = await loading.promise.catch((e) => { toast(e.name === 'PasswordException' ? 'This PDF is protected with a password, so it can’t be marked up here' : 'This PDF can’t be opened. It may be damaged.', { error: true }); });
  note.remove();
  if (!pdf) return loading.destroy();
  // Changing a file breaks a certificate signature that covers it.
  const sealed = new TextDecoder('latin1').decode(file.bytes).includes('/ByteRange');

  let marks = [], undo = [], redo = []; // marks: {id, page, type: 'pen' | 'marker' | 'text' | 'sign', …}
  let tool = 'move', color = 'Black', shade = 'Yellow', chosen = null, zoom = 1, closed = false;
  const views = []; // {page, port, el, over}
  const doc = fileDoc({ path: item.path, mtime: file.mtime, title: item.name, make: () => build(file.bytes, marks, views), onChange: () => win && title() });
  const change = (next) => { undo.push(marks); redo = []; marks = next; doc.touch(); draw(); };
  const step = (from, to) => { if (!from.length) return; to.push(marks); marks = from.pop(); chosen = null; doc.touch(); draw(); };

  // ---- drawing the marks
  const shape = (m) => {
    if (m.type === 'text') return svg('text', { x: m.x, y: m.y, 'font-size': m.size, 'font-family': FONT, fill: m.color }, ...m.text.split('\n').map((t, i) => { const s = svg('tspan', { x: m.x, y: m.y + m.size * (0.8 + i * 1.25) }); s.textContent = t; return s; }));
    if (m.type === 'sign') return svg('path', { d: m.lines.map((l) => path(l, (x, y) => [m.x + x * m.k, m.y + y * m.k])).join(''), class: 'ink', stroke: m.color, 'stroke-width': 2.4 * m.k });
    return svg('path', { d: path(m.line), class: `ink ${m.type}`, stroke: m.color, 'stroke-width': m.width });
  };
  const bounds = (m) => {
    if (m.type === 'sign') return [m.x, m.y, m.w * m.k, m.h * m.k];
    if (m.type === 'text') { const lines = m.text.split('\n'); return [m.x, m.y, Math.max(10, ...lines.map((t) => widthOf(t, m.size))), lines.length * m.size * 1.25]; }
    const xs = m.line.filter((_, i) => i % 2 === 0), ys = m.line.filter((_, i) => i % 2), p = m.width / 2;
    return [Math.min(...xs) - p, Math.min(...ys) - p, Math.max(...xs) - Math.min(...xs) + m.width, Math.max(...ys) - Math.min(...ys) + m.width];
  };
  const drawPage = (v, only) => {
    const mine = marks.map((m) => (only?.id === m.id ? only : m)).filter((m) => m.page === v.n);
    v.over.replaceChildren(...mine.map((m) => { const g = svg('g', { 'data-id': m.id }); const [x, y, w, ht] = bounds(m); g.append(shape(m)); if (m.type !== 'pen' && m.type !== 'marker') g.prepend(svg('rect', { x, y, width: w, height: ht, fill: 'transparent' })); return g; }));
    const m = mine.find((x) => x.id === chosen);
    if (m) { const [x, y, w, ht] = bounds(m); v.over.append(svg('rect', { x: x - 3, y: y - 3, width: w + 6, height: ht + 6, class: 'chosen' })); if (m.type === 'text' || m.type === 'sign') v.over.append(svg('circle', { cx: x + w + 3, cy: y + ht + 3, r: 6 / zoom + 1, class: 'grip-dot' })); }
  };
  const draw = () => { views.forEach((v) => drawPage(v)); title(); };

  // ---- pages: drawn when they come near, forgotten when they're far away
  const pages = h('div.pdf-pages', { tabIndex: 0, 'data-autofocus': '' });
  const paint = async (v) => {
    const want = zoom * v.fit * Math.min(devicePixelRatio, 3), scale = Math.min(want, Math.sqrt(16e6 / (v.port.width * v.port.height)));
    if (v.scale === scale || closed) return;
    v.scale = scale;
    const canvas = h('canvas', { 'aria-hidden': 'true' }), port = v.page.getViewport({ scale });
    canvas.width = port.width; canvas.height = port.height;
    v.task?.cancel();
    v.task = v.page.render({ canvas, viewport: port });
    try { await v.task.promise; } catch (e) { if (e.name !== 'RenderingCancelledException') { v.scale = 0; console.warn(e); } return; }
    v.el.querySelector('canvas')?.remove();
    if (v.near) v.el.prepend(canvas);
  };
  const seen = new IntersectionObserver((list) => { for (const e of list) { const v = views.find((x) => x.el === e.target); v.near = e.isIntersecting; if (v.near) paint(v); else { v.task?.cancel(); v.scale = 0; v.el.querySelector('canvas')?.remove(); } } }, { root: pages, rootMargin: '800px 0px' });
  const size = () => { for (const v of views) { v.fit = Math.max(0.2, Math.min(1.6, (pages.clientWidth - 40) / v.port.width)); v.el.style.width = `${v.port.width * v.fit * zoom}px`; v.el.style.height = `${v.port.height * v.fit * zoom}px`; if (v.near) paint(v); } };
  const resize = (by) => { const at = (pages.scrollTop + pages.clientHeight / 2) / pages.scrollHeight; zoom = Math.max(0.5, Math.min(4, zoom * by)); size(); pages.scrollTop = at * pages.scrollHeight - pages.clientHeight / 2; draw(); };

  // ---- tools
  const pointer = (v) => {
    const at = (e) => { const r = v.over.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * v.port.width, ((e.clientY - r.top) / r.height) * v.port.height]; };
    const base = () => ({ id: crypto.randomUUID(), page: v.n });
    v.over.addEventListener('pointerdown', (e) => {
      if (e.button || editing) return;
      const p = at(e);
      if (tool === 'pen' || tool === 'marker') {
        e.preventDefault();
        v.over.setPointerCapture(e.pointerId);
        const m = { ...base(), type: tool, line: [...p], color: tool === 'pen' ? PEN[color] : MARKER[shade], width: tool === 'pen' ? 2 : 14 }, el = shape(m);
        v.over.append(el);
        const go = (x) => {
          // With Shift, or a marker that's nearly level, the line is straight.
          if (x.shiftKey) m.line = [...p, ...at(x)];
          else for (const c of x.getCoalescedEvents?.() ?? [x]) m.line.push(...at(c));
          el.setAttribute('d', path(m.line));
        };
        return follow(v.over, go, () => { if (tool === 'marker' && m.line.every((y, i) => i % 2 === 0 || Math.abs(y - p[1]) < 5)) m.line = [...p, m.line.at(-2), p[1]]; change([...marks, m]); });
      }
      if (tool === 'text') { e.preventDefault(); return write(v, { ...base(), type: 'text', x: p[0], y: p[1] - 8, size: 14, color: PEN[color], text: '' }); }
      if (tool === 'sign') { const { ink } = signature.data; const k = Math.min(160 / ink.w, 60 / ink.h); const m = { ...base(), type: 'sign', ...ink, k, x: p[0] - (ink.w * k) / 2, y: p[1] - (ink.h * k) / 2, color: PEN[color] }; chosen = m.id; pick('move'); return change([...marks, m]); }
      const old = marks.find((m) => m.id === chosen && m.page === v.n), grip = e.target.classList.contains('grip-dot');
      const m = grip ? old : marks.find((x) => x.id === e.target.closest('g')?.dataset.id);
      chosen = m?.id ?? null;
      draw();
      if (!m) return;
      e.preventDefault();
      v.over.setPointerCapture(e.pointerId);
      const [x0, y0, w0] = bounds(m);
      let next = m;
      follow(v.over, (x) => {
        const [dx, dy] = [at(x)[0] - p[0], at(x)[1] - p[1]];
        if (next === m && Math.hypot(dx, dy) < 2) return;
        if (grip) { const f = Math.max(0.15, (w0 + dx) / w0); next = m.type === 'sign' ? { ...m, k: Math.max(0.05, m.k * f) } : { ...m, size: Math.max(5, Math.min(120, m.size * f)) }; }
        else next = m.line ? { ...m, line: m.line.map((c, i) => c + (i % 2 ? dy : dx)) } : { ...m, x: x0 + dx, y: y0 + dy };
        drawPage(v, next);
      }, () => { if (next !== m) change(marks.map((x) => (x.id === m.id ? next : x))); });
    });
    v.over.addEventListener('dblclick', (e) => { const m = marks.find((x) => x.id === e.target.closest('g')?.dataset.id); if (m?.type === 'text') write(v, m); });
  };
  const follow = (el, move, end) => { const stop = () => { el.removeEventListener('pointermove', move); el.removeEventListener('lostpointercapture', stop); end(); }; el.addEventListener('pointermove', move); el.addEventListener('lostpointercapture', stop); };
  let editing = null;
  function write(v, m) {
    const s = v.fit * zoom;
    const box = h('textarea.pdf-text', { value: m.text, 'aria-label': 'Text', rows: 1, spellcheck: false });
    const grow = () => { const lines = box.value.split('\n'); box.style.width = `${Math.max(40, ...lines.map((t) => widthOf(t, m.size) + m.size)) * s + 8}px`; box.style.height = `${lines.length * m.size * 1.25 * s + 4}px`; };
    Object.assign(box.style, { left: `${m.x * s}px`, top: `${m.y * s}px`, fontSize: `${m.size * s}px`, color: m.color, fontFamily: FONT });
    editing = box;
    const known = marks.some((x) => x.id === m.id);
    const done = () => {
      if (!editing) return;
      editing = null;
      box.remove();
      const text = box.value.replace(/\s+$/, ''), rest = marks.filter((x) => x.id !== m.id);
      if (text && text !== m.text) { chosen = m.id; pick('move'); change([...rest, { ...m, text }]); } else if (!text && known) change(rest);
    };
    box.addEventListener('input', grow);
    box.addEventListener('blur', done);
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') done(); });
    v.el.append(box);
    grow();
    setTimeout(() => box.focus());
  }

  // ---- the window
  const tools = {};
  const pick = (t) => { tool = t; if (t !== 'move') chosen = null; pages.dataset.tool = t; for (const [k, b] of Object.entries(tools)) b.setAttribute('aria-pressed', k === t); swatch.style.background = t === 'marker' ? MARKER[shade] : PEN[color]; views.forEach((v) => drawPage(v)); };
  const button = (id, label, text) => (tools[id] = h('button', { type: 'button', onclick: () => pick(id) }, text ?? label));
  const swatch = h('i.swatch', {});
  const ask = (b, items) => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 4, items, b); };
  const colour = h('button', { type: 'button', 'aria-label': 'Colour', title: 'Colour', onclick: () => ask(colour, Object.keys(tool === 'marker' ? MARKER : PEN).map((n) => ({ label: `${n === (tool === 'marker' ? shade : color) ? '✓ ' : ''}${n}`, run: () => {
    if (tool === 'marker') shade = n;
    else { color = n; const m = marks.find((x) => x.id === chosen); if (m && m.type !== 'marker') change(marks.map((x) => (x === m ? { ...m, color: PEN[n] } : x))); }
    pick(tool);
  } }))) }, swatch);
  const newSign = async () => { const ink = await drawSignature(); if (ink && (await attempt(async () => { await signature.update((d) => { d.ink = ink; }); return true; }))) { pick('sign'); toast('Click where your signature should go'); } };
  const sign = h('button', { type: 'button', 'aria-haspopup': 'menu', onclick: async () => {
    if (!signature.data.ink) await attempt(() => signature.refresh());
    if (!signature.data.ink) return newSign();
    ask(sign, [{ label: 'Place my signature', run: () => { pick('sign'); toast('Click where your signature should go'); } }, { label: 'Draw a new one…', run: newSign }, { label: 'Forget my signature', danger: true, run: () => attempt(() => signature.update((d) => { d.ink = null; })) }]);
  } }, 'Sign');
  tools.sign = sign;
  const remove = iconButton('trash', 'Delete the chosen mark', () => { const id = chosen; chosen = null; change(marks.filter((m) => m.id !== id)); });
  const back = iconButton('undo', 'Undo', () => step(undo, redo)), again = iconButton('redo', 'Redo', () => step(redo, undo));
  const status = h('span.grow', {});
  const save = async () => { editing?.blur(); if (sealed && !doc.told) { if (!(await confirmBox({ title: 'Change a signed document?', text: 'This PDF has a digital certificate signature. Marking it up makes that signature invalid.', buttons: [{ label: 'Save anyway', value: true, danger: true }] }))) return false; doc.told = true; } return doc.save(); };
  const saveBtn = h('button.primary', { type: 'button', onclick: save }, 'Save');
  const past = iconButton('backup', 'Earlier versions', async () => { if (doc.dirty && !(await save())) return; if (await openHistory({ path: doc.path, name: doc.name() })) { await win.close(); openMarkup(item); } });
  const title = () => { win?.setTitle(`${doc.dirty ? '• ' : ''}${doc.name()}`); status.textContent = doc.saving ? 'Saving…' : doc.dirty ? 'Not saved' : ''; saveBtn.disabled = doc.saving || !doc.dirty; remove.disabled = !marks.some((m) => m.id === chosen); back.disabled = !undo.length; again.disabled = !redo.length; };
  const content = h('div.column', {}, h('div.toolbar.pdf-tools', {}, button('move', 'Move'), button('pen', 'Pen'), button('marker', 'Highlighter'), button('text', 'Text'), sign, colour, remove, back, again, iconButton('min', 'Smaller', () => resize(1 / 1.25)), iconButton('plus', 'Larger', () => resize(1.25)), status, past, saveBtn), pages);
  content.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 's') save();
    else if (mod && k === 'z') e.shiftKey ? step(redo, undo) : step(undo, redo);
    else if ((k === 'delete' || k === 'backspace') && !remove.disabled) remove.click();
    else if (k === 'escape') { chosen = null; pick('move'); } else return;
    e.preventDefault();
  });
  for (let n = 0; n < pdf.numPages; n++) {
    const page = await pdf.getPage(n + 1), port = page.getViewport({ scale: 1 });
    const over = svg('svg', { viewBox: `0 0 ${port.width} ${port.height}`, class: 'pdf-over' });
    const v = { n, page, port, over, fit: 1, el: h('div.pdf-page', { role: 'img', 'aria-label': `Page ${n + 1}` }, over) };
    views.push(v);
    pointer(v);
  }
  pages.append(...views.map((v) => v.el));
  const sized = new ResizeObserver(size);
  const win = openWindow({ state: () => null, title: item.name, app: 'viewer', pic: 'pdf', width: 860, height: 780, content, canClose: () => { editing?.blur(); return doc.canClose(save); }, onClose: () => { closed = true; seen.disconnect(); sized.disconnect(); doc.closed(); loading.destroy(); } });
  size();
  sized.observe(pages);
  views.forEach((v) => seen.observe(v.el));
  pick('move');
  draw();
}

const ruler = document.createElement('canvas').getContext('2d');
const widthOf = (text, size) => { ruler.font = `${size * 10}px ${FONT}`; return ruler.measureText(text).width / 10; };

/** The original file with the marks added. The page contents that were there aren't touched. */
async function build(bytes, marks, views) {
  const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle, BlendMode } = await import(`${HOME}pdf-lib.mjs`);
  let out;
  try { out = await PDFDocument.load(bytes, { updateMetadata: false }); } catch (e) { throw new Error(/encrypted/i.test(e.message) ? 'this PDF is protected, so it can’t be changed' : 'this PDF can’t be changed'); }
  const font = marks.some((m) => m.type === 'text') && (await out.embedFont(StandardFonts.Helvetica));
  const colour = (c) => rgb(...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255));
  for (const m of marks) {
    const page = out.getPage(m.page), { port } = views[m.page];
    // Pages can be turned or cut off at the edges, and pdf.js knows where a point on the screen really is.
    const real = (x, y) => port.convertToPdfPoint(x, y), turn = degrees(port.rotation);
    const line = (l, width, more) => page.drawSvgPath(path(l, (x, y) => { const [a, b] = real(x, y); return [a, -b]; }), { x: 0, y: 0, borderColor: colour(m.color), borderWidth: width, borderLineCap: LineCapStyle.Round, ...more });
    if (m.type === 'pen') line(m.line, m.width);
    else if (m.type === 'marker') line(m.line, m.width, { blendMode: BlendMode.Multiply, borderLineCap: LineCapStyle.Butt });
    else if (m.type === 'sign') m.lines.forEach((l) => line(l.map((v, i) => (i % 2 ? m.y : m.x) + v * m.k), 2.4 * m.k));
    else {
      let plain = true;
      try { font.encodeText(m.text.replace(/\n/g, '')); } catch { plain = false; }
      const lines = m.text.split('\n');
      if (plain) lines.forEach((t, i) => { const [x, y] = real(m.x, m.y + m.size * (0.8 + i * 1.25)); if (t) page.drawText(t, { x, y, size: m.size, font, color: colour(m.color), rotate: turn }); });
      else {
        // The fonts every PDF reader has know only Latin letters. Other scripts go in as a sharp picture.
        const k = 6, w = Math.max(...lines.map((t) => widthOf(t, m.size))) + m.size * 0.4, ht = lines.length * m.size * 1.25 + m.size * 0.3, c = document.createElement('canvas');
        c.width = Math.ceil(w * k); c.height = Math.ceil(ht * k);
        const g = c.getContext('2d');
        g.scale(k, k); g.fillStyle = m.color; g.font = `${m.size}px ${FONT}`;
        lines.forEach((t, i) => g.fillText(t, 0, m.size * (0.8 + i * 1.25)));
        const img = await out.embedPng(await new Promise((r) => c.toBlob(async (b) => r(await b.arrayBuffer()))));
        const [x, y] = real(m.x, m.y + ht);
        page.drawImage(img, { x, y, width: w, height: ht, rotate: turn });
      }
    }
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
}
