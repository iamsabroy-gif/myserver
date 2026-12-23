// Spreadsheet files: Excel (.xlsx) and .csv.
// A sheet is {name, cells: Map("row,column" → {v or f, s}), widths: {column: pixels}}.
// s, the look of a cell: {b, i, al, n, d, cur} for bold, italic, alignment, and how numbers show.
import { readZip, writeZip } from './zipkit.js';
import { typed, colName, colIndex, moved, Err } from './formula.js';

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const all = (el, name) => [...el.getElementsByTagNameNS('*', name)];
const kid = (el, name) => [...(el?.children ?? [])].find((c) => c.localName === name);

// ---- number formats
const BUILT_IN = { 1: ['number', 0], 2: ['number', 2], 3: ['number', 0], 4: ['number', 2], 9: ['percent', 0], 10: ['percent', 2], 11: ['general'], 14: ['date'], 15: ['date'], 16: ['date'], 17: ['date'], 18: ['time'], 19: ['time'], 20: ['time'], 21: ['time'], 22: ['datetime'], 37: ['number', 0], 38: ['number', 0], 39: ['number', 2], 40: ['number', 2], 41: ['number', 0], 42: ['currency', 0], 43: ['number', 2], 44: ['currency', 2], 45: ['time'], 46: ['time'], 47: ['time'], 49: ['text'] };
function look(id, custom) {
  const code = custom.get(id);
  if (code === undefined) { const [n, d] = BUILT_IN[id] ?? []; return n && n !== 'general' ? { n, ...(d !== undefined && { d }), ...(n === 'currency' && { cur: '$' }) } : {}; }
  const cur = /\[\$([^\]-]+)/.exec(code)?.[1] ?? /"([^"\d]{1,4})"\s*#|#[^;]*"([^"\d]{1,4})"/.exec(code)?.slice(1).find(Boolean)?.trim() ?? /[$€£¥₹]/.exec(code)?.[0];
  const plain = code.split(';')[0].replace(/"[^"]*"|\[[^\]]*\]|\\.|_./g, '');
  const d = (/\.([0#]+)/.exec(plain)?.[1] ?? '').length;
  if (/[yd]/i.test(plain) || (/m/i.test(plain) && !/h|s/i.test(plain))) return { n: /h/i.test(plain) ? 'datetime' : 'date' };
  if (/[hs]/i.test(plain)) return { n: 'time' };
  if (plain.includes('%')) return { n: 'percent', d };
  if (cur) return { n: 'currency', d, cur };
  if (/[0#]/.test(plain)) return { n: 'number', d };
  return plain.includes('@') ? { n: 'text' } : {};
}
function codeOf(s) {
  const zeros = s.d ? `.${'0'.repeat(s.d)}` : '';
  if (s.n === 'currency') { const c = (s.cur ?? '$').replace(/"/g, ''); return `"${c}"#,##0${zeros};-"${c}"#,##0${zeros}`; }
  return { number: `#,##0${zeros}`, percent: `0${zeros}%`, date: 'yyyy-mm-dd', datetime: 'yyyy-mm-dd hh:mm', time: 'hh:mm', text: '@' }[s.n] ?? 'General';
}

// ---- Excel
export async function readXlsx(buffer) {
  const zip = readZip(buffer);
  const part = async (name) => { const t = await zip.text(name); return t && xml(t); };
  const book = await part('xl/workbook.xml');
  if (!book) throw new Error('This isn’t an Excel file that can be opened here');
  const rels = new Map(all((await part('xl/_rels/workbook.xml.rels')) ?? book, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const strings = all((await part('xl/sharedStrings.xml')) ?? xml('<x/>'), 'si').map((si) => all(si, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join(''));
  const styles = await part('xl/styles.xml');
  const custom = new Map(styles ? all(styles, 'numFmt').map((n) => [Number(n.getAttribute('numFmtId')), n.getAttribute('formatCode') ?? '']) : []);
  const fonts = styles ? [...(kid(styles.documentElement, 'fonts')?.children ?? [])] : [];
  const on = (el) => !!el && !['0', 'false'].includes(el.getAttribute('val'));
  const looks = styles ? [...(kid(styles.documentElement, 'cellXfs')?.children ?? [])].map((x) => {
    const font = fonts[Number(x.getAttribute('fontId'))];
    const al = kid(x, 'alignment')?.getAttribute('horizontal');
    const s = { ...(on(kid(font, 'b')) && { b: 1 }), ...(on(kid(font, 'i')) && { i: 1 }), ...(['left', 'center', 'right'].includes(al) && { al }), ...look(Number(x.getAttribute('numFmtId')), custom) };
    return Object.keys(s).length ? s : undefined;
  }) : [];
  const late = ['1', 'true'].includes(all(book, 'workbookPr')[0]?.getAttribute('date1904')) ? 1462 : 0;
  const sheets = [];
  for (const el of all(book, 'sheet')) {
    const target = rels.get(el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? el.getAttribute('r:id'));
    const doc = target && (await part(target[0] === '/' ? target.slice(1) : `xl/${target}`));
    if (!doc || !all(doc, 'sheetData').length) continue; // a sheet that is only a chart
    const sheet = { name: el.getAttribute('name'), cells: new Map(), widths: {} };
    for (const c of all(doc, 'col')) for (let i = Number(c.getAttribute('min')); i <= Math.min(Number(c.getAttribute('max')), 200); i++) if (c.getAttribute('customWidth') === '1') sheet.widths[i - 1] = Math.max(20, Math.round(Number(c.getAttribute('width')) * 7 + 5));
    const shared = new Map();
    let row = -1;
    for (const r of all(doc, 'row')) {
      row = r.hasAttribute('r') ? Number(r.getAttribute('r')) - 1 : row + 1;
      let col = -1;
      for (const c of r.children) {
        if (c.localName !== 'c') continue;
        const at = /^([A-Z]+)(\d+)$/.exec(c.getAttribute('r') ?? '');
        col = at ? colIndex(at[1]) : col + 1;
        const type = c.getAttribute('t'), raw = kid(c, 'v')?.textContent, f = kid(c, 'f');
        const s = looks[Number(c.getAttribute('s'))];
        let v = null;
        if (type === 's') v = strings[Number(raw)] ?? '';
        else if (type === 'inlineStr') v = all(c, 't').map((t) => t.textContent).join('');
        else if (type === 'str') v = raw ?? '';
        else if (type === 'b') v = raw === '1';
        else if (type === 'e') v = new Err(raw);
        else if (type === 'd') v = typed((raw ?? '').slice(0, 10));
        else if (raw) { v = Number(raw); if (late && /^date/.test(s?.n)) v += late; }
        const cell = s ? { s } : {};
        let text = f?.textContent;
        if (f?.getAttribute('t') === 'shared') {
          const id = f.getAttribute('si');
          if (text) shared.set(id, { text, row, col });
          else if (shared.has(id)) { const m = shared.get(id); text = moved(m.text, row - m.row, col - m.col); }
        }
        if (text) cell.f = text;
        else if (v !== null) cell.v = v;
        if (Object.keys(cell).length) sheet.cells.set(`${row},${col}`, cell);
      }
    }
    sheets.push(sheet);
  }
  if (!sheets.length) throw new Error('There are no sheets in this file');
  // Anything we didn't write ourselves may hold things we'd lose, such as charts and colours.
  return { sheets, ours: /<Application>myserver</.test((await zip.text('docProps/app.xml')) ?? '') };
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');
/** value(sheet, row, column) gives the results that go in the file next to the formulas. */
export async function writeXlsx(sheets, value) {
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PACK = 'http://schemas.openxmlformats.org/package/2006';
  const looks = ['{}'], codes = [];
  const styleOf = (s) => { if (!s) return 0; const k = JSON.stringify(s); let i = looks.indexOf(k); if (i < 0) i = looks.push(k) - 1; return i; };
  const files = {};
  sheets.forEach((sh, si) => {
    const rows = new Map();
    for (const [k, c] of sh.cells) { const [r, col] = k.split(',').map(Number); if (!rows.has(r)) rows.set(r, []); rows.get(r).push([col, c]); }
    const body = [...rows].sort((a, b) => a[0] - b[0]).map(([r, list]) => `<row r="${r + 1}">${list.sort((a, b) => a[0] - b[0]).map(([col, c]) => {
      const at = `<c r="${colName(col)}${r + 1}"${c.s ? ` s="${styleOf(c.s)}"` : ''}`;
      const v = c.f === undefined ? c.v ?? null : value(si, r, col);
      const f = c.f === undefined ? '' : `<f>${esc(c.f)}</f>`;
      if (v === null) return `${at}/>`;
      if (typeof v === 'number') return `${at}>${f}<v>${v}</v></c>`;
      if (typeof v === 'boolean') return `${at} t="b">${f}<v>${v ? 1 : 0}</v></c>`;
      if (v instanceof Err) return `${at} t="e">${f}<v>${esc(v.code === '#CIRC!' ? '#REF!' : v.code)}</v></c>`;
      return f ? `${at} t="str">${f}<v>${esc(v)}</v></c>` : `${at} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join('')}</row>`).join('');
    const cols = Object.entries(sh.widths).sort((a, b) => a[0] - b[0]).map(([c, w]) => `<col min="${+c + 1}" max="${+c + 1}" width="${((w - 5) / 7).toFixed(2)}" customWidth="1"/>`).join('');
    files[`xl/worksheets/sheet${si + 1}.xml`] = `${HEAD}<worksheet ${MAIN}>${cols && `<cols>${cols}</cols>`}<sheetData>${body}</sheetData></worksheet>`;
  });
  const xfs = looks.map((k) => {
    const s = JSON.parse(k), code = codeOf(s);
    let id = 0;
    if (code !== 'General') { if (!codes.includes(code)) codes.push(code); id = 164 + codes.indexOf(code); }
    return `<xf numFmtId="${id}" fontId="${(s.b ? 1 : 0) + (s.i ? 2 : 0)}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"${s.al ? ` applyAlignment="1"><alignment horizontal="${s.al}"/></xf>` : '/>'}`;
  });
  const font = (more) => `<font>${more}<sz val="11"/><name val="Calibri"/></font>`;
  files['xl/styles.xml'] = `${HEAD}<styleSheet ${MAIN}>${codes.length ? `<numFmts count="${codes.length}">${codes.map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(c)}"/>`).join('')}</numFmts>` : ''}<fonts count="4">${['', '<b/>', '<i/>', '<b/><i/>'].map(font).join('')}</fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  files['xl/workbook.xml'] = `${HEAD}<workbook ${MAIN} xmlns:r="${OFFICE}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `${HEAD}<Relationships xmlns="${PACK}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`;
  files['docProps/app.xml'] = `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>myserver</Application></Properties>`;
  files['_rels/.rels'] = `${HEAD}<Relationships xmlns="${PACK}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${OFFICE}/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return writeZip({ '[Content_Types].xml': `${HEAD}<Types xmlns="${PACK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join('')}</Types>`, ...files }, `${type}.sheet`);
}

// ---- csv
/** Rows of text. */
export function readRows(text, sep) {
  const rows = [[]];
  let field = '', quoted = false, start = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch !== '"') field += ch; else if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else if (ch === '"' && start) { quoted = true; start = false; } else if (ch === sep || ch === '\n') {
      rows.at(-1).push(ch === '\n' ? field.replace(/\r$/, '') : field);
      field = '';
      start = true;
      if (ch === '\n') rows.push([]);
    } else { field += ch; start = false; }
  }
  if (field !== '' || rows.at(-1).length) rows.at(-1).push(field.replace(/\r$/, ''));
  else rows.pop();
  return rows;
}
/** What a field of text becomes. raw keeps things like 007 and 1.50 as they were written. */
export function cellOf(text) {
  if (text === '') return null;
  if (text[0] === '=' && text.length > 1) return { f: text.slice(1) };
  if (/^[+-]?0\d/.test(text) || text.replace(/\D/g, '').length > 15) return { v: text }; // phone numbers, codes
  const v = typed(text);
  if (typeof v === 'number' && /^\d{4}-/.test(text)) return { v, s: { n: 'date' }, raw: text };
  if (typeof v === 'number' && /%$/.test(text)) return { v, s: { n: 'percent', d: (/\.(\d+)%/.exec(text)?.[1] ?? '').length }, raw: text };
  return typeof v === 'string' || String(v) === text ? { v } : { v, raw: text };
}
export function readCsv(bytes, name) {
  let text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(bytes);
  const bom = text[0] === '\ufeff';
  if (bom) text = text.slice(1);
  const first = text.slice(0, 5000).split('\n').slice(0, 5).join('\n').replace(/"[^"]*"/g, '');
  const count = (c) => first.split(c).length;
  const sep = /\.tsv$/i.test(name) ? '\t' : [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const cells = new Map();
  readRows(text, sep).forEach((row, r) => row.forEach((t, c) => { const x = cellOf(t); if (x) cells.set(`${r},${c}`, x); }));
  return { sheets: [{ name: 'Sheet1', cells, widths: {} }], csv: { sep, bom, crlf: text.includes('\r\n') } };
}
/** show(row, column) gives the text of a cell. */
export function writeCsv(sheet, [rows, cols], show, { sep = ',', bom = false, crlf = false } = {}) {
  const out = [];
  for (let r = 0; r < rows; r++) {
    const line = [];
    for (let c = 0; c < cols; c++) { const t = show(r, c); line.push(t.includes('"') || t.includes(sep) || /[\r\n]|^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t); }
    while (line.length > 1 && line.at(-1) === '') line.pop();
    out.push(line.join(sep));
  }
  return new Blob([bom ? '\ufeff' : '', out.join(crlf ? '\r\n' : '\n'), out.length ? (crlf ? '\r\n' : '\n') : ''], { type: 'text/csv' });
}
