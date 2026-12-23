// Notes: Markdown files in the Notes folder, saved as you type.
import { api, filesChanged } from './api.js';
import { h, iconButton, attempt, toast, confirmBox, snippet } from './ui.js';
import { openHistory } from './history.js';
import { openWindow, appWindow } from './wm.js';
import { markdown } from './markdown.js';
import { unsaved } from './apps.js';
import { dateText } from './dates.js';
import { currentLook } from './wallpaper.js';

const DIR = 'Notes';
const file = (title) => `${DIR}/${title}.md`;
const clean = (t) => t.replace(/[/\\\0]/g, '-').replace(/^\.+/, '').trim().slice(0, 120);

export const openNotes = appWindow('notes', async () => {
  let win;
  let notes = [];
  let note = null; // {title, mtime, saved}
  let timer;
  let saving = Promise.resolve(true);
  let reading = true;

  const list = h('div.side-list', { role: 'list' });
  const filter = h('input', { type: 'search', placeholder: 'Search notes', 'aria-label': 'Search notes', oninput: () => { inside = new Map(); drawList(); clearTimeout(looking); looking = setTimeout(lookInside, 250); } });
  let inside = new Map(), looking; // path → where the words are, for notes that contain them
  const title = h('input.note-title', { 'aria-label': 'Title', placeholder: 'Title', onchange: () => rename() });
  const box = h('textarea', { 'aria-label': 'Note', placeholder: 'Start writing…', spellcheck: currentLook().spelling !== false, 'data-autofocus': '' });
  const page = h('div.prose', { ondblclick: (e) => !e.target.closest('input, a') && setReading(false) });
  const state = h('span.grow', {});
  const toggle = h('button', { type: 'button', onclick: () => setReading(!reading) });

  /** Put marks around the selection, or at the start of each selected line. */
  const wrap = (mark) => {
    const { selectionStart: a, selectionEnd: b, value } = box;
    box.setRangeText(mark + value.slice(a, b) + mark, a, b);
    box.setSelectionRange(a + mark.length, b + mark.length);
    changed();
  };
  const prefix = (mark) => {
    const { selectionStart: a, selectionEnd: b, value } = box;
    const from = value.lastIndexOf('\n', a - 1) + 1;
    const text = value.slice(from, b).split('\n').map((l) => (l.startsWith(mark) ? l.slice(mark.length) : mark + l)).join('\n');
    box.setRangeText(text, from, b, 'end');
    changed();
  };
  const tools = h('span.tools', {},
    iconButton('heading', 'Heading', () => prefix('## ')), iconButton('bold', 'Bold (⌘B)', () => wrap('**')), iconButton('italic', 'Italic (⌘I)', () => wrap('*')),
    iconButton('list', 'List', () => prefix('- ')), iconButton('check', 'Checklist', () => prefix('- [ ] ')));
  tools.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the selection
  const remove = iconButton('trash', 'Move note to Trash', () => trash());
  const editor = h('div.note', { hidden: true }, h('div.toolbar', {}, tools, state, iconButton('backup', 'Earlier versions', versions), toggle, remove), title, box, page);
  const blank = h('p.empty', {}, 'Choose a note, or make a new one.');

  const dirty = () => note && box.value !== note.saved;
  const status = (t) => { state.textContent = t; };

  function setReading(on) {
    reading = on;
    if (on) {
      page.replaceChildren(...(box.value.trim() ? markdown(box.value, { onCheck: tick }) : [h('p.empty', {}, 'This note is empty. Double-click to write.')]));
    }
    page.hidden = !on;
    box.hidden = tools.hidden = on;
    toggle.textContent = on ? 'Edit' : 'Done';
    if (!on) box.focus();
  }
  function tick(line) {
    const lines = box.value.split('\n');
    lines[line] = lines[line].replace(/\[([ xX])\]/, (m, c) => (c === ' ' ? '[x]' : '[ ]'));
    box.value = lines.join('\n');
    changed();
  }
  function changed() {
    if (!note) return;
    unsaved.add(box);
    status('Saving…');
    clearTimeout(timer);
    timer = setTimeout(save, 700);
  }

  // Before locking, and again after signing in if that didn't work out.
  const saveNow = (e) => { if (dirty()) { const done = save(); e.detail?.push(done); } };
  // The same note in another window: show what was written there.
  const follow = ({ detail: d }) => {
    if (d.from === box || d.title !== note?.title || dirty()) return;
    box.value = d.value;
    Object.assign(note, { mtime: d.mtime, saved: box.value });
    if (reading) setReading(true);
  };
  window.addEventListener('note-saved', follow);
  window.addEventListener('before-lock', saveNow);
  window.addEventListener('signed-in', saveNow);
  /** Save if needed. Saves run one after another; resolves to whether all is saved. */
  function save() {
    clearTimeout(timer);
    const n = note;
    saving = saving.then(async () => {
      if (!n || n !== note || !dirty()) return true;
      const value = box.value;
      const put = (path, opts) => api.save(path, new Blob([value]), opts);
      try {
        let r;
        try {
          r = await put(file(n.title), { overwrite: true, ifMtime: n.mtime, auto: true });
        } catch (e) {
          if (e.status !== 409) throw e;
          // Someone else changed it. Keep both versions rather than choosing one.
          r = await put(file(`${n.title} (my copy)`), {});
          n.title = r.name.replace(/\.md$/, '');
          title.value = n.title;
          toast('This note was also changed somewhere else, so yours was saved as a copy');
          load();
        }
        n.mtime = r.mtime;
        n.saved = value;
        window.dispatchEvent(new CustomEvent('note-saved', { detail: { from: box, title: n.title, value, mtime: r.mtime } }));
        if (!dirty()) unsaved.delete(box);
        status('Saved');
        return true;
      } catch (e) {
        status(`Not saved: ${e.message}`);
        return false;
      }
    });
    return saving;
  }

  async function leave() {
    if (!dirty() || (await save())) return true;
    return !!(await confirmBox({ title: 'This note couldn’t be saved', text: 'If you go on, your latest changes to it are lost.', buttons: [{ label: 'Lose changes', value: true, danger: true }] }));
  }

  async function open(item, edit = false) {
    if (!(await leave())) return;
    await attempt(async () => {
      const r = await api.raw(item.path);
      const text = await r.text();
      box.value = text;
      note = { title: item.name.replace(/\.md$/, ''), mtime: r.headers.get('x-mtime'), saved: box.value };
      unsaved.delete(box);
      title.value = note.title;
      status('');
      win?.setTitle(note.title);
      editor.hidden = false;
      blank.hidden = true;
      content.classList.add('has-note');
      setReading(!edit);
      drawList();
    });
  }
  async function rename() {
    const to = clean(title.value);
    if (!note || !to || to === note.title) { title.value = note?.title ?? ''; return; }
    if (!(await save())) return;
    const ok = await attempt(() => api.post('/api/move', { from: file(note.title), to: file(to) }));
    if (ok) { note.title = to; win?.setTitle(to); }
    title.value = note.title;
    filesChanged();
  }
  async function create() {
    if (!(await leave())) return;
    const made = await attempt(() => api.save(file('New note'), new Blob([])));
    if (!made) return;
    await load();
    await open(made, true);
    title.focus();
    title.select();
  }
  async function versions() {
    if (!(await save())) return;
    const item = { path: file(note.title), name: `${note.title}.md` };
    if (await openHistory(item)) open(item);
  }
  async function trash() {
    if (!(await save())) return;
    const path = file(note.title);
    if (!(await attempt(() => api.post('/api/trash', { paths: [path] })))) return;
    close();
    toast('Note moved to Trash');
    filesChanged();
  }
  function close() {
    note = null;
    win?.setTitle('Notes');
    unsaved.delete(box);
    editor.hidden = true;
    blank.hidden = false;
    content.classList.remove('has-note');
  }

  function drawList() {
    const want = filter.value.trim().toLowerCase();
    const shown = notes.filter((n) => n.name.toLowerCase().includes(want) || inside.has(n.path));
    list.replaceChildren(...shown.map((n) => h('button', {
      type: 'button', className: note && n.path === file(note.title) ? 'here' : '', onclick: () => open(n),
    }, h('strong', {}, n.name.replace(/\.md$/, '')), h('small', {}, inside.has(n.path) ? snippet(inside.get(n.path)) : dateText(n.mtime, { month: 'short', day: 'numeric', year: 'numeric' })))),
    ...(shown.length ? [] : [h('p.empty', {}, want ? 'Nothing found.' : 'No notes yet.')]));
  }
  async function lookInside() {
    const want = filter.value.trim();
    if (!want) return;
    const { found } = await api.searchText(want, `${DIR}/`).catch(() => ({ found: [] }));
    if (want !== filter.value.trim()) return;
    inside = new Map(found.map((f) => [f.path, f.snippet]));
    drawList();
  }
  async function load() {
    try {
      notes = (await api.list(DIR)).filter((n) => !n.dir && n.name.endsWith('.md')).sort((a, b) => b.mtime - a.mtime);
    } catch (e) {
      if (e.status !== 404) toast(e.message, { error: true });
      notes = [];
    }
    if (note && !dirty() && !notes.some((n) => n.path === file(note.title))) close();
    drawList();
  }

  box.addEventListener('input', changed);
  box.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && ['b', 'i', 's'].includes(k)) {
      e.preventDefault();
      if (k === 's') save(); else wrap(k === 'b' ? '**' : '*');
    }
    // Enter continues a list; Enter on an empty item ends it.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && box.selectionStart === box.selectionEnd) {
      const at = box.selectionStart;
      const from = box.value.lastIndexOf('\n', at - 1) + 1;
      const m = /^(\s*)([-*+]|(\d+)\.)( \[[ xX]\])? /.exec(box.value.slice(from, at));
      if (!m) return;
      e.preventDefault();
      if (from + m[0].length === at) box.setRangeText('', from, at, 'end');
      else box.setRangeText(`\n${m[1]}${m[3] ? `${+m[3] + 1}.` : m[2]}${m[4] ? ' [ ]' : ''} `, at, at, 'end');
      changed();
    }
  });

  const handle = h('div.toolbar', {}, h('strong.heading', {}, 'Notes'), iconButton('plus', 'New note', create));
  const content = h('div.split', {}, h('aside.places', {}, filter, list), handle,
    h('div.pane', {}, h('button.back', { type: 'button', onclick: async () => { if (await leave()) close(); } }, '‹ Notes'), blank, editor));
  window.addEventListener('files-changed', load);
  win = openWindow({
    title: 'Notes', app: 'notes', width: 880, height: 580, handle, content, canClose: leave,
    onClose: () => { window.removeEventListener('note-saved', follow); unsaved.delete(box); clearTimeout(timer); window.removeEventListener('files-changed', load); window.removeEventListener('before-lock', saveNow); window.removeEventListener('signed-in', saveNow); },
  });
  await load();
});
