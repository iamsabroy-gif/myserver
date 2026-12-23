import { api, rawUrl, filesChanged, join, formatSize, kindOf } from './api.js';
import { subtitles } from './subtitles.js';
import { h, iconButton, confirmBox, promptBox, attempt, toast } from './ui.js';
import { openWindow } from './wm.js';
import { followVolume } from './prefs.js';
import { currentLook } from './wallpaper.js';
import { openHistory } from './history.js';

const MAX_TEXT = 5e6;
/** Anything in here makes the browser ask before the page is closed. */
export const unsaved = new Set();
window.addEventListener('beforeunload', (e) => unsaved.size && e.preventDefault());

export function openFile(item, siblings = [], asText = false) {
  const kind = asText ? 'text' : kindOf(item);
  if (kind === 'text') return openEditor(item);
  if (kind === 'image') return openImages(item, siblings.filter((s) => kindOf(s) === 'image'));
  if (kind === 'video' || kind === 'audio') return openMedia(item, kind);
  if (kind === 'pdf') {
    const win = openWindow({
      state: () => item.path, title: item.name, app: 'viewer', pic: 'pdf', width: 820, height: 900,
      content: h('div.column', {}, h('div.toolbar', {}, h('span.grow', {}), h('button', { type: 'button', onclick: async () => { await win.close(); openMarkup(item); } }, 'Sign and mark up')), h('iframe.pdf', { src: rawUrl(item.path), title: item.name })),
    });
    return win;
  }
  if (kind === 'sheet') return import('./sheet.js').then((m) => m.openSheet(item));
  if (kind === 'word') return import('./docx.js').then((m) => m.openDocx(item));
  if (/\.zip$/i.test(item.name)) return openZip(item);
  return openUnknown(item);
}

export const openMarkup = (item) => attempt(() => import('./pdfmark.js').then((m) => m.openMarkup(item)));

const saveToDevice = (item) => h('a', { href: rawUrl(item.path, true), download: item.name }).click();

export async function unzip(item) {
  const note = toast(`Unzipping “${item.name}”…`, { stay: true });
  const made = await attempt(() => api.post('/api/unzip', { path: item.path }));
  note.remove();
  filesChanged();
  if (made) toast(`Unzipped to “${made.name}”`);
}
async function openZip(item) {
  const what = await confirmBox({
    title: item.name, text: 'Unzip it into this folder? The zip itself stays where it is.',
    buttons: [{ label: 'Download', value: 'download' }, { label: 'Unzip', value: 'unzip' }],
  });
  if (what === 'unzip') return unzip(item);
  if (what) saveToDevice(item);
}

async function openUnknown(item) {
  const what = await confirmBox({
    title: item.name, text: `There’s no viewer for this kind of file (${formatSize(item.size)}).`,
    buttons: [{ label: 'Open as text', value: 'text' }, { label: 'Download', value: 'download' }],
  });
  if (what === 'text') openEditor(item);
  if (what === 'download') saveToDevice(item);
}

const cantShow = (item) => h('p.empty', {}, 'Your browser can’t show this file. ',
  h('a', { href: rawUrl(item.path, true), download: item.name }, 'Download it'), ' to open it on your device.');

function openMedia(item, kind) {
  const stage = h('div.stage', {});
  const player = h(kind, { src: rawUrl(item.path), controls: true, autoplay: true, 'data-autofocus': '', onerror: () => stage.replaceChildren(cantShow(item)) });
  stage.append(player);
  const release = followVolume(player);
  openWindow({ state: () => item.path, onClose: release, title: item.name, app: 'viewer', pic: kind, content: kind === 'video' ? h('div.viewer', {}, stage, h('div.viewer-bar', {}, subtitles(player, item))) : stage, width: kind === 'audio' ? 420 : 800, height: kind === 'audio' ? 180 : 500 });
}

export function openImages(item, all) {
  let i = Math.max(0, all.findIndex((s) => s.path === item.path));
  if (!all.length) all = [item];
  const stage = h('div.stage', { tabIndex: 0, 'data-autofocus': '' });
  const count = h('span', {});
  let win;
  const show = (n) => {
    i = (n + all.length) % all.length;
    const it = all[i];
    stage.replaceChildren(h('img', { src: `${rawUrl(it.path)}&v=${it.mtime}`, alt: it.name, onerror: () => stage.replaceChildren(cantShow(it)) }));
    count.textContent = `${i + 1} of ${all.length}`;
    win?.setTitle(it.name);
  };
  stage.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') show(i - 1);
    if (e.key === 'ArrowRight') show(i + 1);
  });
  show(i);
  win = openWindow({
    state: () => all[i].path, title: all[i].name, app: 'viewer', pic: 'image', width: 860, height: 620,
    content: h('div.viewer', {}, stage, all.length > 1 && h('div.viewer-bar', {},
      iconButton('back', 'Previous', () => show(i - 1)), count, iconButton('forward', 'Next', () => show(i + 1)))),
  });
}

/** item is missing for a new, not yet saved file */
export async function openEditor(item) {
  let path = item?.path ?? null;
  let mtime, text = '', crlf = false;
  if (item) {
    if (item.size > MAX_TEXT) return toast(`“${item.name}” is too big for the editor (${formatSize(item.size)}). Download it instead.`, { error: true });
    const ok = await attempt(async () => {
      const r = await api.raw(path);
      mtime = r.headers.get('x-mtime');
      const bytes = await r.arrayBuffer();
      try {
        // Strict on purpose: saving a file we misread would damage it.
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        if (text.includes('\0')) throw 0;
      } catch {
        throw new Error(`“${item.name}” isn’t a text file`);
      }
      return true;
    });
    if (!ok) return;
    crlf = text.includes('\r\n'); // the text box drops these, so put them back when saving
  }

  const key = {};
  let saved, saving = false;
  const box = h('textarea', { value: text, spellcheck: !!currentLook().spelling, 'aria-label': 'Text', 'data-autofocus': '' });
  saved = box.value;
  const status = h('span.grow', {});
  const name = () => path?.split('/').at(-1) ?? 'Untitled.txt';
  const refresh = () => {
    const dirty = box.value !== saved;
    dirty ? unsaved.add(key) : unsaved.delete(key);
    win.setTitle(`${dirty ? '• ' : ''}${name()}`);
    saveBtn.disabled = !dirty && !!path;
    past.hidden = !path;
    status.textContent = saving ? 'Saving…' : dirty ? 'Not saved' : path ? `Saved in ${path.split('/').slice(0, -1).join('/') || 'Home'}` : 'New file';
  };

  async function save() {
    if (saving) return false;
    const target = path;
    let to = target;
    if (!to) {
      const n = await promptBox({ title: 'Save in Documents as', value: 'Untitled.txt', button: 'Save', selectStem: true });
      if (!n) return false;
      to = join('Documents', n);
    }
    const value = box.value;
    const blob = new Blob([crlf ? value.replace(/\n/g, '\r\n') : value]);
    const write = (opts) => api.save(to, blob, target ? { overwrite: true, ...opts } : {});
    saving = true;
    refresh();
    try {
      let r;
      try {
        r = await write({ ifMtime: mtime });
      } catch (e) {
        if (e.status !== 409 || !target) throw e;
        const yes = await confirmBox({
          title: 'Replace the newer version?', text: `“${name()}” was changed somewhere else since you opened it. Saving replaces those changes.`,
          buttons: [{ label: 'Replace', value: true, danger: true }],
        });
        if (!yes) return false;
        r = await write({});
      }
      path = r.path;
      mtime = r.mtime;
      saved = value;
      filesChanged();
      return true;
    } catch (e) {
      toast(`Couldn’t save: ${e.message}`, { error: true });
      return false;
    } finally {
      saving = false;
      refresh();
    }
  }

  const saveBtn = h('button.primary', { type: 'button', onclick: save }, 'Save');
  const past = iconButton('backup', 'Earlier versions', async () => {
    if (box.value !== saved && !(await save())) return;
    if (!(await openHistory({ path, name: name() }))) return;
    await attempt(async () => {
      const r = await api.raw(path);
      mtime = r.headers.get('x-mtime');
      const now = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await r.arrayBuffer());
      crlf = now.includes('\r\n');
      box.value = now;
      saved = box.value;
      refresh();
    });
  });
  const wrap = h('input', { type: 'checkbox', checked: true, onchange: () => box.classList.toggle('nowrap', !wrap.checked) });
  box.addEventListener('input', () => refresh());
  const content = h('div.editor', {}, h('div.toolbar', {}, status, h('label', {}, wrap, 'Wrap lines'), past, saveBtn), box);
  content.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  });
  const win = openWindow({
    state: () => path, title: name(), app: 'editor', pic: 'text', width: 720, height: 520, content,
    canClose: async () => {
      if (box.value === saved) return true;
      const what = await confirmBox({
        title: `Save changes to “${name()}”?`,
        buttons: [{ label: 'Don’t save', value: 'drop', danger: true }, { label: 'Save', value: 'save' }],
      });
      return what === 'drop' || (what === 'save' && save());
    },
    onClose: () => unsaved.delete(key),
  });
  box.setSelectionRange(0, 0);
  refresh();
}
