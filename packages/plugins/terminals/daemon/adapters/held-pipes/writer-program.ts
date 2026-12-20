/**
 * Executed by the daemon's own Bun under flock --no-fork. There is ONE process holding the lock.
 * FIFO work is nonblocking, so stdin EOF, cancellation and loss of the parent all remain observable while input stalls.
 * Only successful FIFO write byte counts go back to the daemon. No message text is returned or logged.
 */
export const WRITER_PROGRAM = String.raw`
import { constants, openSync, fstatSync, writeSync, closeSync } from 'node:fs';
const parent = process.ppid;
const pipe = process.argv[process.argv.length - 1];
let fd;
let stopped = false;
process.on('SIGTERM', () => { stopped = true; process.exit(0); });
const watch = setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 25);
try {
  fd = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  if (!fstatSync(fd).isFIFO()) process.exit(70);
  async function send(bytes, acknowledge) {
    let at = 0;
    while (at < bytes.length && !stopped) {
      if (process.ppid !== parent) process.exit(0);
      try {
        const count = writeSync(fd, bytes, at, bytes.length - at);
        at += count;
        if (acknowledge) process.stdout.write(String(count) + '\n');
      } catch (error) {
        if (error.code !== 'EAGAIN' && error.code !== 'EWOULDBLOCK' && error.code !== 'EINTR') throw error;
        await Bun.sleep(5);
      }
    }
  }
  process.stdout.write('ready\n');
  await send(new Uint8Array([10]), false);
  for await (const bytes of Bun.stdin.stream()) await send(bytes, true);
} catch { process.exitCode = 70; }
finally { clearInterval(watch); if (fd !== undefined) closeSync(fd); }
`;
