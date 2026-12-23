// Big uploads arrive in pieces. If the connection drops, or the page is closed,
// sending the same file to the same place again carries on where it stopped.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './files.js';

const KEEP = 7 * 864e5;

export async function openUploads(dataDir, files) {
  const dir = path.join(dataDir, 'uploads');
  await fs.mkdir(dir, { recursive: true });
  const known = new Map(); // id → {path, size, mtime}
  const active = new Map(); // id → {req, done}
  const file = (id) => path.join(dir, id);
  const have = (id) => fs.stat(file(id)).then((s) => s.size, () => 0);

  async function stop(id) {
    const a = active.get(id);
    if (!a) return;
    a.req.destroy();
    await a.done;
  }
  async function tidy() {
    for (const f of await fs.readdir(dir)) {
      const s = await fs.stat(file(f)).catch(() => null);
      if (s && !active.has(f) && Date.now() - s.mtimeMs > KEEP) await fs.rm(file(f), { force: true });
    }
  }
  await tidy();

  return {
    tidy,
    async start({ path: rel, size, mtime }) {
      if (typeof rel !== 'string' || !Number.isSafeInteger(size) || size < 1) throw new HttpError(400, 'Invalid request');
      await files.resolve(rel, { followLast: false });
      const id = createHash('sha256').update(JSON.stringify([rel, size, Number(mtime) || 0])).digest('hex');
      const got = await have(id);
      if ((await files.disk()).free < size - got) throw new HttpError(507, 'There isn’t enough free space on the server');
      known.set(id, { path: rel, size, mtime: Number(mtime) || 0 });
      return { id, have: Math.min(got, size) };
    },
    /** Add a piece. The last one puts the finished file in its place. */
    async add(id, at, req) {
      const u = known.get(id);
      if (!u) throw new HttpError(410, 'The server restarted'); // the browser asks to start again
      await stop(id); // left over from a connection that dropped
      const got = await have(id);
      if (at !== got || at > u.size) throw new HttpError(409, 'Out of step');
      let ended;
      active.set(id, { req, done: new Promise((r) => { ended = r; }) });
      try {
        let n = at;
        await pipeline(req, async function* (source) {
          for await (const c of source) {
            if ((n += c.length) > u.size) throw new HttpError(400, 'The file changed while it was being sent');
            yield c;
          }
        }, createWriteStream(file(id), { flags: 'a' }));
        if (n < u.size) return { have: n };
        const made = await files.write(u.path, null, { from: file(id), mtime: u.mtime });
        known.delete(id);
        return { have: n, made };
      } catch (e) {
        if (e.status === 400) await fs.rm(file(id), { force: true });
        throw e;
      } finally {
        active.delete(id);
        ended();
      }
    },
    async cancel(id) {
      if (!known.has(id)) return;
      await stop(id);
      known.delete(id);
      await fs.rm(file(id), { force: true });
    },
  };
}
