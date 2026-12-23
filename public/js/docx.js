// Shows Word documents. For reading only: Word itself is needed to change one without losing anything.
import { rawUrl } from './api.js';
import { h, attempt } from './ui.js';
import { openWindow } from './wm.js';
import { readFile } from './filedoc.js';
import { readZip } from './zipkit.js';

const kid = (el, ...path) => path.reduce((e, n) => [...(e?.children ?? [])].find((c) => c.localName === n), el);
const at = (el, name) => (el ? [...el.attributes].find((a) => a.localName === name)?.value : undefined);
const on = (el) => !!el && !['0', 'false', 'none', 'off'].includes(at(el, 'val'));

/** Returns {nodes, free}: what to show, and a function that lets go of the pictures. */
export async function readDocx(buffer) {
  const zip = readZip(buffer);
  const part = async (name) => { const t = await zip.text(name); return t && new DOMParser().parseFromString(t, 'application/xml'); };
  const doc = await part('word/document.xml');
  if (!doc) throw new Error('This isn’t a Word document that can be opened here');
  const rels = new Map([...((await part('word/_rels/document.xml.rels'))?.documentElement.children ?? [])].map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const styles = new Map([...((await part('word/styles.xml'))?.documentElement.children ?? [])].filter((s) => s.localName === 'style').map((s) => [at(s, 'styleId'), { name: at(kid(s, 'name'), 'val') ?? '', base: at(kid(s, 'basedOn'), 'val'), r: kid(s, 'rPr'), p: kid(s, 'pPr') }]));
  const lists = await part('word/numbering.xml');
  const numbered = (id, lvl) => {
    const abs = at(kid([...(lists?.documentElement.children ?? [])].find((n) => n.localName === 'num' && at(n, 'numId') === id), 'abstractNumId'), 'val');
    const def = [...(lists?.documentElement.children ?? [])].find((n) => n.localName === 'abstractNum' && at(n, 'abstractNumId') === abs);
    const fmt = at(kid([...(def?.children ?? [])].find((l) => l.localName === 'lvl' && at(l, 'ilvl') === String(lvl)), 'numFmt'), 'val');
    return !!fmt && fmt !== 'bullet' && fmt !== 'none';
  };
  const chain = (id) => { const out = []; for (let s = styles.get(id); s && out.length < 10; s = styles.get(s.base)) out.push(s); return out; };
  const heading = (id) => { for (const s of chain(id)) { const m = /^heading ([1-6])$/i.exec(s.name); if (m) return Number(m[1]); if (/^title$/i.test(s.name)) return 1; } return 0; };
  const urls = [];

  const picture = async (el) => {
    const blip = [...el.getElementsByTagNameNS('*', 'blip')][0] ?? [...el.getElementsByTagNameNS('*', 'imagedata')][0];
    const target = rels.get(at(blip, 'embed') ?? at(blip, 'id'));
    const bytes = target && (await zip.bytes(target[0] === '/' ? target.slice(1) : `word/${target}`));
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[target?.split('.').at(-1).toLowerCase()];
    if (!bytes || !type) return target ? h('em', {}, '[picture that can’t be shown here]') : null;
    urls.push(URL.createObjectURL(new Blob([bytes], { type })));
    const size = [...el.getElementsByTagNameNS('*', 'extent')][0];
    return h('img', { src: urls.at(-1), alt: at([...el.getElementsByTagNameNS('*', 'docPr')][0], 'descr') ?? '', width: Math.round(Number(size?.getAttribute('cx')) / 9525) || undefined });
  };
  const run = async (r, base) => {
    const p = kid(r, 'rPr'), own = chain(at(kid(p, 'rStyle'), 'val'));
    const has = (n) => { for (const x of [p, ...own.map((s) => s.r), ...base]) { const e = kid(x, n); if (e) return on(e); } return false; };
    const bits = [];
    for (const c of r.children) {
      if (c.localName === 't') bits.push(c.textContent);
      else if (c.localName === 'tab') bits.push('\t');
      else if (c.localName === 'br' || c.localName === 'cr') bits.push(at(c, 'type') === 'page' ? h('hr', {}) : h('br', {}));
      else if (c.localName === 'noBreakHyphen') bits.push('\u2011');
      else if (c.localName === 'drawing' || c.localName === 'pict') bits.push(await picture(c));
      else if (c.localName === 'AlternateContent') { const d = [...c.getElementsByTagNameNS('*', 'drawing')][0]; if (d) bits.push(await picture(d)); }
    }
    if (!bits.length || has('vanish')) return [];
    let out = bits;
    for (const [n, tag] of [['b', 'strong'], ['i', 'em'], ['u', 'u'], ['strike', 's']]) if (has(n)) out = [h(tag, {}, out)];
    const v = at(kid(p, 'vertAlign'), 'val');
    return v === 'superscript' ? [h('sup', {}, out)] : v === 'subscript' ? [h('sub', {}, out)] : out;
  };
  const inline = async (el, base) => {
    const out = [];
    for (const c of el.children) {
      if (c.localName === 'r') out.push(...(await run(c, base)));
      else if (c.localName === 'hyperlink') {
        const to = rels.get(at(c, 'id'));
        const inner = await inline(c, base);
        out.push(/^(https?|mailto):/i.test(to ?? '') ? h('a', { href: to, target: '_blank', rel: 'noopener noreferrer' }, inner) : inner);
      } else if (['ins', 'smartTag', 'sdt', 'sdtContent', 'fldSimple'].includes(c.localName)) out.push(...(await inline(c, base)));
    }
    return out;
  };
  const blocks = async (el) => {
    const out = [];
    let open = []; // lists being filled, one per level
    for (const c of el.children) {
      if (c.localName === 'p') {
        const p = kid(c, 'pPr'), id = at(kid(p, 'pStyle'), 'val') ?? '', own = chain(id), level = heading(id);
        const content = await inline(c, level ? [] : own.map((s) => s.r));
        const num = kid(p, 'numPr') ?? own.map((s) => kid(s.p, 'numPr')).find(Boolean);
        const list = at(kid(num, 'numId'), 'val');
        if (list && list !== '0' && !level) {
          const depth = Math.min(Number(at(kid(num, 'ilvl'), 'val') ?? 0), 8);
          const tag = numbered(list, depth) ? 'ol' : 'ul';
          open = open.slice(0, depth + 1);
          if (open[depth] && open[depth].dataset.list !== list) open.length = depth;
          while (open.length <= depth) {
            const l = h(open.length === depth ? tag : 'ul', { 'data-list': list });
            const into = open.at(-1);
            into ? (into.lastElementChild ?? into).append(l) : out.push(l);
            open.push(l);
          }
          open.at(-1).append(h('li', {}, content));
          continue;
        }
        open = [];
        const node = h(level ? `h${level}` : 'p', {}, content);
        const al = at(kid(p, 'jc') ?? own.map((s) => kid(s.p, 'jc')).find(Boolean), 'val');
        if (al === 'center' || al === 'right' || al === 'end') node.classList.add(al === 'center' ? 'mid' : 'end');
        if (!content.length) node.append(h('br', {}));
        out.push(node);
      } else if (c.localName === 'tbl') {
        open = [];
        const rows = [];
        for (const tr of c.children) {
          if (tr.localName !== 'tr') continue;
          const cells = [];
          for (const tc of tr.children) if (tc.localName === 'tc') { const pr = kid(tc, 'tcPr'), merge = kid(pr, 'vMerge'); cells.push(h('td', { colSpan: Number(at(kid(pr, 'gridSpan'), 'val')) || 1 }, merge && at(merge, 'val') !== 'restart' ? [] : await blocks(tc))); }
          rows.push(h('tr', {}, cells));
        }
        out.push(h('div.table', {}, h('table', {}, h('tbody', {}, rows))));
      } else if (c.localName === 'sdt') out.push(...(await blocks(kid(c, 'sdtContent') ?? c)));
    }
    return out;
  };
  return { nodes: await blocks(kid(doc.documentElement, 'body')), free: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}

export async function openDocx(item) {
  const file = await readFile(item);
  const doc = file && (await attempt(() => readDocx(file.bytes)));
  if (!doc) return;
  openWindow({
    state: () => item.path, title: item.name, app: 'viewer', pic: 'word', width: 780, height: 720, onClose: doc.free,
    content: h('div.column', {}, h('div.toolbar', {}, h('span.grow', {}, 'For reading. The layout can differ from Word’s.'), h('a.button', { href: rawUrl(item.path, true), download: item.name }, 'Download')),
      h('div.paper-holder', { tabIndex: 0, 'data-autofocus': '' }, h('article.prose.paper', {}, doc.nodes))),
  });
}
