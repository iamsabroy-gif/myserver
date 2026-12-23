// Plays the sound and video that Browser gets from the server.
import { mainVolume } from './prefs.js';

const CODECS = ['avc1.42E02A', 'vp8', 'vp09.00.41.08'];
/** What this device can decode. Video needs https or localhost, sound always works. */
export async function abilities() {
  const codecs = [];
  for (const codec of CODECS) if ((await globalThis.VideoDecoder?.isConfigSupported({ codec }).catch(() => null))?.supported) codecs.push(codec);
  const opus = !!(await globalThis.AudioDecoder?.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 }).catch(() => null))?.supported;
  return { codecs, opus };
}

export function webPlayer({ draw, send }) {
  let ctx = null, main = null, film = null;
  const voices = new Map(); // a tab's number → where its sound is up to
  const apply = () => { if (main) main.gain.value = mainVolume(); };
  // Browsers only allow sound after a click or a key.
  const wake = () => { if (ctx?.state === 'suspended') ctx.resume().catch(() => {}); };
  window.addEventListener('device-changed', apply);
  for (const t of ['pointerdown', 'keydown', 'pointerup']) document.addEventListener(t, wake, true);

  function play(v, at, channels, rate) {
    if (!ctx) { ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }); main = ctx.createGain(); main.connect(ctx.destination); apply(); }
    if (ctx.state !== 'running') { wake(); v.base = null; return; }
    const buffer = ctx.createBuffer(2, channels[0].length, rate), now = ctx.currentTime;
    channels.forEach((c, i) => buffer.copyToChannel(c, i));
    let when = at / 1000 + (v.base ?? 0);
    // Too late or far too early: start afresh, a little ahead so that small delays aren't heard.
    if (v.base === null || when < now || when > now + 0.7) {
      v.slack = v.base !== null && when < now && now - v.fresh < 20 ? Math.min(0.35, v.slack * 1.5) : v.slack;
      v.base = now + v.slack - at / 1000;
      v.fresh = now;
      when = now + v.slack;
      v.next = when;
    } else if (Math.abs(when - v.next) < 0.03) when = v.next; // without gaps
    v.next = when + buffer.duration;
    v.last = performance.now();
    const s = ctx.createBufferSource();
    s.buffer = buffer;
    s.connect(main);
    s.start(when);
  }
  function sound(no, kind, rate, at, data) {
    let v = voices.get(no);
    if (!v) voices.set(no, (v = { base: null, next: 0, slack: 0.08, fresh: 0, last: 0, dec: null }));
    if (kind === 4) {
      const s = new Int16Array(data), n = s.length / 2, l = new Float32Array(n), r = new Float32Array(n);
      for (let i = 0; i < n; i++) { l[i] = s[i * 2] / 32768; r[i] = s[i * 2 + 1] / 32768; }
      return play(v, at, [l, r], rate);
    }
    if (!v.dec || v.dec.state === 'closed') {
      v.dec = new AudioDecoder({ error: () => {}, output: (a) => {
        const out = [0, 1].map((i) => { const b = new Float32Array(a.numberOfFrames); a.copyTo(b, { planeIndex: Math.min(i, a.numberOfChannels - 1), format: 'f32-planar' }); return b; });
        play(v, a.timestamp / 1000, out, a.sampleRate);
        a.close();
      } });
      v.dec.configure({ codec: 'opus', sampleRate: rate, numberOfChannels: 2 });
    }
    v.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(at * 1000), data }));
  }

  function start({ no, codec, w, h }) {
    stop();
    const f = film = { no, n: 0, waiting: true, dec: null, shown: 0, frames: [] };
    f.dec = new VideoDecoder({
      error: () => { if (film === f) { f.fails = true; stop(); send({ t: 'novideo' }); } },
      output: (frame) => {
        if (film !== f) return frame.close();
        // Sound is played a little later than it comes in, so the picture waits for it.
        const v = voices.get(no), withSound = v && v.base !== null && ctx?.state === 'running' && performance.now() - v.last < 400;
        const wait = withSound ? (frame.timestamp / 1e6 + v.base + (ctx.outputLatency || ctx.baseLatency || 0) - ctx.currentTime) * 1000 : 0;
        const show = () => { f.frames = f.frames.filter((x) => x !== frame); if (film === f) draw(frame); frame.close(); };
        if (wait < 5 || f.frames.length > 12) return show();
        f.frames.push(frame);
        setTimeout(show, Math.min(wait, 500));
      },
    });
    f.dec.configure({ codec, codedWidth: w, codedHeight: h, optimizeForLatency: true });
  }
  function stop() { const f = film; film = null; if (f && f.dec.state !== 'closed') f.dec.close(); }

  return {
    start, stop,
    get filming() { return !!film && !film.waiting; },
    /** One packet from the server. See packet() in server/browser.js. */
    take(buf) {
      const d = new DataView(buf), kind = d.getUint8(0), no = d.getUint16(1), rate = d.getUint32(3), at = d.getFloat64(7), data = buf.slice(15);
      if (kind > 2) return sound(no, kind, rate, at, data);
      if (!film || film.no !== no) return;
      send({ t: 'got', n: ++film.n });
      if (kind === 1) film.waiting = false;
      if (film.waiting) return;
      if (film.dec.decodeQueueSize > 30) { film.waiting = true; return send({ t: 'key' }); }
      film.dec.decode(new EncodedVideoChunk({ type: kind === 1 ? 'key' : 'delta', timestamp: Math.round(at * 1000), data }));
    },
    /** For checks: how loud it is and how far ahead. */
    get context() { return ctx; }, get output() { return main; },
    close() {
      stop();
      window.removeEventListener('device-changed', apply);
      for (const t of ['pointerdown', 'keydown', 'pointerup']) document.removeEventListener(t, wake, true);
      for (const v of voices.values()) if (v.dec && v.dec.state !== 'closed') v.dec.close();
      ctx?.close().catch(() => {});
    },
  };
}
