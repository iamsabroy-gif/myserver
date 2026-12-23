// Reads the words out of a PDF so they can be searched. It runs in a worker, as
// a damaged or hostile file may take forever or use a lot of memory.
import { readFileSync } from 'node:fs';
import { inflateSync, constants } from 'node:zlib';
import { parentPort, workerData } from 'node:worker_threads';

const MAX_TEXT = 2e6;
const SPACE = /[\0\t\n\f\r ]/;
const num = (v, otherwise = 0) => (typeof v === 'number' ? v : otherwise);

/** Reads PDF values: names are "/Name", strings {s}, references {ref}, operators {op}. */
class Reader {
  constructor(s, i = 0) { this.s = s; this.i = i; }
  skip() {
    for (;;) {
      while (this.i < this.s.length && SPACE.test(this.s[this.i])) this.i++;
      if (this.s[this.i] !== '%') return;
      while (this.i < this.s.length && !/[\r\n]/.test(this.s[this.i])) this.i++;
    }
  }
  value(depth = 0) {
    this.skip();
    const { s } = this;
    const c = s[this.i];
    if (c === undefined || depth > 60) return undefined;
    if (c === '<' && s[this.i + 1] === '<') {
      this.i += 2;
      const d = Object.create(null);
      for (;;) {
        this.skip();
        if (s.startsWith('>>', this.i)) { this.i += 2; return d; }
        const k = this.value(depth + 1);
        if (typeof k !== 'string') return d;
        d[k.slice(1)] = this.value(depth + 1);
      }
    }
    if (c === '[') {
      this.i++;
      const a = [];
      for (;;) {
        this.skip();
        if (s[this.i] === ']') { this.i++; return a; }
        const v = this.value(depth + 1);
        if (v === undefined) return a;
        a.push(v);
      }
    }
    if (c === '<') {
      const end = s.indexOf('>', this.i);
      const hex = s.slice(this.i + 1, end < 0 ? undefined : end).replace(/[^0-9a-f]/gi, '');
      this.i = end < 0 ? s.length : end + 1;
      return { s: Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex').toString('latin1') };
    }
    if (c === '(') return { s: this.text() };
    const m = /[/]?[^\0\t\n\f\r ()<>[\]{}/%]*/y;
    m.lastIndex = this.i;
    const word = m.exec(s)[0];
    if (!word) { this.i++; return { op: c }; }
    this.i += word.length;
    if (c === '/') return word.replace(/#([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
    if (!/^[+-]?(\d+\.?\d*|\.\d+)/.test(word)) return { op: word };
    const ref = /\s+(\d+)\s+R(?![A-Za-z])/y;
    ref.lastIndex = this.i;
    if (/^\d+$/.test(word) && ref.test(s)) { this.i = ref.lastIndex; return { ref: Number(word) }; }
    return parseFloat(word);
  }
  text() {
    const { s } = this;
    let out = '', depth = 1;
    for (this.i++; this.i < s.length; this.i++) {
      const c = s[this.i];
      if (c === '\\') {
        const oct = /[0-7]{1,3}/y;
        oct.lastIndex = this.i + 1;
        const o = oct.exec(s);
        if (o) { out += String.fromCharCode(parseInt(o[0], 8) & 255); this.i += o[0].length; continue; }
        const n = s[++this.i];
        if (n === '\r' && s[this.i + 1] === '\n') this.i++;
        out += { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\n': '', '\r': '' }[n] ?? n ?? '';
        continue;
      }
      if (c === '(') depth++;
      if (c === ')' && !--depth) { this.i++; break; }
      out += c;
    }
    return out;
  }
}

function ascii85(s) {
  const out = [];
  let n = 0, count = 0;
  for (const c of s.replace(/^\s*<~/, '')) {
    if (c === '~') break;
    if (c === 'z' && !count) { out.push(0, 0, 0, 0); continue; }
    const v = c.charCodeAt(0) - 33;
    if (v < 0 || v > 84) continue;
    n = n * 85 + v;
    if (++count === 5) { out.push((n / 2 ** 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); n = count = 0; }
  }
  if (count > 1) {
    for (let i = count; i < 5; i++) n = n * 85 + 84;
    out.push(...[(n / 2 ** 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255].slice(0, count - 1));
  }
  return Buffer.from(out);
}

const GLYPHS = Object.fromEntries(('space: exclam:! quotedbl:" numbersign:# dollar:$ percent:% ampersand:& quotesingle:\' parenleft:( parenright:) asterisk:* plus:+ comma:, hyphen:- period:. slash:/ '
  + 'zero:0 one:1 two:2 three:3 four:4 five:5 six:6 seven:7 eight:8 nine:9 colon:: semicolon:; less:< equal:= greater:> question:? at:@ underscore:_ '
  + 'quoteleft:‘ quoteright:’ quotedblleft:“ quotedblright:” endash:– emdash:— bullet:• ellipsis:… ff:ff fi:fi fl:fl ffi:ffi ffl:ffl '
  + 'adieresis:ä odieresis:ö udieresis:ü Adieresis:Ä Odieresis:Ö Udieresis:Ü germandbls:ß eacute:é egrave:è ecircumflex:ê agrave:à aacute:á acircumflex:â ccedilla:ç iacute:í oacute:ó uacute:ú ntilde:ñ aring:å oslash:ø ae:æ')
  .split(' ').map((g) => { const i = g.indexOf(':'); return [g.slice(0, i), g.slice(i + 1) || ' ']; }));
const glyph = (name) => {
  const n = name.slice(1).replace(/\..*$/, '');
  if (n.length === 1) return n;
  const u = /^(?:uni|u)([0-9A-F]{4,6})$/.exec(n);
  return u && parseInt(u[1], 16) <= 0x10ffff ? String.fromCodePoint(parseInt(u[1], 16)) : GLYPHS[n];
};
const utf16 = (hex) => { const b = Buffer.from(hex.replace(/\s/g, ''), 'hex'); return b.length === 1 ? String.fromCharCode(b[0]) : new TextDecoder('utf-16be').decode(b); };

function readCMap(text) {
  const map = new Map();
  for (const [, body] of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, a, b] of body.matchAll(/<([\da-f\s]+)>\s*<([\da-f\s]*)>/gi)) map.set(parseInt(a.replace(/\s/g, ''), 16), utf16(b));
  }
  for (const [, body] of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, a, b, one, many] of body.matchAll(/<([\da-f\s]+)>\s*<([\da-f\s]+)>\s*(?:<([\da-f\s]*)>|\[([^\]]*)\])/gi)) {
      const from = parseInt(a.replace(/\s/g, ''), 16), to = Math.min(parseInt(b.replace(/\s/g, ''), 16), from + 0xffff);
      if (many !== undefined) [...many.matchAll(/<([\da-f\s]*)>/gi)].forEach((m, i) => map.set(from + i, utf16(m[1])));
      else {
        const base = utf16(one), last = base.length - 1;
        for (let c = from; c <= to; c++) map.set(c, base.slice(0, last) + String.fromCharCode(base.charCodeAt(last) + c - from));
      }
    }
  }
  return map;
}

const times = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const matrix = (a) => (a.length >= 6 && a.every((v) => typeof v === 'number') ? a.slice(-6) : [1, 0, 0, 1, 0, 0]);

export function pdfText(buf) {
  const src = buf.toString('latin1');
  if (/\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(src)) return '';
  const where = new Map(), packed = new Map(), cache = new Map();
  for (const m of src.matchAll(/(\d+)\s+\d+\s+obj\b/g)) where.set(Number(m[1]), m.index + m[0].length);

  function get(v, depth = 0) {
    if (!v || typeof v !== 'object' || v.ref === undefined) return v;
    if (depth > 20) return undefined;
    if (!cache.has(v.ref)) {
      cache.set(v.ref, undefined);
      if (where.has(v.ref)) {
        const r = new Reader(src, where.get(v.ref));
        const o = r.value();
        r.skip();
        if (o && typeof o === 'object' && src.startsWith('stream', r.i)) {
          let from = r.i + 6;
          if (src[from] === '\r') from++;
          if (src[from] === '\n') from++;
          const len = get(o.Length, depth + 1);
          let end = from + num(len, -1);
          if (end < from || !/^\s*endstream/.test(src.slice(end, end + 20))) end = src.indexOf('endstream', from);
          cache.set(v.ref, { dict: o, from, end: end < 0 ? src.length : end });
        } else cache.set(v.ref, o);
      } else if (packed.has(v.ref)) cache.set(v.ref, new Reader(...packed.get(v.ref)).value());
    }
    return get(cache.get(v.ref), depth + 1);
  }
  const dictOf = (v) => { const o = get(v); return o?.dict ?? (o && typeof o === 'object' && !Array.isArray(o) ? o : {}); };
  const listOf = (v) => { const o = get(v); return Array.isArray(o) ? o : o === undefined ? [] : [o]; };

  function read(stream) {
    if (!stream?.dict) return '';
    let data = buf.subarray(stream.from, stream.end);
    for (const f of listOf(stream.dict.Filter).map((x) => get(x))) {
      if (f === '/FlateDecode' || f === '/Fl') data = inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 60e6 });
      else if (f === '/ASCII85Decode' || f === '/A85') data = ascii85(data.toString('latin1'));
      else if (f === '/ASCIIHexDecode' || f === '/AHx') data = Buffer.from(data.toString('latin1').replace(/[^0-9a-f]/gi, ''), 'hex');
      else return '';
    }
    return data.toString('latin1');
  }
  const quietly = (fn, otherwise) => { try { return fn(); } catch { return otherwise; } };

  for (const [id, at] of where) {
    if (!src.slice(at, at + 600).includes('/ObjStm')) continue;
    quietly(() => {
      const s = get({ ref: id }), text = read(s), r = new Reader(text), first = num(get(s.dict.First));
      for (let i = 0; i < num(get(s.dict.N)); i++) {
        const n = r.value(), off = r.value();
        if (!where.has(n)) packed.set(n, [text, first + off]);
      }
    });
  }

  const fonts = new Map();
  function font(v) {
    const key = v?.ref ?? v;
    if (fonts.has(key)) return fonts.get(key);
    const d = dictOf(v);
    const wide = d.Subtype === '/Type0';
    let map = d.ToUnicode ? quietly(() => readCMap(read(get(d.ToUnicode))), null) : null;
    const widths = new Map();
    let usual = 500;
    if (wide) {
      const c = dictOf(listOf(d.DescendantFonts)[0]);
      usual = num(get(c.DW), 1000);
      const w = listOf(c.W).map((x) => get(x));
      for (let i = 0; i < w.length;) {
        if (Array.isArray(w[i + 1])) { w[i + 1].forEach((x, j) => widths.set(w[i] + j, num(get(x), usual))); i += 2; }
        else { for (let k = w[i]; k <= Math.min(w[i + 1], w[i] + 0xffff); k++) widths.set(k, num(w[i + 2], usual)); i += 3; }
      }
    } else {
      const first = num(get(d.FirstChar));
      if (d.Subtype !== '/Type3') listOf(d.Widths).forEach((x, i) => widths.set(first + i, num(get(x), usual)));
      const enc = get(d.Encoding), table = new TextDecoder((enc?.BaseEncoding ?? enc) === '/MacRomanEncoding' ? 'macintosh' : 'windows-1252');
      const own = map;
      map = new Map(Array.from({ length: 256 }, (_, i) => [i, table.decode(Uint8Array.of(i))]));
      let code = 0;
      for (const x of listOf(enc?.Differences)) { if (typeof x === 'number') code = x; else if (typeof x === 'string') map.set(code++, glyph(x) ?? ''); }
      for (const [k, t] of own ?? []) map.set(k, t);
    }
    const f = { wide, map, width: (c) => (widths.get(c) ?? usual) / 1000 };
    fonts.set(key, f);
    return f;
  }

  let out = '';
  let pen = null; // where the last piece of text ended: {x, y}

  function run(text, resources, ctm, depth) {
    const r = new Reader(text), res = dictOf(resources), saved = [];
    let args = [], tm = [1, 0, 0, 1, 0, 0], line = tm, f = null, size = 1, lead = 0;
    const move = (x, y) => { line = times([1, 0, 0, 1, x, y], line); tm = line; };
    const show = (s) => {
      if (!f?.map) return;
      const m = times(tm, ctm), scale = Math.hypot(m[0], m[1]) || 1, em = Math.abs(size * scale) || 1;
      if (pen) {
        const dx = ((m[4] - pen.x) * m[0] + (m[5] - pen.y) * m[1]) / scale, dy = ((m[5] - pen.y) * m[0] - (m[4] - pen.x) * m[1]) / scale;
        if (Math.abs(dy) > em * 0.6) out += '\n';
        else if ((dx > em * 0.17 || dx < -em) && !out.endsWith(' ')) out += ' ';
      }
      let x = 0;
      for (let i = 0; i < s.length; i += f.wide ? 2 : 1) {
        const c = f.wide ? (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1) : s.charCodeAt(i);
        out += f.map.get(c) ?? '';
        x += f.width(c) * size;
      }
      tm = times([1, 0, 0, 1, x, 0], tm);
      const e = times(tm, ctm);
      pen = { x: e[4], y: e[5] };
    };
    const OPS = {
      q: () => saved.push([ctm, f, size, lead]), Q: () => { if (saved.length) [ctm, f, size, lead] = saved.pop(); },
      cm: () => { ctm = times(matrix(args), ctm); }, BT: () => { tm = line = [1, 0, 0, 1, 0, 0]; },
      Tf: () => { f = quietly(() => font(dictOf(res.Font)[String(args[0]).slice(1)]), null); size = num(args[1], 1); },
      TL: () => { lead = num(args[0]); }, Td: () => move(num(args[0]), num(args[1])), TD: () => { lead = -num(args[1]); move(num(args[0]), num(args[1])); },
      Tm: () => { tm = line = matrix(args); }, 'T*': () => move(0, -lead), Tj: () => show(args[0]?.s ?? ''),
      "'": () => { move(0, -lead); show(args[0]?.s ?? ''); }, '"': () => { move(0, -lead); show(args[2]?.s ?? ''); },
      TJ: () => { for (const x of Array.isArray(args[0]) ? args[0] : []) { if (typeof x === 'number') tm = times([1, 0, 0, 1, (-x / 1000) * size, 0], tm); else if (x?.s) show(x.s); } },
      Do: () => {
        const x = get(dictOf(res.XObject)[String(args[0]).slice(1)]);
        if (depth < 6 && x?.dict?.Subtype === '/Form') quietly(() => run(read(x), x.dict.Resources ?? resources, times(matrix(listOf(x.dict.Matrix)), ctm), depth + 1));
      },
      ID: () => { const end = /\sEI(?=\s|$)/g; end.lastIndex = r.i; r.i = end.test(text) ? end.lastIndex : text.length; },
    };
    for (let v; out.length < MAX_TEXT && (v = r.value()) !== undefined;) {
      if (v?.op === undefined) { args.push(v); continue; }
      if (Object.hasOwn(OPS, v.op)) OPS[v.op]();
      args = [];
    }
  }

  const seen = new Set();
  function page(v, resources, depth) {
    const key = v?.ref ?? v;
    if (depth > 40 || seen.has(key) || out.length >= MAX_TEXT) return;
    seen.add(key);
    const d = dictOf(v), res = d.Resources ?? resources;
    if (d.Kids) return listOf(d.Kids).forEach((k) => page(k, res, depth + 1));
    const text = listOf(d.Contents).map((c) => quietly(() => read(get(c)), '')).join('\n');
    pen = null;
    quietly(() => run(text, res, [1, 0, 0, 1, 0, 0], 0));
    out += '\n';
  }
  let catalog = null;
  for (const id of [...where.keys(), ...packed.keys()]) {
    const d = quietly(() => dictOf({ ref: id }), {});
    if (d.Type === '/Catalog') catalog = d; // the last one is the newest
  }
  if (catalog) page(catalog.Pages, {}, 0);
  return out.slice(0, MAX_TEXT);
}

if (workerData === 'pdftext') {
  parentPort.on('message', (file) => {
    let text = '';
    try { text = pdfText(readFileSync(file)); } catch { /* damaged, or gone */ }
    parentPort.postMessage(text);
  });
}
