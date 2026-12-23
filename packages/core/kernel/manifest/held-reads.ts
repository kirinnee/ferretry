import type { HeldStore, PluginCallHeaders, PluginClient } from './implement.ts';

/**
 * A POLLED READ THAT COSTS NOTHING WHEN NOTHING CHANGED. The page keeps the body each read last answered, with the
 * `etag` the daemon named it by, and asks again with that tag in `If-None-Match`: a `304` is the held body, a `200`
 * replaces it. One mechanism for every polled route (the fleet list's `conditional`), so no poller keeps a validator
 * of its own.
 *
 * WHERE THE BODY IS KEPT is a {@link HeldStore}. A route the manifest marks `keep: true` is held in the client's
 * `heldStore` (the device's, which outlives the page); every other route, and a client that names no store, is held in
 * memory for that client alone, which is per daemon: nothing outlives the page or reaches another daemon. Either way
 * the key is the exact route, parameters, query and headers. {@link peekHeld} answers the held body at once, with no
 * request, so a screen can draw before the daemon has said anything. A client without `conditional`, or an answer
 * that named no tag, is read whole every time, as before.
 */

/** How many reads one memory store keeps. A few open chats and boards each; past that the oldest reads whole. */
export const HELD_READ_LIMIT = 64;

/** The slice of the client a held read goes through. */
export type HeldReadClient = Pick<PluginClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>;

/** What one held read asks: the same `params`, `query` and allow-listed `headers` as a call. */
export interface HeldReadInit {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: PluginCallHeaders;
  /**
   * Carried to the request, never part of the key (what is held is the same read whoever asked): `quiet` keeps a read the page makes
   * on its own from opening a passkey prompt, and `signal` ends it when the screen that asked has gone.
   */
  readonly quiet?: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Epoch milliseconds from the page's own monotonic clock. This SDK file runs in the daemon, the CLI and the browser
 * and has no clock port, so it names the one clock every one of them has; a device store is given its own.
 */
const pageClock = (): number => performance.timeOrigin + performance.now();

/** The most body bytes one memory store holds (4 MiB): a few large boards must not hold the page's memory hostage. */
export const HELD_READ_BYTE_LIMIT = 4 * 1024 * 1024;

/** The bytes a held body takes once serialised (UTF-8). */
const bodyBytes = (body: unknown): number => new TextEncoder().encode(JSON.stringify(body) ?? '').byteLength;

/**
 * A memory {@link HeldStore}: bounded by row count and by total body bytes, least-recently-used (a `get` counts as use),
 * and stamping `savedAt` itself. Past either cap the oldest rows are forgotten until both hold again.
 */
export function memoryHeldStore(
  options: { readonly now?: () => number; readonly limit?: number; readonly byteLimit?: number } = {},
): HeldStore {
  const now = options.now ?? pageClock;
  const limit = options.limit ?? HELD_READ_LIMIT;
  const byteLimit = options.byteLimit ?? HELD_READ_BYTE_LIMIT;
  type Row = { readonly etag: string; readonly body: unknown; readonly savedAt: number; readonly bytes: number };
  const rows = new Map<string, Row>();
  let heldBytes = 0;
  const forget = (key: string): void => {
    const row = rows.get(key);
    if (row === undefined) return;
    heldBytes -= row.bytes;
    rows.delete(key);
  };
  return {
    async get(key) {
      const row = rows.get(key);
      if (row === undefined) return undefined;
      rows.delete(key);
      rows.set(key, row);
      return { etag: row.etag, body: row.body, savedAt: row.savedAt };
    },
    async put(key, held) {
      // The 304 path hands back the very body it got from `get`: reuse its measured size, never serialise it again.
      const prior = rows.get(key);
      const bytes = prior !== undefined && prior.body === held.body ? prior.bytes : bodyBytes(held.body);
      forget(key);
      // A body that can never fit is refused before anything else is evicted.
      if (bytes > byteLimit) return;
      rows.set(key, { ...held, savedAt: now(), bytes });
      heldBytes += bytes;
      for (const oldest of rows.keys()) {
        if (rows.size <= limit && heldBytes <= byteLimit) break;
        forget(oldest);
      }
    },
    async drop(key) {
      forget(key);
    },
    async wipe() {
      rows.clear();
      heldBytes = 0;
    },
  };
}

/** The memory store of a client that has no device store for a route: one per client, gone with it. */
const memories = new WeakMap<object, HeldStore>();

function storeFor(client: HeldReadClient, route: string): HeldStore {
  if (client.heldStore !== undefined && client.keeps?.(route) === true) return client.heldStore;
  let memory = memories.get(client);
  if (memory === undefined) {
    memory = memoryHeldStore();
    memories.set(client, memory);
  }
  return memory;
}

const keyOf = (route: string, init: HeldReadInit): string =>
  JSON.stringify([
    route,
    Object.entries(init.params ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(init.query ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(init.headers ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);

/**
 * A store is a convenience, never a gate: one that cannot be read holds nothing, and one that cannot be written costs
 * only that the next read is whole. It takes the call, not the promise, so a store that throws SYNCHRONOUSLY (an
 * IndexedDB `transaction()` on a closing database) is caught too. The answer the daemon just gave is never lost to it.
 */
async function quietly<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch {
    return undefined;
  }
}

/**
 * A `403 grant_*` refusal that says this device NO LONGER HOLDS the capability (`grant_not_granted`, …): what it held
 * for the route is not its to draw any more. `grant_step_up_required` and `unlock_required` are not that: the daemon
 * allowed the act and wants a passkey, so the held body stays until the person answers.
 */
export function isGrantRefusal(failure: unknown): boolean {
  if (typeof failure !== 'object' || failure === null) return false;
  const { status, code } = failure as { readonly status?: unknown; readonly code?: unknown };
  return status === 403 && typeof code === 'string' && code.startsWith('grant_') && code !== 'grant_step_up_required';
}

/** The answer of one held read: the body (held or new) and whether the daemon said it is the one already held. */
export interface HeldRead<Body> {
  readonly body: Body;
  readonly unchanged: boolean;
}

/**
 * Reads `route` through `client`, sending the tag of the body this client last held for the same read. A `304` returns
 * that body (`unchanged`) and holds it again, so its `savedAt` is the moment the daemon last confirmed it; a `200`
 * replaces it. A `304` to a read that sent no tag has no body to stand for and throws.
 */
export async function heldRead<Body = unknown>(
  client: HeldReadClient,
  route: string,
  init: HeldReadInit = {},
): Promise<HeldRead<Body>> {
  const conditional = client.conditional;
  if (conditional === undefined)
    return {
      body: (await client.call(route, {
        ...(init.params === undefined ? {} : { params: init.params }),
        ...(init.query === undefined ? {} : { query: init.query }),
        ...(init.headers === undefined ? {} : { headers: init.headers }),
        ...(init.quiet === undefined ? {} : { quiet: init.quiet }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
      })) as Body,
      unchanged: false,
    };
  const store = storeFor(client, route);
  const key = keyOf(route, init);
  // Captured BEFORE the request, so a read that evicts it meanwhile cannot leave a `304` with nothing to stand for.
  const held = await quietly(() => store.get(key));
  let answer: Awaited<ReturnType<typeof conditional>>;
  try {
    answer = await conditional.call(client, route, init.params ?? {}, {
      ...(held === undefined ? {} : { ifNoneMatch: held.etag }),
      ...(init.query === undefined ? {} : { query: init.query }),
      ...(init.headers === undefined ? {} : { headers: init.headers }),
      ...(init.quiet === undefined ? {} : { quiet: init.quiet }),
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    });
  } catch (failure) {
    // A device that no longer holds the grant must not keep drawing what it was once allowed to read.
    if (isGrantRefusal(failure)) await quietly(() => store.drop(key));
    throw failure;
  }
  if (answer.status === 304) {
    if (held === undefined) throw new Error('the daemon answered 304 Not Modified to a read that sent no validator');
    await quietly(() => store.put(key, { etag: held.etag, body: held.body }));
    return { body: held.body as Body, unchanged: true };
  }
  await quietly(() =>
    answer.etag === undefined ? store.drop(key) : store.put(key, { etag: answer.etag, body: answer.body }),
  );
  return { body: answer.body as Body, unchanged: false };
}

/**
 * The body this client holds for the read right now, and when the store saved it: no request, no wait on the daemon,
 * so a screen can draw from it first and let {@link heldRead} confirm or replace it. Nothing when the read was never
 * held (or is no longer), or the client holds nothing at all (no `conditional`).
 */
export async function peekHeld<Body = unknown>(
  client: HeldReadClient,
  route: string,
  init: HeldReadInit = {},
): Promise<{ readonly body: Body; readonly savedAt: number } | undefined> {
  if (client.conditional === undefined) return undefined;
  const held = await quietly(() => storeFor(client, route).get(keyOf(route, init)));
  return held === undefined ? undefined : { body: held.body as Body, savedAt: held.savedAt };
}

/**
 * Holds a body this client MERGED itself (a tail the chat joined to what was appended after it) under the exact key a
 * {@link heldRead} of the same read uses, in the same store: the device's sealed one for a `keep: true` route, so the
 * grant-refusal drop, the unpair wipe and the size cap that already govern that key govern this write too. No second
 * store and no unsealed copy. The `etag` must be one the daemon could never name (the body is the client's own
 * assembly, not an answer), so the next whole read is never answered `304` against it.
 */
export async function holdRead(
  client: HeldReadClient,
  route: string,
  init: HeldReadInit,
  held: { readonly etag: string; readonly body: unknown },
): Promise<void> {
  if (client.conditional === undefined) return;
  await quietly(() => storeFor(client, route).put(keyOf(route, init), held));
}
