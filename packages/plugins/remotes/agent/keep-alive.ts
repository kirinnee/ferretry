import { type CarrierDial, HEARTBEAT_REQUEST, RELAY_CLOSE_CODES } from '@ferretry/app/pair-client';

/** How often this side asks. The rendezvous ends a socket it had no ping of for 45 s, and it counts nothing else (docs/relay-protocol.md §8). */
export const PING_EVERY_MS = 15_000;
/**
 * How long after a ping not one word may come before the line is dead. Much longer than the app waits: output that is still on its way up a
 * slow line stands before the ping, and a busy line is not a dead one.
 */
export const DEAD_AFTER_MS = 40_000;
/** A verdict that comes this much too late was asleep itself (a closed laptop): it asks once more first. */
const LATE_MS = 5_000;

export interface KeepAlivePorts {
  /** Runs `run` after `delayMs`; the returned function cancels it. */
  readonly after: (delayMs: number, run: () => void) => () => void;
  readonly now: () => number;
}

/** The same dial, with a line that is kept alive from its first word to its end, and that is ended here when nothing comes any more. */
export function keptAlive(dial: CarrierDial, ports: KeepAlivePorts): CarrierDial {
  return events => {
    /** No more asking: the line ended, or this side ends it. */
    let quiet = false;
    let told = false;
    let cancelPing: (() => void) | undefined;
    let cancelVerdict: (() => void) | undefined;
    let askedAgain = false;

    const stop = (): void => {
      quiet = true;
      cancelPing?.();
      cancelVerdict?.();
    };
    const end = (...[code, reason, ...more]: Parameters<typeof events.onClose>): void => {
      stop();
      if (told) return;
      told = true;
      events.onClose(code, reason, ...more);
    };
    const waitForAWord = (): void => {
      const from = ports.now();
      cancelVerdict = ports.after(DEAD_AFTER_MS, () => {
        cancelVerdict = undefined;
        if (!askedAgain && ports.now() - from > DEAD_AFTER_MS + LATE_MS) {
          askedAgain = true;
          ping();
          return;
        }
        end(RELAY_CLOSE_CODES.heartbeatTimeout, `nothing came from the relay for ${DEAD_AFTER_MS / 1_000} s`);
        socket.close(RELAY_CLOSE_CODES.heartbeatTimeout, 'no heartbeat');
      });
    };
    const ping = (): void => {
      socket.sendText(HEARTBEAT_REQUEST);
      if (cancelVerdict === undefined) waitForAWord();
    };
    const again = (): void => {
      cancelPing = ports.after(PING_EVERY_MS, () => {
        ping();
        again();
      });
    };
    const heard = (): void => {
      if (quiet) return;
      askedAgain = false;
      cancelVerdict?.();
      cancelVerdict = undefined;
      if (cancelPing === undefined) again();
    };

    const socket = dial({
      ...events,
      onBinary: bytes => {
        heard();
        events.onBinary(bytes);
      },
      onText: text => {
        heard();
        events.onText(text);
      },
      onClose: end,
    });
    return {
      ...socket,
      close: (code, reason) => {
        stop();
        socket.close(code, reason);
      },
    };
  };
}
