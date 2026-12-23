# myserver

A personal desktop in the browser, running on your own server. It's built for one person.

It comes with Files, Notes, Photos, Music, Calendar, Tasks, Contacts, Browser, Bookmarks, Clock, Calculator, News, Habits,
Recipes, Budget, Voice Recorder, a spreadsheet, a text editor, viewers for images, video, audio, PDFs and Word files,
an AI assistant and a terminal. You can install more apps from the App Store window, or
[write your own](docs/APPS.md).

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
- **Widgets** sit on the desktop: calendar, tasks and server status at first, and also a clock, habits, budget, news
  and a photo of the day. Choose them in Desktop & Dock.
- **Locking** (Control + Alt/Option + L, or after a time you choose) ends the session on the server but leaves
  your windows and terminals open. You need your password to continue.
- **Two-factor sign-in** (Account) also asks for a code from an authenticator app. Unlocking a device you're
  already using needs only the password for a day. Save the recovery codes in case you lose your phone.
- **Reopening windows:** each device remembers its open windows. Text you haven't saved isn't kept.
- **Software Update** fetches new versions with git and restarts the server. With Docker, run `git pull` and
  `docker compose up -d --build` yourself.

## Several windows

Every app can be open more than once, except Settings, App Store and Trash.

- **Open another window:** Control + Alt/Option + N, File → New Window, or right-click the app in the Dock. In Files, right-click
  a folder and choose Open in new window.
- **Go to another window:** Control + ` goes to the next one, with Shift to the one before. Clicking an app in the Dock
  again goes round its windows, and right-clicking lists them.
- **See them all:** Control + Alt/Option + ↑, or the windows button in the menu bar.

Change the shortcuts in Settings → Keyboard & Mouse. They don't work while you're typing inside a PDF, the terminal or an
installed app, because those keep the keyboard to themselves.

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

## Documents and media

- **PDFs:** Sign and mark up draws, highlights, writes and signs on a PDF. Saving replaces the file and keeps the one
  before as an earlier version. A signature here is a drawing, not a digital certificate. PDFs with a password can't be changed.
- **Spreadsheets:** opens and saves .xlsx, .csv and .tsv. Charts, images, macros and pivot tables in a file from Excel
  aren't shown, and are lost if you save over it. Word files can be read, not changed.
- **Places in Photos** shows where photos were taken. The map is part of the server and has countries only. The
  Street map button opens openstreetmap.org, which then sees that place.
- **Subtitles:** a .srt or .vtt file with the same name next to a video is used by itself.
- **Voice Recorder** needs HTTPS or the server's own browser, as browsers don't allow the microphone otherwise.
- **News** and recipes from web pages are fetched by your server, so those sites see its address.

## Assistant

It uses Claude through your own Anthropic API key, which Anthropic bills by use. Open Assistant and
paste a key, or start the server with `ANTHROPIC_API_KEY` set. What you type, and the files it
reads to answer you, are sent to Anthropic. It asks before it creates, changes or deletes anything.
The model it uses needs an Anthropic organization with 30-day data retention.

## Browser

A real Chrome that runs on the server. Its picture comes to the window on your desktop, and your clicks and typing
go back. So websites see your server, not the device you're using, and your tabs and sign-ins are the same everywhere.

You don't need Chrome on your computer. The first time you open Browser, click **Install**: the server downloads its own
copy from Google (Chrome for Testing, about 200 MB, 400 MB unpacked) into `data/browser`, and looks for a new version once
a day. To remove it with everything in it, stop the server and delete that folder. On a Linux server without a desktop,
Chrome may need a few system libraries, or Ubuntu may block its sandbox. Docker has all of that sorted out.

With Docker, Chrome runs in a container of its own that can't see your files:

```bash
docker compose --profile browser up -d --build
```

- There are tabs, history, bookmarks, downloads (in Files → Downloads), uploads from Files, zoom and private data to clear.
- ⌘T, ⌘W and ⌘N belong to the browser your desktop is in. Use ⌃T, ⌃W and ⌃N on a Mac, or Alt+T, Alt+W and Alt+N elsewhere.
  ⌘L, ⌘R, ⌘F, ⌘D and ⌘1–9 mostly work as usual.
- Sound and video play as they do in a normal browser. Video is smoothest when you open your desktop as
  `http://localhost:8080` or over https. Over plain http from another device you still get the sound, with fewer pictures
  a second. Click the speaker on a tab to mute it.
- Netflix and other services with copy protection don't play. Choose ⋮ → "Open on this device" for those.
- **Signing in**: most sites work as usual, also "Continue with…" windows, codes and QR codes. Passkeys and security keys
  don't, so choose a password or a code instead. If a site refuses (Google often does), choose ⋮ → "Sign in on the
  server's screen…". The page opens in a normal Chrome window on the computer the server runs on. Sign in there, click
  "I'm done", and you're signed in here too. That needs a server with a screen, such as a Mac. It isn't there with Docker.
- Some sites ask more often whether you're a robot, mostly when the server is at a hosting company.
- **Anyone who can sign in to your server can use the sites you're signed in to here.** Better not use it for your bank.
- Chrome closes 10 minutes after the last window is gone, and your tabs come back when you open it again. It needs
  about 1 GB of memory, so a VPS should have 4 GB.
- History and open tabs are in `data/browser-history.json` and `data/browser-tabs.json`. Backups don't include them or the profile.

Settings, as environment variables: `BROWSER=0` turns it off, `CHROME_PATH` uses a Chrome you installed yourself instead. If Chrome's sandbox can't
start on your server, fix that rather than setting `BROWSER_SANDBOX=off`: without it, a bad web page that breaks out of
Chrome can reach everything the server can.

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
- `data/uploads`: uploads that were interrupted, so they can continue
- `data/index.db`: the words in your files, for search. Safe to delete while the server is off
- `data/myserver.db`: password hash, two-factor secret, sessions, settings, the Trash index, your calendar, tasks,
  contacts, alarms, bookmarks, news sites, habits, recipes, budget, saved signature and tags, shared links, app data and your AI key. Keep copies of it private.

Notes are ordinary Markdown files in `data/files/Notes`.

**Automatic backups** are off until you turn them on in Settings → Backup. They run daily or weekly while the
server is on, and keep the last few. Choose a folder on another drive, since a copy on the same disk is lost with
it. If the drive is missing, the backup is skipped and you get a notification. With Docker, set `BACKUPS` in `.env`
and enter `/backups` as the folder. Only files named `myserver-auto-….tar` are ever deleted.

You can also download a backup there. Each is one `.tar` file with everything except your AI key, shared links,
unfinished uploads, signed-in devices and their notifications. Two-factor sign-in stays on after restoring. To restore one, stop the server, rename `data` to `data-old`, unpack the file in this
folder with `tar -xf`, and start the server again.

## Forgot your password?

This keeps your files, turns off two-factor sign-in, signs out every device and prints a new setup code. Without Docker, run `npm run -s reset-password`:

```bash
docker compose exec myserver npm run -s reset-password
```

## How it's built

There are no npm packages to install and no build step. `public/vendor` holds copies of
[xterm.js](https://xtermjs.org) for the terminal, [PDF.js](https://mozilla.github.io/pdf.js/) and
[pdf-lib](https://pdf-lib.js.org) for marking up PDFs, and the map from [world-atlas](https://github.com/topojson/world-atlas),
each with its license. The server is plain Node.js, the browser side is plain JavaScript.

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
- `server/browser.js`, `server/chrome.js`, `server/ws.js`, `server/webhistory.js`, `public/js/browser.js`: Browser. `server/browser-agent.js` and `docker/` are for its container
- `server/uploads.js`, `server/feeds.js`: uploads that can continue, and fetching pages for News and Recipes
- `public/js/wm.js`, `public/js/overview.js`: windows, and moving between them
- `public/js/sheet.js`, `public/js/formula.js`, `public/js/sheetfile.js`: the spreadsheet, its formulas and its files
- `public/js/docx.js`, `public/js/pdfmark.js`: reading Word files, marking up PDFs
- `public/js/map.js`, `public/js/subtitles.js`: the photo map and subtitles
- `public/js/reopen.js`: brings windows back after a reload. A window takes part through `state` in `openWindow`
- `public/js/shell.js`: menu bar and Dock
- `public/js/files.js`: file manager and Trash
- `public/js/apps.js`: editor and viewers

To add a built-in app, wrap a function that calls `openWindow({ title, app, content })` in `appWindow('id', …)`, so that it
can be open more than once, list it in
`APPS` in `public/js/main.js`, and draw an icon with the same id in `PICTURES` in `public/js/ui.js`.

Run the server tests with `npm test`.
