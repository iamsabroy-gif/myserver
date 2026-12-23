// A map of the world's countries that works without the internet, with photos on it where they were taken.
import { h, iconButton, attempt } from './ui.js';
import { showThumb } from './thumbs.js';

const RAD = Math.PI / 180;
// Places on the map go from 0 to 1 both ways, as on every web map.
export const project = (lon, lat) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan(Math.max(-85, Math.min(85, lat)) * RAD)) / Math.PI) / 2];
export const unproject = (x, y) => [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD];

let world = null;
const load = () => (world ??= fetch('/vendor/world.json').then((r) => { if (!r.ok) throw new Error('The map couldn’t be loaded'); return r.json(); }).then(read).catch((e) => { world = null; throw e; }));
/** Unpacks the map: borders are stored once and shared by the countries on both sides. */
function read({ arcs, transform: { scale, translate }, objects }) {
  const lines = arcs.map((arc) => { let x = 0, y = 0; return arc.map(([dx, dy]) => { x += dx; y += dy; return project(x * scale[0] + translate[0], y * scale[1] + translate[1]); }); });
  return objects.countries.geometries.map((g) => {
    const path = new Path2D(), all = [1, 1, 0, 0];
    let widest = null;
    for (const shape of g.type === 'Polygon' ? [g.arcs] : g.arcs ?? []) shape.forEach((ring, n) => {
      let turn = 0, last = null;
      // A border that leaves the map on one side comes back on the other. Here it carries on past the edge instead.
      const points = ring.flatMap((i) => (i < 0 ? [...lines[~i]].reverse() : lines[i])).map(([x, y]) => { if (last !== null) turn += x - last > 0.5 ? -1 : x - last < -0.5 ? 1 : 0; last = x; return [x + turn, y]; });
      // One that goes all the way round encloses the South Pole.
      if (Math.abs(points.at(-1)[0] - points[0][0]) > 0.5) points.push([points.at(-1)[0], 1.01], [points[0][0], 1.01]);
      points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
      path.closePath();
      if (n) return;
      const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      for (const i of [0, 1]) { all[i] = Math.min(all[i], box[i]); all[i + 2] = Math.max(all[i + 2], box[i + 2]); }
      if (!widest || (box[2] - box[0]) * (box[3] - box[1]) > (widest[2] - widest[0]) * (widest[3] - widest[1])) widest = box;
    });
    return { name: g.properties.name, path, all, box: widest };
  });
}

/** Returns {el, set(photos), stop}. open(photo, group) shows the photos of one marker. */
export function photoMap(open) {
  const canvas = h('canvas.map-canvas', {}), marks = h('div.map-marks', {}), info = h('div.map-info', { hidden: true }), scale = h('span', {}), where = h('b', {});
  const el = h('div.map', { tabIndex: 0, 'aria-label': 'Map. Use the arrow keys to move, and plus and minus to zoom.' }, canvas, h('div.map-scale', {}, where, scale), marks, info,
    h('div.map-zoom', {}, iconButton('plus', 'Zoom in', () => zoom(2)), iconButton('min', 'Zoom out', () => zoom(0.5)), iconButton('home', 'Show all photos', () => fit())));
  let countries = [], photos = [], x = 0.5, y = 0.4, s = 600, fitted = false, queued = false; // the middle of the view, and how many pixels the world is wide
  const size = () => [el.clientWidth, el.clientHeight];
  const limit = () => { const [w, ht] = size(); s = Math.max(w, ht, 300, Math.min(s, 4e6)); x = ((x % 1) + 1) % 1; y = Math.max(ht / 2 / s, Math.min(1 - ht / 2 / s, y)); };
  const draw = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
  function paint() {
    queued = false;
    const [w, ht] = size();
    if (!w || !ht) return;
    limit();
    const k = Math.min(devicePixelRatio, 2), css = getComputedStyle(canvas), g = canvas.getContext('2d');
    if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(ht * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(ht * k); }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = css.backgroundColor;
    g.fillRect(0, 0, canvas.width, canvas.height);
    const left = w / 2 - x * s, top = ht / 2 - y * s;
    // The world goes round, so it's drawn again on either side.
    let middle = '';
    for (const turn of [-1, 0, 1]) {
      const at = left + turn * s, near = countries.filter(({ all }) => at + all[2] * s > 0 && at + all[0] * s < w && top + all[3] * s > 0 && top + all[1] * s < ht);
      g.setTransform(k * s, 0, 0, k * s, k * at, k * top);
      g.fillStyle = css.color;
      g.strokeStyle = css.outlineColor;
      g.lineWidth = 0.8 / s;
      for (const c of near) { g.fill(c.path, 'evenodd'); g.stroke(c.path); }
      g.setTransform(1, 0, 0, 1, 0, 0);
      middle ||= near.find((c) => g.isPointInPath(c.path, x - turn, y, 'evenodd'))?.name;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.fillStyle = css.caretColor;
      g.textAlign = 'center';
      g.font = '11px system-ui, sans-serif';
      for (const { name, box } of near) if (box && (box[2] - box[0]) * s > g.measureText(name).width * 1.3) g.fillText(name, at + ((box[0] + box[2]) / 2) * s, top + ((box[1] + box[3]) / 2) * s);
    }
    // How far things are apart, and where this is once no borders are in view.
    const metres = (40_075_017 * Math.cos(unproject(x, y)[1] * RAD)) / s, wide = 10 ** Math.floor(Math.log10(metres * 110)), long = [5, 2, 1].map((n) => n * wide).find((n) => n / metres <= 110);
    scale.style.width = `${long / metres}px`;
    scale.textContent = long >= 1000 ? `${long / 1000} km` : `${long} m`;
    where.textContent = s > 6000 ? middle || 'At sea' : '';
    // Photos close to each other share a marker.
    const groups = [];
    for (const p of photos) {
      let px = left + p.at[0] * s;
      if (px < -40) px += s; else if (px > w + 40) px -= s;
      const py = top + p.at[1] * s;
      const g2 = groups.find((q) => Math.abs(q.px - px) < 52 && Math.abs(q.py - py) < 52);
      if (g2) g2.all.push(p); else groups.push({ px, py, all: [p] });
    }
    const shown = groups.filter((q) => q.px > -40 && q.px < w + 40 && q.py > -40 && q.py < ht + 40);
    const old = new Map([...marks.children].map((m) => [m.dataset.key, m]));
    marks.replaceChildren(...shown.map((q) => {
      const key = `${q.all[0].path}|${q.all.length}`;
      const b = old.get(key) ?? h('button.map-mark', { type: 'button', 'data-key': key, 'aria-label': q.all.length === 1 ? q.all[0].name : `${q.all.length} photos` }, showThumb(h('img', { alt: '', draggable: false }), q.all[0], () => {}), q.all.length > 1 && h('b', {}, String(q.all.length)));
      b.onclick = () => pick(q.all);
      Object.assign(b.style, { left: `${q.px}px`, top: `${q.py}px` });
      return b;
    }));
  }
  function pick(all) {
    const xs = all.map((p) => p.at[0]), ys = all.map((p) => p.at[1]), wide = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (all.length > 1 && wide * 4e6 > 60) { fit(all); return; }
    const { lat, lon } = all[0];
    info.replaceChildren(h('strong', {}, all.length === 1 ? '1 photo here' : `${all.length} photos here`), h('small', {}, `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(4)}° ${lon < 0 ? 'W' : 'E'}`),
      h('button', { type: 'button', onclick: () => open(all[0], all) }, 'Show'), h('a.button', { href: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`, target: '_blank', rel: 'noopener noreferrer', title: 'Opens openstreetmap.org, which then sees this place' }, 'Street map'), iconButton('close', 'Close', () => { info.hidden = true; }));
    info.hidden = false;
  }
  function fit(some = photos) {
    const [w, ht] = size();
    if (!some.length || !w) return;
    info.hidden = true;
    const xs = some.map((p) => p.at[0]), ys = some.map((p) => p.at[1]), [a, b, c, d] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    x = (a + b) / 2; y = (c + d) / 2;
    s = Math.min((w - 130) / Math.max(b - a, 1e-9), (ht - 130) / Math.max(d - c, 1e-9), some === photos ? 24_000 : 4e6);
    draw();
  }
  function zoom(by, px = el.clientWidth / 2, py = el.clientHeight / 2) {
    const [w, ht] = size(), gx = x + (px - w / 2) / s, gy = y + (py - ht / 2) / s;
    s *= by;
    limit();
    x = gx - (px - w / 2) / s; y = gy - (py - ht / 2) / s;
    draw();
  }
  el.addEventListener('wheel', (e) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.02 : 0.005)), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  const touches = new Map();
  el.addEventListener('pointerdown', (e) => { if (e.button || e.target.closest('button, a')) return; el.setPointerCapture(e.pointerId); touches.set(e.pointerId, e); });
  el.addEventListener('pointermove', (e) => {
    const was = touches.get(e.pointerId);
    if (!was) return;
    const other = [...touches.values()].find((t) => t.pointerId !== e.pointerId), n = touches.size;
    x -= (e.clientX - was.clientX) / s / n; y -= (e.clientY - was.clientY) / s / n;
    if (other) { const r = el.getBoundingClientRect(), d = (t) => Math.hypot(t.clientX - other.clientX, t.clientY - other.clientY); zoom(d(e) / Math.max(1, d(was)), (e.clientX + other.clientX) / 2 - r.left, (e.clientY + other.clientY) / 2 - r.top); }
    touches.set(e.pointerId, e);
    draw();
  });
  el.addEventListener('lostpointercapture', (e) => touches.delete(e.pointerId));
  el.addEventListener('dblclick', (e) => { if (!e.target.closest('button, a')) { const r = el.getBoundingClientRect(); zoom(2, e.clientX - r.left, e.clientY - r.top); } });
  el.addEventListener('keydown', (e) => {
    const go = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[e.key];
    if (go) { x += go[0] / s; y += go[1] / s; draw(); } else if (e.key === '+' || e.key === '=') zoom(2); else if (e.key === '-') zoom(0.5); else return;
    e.preventDefault();
  });
  const sized = new ResizeObserver(() => { if (!fitted && photos.length && el.clientWidth) { fitted = true; fit(); } draw(); });
  sized.observe(el);
  window.addEventListener('look-changed', draw);
  attempt(async () => { countries = await load(); draw(); });
  return {
    el,
    set(all) { photos = all.filter((p) => p.lat !== undefined).map((p) => ({ ...p, at: project(p.lon, p.lat) })); if (!fitted && photos.length && el.clientWidth) { fitted = true; fit(); } draw(); },
    stop() { sized.disconnect(); window.removeEventListener('look-changed', draw); },
  };
}
