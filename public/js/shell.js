// The menu bar along the top and the Dock along the bottom.
import { h, picture, icon, iconButton, menu, menuAnchor, dismissMenu } from './ui.js';
import { windows, activeWindow, windowName, goSpace, currentSpace, spaceCount } from './wm.js';
import { currentLook, calm, dockHides } from './wallpaper.js';
import { saveLook } from './prefs.js';
import { dateText } from './dates.js';
import { overview } from './overview.js';
import { panel, controlPanel, lock } from './control.js';
import { noticePanel, quiet } from './notify.js';
import { restartServer, shutDownServer, signOut } from './power.js';

const DEFAULT_DOCK = ['files', 'notes', 'photos', 'music', 'calendar', 'tasks', 'assistant', 'store', 'settings'];

/** getApps() lists every app; it changes as apps are installed and removed. */
export function startShell(getApps, toggleSearch) {
  const app = (id) => getApps().find((a) => a.id === id) ?? { id, name: 'App' };
  menuBar(app, toggleSearch);
  dock(getApps, app);
  window.addEventListener('apps-changed', () => window.dispatchEvent(new Event('windows-changed')));
  window.dispatchEvent(new Event('windows-changed'));
}

const canOpenMore = (a) => !!a.run && !a.one && !a.id.startsWith('app:link-');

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

  const clock = h('button.clock', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Today and notifications', onclick: () => panel(clock, 'Notifications', noticePanel) });
  const control = iconButton('sliders', 'Control Centre', () => panel(control, 'Control Centre', controlPanel));
  const MAX_SPACES = 6;
  const spaces = button('1', () => {
    const n = spaceCount(), w = win();
    return [
      ...Array.from({ length: n }, (_, i) => ({ label: `${i === currentSpace() ? '✓ ' : ''}Desktop ${i + 1}`, run: () => goSpace(i) })),
      null,
      { label: 'New desktop', disabled: n >= MAX_SPACES, run: () => { saveLook({ spaces: n + 1 }); goSpace(n); } },
      n > 1 && { label: 'Remove last desktop', run: () => saveLook({ spaces: n - 1 }) },
      n > 1 && w && null,
      ...(n > 1 && w ? Array.from({ length: n }, (_, i) => i !== currentSpace() && { label: `Move “${w.title.slice(0, 30)}” to Desktop ${i + 1}`, run: () => w.send(i) }) : []),
    ].filter((i) => i !== false && i !== undefined);
  }, { className: 'spaces', title: 'Desktops', 'aria-label': 'Desktops' });
  const drawSpaces = () => spaces.replaceChildren(spaceCount() > 1 ? h('span.space-dots', {}, Array.from({ length: spaceCount() }, (_, i) => h('i', { className: i === currentSpace() ? 'on' : '' }))) : icon('desktop'));
  for (const e of ['windows-changed', 'look-changed']) window.addEventListener(e, drawSpaces);
  drawSpaces();
  const still = h('span.quiet', { title: 'Do Not Disturb is on' }, icon('moon'));
  const battery = h('span.battery', {});
  // Only some browsers say how the battery is doing.
  navigator.getBattery?.().then((b) => {
    const show = () => {
      const text = `${Math.round(b.level * 100)}%`;
      battery.replaceChildren(text, icon('battery'));
      battery.title = `Battery ${text}${b.charging ? ', charging' : ''}`;
      battery.hidden = currentLook().hideBattery || (b.level === 1 && b.charging);
    };
    show();
    for (const e of ['levelchange', 'chargingchange']) b.addEventListener(e, show);
    window.addEventListener('look-changed', show);
  }).catch(() => {});

  const tick = () => {
    const d = new Date();
    const { clockSeconds, clockNoDate } = currentLook();
    const time = dateText(d, { hour: 'numeric', minute: '2-digit', ...(clockSeconds && { second: '2-digit' }) });
    const text = innerWidth > 700 && !clockNoDate ? `${dateText(d, { weekday: 'short', month: 'short', day: 'numeric' })}  ${time}` : time;
    if (clock.textContent !== text) clock.textContent = text;
    still.hidden = !quiet();
  };
  tick();
  setInterval(tick, 1000);
  window.addEventListener('look-changed', tick);

  const search = iconButton('search', 'Search (⌘K or Ctrl+K)', () => toggleSearch());
  search.classList.add('search-btn');
  bar.append(
    button(h('img.mark', { src: '/favicon.svg', alt: '' }), () => [
      { label: 'Settings…', run: app('settings').run }, null,
      { label: 'Lock Screen', run: lock }, { label: 'Restart Server…', run: restartServer }, { label: 'Shut Down Server…', run: shutDownServer },
      null, { label: 'Sign Out', run: signOut },
    ], { 'aria-label': 'Server menu' }),
    name,
    button('File', () => [
      { label: `New ${app(win()?.app ?? 'files').name} Window`, disabled: !canOpenMore(app(win()?.app ?? 'files')), run: () => app(win()?.app ?? 'files').run(true) },
      (win()?.app ?? 'files') !== 'files' && { label: 'New Files Window', run: app('files').run },
      { label: 'New Text File', run: app('editor').run },
      null,
      { label: 'Close Window', disabled: !win(), run: () => win()?.close() },
    ].filter((i) => i !== false)),
    button('Window', () => [
      { label: 'Show All Windows', run: overview }, null,
      { label: 'Minimise', disabled: !win(), run: () => win()?.minimise() },
      { label: 'Zoom', disabled: !win(), run: () => win()?.toggleZoom() },
      { label: 'Left Half', disabled: !win(), run: () => win()?.setMode('left') },
      { label: 'Right Half', disabled: !win(), run: () => win()?.setMode('right') },
      windows().length > 0 && null,
      ...windows().map((w) => ({ label: `${w === win() ? '✓ ' : ''}${windowName(w)}`, run: () => w.focus() })),
    ].filter((i) => i !== false), { className: 'window-menu' }),
    h('span.space', {}), h('span', { id: 'menu-extras' }), iconButton('windows', 'Show all windows', overview), spaces, still, battery, search, control, clock);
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
    const size = innerWidth <= 700 ? 48 : currentLook().dockSize ?? 48;
    const grow = currentLook().dockGrow ?? 0.45;
    const kids = [...el.children];
    const widths = kids.map((k) => (k.tagName === 'HR' ? 13 : size + 8));
    let x = innerWidth / 2 - widths.reduce((a, b) => a + b, 0) / 2;
    kids.forEach((k, i) => {
      const d = pointerX === null ? Infinity : Math.abs(pointerX - (x + widths[i] / 2));
      x += widths[i];
      k.style.setProperty('--s', d < 130 ? 1 + grow * Math.cos((d / 130) * (Math.PI / 2)) : 1);
    });
  };
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || calm() || innerWidth <= 900) return;
    pointerX = e.clientX;
    magnify();
  });
  // A hidden Dock comes back when the pointer reaches the bottom edge.
  let hide;
  const edge = h('div', { id: 'dock-edge', onpointerenter: () => { clearTimeout(hide); el.classList.add('show'); } });
  el.before(edge);
  el.addEventListener('pointerenter', () => clearTimeout(hide));
  el.addEventListener('pointerleave', () => {
    pointerX = null;
    magnify();
    if (dockHides()) hide = setTimeout(() => el.classList.remove('show'), 400);
  });

  const item = (label, pic, onclick, running) =>
    h('button', { type: 'button', className: `dock-item${running ? ' running' : ''}`, 'aria-label': label, onclick }, picture(pic));
  const click = (a) => {
    const mine = windows().filter((w) => w.app === a.id);
    if (!mine.length) return a.run?.();
    const open = mine.filter((w) => !w.minimised && (w.space === currentSpace() || !mine.some((x) => !x.minimised && x.space === currentSpace())));
    if (!open.length) return mine.at(-1).focus();
    open.sort((p, q) => p.el.style.zIndex - q.el.style.zIndex);
    // Already in it: go round its windows, one with each click. Otherwise bring all of them forward, keeping their order.
    if (activeWindow()?.app === a.id) open[0].focus();
    else open.forEach((w) => w.focus());
  };
  const pins = () => currentLook().dock ?? DEFAULT_DOCK;
  const pinMenu = (a, x, y) => {
    const pinned = pins().includes(a.id);
    const mine = windows().filter((w) => w.app === a.id);
    menu(x, y, [
      ...mine.map((w) => ({ label: `${w === activeWindow() ? '✓ ' : ''}${windowName(w)}`, run: () => w.focus() })),
      mine.length > 0 && null,
      !mine.length && a.run && { label: 'Open', run: () => a.run() },
      mine.length > 0 && canOpenMore(a) && { label: 'New Window', run: () => a.run(true) },
      a.run && a.id !== 'trash' && {
        label: pinned ? 'Remove from Dock' : 'Keep in Dock',
        run: () => { saveLook({ dock: pinned ? pins().filter((p) => p !== a.id) : [...pins(), a.id] }); draw(); },
      },
      mine.length > 0 && { label: 'Quit', run: async () => { for (const w of mine) await w.close(); } },
    ].filter((i) => i !== false && i !== undefined));
  };
  const draw = () => {
    const apps = getApps();
    const all = windows();
    const running = (a) => all.some((w) => w.app === a.id);
    const icon = (a) => {
      const b = item(a.name, a.pic ?? a.id, () => click(a), running(a));
      const n = Math.min(3, all.filter((w) => w.app === a.id).length);
      if (n > 1) b.append(h('i', { className: `more-dots n${n}` }));
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); pinMenu(a, e.clientX, e.clientY - 110 - 30 * all.filter((w) => w.app === a.id).length); });
      return b;
    };
    const pinned = pins().map((id) => apps.find((a) => a.id === id)).filter(Boolean);
    el.replaceChildren(
      item('All apps', 'launchpad', () => launchpad(getApps, pinMenu)),
      ...pinned.map(icon),
      ...apps.filter((a) => a.id !== 'trash' && running(a) && !pinned.includes(a)).map(icon),
      h('hr'),
      ...all.filter((w) => w.minimised).map((w) => item(windowName(w), w.pic, () => w.focus())),
      icon(app('trash')));
    magnify();
  };
  window.addEventListener('windows-changed', draw);
  window.addEventListener('look-changed', draw);
  el.hidden = false;
}
