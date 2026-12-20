/**
 * What the Proxy tab asks of the daemon (docs/proxies.md): the pool and the switch as the owner sees them
 * (`GET /v1/proxies`), `proxies.yaml` through the kernel's config file service, and the machine's secret store for a
 * proxy's sign-in. A value goes to the secret store and nowhere else: the file only ever holds `${secret:PROXY_…}`.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import { z } from 'zod';
import { type ProxiesStatus, ProxiesStatusSchema } from '../../contract/index.ts';

export type CallClient = Pick<PluginClient, 'call'>;
const FILE = 'proxies.yaml';

export const reasonOf = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim() !== '' ? cause.message.trim() : 'This machine did not answer.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const FileView = z.looseObject({
  text: z.string(),
  etag: z.string().min(1),
  state: z.enum(['ok', 'pending', 'invalid']).optional(),
});
const Written = z.looseObject({ outcome: z.enum(['applied', 'pending']) });
const Waiting = z.looseObject({ pending: z.array(z.looseObject({ path: z.string(), changes: z.array(z.string()) })) });

export interface ProxiesDocument {
  readonly status: ProxiesStatus;
  readonly text: string;
  readonly etag: string;
  /** What waits for the owner's confirmation, in the daemon's own sentences ("the pool gains the proxy…"). */
  readonly waiting: readonly string[];
}

/** A change to the file: one pool entry added or removed, or the machine switch moved. */
export type ProxiesChange =
  | {
      readonly add: {
        readonly name: string;
        readonly url: string;
        readonly signIn?: { readonly user: string; readonly pass: string };
      };
    }
  | { readonly remove: string }
  | { readonly machine: { readonly via: string; readonly onDown: 'stop' | 'direct' } };

export async function readProxies(client: CallClient): Promise<ProxiesDocument> {
  const [status, file] = await Promise.all([
    client.call('GET /v1/proxies').then(answer => ProxiesStatusSchema.parse(answer)),
    client.call('GET /v1/config/file', { query: { path: FILE } }).then(answer => FileView.parse(answer)),
  ]);
  return {
    status,
    text: file.text,
    etag: file.etag,
    waiting: file.state === 'pending' ? await waitingSentences(client) : [],
  };
}

/** Why the daemon holds the file: its own sentences. An unreadable answer still says it waits. */
async function waitingSentences(client: CallClient): Promise<readonly string[]> {
  try {
    const held = Waiting.parse(await client.call('GET /v1/config/status', {})).pending.find(one => one.path === FILE);
    return held?.changes ?? ['a change that loosens what this machine allows'];
  } catch {
    return ['a change that loosens what this machine allows'];
  }
}

const rawOf = (text: string): Record<string, unknown> => {
  const read = readConfigText(text);
  return read.ok && isRecord(read.read.value) ? read.read.value : {};
};

/** The text after the change, comments and order kept. */
export function editedProxiesText(text: string, change: ProxiesChange): string {
  const raw = rawOf(text);
  const pool = isRecord(raw.pool) ? raw.pool : {};
  if ('machine' in change)
    return setConfigKey(text, 'machine', { ...(isRecord(raw.machine) ? raw.machine : {}), ...change.machine });
  if ('remove' in change) {
    const { [change.remove]: _gone, ...rest } = pool;
    return setConfigKey(text, 'pool', rest);
  }
  const { name, url, signIn } = change.add;
  const entry =
    signIn === undefined
      ? { url }
      : { url, username: `\${secret:${signIn.user}}`, password: `\${secret:${signIn.pass}}` };
  return setConfigKey(text, 'pool', { ...pool, [name]: entry });
}

/** Writes against the digest read; `pending` is a change the owner must confirm (it loosens), and why is `waitingSentences`. */
export async function writeProxies(
  client: CallClient,
  current: ProxiesDocument,
  change: ProxiesChange,
): Promise<'applied' | 'pending'> {
  const answer = Written.parse(
    await client.call('PUT /v1/config/file', {
      body: { path: FILE, text: editedProxiesText(current.text, change), etag: current.etag },
    }),
  );
  return answer.outcome;
}

/** `PROXY_US1_USER` for the pool name `us1`: the one place the secret names are made. */
export const secretNamesFor = (name: string): { readonly user: string; readonly pass: string } => {
  const base = `PROXY_${name.toUpperCase().replaceAll('-', '_')}`;
  return { user: `${base}_USER`, pass: `${base}_PASS` };
};

export const putSecret = (client: CallClient, name: string, value: string): Promise<unknown> =>
  client.call('POST /v1/secrets', { body: { name, value } });
export const removeSecret = (client: CallClient, name: string): Promise<unknown> =>
  client.call('DELETE /v1/secrets/:name', { params: { name } });

/** The address the Browser tab's own proxy uses, for "copy from the Browser tab": the address only, never its sign-in. */
export async function browserProxyAddress(client: CallClient): Promise<string | undefined> {
  const file = FileView.parse(await client.call('GET /v1/config/file', { query: { path: 'browsers.yaml' } }));
  const proxy = rawOf(file.text).proxy;
  return isRecord(proxy) && typeof proxy.url === 'string' ? proxy.url : undefined;
}

const SECRET_REF = /\$\{secret:(PROXY_[A-Z0-9_]+)\}/gu;
const refsIn = (value: unknown): string[] =>
  [...JSON.stringify(value ?? '').matchAll(SECRET_REF)].map(one => one[1] as string);

/** The secrets one pool entry names in its own configuration (not names derived from the pool name). */
export function secretRefsOf(text: string, name: string): readonly string[] {
  const pool = rawOf(text).pool;
  return [...new Set(refsIn(isRecord(pool) ? pool[name] : undefined))];
}

/** Every secret any pool entry names, so a shared one is never taken from an entry that still uses it. */
export function referencedSecrets(text: string): ReadonlySet<string> {
  const pool = rawOf(text).pool;
  return new Set(refsIn(pool));
}

/** The text of `proxies.yaml` as it is now. */
export async function readProxiesText(client: CallClient): Promise<string> {
  return FileView.parse(await client.call('GET /v1/config/file', { query: { path: FILE } })).text;
}

export type RouteWords = { readonly tone: 'ok' | 'warn' | 'pend'; readonly words: string };

/** What the machine's route is right now, in the words of the design page. */
export function routeWords({ machine, pool }: ProxiesStatus): RouteWords {
  if (machine.via === 'off') return { tone: 'pend', words: 'Direct: no machine proxy' };
  const found = pool.find(one => one.name === machine.via);
  // `usable` only means its secrets resolve; nobody has tried to reach it, so say only what is set and what happens if it is down.
  if (found?.usable === true)
    return {
      tone: 'pend',
      words: `Set to go via ${machine.via}. Not checked yet: if it is down, ferret traffic ${machine.onDown === 'direct' ? 'goes out directly' : 'stops'}.`,
    };
  return { tone: 'warn', words: machine.onDown === 'direct' ? 'Proxy down: going direct' : 'Proxy down: stopped' };
}
