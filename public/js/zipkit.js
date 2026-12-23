// Reads and writes the zip files that Excel and Word documents really are.
const MAX = 300e6; // unpacked, so a tiny file can't fill the memory
async function through(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }

/** Returns {names, bytes(name), text(name)}; both give null for something that isn't there. */
export function readZip(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This file is damaged, or protected with a password');
  const files = new Map();
  let total = 0;
  for (let i = 0, at = v.getUint32(end + 16, true), n = v.getUint16(end + 10, true); i < n; i++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('This file is damaged');
    const len = v.getUint16(at + 28, true);
    total += v.getUint32(at + 24, true);
    files.set(new TextDecoder().decode(b.subarray(at + 46, at + 46 + len)), { how: v.getUint16(at + 10, true), size: v.getUint32(at + 20, true), at: v.getUint32(at + 42, true) });
    at += 46 + len + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  if (total > MAX) throw new Error('This file is too big to open here');
  const bytes = async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true);
    const raw = b.subarray(start, start + f.size);
    if (f.how === 0) return raw;
    if (f.how !== 8) throw new Error('This file is packed in a way that isn’t supported');
    return through(raw, new DecompressionStream('deflate-raw'));
  };
  return { names: [...files.keys()], bytes, text: async (name) => { const x = await bytes(name); return x && new TextDecoder().decode(x); } };
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc = (b) => { let c = -1; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
/** files: {name: text} */
export async function writeZip(files, type) {
  const parts = [], central = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = new TextEncoder().encode(text), n = new TextEncoder().encode(name), data = await through(raw, new CompressionStream('deflate-raw'));
    const head = (sig, more) => { const v = new DataView(new ArrayBuffer(more ? 46 : 30)), o = more ? 2 : 0; v.setUint32(0, sig, true); if (more) v.setUint16(4, 20, true); v.setUint16(4 + o, 20, true); v.setUint16(6 + o, 0x800, true); v.setUint16(8 + o, 8, true); v.setUint16(12 + o, 0x21, true); v.setUint32(14 + o, crc(raw), true); v.setUint32(18 + o, data.length, true); v.setUint32(22 + o, raw.length, true); v.setUint16(26 + o, n.length, true); if (more) v.setUint32(42, at, true); return v; };
    central.push(head(0x02014b50, true), n);
    parts.push(head(0x04034b50), n, data);
    at += 30 + n.length + data.length;
  }
  const size = central.reduce((s, c) => s + c.byteLength, 0), end = new DataView(new ArrayBuffer(22)), count = Object.keys(files).length;
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...central, end], { type });
}
