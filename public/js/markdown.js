// Markdown → page elements. Text is only ever added as text, never as HTML, so
// nothing written in a note or by the assistant can run or load anything.
import { h } from './ui.js';

const INLINE = /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)\*(?!\*)|(?<!\w)_(?!\s)(.+?)_(?!\w)|~~(.+?)~~|!?\[([^\]]*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)?)\)|(https?:\/\/[^\s<>]*[^\s<>.,:;!?)'"])/;

const link = (href, kids) => (/^(https?:|mailto:)/i.test(href) ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, kids) : h('span', {}, kids));

function inline(text) {
  const out = [];
  while (text) {
    const m = INLINE.exec(text);
    if (!m) { out.push(text); break; }
    if (m.index) out.push(text.slice(0, m.index));
    if (m[1]) out.push(h('code', {}, m[2]));
    else if (m[3] ?? m[4]) out.push(h('strong', {}, inline(m[3] ?? m[4])));
    else if (m[5] ?? m[6]) out.push(h('em', {}, inline(m[5] ?? m[6])));
    else if (m[7]) out.push(h('s', {}, inline(m[7])));
    else if (m[9]) out.push(link(m[9], m[8] || m[9]));
    else out.push(link(m[10], m[10]));
    text = text.slice(m.index + m[0].length);
  }
  return out;
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** onCheck(line) makes checkboxes work; line is the line's index in text. */
export function markdown(text, { onCheck } = {}) {
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  const list = (indent) => {
    const first = LIST.exec(lines[i]);
    const el = h(/\d/.test(first[2]) ? 'ol' : 'ul', {});
    if (/\d/.test(first[2])) el.start = parseInt(first[2], 10);
    for (; i < lines.length; ) {
      const m = LIST.exec(lines[i]);
      if (!m || m[1].length < indent) break;
      if (m[1].length > indent + 1 && el.lastChild) { el.lastChild.append(list(m[1].length)); continue; }
      const line = i++;
      const box = m[3] !== undefined && h('input', { type: 'checkbox', checked: m[3] !== ' ', disabled: !onCheck, 'aria-label': m[4], onchange: () => onCheck(line) });
      el.append(h('li', { className: box ? 'check' : '' }, box, inline(m[4])));
    }
    return el;
  };
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if (!l.trim()) i++;
    else if ((m = /^\s*(```+|~~~+)/.exec(l))) {
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) code.push(lines[i]);
      i++;
      out.push(h('pre', {}, h('code', {}, code.join('\n'))));
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(l))) {
      i++;
      out.push(h(`h${m[1].length}`, {}, inline(m[2])));
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      i++;
      out.push(h('hr'));
    } else if (/^\s*>/.test(l)) {
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(h('blockquote', {}, markdown(q.join('\n'))));
    } else if ((m = LIST.exec(l))) out.push(list(m[1].length));
    else if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(l);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      out.push(h('div.table', {}, h('table', {}, h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, inline(c))))),
        h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, inline(c)))))))));
    } else {
      const p = [];
      do p.push(lines[i++]); while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[i]) && !LIST.test(lines[i]));
      out.push(h('p', {}, p.flatMap((t, n) => (n ? [h('br'), ...inline(t)] : inline(t)))));
    }
  }
  return out;
}
