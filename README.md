# myserver

A personal desktop in the browser, running on your own server. It has windows, a
file manager, a text editor, and viewers for images, video, audio and PDFs.
It's built for one person.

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
- `data/myserver.db`: password hash, sessions, settings and the Trash index

To back up, stop the server and copy the `data` folder. There are no automatic backups.

## Forgot your password?

This keeps your files, signs out every device and prints a new setup code:

```bash
docker compose exec myserver npm run -s reset-password
```

## How it's built

There are no npm packages and no build step. The server is plain Node.js, the browser side is plain JavaScript.

- `server/files.js`: all file access, including the checks that keep it inside `data/files`
- `server/store.js`: SQLite storage
- `server/app.js`: HTTP routes, sign-in and security headers
- `public/js/wm.js`: windows
- `public/js/shell.js`: menu bar and Dock
- `public/js/files.js`: file manager and Trash
- `public/js/apps.js`: editor and viewers

To add an app, write a function that calls `openWindow({ title, app, content })`, list it in
`APPS` in `public/js/main.js`, and draw an icon with the same id in `PICTURES` in `public/js/ui.js`.

Run the server tests with `npm test`.
