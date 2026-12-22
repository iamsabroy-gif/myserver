import { Doc } from './api.js';
import { h, iconButton, attempt, promptBox, confirmBox } from './ui.js';
import { openWindow } from './wm.js';
import { dateText } from './dates.js';

export const doc = new Doc('tasks', { lists: [{ id: 'default', name: 'My tasks' }], tasks: [] });
export const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const dueText = (k) => dateText(new Date(`${k}T12:00`), { weekday: 'short', month: 'short', day: 'numeric', year: k.startsWith(today().slice(0, 4)) ? undefined : 'numeric' });

let win = null;
export function openTasks() {
  if (win) return win.focus();
  let view = 'all'; // 'all', 'today' or a list's id
  const side = h('aside.places', {});
  const heading = h('strong.heading', {});
  const items = h('div.tasks', {});
  const change = (fn) => attempt(() => doc.update(fn));
  const on = (id, fn) => change((d) => { const t = d.tasks.find((x) => x.id === id); if (t) fn(t); });

  const text = h('input', { placeholder: 'Add a task', 'aria-label': 'Add a task', maxLength: 500, required: true, 'data-autofocus': '' });
  const due = h('input.due', { type: 'date', 'aria-label': 'Due date' });
  const form = h('form.add', {
    onsubmit: async (e) => {
      e.preventDefault();
      const t = { id: crypto.randomUUID(), text: text.value.trim(), due: due.value || (view === 'today' ? today() : ''), done: false };
      if (!t.text) return;
      form.reset();
      await change((d) => {
        t.list = d.lists.some((l) => l.id === view) ? view : d.lists[0].id;
        d.tasks.push(t);
      });
    },
  }, text, due, h('button.primary', {}, 'Add'));

  const row = (t) => h('div', { className: `task-row${t.done ? ' done' : ''}` },
    h('input', { type: 'checkbox', checked: t.done, 'aria-label': t.text, onchange: () => on(t.id, (x) => { x.done = !x.done; }) }),
    h('input.task-text', { value: t.text, 'aria-label': 'Task', onchange: (e) => { const v = e.target.value.trim(); if (v) on(t.id, (x) => { x.text = v; }); else e.target.value = t.text; } }),
    t.due && !t.done && h('span', { className: `due-tag${t.due < today() ? ' late' : ''}` }, t.due === today() ? 'Today' : dueText(t.due)),
    h('input.due', { type: 'date', value: t.due, 'aria-label': 'Due date', onchange: (e) => on(t.id, (x) => { x.due = e.target.value; }) }),
    iconButton('close', 'Delete task', () => change((d) => { d.tasks = d.tasks.filter((x) => x.id !== t.id); })));

  const draw = () => {
    const { lists, tasks } = doc.data;
    const inView = (v) => (t) => (v === 'all' ? true : v === 'today' ? t.due && t.due <= today() : t.list === v);
    if (!['all', 'today'].includes(view) && !lists.some((l) => l.id === view)) view = 'all';
    const nav = (id, name) => h('button', { type: 'button', className: id === view ? 'here' : '', onclick: () => { view = id; draw(); } }, h('span.grow-name', {}, name), h('small', {}, String(tasks.filter((t) => !t.done).filter(inView(id)).length)));
    side.replaceChildren(nav('today', 'Today'), nav('all', 'All'), h('small.head', {}, 'Lists'), ...lists.map((l) => nav(l.id, l.name)),
      h('button', { type: 'button', onclick: newList }, '+ New list'));
    const list = lists.find((l) => l.id === view);
    heading.textContent = list?.name ?? (view === 'today' ? 'Today' : 'All tasks');
    removeList.hidden = !list || lists.length === 1;
    const mine = tasks.filter(inView(view));
    const open = mine.filter((t) => !t.done).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
    const done = mine.filter((t) => t.done);
    const wasOpen = items.querySelector('details')?.open;
    items.replaceChildren(...open.map(row), ...(open.length ? [] : [h('p.empty', {}, 'Nothing to do here.')]),
      ...(done.length ? [h('details', { open: wasOpen ?? false }, h('summary', {}, `Done (${done.length})`), done.map(row))] : []));
  };
  async function newList() {
    const name = await promptBox({ title: 'New list', button: 'Create' });
    if (!name) return;
    const id = crypto.randomUUID();
    view = id;
    await change((d) => { d.lists.push({ id, name }); });
  }
  const removeList = iconButton('trash', 'Delete this list', async () => {
    const id = view;
    if (await confirmBox({ title: 'Delete this list and its tasks?', buttons: [{ label: 'Delete', value: true, danger: true }] })) {
      change((d) => { d.lists = d.lists.filter((l) => l.id !== id); d.tasks = d.tasks.filter((t) => t.list !== id); });
    }
  });

  const handle = h('div.toolbar', {}, heading, removeList);
  doc.addEventListener('change', draw);
  window.addEventListener('region-changed', draw);
  win = openWindow({
    title: 'Tasks', app: 'tasks', width: 740, height: 500, handle,
    content: h('div.split', {}, side, handle, h('div.pane', {}, form, items)),
    onClose: () => { win = null; doc.removeEventListener('change', draw); window.removeEventListener('region-changed', draw); },
  });
  draw();
  attempt(() => doc.load());
}
