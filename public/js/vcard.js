// Reads and writes .vcf files, the form in which phones and mail programs
// export contacts.
const plain = (v) => v.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c)).trim();
const parts = (v) => v.split(/(?<!\\);/).map(plain);
const quoted = (v) => new TextDecoder().decode(Uint8Array.from(v.replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))), (c) => c.charCodeAt(0) & 255));

export function readVcards(text) {
  // Long lines are folded: the rest starts with a space, or follows a "=".
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = [];
  let c = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:[\w-]+\.)?([\w-]+)((?:;[^:"]*(?:"[^"]*"[^:"]*)*)?):(.*)$/.exec(lines[i]);
    if (!m) continue;
    const [, key, options] = m;
    let value = m[3];
    if (/quoted-printable/i.test(options)) {
      while (value.endsWith('=') && i + 1 < lines.length) value = value.slice(0, -1) + lines[++i];
      value = quoted(value);
    }
    const k = key.toUpperCase();
    if (k === 'BEGIN') c = { name: '', company: '', phones: [], emails: [], address: '', birthday: '', notes: '' };
    if (!c) continue;
    if (k === 'FN') c.name = plain(value);
    else if (k === 'N' && !c.name) { const [last, first, middle] = parts(value); c.name = [first, middle, last].filter(Boolean).join(' '); }
    else if (k === 'ORG') c.company = parts(value).filter(Boolean).join(', ');
    else if (k === 'TEL') c.phones.push(plain(value).replace(/^tel:/i, ''));
    else if (k === 'EMAIL') c.emails.push(plain(value));
    else if (k === 'ADR' && !c.address) { const [box, extra, street, town, state, code, country] = parts(value); c.address = [street, extra, box, [code, town].filter(Boolean).join(' '), state, country].filter(Boolean).join('\n'); }
    else if (k === 'NOTE') c.notes = plain(value);
    // 1604 is how Apple writes a birthday without a year.
    else if (k === 'BDAY') { const d = /^(\d{4}|--)-?(\d\d)-?(\d\d)/.exec(value); if (d) c.birthday = `${d[1] === '--' ? '1604' : d[1]}-${d[2]}-${d[3]}`; }
    else if (k === 'END') {
      c.name ||= c.company || c.emails[0] || c.phones[0] || '';
      if (c.name) out.push(c);
      c = null;
    }
  }
  return out;
}

const safe = (v) => v.replace(/[\\,;]/g, '\\$&').replace(/\r?\n/g, '\\n');
/** Lines may be at most 75 bytes long. */
const fold = (line) => {
  const out = [''];
  let size = 0;
  for (const c of line) {
    const n = new TextEncoder().encode(c).length;
    if (size + n > 74) { out.push(' '); size = 1; }
    out[out.length - 1] += c;
    size += n;
  }
  return out.join('\r\n');
};
export const writeVcards = (list) => list.map((c) => {
  const words = c.name.split(' ');
  return ['BEGIN:VCARD', 'VERSION:3.0', `N:${safe(words.length > 1 ? words.at(-1) : '')};${safe(words.length > 1 ? words.slice(0, -1).join(' ') : c.name)};;;`, `FN:${safe(c.name)}`,
    c.company && `ORG:${safe(c.company)}`, ...c.phones.map((p) => `TEL:${safe(p)}`), ...c.emails.map((e) => `EMAIL:${safe(e)}`),
    c.address && `ADR:;;${safe(c.address)};;;;`, c.birthday && `BDAY:${c.birthday}`, c.notes && `NOTE:${safe(c.notes)}`, 'END:VCARD'].filter(Boolean).map(fold).join('\r\n');
}).join('\r\n') + '\r\n';
