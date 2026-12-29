/**
 * What the Proxy tab asks of the daemon (docs/proxies.md): the pool and the switch as the owner sees them
 * (`GET /v1/proxies`), `proxies.yaml` through the kernel's config file service, and the daemon's sign-in route for a
 * proxy's sign-in. A value goes to the daemon's own sign-in route and nowhere else: the file only ever holds `${secret:PROXY_POOL_…}`.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import { z } from 'zod';
import {
  type PoolEntry,
  PoolEntrySchema,
  type ProxySignInBinding,
  type ProxiesStatus,
  ProxiesStatusSchema,
} from '../../contract/index.ts';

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
const Written = z.looseObject({ outcome: z.enum(['applied', 'pending']), etag: z.string().min(1) });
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

/** `press`: the person pressed for this read, so it may show the passkey prompt. */
export async function readProxies(client: CallClient, press?: { readonly quiet: false }): Promise<ProxiesDocument> {
  const [status, file] = await Promise.all([
    client.call('GET /v1/proxies', press).then(answer => ProxiesStatusSchema.parse(answer)),
    client.call('GET /v1/config/file', { query: { path: FILE }, ...press }).then(answer => FileView.parse(answer)),
  ]);
  return {
    status,
    text: file.text,
    etag: file.etag,
    waiting: file.state === 'pending' ? await waitingSentences(client) : [],
  };
}

const LOOSENS = 'a change that loosens what this machine allows';

/** Why the daemon holds the file: its own sentences. An unreadable answer still says it waits. */
async function waitingSentences(client: CallClient): Promise<readonly string[]> {
  try {
    const held = Waiting.parse(await client.call('GET /v1/config/status', {})).pending.find(one => one.path === FILE);
    // A held file always says something: a held add is told apart from a declined one by this list being empty.
    return held === undefined || held.changes.length === 0 ? [LOOSENS] : held.changes;
  } catch {
    return [LOOSENS];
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
): Promise<{ readonly outcome: 'applied' | 'pending'; readonly etag: string }> {
  const answer = Written.parse(
    await client.call('PUT /v1/config/file', {
      body: { path: FILE, text: editedProxiesText(current.text, change), etag: current.etag },
    }),
  );
  return { outcome: answer.outcome, etag: answer.etag };
}

/** `PROXY_POOL_US1_USER` for the pool name `us1`: the one place the secret names are made. */
export const secretNamesFor = (name: string): { readonly user: string; readonly pass: string } => {
  const base = `PROXY_POOL_${name.toUpperCase().replaceAll('-', '_')}`;
  return { user: `${base}_USER`, pass: `${base}_PASS` };
};

/**
 * Hands a proxy's username and password to the daemon, which files them under the names the proxy's entry names, only while
 * that proxy is in effect, and never replaces a secret that is already held. The values go in once and never come back.
 */
export const fileSignIn = (
  client: CallClient,
  name: string,
  username: string,
  password: string,
  binding: ProxySignInBinding,
): Promise<unknown> =>
  client.call('POST /v1/proxies/:name/sign-in', { params: { name }, body: { username, password, ...binding } });

/** Only the entry the caller read, with secret REFERENCES. A damaged or missing entry is never guessed. */
export function proxyEntry(text: string, name: string): PoolEntry | undefined {
  const pool = rawOf(text).pool;
  const entry = isRecord(pool) && Object.hasOwn(pool, name) ? PoolEntrySchema.safeParse(pool[name]) : undefined;
  return entry?.success === true ? entry.data : undefined;
}

const SECRET_REFERENCE = /^\$\{secret:([A-Z0-9_]+)\}$/u;

/** The OTHER pool proxies whose entry names one of these secrets, from the file text the page already holds. */
export function otherProxiesUsing(text: string, name: string, secrets: readonly string[]): readonly string[] {
  const pool = rawOf(text).pool;
  if (!isRecord(pool)) return [];
  return Object.keys(pool).filter(other => {
    if (other === name) return false;
    const entry = proxyEntry(text, other);
    return [entry?.username, entry?.password].some(
      reference => reference !== undefined && secrets.includes(SECRET_REFERENCE.exec(reference)?.[1] ?? ''),
    );
  });
}

/** The address the Browser tab's own proxy uses, for "copy from the Browser tab": the address only, never its sign-in. */
export async function browserProxyAddress(client: CallClient): Promise<string | undefined> {
  const file = FileView.parse(await client.call('GET /v1/config/file', { query: { path: 'browsers.yaml' } }));
  const proxy = rawOf(file.text).proxy;
  return isRecord(proxy) && typeof proxy.url === 'string' ? proxy.url : undefined;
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
