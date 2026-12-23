// Notifications that arrive while the desktop is closed (Web Push). The text is
// encrypted for the one browser that shows it (RFC 8291), so Apple, Google or
// Mozilla, who deliver it, can't read it.
import { createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, createCipheriv, randomBytes, sign } from 'node:crypto';
import { HttpError } from './files.js';
import { reminders, ringing, zoneNamed, isQuiet } from '../public/js/when.js';

const b64 = (b) => Buffer.from(b).toString('base64url');
const MIN = 60_000;
const LATE = 12 * 60 * MIN; // after that a reminder is no use any more

/** The body of a push message. salt and own are only given by tests. */
export function encrypt(text, { p256dh, auth }, salt = randomBytes(16), own = null) {
  const ecdh = createECDH('prime256v1');
  own ? ecdh.setPrivateKey(own) : ecdh.generateKeys();
  const theirs = Buffer.from(p256dh, 'base64url'), mine = ecdh.getPublicKey();
  const secret = hkdfSync('sha256', ecdh.computeSecret(theirs), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12));
  const c = createCipheriv('aes-128-gcm', key, nonce);
  const head = Buffer.alloc(21);
  salt.copy(head);
  head.writeUInt32BE(4096, 16);
  head[20] = mine.length;
  return Buffer.concat([head, mine, c.update(text), c.update(Buffer.of(2)), c.final(), c.getAuthTag()]);
}

export function openPush(store, { fetch = globalThis.fetch } = {}) {
  const list = () => JSON.parse(store.get('push') ?? '[]');
  const save = (l) => store.set('push', JSON.stringify(l));
  const idOf = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

  function keys() {
    let k = JSON.parse(store.get('vapid') ?? 'null');
    if (!k) {
      k = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
      store.set('vapid', JSON.stringify(k));
    }
    return { jwk: k, publicKey: b64(Buffer.concat([Buffer.of(4), Buffer.from(k.x, 'base64url'), Buffer.from(k.y, 'base64url')])) };
  }

  async function send(sub, message, ttl) {
    const { jwk, publicKey } = keys();
    // The address is required, but nobody needs to know whose server this is.
    const claims = { aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:push@example.com' };
    const unsigned = `${b64('{"typ":"JWT","alg":"ES256"}')}.${b64(JSON.stringify(claims))}`;
    const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
    const r = await fetch(sub.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `vapid t=${unsigned}.${b64(signature)}, k=${publicKey}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' },
      body: encrypt(JSON.stringify(message), sub.keys),
    });
    await r.body?.cancel();
    if (r.status === 404 || r.status === 410) {
      save(list().filter((s) => s.endpoint !== sub.endpoint)); // the browser gave it up
      throw Object.assign(new Error('This device no longer accepts notifications. Turn them off and on again.'), { final: true });
    }
    if (!r.ok) throw Object.assign(new Error(`The notification service answered with an error (${r.status})`), { final: r.status < 500 && r.status !== 429 });
  }
  async function deliver(sub, message, ttl) {
    for (const wait of [5000, 60_000, 0]) {
      try {
        return await send(sub, message, ttl);
      } catch (e) {
        if (e.final || !wait || closed) return void console.error('Push notification failed:', e.message);
        await new Promise((r) => setTimeout(r, wait).unref());
        if (closed) return;
      }
    }
  }

  let closed = false;
  let last = Math.min(Number(store.get('reminded')) || Date.now(), Date.now());
  let stored = 0;
  const data = (name) => store.doc(name).data ?? {};

  const push = {
    publicKey: () => keys().publicKey,
    list: () => list().map((s) => ({ id: s.id, name: s.name, created: s.created })),
    /** Remember a browser. Called again at each start, as its time zone and session change. */
    subscribe({ endpoint, keys: k, zone, name }, session) {
      let ok = false;
      try {
        ok = new URL(endpoint).protocol === 'https:' && endpoint.length < 2000 && Buffer.from(k.p256dh, 'base64url').length === 65 && Buffer.from(k.auth, 'base64url').length === 16;
        zoneNamed(zone);
      } catch { ok = false; }
      if (!ok) throw new HttpError(400, 'Invalid request');
      const all = list(), id = idOf(endpoint), old = all.find((s) => s.id === id);
      const sub = { id, endpoint, keys: { p256dh: k.p256dh, auth: k.auth }, zone, name: String(name ?? '').slice(0, 100), created: old?.created ?? Date.now(), session };
      save([...all.filter((s) => s.id !== id), sub].slice(-20));
      return { id };
    },
    remove: (id) => save(list().filter((s) => s.id !== id)),
    // A device that's signed out must not go on showing what's in your calendar.
    endSession: (session) => save(list().filter((s) => s.session !== session)),
    endOthers: (session) => save(list().filter((s) => s.session === session)),
    moveSession: (from, to) => save(list().map((s) => (s.session === from ? { ...s, session: to } : s))),
    async test(id) {
      const sub = list().find((s) => s.id === id);
      if (!sub) throw new HttpError(404, 'This device isn’t set up for notifications');
      await send(sub, { app: 'settings', title: 'Test', body: 'Notifications work on this device' }, 60).catch((e) => { throw new HttpError(502, e.final ? e.message : `Couldn’t send it: ${e.message}`); });
    },

    /** Send whatever fell due since last time. */
    async tick(now = Date.now()) {
      const from = Math.max(last, now - LATE);
      if (now <= from) { last = Math.min(last, now); return; } // the clock was set back
      last = now;
      const jobs = [];
      const subs = list();
      if (subs.length) {
        const look = store.settings(), events = data('calendar').events ?? [], tasks = data('tasks').tasks ?? [], clock = data('clock');
        const zones = new Map();
        for (const s of subs) {
          if (!zones.has(s.zone)) {
            const zone = zoneNamed(s.zone, look);
            const due = [];
            const collect = (fn) => { try { due.push(...fn()); } catch { /* one odd entry mustn't stop the rest */ } };
            if (!isQuiet(look, zone.clock(now))) {
              for (const e of events) collect(() => reminders([e], [], from, now, look, zone));
              for (const t of tasks) collect(() => reminders([], [t], from, now, look, zone));
            }
            // An alarm that rings much too late only confuses.
            const recent = Math.max(from, now - 10 * MIN);
            for (const a of clock.alarms ?? []) collect(() => ringing({ alarms: [a] }, recent, now, zone));
            for (const t of clock.timers ?? []) collect(() => ringing({ timers: [t] }, recent, now, zone));
            zones.set(s.zone, due.filter((d) => !look.muted?.includes(d.app)));
          }
          for (const d of zones.get(s.zone)) jobs.push(deliver(s, { app: d.app, title: String(d.title).slice(0, 200), body: String(d.body).slice(0, 300) }, d.app === 'clock' ? 600 : 6 * 3600));
        }
      }
      // Remembered so a restart doesn't skip or repeat anything.
      if (jobs.length || now - stored > 5 * MIN) { stored = now; store.set('reminded', String(now)); }
      await Promise.all(jobs);
    },
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
  const timer = setInterval(() => push.tick().catch((e) => console.error('Reminders failed:', e.message)), 10_000);
  timer.unref();
  return push;
}
