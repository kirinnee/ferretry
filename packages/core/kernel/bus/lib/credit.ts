import type {
  BusError,
  BusLimits,
  BusPayload,
  StreamEvent,
  StreamFrame,
  StreamFrom,
  StreamId,
  StreamListener,
  StreamOpenFrame,
  StreamVersion,
  TransportSend,
} from '../../contract/bus/index.ts';
import type { PluginId } from '../../contract/ids.ts';
import type { Cancel } from '../../contract/ports/clock.ts';
import { prefixed } from '../../contract/bus/forward-id.ts';
import { fail } from './answers.ts';
import type { Caps } from './caps.ts';

/**
 * STREAMS BY CREDIT (docs/process-bus.md "Streams"). The server sends only as many items as the follower granted, so a
 * slow follower slows ITS stream and nothing else: no queue grows in the engine. The server holds no buffer at all: the
 * source (a Tail log) is re-readable by version, so an item the transport could not take is simply read again later.
 */

export interface StreamItem {
  readonly version: StreamVersion;
  readonly body: BusPayload;
}

/** How a resume begins: after a version the source still holds, or from one bounded page of state (never a silent gap). */
export type StreamStart =
  | { readonly kind: 'resume'; readonly after: StreamVersion | null }
  | { readonly kind: 'reset'; readonly version: StreamVersion; readonly page: BusPayload; readonly more: boolean };

/** What the owner of a stream topic provides. Synchronous on purpose: it reads memory or one indexed query. */
export interface StreamSource {
  start(from: StreamFrom, caller: PluginId): StreamStart;
  /** Up to `max` items after `after` (`null`: from the beginning), oldest first. */
  read(after: StreamVersion | null, max: number): readonly StreamItem[];
  /** `wake` is called when something new may be readable. */
  watch(wake: () => void): Cancel;
}

/** What the streams need of the engine around them. */
export interface StreamLink {
  /** Sends a frame the stream machinery may NOT hold: `full` leaves it to a later pump (items) or a held send (control). */
  send(frame: StreamFrame, how: 'hold' | 'drop'): TransportSend;
  /** The encoded size of a frame, or `undefined` when it cannot be encoded (see `SizedTransport`). */
  measure(frame: StreamFrame): number | undefined;
}

interface Serving {
  readonly stream: StreamId;
  readonly caller: PluginId;
  readonly source: StreamSource;
  stopWatching: Cancel | undefined;
  cursor: StreamVersion | null;
  credit: number;
  pumping: boolean;
}

const PUMP_BATCH = 64;

/** The SERVING half: opens, credit, close and the pump that turns credit into items. */
export class StreamServer {
  private readonly open = new Map<string, Serving>();

  constructor(
    private readonly link: StreamLink,
    private readonly caps: Caps,
    private readonly sources: Readonly<Record<string, StreamSource>>,
    private readonly limits: BusLimits,
  ) {}

  onOpen(frame: StreamOpenFrame): void {
    const source = this.sources[frame.topic];
    if (source === undefined) {
      this.end(frame.stream, fail('unknown-method').error);
      return;
    }
    if (this.open.has(frame.stream)) {
      this.end(frame.stream, fail('conflict').error);
      return;
    }
    if (!this.caps.take(frame.caller)) {
      this.end(frame.stream, fail('busy').error);
      return;
    }
    const serving: Serving = {
      stream: frame.stream,
      caller: frame.caller,
      source,
      stopWatching: undefined,
      cursor: null,
      credit: Math.min(frame.window, this.limits.maxStreamWindow),
      pumping: false,
    };
    this.open.set(frame.stream, serving);
    serving.stopWatching = source.watch(() => this.pump(serving));
    const start = source.start(frame.from, frame.caller);
    if (start.kind === 'reset') {
      const reset: StreamFrame = {
        t: 'stream-reset',
        stream: frame.stream,
        version: start.version,
        page: start.page,
        more: start.more,
      };
      const size = this.link.measure(reset);
      if (size === undefined || size > this.limits.maxResetPageBytes) {
        this.finish(serving, fail('too-large').error);
        return;
      }
      this.link.send(reset, 'hold');
      serving.cursor = start.version;
    } else serving.cursor = start.after;
    this.pump(serving);
  }

  onCredit(stream: string, n: number): void {
    const serving = this.open.get(stream);
    if (serving === undefined) return;
    serving.credit = Math.min(serving.credit + n, this.limits.maxStreamWindow);
    this.pump(serving);
  }

  onClose(stream: string): void {
    const serving = this.open.get(stream);
    if (serving !== undefined) this.release(serving);
  }

  /** The transport can take frames again: every stream with credit tries again. */
  pumpAll(): void {
    for (const serving of [...this.open.values()]) this.pump(serving);
  }

  closeAll(): void {
    for (const serving of [...this.open.values()]) this.release(serving);
  }

  private pump(serving: Serving): void {
    if (serving.pumping || !this.open.has(serving.stream)) return;
    serving.pumping = true;
    try {
      while (serving.credit > 0) {
        const items = serving.source.read(serving.cursor, Math.min(serving.credit, PUMP_BATCH));
        if (items.length === 0) return;
        for (const item of items) {
          const frame: StreamFrame = {
            t: 'stream-item',
            stream: serving.stream,
            version: item.version,
            body: item.body,
          };
          const size = this.link.measure(frame);
          if (size === undefined || size > this.limits.maxFrameBytes) {
            this.finish(serving, fail('too-large').error);
            return;
          }
          if (this.link.send(frame, 'drop') !== 'sent') return;
          serving.cursor = item.version;
          serving.credit -= 1;
        }
      }
    } finally {
      serving.pumping = false;
    }
  }

  private finish(serving: Serving, error: BusError): void {
    this.release(serving);
    this.end(serving.stream, error);
  }

  private end(stream: string, error: BusError): void {
    this.link.send({ t: 'stream-end', stream: stream as StreamId, error }, 'hold');
  }

  private release(serving: Serving): void {
    serving.stopWatching?.();
    this.open.delete(serving.stream);
    this.caps.release(serving.caller);
  }
}

interface Following {
  readonly caller: PluginId;
  readonly listener: StreamListener<BusPayload, BusPayload>;
  readonly window: number;
  last: StreamVersion | null;
  /** Items taken since credit was last granted. */
  spent: number;
}

/** The FOLLOWING half: mints ids, drops what it already holds, and grants credit as it consumes. */
export class StreamFollower {
  private readonly open = new Map<string, Following>();
  private next = 0;

  constructor(
    private readonly link: StreamLink,
    private readonly caps: Caps,
    private readonly limits: BusLimits,
  ) {}

  /** Opens (or resumes, with `from`) one stream. The returned cancel sends `stream-close` and ends events for good. */
  follow(
    caller: PluginId,
    topic: string,
    from: StreamFrom,
    listener: StreamListener<BusPayload, BusPayload>,
    forwardName?: string,
  ): Cancel {
    if (!this.caps.take(caller)) {
      deliver(listener, { kind: 'end', error: fail('busy').error });
      return () => undefined;
    }
    this.next += 1;
    const raw = `s${this.next}`;
    const stream = (forwardName === undefined ? raw : prefixed(forwardName, raw)) as StreamId;
    const window = this.limits.maxStreamWindow;
    this.open.set(stream, { caller, listener, window, last: from === 'none' ? null : from, spent: 0 });
    this.link.send({ t: 'stream-open', stream, caller, topic, from, window }, 'hold');
    return () => {
      const following = this.open.get(stream);
      if (following === undefined) return;
      this.forget(stream, following);
      this.link.send({ t: 'stream-close', stream }, 'hold');
    };
  }

  onItem(stream: string, version: StreamVersion, body: BusPayload): void {
    const following = this.open.get(stream);
    if (following === undefined) return;
    // The server spent one credit on this item whether or not we keep it, so it is counted either way.
    this.spend(stream, following);
    const last = following.last;
    if (last !== null && last.epoch === version.epoch && version.seq <= last.seq) return;
    following.last = version;
    deliver(following.listener, { kind: 'item', version, body });
  }

  onReset(stream: string, version: StreamVersion, page: BusPayload, more: boolean): void {
    const following = this.open.get(stream);
    if (following === undefined) return;
    following.last = version;
    deliver(following.listener, { kind: 'reset', version, page, more });
  }

  onEnd(stream: string, error: BusError | undefined): void {
    const following = this.open.get(stream);
    if (following === undefined) return;
    this.forget(stream, following);
    deliver(following.listener, error === undefined ? { kind: 'end' } : { kind: 'end', error });
  }

  /** The bus is over: every follower hears one `end` with `closed`. */
  closeAll(): void {
    for (const stream of [...this.open.keys()]) this.onEnd(stream, fail('closed').error);
  }

  private spend(stream: string, following: Following): void {
    following.spent += 1;
    if (following.spent < following.window / 2) return;
    this.link.send({ t: 'stream-credit', stream: stream as StreamId, n: following.spent }, 'hold');
    following.spent = 0;
  }

  private forget(stream: string, following: Following): void {
    this.open.delete(stream);
    this.caps.release(following.caller);
  }
}

/** A listener that throws is its own bug: it never reaches the bus's own state. */
function deliver(listener: StreamListener<BusPayload, BusPayload>, event: StreamEvent<BusPayload, BusPayload>): void {
  try {
    listener(event);
  } catch {
    // swallowed on purpose: the follower's code must not be able to break the engine's bookkeeping
  }
}
