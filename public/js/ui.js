/** h('div.card', {onclick, title}, child, 'text') */
export function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'boolean' && k.startsWith('aria-')) { el.setAttribute(k, v); continue; } // these need the word, true or false
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes('-') && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const LINE = {
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3', redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 000 10h3',
  windows: 'M3 5h8v6H3zM13 5h8v8h-8zM3 13h8v6H3zM13 15h8v4h-8z',
  back: 'M15 5l-7 7 7 7', forward: 'M9 5l7 7-7 7', up: 'M12 19V5M6 11l6-6 6 6',
  close: 'M6 6l12 12M18 6L6 18', min: 'M6 12h12', max: 'M6 6h12v12H6z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
  newfolder: 'M3 19V5h6l2 3h10v11zM12 11v5M9.5 13.5h5',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', rows: 'M4 6h16M4 12h16M4 18h16',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5',
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', desktop: 'M3 5h18v11H3zM9 20h6M12 16v4',
  documents: 'M6 3h8l4 4v14H6zM9 12h6M9 16h6', pictures: 'M4 5h16v14H4zM4 16l5-5 4 4 3-2 4 4',
  music: 'M9 18V5l10-2v13M9 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM19 16a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
  videos: 'M3 6h13v12H3zM16 10l5-3v10l-5-3', download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  power: 'M12 3v8M6.5 6.5a8 8 0 1011 0',
  sliders: 'M4 8h9M19 8h1M16 5a3 3 0 100 6 3 3 0 000-6zM4 16h1M11 16h9M8 13a3 3 0 100 6 3 3 0 000-6z',
  network: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c-5 5-5 13 0 18M12 3c5 5 5 13 0 18', bell: 'M6 17V11a6 6 0 0112 0v6l2 1H4zM10 21h4',
  sound: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11', paint: 'M12 3a9 9 0 100 18c2 0 2-2 1-3s0-3 2-3h3c2 0 3-1 3-3 0-5-4-9-9-9zM7.5 12h.01M10 7.5h.01M15 7.5h.01',
  person: 'M12 4a4 4 0 100 8 4 4 0 000-8zM4 21c0-5 4-7 8-7s8 2 8 7', access: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7h.01M7.5 10l4.5 1 4.5-1M12 11v3l-2.5 4M12 14l2.5 4',
  dock: 'M3 5h18v14H3zM7 16h10', sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.4-1.4M17.6 6.4L19 5',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3', battery: 'M3 8h15v8H3zM21 11v2M6 11v2M9 11v2', keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8', clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3.5 2',
  start: 'M5 4h14v16H5zM10 9l5 3-5 3z', shield: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z', disk: 'M4 5h16v14H4zM4 14h16M16 16.5h.01', backup: 'M12 7v5l3 2M4 12a8 8 0 112.5 5.8M4 19v-5h5',
  update: 'M20 12a8 8 0 01-14 5M4 12a8 8 0 0114-5M18 3v4h-4M6 21v-4h4', info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5h.01', moon: 'M19 14A8 8 0 019.5 4.5 8 8 0 1019 14z', contrast: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 3v18M12 8h7.5M12 12h9M12 16h7.5',
  coffee: 'M5 9h11v6a5 5 0 01-5 5h-1a5 5 0 01-5-5zM16 10h2a2.5 2.5 0 010 5h-2M8 3v3M12 3v3', expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  sidebar: 'M4 5h16v14H4zM10 5v14',
  play: 'M8 5l11 7-11 7z', pause: 'M8 5v14M16 5v14', next: 'M6 5l9 7-9 7zM18 5v14', prev: 'M18 5l-9 7 9 7zM6 5v14',
  shuffle: 'M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3M18 5l2 2-2 2M18 15l2 2-2 2',
  plus: 'M12 5v14M5 12h14', dots: 'M12 5.5h.01M12 12h.01M12 18.5h.01', star: 'M12 3.500l2.700 5.500 6 .9-4.300 4.200 1 6L12 17.300 6.600 20.100l1-6L3.300 9.900l6-.9z', warn: 'M12 4l9 16H3zM12 10v5M12 17.500h.01', send: 'M12 20V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z',
  check: 'M4 12l5 5L20 6', list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01', bold: 'M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14', heading: 'M6 5v14M18 5v14M6 12h12', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6', pencil: 'M4 20l1-5L16 4l4 4L9 19z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
};
const svg = (body, viewBox = '0 0 24 24') => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="${viewBox}" aria-hidden="true">${body}</svg>`; // constant markup only
  return t.content.firstChild;
};
export const icon = (name) => {
  const s = svg(`<path d="${LINE[name]}"/>`);
  s.classList.add('line');
  return s;
};

const page = (mark) =>
  `<path class="pg" d="M10 4h20l10 10v30H10z"/><path class="fold" d="M30 4v10h10z"/><g class="mark">${mark}</g>`;
const app = (id, body) => `<rect class="app" x="3" y="3" width="42" height="42" rx="10.5" fill="url(#g-${id})"/>${body}`;
const PICTURES = {
  folder: '<path class="fback" d="M4 11q0-3 3-3h11l4 5h19q3 0 3 3v23q0 3-3 3H7q-3 0-3-3z"/><path class="ffront" d="M4 19h40v20q0 3-3 3H7q-3 0-3-3z"/>',
  text: page('<path d="M16 21h18M16 27h18M16 33h11"/>'),
  image: page('<path d="M15 36l7-9 5 6 3-3 5 6z"/><circle cx="29" cy="22" r="2"/>'),
  video: page('<path d="M20 21l12 7-12 7z"/>'),
  audio: page('<path d="M22 34V21l9-2v12"/><circle cx="19.5" cy="34" r="2.5"/><circle cx="28.5" cy="31" r="2.5"/>'),
  pdf: page('<path d="M16 34c8-3 11-9 9-14-3 0-1 9 9 11-5-1-12 0-18 3z"/>'),
  sheet: page('<path d="M15 20h20v16H15zM15 25.500h20M15 31h20M22 20v16"/>'),
  word: page('<path d="M16 21l3 14 6-11 6 11 3-14"/>'),
  archive: page('<path d="M25 18v3M25 24v3M25 30v6"/>'),
  other: page('<circle cx="19" cy="29" r="1"/><circle cx="25" cy="29" r="1"/><circle cx="31" cy="29" r="1"/>'),
  files: app('files', '<path d="M11 33V16q0-2 2-2h7l3 3h12q2 0 2 2v14q0 2-2 2H13q-2 0-2-2z" fill="#fff" fill-opacity=".45"/><path d="M11 22h26v11q0 2-2 2H13q-2 0-2-2z" fill="#fff"/>'),
  spreadsheet: app('spreadsheet', '<rect x="10" y="12" width="28" height="24" rx="2.500" fill="#fff"/><path d="M10 20h28M10 28h28M19 12v24M28.500 12v24" stroke="#1f9254" stroke-width="2"/>'),
  editor: app('editor', '<path d="M3 13.5a10.5 10.5 0 0110.5-10.5h21A10.5 10.5 0 0145 13.5z" fill="#ffc928"/><path d="M11 21h26M11 28h26M11 35h15" fill="none" stroke="#a9acb5" stroke-width="2" stroke-linecap="round"/>'),
  settings: app('settings', '<path d="M12 17h24M12 24h24M12 31h24" stroke="#fff" stroke-opacity=".55" stroke-width="2.5" stroke-linecap="round"/><g fill="#fff"><circle cx="30" cy="17" r="3.600"/><circle cx="18" cy="24" r="3.600"/><circle cx="32" cy="31" r="3.600"/></g>'),
  viewer: app('viewer', '<circle cx="32" cy="17" r="4" fill="#fff"/><path d="M9 36l10-14 7 9 4-4 9 9z" fill="#fff"/>'),
  launchpad: app('launchpad', ['#ff6b5e', '#ffc13d', '#4cd168', '#4aa8ff', '#fff', '#b07bff', '#ff8fc1', '#46d5d1', '#ffa04a'].map((c, i) => `<rect x="${12 + (i % 3) * 9}" y="${12 + Math.floor(i / 3) * 9}" width="6.5" height="6.5" rx="1.800" fill="${c}"/>`).join('')),
  notes: app('notes', '<path d="M3 15V13.5A10.5 10.5 0 0113.5 3h21A10.5 10.5 0 0145 13.5V15z" fill="#8a5a2b"/><path d="M12 23h16M12 30h12M12 37h8" stroke="#b58a3e" stroke-width="2.200" stroke-linecap="round"/><path d="M27 37l2-6 9-9 4 4-9 9z" fill="#5d3b18"/>'),
  photos: app('photos', ['#ffb400', '#ff7a2f', '#f0466c', '#b04fd8', '#4d7df2', '#28b6c9', '#3cbf6b', '#a4cf39'].map((c, i) => `<ellipse cx="24" cy="15.5" rx="4.600" ry="7" fill="${c}" fill-opacity=".82" transform="rotate(${i * 45} 24 24)"/>`).join('')),
  music: app('music', '<path d="M19 33V15l15-3v17" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"/><ellipse cx="15.5" cy="33" rx="4.5" ry="3.600" fill="#fff"/><ellipse cx="30.5" cy="30" rx="4.5" ry="3.600" fill="#fff"/>'),
  calendar: app('calendar', '<path d="M3 16v-2.5A10.5 10.5 0 0113.5 3h21A10.5 10.5 0 0145 13.5V16z" fill="#f04438"/><g fill="#5b5f68">' + [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `<rect x="${10 + (i % 4) * 7.800}" y="${21 + Math.floor(i / 4) * 7}" width="4.600" height="4.600" rx="1.200"${i === 6 ? ' fill="#f04438"' : ''}/>`).join('') + '</g>'),
  tasks: app('tasks', '<g fill="none" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path d="M11 16l2.5 2.5L18 13M11 26l2.5 2.5L18 23" stroke="#1f9d63"/><circle cx="14.5" cy="35" r="2.600" stroke="#a9acb5"/><path d="M23 16h14M23 26h14M23 35h10" stroke="#8d919b"/></g>'),
  bookmarks: app('bookmarks', '<path d="M16 11h16v27l-8-6-8 6z" fill="#fff"/>'),
  assistant: app('assistant', '<path d="M12 14q0-3 3-3h18q3 0 3 3v14q0 3-3 3H22l-7 6v-6q-3 0-3-3z" fill="#fff"/><path d="M24 14.5l1.700 4.800 4.800 1.700-4.800 1.700L24 27.5l-1.700-4.800-4.800-1.700 4.800-1.700z" fill="#5a55d6"/>'),
  terminal: app('terminal', '<path d="M12 17l7 6-7 6M22 31h12" fill="none" stroke="#6ef08d" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  calculator: app('calculator', '<rect x="11" y="10" width="26" height="8" rx="2" fill="#d9f0e2"/>' + [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `<rect x="${11 + (i % 3) * 9.200}" y="${21.500 + Math.floor(i / 3) * 6.200}" width="7.600" height="4.600" rx="1.400" fill="${i % 3 === 2 ? '#ff9f2e' : '#e9eaee'}"/>`).join('')),
  clock: app('clock', '<circle cx="24" cy="24" r="16.5" fill="#fff"/><path d="M24 10.500v2.500M24 35v2.500M10.500 24h2.500M35 24h2.500" stroke="#8d919b" stroke-width="2" stroke-linecap="round"/><path d="M24 24V15M24 24l6.500 4" stroke="#1d1d1f" stroke-width="2.600" stroke-linecap="round"/><path d="M24 24l-4 9" stroke="#f04438" stroke-width="1.500" stroke-linecap="round"/><circle cx="24" cy="24" r="1.800" fill="#f04438"/>'),
  contacts: app('contacts', '<circle cx="24" cy="19" r="6" fill="#fff"/><path d="M12.500 36.500q1-9.500 11.500-9.500t11.500 9.500z" fill="#fff"/>'),
  news: app('news', '<rect x="10" y="11" width="28" height="26" rx="2.500" fill="#fff"/><path d="M14 16h20" stroke="#d5304a" stroke-width="3.200"/><path d="M27 22h7M27 27h7M14 32h20" stroke="#8d919b" stroke-width="2"/><rect x="14" y="21" width="9.500" height="7.500" fill="#f3a3ae"/>'),
  habits: app('habits', '<g fill="none" stroke-width="4.500" stroke-linecap="round"><circle cx="24" cy="24" r="12" stroke="#fff" stroke-opacity=".35"/><path d="M24 12a12 12 0 11-11.400 8.300" stroke="#fff"/></g><path d="M19 24.500l3.600 3.600 7-7.600" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  recipes: app('recipes', '<g fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round"><path d="M13 11v7q0 4 3.500 4T20 18v-7M16.500 11v26"/></g><path d="M33 37V11q-6.500 3-6.500 11.500 0 3.500 4 3.500V37z" fill="#fff" stroke="#fff" stroke-linejoin="round"/>'),
  budget: app('budget', '<path d="M11 17q0-3 3-3h19v4h1q3 0 3 3v12q0 3-3 3H14q-3 0-3-3z" fill="#fff"/><path d="M14 18h20" stroke="#1d7f86" stroke-width="1.600"/><circle cx="32" cy="27" r="2.500" fill="#1d7f86"/>'),
  recorder: app('recorder', '<g stroke="#ff5a52" stroke-width="2.800" stroke-linecap="round"><path d="M10 22v4M14.700 18v12M19.300 21v6M24 11v26M28.700 17v14M33.300 20v8M38 22.500v3"/></g>'),
  browser: app('browser', '<circle cx="24" cy="24" r="14" fill="#fff"/><path d="M24 12.500v3M24 32.500v3M12.500 24h3M32.500 24h3" stroke="#8fb4dc" stroke-width="1.800" stroke-linecap="round"/><path d="M32.500 15.500L26.300 26.300 21.700 21.700z" fill="#ff5147"/><path d="M15.500 32.500l6.200-10.800 4.600 4.600z" fill="#b9c4d1"/>'),
  store: app('store', '<path d="M24 12v16M17 22l7 7 7-7M13 36h22" fill="none" stroke="#fff" stroke-width="3.400" stroke-linecap="round" stroke-linejoin="round"/>'),
  web: app('web', '<g fill="none" stroke="#fff" stroke-width="2.200"><circle cx="24" cy="24" r="12.5"/><ellipse cx="24" cy="24" rx="5.5" ry="12.5"/><path d="M12 20h24M12 28h24"/></g>'),
  trash: '<path d="M10 12h28l-3 30q-.3 2-2 2H15q-1.700 0-2-2z" fill="url(#g-bin)"/><path d="M17 19l1.5 18M24 19v18M31 19l-1.5 18" fill="none" stroke="#7b8493" stroke-width="1.600" stroke-linecap="round"/><rect x="8" y="8" width="32" height="5" rx="2.5" fill="#e9edf2" stroke="#929aa8"/><path d="M19 8q0-3 2.5-3h5q2.5 0 2.5 3" fill="none" stroke="#929aa8" stroke-width="1.600"/>',
};
/** A built-in picture by name, or an image when given an address. */
export const picture = (name) => {
  if (name.startsWith('/')) return h('img.pic', { src: name, alt: '', draggable: false, onerror: (e) => e.target.replaceWith(picture('web')) });
  const s = svg(PICTURES[name], '0 0 48 48');
  s.classList.add('pic', `pic-${name}`);
  return s;
};

/** Text from a search, with the words that were found marked. */
export const snippet = (text) => h('span.snippet', {}, text.split(/(\x01[^\x02]*\x02?)/).map((t) => (t[0] === '\x01' ? h('mark', {}, t.replace(/[\x01\x02]/g, '')) : t)));

export const iconButton = (name, label, onclick, props = {}) =>
  h('button.icon-btn', { type: 'button', title: label, 'aria-label': label, onclick, ...props }, icon(name));

export function toast(message, { action, error = false, stay = false } = {}) {
  const el = h('div.toast', { className: `toast${error ? ' error' : ''}` }, h('span', {}, message));
  const remove = () => el.remove();
  if (action) el.append(h('button', { type: 'button', onclick: () => { remove(); action.run(); } }, action.label));
  document.getElementById('toasts').append(el);
  if (!stay) setTimeout(remove, action || error ? 7000 : 3500);
  return el;
}

/** Run something and show any failure as a toast. Returns undefined if it failed. */
export async function attempt(fn) {
  try {
    return await fn();
  } catch (e) {
    toast(e.message, { error: true });
  }
}

/** Show a dialog. build(done) returns its contents; done(result) closes it. */
export function dialog(build) {
  return new Promise((resolve) => {
    const d = h('dialog.dialog', { onclose: () => { d.remove(); resolve(d.result); } });
    d.append(build((result) => { d.result = result; d.close(); }));
    // Keep shortcuts typed in here from reaching the desktop underneath.
    d.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(d);
    d.showModal();
  });
}

export const confirmBox = ({ title, text, buttons }) =>
  dialog((done) => h('form', { method: 'dialog' },
    h('h2', {}, title), text && h('p', {}, text),
    h('div.actions', {},
      h('button', { type: 'button', onclick: () => done(undefined) }, buttons.length ? 'Cancel' : 'OK'),
      buttons.map((b) => h('button', { type: 'button', className: b.danger ? 'danger' : 'primary', autofocus: !b.danger, onclick: () => done(b.value) }, b.label)))));

/** any: anything may be typed, such as a web address. Otherwise it has to work as a file name. */
export const promptBox = ({ title, value = '', button, selectStem = false, any = false }) =>
  dialog((done) => {
    const input = h('input', { value, required: true, autocomplete: 'off', 'aria-label': title });
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const v = input.value.trim();
        if (!any && (v.includes('/') || v === '.' || v === '..')) {
          input.setCustomValidity('Names can’t contain “/” or be just dots');
          return input.reportValidity();
        }
        if (v) done(v);
      },
    }, h('h2', {}, title), input,
    h('div.actions', {}, h('button', { type: 'button', onclick: () => done(undefined) }, 'Cancel'), h('button.primary', {}, button)));
    input.addEventListener('input', () => input.setCustomValidity(''));
    queueMicrotask(() => {
      input.focus();
      const dot = value.lastIndexOf('.');
      input.setSelectionRange(0, selectStem && dot > 0 ? dot : value.length);
    });
    return form;
  });

let closeMenu = () => {};
let openAnchor = null;
export const dismissMenu = () => closeMenu();
/** The menu bar button whose menu is showing, if any. */
export const menuAnchor = () => openAnchor;
/** items: {label, run, danger, disabled, keys} or null for a divider */
export function menu(x, y, items, anchor = null) {
  closeMenu();
  openAnchor = anchor;
  const before = document.activeElement;
  const el = h('div.menu', { role: 'menu', tabIndex: -1 }, items.map((it) =>
    it ? h('button', {
      type: 'button', role: 'menuitem', disabled: it.disabled, className: it.danger ? 'danger' : '',
      onclick: () => { closeMenu(); it.run(); },
    }, it.label, it.keys && h('kbd', { 'aria-hidden': 'true' }, it.keys)) : h('hr')));
  const outside = (e) => { if (!el.contains(e.target) && !anchor?.contains(e.target)) closeMenu(); };
  anchor?.setAttribute('aria-expanded', 'true');
  closeMenu = () => {
    el.remove();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('blur', closeMenu);
    closeMenu = () => {};
    openAnchor = null;
    anchor?.setAttribute('aria-expanded', 'false');
    before?.focus?.({ preventScroll: true });
  };
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const all = [...el.querySelectorAll('button:enabled')];
    const i = all.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') all[(i + 1) % all.length].focus();
    else if (e.key === 'ArrowUp') all.at(i <= 0 ? -1 : i - 1).focus();
    else if (e.key === 'Escape' || e.key === 'Tab') closeMenu();
    else return;
    e.preventDefault();
  });
  document.body.append(el);
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4))}px`;
  el.focus();
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('blur', closeMenu);
}
