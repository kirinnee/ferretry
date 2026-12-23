import { allowedCallHeaders, type PluginCallHeaders } from '@ferretry/kernel/manifest';
import { isFetchedMethod, isOwnEvent, MAX_FETCHED_BODY_BYTES, ownPath, ownQuery } from './path-guard.ts';
import type { PluginSocket } from '@ferretry/kernel/manifest';
import { type Described, FromFrameSchema, type ToFrame } from './wall-wire.ts';
import type { CompiledAccess } from './compiled-access.ts';
import { COMPILED_REFUSED, CompiledClient } from './compiled-client.ts';
import { DaemonCallError } from '../client/transport.ts';

/**
 * THE WALL OF ONE DAEMON: the app's side of every sealed frame that runs a client half fetched from that daemon.
 *
 * A wall is made per daemon and holds the ONE port to that daemon's own session (a {@link FetchedPluginPort}); every
 * {@link FrameGate} it opens speaks through that port and no other. That is the whole of "daemon A's code cannot act on
 * daemon B": a frame has no field in which to name another daemon, another plugin, a device key or a raw session — it
 * can say only "this method, this path under my own plugin's prefix" and "tell me this event of mine", and the wall
 * decides. The frame is not believed: whatever it posts is parsed against a strict schema, then checked here.
 */

/** What the app's session to ONE daemon offers a wall: guarded requests and that daemon's event feed. */
export interface FetchedPluginPort {
  request(
    pluginId: string,
    request: {
      readonly method: string;
      readonly path: string;
      readonly query?: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly headers?: PluginCallHeaders;
      readonly signal?: AbortSignal;
      readonly quiet?: boolean;
    },
  ): Promise<{ readonly status: number; readonly body: unknown }>;
  /** The raw events of `<pluginId>.*` on this daemon's feed. Returns the way to stop listening. */
  listen(pluginId: string, listener: (event: string, payload: unknown) => void): () => void;
}

/** What a frame's gate tells the component that owns the frame. */
export interface FrameHandlers {
  readonly onDescribed: (described: Described) => void;
  readonly onFailed: (reason: string) => void;
  readonly onRendered: () => void;
  readonly onBeat: () => void;
  readonly onError: (message: string) => void;
  readonly onResize: (height: number) => void;
  /** A hook host's answer to a request the app posted; the receiver checks its shape. */
  readonly onHookResult?: (id: number, result: unknown) => void;
}

/** Requests one frame may have in flight at once, and events it may listen to. */
const MAX_IN_FLIGHT = 32;
const MAX_LISTENS = 16;
/** Sockets one frame may hold at once: pending, open and closing all count until the stream has really ended. */
const MAX_SOCKETS = 4;
const SOCKET_REFUSED = 'This app does not allow this plugin socket.';
const SOCKET_TOO_LARGE = 'This plugin socket request is too large.';
const SOCKET_WRITE_LIMIT = 'This plugin socket wrote faster than the app allows.';
const REVOKED = 'This app no longer allows this plugin request.';
/** Fixed limits, counted in BYTES: one frame, one request's maps in all, and what one socket may write in a window. */
const MAX_SOCKET_FRAME_BYTES = 1024 * 1024;
const MAX_MAP_BYTES = 16 * 1024;
const WRITE_WINDOW_MS = 1_000;
const MAX_WRITES_PER_WINDOW = 32;
const MAX_WRITE_BYTES_PER_WINDOW = 1024 * 1024;

const encoder = new TextEncoder();
const bytesOf = (value: string | Uint8Array): number =>
  typeof value === 'string' ? encoder.encode(value).length : value.byteLength;
/** The bytes of every key and value of the given maps, together. */
const mapBytes = (...maps: readonly (Readonly<Record<string, string>> | undefined)[]): number =>
  maps.reduce(
    (total, map) =>
      total + Object.entries(map ?? {}).reduce((sum, [key, value]) => sum + bytesOf(key) + bytesOf(value), 0),
    0,
  );

/** One socket of one frame, from the moment it is asked for until its stream has really ended. */
interface SocketEntry {
  raw: PluginSocket | undefined;
  /** The frame (or the app) ended it on purpose; the slot stays held until the stream confirms. */
  closing: boolean;
  writes: { readonly at: number; readonly bytes: number }[];
}

/** Rejects when `signal` aborts, so a wait that cannot be cancelled at its source stops being waited for. */
function abortable<T>(wait: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    wait.then(resolve, reject);
  });
}

const REFUSED = { status: 0, body: { code: 'plugin_request_refused', error: 'This request was not sent.' } };

export class DaemonWall {
  readonly #gates = new Set<FrameGate>();

  constructor(
    readonly daemon: string,
    private readonly port: FetchedPluginPort,
    private readonly lookupCompiled: (plugin: string) => CompiledAccess | undefined = () => undefined,
    /** The app's named reason a plugin has no compiled access (`Update the app`), when it has one. */
    private readonly lookupRefusal: (plugin: string) => string | undefined = () => undefined,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The signed list changed: every frame whose admission no longer holds is ended now. */
  revalidate(): void {
    for (const gate of [...this.#gates]) gate.revalidate();
  }

  /** The gate for ONE frame of ONE plugin of this daemon. `send` posts to the frame's port. */
  open(pluginId: string, send: (message: ToFrame) => void, handlers: FrameHandlers): FrameGate {
    const gate = new FrameGate(
      pluginId,
      this.port,
      send,
      handlers,
      () => this.lookupCompiled(pluginId),
      () => this.lookupRefusal(pluginId),
      this.clock,
      () => this.#gates.delete(gate),
    );
    this.#gates.add(gate);
    return gate;
  }

  compiled(pluginId: string): boolean {
    return this.lookupCompiled(pluginId) !== undefined;
  }
}

export class FrameGate {
  readonly #listens = new Map<string, () => void>();
  #inFlight = 0;
  readonly #requests = new Map<number, AbortController>();
  #closed = false;
  #stopFeed: (() => void) | undefined;
  readonly #compiled: CompiledClient;
  readonly #sockets = new Map<number, SocketEntry>();
  #revoked = false;
  #stopLive: (() => void) | undefined;

  constructor(
    private readonly pluginId: string,
    private readonly port: FetchedPluginPort,
    private readonly send: (message: ToFrame) => void,
    private readonly handlers: FrameHandlers,
    lookupCompiled: () => CompiledAccess | undefined = () => undefined,
    lookupRefusal: () => string | undefined = () => undefined,
    private readonly clock: () => number = Date.now,
    private readonly onGone: () => void = () => undefined,
  ) {
    this.#compiled = new CompiledClient(lookupCompiled, lookupRefusal);
  }

  /** One message from the frame's port. Anything that is not a message of the schema is dropped. */
  receive(raw: unknown): void {
    if (this.#closed) return;
    const parsed = FromFrameSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.kind) {
      case 'described':
        this.handlers.onDescribed(message.described);
        return;
      case 'failed':
        this.handlers.onFailed(message.reason);
        return;
      case 'rendered':
        this.handlers.onRendered();
        return;
      case 'beat':
        this.handlers.onBeat();
        return;
      case 'error':
        this.handlers.onError(message.message);
        return;
      case 'resize':
        this.handlers.onResize(message.height);
        return;
      case 'request':
        void this.#request(message);
        return;
      case 'cancel':
        this.#requests.get(message.id)?.abort();
        return;
      case 'listen':
        this.#listen(message.event);
        return;
      case 'socket-open':
        this.#socketOpen(message);
        return;
      case 'socket-send':
        this.#socketSend(message.id, message.frame);
        return;
      case 'socket-close': {
        const entry = this.#sockets.get(message.id);
        // The slot is held until the stream says it has ended; only then is it free for another.
        if (entry === undefined || entry.closing) return;
        entry.closing = true;
        entry.raw?.close(message.code, message.reason);
        return;
      }
      case 'hook-result':
        this.handlers.onHookResult?.(message.id, message.result);
        return;
      case 'feed-listen':
        this.#feedListen();
        return;
      case 'feed-unlisten':
        this.#stopLive?.();
        this.#stopLive = undefined;
        return;
      case 'unlisten':
        this.#listens.get(message.event)?.();
        this.#listens.delete(message.event);
        if (this.#listens.size === 0) this.#stopFeed?.();
        if (this.#listens.size === 0) this.#stopFeed = undefined;
        return;
    }
  }

  async #request(message: Extract<ReturnType<typeof FromFrameSchema.parse>, { kind: 'request' }>): Promise<void> {
    const reply = (status: number, body: unknown, etag?: string): void => {
      if (!this.#closed)
        this.send({ kind: 'response', id: message.id, status, body, ...(etag === undefined ? {} : { etag }) });
    };
    const path = ownPath(this.pluginId, message.path);
    const query = message.query === undefined ? {} : ownQuery(message.query);
    if (
      (message.route === undefined && path === undefined) ||
      query === undefined ||
      (message.route === undefined && !isFetchedMethod(message.method)) ||
      this.#requests.has(message.id) ||
      this.#inFlight >= MAX_IN_FLIGHT
    )
      return reply(REFUSED.status, REFUSED.body);
    if (message.body !== undefined) {
      let text: string | undefined;
      try {
        text = JSON.stringify(message.body);
      } catch {
        text = undefined;
      }
      if (text === undefined || bytesOf(text) > MAX_FETCHED_BODY_BYTES) return reply(REFUSED.status, REFUSED.body);
    }
    if (mapBytes(message.params, query, message.headers) > MAX_MAP_BYTES) return reply(REFUSED.status, REFUSED.body);
    this.#inFlight += 1;
    const controller = new AbortController();
    this.#requests.set(message.id, controller);
    try {
      const headers = allowedCallHeaders(message.headers);
      if (message.route !== undefined) {
        const params = message.params ?? {};
        const init = {
          ...(Object.keys(query).length === 0 ? {} : { query }),
          ...(headers === undefined ? {} : { headers }),
        };
        if (message.conditional !== undefined) {
          // A frame never says a read is a person's press, here either: every read is quiet, and the signal ends it, as for a call.
          const answer = await abortable(
            this.#compiled.conditional(message.route, params, {
              ...init,
              ...message.conditional,
              quiet: true,
              signal: controller.signal,
            }),
            controller.signal,
          );
          if (!this.#compiled.admitted()) {
            this.#refuse(reply);
            return;
          }
          reply(answer.status, 'body' in answer ? answer.body : undefined, answer.etag);
        } else {
          const answer = await this.#compiled.call(message.route, {
            ...init,
            params,
            ...(message.body === undefined ? {} : { body: message.body }),
            // A frame never says a read is a person's press: the signed shell owns that, so every read here is quiet.
            quiet: true,
            signal: controller.signal,
          });
          // Revoked while it was away: the answer is not handed over.
          if (!this.#compiled.admitted()) {
            this.#refuse(reply);
            return;
          }
          reply(answer.status, answer.body);
        }
        return;
      }
      const answer = await this.port.request(this.pluginId, {
        method: message.method,
        path: path as string,
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(message.body === undefined ? {} : { body: message.body }),
        ...(headers === undefined ? {} : { headers }),
        quiet: true,
        signal: controller.signal,
      });
      reply(answer.status, answer.body);
    } catch (error) {
      if (message.route !== undefined && !this.#compiled.admitted()) {
        this.#refuse(reply);
        return;
      }
      if (message.route !== undefined && error instanceof DaemonCallError && error.body !== undefined) {
        reply(error.status, error.body);
        return;
      }
      if (message.route !== undefined && error instanceof DaemonCallError && error.code === COMPILED_REFUSED) {
        // The app's own sentence (it may say "Update the app"), never text the frame or the daemon supplied.
        reply(0, { code: COMPILED_REFUSED, error: error.message.slice(0, 200) });
        return;
      }
      const status = (error as { readonly status?: unknown } | null)?.status;
      const code = (error as { readonly code?: unknown } | null)?.code;
      reply(typeof status === 'number' ? status : 0, {
        code: typeof code === 'string' ? code.slice(0, 64) : 'plugin_request_failed',
        error: 'The request did not complete.',
      });
    } finally {
      this.#requests.delete(message.id);
      this.#inFlight -= 1;
    }
  }

  /** The reply a request gets once its access is gone: the app's own sentence, never the daemon's answer. */
  #refuse(reply: (status: number, body: unknown) => void): void {
    reply(0, { code: COMPILED_REFUSED, error: (this.#compiled.reason() ?? REVOKED).slice(0, 200) });
  }

  /** The signed list moved on: if this frame's admission no longer holds, end everything it was admitted for, now. */
  revalidate(): void {
    if (this.#closed || this.#revoked || !this.#compiled.wasAdmitted() || this.#compiled.admitted()) return;
    this.#revoked = true;
    const why = (this.#compiled.reason() ?? REVOKED).slice(0, 200);
    for (const controller of this.#requests.values()) controller.abort();
    for (const [id, entry] of this.#sockets)
      if (!entry.closing) this.send({ kind: 'socket', id, event: 'close', reason: why, code: 1008 });
    this.#sockets.clear();
    this.#compiled.close();
    this.#listens.clear();
    this.#stopLive = undefined;
  }

  #socketOpen(message: Extract<ReturnType<typeof FromFrameSchema.parse>, { kind: 'socket-open' }>): void {
    const refuse = (reason: string): void => {
      if (!this.#closed) this.send({ kind: 'socket', id: message.id, event: 'close', reason, code: 1008 });
    };
    if (this.#sockets.has(message.id)) return;
    // The wire schema already bounded the map's keys and values; `mapBytes` bounds it in all.
    const { query } = message;
    if (this.#sockets.size >= MAX_SOCKETS) {
      refuse(SOCKET_REFUSED);
      return;
    }
    if (mapBytes(message.params, query) > MAX_MAP_BYTES) {
      refuse(SOCKET_TOO_LARGE);
      return;
    }
    // Every callback below belongs to THIS entry: once its slot is freed (or taken by another stream of the same id),
    // nothing it says reaches the frame.
    const entry: SocketEntry = { raw: undefined, closing: false, writes: [] };
    const mine = (): boolean => this.#sockets.get(message.id) === entry && !this.#closed;
    this.#sockets.set(message.id, entry);
    try {
      const raw = this.#compiled.socket(
        message.key,
        message.params,
        {
          onOpen: () => {
            if (mine() && !entry.closing) this.send({ kind: 'socket', id: message.id, event: 'open' });
          },
          onFrame: frame => {
            if (mine() && !entry.closing) this.send({ kind: 'socket', id: message.id, event: 'frame', frame });
          },
          onClose: (reason, code, refusal) => {
            // The stream has really ended: only now is its slot free. The frame is told once, unless it ended it itself.
            const told = mine() && !entry.closing;
            if (this.#sockets.get(message.id) === entry) this.#sockets.delete(message.id);
            if (!told) return;
            this.send({
              kind: 'socket',
              id: message.id,
              event: 'close',
              reason: reason.slice(0, 200),
              ...(code === undefined ? {} : { code }),
              ...(refusal === undefined ? {} : { refusal }),
            });
          },
        },
        query,
      );
      if (this.#sockets.get(message.id) === entry) entry.raw = raw;
    } catch (error) {
      if (this.#sockets.get(message.id) === entry) this.#sockets.delete(message.id);
      refuse(error instanceof DaemonCallError && error.code === COMPILED_REFUSED ? error.message : SOCKET_REFUSED);
    }
  }

  #socketSend(id: number, frame: string | Uint8Array): void {
    const entry = this.#sockets.get(id);
    if (entry?.raw === undefined || entry.closing) return;
    const bytes = bytesOf(frame);
    if (bytes > MAX_SOCKET_FRAME_BYTES) return;
    // Fixed limits instead of a flow-control protocol: what one socket may write in a window. Over it, THAT socket ends.
    const now = this.clock();
    entry.writes = entry.writes.filter(write => now - write.at < WRITE_WINDOW_MS);
    const total = entry.writes.reduce((sum, write) => sum + write.bytes, 0);
    if (entry.writes.length >= MAX_WRITES_PER_WINDOW || total + bytes > MAX_WRITE_BYTES_PER_WINDOW) {
      entry.closing = true;
      entry.raw.close(1008, 'write_limit');
      this.send({ kind: 'socket', id, event: 'close', reason: SOCKET_WRITE_LIMIT, code: 1008 });
      return;
    }
    entry.writes.push({ at: now, bytes });
    entry.raw.send(frame);
  }

  #feedListen(): void {
    if (this.#stopLive !== undefined) return;
    try {
      this.#stopLive = this.#compiled.feed(live => {
        if (!this.#closed) this.send({ kind: 'feed', live });
      });
    } catch {
      /* A plugin the app no longer admits hears nothing more. */
    }
  }

  #listen(event: string): void {
    if (this.#listens.has(event) || this.#listens.size >= MAX_LISTENS) return;
    if (this.#compiled.wasAdmitted()) {
      try {
        this.#listens.set(
          event,
          this.#compiled.subscribe(event, payload => {
            if (!this.#closed && this.#listens.has(event)) this.send({ kind: 'event', event, payload });
          }),
        );
      } catch {
        /* A missing or no longer admitted compiled event is not subscribed. */
      }
      return;
    }
    if (!isOwnEvent(this.pluginId, event)) return;
    this.#listens.set(event, () => undefined);
    // One feed subscription for the plugin; the gate hands the frame only the events it asked for.
    this.#stopFeed ??= this.port.listen(this.pluginId, (name, payload) => {
      if (!this.#closed && this.#listens.has(name)) this.send({ kind: 'event', event: name, payload });
    });
  }

  /** The frame is gone: nothing more is heard, sent or listened to. */
  close(): void {
    this.#closed = true;
    this.onGone();
    this.#compiled.close();
    this.#sockets.clear();
    this.#stopLive = undefined;
    for (const controller of this.#requests.values()) controller.abort();
    this.#requests.clear();
    this.#stopFeed?.();
    this.#stopFeed = undefined;
    this.#listens.clear();
  }
}
