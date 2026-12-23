// Sizes and kinds of files, also used by the page for shared links.
export function formatSize(n) {
  if (n < 1000) return `${n} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

export const KINDS = {
  image: 'png jpg jpeg gif webp avif bmp ico svg heic heif',
  video: 'mp4 m4v webm mov ogv',
  audio: 'mp3 m4a wav ogg opus flac aac weba',
  pdf: 'pdf',
  text: 'txt md markdown log json jsonl xml yaml yml toml ini conf cfg env html htm css scss js mjs cjs ts jsx tsx py rb php go rs java kt c h cpp hpp cs swift sh bash zsh fish ps1 bat sql lua pl r tex srt vtt dockerfile makefile gitignore',
  sheet: 'xlsx csv tsv',
  word: 'docx',
  archive: 'zip tar gz tgz bz2 xz 7z rar',
};
const byExt = new Map(Object.entries(KINDS).flatMap(([k, v]) => v.split(' ').map((e) => [e, k])));
export const kindOf = (item) => (item.dir ? 'folder' : byExt.get(item.name.split('.').at(-1).toLowerCase()) ?? 'other');
