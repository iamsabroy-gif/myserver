// Music: every song in your files. It keeps playing when the window is closed;
// the menu bar shows a play button for as long as something is loaded.
import { api, rawUrl } from './api.js';
import { h, icon, iconButton, attempt, toast, picture } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { pickFiles } from './files.js';
import { followVolume } from './prefs.js';

const audio = new Audio();
let own = 1; // this app's slider, on top of the main volume
const applyVolume = followVolume(audio, () => own).apply;
let songs = [];
let queue = [];
let current = null;
let shuffle = false;
const bus = new EventTarget();
const tell = () => bus.dispatchEvent(new Event('change'));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const nameOf = (s) => s.title ?? s.name.replace(/\.[^.]+$/, '');
const time = (t) => (Number.isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '–:––');

function order(from) {
  const rest = songs.filter((s) => s !== from);
  if (!shuffle) return [...songs];
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return from ? [from, ...rest] : rest;
}
function play(song) {
  current = song;
  audio.src = rawUrl(song.path);
  audio.play().catch((e) => e.name !== 'AbortError' && toast(`Couldn’t play “${nameOf(song)}”`, { error: true }));
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: nameOf(song), artist: song.artist ?? '', album: song.album ?? '' });
  tell();
}
function step(n) {
  const i = queue.findIndex((s) => s.path === current?.path) + n;
  if (queue[i]) play(queue[i]);
}
const back = () => { if (audio.currentTime > 4) audio.currentTime = 0; else step(-1); };
function toggle() {
  if (!current) {
    queue = order();
    if (queue[0]) play(queue[0]);
  } else if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}
audio.addEventListener('ended', () => step(1));
for (const e of ['play', 'pause', 'ended']) audio.addEventListener(e, tell);
if ('mediaSession' in navigator) {
  for (const [a, f] of [['play', toggle], ['pause', toggle], ['nexttrack', () => step(1)], ['previoustrack', back]]) navigator.mediaSession.setActionHandler(a, f);
}

const mini = h('button', { type: 'button', onclick: toggle });
bus.addEventListener('change', () => {
  mini.replaceChildren(icon(audio.paused ? 'play' : 'pause'));
  mini.title = `${audio.paused ? 'Play' : 'Pause'} “${nameOf(current)}”`;
  mini.setAttribute('aria-label', mini.title);
  document.getElementById('menu-extras')?.append(mini);
});

export const openMusic = appWindow('music', () => {
  let win;
  const table = h('div.songs', { tabIndex: 0, 'data-autofocus': '' });
  const title = h('strong', {}), artist = h('small', {});
  const at = h('span.time', {}), total = h('span.time', {});
  const seek = h('input', { type: 'range', min: 0, max: 1, step: 'any', value: 0, 'aria-label': 'Position', oninput: () => { if (audio.duration) audio.currentTime = seek.value * audio.duration; } });
  const volume = h('input.volume', { type: 'range', min: 0, max: 1, step: 0.01, value: own, 'aria-label': 'Volume', oninput: () => { own = Number(volume.value); applyVolume(); } });
  const mix = iconButton('shuffle', 'Shuffle', () => { shuffle = !shuffle; queue = order(current); current ? tell() : paint(); });
  const main = h('button.play', { type: 'button', onclick: toggle });

  const tick = () => {
    at.textContent = time(audio.currentTime);
    total.textContent = time(audio.duration);
    if (audio.duration) seek.value = audio.currentTime / audio.duration;
  };
  const paint = () => {
    title.textContent = current ? nameOf(current) : 'Nothing playing';
    artist.textContent = current?.artist ?? '';
    main.replaceChildren(icon(audio.paused ? 'play' : 'pause'));
    main.setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
    mix.setAttribute('aria-pressed', shuffle);
    for (const b of table.querySelectorAll('.song')) b.classList.toggle('here', b.dataset.path === current?.path);
    tick();
  };
  const load = async () => {
    // Voice recordings have their own app.
    const all = (await attempt(() => api.get('/api/media?kind=audio')))?.filter((s) => !s.path.startsWith('Recordings/'));
    if (!all) return;
    songs = all.sort((a, b) => collator.compare(a.artist ?? '\uffff', b.artist ?? '\uffff') || collator.compare(a.album ?? '', b.album ?? '') || (a.track ?? 0) - (b.track ?? 0) || collator.compare(nameOf(a), nameOf(b)));
    if (current) queue = order(songs.find((s) => s.path === current.path));
    table.replaceChildren(...(songs.length ? songs.map((s) => h('button.song', {
      type: 'button', 'data-path': s.path, onclick: () => { queue = order(s); play(s); },
    }, h('span', {}, nameOf(s)), h('span.meta', {}, s.artist ?? ''), h('span.meta', {}, s.album ?? ''))) : [h('p.empty', {}, 'No songs yet. Add some here, or drop them into any folder.')]));
    paint();
  };
  bus.addEventListener('change', paint);
  audio.addEventListener('timeupdate', tick);
  audio.addEventListener('loadedmetadata', tick);
  window.addEventListener('files-changed', load);
  win = openWindow({
    title: 'Music', app: 'music', width: 760, height: 520,
    content: h('div.column', {}, h('div.player', {}, picture('music'),
      h('div.now', {}, title, artist, h('div.seek', {}, at, seek, total)),
      h('div.controls', {}, mix, iconButton('prev', 'Previous', back), main, iconButton('next', 'Next', () => step(1))), volume,
      iconButton('upload', 'Add songs to Music', () => pickFiles('Music', 'audio/*'))), table),
    onClose: () => {
      bus.removeEventListener('change', paint);
      audio.removeEventListener('timeupdate', tick);
      audio.removeEventListener('loadedmetadata', tick);
      window.removeEventListener('files-changed', load);
    },
  });
  paint();
  load();
});
