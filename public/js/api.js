import { dateText } from './dates.js';

export { formatSize, kindOf } from './kinds.js';

const q = encodeURIComponent;

async function request(method, url, body) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: { 'x-myserver': '1' },
      body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new Error('Can’t reach the server');
  }
  if (r.ok) return r;
  const { error } = await r.json().catch(() => ({}));
  if (r.status === 401) window.dispatchEvent(new Event('signed-out'));
  throw Object.assign(new Error(error ?? 'Something went wrong'), { status: r.status });
}
const json = async (...a) => (await request(...a)).json();

export const api = {
  get: (url) => json('GET', url),
  post: (url, body) => json('POST', url, body ?? {}),
  put: (url, body) => json('PUT', url, body),
  list: (path) => json('GET', `/api/list?path=${q(path)}`),
  search: (text) => json('GET', `/api/search?q=${q(text)}`),
  /** Files with these words in them: {found, more} */
  searchText: (text, under = '') => json('GET', `/api/search/text?q=${q(text)}&under=${q(under)}`),
  raw: (path) => request('GET', `/api/raw?path=${q(path)}`),
  save: (path, blob, { overwrite = false, ifMtime, auto = false } = {}) =>
    json('PUT', `/api/write?path=${q(path)}${overwrite ? '&overwrite' : ''}${ifMtime ? `&ifMtime=${ifMtime}` : ''}${auto ? '&auto' : ''}`, blob),
};

export const rawUrl = (path, download) => `/api/raw?path=${q(path)}${download ? '&download' : ''}`;

/** A small shared document, such as the calendar. Safe to change from two tabs. */
export class Doc extends EventTarget {
  constructor(name, empty) {
    super();
    Object.assign(this, { url: `/api/doc?name=${name}`, empty, rev: 0, data: structuredClone(empty), queue: Promise.resolve() });
  }
  async load() {
    const { rev, data } = await api.get(this.url);
    this.rev = rev;
    this.data = data ?? structuredClone(this.empty);
    this.dispatchEvent(new Event('change'));
    return this.data;
  }
  /** Load again, but never in the middle of a save. */
  refresh() {
    const done = this.queue.then(() => this.load());
    this.queue = done.catch(() => {});
    return done;
  }
  /** change(data) edits the data in place. It runs again if someone else saved first. */
  update(change) {
    const run = async () => {
      for (let tries = 0; ; tries++) {
        const next = structuredClone(this.data);
        change(next);
        try {
          this.rev = (await api.put(this.url, { rev: this.rev, data: next })).rev;
          this.data = next;
          this.dispatchEvent(new Event('change'));
          return;
        } catch (e) {
          if (e.status !== 409 || tries > 4) throw e;
          await this.load();
        }
      }
    };
    const done = this.queue.then(run);
    this.queue = done.catch(() => {});
    return done;
  }
}

/** Upload with progress, which fetch can't report. */
export function upload(path, file, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', `/api/write?path=${q(path)}&mtime=${file.lastModified || 0}`);
    x.setRequestHeader('x-myserver', '1');
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => {
      if (x.status < 300) return resolve();
      if (x.status === 401) window.dispatchEvent(new Event('signed-out'));
      let msg;
      try { msg = JSON.parse(x.responseText).error; } catch { /* not ours */ }
      reject(new Error(msg ?? 'Upload failed'));
    };
    x.onerror = () => reject(new Error('The connection was lost'));
    x.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', () => x.abort(), { once: true });
    x.send(file);
  });
}

/** Tell every open folder view to refresh. */
export const filesChanged = () => window.dispatchEvent(new Event('files-changed'));

export const join = (dir, name) => (dir ? `${dir}/${name}` : name);
export const dirname = (p) => p.split('/').slice(0, -1).join('/');
export const basename = (p) => p.split('/').at(-1);

export const formatDate = (ms) => dateText(ms, { dateStyle: 'medium', timeStyle: 'short' });
