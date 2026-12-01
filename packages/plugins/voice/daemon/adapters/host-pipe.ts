import { read } from 'node:fs';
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
 * THIS NEVER CLOSES THE DESCRIPTOR: it has exactly one owner and it is not this. The child handle owns the number and
 * releases it through `closePipes` (the kernel knows which runtime closes it: Bun 1.4 leaves it to the caller, 1.3 closes it
 * itself when the handle is finalized, and a second close would end the NEXT host's pipe from under it). So the caller
 * releases it ONCE, after this has returned and no read is in flight (see `startChildThread`), and `stopped` is asked
 * before every read.
 */
export async function* readHostPipe(fd: number, stopped: () => boolean): AsyncGenerator<Uint8Array> {
  const buffer = Buffer.alloc(CHUNK_BYTES);
  let wait = FIRST_WAIT_MS;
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
}

/**
 * How long a host's EXIT is waited for after its answer pipe ended. A crash closes the pipe a moment before the exit is
 * reported, and the exit is the better explanation ("it crashed (SIGSEGV)"); a host that closed the pipe and went on
 * running gets no such wait for long.
 */
export const exitGrace = (): Promise<void> => Bun.sleep(250);
