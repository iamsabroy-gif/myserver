// The server's end of a WebSocket (RFC 6455), as small as the Browser app needs.
import { createHash } from 'node:crypto';

const LIMIT = 1024 * 1024;

/** Answers an upgrade request. Returns {send, close, busy, onmessage, onclose}, or null if it isn't one. */
export function acceptSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') return null;
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  socket.setTimeout(0);

  let buf = head?.length ? head : Buffer.alloc(0), parts = [], size = 0, alive = true, open = true;
  const ws = { onmessage() {}, onclose() {}, send, close, get open() { return open; }, get waiting() { return socket.writableLength; } };
  function frame(op, data) {
    if (!open) return;
    const n = data.length, h = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    h[0] = 0x80 | op;
    if (n < 126) h[1] = n;
    else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2); } else { h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    socket.cork();
    socket.write(h);
    socket.write(data);
    socket.uncork();
  }
  /** Buffers go out as binary, anything else as JSON. */
  function send(m) { Buffer.isBuffer(m) ? frame(2, m) : frame(1, Buffer.from(JSON.stringify(m))); }
  function close(code = 1000) {
    if (!open) return;
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code);
    frame(8, b);
    socket.end();
    ended();
  }
  function ended() {
    if (!open) return;
    open = false;
    clearInterval(beat);
    setTimeout(() => socket.destroy(), 1000).unref();
    ws.onclose();
  }
  function read() {
    while (open && buf.length >= 2) {
      const op = buf[0] & 15, fin = buf[0] & 128;
      let n = buf[1] & 127, at = 2;
      // Browsers always mask what they send, and nothing here agrees on extensions.
      if (!(buf[1] & 128) || buf[0] & 0x70) return close(1002);
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (n + size > LIMIT) return close(1009);
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4), data = Buffer.from(buf.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + n);
      if (op === 8) return close();
      if (op === 9) { frame(10, data); continue; }
      if (op === 10) { alive = true; continue; }
      if (op > 2) return close(1002);
      parts.push(data);
      size += n;
      if (!fin) continue;
      const text = Buffer.concat(parts).toString();
      parts = [];
      size = 0;
      let m;
      try { m = JSON.parse(text); } catch { return close(1007); }
      if (m && typeof m === 'object') ws.onmessage(m);
    }
  }
  socket.on('data', (d) => { buf = buf.length ? Buffer.concat([buf, d]) : d; read(); });
  for (const e of ['close', 'end', 'error']) socket.on(e, ended);
  // Notices a device that went to sleep or lost its connection.
  const beat = setInterval(() => { if (!alive) { socket.destroy(); return ended(); } alive = false; frame(9, Buffer.alloc(0)); }, 30_000);
  beat.unref();
  queueMicrotask(read);
  return ws;
}
