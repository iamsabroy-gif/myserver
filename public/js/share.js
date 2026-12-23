// Making a link to a file or folder, and listing the links there are.
import { api, formatDate } from './api.js';
import { h, attempt, dialog, toast } from './ui.js';

const LENGTHS = [[1, '1 day'], [7, '7 days'], [30, '30 days'], [0, 'Until I stop it']];
const address = (s) => `${location.origin}/s/${s.token}`;
const onlyHere = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

export async function copyText(text, input) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Browsers only offer the clipboard over HTTPS.
    input?.select();
    if (!input || !document.execCommand('copy')) return toast('Your browser didn’t allow copying. Select the text and copy it yourself.', { error: true });
  }
  toast('Copied');
}
export const describe = (s) => [s.missing && 'the file is gone or in the Trash', s.expires ? `ends ${formatDate(s.expires)}` : 'no end date', s.password && 'password', !s.opened ? 'not opened yet' : s.opened === 1 ? 'opened once' : `opened ${s.opened} times`].filter(Boolean).join(', ');

export const shareFile = (item) => dialog((done) => {
  const box = h('div.sharing', {});
  const links = h('div', {});
  const draw = async () => {
    const mine = ((await attempt(() => api.get('/api/shares'))) ?? []).filter((s) => s.path === item.path);
    links.replaceChildren(...mine.map((s) => {
      const url = h('input', { readOnly: true, value: address(s), 'aria-label': 'Link', onfocus: () => url.select() });
      return h('div.share-link', {}, h('div.pair', {}, url, h('button.primary', { type: 'button', onclick: () => copyText(url.value, url) }, 'Copy'),
        h('button.danger', { type: 'button', onclick: async () => { await attempt(() => api.post('/api/shares/remove', { token: s.token })); draw(); } }, 'Stop')), h('small', {}, describe(s)));
    }));
  };
  const length = h('select', {}, LENGTHS.map(([v, l]) => h('option', { value: v, selected: v === 7 }, l)));
  const password = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, maxLength: 200, placeholder: 'None' });
  const field = (label, el) => h('label.field', {}, h('span', {}, label), el);
  draw();
  box.append(h('h2', {}, `Share “${item.name}”`),
    h('p', {}, `Anyone with the link can look at and download ${item.dir ? 'everything in this folder, including what you add later' : 'this file'}. They can’t change it or see anything else.`),
    links, h('form.form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (await attempt(() => api.post('/api/shares', { path: item.path, days: Number(length.value), password: password.value }))) { password.value = ''; draw(); }
      },
    }, h('div.pair', {}, field('Works for', length), field('Password', password)),
    h('p.note', {}, onlyHere() ? 'You’re on the server’s own address, which only works on this computer. Open the desktop at the address other people can reach, then copy the link there.'
      : `The other person must be able to reach ${location.host}. An address on your home network or Tailscale only works for people who are on it too.`),
    h('div.actions', {}, h('button', { type: 'button', onclick: () => done() }, 'Done'), h('button.primary', {}, 'Create link'))));
  return box;
});
