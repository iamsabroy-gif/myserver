// The menu bar along the top and the Dock along the bottom.
import { api } from './api.js';
import { h, picture, iconButton, attempt, menu, menuAnchor, dismissMenu } from './ui.js';
import { windows, activeWindow } from './wm.js';
import { currentLook } from './wallpaper.js';
import { saveLook } from './settings.js';

const DEFAULT_DOCK = ['files', 'notes', 'photos', 'music', 'calendar', 'tasks', 'assistant', 'store', 'settings'];

/** getApps() lists every app; it changes as apps are installed and removed. */
export function startShell(getApps, toggleSearch) {
  const app = (id) => getApps().find((a) => a.id === id) ?? { id, name: 'App' };
  menuBar(app, toggleSearch);
  dock(getApps, app);
  window.addEventListener('apps-changed', () => window.dispatchEvent(new Event('windows-changed')));
  window.dispatchEvent(new Event('windows-changed'));
}

function menuBar(app, toggleSearch) {
  const bar = document.getElementById('menubar');
  const button = (label, items, props = {}) => {
    const open = () => {
      const r = b.getBoundingClientRect();
      menu(r.left, r.bottom + 4, items(), b);
    };
    const b = h('button', {
      type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', ...props,
      onclick: () => (menuAnchor() === b ? dismissMenu() : open()),
      // With one menu open, moving along the bar switches between them.
      onpointerenter: (e) => { if (e.pointerType === 'mouse' && menuAnchor() && menuAnchor() !== b) open(); },
    }, label);
    return b;
  };
  const signOut = async () => { if (await attempt(() => api.post('/api/logout'))) location.reload(); };
  const win = activeWindow;

  const name = button('Files', () => {
    const id = win()?.app ?? 'files';
    const mine = windows().filter((w) => w.app === id);
    return [
      { label: `Hide ${app(id).name}`, disabled: !mine.some((w) => !w.minimised), run: () => mine.forEach((w) => !w.minimised && w.minimise()) },
      // One at a time: each may stop to ask about unsaved changes.
      { label: `Quit ${app(id).name}`, disabled: !mine.length, run: async () => { for (const w of mine) await w.close(); } },
    ];
  }, { className: 'app-name' });

  const clock = h('time.clock', {});
  const tick = () => {
    const d = new Date();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    clock.textContent = innerWidth > 700 ? `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}  ${time}` : time;
  };
  tick();
  setInterval(tick, 5000);

  const search = iconButton('search', 'Search (⌘K or Ctrl+K)', () => toggleSearch());
  search.classList.add('search-btn');
  bar.append(
    button(h('img.mark', { src: '/favicon.svg', alt: '' }), () => [
      { label: 'Settings…', run: app('settings').run }, null, { label: 'Sign Out', run: signOut },
    ], { 'aria-label': 'Server menu' }),
    name,
    button('File', () => [
      { label: 'New Files Window', run: app('files').run },
      { label: 'New Text File', run: app('editor').run },
      null,
      { label: 'Close Window', disabled: !win(), run: () => win()?.close() },
    ]),
    button('Window', () => [
      { label: 'Minimise', disabled: !win(), run: () => win()?.minimise() },
      { label: 'Zoom', disabled: !win(), run: () => win()?.toggleZoom() },
      { label: 'Left Half', disabled: !win(), run: () => win()?.setMode('left') },
      { label: 'Right Half', disabled: !win(), run: () => win()?.setMode('right') },
      windows().length > 0 && null,
      ...windows().map((w) => ({ label: `${w === win() ? '✓ ' : ''}${w.title}`, run: () => w.focus() })),
    ].filter((i) => i !== false), { className: 'window-menu' }),
    h('span.space', {}), h('span', { id: 'menu-extras' }), search, clock);
  window.addEventListener('windows-changed', () => { name.textContent = app(win()?.app ?? 'files').name; });
  bar.hidden = false;
}

/** Every app on one screen. */
function launchpad(getApps, pinMenu) {
  const before = document.activeElement;
  const el = h('div.launchpad', { role: 'dialog', 'aria-label': 'All apps', tabIndex: -1 });
  const close = () => { el.remove(); before?.focus?.({ preventScroll: true }); };
  el.append(h('div.launch-grid', {}, getApps().filter((a) => a.run && a.id !== 'trash').map((a) =>
    h('button', {
      type: 'button',
      onclick: () => { close(); a.run(); },
      oncontextmenu: (e) => { e.preventDefault(); pinMenu(a, e.clientX, e.clientY); },
    }, picture(a.pic ?? a.id), h('span', {}, a.name)))));
  el.addEventListener('click', (e) => !e.target.closest('button') && close());
  el.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  document.body.append(el);
  el.querySelector('button').focus();
}

function dock(getApps, app) {
  const el = document.getElementById('dock');
  let pointerX = null;

  // Icons swell under the pointer. Distances are measured on the Dock at its
  // resting size, otherwise the icons chase the pointer and jitter.
  const magnify = () => {
    const kids = [...el.children];
    const widths = kids.map((k) => (k.tagName === 'HR' ? 13 : 56));
    let x = innerWidth / 2 - widths.reduce((a, b) => a + b, 0) / 2;
    kids.forEach((k, i) => {
      const d = pointerX === null ? Infinity : Math.abs(pointerX - (x + widths[i] / 2));
      x += widths[i];
      k.style.setProperty('--s', d < 130 ? 1 + 0.45 * Math.cos((d / 130) * (Math.PI / 2)) : 1);
    });
  };
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || still.matches || innerWidth <= 900) return;
    pointerX = e.clientX;
    magnify();
  });
  el.addEventListener('pointerleave', () => { pointerX = null; magnify(); });

  const item = (label, pic, onclick, running) =>
    h('button', { type: 'button', className: `dock-item${running ? ' running' : ''}`, 'aria-label': label, onclick }, picture(pic));
  const click = (a) => {
    const mine = windows().filter((w) => w.app === a.id);
    if (!mine.length) return a.run?.();
    const open = mine.filter((w) => !w.minimised);
    if (!open.length) return mine.at(-1).focus();
    // Bring all of the app's windows forward, keeping their order.
    open.sort((p, q) => p.el.style.zIndex - q.el.style.zIndex).forEach((w) => w.focus());
  };
  const pins = () => currentLook().dock ?? DEFAULT_DOCK;
  const pinMenu = (a, x, y) => {
    const pinned = pins().includes(a.id);
    const mine = windows().filter((w) => w.app === a.id);
    menu(x, y, [
      a.run && { label: 'Open', run: a.run },
      a.run && a.id !== 'trash' && {
        label: pinned ? 'Remove from Dock' : 'Keep in Dock',
        run: () => { saveLook({ dock: pinned ? pins().filter((p) => p !== a.id) : [...pins(), a.id] }); draw(); },
      },
      mine.length > 0 && { label: 'Quit', run: async () => { for (const w of mine) await w.close(); } },
    ].filter(Boolean));
  };
  const draw = () => {
    const apps = getApps();
    const all = windows();
    const running = (a) => all.some((w) => w.app === a.id);
    const icon = (a) => {
      const b = item(a.name, a.pic ?? a.id, () => click(a), running(a));
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); pinMenu(a, e.clientX, e.clientY - 110); });
      return b;
    };
    const pinned = pins().map((id) => apps.find((a) => a.id === id)).filter(Boolean);
    el.replaceChildren(
      item('All apps', 'launchpad', () => launchpad(getApps, pinMenu)),
      ...pinned.map(icon),
      ...apps.filter((a) => a.id !== 'trash' && running(a) && !pinned.includes(a)).map(icon),
      h('hr'),
      ...all.filter((w) => w.minimised).map((w) => item(w.title, w.pic, () => w.focus())),
      icon(app('trash')));
    magnify();
  };
  window.addEventListener('windows-changed', draw);
  window.addEventListener('look-changed', draw);
  el.hidden = false;
}
