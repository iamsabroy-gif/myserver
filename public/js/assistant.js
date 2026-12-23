// Chat with Claude, which can look at and change your files. The tools run here
// in the browser, so every write or deletion stops to ask you first.
import { api, filesChanged, formatDate, formatSize } from './api.js';
import { h, icon, iconButton, attempt, confirmBox, dialog, toast } from './ui.js';
import { openWindow, appWindow } from './wm.js';
import { markdown } from './markdown.js';

const MAX_READ = 400_000; // characters

const need = (input, ...keys) => {
  if (!input || typeof input !== 'object') throw new Error('Invalid input');
  for (const k of keys) if (typeof input[k] !== 'string') throw new Error(`“${k}” must be text`);
};
const line = (i) => `${i.dir ? 'folder' : 'file'}\t${i.path}\t${i.dir ? '' : formatSize(i.size)}\t${formatDate(i.mtime)}`;

async function readText(path) {
  const r = await api.raw(path);
  const bytes = await r.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Error('This isn’t a text file'); }
  return { text, mtime: r.headers.get('x-mtime') };
}

const TOOLS = {
  list_folder: {
    label: (i) => `Looked in ${i.path || 'Home'}`,
    async run(i) { need(i, 'path'); return (await api.list(i.path)).map(line).join('\n') || 'This folder is empty.'; },
  },
  search_files: {
    label: (i) => `Searched for “${i.query}”`,
    async run(i) { need(i, 'query'); return (await api.search(i.query)).map(line).join('\n') || 'Nothing found.'; },
  },
  read_file: {
    label: (i) => `Read ${i.path}`,
    async run(i) {
      need(i, 'path');
      const { text } = await readText(i.path);
      return text.length > MAX_READ ? `${text.slice(0, MAX_READ)}\n\n[Cut off here: the file has ${text.length} characters in total. Tell the person you only saw the start, and do not overwrite this file.]` : text || '(empty file)';
    },
  },
  write_file: {
    label: (i) => `Wrote ${i.path}`,
    async run(i) {
      need(i, 'path', 'content');
      const old = await readText(i.path).catch((e) => { if (e.status === 404) return null; throw e; });
      const yes = await dialog((done) => h('form', { method: 'dialog' },
        h('h2', {}, old ? `Replace the contents of “${i.path}”?` : `Create “${i.path}”?`),
        h('p', {}, old ? 'The file will contain exactly this:' : 'The new file will contain:'),
        h('pre.proposal', { tabIndex: 0 }, i.content),
        h('div.actions', {}, h('button', { type: 'button', onclick: () => done(false) }, 'Don’t allow'), h('button.primary', { type: 'button', onclick: () => done(true) }, old ? 'Replace' : 'Create'))));
      if (!yes) return 'The person declined this change. Nothing was written.';
      await api.save(i.path, new Blob([i.content]), old ? { overwrite: true, ifMtime: old.mtime } : {});
      filesChanged();
      return 'Saved.';
    },
  },
  move_to_trash: {
    label: (i) => `Moved ${i.path} to Trash`,
    async run(i) {
      need(i, 'path');
      if (!(await confirmBox({ title: `Move “${i.path}” to the Trash?`, text: 'The assistant wants to do this. You can restore it from the Trash.', buttons: [{ label: 'Move to Trash', value: true, danger: true }] }))) return 'The person declined. Nothing was moved.';
      await api.post('/api/trash', { paths: [i.path] });
      filesChanged();
      return 'Moved to the Trash.';
    },
  },
};

/** Read one streamed reply into {content, stop}, calling onText as words arrive. */
async function reply(messages, signal, onText) {
  const r = await fetch('/api/ai/chat', { method: 'POST', headers: { 'x-myserver': '1' }, body: JSON.stringify({ messages }), signal });
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new Event('signed-out'));
    throw new Error((await r.json().catch(() => ({}))).error ?? 'Something went wrong');
  }
  const content = [];
  const json = [];
  let stop = null, ended = false, buffer = '';
  const handle = (e) => {
    if (e.type === 'content_block_start') {
      content[e.index] = e.content_block;
      json[e.index] = '';
    } else if (e.type === 'content_block_delta') {
      const b = content[e.index], d = e.delta;
      if (d.type === 'text_delta') { b.text += d.text; onText(content); }
      else if (d.type === 'thinking_delta') b.thinking += d.thinking;
      else if (d.type === 'signature_delta') b.signature = d.signature;
      else if (d.type === 'input_json_delta') json[e.index] += d.partial_json;
    } else if (e.type === 'message_delta') {
      stop = e.delta.stop_reason ?? stop;
    } else if (e.type === 'message_stop') ended = true;
    else if (e.type === 'error') throw new Error(e.error?.message ?? 'Claude stopped with an error');
  };
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop();
    for (const p of parts) {
      const data = p.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');
      if (data.trim()) handle(JSON.parse(data));
    }
  }
  if (!ended) throw new Error('The connection to Claude was lost');
  const broken = new Set();
  content.forEach((b, i) => {
    if (b.type !== 'tool_use') return;
    try { b.input = json[i] ? JSON.parse(json[i]) : b.input ?? {}; } catch { b.input = {}; broken.add(b.id); }
  });
  // If another model took over partway, the first one's private notes and
  // unfinished tool calls must not be sent back. Everything else must be, unchanged.
  const cut = content.findLastIndex((b) => b.type === 'fallback');
  return { content: content.filter((b, i) => i >= cut || b.type === 'text' || b.type === 'fallback'), stop, broken };
}

// The chat of the window closed last, so closing one by mistake doesn't lose it.
let kept = null;

export const openAssistant = appWindow('assistant', async () => {
  let win;
  // Only ever added to: Claude rejects a conversation whose earlier turns were edited.
  let { messages, log } = kept ?? { messages: [], log: h('div.chat', { role: 'log' }) };
  kept = null;
  let running = null;
  const input = h('textarea', { rows: 1, placeholder: 'Ask about your files, or anything else', 'aria-label': 'Message', 'data-autofocus': '' });
  const send = h('button.send', { type: 'button', onclick: () => (running ? running.abort() : ask()) });
  const holder = h('div.chat-holder', {}, log);
  const setup = h('div.ai-setup', { hidden: true });
  const body = h('div.column', {}, h('div.toolbar', {}, h('span.grow.wrap', {}, 'Chats and any files it reads are sent to Anthropic.'),
    h('button', { type: 'button', onclick: () => showSetup(true) }, 'API key'), h('button', { type: 'button', onclick: fresh }, 'New chat')), setup, holder, h('div.composer', {}, input, send));

  const paint = () => {
    send.replaceChildren(icon(running ? 'stop' : 'send'));
    send.setAttribute('aria-label', running ? 'Stop' : 'Send');
  };
  const follow = () => { holder.scrollTop = holder.scrollHeight; };
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; };
  const intro = () => log.append(h('p.empty', {}, 'Try “What’s in my Documents folder?” or “Make a packing list note for a weekend trip.”'));

  function fresh() {
    running?.abort();
    messages = [];
    log = h('div.chat', { role: 'log' });
    holder.replaceChildren(log);
    intro();
    input.focus();
  }

  async function ask() {
    const text = input.value.trim();
    if (!text || running) return;
    input.value = '';
    grow();
    log.querySelector('.empty')?.remove();
    log.append(h('div.msg.me', {}, text));
    const chat = messages, out = log;
    const stopper = (running = new AbortController());
    paint();
    follow();
    chat.push({ role: 'user', content: [
      { type: 'text', text: `<context>It is ${new Date().toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}.</context>` },
      { type: 'text', text },
    ] });
    const busy = h('div.msg.busy', { 'aria-label': 'Working' }, h('i'), h('i'), h('i'));
    try {
      for (;;) {
        const bubble = h('div.msg.prose', { hidden: true });
        out.append(bubble, busy);
        follow();
        const near = () => holder.scrollHeight - holder.scrollTop - holder.clientHeight < 80;
        let r;
        try {
          r = await reply(chat, stopper.signal, (content) => {
            const stick = near();
            bubble.hidden = false;
            bubble.replaceChildren(...markdown(content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n\n')));
            if (stick) follow();
          });
        } catch (e) {
          if (bubble.hidden) bubble.remove();
          else bubble.classList.add('cut'); // what you saw stays; Claude won't remember it
          throw e;
        }
        if (bubble.hidden) bubble.remove();
        if (r.content.length) chat.push({ role: 'assistant', content: r.content });
        const calls = r.content.filter((b) => b.type === 'tool_use');
        if (calls.length) {
          // One at a time, so you're never asked two things at once. Every call
          // needs an answer, even if you stopped or the reply was cut short.
          const results = [];
          for (const c of calls) {
            let content, failed = false;
            try {
              if (stopper.signal.aborted) throw new Error('The person pressed Stop.');
              if (r.stop !== 'tool_use' || r.broken.has(c.id)) throw new Error('This call was incomplete, so it wasn’t run.');
              if (!Object.hasOwn(TOOLS, c.name)) throw new Error('No such tool');
              content = await TOOLS[c.name].run(c.input);
              busy.before(h('div.did', {}, /declined/.test(content.slice(0, 40)) ? `Not allowed: ${c.input.path}` : TOOLS[c.name].label(c.input)));
            } catch (e) {
              content = `Error: ${e.message}`;
              failed = true;
              if (!stopper.signal.aborted) busy.before(h('div.did', {}, `Tried ${c.input?.path ?? c.name}: ${e.message}`));
            }
            results.push({ type: 'tool_result', tool_use_id: c.id, content, is_error: failed });
          }
          chat.push({ role: 'user', content: results });
          if (stopper.signal.aborted) break;
        }
        if (r.stop === 'tool_use') continue;
        if (r.stop === 'refusal') out.append(h('div.did', {}, 'Claude declined to answer this.'));
        if (r.stop === 'max_tokens') out.append(h('div.did', {}, 'The answer reached its length limit. Say “continue” for the rest.'));
        break;
      }
    } catch (e) {
      if (!stopper.signal.aborted) out.append(h('div.did.error', {}, e.message));
    } finally {
      busy.remove();
      if (running === stopper) running = null;
      paint();
      follow();
    }
  }

  async function showSetup(force) {
    const s = await attempt(() => api.get('/api/ai'));
    if (!s) return;
    if (s.ready && !force) return;
    if (s.fromEnv) return toast('The API key comes from the server’s ANTHROPIC_API_KEY setting');
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: s.ready ? 'New key, or leave empty to remove it' : 'sk-ant-…', 'aria-label': 'Anthropic API key' });
    setup.replaceChildren(h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!(await attempt(() => api.put('/api/ai/key', { key: key.value })))) return;
        setup.hidden = true;
        toast(key.value.trim() ? 'API key saved' : 'API key removed');
        input.focus();
      },
    }, h('h2', {}, 'Connect Claude'), h('p', {}, 'The assistant uses your own Anthropic API key, and Anthropic bills you for what you use. Create a key at ',
      h('a', { href: 'https://platform.claude.com/settings/keys', target: '_blank', rel: 'noopener noreferrer' }, 'platform.claude.com'), '. It is stored on this server.'),
    h('div.pair', {}, key, h('button.primary', {}, 'Save')), s.ready && h('button', { type: 'button', onclick: () => { setup.hidden = true; } }, 'Cancel')));
    setup.hidden = false;
    key.focus();
  }

  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
  });
  if (!log.children.length) intro();
  paint();
  win = openWindow({ title: 'Assistant', app: 'assistant', width: 620, height: 640, content: body, onClose: () => { running?.abort(); if (messages.length) kept = { messages, log }; } });
  follow();
  showSetup(false);
});
