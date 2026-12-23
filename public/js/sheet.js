// Spreadsheet. Only the cells you can see are on the page, so big files stay quick.
import { h, menu, attempt, toast, confirmBox, promptBox, iconButton } from './ui.js';
import { openWindow } from './wm.js';
import { currentLook } from './wallpaper.js';
import { dateText } from './dates.js';
import { fileDoc, readFile } from './filedoc.js';
import { openHistory } from './history.js';
import { join, dirname } from './api.js';
import { engine, Err, typed, colName, moved, shifted, renamed, fromSerial, tidy, FUNCTIONS, MAX_ROWS, MAX_COLS } from './formula.js';
import { readXlsx, writeXlsx, readCsv, writeCsv, cellOf, readRows } from './sheetfile.js';

const ROW = 24, WIDE = 92, HEAD = 46;
const FORMATS = [['', 'Automatic'], ['number', '1,234.50'], ['currency', 'Money'], ['percent', 'Percent'], ['date', 'Date'], ['text', 'Text']];

/** How a value looks in its cell. */
function display(v, s) {
  if (v === null) return '';
  if (v instanceof Err) return v.code;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v !== 'number') return v;
  const fixed = (n, d) => n.toLocaleString(currentLook().locale || undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  switch (s?.n) {
    case 'number': return fixed(v, s.d ?? 2);
    case 'currency': return `${v < 0 ? '-' : ''}${s.cur ?? '$'}${fixed(Math.abs(v), s.d ?? 2)}`;
    case 'percent': return `${fixed(v * 100, s.d ?? 0)}%`;
    case 'date': return v >= 0 && v < 2958466 ? dateText(new Date(fromSerial(v).toISOString().slice(0, 19)), { dateStyle: 'medium' }) : String(v);
    case 'datetime': return v >= 0 && v < 2958466 ? dateText(new Date(fromSerial(v).toISOString().slice(0, 19)), { dateStyle: 'medium', timeStyle: 'short' }) : String(v);
    case 'time': return dateText(new Date(fromSerial(v % 1).toISOString().slice(0, 19)), { timeStyle: 'short' });
    default: { const t = tidy(v), a = Math.abs(t); return a && (a >= 1e15 || a < 1e-6) ? t.toExponential(5) : String(Number(t.toPrecision(11))); }
  }
}
/** What you edit: the formula, or the value as you'd type it. */
function editable(c) {
  if (!c) return '';
  if (c.f !== undefined) return `=${c.f}`;
  if (c.v === undefined || c.v === null) return '';
  if (c.v instanceof Err) return c.v.code;
  if (typeof c.v === 'number') { if (c.s?.n === 'date') return fromSerial(c.v).toISOString().slice(0, 10); if (c.s?.n === 'percent') return `${tidy(c.v * 100)}%`; return c.raw && c.s?.n === undefined ? c.raw : String(c.v); }
  return typeof c.v === 'boolean' ? String(c.v).toUpperCase() : c.v;
}

/** item is missing for a new one */
export async function openSheet(item) {
  let book = { sheets: [{ name: 'Sheet1', cells: new Map(), widths: {} }], ours: true }, mtime;
  if (item) {
    const file = await readFile(item);
    if (!file) return;
    mtime = file.mtime;
    book = await attempt(() => (/\.xlsx$/i.test(item.name) ? readXlsx(file.bytes) : readCsv(file.bytes, item.name)));
    if (!book) return;
  }
  const { sheets } = book;
  let calc = engine(sheets);
  let now = 0; // which sheet
  let cur = { r: 0, c: 0 }, end = { r: 0, c: 0 }; // the chosen cells reach from one to the other
  let undo = [], redo = [];
  let editing = null; // {bar: typed in the bar above rather than in the cell}
  const sheet = () => sheets[now];
  const at = (r, c) => sheet().cells.get(`${r},${c}`);
  const width = (c) => sheet().widths[c] ?? WIDE;
  const box = () => ({ r0: Math.min(cur.r, end.r), r1: Math.max(cur.r, end.r), c0: Math.min(cur.c, end.c), c1: Math.max(cur.c, end.c) });
  /** The chosen cells, but not a million empty ones. */
  const used = () => { const b = box(), [rows, cols] = calc.extent(now); return { ...b, r1: Math.max(b.r0, Math.min(b.r1, rows - 1)), c1: Math.max(b.c0, Math.min(b.c1, cols - 1)) }; };

  // ---- saving
  const isCsv = () => /\.(csv|tsv)$/i.test(doc.path ?? '');
  const doc = fileDoc({
    path: item?.path, mtime, title: 'Untitled.xlsx', onChange: () => win && title(),
    make: async (path) => (/\.(csv|tsv)$/i.test(path)
      ? writeCsv(sheets[0], calc.extent(0), (r, c) => { const x = sheets[0].cells.get(`${r},${c}`); return !x ? '' : x.raw ?? (x.f !== undefined ? (book.csv ? `=${x.f}` : String(display(calc.value(0, r, c)))) : editable(x)); }, book.csv ?? (/\.tsv$/i.test(path) ? { sep: '\t' } : {}))
      : writeXlsx(sheets, calc.value)),
  });
  async function save() {
    commit();
    let as;
    if (isCsv() && (sheets.length > 1 || [...sheets[0].cells.values()].some((c) => c.s && (c.s.b || c.s.i || c.s.al)))) {
      const what = await confirmBox({ title: 'Save as an Excel file?', text: 'A .csv file holds one sheet and only plain text, so bold, alignment and other sheets would be lost.', buttons: [{ label: 'Keep .csv', value: 'csv' }, { label: 'Save as .xlsx', value: 'xlsx' }] });
      if (!what) return false;
      if (what === 'xlsx') as = doc.path.replace(/\.\w+$/, '.xlsx');
    } else if (!isCsv() && doc.path && !book.ours) {
      const what = await confirmBox({ title: 'Save over the original?', text: 'This file was made in another program. Charts, colours, comments and other things not shown here would be lost. A copy leaves the original as it is.', buttons: [{ label: 'Replace original', value: 'over', danger: true }, { label: 'Save a copy', value: 'copy' }] });
      if (!what) return false;
      if (what === 'copy') as = join(dirname(doc.path), doc.name().replace(/(\.\w+)$/, ' copy$1'));
    }
    const ok = await doc.save(as);
    if (ok) { book.ours = true; if (as) { if (/xlsx$/.test(as)) book.csv = null; toast(`Saved as “${doc.name()}”`); } }
    return ok;
  }

  // ---- changing cells. Each step remembers what was there, for undo.
  const snapshot = (keys) => ({ sheet: now, cells: keys.map((k) => [k, sheet().cells.get(k)]) });
  function put(changes) { // [["r,c", cell or undefined], …]
    undo.push(snapshot(changes.map(([k]) => k)));
    if (undo.length > 200) undo.shift();
    redo = [];
    apply(changes);
  }
  function apply(changes) {
    for (const [k, c] of changes) c && Object.keys(c).length ? sheet().cells.set(k, c) : sheet().cells.delete(k);
    calc.reset();
    doc.touch();
    draw();
  }
  /** For bigger changes, such as putting in a row: the whole workbook as it was. */
  const whole = () => ({ now, all: sheets.map((s) => ({ name: s.name, cells: new Map(s.cells), widths: { ...s.widths } })) });
  function rebuild(change) {
    undo.push(whole());
    redo = [];
    change();
    afresh();
    doc.touch();
  }
  function afresh() { calc = engine(sheets); now = Math.min(now, sheets.length - 1); draw(); }
  function step(from, to) {
    const s = from.pop();
    if (!s) return;
    if (s.all) { to.push(whole()); sheets.splice(0, sheets.length, ...s.all); now = s.now; afresh(); doc.touch(); return; }
    now = s.sheet;
    to.push(snapshot(s.cells.map(([k]) => k)));
    apply(s.cells);
  }
  const each = (fn, area = box()) => { const out = []; for (let r = area.r0; r <= area.r1; r++) for (let c = area.c0; c <= area.c1; c++) out.push(fn(r, c)); return out; };
  const few = () => { const b = box(); return (b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1) <= 50_000 ? b : used(); };
  function style(change) { put(each((r, c) => { const x = at(r, c), s = { ...x?.s, ...change }; for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k]; const next = { ...x, s }; if (!Object.keys(s).length) delete next.s; delete next.raw; return [`${r},${c}`, next]; }, few())); }
  function enter(r, c, text) {
    const old = at(r, c), s = old?.s;
    if (editable(old) === text) return;
    if (text === '') return put([[`${r},${c}`, s && { s }]]);
    const x = s?.n === 'text' ? { v: text } : cellOf(text);
    const look = { ...x.s, ...s };
    // A date typed into a cell set to show, say, percent should still look like a date.
    if (x.s?.n && !s?.n) Object.assign(look, x.s);
    put([[`${r},${c}`, { ...x, ...(Object.keys(look).length && { s: look }) }]]);
  }

  // ---- drawing
  const body = h('div.cells', {}), inner = h('div.sheet-inner', {}, body);
  const cols = h('div.col-heads', {}), rows = h('div.row-heads', {});
  const field = h('input.cell-edit', { hidden: true, autocomplete: 'off', spellcheck: false, 'aria-label': 'Cell' });
  const area = h('div.sheet-pick', {}), here = h('div.sheet-here', {});
  const scroll = h('div.sheet-scroll', { tabIndex: 0, role: 'application', 'aria-label': 'Cells', 'data-autofocus': '' }, inner);
  body.append(area, here);
  inner.append(field);
  const name = h('output.cell-name', {});
  const bar = h('input.cell-bar', { autocomplete: 'off', spellcheck: false, 'aria-label': 'Contents of the cell', placeholder: 'Type a value, or a formula such as =SUM(A1:A5)' });
  const status = h('span.grow', {}), sum = h('span.sheet-sum', {});
  const tabs = h('div.sheet-tabs', { role: 'tablist' });
  const lefts = () => { const [, n] = calc.extent(now); const count = Math.min(MAX_COLS, Math.max(n + 5, end.c + 5, cur.c + 5, 26)); const out = [0]; for (let c = 0; c < count; c++) out.push(out[c] + width(c)); return out; };
  const height = () => Math.min(MAX_ROWS, Math.max(calc.extent(now)[0] + 50, cur.r + 50, end.r === MAX_ROWS - 1 ? 0 : end.r + 50, 100));
  let x = [0];
  const colAt = (px) => { let c = 0; while (c < x.length - 2 && x[c + 1] <= px) c++; return c; };
  const pos = (el, l, t, w, hh) => Object.assign(el.style, { left: `${l}px`, top: `${t}px`, width: `${w}px`, height: `${hh}px` });
  let queued = false;
  function draw() { if (!queued) { queued = true; requestAnimationFrame(paint); } }
  function paint() {
    queued = false;
    x = lefts();
    const count = height();
    inner.style.width = `${HEAD + x.at(-1)}px`;
    inner.style.height = `${ROW + count * ROW}px`;
    const { scrollTop: top, scrollLeft: left, clientHeight: hh, clientWidth: ww } = scroll;
    const r0 = Math.floor(top / ROW), r1 = Math.min(count - 1, r0 + Math.ceil(hh / ROW)), c0 = colAt(left), c1 = colAt(left + ww);
    const b = box(), out = [];
    for (let c = c0; c <= c1; c++) { const line = h('i.col-line', {}); pos(line, x[c + 1] - 1, r0 * ROW, 1, (r1 - r0 + 1) * ROW); out.push(line); }
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const cell = at(r, c);
      if (!cell) continue;
      const v = calc.value(now, r, c), text = String(display(v, cell.s));
      const al = cell.s?.al ?? (v instanceof Err || typeof v === 'boolean' ? 'center' : typeof v === 'number' ? 'right' : 'left');
      const el = h('div', { className: `cell ${al}${cell.s?.b ? ' b' : ''}${cell.s?.i ? ' i' : ''}${v instanceof Err ? ' bad' : ''}` }, text);
      let w = width(c);
      // Long text runs on over empty cells, but a number that doesn't fit would mislead.
      if (typeof v === 'string' && al === 'left') for (let k = c + 1; k <= c1 && text.length * 7 > w && !at(r, k); k++) w += width(k);
      else if (typeof v === 'number' && text.length * 7 > w - 12) el.textContent = cell.s?.n ? '####' : String(Number(v.toPrecision(Math.max(1, Math.floor(w / 9) - 3))));
      pos(el, x[c], r * ROW, w, ROW);
      out.push(el);
    }
    body.replaceChildren(...out, area, here);
    pos(area, x[b.c0], b.r0 * ROW, (x[b.c1 + 1] ?? x.at(-1)) - x[b.c0], (Math.min(b.r1, count - 1) - b.r0 + 1) * ROW);
    area.hidden = b.r0 === b.r1 && b.c0 === b.c1;
    pos(here, x[cur.c], cur.r * ROW, width(cur.c), ROW);
    if (editing && !editing.bar) pos(field, HEAD + x[cur.c], ROW + cur.r * ROW, Math.max(width(cur.c), Math.min(field.value.length * 8 + 24, 420)), ROW);
    const heads = [];
    for (let c = c0; c <= c1; c++) { const e = h('div', { className: c >= b.c0 && c <= b.c1 ? 'on' : '', 'data-c': c }, colName(c), h('i', { 'data-grip': c })); pos(e, x[c], 0, width(c), ROW); heads.push(e); }
    cols.replaceChildren(...heads);
    cols.style.width = `${x.at(-1)}px`;
    const sides = [];
    for (let r = r0; r <= r1; r++) { const e = h('div', { className: r >= b.r0 && r <= b.r1 ? 'on' : '', 'data-r': r }, String(r + 1)); pos(e, 0, r * ROW, HEAD, ROW); sides.push(e); }
    rows.replaceChildren(...sides);
    name.textContent = `${colName(b.c0)}${b.r0 + 1}${area.hidden ? '' : `:${colName(b.c1)}${b.r1 + 1}`}`;
    if (!editing) bar.value = editable(at(cur.r, cur.c));
    const cell = at(cur.r, cur.c);
    bold.setAttribute('aria-pressed', !!cell?.s?.b);
    italic.setAttribute('aria-pressed', !!cell?.s?.i);
    format.value = FORMATS.some(([v]) => v === cell?.s?.n) ? cell.s.n : '';
    const nums = area.hidden ? [] : each((r, c) => calc.value(now, r, c), used()).filter((v) => typeof v === 'number');
    sum.textContent = nums.length > 1 ? `Sum ${display(nums.reduce((a, n) => a + n, 0))}   Average ${display(nums.reduce((a, n) => a + n, 0) / nums.length)}   Count ${nums.length}` : '';
    tabs.replaceChildren(...sheets.map((s, i) => h('button', { type: 'button', role: 'tab', 'aria-selected': i === now, onclick: () => { commit(); go(i); }, oncontextmenu: (e) => { e.preventDefault(); commit(); go(i); sheetMenu(e.clientX, e.clientY); }, ondblclick: rename }, s.name)), iconButton('plus', 'New sheet', add));
    title();
  }
  function go(i) { if (i !== now) { now = i; cur = { r: 0, c: 0 }; end = cur; scroll.scrollTo(0, 0); } draw(); scroll.focus({ preventScroll: true }); }
  function title() {
    win?.setTitle(`${doc.dirty ? '• ' : ''}${doc.name()}`);
    saveBtn.disabled = doc.saving || (!doc.dirty && !!doc.path);
    past.hidden = !doc.path;
    status.textContent = doc.saving ? 'Saving…' : doc.dirty ? 'Not saved' : doc.path ? `Saved in ${dirname(doc.path) || 'Home'}` : 'New spreadsheet';
  }
  function reveal(r, c) {
    x = lefts();
    const l = x[c], t = r * ROW, w = width(c);
    // The headings cover the first row and column of what's showing.
    if (l < scroll.scrollLeft) scroll.scrollLeft = l;
    else if (l + w > scroll.scrollLeft + scroll.clientWidth - HEAD) scroll.scrollLeft = l + w - scroll.clientWidth + HEAD;
    if (t < scroll.scrollTop) scroll.scrollTop = t;
    else if (t + ROW > scroll.scrollTop + scroll.clientHeight - ROW) scroll.scrollTop = t + 2 * ROW - scroll.clientHeight;
  }
  function choose(r, c, extend) {
    r = Math.max(0, Math.min(r, MAX_ROWS - 1)); c = Math.max(0, Math.min(c, MAX_COLS - 1));
    end = { r, c };
    if (!extend) cur = end;
    const count = ROW + height() * ROW;
    if (parseFloat(inner.style.height) < count) inner.style.height = `${count}px`;
    inner.style.width = `${HEAD + lefts().at(-1)}px`;
    reveal(r, c);
    draw();
  }

  // ---- typing
  function edit(text, inBar) {
    editing = { bar: !!inBar };
    if (inBar) return;
    reveal(cur.r, cur.c);
    field.value = text;
    field.hidden = false;
    paint();
    field.focus();
    field.setSelectionRange(text.length, text.length);
  }
  function commit() {
    if (!editing) return;
    const text = editing.bar ? bar.value : field.value;
    editing = null;
    field.hidden = true;
    enter(cur.r, cur.c, text);
    draw();
  }
  function cancel() { editing = null; field.hidden = true; draw(); scroll.focus({ preventScroll: true }); }
  const inField = (e) => {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); return save(); }
    if (e.key === 'Escape') { e.preventDefault(); return cancel(); }
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Tab')) return;
    e.preventDefault();
    commit();
    scroll.focus({ preventScroll: true });
    e.key === 'Tab' ? choose(cur.r, cur.c + (e.shiftKey ? -1 : 1)) : choose(cur.r + (e.shiftKey ? -1 : 1), cur.c);
  };
  field.addEventListener('keydown', inField);
  bar.addEventListener('keydown', inField);
  field.addEventListener('input', () => { bar.value = field.value; draw(); });
  bar.addEventListener('focus', () => edit('', true));
  for (const el of [field, bar]) el.addEventListener('blur', () => setTimeout(() => { if (editing && document.activeElement !== field && document.activeElement !== bar) commit(); }));

  const jump = (dr, dc) => { // to the edge of the filled cells, as Ctrl with an arrow does everywhere
    let { r, c } = end;
    const full = (a, b) => { const v = calc.value(now, a, b); return v !== null && v !== ''; }, [rn, cn] = calc.extent(now);
    const ok = () => r + dr >= 0 && c + dc >= 0 && r + dr < Math.max(rn, 1) && c + dc < Math.max(cn, 1);
    const start = ok() && full(r, c) && full(r + dr, c + dc);
    do { if (!ok()) break; r += dr; c += dc; } while (start ? ok() && full(r + dr, c + dc) : !full(r, c));
    return [r, c];
  };
  const clear = () => { const b = used(); put([...sheet().cells].filter(([k, c]) => { const [r, col] = k.split(',').map(Number); return r >= b.r0 && r <= b.r1 && col >= b.c0 && col <= b.c1 && (c.f !== undefined || c.v !== undefined); }).map(([k, c]) => [k, c.s && { s: c.s }])); };
  scroll.addEventListener('keydown', (e) => {
    if (e.target !== scroll) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    const arrow = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k];
    const page = Math.max(1, Math.floor(scroll.clientHeight / ROW) - 2);
    if (e.altKey && mod) return;
    if (arrow) mod ? choose(...jump(...arrow), e.shiftKey) : choose(end.r * e.shiftKey + cur.r * !e.shiftKey + arrow[0], end.c * e.shiftKey + cur.c * !e.shiftKey + arrow[1], e.shiftKey);
    else if (mod && k.toLowerCase() === 's') save();
    else if (mod && k.toLowerCase() === 'z') e.shiftKey ? step(redo, undo) : step(undo, redo);
    else if (mod && k.toLowerCase() === 'y') step(redo, undo);
    else if (mod && k.toLowerCase() === 'b') bold.click();
    else if (mod && k.toLowerCase() === 'i') italic.click();
    else if (mod && k.toLowerCase() === 'a') { const [r, c] = calc.extent(now); cur = { r: 0, c: 0 }; end = { r: Math.max(0, r - 1), c: Math.max(0, c - 1) }; draw(); }
    else if (mod && k.toLowerCase() === 'd') fill();
    else if (mod && k === 'Home') choose(0, 0, e.shiftKey);
    else if (mod && k === 'End') { const [r, c] = calc.extent(now); choose(r - 1, c - 1, e.shiftKey); }
    else if (mod) return;
    else if (k === 'Enter' || k === 'F2') k === 'F2' || !e.shiftKey ? edit(editable(at(cur.r, cur.c))) : choose(cur.r - 1, cur.c);
    else if (k === 'Tab') choose(cur.r, cur.c + (e.shiftKey ? -1 : 1));
    else if (k === 'Home') choose(end.r, 0, e.shiftKey);
    else if (k === 'PageDown') choose(end.r + page, end.c, e.shiftKey);
    else if (k === 'PageUp') choose(end.r - page, end.c, e.shiftKey);
    else if (k === 'Delete' || k === 'Backspace') clear();
    else if ([...k].length === 1) edit(k);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  /** Copy the first of the chosen rows down over the rest. */
  function fill() {
    const b = few();
    put(each((r, c) => { const from = at(b.r0, c); return [`${r},${c}`, r === b.r0 ? from : from && { ...from, ...(from.f !== undefined && { f: moved(from.f, r - b.r0, 0) }) }]; }, b));
  }

  // ---- copy and paste, also from and to other programs
  let copied = null;
  const copy = (e, cut) => {
    if (document.activeElement !== scroll) return;
    e.preventDefault();
    const b = used(), lines = [];
    for (let r = b.r0; r <= b.r1; r++) { const line = []; for (let c = b.c0; c <= b.c1; c++) { const t = String(display(calc.value(now, r, c), at(r, c)?.s)); line.push(/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t); } lines.push(line.join('\t')); }
    const text = lines.join('\n');
    e.clipboardData.setData('text/plain', text);
    copied = { text, r: b.r0, c: b.c0, cells: each((r, c) => [r - b.r0, c - b.c0, at(r, c)], b), rows: b.r1 - b.r0 + 1, cols: b.c1 - b.c0 + 1, cut };
    if (cut) clear();
  };
  scroll.addEventListener('copy', (e) => copy(e, false));
  scroll.addEventListener('cut', (e) => copy(e, true));
  scroll.addEventListener('paste', (e) => {
    if (document.activeElement !== scroll) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain'), b = box();
    if (copied && copied.text === text.replace(/\r\n/g, '\n')) {
      // Fill the chosen cells if the copy fits into them a whole number of times.
      const down = (b.r1 - b.r0 + 1) % copied.rows === 0 && b.r1 - b.r0 < 50_000 ? (b.r1 - b.r0 + 1) / copied.rows : 1, over = (b.c1 - b.c0 + 1) % copied.cols === 0 && b.c1 - b.c0 < 500 ? (b.c1 - b.c0 + 1) / copied.cols : 1;
      const out = [];
      for (let i = 0; i < down; i++) for (let j = 0; j < over; j++) for (const [dr, dc, cell] of copied.cells) { const r = b.r0 + i * copied.rows + dr, c = b.c0 + j * copied.cols + dc; if (r < MAX_ROWS && c < MAX_COLS) out.push([`${r},${c}`, cell && { ...cell, ...(cell.f !== undefined && !copied.cut && { f: moved(cell.f, r - copied.r - dr, c - copied.c - dc) }) }]); }
      put(out);
      end = { r: b.r0 + down * copied.rows - 1, c: b.c0 + over * copied.cols - 1 };
    } else if (text) {
      const lines = readRows(text.replace(/\r\n?/g, '\n'), '\t');
      if (lines.length > 200_000) return toast('That’s too much to paste at once', { error: true });
      put(lines.flatMap((l, i) => l.map((t, j) => { const old = at(b.r0 + i, b.c0 + j)?.s, x = cellOf(t); return [`${b.r0 + i},${b.c0 + j}`, x ? { ...x, ...((old || x.s) && { s: { ...old, ...x.s } }) } : old && { s: old }]; })));
      end = { r: b.r0 + lines.length - 1, c: b.c0 + Math.max(...lines.map((l) => l.length)) - 1 };
    }
    cur = { r: b.r0, c: b.c0 };
    draw();
  });

  // ---- rows, columns and sheets
  function shift(axis, from, n) {
    rebuild(() => {
      const s = sheet(), i = axis === 'r' ? 0 : 1, cells = new Map();
      for (const [k, c] of s.cells) {
        const p = k.split(',').map(Number);
        if (n < 0 && p[i] >= from && p[i] < from - n) continue;
        if (p[i] >= from) p[i] += n;
        cells.set(p.join(','), c);
      }
      s.cells = cells;
      if (axis === 'c') s.widths = Object.fromEntries(Object.entries(s.widths).filter(([c]) => !(n < 0 && +c >= from && +c < from - n)).map(([c, w]) => [+c >= from ? +c + n : +c, w]));
      for (const t of sheets) for (const [k, c] of t.cells) if (c.f !== undefined) t.cells.set(k, { ...c, f: shifted(c.f, t.name, s.name, axis, from, n) });
    });
  }
  function sort(dir) {
    const b = used(), key = cur.c, list = [];
    const [r0, r1] = b.r0 === b.r1 ? [0, calc.extent(now)[0] - 1] : [b.r0, b.r1], [c0, c1] = b.r0 === b.r1 || b.c0 === b.c1 ? [0, calc.extent(now)[1] - 1] : [b.c0, b.c1];
    for (let r = r0; r <= r1; r++) list.push(r);
    // A first row of text above numbers is a heading, and stays.
    const head = list.length > 1 && typeof calc.value(now, r0, key) === 'string' && typeof calc.value(now, r0 + 1, key) === 'number' ? list.splice(0, 1).length : 0;
    const val = new Map(list.map((r) => [r, calc.value(now, r, key)])), none = (v) => v === null || v === '';
    const order = [...list].sort((p, q) => { const a = val.get(p), z = val.get(q); if (none(a) || none(z)) return none(a) - none(z); return dir * (typeof a === 'number' && typeof z === 'number' ? a - z : typeof a !== typeof z ? (typeof a === 'number' ? -1 : 1) : String(a).localeCompare(String(z), undefined, { numeric: true })); });
    put(order.flatMap((from, i) => { const to = r0 + head + i; const out = []; for (let c = c0; c <= c1; c++) { const x = at(from, c); out.push([`${to},${c}`, x && { ...x, ...(x.f !== undefined && { f: moved(x.f, to - from, 0) }) }]); } return out; }));
  }
  const many = (n, what) => (n === 1 ? what : `${n} ${what}s`);
  const cellMenu = (px, py) => {
    const b = box(), nr = Math.min(b.r1 - b.r0 + 1, 1000), nc = Math.min(b.c1 - b.c0 + 1, 100);
    menu(px, py, [
      { label: `Insert ${many(nr, 'row')} above`, run: () => shift('r', b.r0, nr) }, { label: `Insert ${many(nr, 'row')} below`, run: () => shift('r', b.r0 + nr, nr) }, { label: `Delete ${many(nr, 'row')}`, run: () => { shift('r', b.r0, -nr); choose(b.r0, cur.c); } }, null,
      { label: `Insert ${many(nc, 'column')} before`, run: () => shift('c', b.c0, nc) }, { label: `Insert ${many(nc, 'column')} after`, run: () => shift('c', b.c0 + nc, nc) }, { label: `Delete ${many(nc, 'column')}`, run: () => { shift('c', b.c0, -nc); choose(cur.r, b.c0); } }, null,
      { label: 'Sort rows, A to Z', run: () => sort(1) }, { label: 'Sort rows, Z to A', run: () => sort(-1) }, { label: 'Fill down', disabled: b.r0 === b.r1, run: fill }, null, { label: 'Clear', run: clear },
    ]);
  };
  const free = (base) => { let n = base; for (let i = 2; sheets.some((s) => s.name.toLowerCase() === n.toLowerCase()); i++) n = `${base} ${i}`; return n; };
  function add() { commit(); rebuild(() => { let i = sheets.length + 1; while (sheets.some((s) => s.name === `Sheet${i}`)) i++; sheets.push({ name: `Sheet${i}`, cells: new Map(), widths: {} }); now = sheets.length - 1; }); cur = end = { r: 0, c: 0 }; draw(); }
  async function rename() {
    const old = sheet().name, n = (await promptBox({ title: 'Name of this sheet', value: old, button: 'Rename' }))?.replace(/[[\]*?:\\]/g, '').slice(0, 31).trim();
    if (!n || n === old) return;
    if (sheets.some((s) => s !== sheet() && s.name.toLowerCase() === n.toLowerCase())) return toast('Another sheet has that name', { error: true });
    rebuild(() => { sheet().name = n; for (const t of sheets) for (const [k, c] of t.cells) if (c.f !== undefined) t.cells.set(k, { ...c, f: renamed(c.f, old, n) }); });
  }
  const sheetMenu = (px, py) => menu(px, py, [
    { label: 'Rename…', run: rename },
    { label: 'Duplicate', run: () => rebuild(() => { sheets.splice(now + 1, 0, { name: free(`${sheet().name.slice(0, 25)} copy`), cells: new Map(sheet().cells), widths: { ...sheet().widths } }); now++; }) },
    { label: 'Delete', danger: true, disabled: sheets.length === 1, run: () => { rebuild(() => { sheets.splice(now, 1); }); cur = end = { r: 0, c: 0 }; draw(); } },
  ]);

  // ---- pointer
  const spot = (e) => { const r = scroll.getBoundingClientRect(), k = r.width / scroll.offsetWidth || 1; return { r: Math.max(0, Math.floor(((e.clientY - r.top) / k + scroll.scrollTop - ROW) / ROW)), c: colAt((e.clientX - r.left) / k + scroll.scrollLeft - HEAD) }; };
  const drag = (e, move, done = () => {}) => {
    scroll.setPointerCapture(e.pointerId);
    const stop = () => { scroll.removeEventListener('pointermove', move); scroll.removeEventListener('lostpointercapture', stop); done(); };
    scroll.addEventListener('pointermove', move);
    scroll.addEventListener('lostpointercapture', stop);
  };
  scroll.addEventListener('pointerdown', (e) => {
    if (e.target === field || e.offsetX > scroll.clientWidth + scroll.scrollLeft) return;
    const r = scroll.getBoundingClientRect();
    if (e.clientX > r.left + scroll.clientWidth || e.clientY > r.top + scroll.clientHeight) return; // the scroll bars
    const p = spot(e), grip = e.target.dataset?.grip;
    // While writing a formula, clicking a cell puts its name in.
    const input = editing?.bar ? bar : field;
    if (editing && input.value[0] === '=' && /[=(,;+\-*/^&<>:]\s*$/.test(input.value.slice(0, input.selectionStart)) && !e.target.closest('.col-heads, .row-heads')) {
      e.preventDefault();
      input.setRangeText(`${colName(p.c)}${p.r + 1}`, input.selectionStart, input.selectionEnd, 'end');
      bar.value = input.value;
      return;
    }
    if (e.button === 2) return;
    commit();
    if (e.pointerType === 'touch') return;
    if (grip !== undefined) {
      const c = Number(grip), sx = e.clientX, w = width(c), widths = { ...sheet().widths };
      return drag(e, (m) => { sheet().widths[c] = Math.max(24, w + m.clientX - sx); draw(); }, () => { if (sheet().widths[c] !== w) { const next = { ...sheet().widths }; sheet().widths = widths; rebuild(() => { sheet().widths = next; }); } });
    }
    const col = e.target.closest('.col-heads'), row = e.target.closest('.row-heads');
    if (col || row) {
      const last = col ? MAX_ROWS - 1 : MAX_COLS - 1;
      const pick = (q, more) => { if (!more) cur = col ? { r: 0, c: q.c } : { r: q.r, c: 0 }; end = col ? { r: last, c: q.c } : { r: q.r, c: Math.min(last, Math.max(25, calc.extent(now)[1] - 1)) }; draw(); };
      pick(p, e.shiftKey);
      return drag(e, (m) => pick(spot(m), true));
    }
    choose(p.r, p.c, e.shiftKey);
    drag(e, (m) => { const q = spot(m); if (q.r !== end.r || q.c !== end.c) choose(q.r, q.c, true); });
  });
  scroll.addEventListener('click', (e) => { if (e.pointerType !== 'touch' || e.target === field) return; const p = spot(e); if (!editing && p.r === cur.r && p.c === cur.c) edit(editable(at(p.r, p.c))); else { commit(); choose(p.r, p.c); } });
  scroll.addEventListener('dblclick', (e) => {
    if (e.target.dataset?.grip !== undefined) { // as wide as what's in it
      const c = Number(e.target.dataset.grip);
      return rebuild(() => { let w = 40; for (const [k, x2] of sheet().cells) { const [r, col] = k.split(',').map(Number); if (col === c) w = Math.max(w, String(display(calc.value(now, r, c), x2.s)).length * 7.4 + 14); } sheet().widths[c] = Math.min(Math.round(w), 500); });
    }
    if (!e.target.closest('.col-heads, .row-heads') && e.target !== field) edit(editable(at(cur.r, cur.c)));
  });
  scroll.addEventListener('contextmenu', (e) => { if (e.target === field) return; e.preventDefault(); const p = spot(e), b = box(); if (p.r < b.r0 || p.r > b.r1 || p.c < b.c0 || p.c > b.c1) choose(p.r, p.c); cellMenu(e.clientX, e.clientY); });
  scroll.addEventListener('scroll', draw, { passive: true });

  // ---- the window
  const bold = iconButton('bold', 'Bold', () => { style({ b: at(cur.r, cur.c)?.s?.b ? undefined : 1 }); scroll.focus({ preventScroll: true }); }), italic = iconButton('italic', 'Italic', () => { style({ i: at(cur.r, cur.c)?.s?.i ? undefined : 1 }); scroll.focus({ preventScroll: true }); });
  const format = h('select.cell-format', { 'aria-label': 'How numbers show', onchange: async () => {
    const n = format.value || undefined;
    let cur2;
    if (n === 'currency') { cur2 = await promptBox({ title: 'Currency sign', value: localStorage.getItem('currency') ?? '$', button: 'Use' }); if (!cur2) return draw(); localStorage.setItem('currency', cur2); }
    style({ n, d: { number: 2, currency: 2, percent: 0 }[n], cur: cur2 });
    scroll.focus({ preventScroll: true });
  } }, FORMATS.map(([v, l]) => h('option', { value: v }, l)));
  const decimals = (by) => { const s = at(cur.r, cur.c)?.s; style({ n: ['number', 'currency', 'percent'].includes(s?.n) ? s.n : 'number', d: Math.max(0, Math.min(10, (s?.d ?? (s?.n ? 0 : 2)) + by)) }); scroll.focus({ preventScroll: true }); };
  const align = (al) => { style({ al: at(cur.r, cur.c)?.s?.al === al ? undefined : al }); scroll.focus({ preventScroll: true }); };
  const alignBtn = h('button.icon-btn', { type: 'button', title: 'Alignment', 'aria-label': 'Alignment', onclick: () => { const r = alignBtn.getBoundingClientRect(); menu(r.left, r.bottom + 4, [{ label: 'Left', run: () => align('left') }, { label: 'Centre', run: () => align('center') }, { label: 'Right', run: () => align('right') }], alignBtn); } }, '≡');
  const total = h('button.icon-btn', { type: 'button', title: 'Add up the numbers above', 'aria-label': 'Add up the numbers above', onclick: () => { let r = cur.r; while (r > 0 && typeof calc.value(now, r - 1, cur.c) === 'number') r--; edit(r < cur.r ? `=SUM(${colName(cur.c)}${r + 1}:${colName(cur.c)}${cur.r})` : '=SUM('); } }, 'Σ');
  const help = iconButton('info', 'Formulas', () => confirmBox({ title: 'Formulas', text: `Start with = and use cell names, such as =A1*2 or =SUM(B2:B10). Functions: ${FUNCTIONS.join(', ')}.`, buttons: [] }));
  const saveBtn = h('button.primary', { type: 'button', onclick: save }, 'Save');
  const past = iconButton('backup', 'Earlier versions', async () => {
    if (doc.dirty && !(await save())) return;
    const path = doc.path;
    if (await openHistory({ path, name: doc.name() })) { await win.close(); openSheet({ path, name: path.split('/').at(-1) }); }
  });
  // The headings stay put while the cells scroll under them.
  inner.prepend(h('div.sheet-corner', {}), cols, rows);
  const content = h('div.sheet', {}, h('div.toolbar', {}, bold, italic, alignBtn, format, h('button.icon-btn', { type: 'button', title: 'More decimals', 'aria-label': 'More decimals', onclick: () => decimals(1) }, '.00'), h('button.icon-btn', { type: 'button', title: 'Fewer decimals', 'aria-label': 'Fewer decimals', onclick: () => decimals(-1) }, '.0'), total, help, status, past, saveBtn),
    h('div.cell-line', {}, name, bar), scroll, h('div.sheet-foot', {}, tabs, sum));
  const sized = new ResizeObserver(draw);
  const win = openWindow({ state: () => doc.path, title: doc.name(), app: 'spreadsheet', pic: 'sheet', width: 920, height: 600, content, canClose: () => { commit(); return doc.canClose(save); }, onClose: () => { sized.disconnect(); doc.closed(); } });
  sized.observe(scroll);
  draw();
}
