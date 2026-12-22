import { api, formatSize } from './api.js';
import { h, attempt, toast } from './ui.js';
import { openWindow } from './wm.js';
import { WALLPAPERS, applyLook, currentLook, drawWallpaper } from './wallpaper.js';

export async function saveLook(change) {
  const next = { ...currentLook(), ...change };
  applyLook(next);
  window.dispatchEvent(new Event('look-changed'));
  await attempt(() => api.put('/api/settings', next));
}

let win = null;
export function openSettings() {
  if (win) return win.focus();
  const walls = h('div.walls', {}, Object.entries(WALLPAPERS).map(([id, w]) => {
    const c = h('canvas');
    drawWallpaper(c, id, 150, 90);
    return h('button.wall', { type: 'button', 'data-id': id, onclick: () => saveLook({ wallpaper: id, image: null }) }, c, w.name);
  }));
  const themes = h('div.segmented', { role: 'group', 'aria-label': 'Theme' }, ['auto', 'light', 'dark'].map((t) =>
    h('button', { type: 'button', 'data-theme-id': t, onclick: () => saveLook({ theme: t }) }, { auto: 'Match device', light: 'Light', dark: 'Dark' }[t])));
  const paint = () => {
    const l = currentLook();
    for (const b of walls.children) b.setAttribute('aria-pressed', !l.image && b.dataset.id === l.wallpaper);
    for (const b of themes.children) b.setAttribute('aria-pressed', b.dataset.themeId === (l.theme ?? 'auto'));
  };
  paint();
  window.addEventListener('look-changed', paint);

  const meter = h('progress', { max: 1, value: 0, 'aria-label': 'Disk space used' });
  const space = h('p', {}, '…');
  attempt(() => api.get('/api/disk')).then((d) => {
    if (!d) return;
    meter.value = 1 - d.free / d.total;
    space.textContent = `${formatSize(d.free)} free of ${formatSize(d.total)} on the server’s disk`;
  });

  const field = (label, autocomplete, minLength) => h('input', { type: 'password', required: true, autocomplete, minLength, 'aria-label': label, placeholder: label });
  const current = field('Current password', 'current-password', 1);
  const next = field('New password (10 characters or more)', 'new-password', 10);
  const form = h('form.stack', {
    onsubmit: async (e) => {
      e.preventDefault();
      const ok = await attempt(() => api.post('/api/password', { current: current.value, password: next.value }));
      if (!ok) return;
      form.reset();
      toast('Password changed. Your other devices have been signed out.');
    },
  }, h('input', { type: 'text', autocomplete: 'username', value: 'me', hidden: true }), current, next, h('button', {}, 'Change password'));

  win = openWindow({
    title: 'Settings', pic: 'settings', width: 600, height: 620,
    onClose: () => { win = null; window.removeEventListener('look-changed', paint); },
    content: h('div.settings', {},
      h('h2', {}, 'Wallpaper'), h('p', {}, 'Each one brings its own accent colour. To use a photo, right-click it in Files and choose “Use as wallpaper”.'), walls,
      h('h2', {}, 'Theme'), themes,
      h('h2', {}, 'Storage'), meter, space,
      h('h2', {}, 'Password'), form),
  });
}
