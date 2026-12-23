// Coloured tags and favourites. The server keeps them with each file's path.
import { api, filesChanged } from './api.js';
import { h, attempt } from './ui.js';
import { currentLook } from './wallpaper.js';

export const TAGS = { red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple', grey: 'Grey' };
export const STAR = 'star';
export const tagName = (t) => currentLook().tagNames?.[t] || TAGS[t];
export const dots = (labels = []) => { const own = labels.filter((l) => l in TAGS); return own.length ? h('span.tag-dots', { title: own.map(tagName).join(', ') }, own.map((t) => h('i', { className: `t-${t}` }))) : null; };
export async function label(items, name, on) {
  await attempt(() => api.post('/api/labels', { paths: items.map((i) => i.path), label: name, on }));
  filesChanged();
}
/** Folders made of tags have a path no real one can have. */
export const tagPath = (t) => `/tag/${t}`;
export const tagOf = (path) => (path.startsWith('/tag/') ? path.slice(5) : null);
