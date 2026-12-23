// The Spreadsheet's arithmetic: reads formulas and works them out. No page needed, so it can be tested on its own.
// Values are numbers, text, true/false, null for an empty cell, or an Err.
export class Err { constructor(code) { this.code = code; } toString() { return this.code; } }
const E = Object.fromEntries(['DIV/0!', 'VALUE!', 'REF!', 'NAME?', 'N/A', 'NUM!', 'CIRC!'].map((c) => [c.replace(/\W/g, ''), new Err(`#${c}`)]));
class Bad extends Error {}
const stop = (err) => { throw err; };

export const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
export const colIndex = (s) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
export const MAX_ROWS = 1048576, MAX_COLS = 16384;

const TOKEN = /\s+|"((?:[^"]|"")*)"|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?[A-Za-z]{1,3}\$?\d{1,7})(?![\p{L}\p{N}_(])(?::(\$?[A-Za-z]{1,3}\$?\d{1,7})(?![\p{L}\p{N}_(]))?|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3})(?![\p{L}\p{N}_(])|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|(#(?:DIV\/0!|VALUE!|REF!|NAME\?|N\/A|NUM!|NULL!))|([\p{L}_][\p{L}\p{N}_.]*)|(<=|>=|<>|[-+*/^&=<>%(),;{}:])/uy;
const cell = (t) => { const m = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/.exec(t); return { c: colIndex(m[2]), r: Number(m[4]) - 1, fc: !!m[1], fr: !!m[3] }; };
const sheetOf = (t) => t && (t[0] === "'" ? t.slice(1, -2).replace(/''/g, "'") : t.slice(0, -1));
function tokens(text) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const m = TOKEN.exec(text);
    if (!m) throw new Bad();
    if (m[1] !== undefined) out.push({ t: 'text', v: m[1].replace(/""/g, '"'), raw: m[0] });
    else if (m[3]) out.push({ t: 'ref', sheet: sheetOf(m[2]), pre: m[2] ?? '', a: cell(m[3]), b: m[4] && cell(m[4]), raw: m[0] });
    else if (m[6]) {
      const [x, y] = m[6].split(':').map((s) => ({ c: colIndex(s.replace('$', '')), fc: s[0] === '$' }));
      out.push({ t: 'ref', cols: true, sheet: sheetOf(m[5]), pre: m[5] ?? '', a: { ...x, r: 0, fr: true }, b: { ...y, r: MAX_ROWS - 1, fr: true }, raw: m[0] });
    } else if (m[7]) out.push({ t: 'num', v: Number(m[7]), raw: m[0] });
    else if (m[8]) out.push({ t: 'err', v: new Err(m[8]), raw: m[0] });
    else if (m[9]) out.push({ t: 'name', v: m[9].toUpperCase().replace(/^_XLFN\.(_XLWS\.)?/, ''), raw: m[0] });
    else if (m[10]) out.push({ t: 'op', v: m[10] === ';' ? ',' : m[10], raw: m[0] });
    else out.push({ t: 'gap', raw: m[0] });
  }
  return out;
}

// ---- reading
const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/']];
function parse(text) {
  const all = tokens(text).filter((t) => t.t !== 'gap');
  let at = 0;
  const is = (v) => all[at]?.t === 'op' && all[at].v === v;
  const need = (v) => { if (!is(v)) throw new Bad(); at++; };
  const level = (n) => {
    if (n === LEVELS.length) return power();
    let left = level(n + 1);
    while (all[at]?.t === 'op' && LEVELS[n].includes(all[at].v)) { const op = all[at++].v; left = { op, a: left, b: level(n + 1) }; }
    return left;
  };
  // As in Excel, -2^2 is 4 and 2^3^2 is 64.
  const power = () => { let left = signed(); while (is('^')) { at++; left = { op: '^', a: left, b: signed() }; } return left; };
  const signed = () => {
    if (is('-') || is('+')) { const op = all[at++].v; const v = signed(); return op === '-' ? { op: 'neg', a: v } : v; }
    let v = single();
    while (is('%')) { at++; v = { op: 'pct', a: v }; }
    return v;
  };
  const single = () => {
    const t = all[at++];
    if (!t) throw new Bad();
    if (t.t === 'num' || t.t === 'text' || t.t === 'err') return { v: t.v };
    if (t.t === 'ref') return { ref: t };
    if (t.t === 'name') {
      if (!is('(')) return t.v === 'TRUE' ? { v: true } : t.v === 'FALSE' ? { v: false } : { v: E.NAME };
      at++;
      const args = [];
      if (!is(')')) for (;;) {
        args.push(is(',') || is(')') ? { v: null } : level(0));
        if (!is(',')) break;
        at++;
      }
      need(')');
      return { fn: t.v, args };
    }
    if (t.v === '(') { const v = level(0); need(')'); return v; }
    throw new Bad();
  };
  const tree = level(0);
  if (at < all.length) throw new Bad();
  return tree;
}

// ---- working out
const num = (v) => {
  if (v instanceof Err) stop(v);
  if (v === null || v === '') return v === '' ? stop(E.VALUE) : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  const n = typed(v);
  return typeof n === 'number' ? n : stop(E.VALUE);
};
const str = (v) => (v instanceof Err ? stop(v) : v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? String(tidy(v)) : v);
const truth = (v) => (v instanceof Err ? stop(v) : typeof v === 'string' ? (/^true$/i.test(v) ? true : /^false$/i.test(v) ? false : stop(E.VALUE)) : !!v);
/** 0.1 + 0.2 shows as 0.3 */
export const tidy = (n) => (Number.isFinite(n) ? Number(n.toPrecision(15)) : n);
const good = (n) => (Number.isFinite(n) ? n : stop(E.NUM));
const rank = (v) => (typeof v === 'boolean' ? 3 : typeof v === 'string' ? 2 : 1);
function compare(a, b) {
  if (a instanceof Err) stop(a);
  if (b instanceof Err) stop(b);
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') { a = a.toLowerCase(); b = b.toLowerCase(); return a < b ? -1 : a > b ? 1 : 0; }
  return tidy(a) - tidy(b);
}

// Dates are days since the last day of 1899, as in every other spreadsheet.
const DAY = 864e5;
export const toSerial = (y, m, d) => Date.UTC(y, m - 1, d) / DAY + 25569;
export const fromSerial = (n) => new Date(Math.round((n - 25569) * DAY));
const nowSerial = () => { const d = new Date(); return (d.getTime() - d.getTimezoneOffset() * 60_000) / DAY + 25569; };
const dateOf = (v) => { const n = num(v); return n < 0 || n > 2958466 ? stop(E.NUM) : fromSerial(Math.floor(n)); };

/** What was typed into a cell: "12" is a number, "50%" is 0.5, "2026-03-04" is a date. */
export function typed(text) {
  const t = text.trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return Number(t);
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ''));
  if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(t)) return Number(t.slice(0, -1)) / 100;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) { const n = toSerial(+m[1], +m[2], +m[3]); if (fromSerial(n).getUTCDate() === +m[3] && +m[2] <= 12) return n; }
  if (/^true$/i.test(t)) return true;
  if (/^false$/i.test(t)) return false;
  return text;
}

/** ">=5", "apple*" and the like, for COUNTIF and its family */
function test(want) {
  if (want instanceof Err) stop(want);
  if (typeof want !== 'string') return (v) => v !== null && !(v instanceof Err) && compare(v, want) === 0;
  const [, op, rest] = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(want);
  const value = typed(rest);
  if (op && op !== '=' && op !== '<>') return (v) => v !== null && !(v instanceof Err) && rank(v) === rank(value) && { '<': (c) => c < 0, '>': (c) => c > 0, '<=': (c) => c <= 0, '>=': (c) => c >= 0 }[op](compare(v, value));
  let hit;
  if (rest === '') hit = (v) => v === null || v === '';
  else if (typeof value === 'string') { const re = wild(value); hit = (v) => typeof v === 'string' && re.test(v); }
  else hit = (v) => v !== null && !(v instanceof Err) && (typeof v === 'string' ? typed(v) === value : compare(v, value) === 0);
  return op === '<>' ? (v) => !hit(v) : hit;
}
const wild = (s) => new RegExp(`^${s.replace(/~([*?~])|[.*+?^${}()|[\]\\]/g, (c, lit) => (lit ? `\\${lit}` : c === '*' ? '[\\s\\S]*' : c === '?' ? '[\\s\\S]' : `\\${c}`))}$`, 'i');

const round = (n, d, how) => { const p = 10 ** Math.trunc(d); const x = tidy(Math.abs(n) * p); return (Math.sign(n) * how(x)) / p; };
/** Numbers in the arguments. In a range only real numbers count; typed straight in, "5" does too. */
const numbers = (args) => args.flatMap((a) => (Array.isArray(a) ? a.flat().filter((v) => (v instanceof Err ? stop(v) : typeof v === 'number')) : a === null ? [] : [num(a)]));
const flat = (a) => (Array.isArray(a) ? a.flat() : [a]);
const one = (a) => (Array.isArray(a) ? (a.length === 1 && a[0].length === 1 ? a[0][0] : stop(E.VALUE)) : a);
const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : stop(E.DIV0));
const spread = (l, less) => (l.length > less ? l.reduce((n, x) => n + (x - mean(l)) ** 2, 0) / (l.length - less) : stop(E.DIV0));
const where = (sum, pairs) => {
  const tests = [];
  for (let i = 0; i < pairs.length; i += 2) tests.push([flat(pairs[i]), test(one(pairs[i + 1]))]);
  if (tests.some(([l]) => l.length !== tests[0][0].length)) stop(E.VALUE);
  return tests[0][0].map((_, i) => i).filter((i) => tests.every(([l, t]) => t(l[i]))).map((i) => (sum ? flat(sum)[i] ?? null : 1));
};
const lookup = (want, list, mode) => {
  if (want instanceof Err) stop(want);
  if (mode === 0) { const t = typeof want === 'string' ? wild(want) : null; const i = list.findIndex((v) => (t ? typeof v === 'string' && t.test(v) : v !== null && !(v instanceof Err) && compare(v, want) === 0)); return i < 0 ? stop(E.NA) : i; }
  let best = -1;
  list.forEach((v, i) => { if (v !== null && !(v instanceof Err) && rank(v) === rank(want ?? 0) && (mode > 0 ? compare(v, want) <= 0 : compare(v, want) >= 0)) best = i; });
  return best < 0 ? stop(E.NA) : best;
};

// Arguments arrive worked out: a value, or rows of values for a range.
const F = {
  SUM: (...a) => tidy(numbers(a).reduce((x, y) => x + y, 0)), PRODUCT: (...a) => numbers(a).reduce((x, y) => x * y, 1),
  AVERAGE: (...a) => mean(numbers(a)), MEDIAN: (...a) => { const l = numbers(a).sort((x, y) => x - y), m = l.length >> 1; return l.length ? (l.length % 2 ? l[m] : (l[m - 1] + l[m]) / 2) : stop(E.NUM); },
  MIN: (...a) => numbers(a).reduce((x, y) => Math.min(x, y), Infinity), MAX: (...a) => numbers(a).reduce((x, y) => Math.max(x, y), -Infinity),
  COUNT: (...a) => a.flatMap(flat).filter((v) => typeof v === 'number').length, COUNTA: (...a) => a.flatMap(flat).filter((v) => v !== null).length, COUNTBLANK: (a) => flat(a).filter((v) => v === null || v === '').length,
  COUNTIF: (r, t) => where(null, [r, t]).length, COUNTIFS: (...p) => where(null, p).length,
  SUMIF: (r, t, s = r) => numbers([[where(s, [r, t])]]).reduce((x, y) => x + y, 0), SUMIFS: (s, ...p) => numbers([[where(s, p)]]).reduce((x, y) => x + y, 0),
  AVERAGEIF: (r, t, s = r) => mean(numbers([[where(s, [r, t])]])), AVERAGEIFS: (s, ...p) => mean(numbers([[where(s, p)]])),
  STDEV: (...a) => Math.sqrt(spread(numbers(a), 1)), VAR: (...a) => spread(numbers(a), 1), STDEVP: (...a) => Math.sqrt(spread(numbers(a), 0)), VARP: (...a) => spread(numbers(a), 0),
  LARGE: (r, k) => numbers([r]).sort((a, b) => b - a)[num(one(k)) - 1] ?? stop(E.NUM), SMALL: (r, k) => numbers([r]).sort((a, b) => a - b)[num(one(k)) - 1] ?? stop(E.NUM),
  RANK: (v, r, up = 0) => { const l = numbers([r]), n = num(one(v)); return l.includes(n) ? 1 + l.filter((x) => (truth(one(up)) ? x < n : x > n)).length : stop(E.NA); },
  SUMPRODUCT: (...a) => { const l = a.map(flat); if (l.some((x) => x.length !== l[0].length)) stop(E.VALUE); return l[0].reduce((n, _, i) => n + l.reduce((p, x) => p * (x[i] instanceof Err ? stop(x[i]) : typeof x[i] === 'number' ? x[i] : 0), 1), 0); },
  NOT: (a) => !truth(one(a)), AND: (...a) => a.flatMap(flat).filter((v) => v !== null && (!Array.isArray(a) || true)).every(truth), OR: (...a) => a.flatMap(flat).filter((v) => v !== null).some(truth),
  ROUND: (n, d = 0) => round(num(one(n)), num(one(d)), Math.round), ROUNDUP: (n, d = 0) => round(num(one(n)), num(one(d)), Math.ceil), ROUNDDOWN: (n, d = 0) => round(num(one(n)), num(one(d)), Math.floor), TRUNC: (n, d = 0) => round(num(one(n)), num(one(d)), Math.floor),
  INT: (n) => Math.floor(num(one(n))), ABS: (n) => Math.abs(num(one(n))), SIGN: (n) => Math.sign(num(one(n))), SQRT: (n) => (num(one(n)) < 0 ? stop(E.NUM) : Math.sqrt(num(one(n)))), POWER: (a, b) => good(num(one(a)) ** num(one(b))),
  MOD: (a, b) => { const x = num(one(a)), y = num(one(b)); return y ? tidy(x - y * Math.floor(x / y)) : stop(E.DIV0); }, PI: () => Math.PI, EXP: (n) => good(Math.exp(num(one(n)))), LN: (n) => (num(one(n)) > 0 ? Math.log(num(one(n))) : stop(E.NUM)), LOG10: (n) => (num(one(n)) > 0 ? Math.log10(num(one(n))) : stop(E.NUM)), LOG: (n, b = 10) => (num(one(n)) > 0 ? good(Math.log(num(one(n))) / Math.log(num(one(b)))) : stop(E.NUM)),
  SIN: (n) => Math.sin(num(one(n))), COS: (n) => Math.cos(num(one(n))), TAN: (n) => Math.tan(num(one(n))), RADIANS: (n) => (num(one(n)) * Math.PI) / 180, DEGREES: (n) => (num(one(n)) * 180) / Math.PI,
  CEILING: (n, s = 1) => { const u = num(one(s)); return u ? tidy(Math.ceil(tidy(num(one(n)) / u)) * u) : 0; }, FLOOR: (n, s = 1) => { const u = num(one(s)); return u ? tidy(Math.floor(tidy(num(one(n)) / u)) * u) : stop(E.DIV0); },
  RAND: () => Math.random(), RANDBETWEEN: (a, b) => { const x = Math.ceil(num(one(a))), y = Math.floor(num(one(b))); return x > y ? stop(E.NUM) : x + Math.floor(Math.random() * (y - x + 1)); },
  CONCAT: (...a) => a.flatMap(flat).map(str).join(''), CONCATENATE: (...a) => a.map((x) => str(one(x))).join(''), TEXTJOIN: (sep, skip, ...a) => a.flatMap(flat).filter((v) => !truth(one(skip)) || (v !== null && v !== '')).map(str).join(str(one(sep))),
  LEFT: (t, n = 1) => [...str(one(t))].slice(0, num(one(n))).join(''), RIGHT: (t, n = 1) => { const l = [...str(one(t))]; return l.slice(Math.max(0, l.length - num(one(n)))).join(''); }, MID: (t, s, n) => (num(one(s)) < 1 ? stop(E.VALUE) : [...str(one(t))].slice(num(one(s)) - 1, num(one(s)) - 1 + num(one(n))).join('')),
  LEN: (t) => str(one(t)).length, UPPER: (t) => str(one(t)).toUpperCase(), LOWER: (t) => str(one(t)).toLowerCase(), PROPER: (t) => str(one(t)).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()), TRIM: (t) => str(one(t)).trim().replace(/ +/g, ' '),
  SUBSTITUTE: (t, a, b, n = undefined) => { const [x, from, to] = [t, a, b].map((v) => str(one(v))); if (!from) return x; if (n === undefined) return x.split(from).join(to); let i = 0; return x.split(from).reduce((s, p) => s + (++i === num(one(n)) ? to : from) + p); },
  REPT: (t, n) => { const s = str(one(t)), k = num(one(n)); return k < 0 || s.length * k > 32767 ? stop(E.VALUE) : s.repeat(k); }, EXACT: (a, b) => str(one(a)) === str(one(b)), VALUE: (t) => num(one(t)),
  FIND: (a, t, s = 1) => { const i = str(one(t)).indexOf(str(one(a)), num(one(s)) - 1); return i < 0 ? stop(E.VALUE) : i + 1; }, SEARCH: (a, t, s = 1) => { const i = str(one(t)).toLowerCase().indexOf(str(one(a)).toLowerCase(), num(one(s)) - 1); return i < 0 ? stop(E.VALUE) : i + 1; },
  TODAY: () => Math.floor(nowSerial()), NOW: nowSerial, DATE: (y, m, d) => { const v = num(one(y)); return Math.floor(toSerial(v < 1900 ? v + 1900 : v, num(one(m)), num(one(d)))); },
  YEAR: (d) => dateOf(one(d)).getUTCFullYear(), MONTH: (d) => dateOf(one(d)).getUTCMonth() + 1, DAY: (d) => dateOf(one(d)).getUTCDate(), HOUR: (d) => Math.floor(tidy((num(one(d)) % 1) * 24)), MINUTE: (d) => Math.floor(tidy((num(one(d)) % 1) * 1440)) % 60,
  WEEKDAY: (d, k = 1) => { const n = dateOf(one(d)).getUTCDay(), t = num(one(k)); return t === 2 ? n || 7 : t === 3 ? (n + 6) % 7 : n + 1; }, DAYS: (a, b) => Math.floor(num(one(a))) - Math.floor(num(one(b))),
  EDATE: (d, n) => { const x = dateOf(one(d)), m = x.getUTCMonth() + Math.trunc(num(one(n))); const last = new Date(Date.UTC(x.getUTCFullYear(), m + 1, 0)).getUTCDate(); return toSerial(x.getUTCFullYear(), m + 1, Math.min(x.getUTCDate(), last)); }, EOMONTH: (d, n) => { const x = dateOf(one(d)); return toSerial(x.getUTCFullYear(), x.getUTCMonth() + Math.trunc(num(one(n))) + 2, 0); },
  VLOOKUP: (v, r, c, near = true) => { const i = lookup(one(v), r.map((x) => x[0]), truth(one(near)) ? 1 : 0), n = num(one(c)) - 1; return n < 0 ? stop(E.VALUE) : n >= r[0].length ? stop(E.REF) : r[i][n]; },
  HLOOKUP: (v, r, c, near = true) => { const i = lookup(one(v), r[0], truth(one(near)) ? 1 : 0), n = num(one(c)) - 1; return n < 0 ? stop(E.VALUE) : n >= r.length ? stop(E.REF) : r[n][i]; },
  MATCH: (v, r, how = 1) => lookup(one(v), flat(r), Math.sign(num(one(how)))) + 1, INDEX: (r, a, b = undefined) => { if (!Array.isArray(r)) return r; let y = num(one(a)), x = b === undefined ? null : num(one(b)); if (x === null) { if (r.length === 1) { x = y; y = 1; } else x = 1; } const v = r[y - 1]?.[x - 1]; return v === undefined ? stop(E.REF) : v; },
  XLOOKUP: (v, l, r, none = undefined) => { try { return flat(r)[lookup(one(v), flat(l), 0)]; } catch (e) { if (e === E.NA && none !== undefined) return one(none); throw e; } },
  ISBLANK: (v) => one(v) === null, ISNUMBER: (v) => typeof one(v) === 'number', ISTEXT: (v) => typeof one(v) === 'string', ISERROR: (v) => one(v) instanceof Err, ISNA: (v) => one(v)?.code === '#N/A', NA: () => stop(E.NA),
  ROWS: (r) => (Array.isArray(r) ? r.length : 1), COLUMNS: (r) => (Array.isArray(r) ? r[0].length : 1),
  PMT: (rate, n, pv, fv = 0, due = 0) => { const [i, k, p, f, t] = [rate, n, pv, fv, due].map((x) => num(one(x))); if (!k) stop(E.NUM); return i ? good(-(p * (1 + i) ** k + f) / ((1 + i * t) * (((1 + i) ** k - 1) / i))) : -(p + f) / k; },
  FV: (rate, n, pmt, pv = 0, due = 0) => { const [i, k, m, p, t] = [rate, n, pmt, pv, due].map((x) => num(one(x))); return i ? good(-(p * (1 + i) ** k + (m * (1 + i * t) * ((1 + i) ** k - 1)) / i)) : -(p + m * k); },
};
F['STDEV.S'] = F.STDEV; F['STDEV.P'] = F.STDEVP; F['VAR.S'] = F.VAR; F['VAR.P'] = F.VARP; F['RANK.EQ'] = F.RANK;
export const FUNCTIONS = [...Object.keys(F), 'IF', 'IFS', 'IFERROR', 'IFNA', 'CHOOSE', 'SWITCH', 'ROW', 'COLUMN'].sort();

/**
 * Works out a workbook. sheets: [{name, cells: Map("r,c" → {v} or {f})}].
 * value(sheet index, row, column) gives any cell's value; call reset() after a change.
 */
export function engine(sheets) {
  let done = new Map();
  const trees = new Map();
  const busy = new Set();
  let depth = 0;
  const extent = (s) => { s.size ??= [...s.cells.keys()].reduce((m, k) => { const [r, c] = k.split(',').map(Number); return [Math.max(m[0], r + 1), Math.max(m[1], c + 1)]; }, [0, 0]); return s.size; };
  const value = (si, r, c) => {
    const cellAt = sheets[si].cells.get(`${r},${c}`);
    if (!cellAt) return null;
    if (cellAt.f === undefined) return cellAt.v ?? null;
    const key = `${si}!${r},${c}`;
    if (done.has(key)) return done.get(key);
    if (busy.has(key)) return E.CIRC;
    if (depth > 400) throw new Deep(si, r, c);
    busy.add(key);
    depth++;
    let v;
    try {
      let tree = trees.get(cellAt.f);
      if (!tree) { try { tree = parse(cellAt.f); } catch (e) { if (!(e instanceof Bad)) throw e; tree = { v: E.NAME }; } trees.set(cellAt.f, tree); }
      v = work(tree, { si, r, c });
      if (Array.isArray(v)) v = v.length === 1 && v[0].length === 1 ? v[0][0] : E.VALUE;
      if (typeof v === 'number') v = Number.isFinite(v) ? tidy(v) : E.NUM;
      if (v === null) v = 0;
    } catch (e) {
      if (!(e instanceof Err)) throw e;
      v = e;
    } finally {
      busy.delete(key);
      depth--;
    }
    done.set(key, v);
    return v;
  };
  class Deep extends Error { constructor(...at) { super(); this.at = at; } }
  /** A long chain of cells is worked out from its far end, so it can't run out of stack. */
  const safe = (si, r, c) => {
    const todo = [[si, r, c]];
    for (let guard = 0; todo.length && guard < 1e5; guard++) {
      try { const v = value(...todo.at(-1)); todo.pop(); if (!todo.length) return v; } catch (e) { if (!(e instanceof Deep)) throw e; todo.push(e.at); }
    }
    return E.CIRC;
  };
  const range = (ref, at) => {
    const si = ref.sheet === undefined ? at.si : sheets.findIndex((s) => s.name.toLowerCase() === ref.sheet.toLowerCase());
    if (si < 0) stop(E.REF);
    if (!ref.b) return value(si, ref.a.r, ref.a.c);
    const [rows, cols] = extent(sheets[si]);
    const r0 = Math.min(ref.a.r, ref.b.r), c0 = Math.min(ref.a.c, ref.b.c);
    // Cells past the last used one are all empty. Whole columns would take forever otherwise.
    const r1 = Math.max(r0, Math.min(Math.max(ref.a.r, ref.b.r), Math.max(rows - 1, r0 + (ref.cols ? 0 : Math.min(2000, Math.abs(ref.a.r - ref.b.r)))))), c1 = Math.max(c0, Math.min(Math.max(ref.a.c, ref.b.c), Math.max(cols - 1, c0 + Math.min(200, Math.abs(ref.a.c - ref.b.c)))));
    const out = [];
    for (let r = r0; r <= r1; r++) { const line = []; for (let c = c0; c <= c1; c++) line.push(value(si, r, c)); out.push(line); }
    return out;
  };
  const scalar = (node, at) => { const v = work(node, at); return Array.isArray(v) ? one(v) : v; };
  const caught = (fn) => { try { const v = fn(); return v; } catch (e) { if (e instanceof Err) return e; throw e; } };
  // These look at only some of their arguments, or at where a cell is.
  const lazy = {
    IF: (at, t, a = { v: true }, b = { v: false }) => (truth(scalar(t, at)) ? work(a, at) : work(b, at)),
    IFS: (at, ...a) => { for (let i = 0; i + 1 < a.length; i += 2) if (truth(scalar(a[i], at))) return work(a[i + 1], at); return stop(E.NA); },
    IFERROR: (at, a, b = { v: '' }) => { const v = caught(() => scalar(a, at)); return v instanceof Err ? work(b, at) : v; },
    IFNA: (at, a, b = { v: '' }) => { const v = caught(() => scalar(a, at)); return v?.code === '#N/A' ? work(b, at) : v; },
    CHOOSE: (at, n, ...a) => { const x = a[num(scalar(n, at)) - 1]; return x ? work(x, at) : stop(E.VALUE); },
    SWITCH: (at, x, ...a) => { const v = scalar(x, at); let i = 0; for (; i + 1 < a.length; i += 2) if (compare(v, scalar(a[i], at)) === 0) return work(a[i + 1], at); return i < a.length ? work(a[i], at) : stop(E.NA); },
    ROW: (at, x) => (x?.ref ? x.ref.a.r : at.r) + 1, COLUMN: (at, x) => (x?.ref ? x.ref.a.c : at.c) + 1,
  };
  function work(node, at) {
    if (node.ref) return range(node.ref, at);
    if (node.fn) {
      if (Object.hasOwn(lazy, node.fn)) return node.args.length || /^(ROW|COLUMN)$/.test(node.fn) ? lazy[node.fn](at, ...node.args) : stop(E.VALUE);
      const f = Object.hasOwn(F, node.fn) ? F[node.fn] : stop(E.NAME);
      if (node.args.length < f.length) stop(E.VALUE);
      const args = node.args.map((a) => (node.fn.startsWith('IS') ? caught(() => work(a, at)) : work(a, at)));
      try { return f(...args); } catch (e) { if (e instanceof TypeError || e instanceof RangeError) stop(E.VALUE); throw e; }
    }
    if (node.op) {
      const a = scalar(node.a, at);
      if (node.op === 'neg') return -num(a);
      if (node.op === 'pct') return num(a) / 100;
      const b = scalar(node.b, at);
      switch (node.op) {
        case '+': return tidy(num(a) + num(b)); case '-': return tidy(num(a) - num(b)); case '*': return num(a) * num(b);
        case '/': { const x = num(a), y = num(b); return y === 0 ? stop(E.DIV0) : x / y; }
        case '^': return good(num(a) ** num(b)); case '&': return str(a) + str(b);
        case '=': return compare(a, b) === 0; case '<>': return compare(a, b) !== 0; case '<': return compare(a, b) < 0; case '>': return compare(a, b) > 0; case '<=': return compare(a, b) <= 0; default: return compare(a, b) >= 0;
      }
    }
    return node.v instanceof Err ? stop(node.v) : node.v;
  }
  return { value: safe, reset() { done = new Map(); for (const s of sheets) s.size = null; }, extent: (i) => extent(sheets[i]) };
}

// ---- changing formulas when cells move
const write = (x, cols) => `${x.fc ? '$' : ''}${colName(x.c)}${cols ? '' : `${x.fr ? '$' : ''}${x.r + 1}`}`;
const inside = (x) => x.r >= 0 && x.c >= 0 && x.r < MAX_ROWS && x.c < MAX_COLS;
function rewrite(text, change) {
  let list;
  try { list = tokens(text); } catch { return text; }
  return list.map((t) => (t.t === 'ref' ? change(t) ?? '#REF!' : t.raw)).join('');
}
const show = (t, a, b) => `${t.pre}${write(a, t.cols)}${b ? `:${write(b, t.cols)}` : ''}`;
/** A formula copied to another place: everything without a $ moves along. */
export const moved = (text, dr, dc) => rewrite(text, (t) => {
  const go = (x) => ({ ...x, r: x.fr ? x.r : x.r + dr, c: x.fc ? x.c : x.c + dc });
  const a = go(t.a), b = t.b && go(t.b);
  return inside(a) && (!b || inside(b)) ? show(t, a, b) : null;
});
/** A formula after rows ('r') or columns ('c') were put in (n > 0) or taken out (n < 0) at a place in a sheet. */
export const shifted = (text, own, name, axis, at, n) => rewrite(text, (t) => {
  if ((t.sheet ?? own).toLowerCase() !== name.toLowerCase() || (t.cols && axis === 'r')) return t.raw;
  const a = { ...t.a }, b = t.b && { ...t.b };
  if (n > 0) { for (const x of [a, b]) if (x && x[axis] >= at) x[axis] += n; return show(t, a, b); }
  const end = at - n; // first one after those taken out
  if (!b) { if (a[axis] >= at && a[axis] < end) return null; if (a[axis] >= end) a[axis] += n; return show(t, a); }
  if (a[axis] >= at && b[axis] < end) return null;
  a[axis] = a[axis] >= end ? a[axis] + n : Math.min(a[axis], at);
  b[axis] = b[axis] >= end ? b[axis] + n : b[axis] >= at ? at - 1 : b[axis];
  return show(t, a, b);
});
/** A formula after a sheet got another name. */
export const renamed = (text, from, to) => rewrite(text, (t) => (t.sheet?.toLowerCase() === from.toLowerCase() ? show({ ...t, pre: `${quoted(to)}!` }, t.a, t.b) : t.raw));
export const quoted = (name) => (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
