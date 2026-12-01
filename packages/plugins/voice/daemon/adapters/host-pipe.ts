import { close, read } from 'node:fs';
import { promisify } from 'node:util';

const readFd = promisify(read);

const CHUNK_BYTES = 64 * 1024;
const FIRST_WAIT_MS = 1;
const LONGEST_WAIT_MS = 20;

/**
 * THE DAEMON'S END OF THE HOST'S FRAME PIPE, read to its end. The end the spawn port hands over is a raw, non-blocking
 * descriptor: a read that is ahead of the host answers EAGAIN ("nothing yet"), so this asks again, a little less often the
 * longer the host is quiet (1 ms doubling to 20 ms, back to 1 ms at the next bytes) rather than a timer that never rests.
 *
 * `stopped` is asked before every read and the descriptor is closed HERE, when this ends for any reason (the host's end
 * closed, or the caller no longer wants it), never while a read is in flight: a closed number can be given to another file.
 */
export async function* readHostPipe(fd: number, stopped: () => boolean): AsyncGenerator<Uint8Array> {
  const buffer = Buffer.alloc(CHUNK_BYTES);
  let wait = FIRST_WAIT_MS;
  try {
    while (!stopped()) {
      let bytes: number;
      try {
        bytes = (await readFd(fd, buffer, 0, buffer.length, null)).bytesRead;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') return;
        await Bun.sleep(wait);
        wait = Math.min(wait * 2, LONGEST_WAIT_MS);
        continue;
      }
      if (bytes === 0) return;
      wait = FIRST_WAIT_MS;
      yield Uint8Array.from(buffer.subarray(0, bytes));
    }
  } finally {
    close(fd, () => undefined);
  }
}
