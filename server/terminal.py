"""Runs a shell in a real terminal for server/terminal.js, which has no way to make one itself.

stdin: one JSON message per line, {"i": text} to type or {"r": [cols, rows]} to resize.
stdout: whatever the terminal shows.
"""
import fcntl, json, os, pty, select, signal, struct, sys, termios

shell = os.environ.get("SHELL") or "/bin/sh"
cols, rows = int(sys.argv[1]), int(sys.argv[2])
pid, tty = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.execvp(shell, [shell, "-l"])


def resize(c, r):
    fcntl.ioctl(tty, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))


def write_all(fd, data):
    while data:
        data = data[os.write(fd, data):]


resize(cols, rows)
pending = b""
try:
    while True:
        ready, _, _ = select.select([0, tty], [], [])
        if tty in ready:
            try:
                out = os.read(tty, 65536)
            except OSError:
                out = b""
            if not out:
                break
            write_all(1, out)
        if 0 in ready:
            got = os.read(0, 65536)
            if not got:
                break
            pending += got
            *lines, pending = pending.split(b"\n")
            for line in lines:
                msg = json.loads(line)
                if "i" in msg:
                    write_all(tty, msg["i"].encode())
                else:
                    resize(*msg["r"])
finally:
    try:
        os.kill(pid, signal.SIGHUP)
    except ProcessLookupError:
        pass
