// Subtitles for videos, from .srt and .vtt files.
import { api, dirname } from './api.js';
import { h, menu, attempt, toast } from './ui.js';
import { chooseFile } from './thirdparty.js';

const seconds = (t) => t.replace(',', '.').split(':').reduce((n, p) => n * 60 + Number(p), 0);
/** [{from, to, text}] in the order they appear */
export function readCues(text) {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n?|\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/.exec(lines[i]);
    if (!m) continue;
    const say = [];
    while (++i < lines.length && lines[i].trim()) say.push(lines[i]);
    const cue = { from: seconds(m[1]), to: seconds(m[2]), text: say.join('\n').replace(/<(?!\/?[ibu]>)[^>]*>|\{\\[^}]*\}/gi, '').trim() };
    if (cue.text && cue.to > cue.from) out.push(cue);
  }
  return out;
}
const stem = (n) => n.replace(/\.[^.]+$/, '').toLowerCase();

/** A button for the bar under a video. It turns on a file with the same name as the video by itself. */
export function subtitles(video, item) {
  let track = null, cues = [], on = null, shift = 0;
  const show = () => {
    track ??= video.addTextTrack('subtitles', 'Subtitles');
    track.mode = 'showing'; // cues can only be reached while it's on
    for (const c of [...(track.cues ?? [])]) track.removeCue(c);
    for (const c of on ? cues : []) if (c.to + shift > 0) track.addCue(new VTTCue(Math.max(0, c.from + shift), c.to + shift, c.text));
    track.mode = on ? 'showing' : 'hidden';
    button.setAttribute('aria-pressed', !!on);
  };
  const use = (path) => attempt(async () => {
    const bytes = await (await api.raw(path)).arrayBuffer();
    let text = new TextDecoder().decode(bytes);
    if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(bytes);
    const found = readCues(text);
    if (!found.length) throw new Error('There are no subtitles in that file');
    cues = found; on = path; shift = 0;
    show();
  });
  const near = api.list(dirname(item.path)).then((all) => all.filter((f) => !f.dir && /\.(srt|vtt)$/i.test(f.name) && (stem(f.name) === stem(item.name) || stem(f.name).startsWith(`${stem(item.name)}.`)))).catch(() => []);
  near.then((all) => all[0] && use(all[0].path));
  const move = (by) => { shift = Math.round((shift + by) * 10) / 10; show(); toast(shift ? `Subtitles ${Math.abs(shift)} s ${shift > 0 ? 'later' : 'earlier'}` : 'Subtitles as in the file'); };
  const button = h('button', { type: 'button', 'aria-haspopup': 'menu', onclick: async () => {
    const all = await near, r = button.getBoundingClientRect(), names = new Set(all.map((f) => f.path));
    menu(r.left, r.top - 60 - 30 * (all.length + 3), [
      { label: `${on ? '' : '✓ '}Off`, run: () => { on = null; show(); } },
      ...[...all, ...(on && !names.has(on) ? [{ path: on, name: on.split('/').at(-1) }] : [])].map((f) => ({ label: `${on === f.path ? '✓ ' : ''}${f.name}`, run: () => use(f.path) })), null,
      { label: 'Choose a file…', run: async () => { const p = await chooseFile('the subtitles', (i) => /\.(srt|vtt)$/i.test(i.name)); if (p) use(p); } },
      { label: 'Show half a second later', disabled: !on, run: () => move(0.5) }, { label: 'Show half a second earlier', disabled: !on, run: () => move(-0.5) },
    ], button);
  } }, 'Subtitles');
  return button;
}
