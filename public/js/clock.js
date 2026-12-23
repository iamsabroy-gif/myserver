// World clock, alarms, timers and a stopwatch. Alarms and timers are kept on the
// server; notify.js rings them here and the server on your other devices.
import { Doc } from './api.js';
import { h, iconButton, attempt, dialog } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { dateText, firstDay, here } from './dates.js';
import { addDays, zoneNamed } from './when.js';
import { currentLook } from './wallpaper.js';

export const doc = new Doc('clock', { alarms: [], timers: [], zones: [] });
const MIN = 60_000;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
const dayName = (d, weekday = 'short') => dateText(new Date(2026, 1, 1 + d), { weekday }); // 1 February 2026 is a Sunday
const nextDay = (time) => { const now = Date.now(), t = here.day(now); return here.at(t, time) > now ? t : addDays(t, 1); };
/** An alarm for one day is over once it has rung. */
const isOn = (a) => a.on && (a.days.length > 0 || here.at(a.date, a.time) > Date.now());
const pad = (n) => String(n).padStart(2, '0');
const count = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)), hh = Math.floor(s / 3600); return `${hh ? `${hh}:` : ''}${hh ? pad(Math.floor(s / 60) % 60) : Math.floor(s / 60)}:${pad(s % 60)}`; };
const change = (fn) => attempt(() => doc.update(fn));
const field = (label, el) => h('label.field', {}, h('span', {}, label), el);
const city = (zone) => zone.split('/').at(-1).replace(/_/g, ' ');

const watch = { from: 0, before: 0, laps: [] }; // the stopwatch goes on while the window is closed
const watched = () => watch.before + (watch.from ? Date.now() - watch.from : 0);
const precise = (ms) => `${Math.floor(ms / 3600_000) ? `${Math.floor(ms / 3600_000)}:` : ''}${pad(Math.floor(ms / MIN) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(Math.floor(ms / 10) % 100)}`;

async function editAlarm(alarm) {
  const what = await dialog((done) => {
    const time = h('input', { type: 'time', required: true, value: alarm?.time ?? '07:00' });
    const label = h('input', { value: alarm?.label ?? '', placeholder: 'Alarm', maxLength: 100 });
    const days = [...DAYS.slice(firstDay()), ...DAYS.slice(0, firstDay())].map((d) => h('label.day-pick', { title: dayName(d, 'long') }, h('input', { type: 'checkbox', value: d, checked: !!alarm?.days.includes(d), 'aria-label': dayName(d, 'long') }), h('span', {}, dayName(d))));
    return h('form.form', {
      onsubmit: (e) => {
        e.preventDefault();
        done({ save: { id: alarm?.id ?? crypto.randomUUID(), time: time.value, label: label.value.trim(), days: days.map((d) => d.firstChild).filter((i) => i.checked).map((i) => Number(i.value)), date: nextDay(time.value), on: true } });
      },
    }, h('h2', {}, alarm ? 'Edit alarm' : 'New alarm'), field('Time', time), field('Name', label), h('div.field', {}, h('span', {}, 'Repeat on (none for just once)'), h('div.day-picks', {}, days)),
    h('div.actions', {}, alarm && h('button.danger.left', { type: 'button', onclick: () => done({ remove: true }) }, 'Delete'),
      h('button', { type: 'button', onclick: () => done() }, 'Cancel'), h('button.primary', {}, 'Save')));
  });
  if (!what) return;
  change((d) => {
    d.alarms = d.alarms.filter((a) => a.id !== (alarm?.id ?? ''));
    if (what.save) d.alarms.push(what.save);
    d.alarms.sort((a, b) => a.time.localeCompare(b.time));
  });
}

async function addZone() {
  const all = Intl.supportedValuesOf('timeZone');
  const zone = await dialog((done) => {
    const list = h('div.zone-list', {});
    const find = h('input', { type: 'search', placeholder: 'Search cities', 'aria-label': 'Search cities', oninput: () => draw() });
    const draw = () => {
      const want = find.value.trim().toLowerCase();
      const hits = all.filter((z) => z.includes('/') && z.replace(/_/g, ' ').toLowerCase().includes(want));
      list.replaceChildren(...hits.map((z) => h('button', { type: 'button', onclick: () => done(z) }, city(z), h('small', {}, z.split('/').slice(0, -1).join(', ')))),
        ...(hits.length ? [] : [h('p.empty', {}, 'Nothing found. Try a bigger city nearby.')]));
    };
    draw();
    queueMicrotask(() => find.focus());
    return h('form.form', { onsubmit: (e) => { e.preventDefault(); list.querySelector('button')?.click(); } }, h('h2', {}, 'Add a city'), find, list, h('div.actions', {}, h('button', { type: 'button', onclick: () => done() }, 'Cancel')));
  });
  if (zone) change((d) => { if (!d.zones.includes(zone)) d.zones.push(zone); });
}

const TABS = [['world', 'World'], ['alarms', 'Alarms'], ['timers', 'Timers'], ['stopwatch', 'Stopwatch']];
let lastTab = 'world';
export const openClock = appWindow('clock', () => {
  let win;
  let tab = lastTab;
  const body = h('div.clock-body', {});
  let live = []; // run a few times a second to move the hands along
  const ticking = (el, text) => { const run = () => { const t = text(); if (el.textContent !== t) el.textContent = t; }; live.push(run); run(); return el; };

  const views = {
    world() {
      const line = (name, zone, remove) => {
        const z = zone && zoneNamed(zone, currentLook());
        const sub = () => {
          const now = Date.now();
          if (!z) return dateText(now, { weekday: 'long', month: 'long', day: 'numeric' });
          const ahead = Math.round((Date.parse(`${z.day(now)}T${z.clock(now)}Z`) - Date.parse(`${here.day(now)}T${here.clock(now)}Z`)) / MIN) / 60;
          const n = Math.abs(ahead), hours = `${Math.floor(n) || ''}${{ 0.25: '¼', 0.5: '½', 0.75: '¾' }[n % 1] ?? ''}`;
          return `${z.say(now, { weekday: 'short' })}, ${n ? `${hours} ${n <= 1 ? 'hour' : 'hours'} ${ahead > 0 ? 'ahead' : 'behind'}` : 'same time'}`;
        };
        return h('div.clock-row', {}, h('div', {}, h('strong', {}, name), ticking(h('small', {}), sub)), ticking(h('time.big', {}), () => (z ? z.say(Date.now(), { hour: 'numeric', minute: '2-digit' }) : dateText(Date.now(), { hour: 'numeric', minute: '2-digit' }))), remove);
      };
      return [line('Here', null), ...(doc.data.zones ?? []).map((z) => line(city(z), z, iconButton('close', `Remove ${city(z)}`, () => change((d) => { d.zones = d.zones.filter((x) => x !== z); })))),
        h('button', { type: 'button', onclick: addZone }, 'Add a city…')];
    },
    alarms() {
      const when = (a) => (a.days.length === 7 ? 'Every day' : a.days.length ? DAYS.filter((d) => a.days.includes(d)).map((d) => dayName(d)).join(', ') : isOn(a) ? (a.date === here.day(Date.now()) ? 'Today' : 'Tomorrow') : 'Once');
      return [...doc.data.alarms.map((a) => h('div', { className: `clock-row${isOn(a) ? '' : ' off'}` },
        h('button.plain', { type: 'button', 'aria-label': `Edit alarm ${a.time}`, onclick: () => editAlarm(a) }, h('time.big', {}, dateText(here.at('2026-01-01', a.time), { hour: 'numeric', minute: '2-digit' })), h('small', {}, `${a.label ? `${a.label}, ` : ''}${when(a)}`)),
        h('button.switch', { type: 'button', role: 'switch', 'aria-checked': String(isOn(a)), 'aria-label': `Alarm ${a.time}`, onclick: () => change((d) => { const x = d.alarms.find((y) => y.id === a.id); if (x) Object.assign(x, { on: !isOn(a), date: nextDay(a.time) }); }) }))),
      !doc.data.alarms.length && h('p.empty', {}, 'No alarms yet.'), h('button', { type: 'button', onclick: () => editAlarm() }, 'New alarm…'),
      h('p.note', {}, 'An alarm rings where this desktop is open, and as a notification on devices where you turned that on in Settings, Notifications. Your server has to be running.')];
    },
    timers() {
      const start = (ms, label) => change((d) => { d.timers.push({ id: crypto.randomUUID(), label, length: ms, end: Date.now() + ms, left: 0 }); });
      const on = (id, fn) => change((d) => { const t = d.timers.find((x) => x.id === id); if (t) fn(t); });
      const num = (label, max, value) => h('input', { type: 'number', min: 0, max, value, 'aria-label': label, required: true });
      const hours = num('Hours', 99, 0), minutes = num('Minutes', 59, 10), seconds = num('Seconds', 59, 0), label = h('input', { placeholder: 'Name', 'aria-label': 'Name', maxLength: 100 });
      return [h('form.timer-new', {
        onsubmit: (e) => {
          e.preventDefault();
          const ms = (Number(hours.value) * 3600 + Number(minutes.value) * 60 + Number(seconds.value)) * 1000;
          if (ms) start(ms, label.value.trim());
        },
      }, h('label', {}, hours, 'h'), h('label', {}, minutes, 'min'), h('label', {}, seconds, 's'), label, h('button.primary', {}, 'Start')),
      h('div.presets', {}, [1, 3, 5, 10, 15, 30].map((m) => h('button', { type: 'button', onclick: () => start(m * MIN, '') }, `${m} min`))),
      ...[...doc.data.timers].reverse().map((t) => {
        const over = t.end && t.end <= Date.now();
        return h('div', { className: `clock-row${over ? ' off' : ''}` }, h('div', {}, over ? h('span.big', {}, 'Done') : ticking(h('time.big', {}), () => count(t.end ? t.end - Date.now() : t.left)), h('small', {}, `${t.label ? `${t.label}, ` : ''}${count(t.length)}`)),
          over ? h('button', { type: 'button', onclick: () => on(t.id, (x) => { x.end = Date.now() + x.length; }) }, 'Again')
            : t.end ? h('button', { type: 'button', onclick: () => on(t.id, (x) => { x.left = Math.max(1000, x.end - Date.now()); x.end = 0; }) }, 'Pause')
              : h('button', { type: 'button', onclick: () => on(t.id, (x) => { x.end = Date.now() + x.left; x.left = 0; }) }, 'Go on'),
          iconButton('close', 'Remove timer', () => change((d) => { d.timers = d.timers.filter((x) => x.id !== t.id); })));
      })];
    },
    stopwatch() {
      const running = !!watch.from;
      return [ticking(h('time.huge', {}), () => precise(watched())), h('div.presets', {},
        h('button.primary', { type: 'button', onclick: () => { if (running) { watch.before = watched(); watch.from = 0; } else watch.from = Date.now(); draw(); } }, running ? 'Stop' : watched() ? 'Go on' : 'Start'),
        running ? h('button', { type: 'button', onclick: () => { watch.laps.push(watched()); draw(); } }, 'Lap') : h('button', { type: 'button', disabled: !watched(), onclick: () => { Object.assign(watch, { from: 0, before: 0, laps: [] }); draw(); } }, 'Reset')),
      ...watch.laps.map((at, i) => h('div.clock-row', {}, h('div', {}, `Lap ${i + 1}`), h('span', {}, precise(at - (watch.laps[i - 1] ?? 0))), h('small', {}, precise(at)))).reverse()];
    },
  };
  const tabs = TABS.map(([id, name]) => h('button', { type: 'button', role: 'tab', 'data-tab': id, onclick: () => { tab = lastTab = id; draw(); } }, name));
  let state = '';
  const phase = () => [...doc.data.timers.map((t) => t.end && t.end <= Date.now()), ...doc.data.alarms.map(isOn), watch.from, watch.laps.length].join();
  const draw = () => {
    live = [];
    state = phase();
    for (const t of tabs) t.setAttribute('aria-selected', t.dataset.tab === tab);
    body.replaceChildren(...views[tab]().filter(Boolean));
  };
  const timer = setInterval(() => { if (phase() !== state) draw(); live.forEach((f) => f()); }, 100);
  const handle = h('div.toolbar.solo.tabs', { role: 'tablist' }, tabs);
  doc.addEventListener('change', draw);
  window.addEventListener('region-changed', draw);
  win = openWindow({
    title: 'Clock', app: 'clock', width: 460, height: 520, handle, content: h('div.column.solid', {}, handle, body),
    onClose: () => { clearInterval(timer); doc.removeEventListener('change', draw); window.removeEventListener('region-changed', draw); },
  });
  draw();
  attempt(() => doc.refresh());
});
