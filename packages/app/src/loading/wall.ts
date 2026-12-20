import { allowedCallHeaders, type PluginCallHeaders } from '@ferretry/kernel/manifest';
import { isFetchedMethod, isOwnEvent, MAX_FETCHED_BODY_CHARS, ownPath, ownQuery } from './path-guard.ts';
import { type Described, FromFrameSchema, type ToFrame } from './wall-wire.ts';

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
}

/** Requests one frame may have in flight at once, and events it may listen to. */
const MAX_IN_FLIGHT = 32;
const MAX_LISTENS = 16;

const REFUSED = { status: 0, body: { code: 'plugin_request_refused', error: 'This request was not sent.' } };

export class DaemonWall {
  constructor(
    readonly daemon: string,
    private readonly port: FetchedPluginPort,
  ) {}

  /** The gate for ONE frame of ONE plugin of this daemon. `send` posts to the frame's port. */
  open(pluginId: string, send: (message: ToFrame) => void, handlers: FrameHandlers): FrameGate {
    return new FrameGate(pluginId, this.port, send, handlers);
  }
}

export class FrameGate {
  readonly #listens = new Map<string, () => void>();
  #inFlight = 0;
  readonly #requests = new Map<number, AbortController>();
  #closed = false;
  #stopFeed: (() => void) | undefined;

  constructor(
    private readonly pluginId: string,
    private readonly port: FetchedPluginPort,
    private readonly send: (message: ToFrame) => void,
    private readonly handlers: FrameHandlers,
  ) {}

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
      case 'unlisten':
        this.#listens.get(message.event)?.();
        this.#listens.delete(message.event);
        if (this.#listens.size === 0) this.#stopFeed?.();
        if (this.#listens.size === 0) this.#stopFeed = undefined;
        return;
    }
  }

  async #request(message: Extract<ReturnType<typeof FromFrameSchema.parse>, { kind: 'request' }>): Promise<void> {
    const reply = (status: number, body: unknown): void => {
      if (!this.#closed) this.send({ kind: 'response', id: message.id, status, body });
    };
    const path = ownPath(this.pluginId, message.path);
    const query = message.query === undefined ? {} : ownQuery(message.query);
    if (
      path === undefined ||
      query === undefined ||
      !isFetchedMethod(message.method) ||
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
      if (text === undefined || text.length > MAX_FETCHED_BODY_CHARS) return reply(REFUSED.status, REFUSED.body);
    }
    this.#inFlight += 1;
    const controller = new AbortController();
    this.#requests.set(message.id, controller);
    try {
      const headers = allowedCallHeaders(message.headers);
      const answer = await this.port.request(this.pluginId, {
        method: message.method,
        path,
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(message.body === undefined ? {} : { body: message.body }),
        ...(headers === undefined ? {} : { headers }),
        ...(message.quiet === undefined ? {} : { quiet: message.quiet }),
        signal: controller.signal,
      });
      reply(answer.status, answer.body);
    } catch (error) {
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

  #listen(event: string): void {
    if (this.#listens.has(event) || this.#listens.size >= MAX_LISTENS) return;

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
    for (const controller of this.#requests.values()) controller.abort();
    this.#requests.clear();
    this.#stopFeed?.();
    this.#stopFeed = undefined;
    this.#listens.clear();
  }
}
