// Small previews. The first time a picture is shown the browser shrinks it and
// hands the result to the server, which keeps it for next time.
import { api, rawUrl } from './api.js';

const SIZE = 320;
const waiting = [];
let busy = 0;

async function make(item) {
  const blob = await (await api.raw(item.path)).blob();
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, SIZE / Math.min(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  // Very long pictures would still be huge, so limit the long side too.
  c.width = Math.max(1, Math.min(SIZE * 4, Math.round(bmp.width * k)));
  c.height = Math.max(1, Math.min(SIZE * 4, Math.round(bmp.height * k)));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; // JPEG has no transparency
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const small = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
  api.put(`/api/thumb?path=${encodeURIComponent(item.path)}`, small).catch(() => {}); // only a cache
  return URL.createObjectURL(small);
}

function next() {
  while (busy < 3 && waiting.length) {
    const { img, item, failed } = waiting.shift();
    if (!img.isConnected) continue; // scrolled away or folder closed
    busy++;
    make(item).then((url) => {
      img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
      img.src = url;
    }, () => failed(img)).finally(() => { busy--; next(); });
  }
}

/** Show a preview of item in img. failed(img) runs if the browser can't decode it. */
export function showThumb(img, item, failed) {
  if (/\.svg$/i.test(item.name)) {
    img.addEventListener('error', () => failed(img), { once: true });
    img.src = `${rawUrl(item.path)}&v=${item.mtime}`;
    return img;
  }
  img.addEventListener('error', () => { waiting.push({ img, item, failed }); next(); }, { once: true });
  img.src = `/api/thumb?path=${encodeURIComponent(item.path)}&v=${item.mtime}-${item.size}`;
  return img;
}
