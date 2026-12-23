// What Settings shows about the machine and does to it: status, battery,
// storage, updates, and keeping a Mac awake.
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { HttpError } from './files.js';

const exec = promisify(execFile);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json')));
const inDocker = existsSync('/.dockerenv');
const mac = process.platform === 'darwin';

const git = async (...args) => (await exec('git', args, {
  cwd: ROOT, timeout: 60_000,
  // Never stop to ask for a password: nobody would see the question.
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes' },
})).stdout.trim();

const KINDS = {
  photos: 'png jpg jpeg gif webp avif bmp heic heif svg', videos: 'mp4 m4v webm mov ogv mkv avi',
  music: 'mp3 m4a wav ogg opus flac aac', documents: 'pdf txt md doc docx xls xlsx ppt pptx csv pages numbers key odt rtf',
};
const kindOf = {};
for (const [kind, exts] of Object.entries(KINDS)) for (const e of exts.split(' ')) kindOf[`.${e}`] = kind;

async function walk(dir, each) {
  const queue = [dir];
  while (queue.length) {
    const d = queue.pop();
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) queue.push(abs);
      else if (e.isFile()) {
        const s = await fs.stat(abs).catch(() => null);
        if (s) each(abs, s.size);
      }
    }
  }
}

/** Text of `pmset -g batt` → {percent, charging}, or null on a Mac without a battery. */
export function parsePmset(text) {
  const m = /(\d+)%;\s*([^;]+);/.exec(text);
  return m && { percent: Number(m[1]), charging: !/^discharging/.test(m[2]) };
}

async function battery() {
  if (mac) return parsePmset((await exec('pmset', ['-g', 'batt'], { timeout: 3000 }).catch(() => ({ stdout: '' }))).stdout);
  const base = '/sys/class/power_supply';
  for (const n of await fs.readdir(base).catch(() => [])) {
    const read = (f) => fs.readFile(path.join(base, n, f), 'utf8').then((s) => s.trim(), () => '');
    if ((await read('type')) === 'Battery' && (await read('capacity')) && (await read('scope')) !== 'Device') {
      return { percent: Number(await read('capacity')), charging: (await read('status')) !== 'Discharging' };
    }
  }
  return null;
}

async function memory() {
  const total = os.totalmem();
  if (!mac) return { total, used: total - process.availableMemory() };
  // What a Mac calls "free" leaves out memory it would hand back when asked.
  const { stdout } = await exec('memory_pressure', ['-Q'], { timeout: 3000 }).catch(() => ({ stdout: '' }));
  const free = /free percentage:\s*(\d+)%/.exec(stdout);
  return { total, used: free ? total * (1 - free[1] / 100) : total - os.freemem() };
}

export function openSystem(dataDir, files, store, uploads) {
  let awake = null;
  let lastCpu = null;
  let commit;

  const ticks = () => os.cpus().reduce((n, { times: t }) => ({ idle: n.idle + t.idle, all: n.all + t.user + t.nice + t.sys + t.idle + t.irq }), { idle: 0, all: 0 });
  async function cpu() {
    if (!lastCpu) {
      lastCpu = ticks();
      await new Promise((r) => setTimeout(r, 200));
    }
    const now = ticks(), before = lastCpu;
    if (now.all - before.all > 100) lastCpu = now;
    return now.all > before.all ? 1 - (now.idle - before.idle) / (now.all - before.all) : 0;
  }

  async function emptyOldTrash() {
    const days = store.settings().trashDays;
    if (![7, 30, 90].includes(days)) return;
    for (const t of store.listTrash()) if (t.deleted < Date.now() - days * 864e5) await files.deleteForever(t.id);
  }

  const tidy = async () => {
    await emptyOldTrash().catch((e) => console.error('Emptying old Trash failed:', e.message));
    await uploads?.tidy().catch((e) => console.error('Clearing old uploads failed:', e.message));
    await files.tidyVersions().catch((e) => console.error('Clearing old versions failed:', e.message));
  };

  const system = {
    async info(address) {
      commit ??= await git('rev-parse', '--short', 'HEAD').catch(() => '');
      return {
        version, commit, node: process.version, docker: inDocker,
        host: os.hostname(), os: mac ? 'macOS' : os.type(), release: os.release(), arch: os.arch(),
        cpu: os.cpus()[0]?.model.trim() ?? '', cores: os.cpus().length,
        load: await cpu(), memory: await memory(), disk: await files.disk(),
        uptime: process.uptime(), machineUptime: os.uptime(), battery: await battery(),
        address: address?.address, port: address?.port,
        addresses: Object.values(os.networkInterfaces()).flat().filter((a) => !a.internal && a.family === 'IPv4').map((a) => a.address),
        canStayAwake: mac,
      };
    },

    async usage() {
      const out = { photos: 0, videos: 0, music: 0, documents: 0, other: 0, trash: 0, versions: 0, apps: 0, previews: 0 };
      const largest = [];
      await walk(files.root, (abs, size) => {
        out[kindOf[path.extname(abs).toLowerCase()] ?? 'other'] += size;
        if (largest.length < 8 || size > largest.at(-1).size) {
          largest.push({ path: path.relative(files.root, abs).split(path.sep).join('/'), size });
          largest.sort((a, b) => b.size - a.size).splice(8);
        }
      });
      for (const [key, dir] of [['trash', 'trash'], ['versions', 'versions'], ['apps', 'apps'], ['previews', 'thumbs']]) await walk(path.join(dataDir, dir), (_, size) => { out[key] += size; });
      return { kinds: out, largest, disk: await files.disk() };
    },
    async clearPreviews() {
      const dir = path.join(dataDir, 'thumbs');
      for (const f of await fs.readdir(dir)) await fs.rm(path.join(dir, f), { force: true });
    },

    /** Look for newer versions in the place this copy was downloaded from. */
    async checkUpdate() {
      const top = await git('rev-parse', '--show-toplevel').catch(() => null);
      if (inDocker || !top || (await fs.realpath(top)) !== (await fs.realpath(ROOT))) return { possible: false, docker: inDocker };
      if (!(await git('rev-parse', '--abbrev-ref', '@{upstream}').catch(() => ''))) return { possible: false };
      try {
        await git('fetch', '--quiet');
      } catch {
        throw new HttpError(502, 'Couldn’t check for updates. The server may be offline, or not signed in to GitHub.');
      }
      const log = await git('log', '--format=%s', '-n', '30', 'HEAD..@{upstream}');
      return { possible: true, changes: log ? log.split('\n') : [] };
    },
    async update() {
      if (inDocker) throw new HttpError(400, 'In Docker, update by rebuilding the image');
      try {
        // Fast-forward only: this can't merge over, or throw away, changes you made yourself.
        await git('merge', '--ff-only', '@{upstream}');
      } catch {
        throw new HttpError(409, 'The update clashes with changes made to the server’s own files. Update it with git in a terminal.');
      }
      commit = undefined;
    },

    /** Put settings that act on the machine into effect. */
    apply() {
      const want = mac && store.settings().serverAwake === true;
      if (want && !awake) {
        // -w: stops by itself if the server is killed.
        const p = awake = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
        p.on('error', () => { if (awake === p) awake = null; });
        p.on('exit', () => { if (awake === p) awake = null; });
      } else if (!want && awake) {
        awake.kill();
        awake = null;
      }
      tidy();
    },
    close() {
      clearInterval(timer);
      awake?.kill();
    },
  };
  const timer = setInterval(system.apply, 3600_000);
  timer.unref();
  system.apply();
  return system;
}
