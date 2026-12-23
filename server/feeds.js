// Fetches a news feed for the News app. Browsers may not read other sites themselves.
import { HttpError } from './files.js';

const MAX = 5e6;

export async function fetchFeed(address) {
  let url;
  try { url = new URL(String(address)); } catch { throw new HttpError(400, 'That isn’t a web address'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new HttpError(400, 'That isn’t a web address');
  if (url.username || url.password) throw new HttpError(400, 'Addresses with a password in them aren’t supported');
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'myserver-news/1.0', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.5' } });
    if (!r.ok) throw new HttpError(502, `That site answered with error ${r.status}`);
    const chunks = [];
    let size = 0;
    for await (const c of r.body ?? []) {
      if ((size += c.length) > MAX) throw new HttpError(502, 'That feed is too big');
      chunks.push(c);
    }
    const body = Buffer.concat(chunks);
    const charset = /charset=["']?([\w-]+)/i.exec(r.headers.get('content-type') ?? '')?.[1] ?? /^[^>]*encoding=["']([\w-]+)["']/i.exec(body.toString('latin1', 0, 200))?.[1] ?? 'utf-8';
    let text;
    try { text = new TextDecoder(charset).decode(body); } catch { text = new TextDecoder().decode(body); }
    return { text, url: r.url };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, e.name === 'TimeoutError' ? 'That site took too long to answer' : 'That site couldn’t be reached');
  }
}
