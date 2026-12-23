// Keyboard shortcuts you can change in Settings → Keyboard & Mouse.
import { currentLook } from './wallpaper.js';
import { saveLook } from './prefs.js';
import { windows, activeWindow, goSpace, currentSpace, spaceCount } from './wm.js';
import { lock } from './control.js';
import { overview, switchWindow } from './overview.js';

const mac = /Mac|iP(hone|ad)/.test(navigator.platform);
const MODS = [['ctrlKey', 'Ctrl'], ['altKey', 'Alt'], ['shiftKey', 'Shift'], ['metaKey', 'Meta']];
const win = (fn) => () => { const w = activeWindow(); if (w) fn(w); };
let extra = {}; // things only main.js can do

export const ACTIONS = [
  { id: 'search', name: 'Search', keys: 'Mod+KeyK', run: () => extra.search() },
  { id: 'lock', name: 'Lock the screen', keys: 'Ctrl+Alt+KeyL', run: lock },
  { id: 'new-window', name: 'New window of this app', keys: 'Ctrl+Alt+KeyN', run: () => {
    const a = extra.apps().find((x) => x.id === (activeWindow()?.app ?? 'files'));
    if (a?.run && !a.one) a.run(true);
  } },
  { id: 'next-window', name: 'Next window', keys: 'Ctrl+Backquote', run: (held) => switchWindow(1, held) },
  { id: 'last-window', name: 'Previous window', keys: 'Ctrl+Shift+Backquote', run: (held) => switchWindow(-1, held) },
  { id: 'overview', name: 'Show all windows', keys: 'Ctrl+Alt+ArrowUp', run: () => overview() },
  { id: 'close', name: 'Close window', keys: 'Ctrl+Alt+KeyW', run: win((w) => w.close()) },
  { id: 'minimise', name: 'Minimise window', keys: 'Ctrl+Alt+KeyM', run: win((w) => w.minimise()) },
  { id: 'zoom', name: 'Zoom window', keys: 'Ctrl+Alt+Enter', run: win((w) => w.toggleZoom()) },
  { id: 'left', name: 'Window to the left half', keys: '', run: win((w) => w.setMode('left')) },
  { id: 'right', name: 'Window to the right half', keys: '', run: win((w) => w.setMode('right')) },
  { id: 'show-desktop', name: 'Hide all windows', keys: 'Ctrl+Alt+KeyD', run: () => windows().forEach((w) => w.space === currentSpace() && !w.minimised && w.minimise()) },
  { id: 'next-space', name: 'Next desktop', keys: 'Ctrl+Alt+ArrowRight', run: () => goSpace((currentSpace() + 1) % spaceCount()) },
  { id: 'last-space', name: 'Previous desktop', keys: 'Ctrl+Alt+ArrowLeft', run: () => goSpace((currentSpace() + spaceCount() - 1) % spaceCount()) },
];
/** Every app can have one too; they start without. */
export const actions = () => [...ACTIONS, ...(extra.apps?.() ?? []).filter((a) => a.run).map((a) => ({ id: `app:${a.id}`, name: `Open ${a.name}`, keys: '', run: () => a.run() }))];
export const keysFor = (a) => currentLook().shortcuts?.[a.id] ?? a.keys;
export const setKeys = (a, keys) => {
  const next = { ...currentLook().shortcuts };
  if (keys === a.keys) delete next[a.id];
  else next[a.id] = keys;
  saveLook({ shortcuts: next });
};

/** The keys held in an event, as "Ctrl+Alt+KeyL", or null while only Ctrl and the like are down. */
export function keysOf(e) {
  if (!e.code || /^(Control|Alt|Shift|Meta|OS)/.test(e.code) || e.getModifierState?.('AltGraph')) return null;
  return [...MODS.filter(([k]) => e[k]).map(([, name]) => name), e.code].join('+');
}
/** Plain letters are for typing, so a shortcut needs Ctrl, Alt or ⌘, unless it's an F key. */
export const usable = (keys) => /^(.*\+)?F\d+$/.test(keys) || /(Ctrl|Alt|Meta|Mod)\+/.test(keys);
const same = (keys, pressed) => keys === pressed || (keys.startsWith('Mod+') && [`Ctrl+${keys.slice(4)}`, `Meta+${keys.slice(4)}`].includes(pressed));
export const taken = (keys, but) => actions().find((a) => a.id !== but.id && keysFor(a) && same(keysFor(a), keys));

const NAMES = mac ? { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' } : { Mod: 'Ctrl', Meta: 'Win' };
const KEY = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Backquote: '`', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/' };
export const showKeys = (keys) => (keys ? keys.split('+').map((k) => NAMES[k] ?? KEY[k] ?? k.replace(/^(Key|Digit)/, '')).join(mac ? ' ' : ' + ') : 'None');

export function startShortcuts(more) {
  extra = more;
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open], .recording-keys') || document.documentElement.classList.contains('locked')) return;
    const pressed = keysOf(e);
    if (!pressed || !usable(pressed)) return;
    const a = actions().find((x) => keysFor(x) && same(keysFor(x), pressed));
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    a.run(e.ctrlKey || e.altKey || e.metaKey);
  }, true);
}
