// Voice Recorder. Recordings are ordinary sound files in the Recordings folder.
import { api, rawUrl, join, formatSize, filesChanged } from './api.js';
import { h, icon, iconButton, attempt, toast, promptBox } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { unsaved } from './apps.js';
import { dateText } from './dates.js';
import { followVolume } from './prefs.js';

const DIR = 'Recordings';
// The first one the browser can make. Apple devices only play the first.
const TYPES = [['audio/mp4', 'm4a'], ['audio/webm;codecs=opus', 'weba'], ['audio/ogg;codecs=opus', 'ogg'], ['audio/webm', 'weba']];
const clock = (s) => `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export const openRecorder = appWindow('recorder', () => {
  let rec = null; // {media, stream, chunks, ms, since, …} while recording
  const key = {};
  const time = h('output.huge', {}, '00:00'), note = h('p.rec-note', { role: 'status' }), wave = h('canvas.rec-wave', { width: 720, height: 120, 'aria-hidden': 'true' });
  const main = h('button.rec-button', { type: 'button', 'aria-label': 'Record', onclick: () => (rec ? stop() : start()) }, h('i', {}));
  const hold = h('button', { type: 'button', hidden: true, onclick: () => { if (rec.media.state === 'recording') { rec.media.pause(); rec.ms += Date.now() - rec.since; } else { rec.media.resume(); rec.since = Date.now(); } paint(); } });
  const list = h('div.rec-list', {});
  const player = h('audio', { controls: true, hidden: true }), quiet = followVolume(player);
  const paint = () => { main.classList.toggle('on', !!rec); main.setAttribute('aria-label', rec ? 'Stop and save' : 'Record'); hold.hidden = !rec; hold.textContent = rec?.media.state === 'paused' ? 'Go on' : 'Pause'; if (!rec) time.textContent = '00:00'; };

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { note.textContent = 'Browsers only allow the microphone over a secure (https) address, or on the computer the server runs on.'; return; }
    main.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const [type, ext] = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t)) ?? ['', 'weba'];
      const media = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 96_000 } : {});
      const sound = new AudioContext(), ear = sound.createAnalyser();
      sound.createMediaStreamSource(stream).connect(ear);
      const me = (rec = { media, stream, sound, ext, type, chunks: [], ms: 0, since: Date.now(), levels: [] });
      media.ondataavailable = (e) => e.data.size && me.chunks.push(e.data);
      media.start(1000);
      // The microphone was unplugged, or its permission taken away: keep what there is.
      stream.getAudioTracks()[0].addEventListener('ended', () => rec === me && stop());
      unsaved.add(key);
      note.textContent = '';
      player.pause();
      const bits = new Float32Array(ear.fftSize);
      me.timer = setInterval(() => {
        const going = media.state === 'recording';
        time.textContent = clock((me.ms + (going ? Date.now() - me.since : 0)) / 1000);
        if (!going) return;
        ear.getFloatTimeDomainData(bits);
        me.levels.push(Math.min(1, Math.sqrt(bits.reduce((n, v) => n + v * v, 0) / bits.length) * 4));
        const g = wave.getContext('2d'), last = me.levels.slice(-120);
        g.clearRect(0, 0, 720, 120);
        g.fillStyle = getComputedStyle(wave).color;
        last.forEach((v, i) => g.fillRect(720 - (last.length - i) * 6, 60 - Math.max(1.5, v * 58), 4, Math.max(3, v * 116)));
      }, 80);
    } catch (e) {
      note.textContent = e.name === 'NotAllowedError' ? 'The browser didn’t allow the microphone. You can change that next to the address at the top.' : e.name === 'NotFoundError' ? 'No microphone was found.' : `Couldn’t start: ${e.message}`;
    } finally {
      main.disabled = false;
      paint();
    }
  }
  async function stop() {
    const me = rec;
    if (!me || me.ending) return me?.ending;
    return (me.ending = (async () => {
      main.disabled = true;
      if (me.media.state !== 'inactive') await new Promise((r) => { me.media.addEventListener('stop', r, { once: true }); me.media.stop(); });
      clearInterval(me.timer);
      me.stream.getTracks().forEach((t) => t.stop());
      me.sound.close();
      const now = new Date(), blob = new Blob(me.chunks, { type: me.type });
      const day = new Date(now - now.getTimezoneOffset() * 60_000).toISOString();
      let saved = !blob.size;
      while (!saved) {
        const ok = await attempt(async () => {
          if (!(await api.list('')).some((i) => i.path === DIR)) await api.post('/api/mkdir', { path: DIR }).catch(() => {});
          return api.save(join(DIR, `Recording ${day.slice(0, 10)} at ${day.slice(11, 19).replace(/:/g, '.')}.${me.ext}`), blob);
        });
        if (ok) saved = true;
        // Never throw a recording away because the connection dropped.
        else await new Promise((r) => { note.replaceChildren('It couldn’t be saved. ', h('button', { type: 'button', onclick: () => { note.textContent = ''; r(); } }, 'Try again')); });
      }
      unsaved.delete(key);
      rec = null;
      main.disabled = false;
      wave.getContext('2d').clearRect(0, 0, 720, 120);
      paint();
      filesChanged();
      return true;
    })());
  }
  const load = async () => {
    const all = (await api.list(DIR).catch(() => [])).filter((i) => !i.dir && /\.(m4a|weba|ogg|mp3|wav|opus|aac|flac)$/i.test(i.name)).sort((a, b) => b.mtime - a.mtime);
    list.replaceChildren(...all.map((i) => h('div.rec-row', { className: `rec-row${player.dataset.path === i.path ? ' here' : ''}` }, iconButton('play', `Play ${i.name}`, () => { player.hidden = false; player.dataset.path = i.path; player.src = rawUrl(i.path); player.play().catch(() => toast('Your browser can’t play this one', { error: true })); load(); }),
      h('div', {}, h('strong', {}, i.name.replace(/\.\w+$/, '')), h('small', {}, `${dateText(i.mtime, { dateStyle: 'medium', timeStyle: 'short' })}, ${formatSize(i.size)}`)),
      iconButton('pencil', `Rename ${i.name}`, async () => {
        const ext = /\.\w+$/.exec(i.name)[0], to = await promptBox({ title: 'Rename recording', value: i.name.slice(0, -ext.length), button: 'Rename' });
        if (to && (await attempt(async () => { await api.post('/api/move', { from: i.path, to: join(DIR, `${to.replace(/[/\\]/g, '-')}${ext}`) }); return true; }))) filesChanged();
      }),
      iconButton('trash', `Move ${i.name} to Trash`, async () => { if (player.dataset.path === i.path) { player.pause(); player.hidden = true; } await attempt(() => api.post('/api/trash', { paths: [i.path] })); filesChanged(); }))),
    ...(all.length ? [] : [h('p.empty', {}, 'Your recordings appear here, and in the Recordings folder.')]));
  };
  window.addEventListener('files-changed', load);
  openWindow({
    title: 'Voice Recorder', app: 'recorder', width: 460, height: 560,
    content: h('div.column', {}, h('div.rec-top', {}, time, wave, h('div.rec-buttons', {}, main, hold), note), player, list),
    canClose: async () => { if (rec) await stop(); return true; },
    onClose: () => { quiet(); player.pause(); window.removeEventListener('files-changed', load); },
  });
  paint();
  load();
});
