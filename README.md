# myserver

A personal desktop in the browser, running on your own server. It's built for one person.

It comes with Files, Notes, Photos, Music, Calendar, Tasks, Bookmarks, a text editor, viewers
for images, video, audio and PDFs, an AI assistant and a terminal. You can install more apps
from the App Store window, or [write your own](docs/APPS.md).

## Start it

You need Docker.

```bash
docker compose up -d --build
```

```bash
docker compose logs
```

The log shows a one-time **setup code**. Open <http://localhost:8080>, enter the
code and choose a password.

Without Docker, use Node.js 22.13 or newer and run `npm start`. There is nothing to install first.

## Settings for Docker

Put any of these in a file called `.env` next to `docker-compose.yml`:

| Name | Default | What it does |
| --- | --- | --- |
| `BIND` | `127.0.0.1` | Address to listen on. The default allows only this machine. |
| `PORT` | `8080` | Port to listen on |
| `PUID`, `PGID` | `1000` | User and group that own `./data`. Run `id` to see yours. |

## Settings

Settings covers your account and devices, look, Dock, display, sound, notifications, lock screen, power,
date formats, startup apps, app permissions, storage, backup and updates. Look for a word in its search
field, or press ⌘K / Ctrl+K anywhere.

- **What it can't do:** it's a web page, so Wi-Fi, Bluetooth, printers, screen resolution and the like stay in
  the settings of the computer you're sitting at.
- **Reminders** for calendar events and tasks arrive only while the desktop is open in a browser tab.
- **Locking** (Control + Alt/Option + L, or after a time you choose) ends the session on the server but leaves
  your windows and terminals open. You need your password to continue.
- **Software Update** fetches new versions with git and restarts the server. With Docker, run `git pull` and
  `docker compose up -d --build` yourself.

## Assistant

It uses Claude through your own Anthropic API key, which Anthropic bills by use. Open Assistant and
paste a key, or start the server with `ANTHROPIC_API_KEY` set. What you type, and the files it
reads to answer you, are sent to Anthropic. It asks before it creates, changes or deletes anything.
The model it uses needs an Anthropic organization with 30-day data retention.

## Terminal

Off by default, because it gives anyone who is signed in the full power of the account running the
server, far beyond `data/files`. If only you can reach the server, turn it on with:

```bash
TERMINAL=1 npm start
```

It needs Python 3 on the server, so it doesn't work in the Docker image.

## Installing apps

Open App Store. An app package is a zip file or a GitHub project made for this server. It runs in a
sandbox: it can't see your files, your session or the internet unless it asks for that and you
agree when installing it.

Other self-hosted services, such as Jellyfin or Home Assistant, can't be installed from here, since
that would mean giving this server control of Docker. Install them as they describe, then add their
address in App Store to get an icon.

## Reaching it from other devices

Plain HTTP sends your password and files unencrypted, so don't open the port to the internet.

- **Private network (simplest):** install [Tailscale](https://tailscale.com) on the server
  and your devices, then run `tailscale serve --bg 8080` on the server.
- **Your own domain:** put a reverse proxy with HTTPS in front. With [Caddy](https://caddyserver.com)
  the whole config is:

  ```
  desk.example.com {
      reverse_proxy 127.0.0.1:8080
  }
  ```

- **Home network only:** set `BIND=0.0.0.0`, if you trust everyone on that network.

## Your files and backups

Everything is in `./data`:

- `data/files`: your files, as ordinary files and folders
- `data/trash`: deleted items, until you empty the Trash
- `data/apps`: installed apps
- `data/thumbs`: photo previews, safe to delete
- `data/myserver.db`: password hash, sessions, settings, the Trash index, your calendar, tasks and
  bookmarks, app data and your AI key. Keep copies of it private.

Notes are ordinary Markdown files in `data/files/Notes`.

To back up, open Settings → Backup and download one `.tar` file with everything except your AI key and
signed-in devices. To restore it, stop the server, rename `data` to `data-old`, unpack the file in this
folder with `tar -xf`, and start the server again. There are no automatic backups.

## Forgot your password?

This keeps your files, signs out every device and prints a new setup code:

```bash
docker compose exec myserver npm run -s reset-password
```

## How it's built

There are no npm packages to install and no build step. The terminal display is a copy of
[xterm.js](https://xtermjs.org) in `public/vendor`. The server is plain Node.js, the browser side is plain JavaScript.

- `server/files.js`: all file access, including the checks that keep it inside `data/files`
- `server/store.js`: SQLite storage
- `server/app.js`: HTTP routes, sign-in and security headers
- `server/apps.js`, `server/zip.js`: installing and serving third-party apps
- `server/media.js`, `server/ai.js`, `server/terminal.js`: what Photos, Music, Assistant and Terminal need
- `public/js/thirdparty.js`: runs third-party apps and enforces their permissions
- `public/js/wm.js`: windows
- `public/js/shell.js`: menu bar and Dock
- `public/js/files.js`: file manager and Trash
- `public/js/apps.js`: editor and viewers

To add a built-in app, write a function that calls `openWindow({ title, app, content })`, list it in
`APPS` in `public/js/main.js`, and draw an icon with the same id in `PICTURES` in `public/js/ui.js`.

Run the server tests with `npm test`.
