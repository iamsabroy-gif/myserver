import { api, rawUrl, upload, uploadBig, filesChanged, join, dirname, basename, formatSize, formatDate, kindOf } from './api.js';
import { h, icon, iconButton, picture, toast, attempt, confirmBox, promptBox, menu } from './ui.js';
import { openWindow } from './wm.js';
import { openFile, openEditor, openMarkup, unzip } from './apps.js';
import { look, looking, closeLook } from './quicklook.js';
import { saveLook } from './prefs.js';
import { currentLook } from './wallpaper.js';
import { showThumb } from './thumbs.js';
import { shareFile } from './share.js';
import { openHistory } from './history.js';
import { openDuplicates } from './duplicates.js';
import { TAGS, STAR, tagName, tagPath, tagOf, dots, label } from './tags.js';

let clipboard = null; // {cut, paths}
let dragging = null; // paths being dragged from one of our own views

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SORTS = {
  name: (a, b) => collator.compare(a.name, b.name),
  size: (a, b) => a.size - b.size,
  mtime: (a, b) => a.mtime - b.mtime,
};
const PROTECTED = (p) => p === 'Desktop';

// ---------------------------------------------------------------- actions

async function moveInto(paths, dir) {
  paths = paths.filter((p) => dirname(p) !== dir && p !== dir);
  if (!paths.length) return;
  await attempt(async () => {
    for (const p of paths) await api.post('/api/move', { from: p, to: join(dir, basename(p)) });
  });
  filesChanged();
}

async function paste(dir) {
  if (!clipboard) return;
  const { cut, paths } = clipboard;
  if (cut) {
    clipboard = null;
    return moveInto(paths, dir);
  }
  await attempt(async () => {
    for (const p of paths) await api.post('/api/copy', { from: p, toDir: dir });
  });
  filesChanged();
}

async function trash(paths) {
  const done = await attempt(() => api.post('/api/trash', { paths }));
  filesChanged();
  if (done) {
    toast(paths.length === 1 ? `“${basename(paths[0])}” moved to Trash` : `${paths.length} items moved to Trash`, {
      action: {
        label: 'Undo',
        run: () => attempt(async () => {
          // Newest first, so the first match for a path is the one just deleted.
          const all = await api.get('/api/trash');
          const ids = paths.map((p) => all.find((t) => t.path === p)?.id).filter(Boolean);
          await api.post('/api/trash/restore', { ids });
          filesChanged();
        }),
      },
    });
  }
}

/** One file comes as it is, anything more as a zip. */
async function download(items) {
  if (items.length === 1 && !items[0].dir) return h('a', { href: rawUrl(items[0].path, true), download: items[0].name }).click();
  const r = await attempt(() => api.post('/api/zip/prepare', { paths: items.map((i) => i.path) }));
  if (r) h('a', { href: `/api/zip?token=${r.token}`, download: '' }).click();
}

async function compress(items) {
  const note = toast('Making a zip…', { stay: true });
  const made = await attempt(() => api.post('/api/zip', { paths: items.map((i) => i.path) }));
  note.remove();
  filesChanged();
  if (made) toast(`Made “${made.name}”`);
}

/** Turn a drop into [{file, path}], walking into any folders. */
async function readDrop(dt) {
  const entries = [...dt.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.() ?? i.getAsFile());
  const out = [];
  const walk = async (en, prefix) => {
    if (en instanceof File) out.push({ file: en, path: en.name });
    else if (en.isFile) out.push({ file: await new Promise((ok, no) => en.file(ok, no)), path: prefix + en.name });
    else {
      const reader = en.createReader();
      for (;;) {
        const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${prefix}${en.name}/`);
      }
    }
  };
  for (const en of entries) if (en) await walk(en, '');
  return out;
}

async function uploadAll(files, dir) {
  if (!files.length) return;
  const total = files.reduce((n, f) => n + f.file.size, 0);
  const abort = new AbortController();
  const text = h('span', {});
  const bar = h('progress', { max: total || 1, value: 0 });
  const wait = h('small', { hidden: true }, 'No connection. This carries on by itself once it’s back.');
  const card = h('div.toast.uploading', {}, h('div', {}, text, bar, wait),
    h('button', { type: 'button', onclick: () => abort.abort() }, 'Cancel'));
  document.getElementById('toasts').append(card);
  const failed = [];
  let sent = 0, ok = 0;
  for (const [i, { file, path }] of files.entries()) {
    text.textContent = files.length === 1 ? `Uploading ${file.name}` : `Uploading ${i + 1} of ${files.length}`;
    try {
      const progress = (n) => { bar.value = sent + Math.min(n, file.size); };
      await (file.size > 8e6 ? uploadBig : upload)(join(dir, path), file, progress, abort.signal, (on) => { wait.hidden = !on; });
      ok++;
    } catch (e) {
      if (abort.signal.aborted) break;
      failed.push(`${file.name}: ${e.message}`);
    }
    sent += file.size;
    bar.value = sent;
  }
  card.remove();
  filesChanged();
  if (failed.length) toast(failed.length === 1 ? `Couldn’t upload ${failed[0]}` : `${failed.length} files couldn’t be uploaded. ${failed[0]}`, { error: true });
  if (ok && !failed.length) toast(ok === 1 ? '1 file uploaded' : `${ok} files uploaded`);
}

export function pickFiles(dir, accept) {
  if (tagOf(dir)) return toast('Open a folder first');
  const input = h('input', {
    type: 'file', multiple: true, accept,
    onchange: () => uploadAll([...input.files].map((file) => ({ file, path: file.name })), dir),
  });
  input.click();
}

async function newFolder(dir) {
  if (tagOf(dir)) return toast('Open a folder first');
  const name = await promptBox({ title: 'New folder', value: 'New folder', button: 'Create' });
  if (!name) return;
  await attempt(() => api.post('/api/mkdir', { path: join(dir, name) }));
  filesChanged();
}

async function newTextFile(dir) {
  const name = await promptBox({ title: 'New text file', value: 'Untitled.txt', button: 'Create', selectStem: true });
  if (!name) return;
  const made = await attempt(() => api.save(join(dir, name), new Blob([])));
  filesChanged();
  if (made) openEditor(made);
}

async function rename(item) {
  const name = await promptBox({ title: `Rename “${item.name}”`, value: item.name, button: 'Rename', selectStem: !item.dir });
  if (!name || name === item.name) return;
  await attempt(() => api.post('/api/move', { from: item.path, to: join(dirname(item.path), name) }));
  filesChanged();
}

// ---------------------------------------------------------------- a folder's contents

export class FolderView {
  constructor({ openDir, onUpdate = () => {}, layout = 'grid' }) {
    this.openDir = openDir;
    this.onUpdate = onUpdate;
    this.path = '';
    this.items = [];
    this.selected = new Set();
    this.cursor = null;
    this.sort = { key: 'name', dir: 1 };
    this.el = h('div.folder', { tabIndex: 0, role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Files', 'data-autofocus': '' });
    this.setLayout(layout);
    this.el.addEventListener('pointerdown', (e) => (this.touch = e.pointerType === 'touch'));
    this.el.addEventListener('click', (e) => this.click(e));
    this.el.addEventListener('dblclick', (e) => !this.touch && !currentLook().oneClick && this.itemAt(e) && this.open());
    this.el.addEventListener('contextmenu', (e) => this.context(e));
    this.el.addEventListener('keydown', (e) => this.key(e));
    this.longPress();
    this.dragDrop();
    this.reload = () => this.load();
    window.addEventListener('files-changed', this.reload);
  }
  destroy() {
    window.removeEventListener('files-changed', this.reload);
    closeLook();
  }

  setLayout(layout) {
    this.layout = layout;
    this.el.classList.toggle('as-list', layout === 'list');
    this.render();
  }

  async load(path = this.path) {
    const changed = path !== this.path;
    const ticket = (this.ticket = {});
    try {
      const tag = tagOf(path);
      const items = await (tag ? api.get(`/api/labels?label=${tag}`) : api.list(path));
      if (this.ticket !== ticket) return; // a newer load overtook this one
      this.path = path;
      this.items = currentLook().hideDots ? items.filter((i) => !i.name.startsWith('.')) : items;
      if (changed) { this.selected.clear(); this.cursor = null; this.el.scrollTop = 0; }
      const there = new Set(this.items.map((i) => i.path));
      for (const p of this.selected) if (!there.has(p)) this.selected.delete(p);
      if (!there.has(this.cursor)) this.cursor = null;
      this.render();
    } catch (e) {
      if (this.ticket !== ticket) return;
      // The folder we're in was moved or deleted: go up instead of getting stuck.
      if (e.status === 404 && !changed && path) return this.openDir(dirname(path));
      toast(e.message, { error: true });
    }
  }

  render() {
    const { key, dir } = this.sort;
    this.items.sort((a, b) => b.dir - a.dir || dir * SORTS[key](a, b) || collator.compare(a.name, b.name));
    const frag = [];
    if (this.layout === 'list' && this.items.length) {
      const col = (k, label) => h('button', {
        type: 'button', tabIndex: -1,
        onclick: () => { this.sort = { key: k, dir: this.sort.key === k ? -this.sort.dir : 1 }; this.render(); },
      }, label, this.sort.key === k ? (this.sort.dir > 0 ? ' ↑' : ' ↓') : '');
      frag.push(h('div.list-head', {}, col('name', 'Name'), col('mtime', 'Changed'), col('size', 'Size')));
    }
    for (const it of this.items) {
      const kind = kindOf(it);
      const thumb = kind === 'image' && it.size < 60e6
        ? showThumb(h('img.thumb', { loading: 'lazy', alt: '', draggable: false }), it, (img) => img.replaceWith(picture('image')))
        : picture(kind);
      const el = h('div.item', { role: 'option', draggable: true, title: it.name, 'data-path': it.path },
        h('span.pic-box', {}, thumb), h('span.name', {}, it.labels?.includes(STAR) && h('span.star', { title: 'Favourite' }, '★ '), it.name, dots(it.labels)),
        this.layout === 'list' && [h('span.meta', {}, formatDate(it.mtime)), h('span.meta', {}, it.dir ? '' : formatSize(it.size))]);
      if (clipboard?.cut && clipboard.paths.includes(it.path)) el.classList.add('cut');
      frag.push(el);
    }
    if (!this.items.length) frag.push(h('p.empty', {}, tagOf(this.path) ? 'Nothing here yet. Right-click a file and choose Tags and favourite.' : 'This folder is empty. Drop files here to upload them.'));
    this.el.replaceChildren(...frag);
    this.paint();
  }

  paint() {
    for (const el of this.el.querySelectorAll('.item')) {
      const on = this.selected.has(el.dataset.path);
      el.classList.toggle('selected', on);
      el.classList.toggle('cursor', el.dataset.path === this.cursor);
      el.setAttribute('aria-selected', on);
    }
    this.onUpdate(this);
  }

  itemAt(e) {
    const p = e.target.closest?.('.item')?.dataset.path;
    return p === undefined ? null : this.items.find((i) => i.path === p);
  }
  chosen() { return this.items.filter((i) => this.selected.has(i.path)); }

  select(item, { toggle, range } = {}) {
    if (range && this.anchor) {
      const i = this.items.findIndex((x) => x.path === this.anchor);
      const j = this.items.indexOf(item);
      if (i >= 0) this.selected = new Set(this.items.slice(Math.min(i, j), Math.max(i, j) + 1).map((x) => x.path));
    } else {
      if (!toggle) this.selected.clear();
      if (toggle && this.selected.has(item.path)) this.selected.delete(item.path);
      else this.selected.add(item.path);
      this.anchor = item.path;
    }
    this.cursor = item.path;
    this.paint();
  }

  click(e) {
    const item = this.itemAt(e);
    if (!item) {
      if (!e.target.closest('.list-head')) { this.selected.clear(); this.paint(); }
      return;
    }
    if (this.pressed) return void (this.pressed = false); // end of a long press
    this.select(item, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
    if (this.touch || (currentLook().oneClick && !(e.ctrlKey || e.metaKey || e.shiftKey))) this.open();
  }

  open() {
    const items = this.chosen();
    if (items.length === 1 && items[0].dir) return this.openDir(items[0].path);
    for (const it of items.slice(0, 10)) if (!it.dir) openFile(it, this.items);
  }

  setClipboard(cut) {
    const paths = this.chosen().map((i) => i.path).filter((p) => !(cut && PROTECTED(p)));
    if (!paths.length) return;
    clipboard = { cut, paths };
    filesChanged();
  }
  trashChosen() {
    const paths = this.chosen().map((i) => i.path);
    if (paths.length) trash(paths);
  }

  context(e) {
    e.preventDefault();
    e.stopPropagation();
    this.showMenu(this.itemAt(e), e.clientX, e.clientY);
  }
  showMenu(item, x, y) {
    if (!item) {
      this.selected.clear();
      this.paint();
      if (tagOf(this.path)) return;
      return menu(x, y, [
        { label: 'New folder', run: () => newFolder(this.path) },
        { label: 'New text file', run: () => newTextFile(this.path) },
        { label: 'Upload files…', run: () => pickFiles(this.path) },
        { label: 'Paste', disabled: !clipboard, run: () => paste(this.path) },
        null,
        ...Object.entries({ name: 'Sort by name', mtime: 'Sort by date', size: 'Sort by size' }).map(([key, label]) => ({
          label, disabled: this.sort.key === key, run: () => { this.sort = { key, dir: key === 'name' ? 1 : -1 }; this.render(); },
        })),
      ]);
    }
    if (!this.selected.has(item.path)) this.select(item);
    const many = this.selected.size > 1;
    const fixed = this.chosen().some((i) => PROTECTED(i.path));
    menu(x, y, [
      { label: 'Open', run: () => this.open() },
      !many && item.dir && { label: 'Open in new window', run: () => openFiles(item.path) },
      !many && !item.dir && !['text', 'word'].includes(kindOf(item)) && !/\.xlsx$/i.test(item.name) && { label: 'Open as text', run: () => openEditor(item) },
      !many && { label: 'Quick Look', run: () => this.look(item) },
      { label: many || item.dir ? 'Download as zip' : 'Download', run: () => download(this.chosen()) },
      { label: 'Tags and favourite…', run: () => this.showTags(x, y) },
      !many && { label: 'Share…', run: () => shareFile(item) },
      !many && !item.dir && { label: 'Earlier versions…', run: () => openHistory(item) },
      !many && kindOf(item) === 'pdf' && { label: 'Sign and mark up', run: () => openMarkup(item) },
      !many && kindOf(item) === 'image' && { label: 'Use as wallpaper', run: () => saveLook({ image: item.path }) },
      null,
      { label: 'Cut', disabled: fixed, run: () => this.setClipboard(true) },
      { label: 'Copy', run: () => this.setClipboard(false) },
      { label: 'Compress', run: () => compress(this.chosen()) },
      !many && !item.dir && /\.zip$/i.test(item.name) && { label: 'Unzip', run: () => unzip(item) },
      !many && item.dir && { label: 'Paste into folder', disabled: !clipboard, run: () => paste(item.path) },
      null,
      !many && { label: 'Rename…', disabled: fixed, run: () => rename(item) },
      { label: 'Move to Trash', danger: true, disabled: fixed, run: () => this.trashChosen() },
    ].filter((i) => i !== false));
  }

  showTags(x, y) {
    const items = this.chosen();
    const all = (l) => items.every((i) => i.labels?.includes(l));
    const entry = (l, text) => ({ label: `${all(l) ? '✓ ' : ''}${text}`, run: () => label(items, l, !all(l)) });
    menu(x, y, [entry(STAR, 'Favourite'), null, ...Object.keys(TAGS).map((t) => entry(t, tagName(t)))]);
  }

  // iPhones never send "contextmenu", so time the press ourselves.
  longPress() {
    let timer, sx, sy;
    this.el.addEventListener('pointerdown', (e) => {
      this.pressed = false;
      clearTimeout(timer);
      if (e.pointerType !== 'touch') return;
      const item = this.itemAt(e);
      [sx, sy] = [e.clientX, e.clientY];
      timer = setTimeout(() => { this.pressed = !!item; this.showMenu(item, sx, sy); }, 550);
    });
    this.el.addEventListener('pointermove', (e) => Math.hypot(e.clientX - sx, e.clientY - sy) > 8 && clearTimeout(timer));
    for (const t of ['pointerup', 'pointercancel', 'contextmenu']) this.el.addEventListener(t, () => clearTimeout(timer));
  }

  key(e) {
    const mod = e.ctrlKey || e.metaKey;
    const one = this.chosen();
    const k = e.key.toLowerCase();
    if (e.target !== this.el) return;
    if (mod && k === 'a') { this.selected = new Set(this.items.map((i) => i.path)); this.paint(); }
    else if (mod && k === 'c') this.setClipboard(false);
    else if (mod && k === 'x') this.setClipboard(true);
    else if (mod && k === 'v') { if (!tagOf(this.path)) paste(this.path); }
    else if (mod && k === 'backspace') this.trashChosen();
    else if (mod && (k === 'o' || k === 'arrowdown')) this.open();
    else if (mod && k === 'arrowup') { if (this.path && this.openDir.inPlace) this.openDir(dirname(this.path)); }
    else if (mod) return;
    else if (k === ' ') {
      const item = this.items.find((i) => i.path === this.cursor);
      if (looking()) closeLook();
      else if (item) this.look(item);
    } else if (k === 'enter') { closeLook(); this.open(); }
    else if (k === 'delete') this.trashChosen();
    else if (k === 'f2') { if (one.length === 1 && !PROTECTED(one[0].path)) rename(one[0]); }
    else if (k === 'escape') { this.selected.clear(); this.paint(); }
    else if (k === 'backspace') { if (this.path && this.openDir.inPlace) this.openDir(dirname(this.path)); }
    else if (k.startsWith('arrow') || k === 'home' || k === 'end') this.arrow(k, e.shiftKey);
    else if (e.key.length === 1) {
      const from = this.items.findIndex((i) => i.path === this.cursor) + 1;
      const hit = [...this.items.slice(from), ...this.items].find((i) => i.name.toLowerCase().startsWith(k));
      if (hit) this.go(hit);
    } else return;
    e.preventDefault();
  }
  go(item, range) {
    this.select(item, { range });
    this.el.querySelector('.item.cursor')?.scrollIntoView({ block: 'nearest' });
    if (looking()) this.look(item);
  }
  look(item) {
    look(item, (it) => (it.dir ? this.openDir(it.path) : openFile(it, this.items)));
  }
  arrow(k, range) {
    const els = [...this.el.querySelectorAll('.item')];
    if (!els.length) return;
    const i = this.items.findIndex((x) => x.path === this.cursor);
    let j = 0;
    if (k === 'end') j = els.length - 1;
    else if (i >= 0 && k !== 'home') {
      // Pick the nearest item in that direction, so it works for any layout.
      const c = els[i].getBoundingClientRect();
      const ax = k === 'arrowleft' || k === 'arrowright';
      const sign = k === 'arrowright' || k === 'arrowdown' ? 1 : -1;
      let best = Infinity;
      j = i;
      els.forEach((el, n) => {
        const r = el.getBoundingClientRect();
        const main = sign * (ax ? r.left - c.left : r.top - c.top);
        const cross = Math.abs(ax ? r.top - c.top : r.left - c.left);
        const score = main + cross * 10;
        if (main > 2 && score < best) { best = score; j = n; }
      });
    }
    this.go(this.items[j], range);
  }

  dragDrop() {
    const target = (e) => {
      const it = this.itemAt(e);
      return it?.dir && !dragging?.includes(it.path) ? it : null;
    };
    const clear = () => {
      this.el.classList.remove('drop');
      this.el.querySelector('.drop')?.classList.remove('drop');
    };
    this.el.addEventListener('dragstart', (e) => {
      const item = this.itemAt(e);
      if (!item || this.touch) return e.preventDefault();
      if (!this.selected.has(item.path)) this.select(item);
      dragging = this.chosen().map((i) => i.path).filter((p) => !PROTECTED(p));
      e.dataTransfer.setData('text/plain', item.name);
      e.dataTransfer.effectAllowed = 'move';
    });
    this.el.addEventListener('dragend', () => { dragging = null; clear(); });
    this.el.addEventListener('dragover', (e) => {
      if (!dragging && !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = dragging ? 'move' : 'copy';
      clear();
      const t = target(e);
      (t ? e.target.closest('.item') : this.el).classList.add('drop');
    });
    this.el.addEventListener('dragleave', (e) => !this.el.contains(e.relatedTarget) && clear());
    this.el.addEventListener('drop', async (e) => {
      e.preventDefault();
      clear();
      const dir = target(e)?.path ?? this.path;
      if (tagOf(dir)) return toast('Open a folder first');
      if (dragging) return moveInto(dragging, dir);
      const files = await attempt(() => readDrop(e.dataTransfer));
      if (files) uploadAll(files, dir);
    });
  }
}

// ---------------------------------------------------------------- the Files window

const PLACES = [['', 'Home', 'home'], ['Desktop', 'Desktop', 'desktop'], ['Documents', 'Documents', 'documents'],
  ['Pictures', 'Pictures', 'pictures'], ['Music', 'Music', 'music'], ['Videos', 'Videos', 'videos']];

export function openFiles(start = '') {
  const history = [start];
  let at = 0;
  let win;

  const go = (path) => {
    if (path === view.path) return;
    history.splice(at + 1, Infinity, path);
    at++;
    view.load(path);
  };
  go.inPlace = true;
  const step = (n) => { at += n; view.load(history[at]); };

  const back = iconButton('back', 'Back', () => step(-1));
  const fwd = iconButton('forward', 'Forward', () => step(1));
  const heading = h('strong.heading', {});
  const crumbs = h('div.crumbs', {});
  const count = h('span', {});
  const status = h('footer.status', {}, crumbs, count);
  const toggle = h('span', {});
  const stars = h('div.side-tags', {}), tags = h('div.side-tags', {});
  const side = h('aside.places', {}, h('small', {}, 'Favourites'), PLACES.map(([p, label, ic]) =>
    h('button', { type: 'button', 'data-place': p, onclick: () => go(p) }, icon(ic), label)), stars, h('small.head', {}, 'Tags'), tags, h('span.space', {}),
    h('button', { type: 'button', onclick: openDuplicates }, icon('documents'), 'Find duplicates'),
  h('button', { type: 'button', onclick: () => openTrash() }, icon('trash'), 'Trash'));

  const setLayout = (l) => {
    localStorage.setItem('layout', l);
    view.setLayout(l);
    toggle.replaceChildren(iconButton(l === 'list' ? 'grid' : 'rows', l === 'list' ? 'Show as icons' : 'Show as list',
      () => setLayout(l === 'list' ? 'grid' : 'list')));
  };

  const view = new FolderView({
    openDir: go,
    onUpdate: (v) => {
      const tag = tagOf(v.path);
      const parts = tag ? [tagName(tag)] : v.path ? v.path.split('/') : [];
      crumbs.replaceChildren(h('button', { type: 'button', onclick: () => go('') }, 'Home'),
        ...parts.flatMap((p, i) => [h('span', {}, '›'), h('button', { type: 'button', onclick: () => !tag && go(parts.slice(0, i + 1).join('/')) }, p)]));
      crumbs.scrollLeft = crumbs.scrollWidth;
      back.disabled = at === 0;
      fwd.disabled = at === history.length - 1;
      heading.textContent = parts.at(-1) ?? 'Home';
      for (const b of side.querySelectorAll('[data-place]')) b.classList.toggle('here', b.dataset.place === v.path);
      const sel = v.chosen();
      const size = sel.reduce((n, i) => n + i.size, 0);
      count.textContent = sel.length ? `${sel.length} selected${size ? `, ${formatSize(size)}` : ''}`
        : v.items.length === 1 ? '1 item' : `${v.items.length} items`;
      win?.setTitle(parts.at(-1) ?? 'Home');
    },
  });
  setLayout(localStorage.getItem('layout') ?? 'grid');
  const drawTags = async () => {
    tags.replaceChildren(...Object.keys(TAGS).map((t) => h('button', { type: 'button', 'data-place': tagPath(t), onclick: () => go(tagPath(t)), oncontextmenu: (e) => {
      e.preventDefault();
      menu(e.clientX, e.clientY, [{ label: 'Rename tag…', run: async () => {
        const name = await promptBox({ title: `Name for the ${TAGS[t].toLowerCase()} tag`, value: tagName(t), button: 'Rename' });
        if (name) { saveLook({ tagNames: { ...currentLook().tagNames, [t]: name } }); drawTags(); view.onUpdate(view); }
      } }]);
    } }, h('i.tag', { className: `tag t-${t}` }), tagName(t))));
    const all = await api.get(`/api/labels?label=${STAR}`).catch(() => []);
    stars.replaceChildren(...all.map((f) => h('button', { type: 'button', title: f.path, 'data-place': f.dir ? f.path : undefined, onclick: () => (f.dir ? go(f.path) : openFile(f)) }, h('span.star', {}, '★'), h('span.grow-name', {}, f.name))));
    view.onUpdate(view);
  };
  window.addEventListener('files-changed', drawTags);

  const toolbar = h('div.toolbar', {}, back, fwd, heading,
    iconButton('newfolder', 'New folder', () => newFolder(view.path)),
    iconButton('upload', 'Upload files', () => pickFiles(view.path)), toggle);
  win = openWindow({
    state: () => view.path, title: 'Home', app: 'files', width: 860, height: 540, onClose: () => { window.removeEventListener('files-changed', drawTags); view.destroy(); },
    handle: toolbar, content: h('div.files-app', {}, side, toolbar, view.el, status),
  });
  view.path = start;
  view.load(start);
  drawTags();
}

// ---------------------------------------------------------------- Trash

let trashWin = null;
export function openTrash() {
  if (trashWin) return trashWin.focus();
  const body = h('div.trash-list', {});
  let items = [];
  const empty = h('button', {
    type: 'button',
    onclick: async () => {
      const yes = await confirmBox({
        title: 'Empty the Trash?', text: `${items.length === 1 ? 'This item' : `These ${items.length} items`} will be deleted for good.`,
        buttons: [{ label: 'Empty Trash', value: true, danger: true }],
      });
      if (yes) act('/api/trash/delete', items.map((i) => i.id));
    },
  }, 'Empty Trash');
  const act = async (url, ids) => {
    await attempt(() => api.post(url, { ids }));
    filesChanged();
  };
  const load = async () => {
    items = (await attempt(() => api.get('/api/trash'))) ?? items;
    empty.disabled = !items.length;
    body.replaceChildren(...(items.length ? items.map((t) => h('div.trash-item', {},
      picture(kindOf({ ...t, name: basename(t.path) })),
      h('div', {}, h('strong', {}, basename(t.path)), h('small', {}, `From ${dirname(t.path) || 'Home'}, deleted ${formatDate(t.deleted)}, ${formatSize(t.size)}`)),
      h('button', { type: 'button', onclick: () => act('/api/trash/restore', [t.id]) }, 'Restore'),
      h('button.danger', {
        type: 'button',
        onclick: async () => {
          if (await confirmBox({ title: `Delete “${basename(t.path)}” for good?`, buttons: [{ label: 'Delete', value: true, danger: true }] })) act('/api/trash/delete', [t.id]);
        },
      }, 'Delete'))) : [h('p.empty', {}, 'The Trash is empty.')]));
  };
  window.addEventListener('files-changed', load);
  trashWin = openWindow({
    title: 'Trash', app: 'trash', width: 620, height: 420,
    content: h('div.trash-app', {}, h('div.toolbar', {}, h('span.grow', {}, 'Items stay here until you empty the Trash.'), empty), body),
    onClose: () => { trashWin = null; window.removeEventListener('files-changed', load); },
  });
  load();
}
