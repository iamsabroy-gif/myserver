// A second step when signing in: six digits from an authenticator app (TOTP,
// RFC 6238), or one of ten recovery codes that each work once.
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError } from './files.js';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DAY = 864e5;

export function base32(buf) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g).map((p) => ABC[parseInt(p.padEnd(5, '0'), 2)]).join('');
}

/** The six digits for a secret at a 30 second step. */
export function totp(secret, step) {
  const at = Buffer.alloc(8);
  at.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(at).digest();
  const from = mac[19] & 15;
  return String((mac.readUInt32BE(from) & 0x7fffffff) % 1e6).padStart(6, '0');
}

export function openTwoFactor(store) {
  let pending = null; // a secret shown but not confirmed yet
  const load = () => JSON.parse(store.get('twofactor') ?? 'null');
  const save = (t) => store.set('twofactor', JSON.stringify(t));
  const trusted = () => JSON.parse(store.get('trusted') ?? '[]').filter((t) => t.until > Date.now());

  /** The step a code belongs to, allowing for clocks that are a little off, or null. */
  function stepOf(secret, code, after = 0) {
    const now = Math.floor(Date.now() / 30_000);
    for (const step of [now, now - 1, now + 1]) {
      if (step > after && timingSafeEqual(Buffer.from(totp(secret, step)), Buffer.from(code))) return step;
    }
    return null;
  }

  return {
    status: () => ({ on: !!load(), codesLeft: load()?.codes.length ?? 0 }),
    start() {
      if (load()) throw new HttpError(409, 'Two-factor sign-in is already on');
      pending = { secret: randomBytes(20), until: Date.now() + 15 * 60_000 };
      return { secret: base32(pending.secret) };
    },
    enable(code) {
      if (!pending || pending.until < Date.now()) throw new HttpError(409, 'That took too long. Please start again.');
      const digits = String(code).replace(/\s/g, '');
      const step = /^\d{6}$/.test(digits) ? stepOf(pending.secret, digits) : null;
      if (step === null) throw new HttpError(403, 'That code isn’t right. Check that the clocks of your phone and the server are correct.');
      const codes = Array.from({ length: 10 }, () => randomBytes(5).toString('hex'));
      save({ secret: pending.secret.toString('hex'), used: step, codes: codes.map(sha256) });
      pending = null;
      store.set('trusted', '[]');
      return { codes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) };
    },
    disable() {
      store.remove('twofactor');
      store.remove('trusted');
    },

    isOn: () => !!load(),
    /** Throws unless the code is right. No code works twice. */
    check(code) {
      const t = load();
      const typed = String(code).replace(/[\s-]/g, '').toLowerCase();
      if (/^\d{6}$/.test(typed)) {
        const step = stepOf(Buffer.from(t.secret, 'hex'), typed, t.used);
        if (step !== null) return save({ ...t, used: step });
      } else if (t.codes.includes(sha256(typed))) {
        return save({ ...t, codes: t.codes.filter((c) => c !== sha256(typed)) });
      }
      throw new HttpError(403, 'That code is wrong or was already used. Wait for the next one and try again.');
    },

    // Devices that only need the password. Kept as hashes, like sessions.
    trusts: (token) => !!token && trusted().some((t) => t.id === sha256(token)),
    trust(days) {
      const token = randomBytes(32).toString('base64url');
      store.set('trusted', JSON.stringify([...trusted(), { id: sha256(token), until: Date.now() + days * DAY }].slice(-50)));
      return token;
    },
    forget: (token) => token && store.set('trusted', JSON.stringify(trusted().filter((t) => t.id !== sha256(token)))),
    forgetAll: () => store.remove('trusted'),
  };
}
