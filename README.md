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
| `BACKUPS` | `./backups` | Folder on this machine for automatic backups, seen as `/backups` in Settings |
| `PUID`, `PGID` | `1000` | User and group that own `./data`. Run `id` to see yours. |

## Settings

Settings covers your account and devices, look, Dock, display, sound, notifications, lock screen, power,
date formats, startup apps, app permissions, storage, backup and updates. Look for a word in its search
field, or press ⌘K / Ctrl+K anywhere.

- **What it can't do:** it's a web page, so Wi-Fi, Bluetooth, printers, screen resolution and the like stay in
  the settings of the computer you're sitting at.
- **Notifications while the desktop is closed:** turn them on for each device in Settings → Notifications. They
  cover calendar and task reminders, alarms and timers. This needs HTTPS (or the server's own browser), and on
  iPhone and iPad the desktop has to be on the Home Screen. The server must be running and online. Messages go
  through your browser maker's service, encrypted so that it can't read them.
- **Widgets** for the calendar, tasks and server status sit on the desktop. Choose them in Desktop & Dock.
- **Locking** (Control + Alt/Option + L, or after a time you choose) ends the session on the server but leaves
  your windows and terminals open. You need your password to continue.
- **Two-factor sign-in** (Account) also asks for a code from an authenticator app. Unlocking a device you're
  already using needs only the password for a day. Save the recovery codes in case you lose your phone.
- **Reopening windows:** each device remembers its open windows. Text you haven't saved isn't kept.
- **Software Update** fetches new versions with git and restarts the server. With Docker, run `git pull` and
  `docker compose up -d --build` yourself.

## Finding, sharing and undoing

- **Search** (⌘K or Ctrl+K) also finds words inside notes, text files and PDFs, and does sums. Scanned and
  password-protected PDFs have no text to find. Hidden files, text files over 5 MB and PDFs over 60 MB are skipped.
- **Shared links:** right-click a file or folder in Files and choose Share. Anyone with the link can look and
  download, nothing more. You can add a password and an end date. The link follows the file if you move it, and
  stops when you put it in the Trash. See and stop all links in Settings → Privacy & Security. The other person has
  to be able to reach your server: see [Reaching it from other devices](#reaching-it-from-other-devices).
- **Earlier versions:** each time a file is replaced, the old one is kept: up to 50 per file, for 90 days, for files
  up to 100 MB. While you type in Notes, one is kept every ten minutes. Right-click a file and choose Earlier
  versions, or use the clock button in Notes and Text Editor. Changes made outside the desktop aren't recorded.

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

- **Shared links for people outside your network** need an address anyone can open, such as your own domain, or
  `tailscale funnel --bg 8080`. Your sign-in page is then public too, so use a strong password and turn on
  two-factor sign-in first.
- **As an app:** open Settings → Use as an App to give the server its own icon and window. Chrome and Edge
  offer this only over HTTPS or on the server itself.
- **Home network only:** set `BIND=0.0.0.0`, if you trust everyone on that network.

## Your files and backups

Everything is in `./data`:

- `data/files`: your files, as ordinary files and folders
- `data/trash`: deleted items, until you empty the Trash
- `data/versions`: earlier versions of files
- `data/apps`: installed apps
- `data/backups`: automatic backups, unless you choose another folder
- `data/thumbs`: photo previews, safe to delete
- `data/index.db`: the words in your files, for search. Safe to delete while the server is off
- `data/myserver.db`: password hash, two-factor secret, sessions, settings, the Trash index, your calendar, tasks,
  contacts, alarms and bookmarks, shared links, app data and your AI key. Keep copies of it private.

Notes are ordinary Markdown files in `data/files/Notes`.

**Automatic backups** are off until you turn them on in Settings → Backup. They run daily or weekly while the
server is on, and keep the last few. Choose a folder on another drive, since a copy on the same disk is lost with
it. If the drive is missing, the backup is skipped and you get a notification. With Docker, set `BACKUPS` in `.env`
and enter `/backups` as the folder. Only files named `myserver-auto-….tar` are ever deleted.

You can also download a backup there. Each is one `.tar` file with everything except your AI key, shared links,
signed-in devices and their notifications. Two-factor sign-in stays on after restoring. To restore one, stop the server, rename `data` to `data-old`, unpack the file in this
folder with `tar -xf`, and start the server again.

## Forgot your password?

This keeps your files, turns off two-factor sign-in, signs out every device and prints a new setup code. Without Docker, run `npm run -s reset-password`:

```bash
docker compose exec myserver npm run -s reset-password
```

## How it's built

There are no npm packages to install and no build step. The terminal display is a copy of
[xterm.js](https://xtermjs.org) in `public/vendor`. The server is plain Node.js, the browser side is plain JavaScript.

- `server/files.js`: all file access, including the checks that keep it inside `data/files`
- `server/store.js`: SQLite storage
- `server/app.js`: HTTP routes, sign-in and security headers
- `server/twofactor.js`, `server/backup.js`, `server/archive.js`: sign-in codes, backups, zipping and unzipping
- `server/shares.js`, `public/js/share-page.js`: shared links and the page visitors see
- `server/search.js`, `server/pdftext.js`: searching inside files
- `server/push.js`, `public/sw.js`: notifications while the desktop is closed
- `public/js/when.js`: when reminders and alarms are due, used by the browser and the server
- `server/apps.js`, `server/zip.js`: installing and serving third-party apps
- `server/media.js`, `server/ai.js`, `server/terminal.js`: what Photos, Music, Assistant and Terminal need
- `public/js/thirdparty.js`: runs third-party apps and enforces their permissions
- `public/js/wm.js`: windows
- `public/js/reopen.js`: brings windows back after a reload. A window takes part through `state` in `openWindow`
- `public/js/shell.js`: menu bar and Dock
- `public/js/files.js`: file manager and Trash
- `public/js/apps.js`: editor and viewers

To add a built-in app, write a function that calls `openWindow({ title, app, content })`, list it in
`APPS` in `public/js/main.js`, and draw an icon with the same id in `PICTURES` in `public/js/ui.js`.

Run the server tests with `npm test`.
