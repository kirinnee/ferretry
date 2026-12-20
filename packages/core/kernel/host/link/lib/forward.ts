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
 * What makes one link's ids its own. `incarnation` names ONE START of the host process behind the link (its hello epoch): it
 * is the same on every reconnect of that process, so an id it repeats after a drop is still answered from the daemon's ledger
 * (exactly once), and it differs after the host restarts, so a restarted host that reuses a name and an id never receives
 * the answer meant for the process before it. `connection` counts this process's connections to the daemon; it keeps the stream
 * ids this link mints apart from those of an earlier connection of the same incarnation, whose frames may still be in flight.
 * Both are chosen by whoever accepts the link: the forwarder keeps no counter of its own.
 */
export interface ForwardScope {
  readonly incarnation: string;
  readonly connection: number;
}

const INCARNATION = /^[A-Za-z0-9_-]{1,24}$/u;

/** Frames that settle streams of ended links, per shared transport: one pair of listeners however many links end. */
interface Settling {
  readonly frames: unknown[];
  stops: Cancel[];
  draining: boolean;
}
const settling = new WeakMap<ForwardTransport, Settling>();

/**
 * Get frames that settle an ended link's streams to the shared engine. A full transport is waited on, never skipped, but the
 * wait is ONE per transport: ended links add their frames to the same bounded list, so an outer that never drains cannot
 * collect two listeners per link that ended. If the list would pass {@link FORWARD_HELD_FRAMES}, close the shared transport
 * `overflow`: its closure settles every stream, without silently losing settlements on a transport that could recover.
 */
function settleOn(outer: ForwardTransport, frames: readonly unknown[]): void {
  const held = settling.get(outer) ?? { frames: [], stops: [], draining: false };
  const release = (): void => {
    for (const stop of held.stops) stop();
    held.stops = [];
    settling.delete(outer);
  };
  if (held.frames.length + frames.length > FORWARD_HELD_FRAMES) {
    held.frames.length = 0;
    release();
    outer.close(overflow);
    return;
  }
  settling.set(outer, held);
  held.frames.push(...frames);
  const drain = (): void => {
    if (held.draining) return;
    held.draining = true;
    try {
      while (held.frames.length > 0 && outer.send(held.frames[0]) !== 'full') held.frames.shift();
    } finally {
      held.draining = false;
    }
    if (held.frames.length === 0) release();
  };
  const waiting = held.stops.length > 0;
  drain();
  if (waiting || held.frames.length === 0) return;
  held.stops = [
    outer.onDrain(drain),
    outer.onClosed(() => {
      held.frames.length = 0;
      release();
    }),
  ];
}

/** What crossing one frame came to: it goes on (possibly under a different id), it is dropped as stale, or the link is broken. */
type Crossing = { readonly frame: unknown } | 'stale' | 'malformed';

/**
 * Bridge two live buses, rewriting ids at the crossing. `inner` is the side whose ids need a namespace; `outer` is the shared
 * engine's. It carries only EXCHANGE frames (requests, answers, cancels, events, streams): a hello, a beat or a drain belongs to
 * ONE bus and never crosses. An outward frame that cannot be rewritten (a frame with no id) closes
 * the link `malformed`; a destination that stays full past {@link FORWARD_HELD_FRAMES} frames closes the link `overflow`.
 * The shared transport closes only if the settlements of ended links would overflow their shared bound.
 *
 * Every id this link crosses is stamped `<name>.<incarnation>/<id>` ({@link ForwardScope}); a stream the inner side opens is known
 * to the engine under an id THIS forwarder mints (`<name>.<incarnation>/<connection>.<n>`), never under the inner id. The peer picks inner ids and may reuse one after closing it, and the engine answers asynchronously, so a late
 * frame for the first use would otherwise land on the second. With a minted id, a frame for an id this link no longer maps is stale
 * and dropped, and the connection number keeps a reconnect that reuses the forwarding name from meeting frames still in flight from the
 * old link.
 * Requests keep their stable retry ids, but an answer is accepted once, only while THIS connection has that request
 * outstanding at the engine. An answer for an id the connection has not sent, has answered or has cancelled is stale.
 *
 * The shared engine outlives this link, so a stream this link opened there must not outlive it. The forwarder therefore keeps
 * the engine-side ids of the streams crossing it, per direction, and when the link ends it settles each one: a stream the
 * engine SERVES for the link (the inner side follows it) is closed, and a stream the engine FOLLOWS through the link (the
 * inner side serves it) is ended `closed`, so no source watcher, caps slot or waiting consumer stays behind. What the engine holds
 * changes when the engine receives a frame, so an outward frame is booked when it is DELIVERED, not when it is queued, and the
 * settling frames wait for the shared transport to drain rather than being dropped when it is full.
 */
export class Forwarder {
  private readonly held: { inward: unknown[]; outward: unknown[] } = { inward: [], outward: [] };
  /** Requests this connection awaits: queued requests become eligible for answers only when forwarded to the engine. */
  private readonly requests = new Map<string, { forwarded: boolean }>();
  /** Engine-side ids of streams the engine serves for this link (the inner side follows them), once the engine holds them. */
  private readonly served = new Set<string>();
  /** Engine-side ids of streams the engine follows through this link (the inner side serves them). */
  private readonly followed = new Set<string>();
  /** The live follows of the inner side: its own id to the engine-side id this forwarder minted, and back. */
  private readonly engineIdOf = new Map<string, string>();
  private readonly innerIdOf = new Map<string, string>();
  /** The trusted name every id of this link carries at the shared crossing. */
  readonly crossing: string;
  private minted = 0;
  private stops: Cancel[] = [];
  private done = false;
  /** A direction being flushed: a transport may fire its drain listeners from inside `send`, and that must not re-enter. */
  private readonly flushing = { inward: false, outward: false };

  constructor(
    readonly name: string,
    private readonly inner: ForwardTransport,
    private readonly outer: ForwardTransport,
    private readonly scope: ForwardScope,
  ) {
    if (!validForwardName(name)) throw new RangeError('a forwarding name has no "/" and is 1 to 64 plain characters');
    if (!INCARNATION.test(scope.incarnation) || !Number.isSafeInteger(scope.connection) || scope.connection < 0)
      throw new RangeError('an incarnation is 1 to 24 plain characters and a connection number is a whole number');
    this.crossing = `${name}.${scope.incarnation}`;
    if (!validForwardName(this.crossing))
      throw new RangeError('a forwarding name and its incarnation are 64 characters at most');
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
      if (owner?.name !== this.crossing) return;
    }
    const rewritten = rewrite(this.crossing, direction, frame);
    if (!rewritten.ok || (direction === 'outward' && parseProcessFrame(rewritten.frame) === undefined)) {
      this.end(malformed);
      return;
    }
    const crossing =
      direction === 'outward' ? this.outward(frame, rewritten.frame) : this.inward(frame, rewritten.frame);
    if (crossing === 'stale') return;
    if (crossing === 'malformed') {
      this.end(malformed);
      return;
    }
    const queue = this.held[direction];
    queue.push(crossing.frame);
    this.flush(direction);
    if (queue.length > FORWARD_HELD_FRAMES) this.end(overflow);
  }

  /** `raw` is the inner side's frame, `named` the same frame under this crossing's name. */
  private outward(raw: unknown, named: unknown): Crossing {
    const { t, id, stream } = named as { readonly t: string; readonly id: string; readonly stream?: string };
    if (stream === undefined) {
      if (t === 'req' && !this.requests.has(id)) this.requests.set(id, { forwarded: false });
      else if (t === 'cancel') this.requests.delete(id);
      return { frame: named };
    }
    const own = (raw as { readonly stream: string }).stream;
    if (t === 'stream-open') {
      if (this.engineIdOf.has(own)) return 'malformed';
      const engineId = prefixed(this.crossing, `${this.scope.connection}.${++this.minted}`);
      this.engineIdOf.set(own, engineId);
      this.innerIdOf.set(engineId, own);
      return { frame: { ...(named as object), stream: engineId } };
    }
    if (!ORIGINATOR_FRAMES.has(t)) return this.followed.has(stream) ? { frame: named } : 'stale';
    const engineId = this.engineIdOf.get(own);
    if (engineId === undefined) return 'stale';
    if (t === 'stream-close') this.forget(own, engineId);
    return { frame: { ...(named as object), stream: engineId } };
  }

  /** `raw` is the engine's frame, `stripped` the same frame with the crossing's name taken off. */
  private inward(raw: unknown, stripped: unknown): Crossing {
    const { t, id, stream } = raw as { readonly t: string; readonly id: string; readonly stream?: string };
    if (stream === undefined) {
      if (RESPONDER_FRAMES.has(t)) {
        if (!this.requests.get(id)?.forwarded) return 'stale';
        this.requests.delete(id);
      }
      return { frame: stripped };
    }
    if (t === 'stream-open') this.followed.add(stream);
    else if (t === 'stream-close') this.followed.delete(stream);
    if (ORIGINATOR_FRAMES.has(t)) return { frame: stripped };
    const own = this.innerIdOf.get(stream);
    if (own === undefined) return 'stale';
    if (t === 'stream-end') {
      this.served.delete(stream);
      this.forget(own, stream);
    }
    return { frame: { ...(raw as object), stream: own } };
  }

  private forget(own: string, engineId: string): void {
    this.engineIdOf.delete(own);
    this.innerIdOf.delete(engineId);
  }

  /** The engine now holds, or no longer holds, what an outward frame did to it. */
  private delivered(frame: unknown): void {
    const { t, stream } = frame as { readonly t: string; readonly stream?: string };
    if (stream === undefined) return;
    if (t === 'stream-open') this.served.add(stream);
    else if (t === 'stream-close') this.served.delete(stream);
    else if (t === 'stream-end') this.followed.delete(stream);
  }

  private flush(direction: 'outward' | 'inward'): void {
    const to = direction === 'outward' ? this.outer : this.inner;
    const queue = this.held[direction];
    // A nested call (a drain fired synchronously from inside `send`) returns: the outer loop below carries on with the queue.
    if (this.flushing[direction]) return;
    this.flushing[direction] = true;
    try {
      while (!this.done && queue.length > 0) {
        const frame = queue[0];
        const { t, id } = frame as { readonly t: string; readonly id: string };
        const request = direction === 'outward' && t === 'req' ? this.requests.get(id) : undefined;
        const forwarded = request?.forwarded ?? false;
        // Book before send: an in-memory transport can synchronously deliver the engine's answer from inside send.
        if (request) request.forwarded = true;
        const result = to.send(frame);
        if (request && result !== 'sent') {
          request.forwarded = forwarded;
          if (result === 'closed' && !forwarded) this.requests.delete(id);
        }
        if (result === 'full') return;
        queue.shift();
        if (result !== 'sent' || direction !== 'outward') continue;
        // The send itself may have ended this link (its transport closed under it). The engine then holds a stream the
        // settling frames, built before the send answered, did not know of: close it the way they close the rest.
        if (this.done) {
          if ((frame as { readonly t: string }).t === 'stream-open')
            settleOn(this.outer, [{ t: 'stream-close', stream: (frame as { readonly stream: string }).stream }]);
          return;
        }
        this.delivered(frame);
      }
    } finally {
      this.flushing[direction] = false;
    }
  }

  private end(closed: BusClosed): void {
    if (this.done) return;
    this.done = true;
    for (const stop of this.stops) stop();
    this.held.inward.length = 0;
    this.held.outward.length = 0;
    this.requests.clear();
    const settlingFrames: unknown[] = [
      ...[...this.served].map(stream => ({ t: 'stream-close', stream })),
      ...[...this.followed].map(stream => ({ t: 'stream-end', stream, error: fail('closed').error })),
    ];
    this.served.clear();
    this.followed.clear();
    this.engineIdOf.clear();
    this.innerIdOf.clear();
    settleOn(this.outer, settlingFrames);
    this.inner.close(closed);
  }
}
