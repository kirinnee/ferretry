/**
 * The trusted link namespace at a shared bus crossing. Every outward exchange id, including replies and stream items,
 * is stamped with this crossing's configured name. Every inward exchange is addressed to exactly one such name and
 * stripped there; unrelated forwarders ignore it. Requests in either direction therefore have the same isolation as
 * their replies. A peer cannot choose another crossing by putting a namespace in its own raw id.
 */
import type { BusClosed, BusCloseCode } from '../../../contract/bus/index.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';

import { prefixed, splitId, validForwardName } from '../../../contract/bus/forward-id.ts';
export { prefixed, splitId } from '../../../contract/bus/forward-id.ts';

const ORIGINATOR_FRAMES: ReadonlySet<string> = new Set([
  'req',
  'cancel',
  'stream-open',
  'stream-credit',
  'stream-close',
]);
const RESPONDER_FRAMES: ReadonlySet<string> = new Set(['res', 'stream-item', 'stream-reset', 'stream-end']);

/** The field that names the originator's id on each frame: a request's `id`, a stream's `stream`. */
const ID_FRAMES: ReadonlySet<string> = new Set([...ORIGINATOR_FRAMES, ...RESPONDER_FRAMES]);

const idField = (t: string): 'id' | 'stream' => (t.startsWith('stream-') ? 'stream' : 'id');

export type Rewritten = { readonly ok: true; readonly frame: unknown } | { readonly ok: false };

/** A frame as the rewriter reads it: only `t` and one id field, everything else is carried through untouched. */
type Loose = { readonly t?: unknown; readonly id?: unknown; readonly stream?: unknown };

/** Rewrite one frame for crossing `outward` (inner → shared engine) or `inward`. A frame with no id to rewrite is `ok` unchanged. */
export function rewrite(name: string, direction: 'outward' | 'inward', frame: unknown): Rewritten {
  if (typeof frame !== 'object' || frame === null) return { ok: false };
  const loose = frame as Loose;
  const t = loose.t;
  if (typeof t !== 'string') return { ok: false };
  if (!ID_FRAMES.has(t)) return { ok: true, frame };
  const field = idField(t);
  const id = loose[field];
  if (typeof id !== 'string') return { ok: false };
  if (direction === 'outward') return { ok: true, frame: { ...frame, [field]: prefixed(name, id) } };
  const split = splitId(id);
  if (split === undefined || split.name !== name) return { ok: false };
  return { ok: true, frame: { ...frame, [field]: split.id } };
}

/** The part of a bus transport the forwarder uses, in the shape the bus contract gives every transport. */
export interface ForwardTransport {
  send(frame: unknown): 'sent' | 'full' | 'closed';
  onFrame(listener: (frame: unknown) => void): Cancel;
  onDrain(listener: () => void): Cancel;
  onClosed(listener: (closed: BusClosed) => void): Cancel;
  close(closed?: BusClosed): void;
}

/** Frames held for one direction when its destination is `full`; past either bound the other side is not reading. */
export const FORWARD_HELD_FRAMES = 256;

const overflow: BusClosed = {
  code: 'overflow' satisfies BusCloseCode,
  sentence: 'This side closed the connection because the other side stopped reading.',
};
const malformed: BusClosed = {
  code: 'malformed' satisfies BusCloseCode,
  sentence: 'The other side sent a message the bus could not read.',
};

/**
 * Bridge two live buses, rewriting ids at the crossing. `inner` is the side whose ids need a namespace; `outer` is the shared
 * engine's. It carries only EXCHANGE frames (requests, answers, cancels, events, streams): a hello, a beat or a drain belongs to
 * ONE bus and never crosses. An outward frame that cannot be rewritten (a frame with no id) closes
 * BOTH buses `malformed`; a destination that stays full past {@link FORWARD_HELD_FRAMES} frames closes both `overflow`. Neither side waits.
 */
export class Forwarder {
  private readonly held: { inward: unknown[]; outward: unknown[] } = { inward: [], outward: [] };
  private stops: Cancel[] = [];
  private done = false;

  constructor(
    readonly name: string,
    private readonly inner: ForwardTransport,
    private readonly outer: ForwardTransport,
  ) {
    if (!validForwardName(name)) throw new RangeError('a forwarding name has no "/" and is 1 to 64 plain characters');
    this.stops = [
      inner.onFrame(frame => this.cross('outward', frame)),
      outer.onFrame(frame => this.cross('inward', frame)),
      inner.onDrain(() => this.flush('inward')),
      outer.onDrain(() => this.flush('outward')),
      inner.onClosed(closed => this.end(closed, outer)),
      outer.onClosed(closed => this.end(closed, inner)),
    ];
  }

  private cross(direction: 'outward' | 'inward', frame: unknown): void {
    if (this.done) return;
    const t = (frame as { readonly t?: unknown } | null)?.t;
    if (!ORIGINATOR_FRAMES.has(String(t)) && !RESPONDER_FRAMES.has(String(t)) && t !== 'evt') return;
    // The shared transport broadcasts to every crossing. Only this trusted namespace belongs to this link.
    if (direction === 'inward' && t !== 'evt') {
      const id = (frame as Loose)[idField(String(t))];
      const owner = typeof id === 'string' ? splitId(id) : undefined;
      if (owner?.name !== this.name) return;
    }
    const rewritten = rewrite(this.name, direction, frame);
    if (!rewritten.ok) {
      this.closeBoth(malformed);
      return;
    }
    const queue = this.held[direction];
    queue.push(rewritten.frame);
    this.flush(direction);
    if (queue.length > FORWARD_HELD_FRAMES) this.closeBoth(overflow);
  }

  private flush(direction: 'outward' | 'inward'): void {
    const to = direction === 'outward' ? this.outer : this.inner;
    const queue = this.held[direction];
    while (!this.done && queue.length > 0) {
      const result = to.send(queue[0]);
      if (result === 'full') return;
      queue.shift();
    }
  }

  private end(closed: BusClosed, other: ForwardTransport): void {
    if (this.done) return;
    this.done = true;
    for (const stop of this.stops) stop();
    this.held.inward.length = 0;
    this.held.outward.length = 0;
    other.close(closed);
  }

  private closeBoth(closed: BusClosed): void {
    this.end(closed, this.outer);
    this.inner.close(closed);
  }
}
