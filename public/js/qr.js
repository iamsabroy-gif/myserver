// A small QR code maker: text up to 213 bytes, medium error correction.
const ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26]; // per block, versions 1 to 10
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function errorBytes(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) gen = [...gen, 0].map((c, j) => c ^ (j ? mul(gen[j - 1], EXP[i]) : 0));
  const rest = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const f = rest[i];
    for (let j = 1; j <= n; j++) rest[i + j] ^= mul(gen[j], f);
  }
  return rest.slice(data.length);
}

/** Rows of true (dark) and false. */
export function qr(text) {
  const bytes = new TextEncoder().encode(text);
  const room = (v) => TOTAL[v - 1] - ECC[v - 1] * BLOCKS[v - 1];
  let v = 1;
  while (v <= 10 && bytes.length + (v < 10 ? 2 : 3) > room(v)) v++;
  if (v > 10) throw new Error('Too long for a QR code');

  // ---- data, padding, and error correction, interleaved block by block
  let bits = '0100' + bytes.length.toString(2).padStart(v < 10 ? 8 : 16, '0');
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  bits += '0000';
  const data = bits.match(/.{1,8}/g).map((b) => parseInt(b.padEnd(8, '0'), 2)).slice(0, room(v));
  for (let p = 0xec; data.length < room(v); p ^= 0xec ^ 0x11) data.push(p);
  const n = BLOCKS[v - 1], short = Math.floor(room(v) / n), longFrom = n - (room(v) % n);
  const blocks = [];
  for (let i = 0, at = 0; i < n; i++) {
    const len = short + (i >= longFrom ? 1 : 0);
    blocks.push(data.slice(at, at += len));
  }
  const codes = blocks.map((b) => errorBytes(b, ECC[v - 1]));
  const all = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.length) all.push(b[i]);
  for (let i = 0; i < ECC[v - 1]; i++) for (const c of codes) all.push(c[i]);

  // ---- fixed patterns
  const size = 17 + 4 * v;
  const grid = Array.from({ length: size }, () => Array(size).fill(null));
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < size && y < size) grid[y][x] = !!on; };
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, d !== 2 && d !== 4); }
  }
  for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  const a = ALIGN[v - 1];
  for (const cx of a) for (const cy of a) {
    if (grid[cy][cx] !== null && !(cx === 6 || cy === 6)) continue;
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === a.at(-1)) || (cx === a.at(-1) && cy === 6)) continue;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }
  const check = (value, poly, len) => {
    let r = value << len;
    for (let i = 31; i >= len; i--) if (r >>> i & 1) r ^= poly << (i - len);
    return value << len | r;
  };
  if (v >= 7) {
    const info = check(v, 0x1f25, 12);
    for (let i = 0; i < 18; i++) { const x = size - 11 + (i % 3), y = Math.floor(i / 3), on = info >>> i & 1; set(x, y, on); set(y, x, on); }
  }
  const format = (g, mask) => {
    const f = check(mask, 0x537, 10) ^ 0x5412; // medium correction is 00
    const put = (x, y, i) => { g[y][x] = !!(f >>> i & 1); };
    for (let i = 0; i <= 5; i++) put(8, i, i);
    put(8, 7, 6); put(8, 8, 7); put(7, 8, 8);
    for (let i = 9; i < 15; i++) put(14 - i, 8, i);
    for (let i = 0; i < 8; i++) put(size - 1 - i, 8, i);
    for (let i = 8; i < 15; i++) put(8, size - 15 + i, i);
    g[size - 8][8] = true;
  };
  format(grid, 0); // keeps the space; written again below

  // ---- the data, zigzagging up and down, under the mask that scans best
  const free = [];
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) for (const x of [right, right - 1]) { const y = up ? size - 1 - i : i; if (grid[y][x] === null) free.push([x, y]); }
  }
  const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
    (x, y) => (x * y) % 2 + (x * y) % 3, (x, y) => ((x * y) % 2 + (x * y) % 3) % 2, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2];
  let best, least = Infinity;
  MASKS.forEach((m, id) => {
    const g = grid.map((r) => [...r]);
    free.forEach(([x, y], i) => { g[y][x] = !!((all[i >> 3] ?? 0) >>> (7 - (i & 7)) & 1) !== (m(x, y) === 0); });
    format(g, id);
    let bad = 0;
    for (const lines of [g, g[0].map((_, x) => g.map((r) => r[x]))]) for (const r of lines) {
      const s = r.map(Number).join('');
      for (const run of s.match(/0{5,}|1{5,}/g) ?? []) bad += run.length - 2;
      bad += 40 * (s.match(/(?=00001011101|10111010000)/g)?.length ?? 0);
    }
    for (let y = 1; y < size; y++) for (let x = 1; x < size; x++) if (g[y][x] === g[y - 1][x] && g[y][x] === g[y][x - 1] && g[y][x] === g[y - 1][x - 1]) bad += 3;
    if (bad < least) { least = bad; best = g; }
  });
  return best;
}

export function drawQr(canvas, text) {
  const g = qr(text), cell = 5, edge = 4;
  canvas.width = canvas.height = (g.length + edge * 2) * cell;
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = '#000';
  g.forEach((r, y) => r.forEach((on, x) => on && c.fillRect((x + edge) * cell, (y + edge) * cell, cell, cell)));
}
