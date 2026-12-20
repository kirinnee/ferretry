import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { LineCursor } from '../../lib/held-pipes/line-cursor.ts';
import { drain, pumpLines, type PumpEvents } from '../../lib/held-pipes/pump.ts';

/** What a follower tells whoever owns it: whole lines (never half of one) with the offset just after them, and a line over the bound. */
export type FollowerEvents = PumpEvents;

/**
 * THE READER OF A HELD CHILD'S OUTPUT: `tail -c +<offset+1> -F out.jsonl`, a child of ours whose pipe the daemon drains. Round trips
 * through it measured 0.10 ms median (spike S1), against 1.16 ms for polling the file and a watcher that stalled at the first
 * message. It hands on only up to the last newline, and the offset it reports counts only those bytes: killed and started again
 * from that offset, a reader loses and repeats nothing.
 *
 * `follow: false` reads what is there and ends (a child that already ended): the stream then closes by itself.
 */
export class Follower {
  readonly #child: ChildHandle;
  readonly #cursor: LineCursor;
  #stopped = false;

  constructor(
    spawn: SpawnPort,
    output: string,
    offset: number,
    follow: boolean,
    maxLine: number,
    events: FollowerEvents,
  ) {
    this.#cursor = new LineCursor(offset, maxLine);
    this.#child = spawn.start('tail', ['-c', `+${offset + 1}`, ...(follow ? ['-F'] : []), '--', output]);
    void drain(this.#child.stderr);
    void pumpLines(this.#child.stdout, this.#cursor, events, () => this.#stopped);
  }

  /** Where the next unread whole line begins. */
  get offset(): number {
    return this.#cursor.offset;
  }

  /** How many bytes of a line not yet whole are held. */
  get held(): number {
    return this.#cursor.held;
  }

  stop(): void {
    this.#stopped = true;
    this.#child.kill('SIGTERM');
  }
}
