// Wallpapers are drawn, not downloaded: soft waves, or contour maps of a random
// landscape. Each one also sets the accent colour used across the desktop.
import { rawUrl } from './api.js';

export const WALLPAPERS = {
  tide: {
    name: 'Tide', accent: ['#0a66d8', '#4da0ff'], from: '#0b1f5c', to: '#3b1d6e',
    waves: [['#1c4fc4', '#5a36c9'], ['#2f7bea', '#8a45d8'], ['#57a9f5', '#c457cf'], ['#8fcdf7', '#ee6fa6'], ['#ffd3a8', '#ff7d6b'], ['#ffb27a', '#e2477a']],
  },
  fjord: { name: 'Fjord', from: '#1b4c59', to: '#0c2630', line: '#8cc4bf', accent: ['#17697a', '#6fc0c4'], seed: 11 },
  dune: { name: 'Dune', from: '#ecd6b0', to: '#d6a56c', line: '#8f5128', accent: ['#9c4a18', '#eba772'], seed: 5, light: true },
  moss: { name: 'Moss', from: '#5c6f44', to: '#28382a', line: '#c7d39b', accent: ['#4c6a2c', '#abc67d'], seed: 23 },
  dusk: { name: 'Dusk', from: '#7d4f68', to: '#2a2746', line: '#f0b39b', accent: ['#8f3f63', '#eb9fb9'], seed: 42 },
  chalk: { name: 'Chalk', from: '#f1f3f0', to: '#d3dbd8', line: '#6d807e', accent: ['#33596a', '#9cc0d0'], seed: 77, light: true },
};

function landscape(seed) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 5; i++) rnd();
  const hills = Array.from({ length: 16 }, () => ({
    x: rnd() * 1.9, y: rnd() * 1.1, r: 0.1 + rnd() * 0.28, h: rnd() * 1.5 - 0.45, k: 0.5 + rnd(),
  }));
  return (x, y) => {
    // Bend the space a little so hills don't come out as perfect ovals.
    const u = x + 0.05 * Math.sin(y * 9 + seed) + 0.02 * Math.sin(y * 23);
    const v = y + 0.05 * Math.sin(x * 8 + seed) + 0.02 * Math.sin(x * 19);
    let t = 0;
    for (const p of hills) t += p.h * Math.exp(-((u - p.x) ** 2 * p.k + (v - p.y) ** 2 / p.k) / (p.r * p.r));
    return t;
  };
}

export function drawWallpaper(canvas, id, w, h) {
  const p = WALLPAPERS[id];
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  const g = c.createLinearGradient(0, 0, w * 0.6, h);
  g.addColorStop(0, p.from);
  g.addColorStop(1, p.to);
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);

  if (p.waves) {
    p.waves.forEach(([a, b], n) => {
      const y = (x) => h * (0.3 + n * 0.125 + 0.13 * Math.sin(x * (2.3 + n * 0.22) + n * 0.8 + 0.6) + 0.04 * Math.sin(x * 5.1 - n) - x * 0.12);
      const wave = c.createLinearGradient(0, h * 0.2, w, h);
      wave.addColorStop(0, a);
      wave.addColorStop(1, b);
      c.beginPath();
      c.moveTo(0, h);
      for (let i = 0; i <= 120; i++) c.lineTo((w * i) / 120, y(i / 120));
      c.lineTo(w, h);
      c.fillStyle = wave;
      c.shadowColor = 'rgb(8 10 50 / .35)';
      c.shadowBlur = h * 0.07 * dpr;
      c.fill();
    });
    c.shadowColor = 'transparent';
    return;
  }

  const cell = Math.max(2, Math.min(w, h) / 130);
  const scale = Math.max(h, w / 1.8);
  const f = landscape(p.seed);
  const nx = Math.ceil(w / cell) + 1, ny = Math.ceil(h / cell) + 1;
  const v = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[j * nx + i] = f((i * cell) / scale, (j * cell) / scale);

  c.strokeStyle = p.line;
  c.lineCap = 'round';
  for (let n = -14; n <= 30; n++) {
    const level = n * 0.075 + 0.001;
    const major = n % 5 === 0; // every fifth line heavier, as on a real map
    c.globalAlpha = major ? 0.5 : 0.22;
    c.lineWidth = major ? 1.3 : 0.8;
    c.beginPath();
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = v[j * nx + i], b = v[j * nx + i + 1], d = v[(j + 1) * nx + i], e = v[(j + 1) * nx + i + 1];
      const pts = [];
      const cut = (q, r) => (q < level) !== (r < level);
      const t = (q, r) => (level - q) / (r - q);
      if (cut(a, b)) pts.push([i + t(a, b), j]);
      if (cut(b, e)) pts.push([i + 1, j + t(b, e)]);
      if (cut(d, e)) pts.push([i + t(d, e), j + 1]);
      if (cut(a, d)) pts.push([i, j + t(a, d)]);
      for (let k = 0; k + 1 < pts.length; k += 2) {
        c.moveTo(pts[k][0] * cell, pts[k][1] * cell);
        c.lineTo(pts[k + 1][0] * cell, pts[k + 1][1] * cell);
      }
    }
    c.stroke();
  }
  c.globalAlpha = 1;
}

const canvas = document.getElementById('wallpaper');
let current = {};

/** Accent colours for light and dark. "auto" takes the wallpaper's own. */
export const ACCENTS = {
  blue: ['#0a66d8', '#4da0ff'], purple: ['#7a3fc0', '#c39bf0'], pink: ['#c02a74', '#f590bd'], red: ['#c5281f', '#ff9288'],
  orange: ['#a8500a', '#f7ab63'], green: ['#2a7336', '#83cd8c'], teal: ['#14707a', '#6fc6cc'], graphite: ['#5a5e68', '#b3b7c1'],
};
const FLAGS = { calm: 'calm', opaque: 'opaque', contrast: 'contrast', dockHide: 'dock-hides', dockNoDots: 'no-dots', emptyDesktop: 'empty-desktop' };

const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
export const calm = () => lessMotion.matches || !!current.calm;
const canHide = matchMedia('(min-width: 901px) and (hover: hover)'); // as in style.css
export const dockHides = () => !!current.dockHide && canHide.matches;

/** Put the settings that affect how things look into effect. Keys are listed in settings.js. */
export function applyLook(settings) {
  const id = Object.hasOwn(WALLPAPERS, settings.wallpaper) ? settings.wallpaper : 'tide';
  const drawn = !settings.image && (canvas.hidden || canvas.dataset.id !== id);
  current = { ...settings, wallpaper: id };
  const p = WALLPAPERS[id];
  const root = document.documentElement;
  const accent = Object.hasOwn(ACCENTS, settings.accent ?? '') ? ACCENTS[settings.accent] : p.accent;
  root.dataset.theme = settings.theme ?? 'auto';
  root.style.setProperty('--accent-l', accent[0]);
  root.style.setProperty('--accent-d', accent[1]);
  root.style.setProperty('--ds', `${settings.dockSize ?? 48}px`);
  root.classList.toggle('light-wall', !!p.light && !settings.image);
  for (const [key, name] of Object.entries(FLAGS)) root.classList.toggle(name, !!settings[key]);
  document.title = settings.serverName || 'myserver';
  document.body.style.backgroundImage = settings.image ? `url("${rawUrl(settings.image)}")` : '';
  document.body.style.backgroundSize = settings.imageFit === 'contain' ? 'contain' : 'cover';
  document.body.style.backgroundRepeat = 'no-repeat';
  canvas.hidden = !!settings.image;
  if (drawn) {
    canvas.dataset.id = id;
    drawWallpaper(canvas, id, innerWidth, innerHeight);
  }
  // Remembered here too, so the sign-in screen matches.
  localStorage.setItem('look', JSON.stringify({ ...settings, wallpaper: id, image: null }));
}
export const currentLook = () => current;

let timer;
window.addEventListener('resize', () => {
  clearTimeout(timer);
  timer = setTimeout(() => !canvas.hidden && drawWallpaper(canvas, current.wallpaper, innerWidth, innerHeight), 150);
});
