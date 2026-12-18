/**
 * THE ID FORWARDER (docs/relay-protocol.md §18, docs/process-bus.md "Ids are matched by caller, principal and id").
 *
 * Several processes on several machines reach ONE engine on the daemon, and each picks its own ids ("1", "2", …). The
 * engine keys its answer memory, its caps and the store's `requests` row by (caller, principal, id), so two hosts that
 * both ask with id "1" must never share a key. The fix lives in ONE place, here: a frame that crosses OUTWARD, towards the
 * shared engine, has the id it ORIGINATED rewritten to `<name>/<id>`; the answer comes back INWARD with the same prefixed id
 * and is stripped to what its asker chose. The engine reads an id as opaque text and never splits it.
 *
 * WHO ORIGINATED decides, never the frame's direction alone:
 *
 * - frames the ORIGINATOR sends (`req`, `cancel`, `stream-open`, `stream-credit`, `stream-close`) are PREFIXED going outward;
 * - frames the RESPONDER sends (`res`, `stream-item`, `stream-reset`, `stream-end`) are STRIPPED coming inward, and a
 *   response that does not carry this name is refused: it answers nothing this forwarder sent;
 * - everything else, and the other direction of each pair, crosses unchanged (an outer-originated request already has an id
 *   unique to its caller).
 *
 * `name` is the caller's own name for the crossing: a host's link id on the host side, the plugin id on the daemon side. It
 * may not contain `/`, so an id splits on the FIRST one and an inner id may contain any number of them.
 */
import type { BusClosed, BusCloseCode } from '../../../contract/bus/index.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';

/** What a crossing may be called: no `/`, so the first one always ends the name. */
const FORWARD_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;

const SEPARATOR = '/';

/** The prefixed spelling of an id. `name` is trusted to match {@link FORWARD_NAME_PATTERN}: the forwarder checks it once. */
export const prefixed = (name: string, id: string): string => `${name}${SEPARATOR}${id}`;

/** The caller and the inner id of a prefixed id, split on the FIRST `/`. `undefined` for no `/`, an empty name or an empty id. */
export function splitId(id: string): { readonly name: string; readonly id: string } | undefined {
  const at = id.indexOf(SEPARATOR);
  if (at <= 0 || at === id.length - 1) return undefined;
  return { name: id.slice(0, at), id: id.slice(at + 1) };
}

const ORIGINATOR_FRAMES: ReadonlySet<string> = new Set([
  'req',
  'cancel',
  'stream-open',
  'stream-credit',
  'stream-close',
]);
const RESPONDER_FRAMES: ReadonlySet<string> = new Set(['res', 'stream-item', 'stream-reset', 'stream-end']);

/** The field that names the originator's id on each frame: a request's `id`, a stream's `stream`. */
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
  const wanted = direction === 'outward' ? ORIGINATOR_FRAMES : RESPONDER_FRAMES;
  if (!wanted.has(t)) return { ok: true, frame };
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
 * ONE bus and never crosses. A frame that cannot be rewritten (a response that is not this crossing's, a frame with no id) closes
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
    if (!FORWARD_NAME_PATTERN.test(name))
      throw new RangeError('a forwarding name has no "/" and is 1 to 64 plain characters');
    this.stops = [
      inner.onFrame(frame => this.cross('outward', frame)),
      outer.onFrame(frame => this.cross('inward', frame)),
      inner.onDrain(() => this.flush('outward')),
      outer.onDrain(() => this.flush('inward')),
      inner.onClosed(closed => this.end(closed, outer)),
      outer.onClosed(closed => this.end(closed, inner)),
    ];
  }

  private cross(direction: 'outward' | 'inward', frame: unknown): void {
    if (this.done) return;
    const t = (frame as { readonly t?: unknown } | null)?.t;
    if (!ORIGINATOR_FRAMES.has(String(t)) && !RESPONDER_FRAMES.has(String(t)) && t !== 'evt') return;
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
