/**
 * THE BROWSER'S CLIENT FOR ONE MACHINE'S REGISTRY ROUTES. Today's surfaces call `request(path, schema, init)`; here the
 * same call is sent through the half's own {@link PluginClient} by the ROUTE KEY Registries' manifest declares for that
 * method and path. A path no declared route matches is refused before anything is sent, so this half can never reach a
 * route the manifest does not list (and never another plugin's).
 */

import type { NoReach } from '@ferretry/app';
import type { ReadPress } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { z } from 'zod';
import manifest from '../../manifest.ts';

/** The only client capability the registry surfaces use. */
export interface RegistryClient {
  request<T>(path: string, schema: z.ZodType<T>, init?: RegistryRequestInit): Promise<T>;
}

/** `quiet: false` marks a read a person pressed for (a Try again), so the passkey prompt can open (`readPress`). */
type RegistryRequestInit = Pick<RequestInit, 'method' | 'headers' | 'body'> & ReadPress;

/** The one read beyond Registries' own routes: the NAMES of this machine's secrets, governed by the Vault route's own grant (operator, secrets.use), not by `secretNamePicker`. */
export const SECRET_NAMES_PATH = '/v1/secrets';
const SECRET_NAMES_ROUTE = 'GET /v1/secrets';

/** The other read beyond Registries' own routes: Access's paired-devices list, read only for `thisDeviceId` (the Sharing-off command). */
export const PAIRED_DEVICES_PATH = '/v1/pair/devices';
const PAIRED_DEVICES_ROUTE = 'GET /v1/pair/devices';

interface Pattern {
  readonly key: string;
  readonly method: string;
  readonly parts: readonly string[];
}

const PATTERNS: readonly Pattern[] = manifest.actions.routes.map(declared => {
  const space = declared.key.indexOf(' ');
  return {
    key: declared.key,
    method: declared.key.slice(0, space),
    parts: declared.key
      .slice(space + 1)
      .split('/')
      .filter(part => part !== ''),
  };
});

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The declared route (most literal segments first) a method and path address, with its `:placeholders` filled. */
export function routeFor(
  method: string,
  pathname: string,
): { readonly key: string; readonly params: Readonly<Record<string, string>> } | undefined {
  const actual = pathname.split('/').filter(part => part !== '');
  let best: { key: string; params: Record<string, string>; literals: number } | undefined;
  for (const pattern of PATTERNS) {
    if (pattern.method !== method || pattern.parts.length !== actual.length) continue;
    const params: Record<string, string> = {};
    let literals = 0;
    const matched = pattern.parts.every((part, index) => {
      const value = actual[index] as string;
      if (part.startsWith(':')) {
        params[part.slice(1)] = decoded(value);
        return true;
      }
      if (part !== value) return false;
      literals += 1;
      return true;
    });
    if (matched && (best === undefined || literals > best.literals)) best = { key: pattern.key, params, literals };
  }
  return best === undefined ? undefined : { key: best.key, params: best.params };
}

/** A client over this half's {@link PluginClient}. A body is the JSON the call sent; the answer is parsed by `schema`. */
export function registryClientOf(client: Pick<PluginClient, 'call'>): RegistryClient {
  return {
    async request<T>(path: string, schema: z.ZodType<T>, init: RegistryRequestInit = {}): Promise<T> {
      const url = new URL(path, 'http://registries.invalid');
      // The route-key call carries no headers and only a JSON string body: refuse what it cannot carry, never drop it.
      for (const [name] of new Headers(init.headers)) {
        if (name !== 'content-type') throw new Error(`The Registries client cannot carry the request header ${name}`);
      }
      if (init.body !== undefined && init.body !== null && typeof init.body !== 'string')
        throw new Error('The Registries client carries only a JSON string body');
      const method = (init.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.pathname === SECRET_NAMES_PATH)
        return schema.parse(await client.call(SECRET_NAMES_ROUTE));
      if (method === 'GET' && url.pathname === PAIRED_DEVICES_PATH)
        return schema.parse(await client.call(PAIRED_DEVICES_ROUTE));
      const route = routeFor(method, url.pathname);
      if (route === undefined) throw new Error(`Registries declares no route for ${method} ${url.pathname}`);
      const query = Object.fromEntries(url.searchParams.entries());
      const answer = await client.call(route.key, {
        ...(Object.keys(route.params).length === 0 ? {} : { params: route.params }),
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
        ...(init.quiet === false ? { quiet: false as const } : {}),
      });
      return schema.parse(answer);
    },
  };
}

/** What an install on a machine with no Registries row says: not connected yet, or Registries is off there. */
export const NO_MACHINE_SENTENCE = 'This device cannot reach Registries on that machine yet.';

/**
 * Registries' own row client (`useEveryDaemon`) on another paired machine. A machine still being reached is waited for;
 * one that is off or paused says the shell's own sentence, and one with no row at all says it cannot be reached yet.
 */
async function rowClientOf(
  others: ReadonlyMap<string, PluginClient> | RowSource,
  daemonId: string,
): Promise<PluginClient> {
  const source: RowSource = 'clients' in others ? others : { clients: () => others };
  const deadline = Date.now() + (source.waitMs ?? ROW_WAIT_MS);
  for (;;) {
    const row = source.clients().get(daemonId);
    if (row !== undefined) return row;
    const why = source.whyNone?.(daemonId);
    if (why !== undefined && !why.waiting) throw new Error(why.line);
    // The shell allowing the plugin before the row map has caught up (`why === undefined`) is one more loop, not an end.
    if (source.whyNone === undefined || Date.now() >= deadline) throw new Error(why?.line ?? NO_MACHINE_SENTENCE);
    await new Promise(resolve => setTimeout(resolve, ROW_POLL_MS));
  }
}

/**
 * The registry client of any paired machine: this half's own for the daemon it was built for, Registries' own row client
 * (`useEveryDaemon`) on another, and a refusal saying so where there is none.
 */
export const machineRegistryClient =
  (
    own: RegistryClient,
    ownId: string,
    others: ReadonlyMap<string, PluginClient> | RowSource,
  ): ((connection: { readonly daemonId: string }) => Promise<RegistryClient>) =>
  async connection =>
    connection.daemonId === ownId ? own : registryClientOf(await rowClientOf(others, connection.daemonId));

/**
 * The plugin client of any paired machine, for a read through that machine's OWN daemon (its project list): the client
 * this half was built with for its own daemon, Registries' row client on another. Never the screen's client for a
 * machine it was not built for.
 */
export const machinePluginClient =
  (
    own: Pick<PluginClient, 'call'>,
    ownId: string,
    others: ReadonlyMap<string, PluginClient> | RowSource,
  ): ((connection: { readonly daemonId: string }) => Promise<Pick<PluginClient, 'call'>>) =>
  async connection =>
    connection.daemonId === ownId ? own : rowClientOf(others, connection.daemonId);

/** How long an install on another machine waits for its row (connecting, or its plugin list being read). */
const ROW_WAIT_MS = 15_000;
const ROW_POLL_MS = 100;

/** The live row clients (a getter, so a wait sees a row that arrives), and the shell's reason a machine has none. */
export interface RowSource {
  readonly clients: () => ReadonlyMap<string, PluginClient>;
  readonly whyNone?: (daemon: string) => NoReach | undefined;
  readonly waitMs?: number;
}
