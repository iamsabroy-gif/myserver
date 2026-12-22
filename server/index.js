import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const dataDir = path.resolve(process.env.DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url)));
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8080);

let app;
try {
  app = await createApp({ dataDir, terminal: process.env.TERMINAL === '1' });
} catch (e) {
  if (['EACCES', 'EPERM', 'EROFS', 'ERR_SQLITE_ERROR'].includes(e.code)) {
    console.error(`Can't write to the data folder ${dataDir} (${e.message}).`);
    console.error('Make sure it belongs to the user running the server. With Docker, set PUID and PGID in .env (see README).');
    process.exit(1);
  }
  throw e;
}
const { server, store } = app;

const printCode = () => console.log(`\n  No password set yet. Your setup code is:  ${store.setupCode()}\n`);

if (process.argv[2] === 'reset-password') {
  store.resetPassword();
  console.log('Password removed and all devices signed out. Your files are untouched.');
  printCode();
  store.close();
} else {
  server.listen(port, host, () => {
    console.log(`myserver is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    if (process.env.TERMINAL === '1') console.log('Terminal is on: anyone signed in can run commands as this user.');
    if (!store.hasPassword()) printCode();
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
}
