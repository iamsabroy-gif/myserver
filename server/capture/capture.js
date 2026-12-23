// Runs inside Chrome on the server. Takes a tab's sound, and its picture while a video plays,
// and hands both to server/browser.js through the toServer binding.
const caps = new Map(); // target id → what's being captured
const sizes = new Map(), wants = new Map();
const AREA = 1920 * 1080, FULL = 8e6, FEWEST = 6e5;
const tell = (m) => globalThis.toServer?.(JSON.stringify(m));
function text(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}
const targets = async () => (await chrome.debugger.getTargets()).filter((t) => t.tabId);
const targetOf = async (tabId) => (await targets()).find((t) => t.tabId === tabId)?.id;

// Tabs stay silent until they're captured, or the server's own speakers would play them.
chrome.tabs.onCreated.addListener((t) => chrome.tabs.update(t.id, { muted: true }));
chrome.tabs.onUpdated.addListener(async (tabId, c) => {
  if (!('audible' in c)) return;
  const id = await targetOf(tabId);
  if (!id) return;
  tell({ t: 'audible', id, on: c.audible });
  if (c.audible) begin(id);
});

let line = Promise.resolve(); // one at a time
const queue = (fn) => (line = line.then(fn).catch((e) => tell({ t: 'trouble', why: String(e) })));

function begin(id, again = false) {
  return queue(async () => {
    if (caps.has(id) && !again) return;
    end(id);
    const tabId = (await targets()).find((t) => t.id === id)?.tabId;
    if (!tabId) return;
    const [w, h] = sizes.get(id) ?? [1280, 720], k = Math.min(1, Math.sqrt(AREA / (w * h))), even = (v) => Math.max(2, Math.floor((v * k) / 2) * 2);
    const width = even(w), height = even(h), from = { chromeMediaSource: 'tab', chromeMediaSourceId: await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }) };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: from }, video: { mandatory: { ...from, minWidth: width, maxWidth: width, minHeight: height, maxHeight: height, maxFrameRate: 60 } } });
    const c = { id, stream, width, height, size: `${w}x${h}`, video: null, over: false };
    caps.set(id, c);
    sound(c).catch((e) => tell({ t: 'trouble', why: String(e) }));
    pictures(c).catch((e) => tell({ t: 'trouble', why: String(e) }));
    await chrome.tabs.update(tabId, { muted: false });
    if (wants.has(id)) await shoot(c, wants.get(id));
  });
}
function end(id) {
  const c = caps.get(id);
  if (!c) return;
  caps.delete(id);
  c.over = true;
  for (const t of c.stream.getTracks()) t.stop();
  if (c.video?.enc.state !== 'closed') c.video?.enc.close();
  if (c.opus?.state !== 'closed') c.opus?.close();
}

let plain = false; // for devices that can't decode Opus themselves
async function sound(c) {
  const reader = new MediaStreamTrackProcessor({ track: c.stream.getAudioTracks()[0] }).readable.getReader();
  let quiet = 1e9, shift = null;
  for (;;) {
    const { value: d, done } = await reader.read();
    if (done || c.over) return d?.close();
    const n = d.numberOfFrames, one = new Float32Array(n), all = [];
    for (let i = 0; i < 2; i++) { const b = i ? new Float32Array(n) : one; d.copyTo(b, { planeIndex: Math.min(i, d.numberOfChannels - 1), format: 'f32-planar' }); all.push(b); }
    quiet = all.some((b) => b.some((v) => v > 1e-4 || v < -1e-4)) ? 0 : quiet + n / d.sampleRate;
    const now = performance.now(), lag = now - d.timestamp / 1000;
    if (shift === null || Math.abs(lag - shift) > 80) shift = lag;
    if (quiet < 1) {
      if (plain) {
        const s = new Int16Array(n * 2);
        for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) s[i * 2 + j] = Math.max(-1, Math.min(1, all[j][i])) * 32767;
        tell({ t: 'pcm', id: c.id, at: d.timestamp / 1000 + shift, rate: d.sampleRate, d: text(new Uint8Array(s.buffer)) });
      } else {
        if (!c.opus) {
          c.opus = new AudioEncoder({ error: (e) => tell({ t: 'trouble', why: String(e) }), output: (k) => { const b = new Uint8Array(k.byteLength); k.copyTo(b); tell({ t: 'opus', id: c.id, at: k.timestamp / 1000 + shift, rate: 48000, d: text(b) }); } });
          c.opus.configure({ codec: 'opus', sampleRate: d.sampleRate, numberOfChannels: d.numberOfChannels, bitrate: 160_000 });
        }
        c.opus.encode(d);
      }
    }
    d.close();
  }
}

async function pictures(c) {
  const reader = new MediaStreamTrackProcessor({ track: c.stream.getVideoTracks()[0] }).readable.getReader();
  const times = [];
  for (;;) {
    const { value: f, done } = await reader.read();
    if (done || c.over) return f?.close();
    const v = c.video, now = performance.now();
    if (v) {
      times.push(now);
      while (times[0] < now - 1000) times.shift();
      v.busy = times.length > 4 ? now : v.busy;
      // Skipped before it's encoded, so that nothing is missing from what the device gets.
      const slow = v.enc.encodeQueueSize > 2;
      v.took.push(slow);
      if (v.took.length >= 60) {
        // Too much work for this server: a smaller picture that moves well is better than a sharp one that doesn't.
        if (v.took.filter(Boolean).length > 12 && v.config.width > 700) { v.config = { ...v.config, width: Math.floor(v.config.width * 0.4) * 2, height: Math.floor(v.config.height * 0.4) * 2 }; if (v.enc.state === 'configured') { v.enc.configure(v.config); v.key = true; } }
        v.took = [];
      }
      if (v.sent - v.got < 24 && !slow && v.enc.state === 'configured') {
        v.at.set(f.timestamp, now);
        v.enc.encode(f, { keyFrame: v.key });
        v.key = false;
      }
    }
    f.close();
  }
}
async function shoot(c, codecs) {
  const base = { width: c.width, height: c.height, latencyMode: 'realtime' };
  let config = null;
  for (const codec of codecs) {
    const t = { ...base, codec, bitrate: FULL, framerate: 60, ...(codec.startsWith('avc1') && { avc: { format: 'annexb' } }) };
    if ((await VideoEncoder.isConfigSupported(t).catch(() => null))?.supported) { config = t; break; }
  }
  if (!config) return tell({ t: 'novideo', id: c.id });
  const v = { sent: 0, got: 0, key: true, at: new Map(), config, busy: performance.now(), lags: [], sentAt: [], took: [] };
  v.enc = new VideoEncoder({
    error: (e) => { tell({ t: 'trouble', why: String(e) }); if (c.video === v) { c.video = null; tell({ t: 'novideo', id: c.id }); } },
    output: (k) => {
      const b = new Uint8Array(k.byteLength), at = v.at.get(k.timestamp) ?? performance.now();
      k.copyTo(b);
      for (const s of v.at.keys()) if (s <= k.timestamp) v.at.delete(s);
      v.sentAt.push(performance.now());
      v.sent++;
      tell({ t: 'video', id: c.id, at, key: k.type === 'key', d: text(b) });
    },
  });
  v.enc.configure(config);
  c.video = v;
  tell({ t: 'filming', id: c.id, codec: config.codec, w: c.width, h: c.height });
}

// What the server asks for
Object.assign(globalThis, {
  plainSound(on) { plain = on; },
  size(id, w, h) { sizes.set(id, [w, h]); const c = caps.get(id); if (c?.video && c.size !== `${w}x${h}`) begin(id, true); },
  film(id, codecs) {
    if (!codecs) { wants.delete(id); const c = caps.get(id), v = c?.video; if (v) { c.video = null; if (v.enc.state !== 'closed') v.enc.close(); } return; }
    wants.set(id, codecs);
    const c = caps.get(id), [w, h] = sizes.get(id) ?? [];
    if (!c || c.size !== `${w}x${h}`) begin(id, true);
    else if (!c.video) queue(() => wants.has(id) && shoot(c, codecs));
    else c.video.key = true;
  },
  /** The device has drawn n pictures. When they take long to arrive, they're made smaller. */
  got(id, n) {
    const v = caps.get(id)?.video;
    if (!v || n <= v.got) return;
    const at = v.sentAt.splice(0, n - v.got).at(-1);
    v.got = n;
    v.lags.push(performance.now() - at);
    if (v.lags.length < 45) return;
    const mid = v.lags.sort((a, b) => a - b)[22], rate = v.config.bitrate;
    v.lags = [];
    v.config.bitrate = mid > 450 ? Math.max(FEWEST, rate * 0.6) : mid < 220 ? Math.min(FULL, rate * 1.25) : rate;
    if (v.config.bitrate !== rate && v.enc.state === 'configured') v.enc.configure(v.config);
  },
  drop(id) { end(id); sizes.delete(id); wants.delete(id); },
});
setInterval(() => { for (const c of caps.values()) if (c.video && performance.now() - c.video.busy > 2000) { c.video.busy = performance.now(); tell({ t: 'still', id: c.id }); } }, 500);
