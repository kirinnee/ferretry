import type {
  PluginClient,
  PluginConditionalAnswer,
  PluginConditionalInit,
  PluginFeed,
  PluginSocket,
  PluginSocketListeners,
} from '@ferretry/kernel/manifest';
import { DaemonCallError } from '../client/transport.ts';
import type { CompiledAccess } from './compiled-access.ts';

export const COMPILED_REFUSED = 'compiled_plugin_refused';

const refused = (why?: string): DaemonCallError =>
  new DaemonCallError(0, COMPILED_REFUSED, why ?? 'This app does not allow this plugin request.');

/**
 * A frame's compiled-contract door. The lookup is the parent's current signed-list verdict, never data supplied
 * by the frame. The underlying client is already bound to exactly one daemon and still checks inventory/grants.
 */
export class CompiledClient {
  #closed = false;
  readonly #stops = new Set<() => void>();

  /** `why`: the app's own sentence for a refusal that has a named cause (an app that must be updated), else the generic one. */
  /** The revision this client was admitted under, or `undefined` when it was admitted for nothing (it then refuses everything). */
  readonly #admitted: string | undefined;

  constructor(
    private readonly lookup: () => CompiledAccess | undefined,
    private readonly why: () => string | undefined = () => undefined,
  ) {
    const first = lookup();
    this.#admitted = first === undefined ? undefined : (first.revision ?? '');
  }

  /** The authority in force NOW, only while it is still the revision this client was admitted under. */
  #current(): CompiledAccess | undefined {
    if (this.#closed || this.#admitted === undefined) return undefined;
    const known = this.lookup();
    return known !== undefined && (known.revision ?? '') === this.#admitted ? known : undefined;
  }

  /** Whether this client may still act: not closed, and the signed list still names the revision it was admitted under. */
  admitted(): boolean {
    return this.#current() !== undefined;
  }

  /** Whether this client was admitted for any revision at all (a frame loaded without compiled authority never gets it later). */
  wasAdmitted(): boolean {
    return this.#admitted !== undefined;
  }

  /** The app's own sentence for why it may not (an app that must be updated), when it has one. */
  reason(): string | undefined {
    return this.why();
  }

  #access(): CompiledAccess {
    const known = this.#current();
    if (known === undefined) throw refused(this.why());
    return known;
  }

  async call(route: string, init?: Parameters<PluginClient['call']>[1]): Promise<{ status: number; body: unknown }> {
    const access = this.#access();
    if (!access.routes.has(route)) throw refused();
    if (access.client.callWithStatus !== undefined) return access.client.callWithStatus(route, init);
    return { status: 200, body: await access.client.call(route, init) };
  }

  conditional(
    route: string,
    params: Readonly<Record<string, string>>,
    init?: PluginConditionalInit,
  ): Promise<PluginConditionalAnswer> {
    const access = this.#access();
    if (!access.routes.has(route) || !route.startsWith('GET ') || access.client.conditional === undefined)
      throw refused();
    return access.client.conditional(route, params, init);
  }

  subscribe(name: string, listener: (payload: unknown) => void): () => void {
    const access = this.#access();
    const event = access.events.get(name);
    if (event === undefined) throw refused();
    const stop = access.client.subscribe(event, payload => {
      if (this.#current()?.events.has(name) === true) listener(payload);
    });
    const cancel = (): void => {
      if (this.#stops.delete(cancel)) stop();
    };
    this.#stops.add(cancel);
    return cancel;
  }

  socket(
    key: string,
    params: Readonly<Record<string, string>>,
    listeners: PluginSocketListeners,
    query?: Readonly<Record<string, string>>,
  ): PluginSocket {
    const access = this.#access();
    if (!access.sockets.has(key) || access.client.socket === undefined) throw refused();
    let ended = false;
    let finished = false;
    let raw: PluginSocket | undefined;
    const cancel = (): void => {
      if (this.#stops.delete(cancel)) raw?.close();
      ended = true;
    };
    raw = access.client.socket(
      key,
      params,
      {
        ...(listeners.confirm === undefined ? {} : { confirm: listeners.confirm }),
        ...(listeners.extra === undefined ? {} : { extra: listeners.extra }),
        ...(listeners.moves === undefined ? {} : { moves: listeners.moves }),
        onOpen: () => {
          if (!ended && !this.#closed) listeners.onOpen?.();
        },
        onFrame: frame => {
          if (ended || this.#closed) return;
          if (this.#current()?.sockets.has(key) !== true) {
            cancel();
            return;
          }
          listeners.onFrame(frame);
        },
        onClose: (reason, code, refusal) => {
          ended = true;
          finished = true;
          this.#stops.delete(cancel);
          if (!this.#closed) listeners.onClose(reason, code, refusal);
        },
      },
      query,
    );
    // A revoke that arrived before the transport handed its socket back could only mark it ended: close it now.
    if (ended && !finished) raw.close();
    else if (!ended) this.#stops.add(cancel);
    return {
      send: frame => {
        if (ended || this.#closed) return;
        if (this.#current()?.sockets.has(key) !== true) {
          cancel();
          return;
        }
        raw?.send(frame);
      },
      close: (code, reason) => {
        if (ended) return;
        ended = true;
        this.#stops.delete(cancel);
        raw?.close(code, reason);
      },
    };
  }

  /**
   * The event feed's liveness, the one piece of shared context a frame hears. The listener is told the current state at
   * once and on every change; with no feed on the client it hears `false` once.
   */
  feed(listener: (live: boolean) => void): () => void {
    const access = this.#access();
    const feed: PluginFeed | undefined = access.client.feed;
    if (feed === undefined) {
      listener(false);
      return () => undefined;
    }
    listener(feed.isLive());
    const stop = feed.subscribeLive(live => {
      if (this.#current() !== undefined) listener(live);
    });
    const cancel = (): void => {
      if (this.#stops.delete(cancel)) stop();
    };
    this.#stops.add(cancel);
    return cancel;
  }

  /** A frame's destruction ends every live contribution from this client exactly once. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const stop of [...this.#stops]) stop();
    this.#stops.clear();
  }
}
