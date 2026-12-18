/**
 * The trusted link namespace at a shared bus crossing. Every outward exchange id, including replies and stream items,
 * is stamped with this crossing's configured name. Every inward exchange is addressed to exactly one such name and
 * stripped there; unrelated forwarders ignore it. Requests in either direction therefore have the same isolation as
 * their replies. A peer cannot choose another crossing by putting a namespace in its own raw id.
 */
import { fail } from '../../../bus/lib/answers.ts';
import { parseProcessFrame } from '../../../bus/lib/parse.ts';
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
 * the link `malformed`; a destination that stays full past {@link FORWARD_HELD_FRAMES} frames closes the link `overflow`. The shared engine stays up.
 *
 * The shared engine outlives this link, so a stream this link opened there must not outlive it. The forwarder therefore keeps
 * the engine-side ids of the streams crossing it, per direction, and when the link ends it settles each one: a stream the
 * engine SERVES for the link (the inner side follows it) is closed, and a stream the engine FOLLOWS through the link (the
 * inner side serves it) is ended `closed`, so no source watcher, caps slot or waiting consumer stays behind.
 */
export class Forwarder {
  private readonly held: { inward: unknown[]; outward: unknown[] } = { inward: [], outward: [] };
  /** Engine-side ids of streams the engine serves for this link (the inner side follows them). */
  private readonly served = new Set<string>();
  /** Engine-side ids of streams the engine follows through this link (the inner side serves them). */
  private readonly followed = new Set<string>();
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
      inner.onClosed(closed => this.end(closed)),
      outer.onClosed(closed => this.end(closed)),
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
    if (!rewritten.ok || (direction === 'outward' && parseProcessFrame(rewritten.frame) === undefined)) {
      this.end(malformed);
      return;
    }
    if (!this.track(direction, direction === 'outward' ? rewritten.frame : frame)) {
      this.end(malformed);
      return;
    }
    const queue = this.held[direction];
    queue.push(rewritten.frame);
    this.flush(direction);
    if (queue.length > FORWARD_HELD_FRAMES) this.end(overflow);
  }

  /** Note the stream lifecycle on the engine's ids. False: the peer reused a stream id the engine still holds open. */
  private track(direction: 'outward' | 'inward', frame: unknown): boolean {
    const { t, stream } = frame as { readonly t: string; readonly stream?: string };
    if (stream === undefined) return true;
    // Outward, the inner side is the follower of `served` streams and the server of `followed` ones; inward is the mirror.
    const [mine, theirs] = direction === 'outward' ? [this.served, this.followed] : [this.followed, this.served];
    if (t === 'stream-open') {
      if (mine.has(stream)) return false;
      mine.add(stream);
    } else if (t === 'stream-close') mine.delete(stream);
    else if (t === 'stream-end') theirs.delete(stream);
    return true;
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

  private end(closed: BusClosed): void {
    if (this.done) return;
    this.done = true;
    for (const stop of this.stops) stop();
    this.held.inward.length = 0;
    this.held.outward.length = 0;
    for (const stream of this.served) this.outer.send({ t: 'stream-close', stream });
    for (const stream of this.followed) this.outer.send({ t: 'stream-end', stream, error: fail('closed').error });
    this.served.clear();
    this.followed.clear();
    this.inner.close(closed);
  }
}
