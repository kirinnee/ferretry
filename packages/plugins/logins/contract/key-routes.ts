/**
 * WHERE A LOGIN'S KEY GOES, read from the login file BY EFFECT (docs: a login's key never goes to a new address without the
 * owner's yes). One pure function owns the rule, so a ferret's write, a hand edit and a staged change are all judged by the same
 * words and there is no way round it by renaming a variable.
 *
 * A login file is read as UNITS: the top level, and each half (`claude:`, `codex:`, `copilot:`, `opencode:`). A unit's addresses
 * are every place its key may be sent: the Codex provider's base URL (its `{VARIABLE}`s filled from the unit's own variables, its
 * query parameters), and EVERY plain variable whose value is an address, whatever the variable is called. A value that is a
 * secret reference is never an address. An address that cannot be read, or has a `{VARIABLE}` left open, is its own place and
 * counts as new when it changes (fail closed).
 *
 * A unit holds a key when its file holds a sign-in (the harness's own store or the host's), a token, or a secret reference in
 * its variables. A unit with no key sends nothing, so it asks nothing. A route is judged only against an EARLIER one: the first
 * file of a login asks nothing about its address. Pure: no IO, and no secret name, secret value or variable name leaves it in a
 * sentence.
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { PROVIDER_URL_PLACEHOLDER, templatePlaceholders } from './codex-provider.ts';
import { hasTokenShape } from './secret-shape.ts';
import type { LoginFile } from './wire.ts';

type CodexProvider = NonNullable<LoginFile['codexProvider']>;
type Env = Readonly<Record<string, string>>;

/** What a sentence calls the address a program uses when no variable names one. */
export const OWN_ADDRESS = 'the program’s own address';

/** One place a key may be sent. `identity` is what is compared; `shown` is what a sentence may say (no query value, no password). */
export interface Place {
  readonly identity: string;
  /** `host[:port]` in ASCII (punycode), or `undefined` when the address cannot be read. */
  readonly host: string | undefined;
  readonly shown: string;
}

interface Unit {
  readonly places: ReadonlyMap<string, Place>;
  readonly keyed: boolean;
  /** Whether a secret reference is in the unit's variables or its token: what a Test or a usage read sends to the preset's host. */
  readonly secret: boolean;
  /** The secrets this unit's key is made from, as names (never said in a sentence). */
  readonly reaching: ReadonlySet<string>;
}

const UNREADABLE = 'an address that cannot be read';

/** A path segment this long is a token, not a word: it is hidden in a sentence. */
const LONG_SEGMENT = /^[A-Za-z0-9_-]{20,}$/u;

/** A variable name that says it holds an address. */
const ADDRESS_NAME = /(?:URL|URI|ENDPOINT|HOST)$/u;

/** A value that is an address by its shape: `scheme://…`, a host with a dot, an IPv4, or `localhost`, with an optional port and path. */
const ADDRESS_SHAPE =
  /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+|(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?::\d+)?(?:\/\S*)?|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/\S*)?|localhost(?::\d+)?(?:\/\S*)?)$/u;

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;

/**
 * The host a query VALUE names, only when the value is plainly a host: it is no raw secret by our own rule (`hasTokenShape`: a JWT is
 * three dotted parts of base64 and would otherwise pass for a host), it is lower case, and its last label is letters only or it is an
 * IPv4 address. Anything else stays hidden.
 */
function namedHost(value: string): string | undefined {
  if (value !== value.toLowerCase() || hasTokenShape(value) || !ADDRESS_SHAPE.test(value)) return undefined;
  const host = URL.parse(SCHEME.test(value) ? value : `https://${value}`)?.hostname;
  const last = host?.split('.').at(-1);
  return host !== undefined && last !== undefined && (/^[a-z]{2,}$/u.test(last) || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host))
    ? host
    : undefined;
}

/** A path with every token-like segment hidden. */
function maskedPath(pathname: string): string {
  return pathname
    .split('/')
    .map(segment => (LONG_SEGMENT.test(segment) ? '...' : segment))
    .join('/');
}

const unreadable = (raw: string): Place => ({ identity: `unreadable:${raw}`, host: undefined, shown: UNREADABLE });

/** An address read with the URL parser: the PARSED host (ASCII), the scheme and the path; the query is compared whole, shown by name. */
export function readAddress(raw: string, extra: Readonly<Record<string, string>> = {}): Place {
  const text = raw.trim();
  const url = URL.parse(SCHEME.test(text) ? text : `https://${text}`);
  if (url === null || url.host === '') return unreadable(raw);
  const pairs = [...url.searchParams.entries(), ...Object.entries(extra)].toSorted(([a, x], [b, y]) =>
    a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1,
  );
  const names = [...new Set(pairs.map(([name]) => name))];
  // A value that is itself a host (a gateway may forward to it) is said by its parsed host; every other value stays hidden.
  const named = pairs.flatMap(([, value]) => namedHost(value) ?? []);
  const query =
    names.length === 0
      ? ''
      : `, query names: ${names.join(', ')} (values hidden${named.length === 0 ? '' : `, but one names the host ${[...new Set(named)].join(', ')}`})`;
  return {
    identity: `${url.protocol}//${url.host}${url.pathname}?${pairs.map(([k, v]) => `${k}=${v}`).join('&')}`,
    host: url.host,
    shown: `${url.protocol}//${url.host}${maskedPath(url.pathname)}${query}`,
  };
}

/** The Codex provider's address: its `{VARIABLE}`s filled from the unit's own variables, left open = unreadable. */
function providerPlace(provider: CodexProvider, env: Env): Place | undefined {
  const params = provider.queryParams ?? {};
  if (provider.baseUrl === undefined) {
    const names = Object.keys(params).toSorted();
    if (names.length === 0) return undefined;
    return {
      identity: `${OWN_ADDRESS}?${names.map(name => `${name}=${params[name]}`).join('&')}`,
      host: OWN_ADDRESS,
      shown: `${OWN_ADDRESS}, query names: ${names.join(', ')} (values hidden)`,
    };
  }
  const open = templatePlaceholders(provider.baseUrl).some(name => {
    const value = env[name];
    return value === undefined || !/^[A-Za-z0-9.-]+$/u.test(value);
  });
  if (open) return unreadable(provider.baseUrl);
  return readAddress(
    provider.baseUrl.replace(PROVIDER_URL_PLACEHOLDER, (_, name: string) => env[name] as string),
    params,
  );
}

/** The plain variables that are an address: by NAME or by VALUE, whatever they are called. A secret reference is never one. */
export function addressPlacesIn(env: Env): readonly Place[] {
  return Object.entries(env).flatMap(([name, value]) => {
    if (value.trim() === '' || value.includes('${')) return [];
    if (ADDRESS_SHAPE.test(value.trim())) return [readAddress(value)];
    return ADDRESS_NAME.test(name) ? [unreadable(value)] : [];
  });
}

const secretsIn = (value: string | undefined): readonly string[] => (value === undefined ? [] : secretReferencesIn(value));

function unitOf(file: LoginFile, env: Env, provider: CodexProvider | undefined, extra: readonly Place[] = []): Unit {
  const all = new Set([...Object.values(env).flatMap(secretsIn), ...secretsIn(file.token)]);
  const named = provider?.keyVariable;
  const reaching = named === undefined ? all : new Set([...secretsIn(env[named]), ...secretsIn(file.token)]);
  const own = provider === undefined ? undefined : providerPlace(provider, env);
  const places = [...(own === undefined ? [] : [own]), ...addressPlacesIn(env), ...extra];
  return {
    places: new Map(places.map(place => [place.identity, place])),
    keyed: file.store !== 'environment' || all.size > 0,
    secret: all.size > 0,
    reaching,
  };
}

/** OpenCode picks its provider from the variable a key is read from, so each such variable is a place the key may go. */
const PROVIDER_PLACE = 'opencode-provider:';
const providersOf = (env: Env): readonly Place[] =>
  Object.entries(env).flatMap(([name, value]) =>
    secretsIn(value).length === 0
      ? []
      : [{ identity: `${PROVIDER_PLACE}${name}`, host: 'an OpenCode provider', shown: 'an OpenCode provider named by its key variable' }],
  );

/** Every unit of a file, by name: the top level and each half it writes. */
function unitsOf(file: LoginFile): ReadonlyMap<string, Unit> {
  const top = file.env ?? {};
  const half = (env: Env | undefined): Env => ({ ...top, ...env });
  return new Map<string, Unit>([
    ['login', unitOf(file, top, file.codexProvider)],
    ...(file.claude === undefined ? [] : [['claude', unitOf(file, half(file.claude.env), file.claude.codexProvider)] as const]),
    ...(file.codex === undefined ? [] : [['codex', unitOf(file, half(file.codex.env), file.codex.codexProvider ?? file.codexProvider)] as const]),
    ...(file.copilot === undefined ? [] : [['copilot', unitOf(file, half(file.copilot.env), file.copilot.codexProvider)] as const]),
    ...(file.opencode === undefined ? [] : [['opencode', unitOf(file, half(file.opencode.env), file.opencode.codexProvider, providersOf(file.opencode.env))] as const]),
  ]);
}

/** The places a unit's key may go: its own, or the program's own address when none is named. */
function placesOf(unit: Unit | undefined): ReadonlyMap<string, Place> {
  return unit === undefined || unit.places.size === 0
    ? new Map([[OWN_ADDRESS, { identity: OWN_ADDRESS, host: OWN_ADDRESS, shown: OWN_ADDRESS }]])
    : unit.places;
}

const hostsOf = (places: ReadonlyMap<string, Place>): string =>
  [...new Set([...places.values()].map(place => place.host ?? UNREADABLE))].join(', ');

/** The sentences for ONE address a key would now go to. Host first, old and new, in full. */
function placeSentences(who: string, now: Place, before: ReadonlyMap<string, Place>): readonly string[] {
  const was = hostsOf(before);
  if (now.host === undefined) return [`${who} would send its key to ${UNREADABLE} (now ${was})`];
  // An OpenCode provider is told by its key variable, not by a host: another one is never "the same host".
  const sameHost = now.identity.startsWith(PROVIDER_PLACE)
    ? undefined
    : [...before.values()].find(place => place.host === now.host);
  if (sameHost === undefined) return [`${who} would send its key to ${now.host} (now ${was})`, `new address: ${now.shown}`];
  return [
    `${who} would send its key to the same host (${now.host}) at another address`,
    sameHost.shown === now.shown
      ? `same host, same path, another query value (values hidden); it is ${now.shown}`
      : `now ${now.shown} (before ${sameHost.shown})`,
  ];
}

/**
 * What would send a login's key somewhere it did not go before: a new, moved or removed address (a removed one is the program's
 * own address, which is new too), another secret reaching an address, or another `preset` on a login that holds a key. Empty for
 * the first file of a login and for any change that moves no key (a label, a model, a variable no address uses).
 */
export function keyRouteSentences(who: string, before: LoginFile | undefined, after: LoginFile | undefined): readonly string[] {
  if (before === undefined || after === undefined) return [];
  const was = unitsOf(before);
  const known = new Set([...was.values()].flatMap(unit => [...unit.reaching]));
  const sentences = [...unitsOf(after)].flatMap(([name, unit]) => {
    if (!unit.keyed) return [];
    const earlier = was.get(name);
    const old = placesOf(earlier);
    const fresh = [...placesOf(unit).values()].filter(place => !old.has(place.identity));
    if (fresh.length > 0) return fresh.flatMap(place => placeSentences(who, place, old));
    const newKey = [...unit.reaching].some(secret => !(earlier?.reaching ?? known).has(secret));
    return newKey ? [`${who} would send another key to ${hostsOf(placesOf(unit))} (the secret is not named here)`] : [];
  });
  const sends = [...unitsOf(after).values()].some(unit => unit.secret);
  if (sends && before.preset !== after.preset) {
    sentences.push(
      `${who} changes its preset from ${before.preset ?? 'none'} to ${after.preset ?? 'none'}, so its key goes to the host that preset names`,
    );
  }
  return [...new Set(sentences)];
}

/** A variable name that is made to hold a key (`ANTHROPIC_AUTH_TOKEN`, `ZHIPU_API_KEY`): a settings item that sets one picks the key a launch sends. */
export const isKeyVariableName = (name: string): boolean => /(?:API_KEY|AUTH_TOKEN|_TOKEN|_SECRET)$/u.test(name);
