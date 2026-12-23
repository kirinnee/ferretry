import {
  allowedCallHeaders,
  type PluginCallHeaders,
  type PluginClient,
  type PluginConditionalInit,
  type PluginSocketListeners,
} from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { DaemonCallError } from '../client/transport.ts';

/** The data-only client door. A frame receives one instance, bound by its parent to one daemon. */
export type ClientMessage =
  | {
      readonly kind: 'request';
      readonly id: number;
      readonly method: string;
      readonly path: string;
      readonly route?: string;
      readonly params?: Readonly<Record<string, string>>;
      readonly conditional?: { readonly ifNoneMatch?: string };
      readonly query?: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly headers?: PluginCallHeaders;
      readonly quiet?: boolean;
    }
  | { readonly kind: 'cancel'; readonly id: number }
  | { readonly kind: 'listen' | 'unlisten'; readonly event: string }
  | {
      readonly kind: 'socket-open';
      readonly id: number;
      readonly key: string;
      readonly params: Readonly<Record<string, string>>;
      readonly query?: Readonly<Record<string, string>>;
    }
  | { readonly kind: 'socket-send'; readonly id: number; readonly frame: string | Uint8Array }
  | { readonly kind: 'socket-close'; readonly id: number; readonly code?: number; readonly reason?: string }
  | { readonly kind: 'feed-listen' | 'feed-unlisten' };

const AnswerSchema = z.union([
  z.strictObject({
    kind: z.literal('response'),
    id: z.number().int().nonnegative(),
    status: z.number().int().min(0).max(599),
    body: z.unknown(),
    etag: z.string().max(2048).optional(),
  }),
  z.strictObject({ kind: z.literal('event'), event: z.string().max(128), payload: z.unknown() }),
  z.strictObject({ kind: z.literal('socket'), id: z.number().int().nonnegative(), event: z.literal('open') }),
  z.strictObject({
    kind: z.literal('socket'),
    id: z.number().int().nonnegative(),
    event: z.literal('frame'),
    frame: z.union([z.string(), z.instanceof(Uint8Array)]),
  }),
  z.strictObject({
    kind: z.literal('socket'),
    id: z.number().int().nonnegative(),
    event: z.literal('close'),
    reason: z.string().max(200),
    code: z.number().int().optional(),
    refusal: z.strictObject({ status: z.number().int(), body: z.unknown() }).optional(),
  }),
  z.strictObject({ kind: z.literal('feed'), live: z.boolean() }),
]);

/** Substitute only path segments. Validation in the parent remains the authority. */
function routePath(route: string, params: Readonly<Record<string, string>> = {}): { method: string; path: string } {
  const parsed = /^([A-Z]+) (\/[^\s]*)$/u.exec(route);
  if (parsed === null) throw new TypeError('A plugin call needs a method and an absolute path.');
  const path = (parsed[2] as string).replace(/:([A-Za-z][A-Za-z0-9_]*)/gu, (_, name: string) => {
    const value = params[name];
    if (value === undefined || value === '.' || value === '..' || value.includes('/'))
      throw new TypeError(`The route needs a valid parameter "${name}".`);
    return encodeURIComponent(value);
  });
  return { method: parsed[1] as string, path };
}

type Answer = { readonly status: number; readonly body: unknown; readonly etag?: string };
type Pending = {
  readonly resolve: (answer: Answer) => void;
  readonly reject: (reason: unknown) => void;
  readonly clean: () => void;
};

/**
 * The mandatory PluginClient surface, shared by built-in halves and added halves running in a frame.
 * No daemon address, session or device key enters this object. Optional capabilities are absent until the host
 * supplies their protocol; callers can use the same feature detection as they do with a CLI client.
 */
export function createPortClient(
  send: (message: ClientMessage) => void,
  options: { readonly compiled?: boolean } = {},
): {
  readonly client: PluginClient;
  readonly receive: (raw: unknown) => void;
  readonly close: () => void;
} {
  let closed = false;
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let nextSocket = 0;
  const sockets = new Map<number, { readonly listeners: PluginSocketListeners; readonly end: () => void }>();
  let feedLive = false;
  const feedListeners = new Set<(live: boolean) => void>();
  const gone = (): DaemonCallError => new DaemonCallError(0, 'plugin_frame_closed', 'This plugin view has closed.');

  const request = (
    route: string,
    init: Parameters<PluginClient['call']>[1] = {},
    conditional?: PluginConditionalInit,
  ): Promise<Answer> => {
    if (closed) return Promise.reject(gone());
    if (init.signal?.aborted === true) return Promise.reject(init.signal.reason);
    return new Promise((resolve, reject) => {
      const { method, path } = routePath(route, init.params);
      const id = nextId++;
      const signal = init.signal;
      const abort = (): void => {
        pending.delete(id);
        clean();
        reject(signal?.reason);
        try {
          send({ kind: 'cancel', id });
        } catch {
          /* The port may have closed with the view. */
        }
      };
      const clean = (): void => signal?.removeEventListener('abort', abort);
      pending.set(id, { resolve, reject, clean });
      signal?.addEventListener('abort', abort, { once: true });
      try {
        const headers = allowedCallHeaders(init.headers);
        send({
          kind: 'request',
          id,
          method,
          path,
          ...(options.compiled === true
            ? {
                route,
                params: init.params ?? {},
                ...(conditional === undefined
                  ? {}
                  : {
                      conditional:
                        conditional.ifNoneMatch === undefined ? {} : { ifNoneMatch: conditional.ifNoneMatch },
                    }),
              }
            : {}),
          ...(init.query === undefined ? {} : { query: init.query }),
          ...(init.body === undefined ? {} : { body: init.body }),
          ...(headers === undefined ? {} : { headers }),
          ...(init.quiet === undefined ? {} : { quiet: init.quiet }),
        });
      } catch (error) {
        pending.delete(id);
        clean();
        reject(error);
      }
    });
  };

  const checked = async (route: string, init?: Parameters<PluginClient['call']>[1]): Promise<Answer> => {
    const answer = await request(route, init);
    if (answer.status === 0 || answer.status >= 400) {
      const detail = answer.body as { readonly code?: unknown; readonly error?: unknown } | null;
      throw new DaemonCallError(
        answer.status,
        typeof detail?.code === 'string' ? detail.code : `http_${answer.status}`,
        typeof detail?.error === 'string' ? detail.error : 'The request did not complete.',
        answer.body,
      );
    }
    return answer;
  };

  const client: PluginClient = {
    call: async <T>(route: string, init?: Parameters<PluginClient['call']>[1]) =>
      (await checked(route, init)).body as T,
    callWithStatus: async <T>(route: string, init?: Parameters<PluginClient['call']>[1]) => {
      const answer = await checked(route, init);
      return { status: answer.status, body: answer.body as T };
    },
    subscribe: (event, listener) => {
      if (closed) return () => undefined;
      const schema = event.schema;
      if (typeof schema?.safeParse !== 'function')
        throw new TypeError('A plugin event subscription needs a payload schema.');
      const heard = (payload: unknown): void => {
        const parsed = schema.safeParse(payload);
        if (parsed.success) listener(parsed.data);
      };
      let set = listeners.get(event.name);
      if (set === undefined) {
        set = new Set();
        listeners.set(event.name, set);
      }
      const first = set.size === 0;
      set.add(heard);
      try {
        if (first) send({ kind: 'listen', event: event.name });
      } catch (error) {
        set.delete(heard);
        if (set.size === 0) listeners.delete(event.name);
        throw error;
      }
      return () => {
        if (!set.delete(heard) || set.size > 0) return;
        listeners.delete(event.name);
        send({ kind: 'unlisten', event: event.name });
      };
    },
  };

  if (options.compiled === true) {
    client.socket = (key, params, socketListeners, query) => {
      let done = false;
      if (closed) {
        queueMicrotask(() => socketListeners.onClose(gone().message));
        return { send: () => undefined, close: () => undefined };
      }
      const id = nextSocket++;
      // `confirm` stays here: a frame cannot say a person pressed anything, so it never crosses.
      sockets.set(id, {
        listeners: socketListeners,
        end: () => {
          done = true;
        },
      });
      send({ kind: 'socket-open', id, key, params, ...(query === undefined ? {} : { query }) });
      return {
        send: frame => {
          if (!done) send({ kind: 'socket-send', id, frame });
        },
        close: (code, reason) => {
          if (done) return;
          done = true;
          sockets.delete(id);
          send({
            kind: 'socket-close',
            id,
            ...(code === undefined ? {} : { code }),
            ...(reason === undefined ? {} : { reason }),
          });
        },
      };
    };
    client.feed = {
      isLive: () => feedLive,
      subscribeLive: listener => {
        if (closed) return () => undefined;
        feedListeners.add(listener);
        if (feedListeners.size === 1) send({ kind: 'feed-listen' });
        return () => {
          if (!feedListeners.delete(listener) || feedListeners.size > 0 || closed) return;
          feedLive = false;
          send({ kind: 'feed-unlisten' });
        };
      },
    };
  }

  if (options.compiled === true)
    client.conditional = async (route, params, init = {}) => {
      const answer = await request(
        route,
        {
          params,
          query: init.query,
          headers: init.headers,
          ...(init.quiet === undefined ? {} : { quiet: init.quiet }),
          ...(init.signal === undefined ? {} : { signal: init.signal }),
        },
        init,
      );
      if (answer.status === 304) return { status: 304, ...(answer.etag === undefined ? {} : { etag: answer.etag }) };
      if (answer.status !== 200) {
        const detail = answer.body as { readonly code?: unknown; readonly error?: unknown } | null;
        throw new DaemonCallError(
          answer.status,
          typeof detail?.code === 'string' ? detail.code : `http_${answer.status}`,
          typeof detail?.error === 'string' ? detail.error : 'The request did not complete.',
          answer.body,
        );
      }
      return { status: 200, body: answer.body, ...(answer.etag === undefined ? {} : { etag: answer.etag }) };
    };

  return {
    client,
    receive: raw => {
      if (closed) return;
      const parsed = AnswerSchema.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.kind === 'response') {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        waiting?.clean();
        waiting?.resolve(message);
      } else if (message.kind === 'socket') {
        const socket = sockets.get(message.id);
        if (socket === undefined) return;
        if (message.event === 'open') socket.listeners.onOpen?.();
        else if (message.event === 'frame') socket.listeners.onFrame(message.frame);
        else {
          sockets.delete(message.id);
          socket.end();
          socket.listeners.onClose(message.reason, message.code, message.refusal);
        }
      } else if (message.kind === 'feed') {
        feedLive = message.live;
        for (const hear of [...feedListeners]) hear(message.live);
      } else {
        for (const hear of [...(listeners.get(message.event) ?? [])]) hear(message.payload);
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      for (const name of listeners.keys()) {
        try {
          send({ kind: 'unlisten', event: name });
        } catch {
          /* The port may already be gone. */
        }
      }
      for (const [id, socket] of sockets) {
        socket.end();
        socket.listeners.onClose(gone().message);
        try {
          send({ kind: 'socket-close', id });
        } catch {
          /* The port may already be gone. */
        }
      }
      sockets.clear();
      feedListeners.clear();
      for (const set of listeners.values()) set.clear();
      listeners.clear();
      for (const [id, waiting] of pending) {
        waiting.clean();
        waiting.reject(gone());
        try {
          send({ kind: 'cancel', id });
        } catch {
          /* Local calls still settle when their parent port has already gone. */
        }
      }
      pending.clear();
    },
  };
}
