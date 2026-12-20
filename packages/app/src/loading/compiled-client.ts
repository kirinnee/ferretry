import type {
  PluginClient,
  PluginConditionalAnswer,
  PluginConditionalInit,
  PluginSocket,
  PluginSocketListeners,
} from '@ferretry/kernel/manifest';
import { DaemonCallError } from '../client/transport.ts';
import type { CompiledAccess } from './compiled-access.ts';

const refused = (): DaemonCallError =>
  new DaemonCallError(0, 'compiled_plugin_refused', 'This app does not allow this plugin request.');

/**
 * A frame's compiled-contract door. The lookup is the parent's current signed-list verdict, never data supplied
 * by the frame. The underlying client is already bound to exactly one daemon and still checks inventory/grants.
 */
export class CompiledClient {
  #closed = false;
  readonly #stops = new Set<() => void>();

  constructor(private readonly lookup: () => CompiledAccess | undefined) {}

  #access(): CompiledAccess {
    const known = this.#closed ? undefined : this.lookup();
    if (known === undefined) throw refused();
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
      if (!this.#closed && this.lookup()?.events.has(name) === true) listener(payload);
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
        onOpen: () => {
          if (!ended && !this.#closed) listeners.onOpen?.();
        },
        onFrame: frame => {
          if (ended || this.#closed) return;
          if (this.lookup()?.sockets.has(key) !== true) {
            cancel();
            return;
          }
          listeners.onFrame(frame);
        },
        onClose: (reason, code, refusal) => {
          ended = true;
          this.#stops.delete(cancel);
          if (!this.#closed) listeners.onClose(reason, code, refusal);
        },
      },
      query,
    );
    if (!ended) this.#stops.add(cancel);
    return {
      send: frame => {
        if (ended || this.#closed) return;
        if (this.lookup()?.sockets.has(key) !== true) {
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

  /** A frame's destruction ends every live contribution from this client exactly once. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const stop of [...this.#stops]) stop();
    this.#stops.clear();
  }
}
