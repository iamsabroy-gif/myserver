// Runs the server as a second process, so "Restart" in Settings can start a fresh
// one, with new code after an update, in the same terminal or container.
import { fork } from 'node:child_process';

export const RESTART = 75;

export function supervise(file) {
  let child, stopping = false, startedAt;
  const start = () => {
    startedAt = Date.now();
    child = fork(file, process.argv.slice(2), { env: { ...process.env, MYSERVER_CHILD: '1' } });
    child.on('exit', (code) => {
      if (code === RESTART && !stopping && Date.now() - startedAt > 500) return start();
      process.exit(code ?? 1);
    });
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      stopping = true;
      child.kill(sig === 'SIGHUP' ? 'SIGTERM' : sig);
    });
  }
  start();
}
