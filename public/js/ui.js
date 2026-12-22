/** h('div.card', {onclick, title}, child, 'text') */
export function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes('-') && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const LINE = {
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
  sidebar: 'M4 5h16v14H4zM10 5v14',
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
  archive: page('<path d="M25 18v3M25 24v3M25 30v6"/>'),
  other: page('<circle cx="19" cy="29" r="1"/><circle cx="25" cy="29" r="1"/><circle cx="31" cy="29" r="1"/>'),
  files: app('files', '<path d="M11 33V16q0-2 2-2h7l3 3h12q2 0 2 2v14q0 2-2 2H13q-2 0-2-2z" fill="#fff" fill-opacity=".45"/><path d="M11 22h26v11q0 2-2 2H13q-2 0-2-2z" fill="#fff"/>'),
  editor: app('editor', '<path d="M3 13.500a10.500 10.500 0 0110.500-10.500h21A10.500 10.500 0 0145 13.500z" fill="#ffc928"/><path d="M11 21h26M11 28h26M11 35h15" fill="none" stroke="#a9acb5" stroke-width="2" stroke-linecap="round"/>'),
  settings: app('settings', '<path d="M12 17h24M12 24h24M12 31h24" stroke="#fff" stroke-opacity=".55" stroke-width="2.5" stroke-linecap="round"/><g fill="#fff"><circle cx="30" cy="17" r="3.600"/><circle cx="18" cy="24" r="3.600"/><circle cx="32" cy="31" r="3.600"/></g>'),
  viewer: app('viewer', '<circle cx="32" cy="17" r="4" fill="#fff"/><path d="M9 36l10-14 7 9 4-4 9 9z" fill="#fff"/>'),
  trash: '<path d="M10 12h28l-3 30q-.3 2-2 2H15q-1.700 0-2-2z" fill="url(#g-bin)"/><path d="M17 19l1.500 18M24 19v18M31 19l-1.500 18" fill="none" stroke="#7b8493" stroke-width="1.600" stroke-linecap="round"/><rect x="8" y="8" width="32" height="5" rx="2.500" fill="#e9edf2" stroke="#929aa8"/><path d="M19 8q0-3 2.500-3h5q2.500 0 2.500 3" fill="none" stroke="#929aa8" stroke-width="1.600"/>',
};
export const picture = (name) => {
  const s = svg(PICTURES[name], '0 0 48 48');
  s.classList.add('pic', `pic-${name}`);
  return s;
};

export const iconButton = (name, label, onclick, props = {}) =>
  h('button.icon-btn', { type: 'button', title: label, 'aria-label': label, onclick, ...props }, icon(name));

export function toast(message, { action, error = false } = {}) {
  const el = h('div.toast', { className: `toast${error ? ' error' : ''}` }, h('span', {}, message));
  const remove = () => el.remove();
  if (action) el.append(h('button', { type: 'button', onclick: () => { remove(); action.run(); } }, action.label));
  document.getElementById('toasts').append(el);
  setTimeout(remove, action || error ? 7000 : 3500);
}

/** Run something and show any failure as a toast. Returns undefined if it failed. */
export async function attempt(fn) {
  try {
    return await fn();
  } catch (e) {
    toast(e.message, { error: true });
  }
}

function dialog(build) {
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
      h('button', { type: 'button', onclick: () => done(undefined) }, 'Cancel'),
      buttons.map((b) => h('button', { type: 'button', className: b.danger ? 'danger' : 'primary', autofocus: !b.danger, onclick: () => done(b.value) }, b.label)))));

export const promptBox = ({ title, value = '', button, selectStem = false }) =>
  dialog((done) => {
    const input = h('input', { value, required: true, autocomplete: 'off', 'aria-label': title });
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const v = input.value.trim();
        if (v.includes('/') || v === '.' || v === '..') {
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
/** items: {label, run, danger, disabled} or null for a divider */
export function menu(x, y, items, anchor = null) {
  closeMenu();
  openAnchor = anchor;
  const before = document.activeElement;
  const el = h('div.menu', { role: 'menu', tabIndex: -1 }, items.map((it) =>
    it ? h('button', {
      type: 'button', role: 'menuitem', disabled: it.disabled, className: it.danger ? 'danger' : '',
      onclick: () => { closeMenu(); it.run(); },
    }, it.label) : h('hr')));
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
