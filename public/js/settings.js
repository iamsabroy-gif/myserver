// The Settings window. Each pane is a function that returns its contents.
//
// Settings kept on the server (currentLook/saveLook), by pane:
//   account     name, avatar, serverName
//   appearance  theme, accent, wallpaper, image, imageFit
//   dock        widgets, dock, dockSize, dockGrow, dockHide, dockNoDots, emptyDesktop, hideDots, spaces, tagNames
//   display     night, nightFrom, nightTo, warmth      access  calm, opaque, contrast
//   notices     quiet, quietAuto, quietFrom, quietTo, muted, remindEvents, remindTasks, remindBefore, remindAt
//   sound       sound, alertVolume                     lock    lockAfter, lockMessage, saver, saverAfter
//   power       serverAwake, hideBattery               input   oneClick, titleClick, spelling, shortcuts
//   region      locale, clock24, clockSeconds, clockNoDate, weekStart
//   startup     startup, reopen                                storage trashDays
// Settings kept in the browser are listed in prefs.js.
import { api, formatSize, formatDate, dirname, filesChanged, kindOf } from './api.js';
import { h, icon, attempt, toast, confirmBox, dialog } from './ui.js';
import { openWindow, windows } from './wm.js';
import { WALLPAPERS, ACCENTS, currentLook, applyLook, drawWallpaper } from './wallpaper.js';
import { saveLook, saveDevice, deviceLook, resetDevice, avatar } from './prefs.js';
import { SOUNDS, playSound, notify } from './notify.js';
import { lock, showSaver } from './control.js';
import { restartServer, shutDownServer, signOut, comeBack } from './power.js';
import { chooseFile } from './thirdparty.js';
import { installedApps, loadApps, packages, openStore, ASKS } from './store.js';
import { openFiles, openTrash } from './files.js';
import { unsaved } from './apps.js';
import { REMINDERS } from './calendar.js';
import { drawQr } from './qr.js';
import { pushing, pushProblem, turnOnPush, turnOffPush, testPush, deviceName } from './push.js';
import { WIDGETS, widgetsOn, toggleWidget } from './widgets.js';
import { describe } from './share.js';
import { ACTIONS, actions, keysFor, setKeys, keysOf, usable, taken, showKeys } from './shortcuts.js';
import { openDuplicates } from './duplicates.js';

// ---- building blocks. Controls register here to be repainted when anything changes.
let live = [];
const bind = (el, paint) => { live.push(paint); paint(); return el; };
const group = (title, ...rows) => h('section.group', {}, title && h('h3', {}, title), h('div.rows', {}, rows));
const row = (label, hint, ...control) => h('div.row', {}, h('div.what', {}, label, hint && h('small', {}, hint)), h('div.ctl', {}, control));
const note = (...text) => h('p.note', {}, text);
const button = (label, onclick, cls = '') => h('button', { type: 'button', className: cls, onclick }, label);

function toggle(label, hint, get, set) {
  const b = h('button.switch', { type: 'button', role: 'switch', 'aria-label': label, onclick: () => set(!get()) });
  return row(label, hint, bind(b, () => b.setAttribute('aria-checked', !!get())));
}
/** options: [[value, label], …] */
function choose(label, hint, options, get, set) {
  const s = h('select', { 'aria-label': label, onchange: () => set(options[s.selectedIndex][0]) }, options.map(([, l]) => h('option', {}, l)));
  return row(label, hint, bind(s, () => { s.selectedIndex = Math.max(0, options.findIndex(([v]) => v === get())); }));
}
function slide(label, hint, { min = 0, max = 1, step = 0.01 }, get, set, show = (v) => `${Math.round(v * 100)}%`) {
  const out = h('output', {});
  const i = h('input', { type: 'range', min, max, step, 'aria-label': label, oninput: () => set(Number(i.value)) });
  return row(label, hint, bind(i, () => { i.value = get(); out.textContent = show(get()); }), out);
}
function time(label, get, set) {
  const i = h('input.short', { type: 'time', required: true, 'aria-label': label, onchange: () => i.value && set(i.value) });
  return row(label, null, bind(i, () => { i.value = get(); }));
}
function words(label, hint, key, placeholder, maxLength) {
  const i = h('input', { 'aria-label': label, placeholder, maxLength, onchange: () => saveLook({ [key]: i.value.trim() }) });
  return row(label, hint, bind(i, () => { if (document.activeElement !== i) i.value = currentLook()[key] ?? ''; }));
}
const look = (key, otherwise) => () => currentLook()[key] ?? otherwise;
const set = (key) => (v) => saveLook({ [key]: v });
const mine = (key) => () => deviceLook()[key];
const setMine = (key) => (v) => saveDevice({ [key]: v });
const only = (el, when) => bind(el, () => { el.hidden = !when(); });
const fact = (label, value) => row(label, null, h('span.fact', {}, value || '–'));
/** A row to see and change one keyboard shortcut. */
function shortcut(a) {
  const b = h('button', { type: 'button', 'aria-label': `Change shortcut: ${a.name}` });
  const clear = button('Clear', () => setKeys(a, ''));
  const paint = () => { if (!b.classList.contains('recording-keys')) b.textContent = showKeys(keysFor(a)); clear.hidden = !keysFor(a); };
  const stop = () => { b.classList.remove('recording-keys'); b.removeEventListener('keydown', press, true); b.removeEventListener('blur', stop); paint(); };
  const press = (e) => {
    if (e.key === 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') return stop();
    const keys = keysOf(e);
    if (!keys) return;
    if (!usable(keys)) return toast('Use Ctrl, Alt, Option or ⌘ together with another key', { error: true });
    const other = taken(keys, a);
    if (other) return toast(`That’s already used for “${other.name}”`, { error: true });
    setKeys(a, keys);
    stop();
  };
  b.onclick = () => { b.classList.add('recording-keys'); b.textContent = 'Press the keys…'; b.addEventListener('keydown', press, true); b.addEventListener('blur', stop); b.focus(); };
  return row(a.name, null, bind(clear, paint), b);
}
/** A group filled in once the server answers. */
function later(load, build) {
  const el = h('div', {}, h('p.note', {}, 'Loading…'));
  attempt(load).then((d) => (d ? el.replaceChildren(...[build(d)].flat()) : el.replaceChildren(note('Couldn’t load this.'))));
  return el;
}

const span = (s) => (s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 86400)} days ${Math.floor((s % 86400) / 3600)} h`);

// ---- panes
function account() {
  const pic = h('div', {});
  const pick = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => attempt(async () => {
    const bmp = await createImageBitmap(pick.files[0]).catch(() => { throw new Error('Your browser can’t read that picture'); });
    const c = h('canvas', { width: 192, height: 192 }), side = Math.min(bmp.width, bmp.height);
    c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 192, 192);
    saveLook({ avatar: c.toDataURL('image/jpeg', 0.85) });
  }) });
  const remove = button('Remove', () => saveLook({ avatar: null }));
  bind(pic, () => { pic.replaceChildren(avatar()); remove.hidden = !currentLook().avatar; });

  const field = (label, autocomplete, minLength) => h('input', { type: 'password', required: true, autocomplete, minLength, 'aria-label': label, placeholder: label });
  const current = field('Current password', 'current-password', 1);
  const next = field('New password (10 characters or more)', 'new-password', 10);
  const form = h('form.stack', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!(await attempt(() => api.post('/api/password', { current: current.value, password: next.value })))) return;
      form.reset();
      toast('Password changed. Your other devices have been signed out.');
      drawDevices();
    },
  }, h('input', { type: 'text', autocomplete: 'username', value: 'me', hidden: true }), current, next, h('button', {}, 'Change password'));

  const devices = h('div', {});
  const end = async (body) => { await attempt(() => api.post('/api/sessions/end', body)); drawDevices(); };
  const drawDevices = async () => {
    const all = await attempt(() => api.get('/api/sessions'));
    if (all) {
      devices.replaceChildren(group('Signed-in devices', ...all.map((s) => row(deviceName(s.agent), s.current ? 'This device' : s.seen ? `Last used ${formatDate(s.seen)}` : 'Signed in before this list existed', !s.current && button('Sign out', () => end({ id: s.id }))))),
        ...(all.length > 1 ? [button('Sign out all other devices', () => end({}), 'danger')] : []));
    }
  };
  drawDevices();
  return [
    h('div.me', {}, pic, h('div', {}, button('Choose picture…', () => pick.click()), ' ', remove), pick),
    group(null, words('Your name', 'Shown on the lock screen', 'name', 'Not set', 60), words('Server name', 'Shown in the browser tab', 'serverName', 'myserver', 60)),
    group('Password', h('div.row', {}, form)), twoFactor(drawDevices), devices,
    button('Sign Out', signOut),
  ];
}

function network() {
  const speed = h('span.fact', {}, '…');
  (async () => {
    const times = [];
    for (let i = 0; i < 4; i++) {
      const t = performance.now();
      if (!(await api.get('/api/state').catch(() => null))) return void (speed.textContent = 'Not connected');
      times.push(performance.now() - t);
    }
    speed.textContent = `Connected, answers in ${Math.max(1, Math.round(Math.min(...times)))} ms`;
  })();
  const safe = location.protocol === 'https:' ? 'Yes, over HTTPS' : ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? 'Not needed: you’re on the server itself' : 'No. Others on this network could read what you send';
  return [
    group('This connection', row('Server', null, speed), fact('Address', location.host), fact('Encrypted', safe)),
    later(() => api.get('/api/system'), (s) => {
      const local = ['127.0.0.1', '::1'].includes(s.address);
      return [group('Server', fact('Computer name', s.host), fact('Network addresses', s.addresses.join(', ')), fact('Port', String(s.port)),
        fact('Who can connect', s.docker ? 'Set by BIND in the .env file' : local ? 'Only the computer it runs on' : 'Any device that can reach it')),
      !s.docker && local && note('To use it from your phone or another computer, see “Reaching it from other devices” in the README. Tailscale is the simplest safe way.')];
    }),
    note('Wi-Fi, Bluetooth and VPN belong to the computer you’re sitting at. A web page can’t change them, so use that computer’s own settings.'),
  ];
}

function notices() {
  const allow = async () => {
    if (deviceLook().desktopAlerts) return saveDevice({ desktopAlerts: false });
    const ok = window.Notification && (await Notification.requestPermission()) === 'granted';
    saveDevice({ desktopAlerts: !!ok });
    if (!ok) toast(window.Notification ? 'Your browser is blocking notifications from this page. Allow them in its settings.' : 'This browser only allows this over HTTPS or on the server itself', { error: true });
  };
  const sources = () => [['calendar', 'Calendar'], ['tasks', 'Tasks'], ['clock', 'Clock'], ...installedApps().filter((a) => a.id.startsWith('app:') && !a.id.startsWith('app:link-')).map((a) => [a.id, a.name])];
  const muted = () => currentLook().muted ?? [];
  const before = ['0', '5', '10', '30', '60', '1440'].map((v) => [Number(v), REMINDERS[v]]);
  const problem = pushProblem();
  const devices = h('div', {});
  const drawDevices = () => attempt(() => api.get('/api/push')).then((r) => r && devices.replaceChildren(...(r.devices.length ? [group('Devices that get them while closed', ...r.devices.map((d) => row(d.name, `Since ${formatDate(d.created)}`)))] : [])));
  drawDevices();
  const closed = async () => {
    const was = pushing();
    if (await attempt(async () => { await (was ? turnOffPush() : turnOnPush()); return true; })) toast(was ? 'Turned off on this device' : 'Turned on for this device');
    refresh();
    drawDevices();
  };
  return [
    group(null, toggle('Do Not Disturb', 'Notifications are kept behind the clock without a message or sound', look('quiet'), set('quiet')),
      toggle('Turn on every day at set times', null, look('quietAuto'), set('quietAuto')),
      only(time('From', look('quietFrom', '22:00'), set('quietFrom')), look('quietAuto')), only(time('To', look('quietTo', '07:00'), set('quietTo')), look('quietAuto'))),
    group('Reminders', toggle('Calendar events', null, look('remindEvents', true), set('remindEvents')),
      choose('Remind me', 'Each event can also have its own reminder', before, look('remindBefore', 10), set('remindBefore')),
      toggle('Tasks on the day they’re due', null, look('remindTasks', true), set('remindTasks')),
      time('Tasks and all-day events at', look('remindAt', '09:00'), set('remindAt'))),
    group('On this device', problem && !pushing() ? row('Show when the desktop is closed', problem) : toggle('Show when the desktop is closed', 'Reminders, alarms and timers, sent by your server', pushing, closed),
      only(row('Try it', 'It should appear within a few seconds', button('Send a test', () => attempt(testPush))), pushing), toggle('Show when I’m in another tab or app', 'Uses your browser’s notifications', mine('desktopAlerts'), allow)),
    group('Allow notifications from', ...sources().map(([id, name]) => toggle(name, null, () => !muted().includes(id), (on) => saveLook({ muted: on ? muted().filter((m) => m !== id) : [...muted(), id] })))),
    button('Send a test notification', () => notify({ app: 'settings', title: 'Test', body: 'This is what notifications look like' })),
    devices,
    note('Anything missed in the last 12 hours is listed behind the clock when you come back. To reach a closed desktop, the server has to be running and online. Messages go through your browser maker’s service (Apple, Google, Microsoft or Mozilla), encrypted so that they can’t read them. Do Not Disturb holds back reminders, but not alarms and timers.'),
  ];
}

const sound = () => [
  group('Main volume, on this device', slide('Volume', 'Applies to Music, videos and notification sounds', {}, mine('volume'), (volume) => saveDevice({ volume, muted: false })), toggle('Mute', null, mine('muted'), setMine('muted'))),
  group('Notification sound',
    choose('Sound', null, [...Object.entries(SOUNDS).map(([id, s]) => [id, s.name]), ['none', 'None']], look('sound', 'chime'), (v) => { saveLook({ sound: v }); playSound(v); }),
    slide('Loudness', 'Compared with the main volume', {}, look('alertVolume', 0.7), set('alertVolume')), row('Test', null, button('Play', () => playSound()))),
  note('Installed apps and iPhones control their own volume. Speakers and microphones are chosen in your computer’s own settings.'),
];

function appearance() {
  const walls = h('div.walls', {}, Object.entries(WALLPAPERS).map(([id, w]) => {
    const c = h('canvas');
    drawWallpaper(c, id, 150, 90);
    return h('button.wall', { type: 'button', 'data-id': id, onclick: () => saveLook({ wallpaper: id, image: null }) }, c, w.name);
  }));
  const themes = h('div.segmented', { role: 'group', 'aria-label': 'Theme' }, ['auto', 'light', 'dark'].map((t) =>
    h('button', { type: 'button', 'data-theme-id': t, onclick: () => saveLook({ theme: t }) }, { auto: 'Match device', light: 'Light', dark: 'Dark' }[t])));
  const accents = h('div.accents', { role: 'group', 'aria-label': 'Accent colour' }, ['auto', ...Object.keys(ACCENTS)].map((id) => {
    const b = h('button', { type: 'button', title: id === 'auto' ? 'From the wallpaper' : id[0].toUpperCase() + id.slice(1), 'data-id': id, onclick: () => saveLook({ accent: id }) });
    b.setAttribute('aria-label', b.title);
    if (id !== 'auto') b.style.backgroundColor = ACCENTS[id][0];
    return b;
  }));
  const file = h('span.fact', {});
  live.push(() => {
    const l = currentLook();
    for (const b of walls.children) b.setAttribute('aria-pressed', !l.image && b.dataset.id === l.wallpaper);
    for (const b of themes.children) b.setAttribute('aria-pressed', b.dataset.themeId === (l.theme ?? 'auto'));
    for (const b of accents.children) b.setAttribute('aria-pressed', b.dataset.id === (l.accent ?? 'auto'));
    file.textContent = l.image ? l.image.split('/').at(-1) : '';
  });
  live.at(-1)();
  const pick = async () => {
    const path = await chooseFile('the wallpaper', (i) => kindOf(i) === 'image');
    if (path) saveLook({ image: path });
  };
  return [
    group(null, row('Theme', null, themes), row('Accent colour', 'The first one follows the wallpaper', accents)),
    group('Wallpaper', h('div.row', {}, walls), row('Your own picture', null, file, button('Choose…', pick)),
      only(choose('Picture fit', null, [['cover', 'Fill the screen'], ['contain', 'Show all of it']], look('imageFit', 'cover'), set('imageFit')), look('image'))),
  ];
}

const access = () => [
  group('On this device', choose('Text size', 'Makes everything inside windows bigger or smaller', [[0.9, 'Small'], [1, 'Standard'], [1.15, 'Large'], [1.3, 'Extra large'], [1.5, 'Largest']], mine('textSize'), setMine('textSize'))),
  group('Everywhere', toggle('Reduce motion', 'No sliding, growing or fading', look('calm'), set('calm')), toggle('Reduce transparency', 'Solid menus, Dock and sidebars', look('opaque'), set('opaque')),
    toggle('Increase contrast', 'Darker text and clearer lines', look('contrast'), set('contrast'))),
];

const dock = () => [
  group('Dock', slide('Size', null, { min: 32, max: 72, step: 1 }, look('dockSize', 48), set('dockSize'), (v) => `${v} px`),
    choose('Growing icons', 'When the pointer moves over them', [[0, 'Off'], [0.25, 'A little'], [0.45, 'Medium'], [0.8, 'A lot']], look('dockGrow', 0.45), set('dockGrow')),
    toggle('Hide the Dock until I need it', 'Move the pointer to the bottom edge to bring it back', look('dockHide'), set('dockHide')),
    toggle('Show dots under open apps', null, () => !currentLook().dockNoDots, (on) => saveLook({ dockNoDots: !on })),
    row('Apps in the Dock', 'Right-click any app to add or remove it', button('Restore standard apps', () => saveLook({ dock: undefined })))),
  group('Widgets', ...Object.entries(WIDGETS).map(([id, name]) => toggle(name, null, () => widgetsOn().includes(id), () => toggleWidget(id)))),
  note('Widgets sit on the left of the desktop. Phones don’t show them.'),
  group('Desktop and files', toggle('Show files on the desktop', null, () => !currentLook().emptyDesktop, (on) => saveLook({ emptyDesktop: !on })),
    toggle('Show hidden files', 'Those whose names start with a dot', () => !currentLook().hideDots, (on) => { saveLook({ hideDots: !on }); filesChanged(); })),
  note('Drag a window to the left or right edge to fill half the screen, or to the top to fill all of it.'),
];

const display = () => [
  group('On this device', slide('Brightness', 'Dims this page. It can’t go brighter than the screen is set to', { min: 0.3 }, mine('brightness'), setMine('brightness')),
    row('Full screen', null, button('Switch', () => attempt(() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()))))),
  group('Night Shift', choose('Warmer colours', 'Easier on the eyes in the evening', [['off', 'Off'], ['on', 'On'], ['auto', 'At set times']], look('night', 'off'), set('night')),
    only(time('From', look('nightFrom', '20:00'), set('nightFrom')), () => currentLook().night === 'auto'), only(time('To', look('nightTo', '07:00'), set('nightTo')), () => currentLook().night === 'auto'),
    slide('Warmth', null, { min: 0.1 }, look('warmth', 0.5), set('warmth'))),
  note('Resolution, external screens and colour profiles are set on the computer you’re sitting at.'),
];

const MINUTES = [1, 2, 5, 10, 15, 30, 60].map((m) => [m, m === 60 ? '1 hour' : m === 1 ? '1 minute' : `${m} minutes`]);
const lockPane = () => [
  group('Lock', choose('Lock when I’m away for', 'You’ll need your password to come back. Open windows stay open', [[0, 'Never'], ...MINUTES], look('lockAfter', 0), set('lockAfter')),
    words('Message on the lock screen', 'For example, how to reach you if it’s found', 'lockMessage', 'None', 120), row('Lock now', 'Or press Control + Alt (Option) + L', button('Lock', lock))),
  group('Screen saver', choose('Show', null, [['none', 'Nothing'], ['clock', 'Clock'], ['photos', 'Clock and my photos']], look('saver', 'none'), set('saver')),
    only(choose('Start after', null, MINUTES, look('saverAfter', 5), set('saverAfter')), () => !['none', undefined].includes(currentLook().saver)),
    only(row('Preview', 'Move the pointer to end it', button('Start', () => setTimeout(() => showSaver(currentLook().saver), 300))), () => !['none', undefined].includes(currentLook().saver))),
  note('Playing a video counts as being here.'),
];

function power() {
  const own = h('span.fact', {}, 'Your browser doesn’t say');
  navigator.getBattery?.().then((b) => { own.textContent = `${Math.round(b.level * 100)}%${b.charging ? ', plugged in' : ''}`; }, () => {});
  return [
    group('This device', row('Battery', null, own), toggle('Show battery in the menu bar', 'Where the browser allows it', () => !currentLook().hideBattery, (on) => saveLook({ hideBattery: !on })),
      toggle('Keep the screen on', 'While this page is in front', mine('stayOn'), setMine('stayOn'))),
    later(() => api.get('/api/system'), (s) => group('Server', fact('Battery', s.battery ? `${s.battery.percent}%${s.battery.charging ? ', plugged in' : ''}` : 'None'),
      s.canStayAwake && toggle('Keep the Mac awake while the server runs', 'So you can reach it from other devices. It still sleeps if you close the lid', look('serverAwake'), set('serverAwake')),
      row('Restart the server', 'Starts it afresh; the computer stays on', button('Restart…', restartServer)), row('Shut down the server', null, button('Shut Down…', shutDownServer, 'danger')))),
  ];
}

const apple = /Mac|iPhone|iPad/.test(navigator.platform);
const cmd = apple ? '⌘' : 'Ctrl';
const KEYS = [
  ['Open what’s selected', ['Enter']], ['Quick Look', ['Space']], ['Rename', ['F2']], ['Copy, cut, paste', [cmd, 'C / X / V']],
  ['Select everything', [cmd, 'A']], ['Move to Trash', [apple ? '⌫' : 'Delete']], ['Save in Text Editor and Notes', [cmd, 'S']], ['Bold, italic in Notes', [cmd, 'B / I']], ['Next or previous picture', ['← →']],
];
const input = () => [
  group('Mouse and trackpad', choose('Open files and folders with', null, [[false, 'Double-click'], [true, 'Single click']], look('oneClick', false), set('oneClick')),
    choose('Double-click a window’s title bar to', null, [['zoom', 'Zoom'], ['minimise', 'Minimise'], ['none', 'Do nothing']], look('titleClick', 'zoom'), set('titleClick'))),
  group('Typing', toggle('Check spelling', 'In notes and text files opened from now on. Uses your browser’s dictionary', look('spelling', true), set('spelling'))),
  group('Shortcuts you can change', ...ACTIONS.map(shortcut)),
  h('details', {}, h('summary', {}, 'Shortcuts for opening apps'), group(null, ...actions().filter((a) => a.id.startsWith('app:')).map(shortcut))),
  group('Other shortcuts', ...KEYS.map(([what, keys]) => row(what, null, keys.map((k) => h('kbd', {}, k))))),
  note('Your browser and computer keep some keys for themselves, such as ⌘W and ⌘Tab. Those can’t be used here.'),
  note('Pointer speed, scroll direction and keyboard layout come from the computer you’re sitting at.'),
];

function region() {
  const saveRegion = (key) => (v) => { saveLook({ [key]: v }); for (const e of ['region-changed', 'files-changed']) window.dispatchEvent(new Event(e)); };
  const name = (l) => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(l); } catch { return l; } };
  const locales = ['en-GB', 'en-US', 'en-IN', 'en-AU', 'en-CA', 'bn-IN', 'hi-IN', 'ta-IN', 'te-IN', 'mr-IN', 'de-DE', 'es-ES', 'fr-FR', 'it-IT', 'nl-NL', 'pl-PL', 'pt-BR', 'sv-SE', 'tr-TR', 'ja-JP', 'ko-KR', 'zh-CN'];
  const example = h('span.fact', {});
  bind(example, () => { example.textContent = formatDate(Date.now()); });
  return [
    group('Formats', choose('Dates in the style of', null, [['', `Match device (${navigator.language})`], ...locales.map((l) => [l, name(l)])], look('locale', ''), saveRegion('locale')),
      choose('Clock', null, [[null, 'Usual for that style'], [false, '12-hour'], [true, '24-hour']], look('clock24', null), saveRegion('clock24')),
      choose('Weeks start on', null, [[null, 'Usual for that style'], [1, 'Monday'], [0, 'Sunday'], [6, 'Saturday']], look('weekStart', null), saveRegion('weekStart')), row('Example', null, example)),
    group('Menu bar clock', toggle('Show the date', null, () => !currentLook().clockNoDate, (on) => saveLook({ clockNoDate: !on })), toggle('Show seconds', null, look('clockSeconds'), set('clockSeconds'))),
    group('Time zone', fact('This device', Intl.DateTimeFormat().resolvedOptions().timeZone)),
    note('The time and time zone come from the device you’re using. Menus and buttons are only in English so far.'),
  ];
}

function startup() {
  const on = () => currentLook().startup ?? [];
  return [
    group(null, toggle('Reopen windows from last time', 'After reloading the page or restarting the server. Each device remembers its own', look('reopen', true), set('reopen'))),
    group('Always open', ...ALL().map((a) => toggle(a.name, null, () => on().includes(a.id), (yes) => saveLook({ startup: yes ? [...on(), a.id] : on().filter((i) => i !== a.id) })))),
  ];
}
const ALL = () => [['files', 'Files'], ['notes', 'Notes'], ['photos', 'Photos'], ['music', 'Music'], ['calendar', 'Calendar'], ['tasks', 'Tasks'], ['bookmarks', 'Bookmarks'], ['contacts', 'Contacts'], ['clock', 'Clock'], ['calculator', 'Calculator'], ['assistant', 'Assistant']].map(([id, name]) => ({ id, name }))
  .concat(installedApps().filter((a) => !a.id.startsWith('app:link-')));

function privacy() {
  const list = h('div', {});
  const draw = () => {
    const apps = packages();
    list.replaceChildren(...apps.map((a) => {
      const wants = a.requested ?? a.permissions;
      const change = async (p, on) => {
        const ok = await attempt(() => api.post('/api/apps/permissions', { id: a.id, permissions: on ? [...a.permissions, p] : a.permissions.filter((x) => x !== p) }));
        // An open window would keep the old permissions.
        if (ok) for (const w of windows()) if (w.app === `app:${a.id}`) await w.close();
        await attempt(loadApps);
      };
      return group(a.name, ...(wants.length ? wants.map((p) => toggle(ASKS[p], null, () => a.permissions.includes(p), (on) => change(p, on))) : [row('Asked for no permissions', null)]));
    }), ...(apps.length ? [] : [note('You haven’t installed any apps.')]));
  };
  draw();
  const changed = () => (list.isConnected ? draw() : window.removeEventListener('apps-changed', changed));
  window.addEventListener('apps-changed', changed);
  const links = h('div', {});
  const drawLinks = () => attempt(() => api.get('/api/shares')).then((all) => all && links.replaceChildren(group('Shared links',
    ...all.map((s) => row(s.path, describe(s), button('Stop sharing', async () => { await attempt(() => api.post('/api/shares/remove', { token: s.token })); drawLinks(); }, 'danger'))),
    ...(all.length ? [] : [row('None', 'To share something, right-click it in Files and choose Share…')]))));
  drawLinks();
  const key = h('span.fact', {}, '…'), remove = button('Remove', async () => { if (await attempt(() => api.put('/api/ai/key', { key: '' }))) paint(); }, 'danger');
  const paint = () => attempt(() => api.get('/api/ai')).then((s) => { if (s) { key.textContent = s.fromEnv ? 'Set when the server was started' : s.ready ? 'Saved on the server' : 'None'; remove.hidden = !s.ready || s.fromEnv; } });
  paint();
  return [
    links, h('h3.over', {}, 'What installed apps may do'), list, button('Open App Store', openStore),
    group('Assistant', row('Anthropic API key', 'Used only by Assistant', key, remove)),
    later(() => api.get('/api/apps'), (s) => group('Terminal', row(s.terminal ? 'On' : 'Off', s.terminal ? 'Anyone signed in can run commands on the server. Start it without TERMINAL=1 to turn this off' : 'Can only be turned on where the server is started'))),
    group('This browser', row('Notification history', null, button('Clear', () => { localStorage.removeItem('notices'); toast('Cleared. Reload the page to see it.'); }))),
  ];
}

const PARTS = { photos: 'Photos', videos: 'Videos', music: 'Music', documents: 'Documents', other: 'Other files', trash: 'Trash', versions: 'Earlier versions of files', apps: 'Installed apps', previews: 'Photo previews' };
function storage() {
  const box = h('div', {});
  const draw = () => box.replaceChildren(later(() => api.get('/api/system/usage'), ({ kinds, largest, disk }) => {
    const used = Object.values(kinds).reduce((a, b) => a + b, 0);
    const bar = h('div.usage', { role: 'img', 'aria-label': `${formatSize(used)} used by this server` }, Object.entries(kinds).filter(([, n]) => n).map(([k, n]) => {
      const s = h('i', { className: `k-${k}`, title: `${PARTS[k]}: ${formatSize(n)}` });
      s.style.flexGrow = n;
      return s;
    }));
    return [
      group(null, h('div.row.wide', {}, h('strong', {}, `${formatSize(disk.free)} free of ${formatSize(disk.total)}`), h('small', {}, `This server uses ${formatSize(used)}`), used > 0 && bar),
        ...Object.entries(PARTS).map(([k, label]) => h('div.row', {}, h('div.what.key', {}, h('i', { className: `k-${k}` }), label), h('div.ctl', {},
          k === 'trash' && kinds.trash > 0 && button('Open', openTrash), k === 'versions' && kinds.versions > 0 && button('Clear…', async () => {
            if (!(await confirmBox({ title: 'Delete all earlier versions?', text: 'Your files stay as they are now, but you can’t go back to how they were before.', buttons: [{ label: 'Delete', value: true, danger: true }] }))) return;
            await attempt(() => api.post('/api/versions/clear'));
            draw();
          }), k === 'previews' && kinds.previews > 0 && button('Clear', async () => { await attempt(() => api.post('/api/system/previews')); draw(); }), h('span.fact', {}, formatSize(kinds[k])))))),
      largest.length > 0 && group('Biggest files', ...largest.map((f) => row(f.path.split('/').at(-1), dirname(f.path) || 'Home', h('span.fact', {}, formatSize(f.size)), button('Show', () => openFiles(dirname(f.path)))))),
    ].filter(Boolean);
  }));
  draw();
  return [box, group('Tidy up', row('Duplicate files', 'Find files that are exactly the same', button('Find…', openDuplicates))), group('Trash', choose('Delete for good after', 'Counted from when you moved it to the Trash. Can’t be undone', [[0, 'Never, I’ll empty it myself'], [7, '7 days'], [30, '30 days'], [90, '90 days']], look('trashDays', 0), async (days) => {
    if (days && !(await confirmBox({ title: `Delete things that have been in the Trash for ${days} days?`, text: 'Anything already older than that is deleted now, for good.', buttons: [{ label: 'Turn on', value: true, danger: true }] }))) return refresh();
    saveLook({ trashDays: days });
  }))];
}

function backup() {
  const box = h('div', {});
  const draw = (s) => {
    // Kept on its own on the server, so it's read and saved here rather than with the other settings.
    const put = async (change) => {
      const next = await attempt(() => api.put('/api/system/backups', { every: s.every, keep: s.keep, dir: s.dir, ...change }));
      draw(next ?? s);
      if (next?.running) setTimeout(load, 2500);
    };
    const dir = h('input', { 'aria-label': 'Backup folder', placeholder: s.folder, value: s.dir, spellcheck: false, onchange: () => put({ dir: dir.value }) });
    const now = button(s.running ? 'Backing up…' : 'Back up now', async () => {
      now.disabled = true;
      now.textContent = 'Backing up…';
      const r = await attempt(() => api.post('/api/system/backups'));
      r ? draw(r) : load();
      if (r) toast('Backup made');
    }, 'primary');
    now.disabled = s.running;
    live = [];
    box.replaceChildren(
      group('Automatic backups',
        choose('Make a backup', 'Runs whenever the server is on and it’s time', [[0, 'Never'], [1, 'Every day'], [7, 'Every week']], () => s.every, (every) => put({ every })),
        choose('Keep', 'Older automatic backups are deleted', [3, 7, 14, 30].map((n) => [n, `The last ${n}`]), () => s.keep, (keep) => put({ keep })),
        row('Folder on the server', s.dir ? 'Clear this to go back to the standard folder' : 'Better: a folder on another drive, such as /Volumes/My Drive/Backups', dir),
        row(s.last ? `Last backup ${formatDate(s.last)}` : 'No automatic backup yet', s.error, now)),
      ...(s.dir ? [] : [note('The standard folder is on the same disk as your files. It helps if you delete something by mistake, but not if that disk breaks.')]),
      ...(s.list.length ? [group('Backups in that folder', ...s.list.map((b) => row(formatDate(b.made), b.name, h('span.fact', {}, formatSize(b.size)))))] : []));
  };
  const load = async () => { const s = await attempt(() => api.get('/api/system/backups')); if (s) draw(s); };
  load();
  return [
    box,
    group('By hand', row('Download a backup', 'One .tar file with your files, Trash, notes, calendar, tasks, bookmarks, apps and settings', h('a.button', { href: '/api/system/backup', download: '' }, 'Download'))),
    note('Keep backups private: anyone who has one can read your files. They leave out your AI key and signed-in devices.'),
    group('To restore', h('div.row.wide', {}, h('ol', {}, h('li', {}, 'Stop the server.'), h('li', {}, 'In the server’s folder, rename “data” to “data-old” so nothing is mixed up.'),
      h('li', {}, 'Unpack the backup there: ', h('code', {}, 'tar -xf the-backup.tar')), h('li', {}, 'Start the server and sign in with the password from that time.')))),
  ];
}

/** Turning on the second sign-in step: password, QR code, then recovery codes. */
async function setUpTwoFactor(password) {
  const s = await attempt(() => api.post('/api/2fa', { action: 'start', password }));
  if (!s) return;
  const name = encodeURIComponent((currentLook().serverName || 'myserver').slice(0, 30));
  const uri = `otpauth://totp/${name}:me?secret=${s.secret}&issuer=${name}`;
  const codes = await dialog((done) => {
    const code = h('input', { required: true, autofocus: true, autocomplete: 'one-time-code', inputMode: 'numeric', maxLength: 7, placeholder: '6 digits', 'aria-label': 'Code from the app' });
    const error = h('p.error', { role: 'alert' });
    const canvas = h('canvas.qr', { role: 'img', 'aria-label': 'QR code' });
    try { drawQr(canvas, uri); } catch { canvas.hidden = true; }
    return h('form.two', {
      onsubmit: async (e) => {
        e.preventDefault();
        try { done((await api.post('/api/2fa', { action: 'enable', code: code.value })).codes); } catch (err) { error.textContent = err.message; code.select(); }
      },
    }, h('h2', {}, 'Connect your authenticator app'),
    h('p', {}, 'Scan this with an app such as Google Authenticator, 1Password or Apple Passwords. On the phone itself, ', h('a', { href: uri }, 'tap here'), ' instead.'),
    canvas, h('p', {}, 'Or type this key: ', h('code', {}, s.secret.match(/.{4}/g).join(' '))),
    code, error, h('div.actions', {}, h('button', { type: 'button', onclick: () => done(null) }, 'Cancel'), h('button.primary', {}, 'Turn on')));
  });
  if (!codes) return;
  // Escape would lose them for good, so it only brings this back.
  while (!(await dialog((done) => {
    const text = `Recovery codes for ${currentLook().serverName || 'myserver'}. Each works once.\n\n${codes.join('\n')}\n`;
    const saved = h('input', { type: 'checkbox', onchange: () => { finish.disabled = !saved.checked; } });
    const finish = h('button.primary', { type: 'button', disabled: true, onclick: () => done(true) }, 'Done');
    return h('div', {}, h('h2', {}, 'Save your recovery codes'),
      h('p', {}, 'Two-factor sign-in is on. If you lose your phone, each of these lets you sign in once. They won’t be shown again.'),
      h('pre.codes', {}, codes.join('\n')),
      h('button', { type: 'button', onclick: () => h('a', { href: URL.createObjectURL(new Blob([text])), download: 'recovery-codes.txt' }).click() }, 'Download'),
      h('label.check', {}, saved, 'I’ve saved them somewhere other than this server'), h('div.actions', {}, finish));
  }))) { /* again */ }
}
const askPassword = (title, label) => dialog((done) => {
  const p = h('input', { type: 'password', required: true, autocomplete: 'current-password', 'aria-label': 'Your password', placeholder: 'Your password' });
  return h('form', { onsubmit: (e) => { e.preventDefault(); done(p.value); } }, h('h2', {}, title), p,
    h('div.actions', {}, h('button', { type: 'button', onclick: () => done(null) }, 'Cancel'), h('button.primary', {}, label)));
});
function twoFactor(changed) {
  const box = h('div', {});
  const load = async () => {
    const s = await attempt(() => api.get('/api/2fa'));
    if (!s) return;
    box.replaceChildren(group('Two-factor sign-in',
      row(s.on ? 'On' : 'Off', s.on ? `New devices need a code from your authenticator app. ${s.codesLeft} of 10 recovery codes left` : 'Ask for a code from your phone as well as your password. Do this if the server can be reached from outside your home',
        s.on ? button('Turn off…', async () => {
          const password = await askPassword('Turn off two-factor sign-in?', 'Turn Off');
          if (password && await attempt(() => api.post('/api/2fa', { action: 'disable', password }))) load();
        }, 'danger') : button('Turn on…', async () => {
          const password = await askPassword('Turn on two-factor sign-in', 'Continue');
          if (!password) return;
          await setUpTwoFactor(password);
          load();
          changed();
        }))));
  };
  load();
  return box;
}

let askInstall = null; // the browser's own prompt, if it offers one
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); askInstall = e; refresh(); });
window.addEventListener('appinstalled', () => { askInstall = null; refresh(); });
function install() {
  const inApp = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const b = button('Install…', async () => { const e = askInstall; askInstall = null; await e.prompt(); refresh(); }, 'primary');
  return [
    group(null, row('This device', inApp ? 'You’re using it as an app now' : 'Gives the server its own icon and window, without the browser’s bars', bind(b, () => { b.hidden = !askInstall; }))),
    group('Or do it yourself', row('Mac, Safari', 'File menu → Add to Dock'), row('Mac, Windows or Linux, Chrome or Edge', 'The install icon at the end of the address bar, or the ⋮ menu → Cast, save and share → Install'),
      row('iPhone and iPad, Safari', 'Share button → Add to Home Screen'), row('Android, Chrome', '⋮ menu → Add to Home screen')),
    !window.isSecureContext && note('This connection isn’t encrypted, so Chrome and Edge won’t offer to install it. Use an HTTPS address, for example through Tailscale; see “Reaching it from other devices” in the README.'),
    note('The app is only a window onto your server, so it needs a connection to it. You sign in once more the first time.'),
  ];
}

function updates() {
  const out = h('div', {});
  const check = button('Check for updates', async () => {
    check.disabled = true;
    check.textContent = 'Checking…';
    const r = await attempt(() => api.get('/api/system/update'));
    check.disabled = false;
    check.textContent = 'Check for updates';
    if (!r) return;
    if (!r.possible) return out.replaceChildren(note(r.docker ? 'In Docker, get the new version with “git pull”, then run “docker compose up -d --build”.' : 'This copy wasn’t downloaded with git, so it can’t update itself.'));
    if (!r.changes.length) return out.replaceChildren(note('You have the newest version.'));
    out.replaceChildren(group('What’s new', ...r.changes.map((c) => row(c, null))), button('Update and restart', async () => {
      if (!(await confirmBox({ title: 'Update and restart the server?', text: unsaved.size ? 'You have unsaved changes. They will be lost.' : 'Your files and settings are kept.', buttons: [{ label: 'Update', value: true, danger: unsaved.size > 0 }] }))) return;
      await attempt(async () => {
        const { boot } = await api.get('/api/state');
        await api.post('/api/system/update');
        await api.post('/api/system/restart');
        await comeBack(boot, 'Updating…');
      });
    }, 'primary'));
  });
  return [later(() => api.get('/api/system'), (s) => group(null, fact('Version', `${s.version}${s.commit ? ` (${s.commit})` : ''}`))), check, out];
}

function about() {
  const meter = (label) => {
    const p = h('progress', { max: 1, value: 0, 'aria-label': label }), t = h('small', {});
    return { el: h('div.row.wide', {}, h('div.pair', {}, h('span', {}, label), t), p), set: (v, text) => { p.value = v; t.textContent = text; } };
  };
  const cpu = meter('Processor'), memory = meter('Memory'), disk = meter('Disk');
  const facts = h('div', {});
  let first = true;
  const poll = async () => {
    const s = await api.get('/api/system').catch(() => null);
    if (s) {
      cpu.set(s.load, `${Math.round(s.load * 100)}%`);
      memory.set(s.memory.used / s.memory.total, `${formatSize(s.memory.used)} of ${formatSize(s.memory.total)}`);
      disk.set(1 - s.disk.free / s.disk.total, `${formatSize(s.disk.total - s.disk.free)} of ${formatSize(s.disk.total)}`);
      if (first) {
        facts.replaceChildren(group('Computer', fact('Name', s.host), fact('System', `${s.os} ${s.release} (${s.arch})${s.docker ? ', in Docker' : ''}`), fact('Processor', `${s.cpu || 'Unknown'}, ${s.cores} cores`), fact('Running for', span(s.machineUptime))),
          group('Server', fact('Version', `${s.version}${s.commit ? ` (${s.commit})` : ''}`), fact('Node.js', s.node), fact('Running for', span(s.uptime))));
      }
      first = false;
    }
    if (cpu.el.isConnected && !document.querySelector('.sign-in')) setTimeout(poll, 3000);
  };
  setTimeout(poll);
  return [group('Right now', cpu.el, memory.el, disk.el), facts,
    group('Reset', row('Put all settings back to how they were', 'Your files, notes, calendar, apps and password stay', button('Reset…', async () => {
      if (!(await confirmBox({ title: 'Reset all settings?', text: 'This includes your name, picture, wallpaper and Dock.', buttons: [{ label: 'Reset', value: true, danger: true }] }))) return;
      resetDevice();
      applyLook({});
      saveLook({});
    }, 'danger')))];
}

export const PANES = [
  { id: 'account', name: 'Account', icon: 'person', build: account, words: 'user name picture avatar password devices sessions sign out login two-factor 2fa authenticator security code' },
  { id: 'network', name: 'Network', icon: 'network', build: network, words: 'wifi wi-fi internet bluetooth vpn address ip https connection' },
  { id: 'notices', name: 'Notifications', icon: 'bell', build: notices, words: 'do not disturb focus reminders alerts quiet' },
  { id: 'sound', name: 'Sound', icon: 'sound', build: sound, words: 'volume mute audio alert speaker' },
  { id: 'appearance', name: 'Appearance', icon: 'paint', build: appearance, words: 'dark light theme mode accent colour color wallpaper background picture' },
  { id: 'access', name: 'Accessibility', icon: 'access', build: access, words: 'text size zoom motion transparency contrast larger font' },
  { id: 'dock', name: 'Desktop & Dock', icon: 'dock', build: dock, words: 'icons magnification hide hidden files taskbar' },
  { id: 'display', name: 'Display', icon: 'sun', build: display, words: 'brightness night shift warm blue light full screen' },
  { id: 'lock', name: 'Lock Screen', icon: 'lock', build: lockPane, words: 'screen saver screensaver away idle timeout message' },
  { id: 'power', name: 'Battery & Power', icon: 'battery', build: power, words: 'sleep awake restart shut down energy' },
  { id: 'input', name: 'Keyboard & Mouse', icon: 'keyboard', build: input, words: 'shortcuts trackpad click spelling typing keys' },
  { id: 'region', name: 'Date & Region', icon: 'clock', build: region, words: 'time clock language format 24-hour week seconds timezone' },
  { id: 'startup', name: 'Startup Apps', icon: 'start', build: startup, words: 'login items open automatically reopen windows restore' },
  { id: 'privacy', name: 'Privacy & Security', icon: 'shield', build: privacy, words: 'permissions apps api key terminal' },
  { id: 'storage', name: 'Storage', icon: 'disk', build: storage, words: 'disk space trash biggest files' },
  { id: 'backup', name: 'Backup', icon: 'backup', build: backup, words: 'restore export time machine automatic schedule' },
  { id: 'install', name: 'Use as an App', icon: 'dock', build: install, words: 'install pwa home screen dock standalone phone icon' },
  { id: 'updates', name: 'Software Update', icon: 'update', build: updates, words: 'version upgrade' },
  { id: 'about', name: 'About', icon: 'info', build: about, words: 'system information processor cpu memory ram reset uptime activity monitor' },
];

const refresh = () => live.forEach((paint) => paint());
let win = null, showPane, last = 'appearance';
export function openSettings(id) {
  if (win) {
    win.focus();
    return id && showPane(id);
  }
  const title = h('strong.heading', {});
  const body = h('div.prefs', { tabIndex: -1 });
  const nav = h('nav.side-list', { 'aria-label': 'Settings' });
  const none = h('p.empty', { hidden: true }, 'Nothing found.');
  const buttons = PANES.map((p) => h('button', { type: 'button', 'data-id': p.id, onclick: () => showPane(p.id) }, icon(p.icon), h('span', {}, p.name)));
  nav.append(...buttons, none);
  const filter = h('input', {
    type: 'search', placeholder: 'Search', 'aria-label': 'Search settings', 'data-autofocus': '',
    oninput: () => {
      const want = filter.value.trim().toLowerCase();
      PANES.forEach((p, i) => { buttons[i].hidden = !`${p.name} ${p.words}`.toLowerCase().includes(want); });
      none.hidden = buttons.some((b) => !b.hidden);
    },
    onkeydown: (e) => { if (e.key === 'Enter') buttons.find((b) => !b.hidden)?.click(); },
  });
  showPane = (which) => {
    const p = PANES.find((x) => x.id === which) ?? PANES[4];
    last = p.id;
    live = [];
    title.textContent = p.name;
    for (const b of buttons) b.classList.toggle('here', b.dataset.id === p.id);
    body.replaceChildren(...p.build().filter(Boolean));
    body.scrollTop = 0;
    split.classList.add('has-note');
  };
  const back = h('button.back', { type: 'button', onclick: () => split.classList.remove('has-note') }, '‹ Settings');
  const handle = h('div.toolbar', {}, title);
  const split = h('div.split.settings-app', {}, h('aside.places', {}, filter, nav), handle, h('div.pane', {}, back, body));
  const EVENTS = ['look-changed', 'device-changed'];
  for (const e of EVENTS) window.addEventListener(e, refresh);
  win = openWindow({
    state: () => last, title: 'Settings', app: 'settings', width: 820, height: 640, handle, content: split,
    onClose: () => { win = null; live = []; for (const e of EVENTS) window.removeEventListener(e, refresh); },
  });
  showPane(id ?? last);
  if (!id) split.classList.remove('has-note'); // a phone starts at the list
}
