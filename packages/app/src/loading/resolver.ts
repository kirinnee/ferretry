import type { PluginListEntry, VerifiedPluginList } from './plugin-list.ts';

/**
 * THE RESOLVER: ONE PATH FOR EVERY PLUGIN (docs/code-plugins.md § Loading). Given a daemon's VERIFIED list, it decides
 * for each entry where its client half comes from, in this order:
 *
 *   1. the signed app bundle holds that exact hash → use it; it runs IN the app, as built-in halves always have;
 *   2. the cache holds it → re-verify it (the cache trusts nothing it stores), then it runs in a wall;
 *   3. otherwise fetch it from the daemon, check it against the SIGNED hash, keep it, and run it in a wall.
 *
 * Two kinds of entry never take steps 2 and 3:
 *   - SECURITY-PATH plugins (the core pieces and the ones that take a carrier or session-mode hook: pairing, the
 *     passkey screens). Their halves run from the signed app only. A daemon that lists another hash gets "update the
 *     app", never a fetch. WHICH ids are security-path is the APP's knowledge (compiled in), never the list's `core` flag.
 *   - IN-TREE plugins whose hash this app does not hold. The daemon does not serve in-tree client bytes yet (a declared
 *     gap, docs/code-plugins.md), so this is "update the app" too, and nothing is fetched.
 *
 * An ADDED plugin can never take an id the app ships (the app knows its own ids): refused, whatever the daemon says.
 *
 * PURE over its ports; the bytes are never run here.
 */

/** Where a half the app can run came from, as Settings › Plugins says it. */
type HalfSource = 'app' | 'daemon';

export type Resolution =
  /** The entry lists no client half (a daemon-only plugin). Nothing to load. */
  | { readonly kind: 'no-client' }
  /** Not `running` on the daemon: nothing loads (parked, stopped, or waiting for the owner's yes). */
  | { readonly kind: 'inactive' }
  /** The signed app holds exactly this hash: the half runs in the app. */
  | { readonly kind: 'bundled'; readonly hash: string }
  /** Bytes the daemon signed the hash of: the half runs walled off, in a frame. `from` says whether the cache had them. */
  | { readonly kind: 'fetched'; readonly hash: string; readonly code: string; readonly from: 'cache' | 'daemon' }
  /** This app cannot run what the daemon lists; the sentence says what to do. */
  | { readonly kind: 'update-app'; readonly why: string }
  /** The half could not be loaded; the sentence says why. Nothing of it runs. */
  | { readonly kind: 'failed'; readonly why: string };

/** The one the person is told, for Settings › Plugins. */
export function sourceOf(resolution: Resolution): HalfSource | undefined {
  if (resolution.kind === 'bundled') return 'app';
  if (resolution.kind === 'fetched') return 'daemon';
  return undefined;
}

/** Bytes kept by hash. A reader re-verifies whatever it gets back, so a store that lies is caught here, not trusted. */
export interface HalfBytesCache {
  get(hash: string): Promise<Uint8Array | undefined>;
  put(hash: string, bytes: Uint8Array): Promise<void>;
  drop(hash: string): Promise<void>;
}

export interface ResolverPorts {
  /** The client-half hash of each half compiled into this app, by plugin id (`SurfaceEntry.clientHash`). */
  readonly bundled: ReadonlyMap<string, string>;
  /** Versions whose manifests the signed app knows. Absent means no compiled capability bridge is available. */
  readonly versions?: ReadonlyMap<string, string>;
  /** Every plugin id this app ships, with or without a client half. */
  readonly shipped: ReadonlySet<string>;
  readonly isSecurityPath: (id: string) => boolean;
  readonly cache: HalfBytesCache;
  /** One GET of a client half on THIS daemon; `undefined` when it answered no (404) or could not answer. */
  readonly fetchHalf: (url: string) => Promise<Uint8Array | undefined>;
  /** SHA-256, lower-case hex. */
  readonly sha256Hex: (bytes: Uint8Array) => Promise<string>;
}

/** No half the daemon lists is larger than this: a bigger file is refused unread. */
export const MAX_HALF_BYTES = 8 * 1024 * 1024;

/** The one address a half's bytes may be fetched from: the list's own url must be exactly this, so it cannot name another plugin's. */
const clientHalfUrl = (id: string, hash: string): string => `/v1/plugins/${id}/client/${hash}.js`;

const updateApp = (entry: PluginListEntry): Resolution => ({
  kind: 'update-app',
  why: `This app does not know ${entry.id} ${entry.version}. Update the app.`,
});

/** The text of a half, or `undefined` for bytes that are not UTF-8 (a half is one JavaScript file). */
function textOf(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Resolves ONE entry. Total: a failure is a `Resolution`, never a throw. */
export async function resolveEntry(entry: PluginListEntry, ports: ResolverPorts): Promise<Resolution> {
  if (entry.origin === 'added' && ports.shipped.has(entry.id))
    return { kind: 'failed', why: 'An added plugin cannot take the id of one this app ships.' };
  if (entry.state !== 'running') return { kind: 'inactive' };
  const client = entry.client;
  if (client === undefined) return { kind: 'no-client' };
  if (ports.bundled.get(entry.id) === client.hash) return { kind: 'bundled', hash: client.hash };
  // A frame's description never grants authority. A built-in half can use only the manifest/version the signed app
  // already knows; an unknown version waits for an app update until signed capability descriptors are implemented.
  if (ports.isSecurityPath(entry.id) || (entry.origin === 'in-tree' && ports.versions?.get(entry.id) !== entry.version))
    return updateApp(entry);
  if (client.url !== clientHalfUrl(entry.id, client.hash))
    return { kind: 'failed', why: 'The daemon listed an address for this half that is not its own.' };

  const kept = await ports.cache.get(client.hash).catch(() => undefined);
  if (kept !== undefined) {
    // THE CACHE TRUSTS NOTHING IT STORES: any page on this origin can write it, so the bytes are checked against the
    // signed hash on every read, and a stale or tampered entry is dropped and fetched again.
    const code =
      kept.byteLength <= MAX_HALF_BYTES && (await ports.sha256Hex(kept)) === client.hash ? textOf(kept) : undefined;
    if (code !== undefined) return { kind: 'fetched', hash: client.hash, code, from: 'cache' };
    await ports.cache.drop(client.hash).catch(() => undefined);
  }

  const bytes = await ports.fetchHalf(client.url).catch(() => undefined);
  if (bytes === undefined) return { kind: 'failed', why: 'The daemon did not send this plugin’s client half.' };
  if (bytes.byteLength > MAX_HALF_BYTES)
    return { kind: 'failed', why: 'This plugin’s client half is too large to load.' };
  if ((await ports.sha256Hex(bytes)) !== client.hash)
    return { kind: 'failed', why: 'The client half the daemon sent is not the one it signed. It was not loaded.' };
  const code = textOf(bytes);
  if (code === undefined) return { kind: 'failed', why: 'This plugin’s client half is not text.' };
  await ports.cache.put(client.hash, bytes).catch(() => undefined);
  return { kind: 'fetched', hash: client.hash, code, from: 'daemon' };
}

/** Resolves every entry of a verified list, side by side. */
export async function resolveList(
  list: VerifiedPluginList,
  ports: ResolverPorts,
): Promise<ReadonlyMap<string, Resolution>> {
  const settled = await Promise.all(
    list.entries.map(async entry => [entry.id, await resolveEntry(entry, ports)] as const),
  );
  return new Map(settled);
}
