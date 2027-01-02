import { LINK_CLOSES } from '../contract/index.ts';
import { KeyFileError } from './key-file.ts';
import type { LinkEnd, RunningLink } from './link.ts';

/**
 * STAYING CONNECTED: dial, hold the link, and dial again after any drop (a restart of the daemon or the rendezvous, a network
 * outage, a reboot of this machine) with a capped exponential backoff and jitter, so a thousand workers that lost one
 * rendezvous together do not return in the same second.
 *
 * It stops for good, with a sentence and never a redial, in exactly the cases where dialling again could only do harm:
 * - `4403`: this machine was removed. Another dial is a refused device proof, over and over, against the daemon that removed it.
 * - an unusable key file (exposed, damaged, gone): waiting does not fix it, and the sentence says what will.
 * - `4409`: another copy of this worker linked in this one's place. Dialling back would replace THAT copy, which would dial back:
 *   two copies of one worker fight for ever. One copy per machine.
 */

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_CAP_MS = 60_000;
/** A link that stayed up this long was healthy: the next drop starts the schedule over instead of continuing it. */
export const STABLE_MS = 30_000;

/** The wait before dial number `attempt` (0 is the first retry): doubling, capped, then somewhere in its upper half. */
export function backoffMs(attempt: number, random: number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempt, 30));
  return Math.round(ceiling / 2 + (ceiling / 2) * Math.min(Math.max(random, 0), 1));
}

/** Why the loop stopped. */
export type StayEnd =
  | { readonly kind: 'unusable'; readonly sentence: string }
  | { readonly kind: 'revoked'; readonly sentence: string }
  | { readonly kind: 'replaced'; readonly sentence: string }
  | { readonly kind: 'stopped'; readonly sentence: string };

export interface StayPorts {
  /** One dial: finds the relay, opens the link. A thrown error is a failed dial (no relay, no network), never fatal. */
  readonly dial: () => Promise<RunningLink>;
  readonly sleep: (delayMs: number, signal: AbortSignal) => Promise<void>;
  readonly random: () => number;
  /** One line for the person who reads the log; never a key, a code or a payload. */
  readonly say: (line: string) => void;
  readonly signal: AbortSignal;
}

const REVOKED =
  'This machine was removed in the app, so this worker stopped and will not dial again. To use it again, register it again with a new code.';
const REPLACED =
  'Another copy of this worker linked in its place, so this one stopped. Run one copy per machine; it will not dial back and fight.';

export async function stayConnected(ports: StayPorts): Promise<StayEnd> {
  const stopped = new Promise<undefined>(done => {
    ports.signal.addEventListener('abort', () => done(undefined), { once: true });
  });
  let attempt = 0;
  while (!ports.signal.aborted) {
    let end: LinkEnd;
    try {
      const dialling = ports.dial();
      const link = await Promise.race([dialling, stopped]);
      if (link === undefined) {
        // Stopped while it dialled: a link that still comes of it is left at once and serves nothing.
        void dialling.then(
          late => late.leave(),
          () => undefined,
        );
        break;
      }
      // A listener that is added after the stop never hears of it.
      if (ports.signal.aborted) link.leave();
      else ports.signal.addEventListener('abort', link.leave, { once: true });
      end = await link.ended;
      ports.signal.removeEventListener('abort', link.leave);
    } catch (reason) {
      // A key file that cannot be used will not become usable by waiting: stop, with its sentence.
      if (reason instanceof KeyFileError) return { kind: 'unusable', sentence: reason.message };
      end = { welcomed: false, upMs: 0, reason: `could not connect: ${(reason as Error).message}` };
    }
    if (end.code === LINK_CLOSES.revoked.code) return { kind: 'revoked', sentence: REVOKED };
    if (end.code === LINK_CLOSES.replaced.code) return { kind: 'replaced', sentence: REPLACED };
    if (ports.signal.aborted) break;
    if (end.upMs >= STABLE_MS) attempt = 0;
    const wait = backoffMs(attempt, ports.random());
    attempt += 1;
    ports.say(`The link ended (${end.reason}). Dialling again in ${Math.round(wait / 1000)} s.`);
    await ports.sleep(wait, ports.signal);
  }
  return { kind: 'stopped', sentence: 'This worker was stopped.' };
}
