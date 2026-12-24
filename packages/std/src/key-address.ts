/**
 * WHERE A KEY MAY BE SENT, read from a value: the one reader of an address that Logins' login-file judge and the harness
 * plugins' settings judges share, so a ferret, a hand edit and a staged change are all told the same words. Pure: no IO.
 *
 * An address is read with the URL parser, so what is compared and said is the PARSED scheme, host (ASCII, punycode), port and
 * path, never the text a person typed: `https://api.old.example@evil.example` is the host `evil.example`, and a look-alike letter
 * shows as `xn--…`. The query is compared whole and said by NAME only (its values are hidden), except a value that is plainly a
 * host, which is said by that host. A value that cannot be read is its own place, so it counts as new when it changes (fail closed).
 */

/** One place a key may be sent. `identity` is what is compared; `shown` is what a sentence may say (no query value, no password). */
export interface KeyPlace {
  readonly identity: string;
  /** `host[:port]` in ASCII (punycode), or `undefined` when the address cannot be read. */
  readonly host: string | undefined;
  readonly shown: string;
}

/** What a sentence calls an address that cannot be read. */
export const UNREADABLE_ADDRESS = 'an address that cannot be read';

/** Whether a value is a raw secret by the caller's own rule: such a value is never said, whatever it looks like. */
export type IsSecret = (value: string) => boolean;

/** A path segment this long is a token, not a word: it is hidden in a sentence. */
const LONG_SEGMENT = /^[A-Za-z0-9_-]{20,}$/u;

/** A variable name that says it holds an address. */
const ADDRESS_NAME = /(?:URL|URI|ENDPOINT|HOST)$/u;

/** A value that is an address by its shape: `scheme://…`, a host with a dot, an IPv4, or `localhost`, with an optional port and path. */
const ADDRESS_SHAPE =
  /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+|(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?::\d+)?(?:\/\S*)?|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/\S*)?|localhost(?::\d+)?(?:\/\S*)?)$/u;

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;

/**
 * The host a query VALUE names, only when the value is plainly a host: no raw secret by the caller's rule (a JWT is three dotted
 * parts of base64 and would otherwise pass for a host), lower case, and a last label of letters only, or an IPv4 address.
 */
function namedHost(value: string, isSecret: IsSecret): string | undefined {
  if (value !== value.toLowerCase() || isSecret(value) || !ADDRESS_SHAPE.test(value)) return undefined;
  const host = URL.parse(SCHEME.test(value) ? value : `https://${value}`)?.hostname;
  const last = host?.split('.').at(-1);
  return host !== undefined &&
    last !== undefined &&
    (/^[a-z]{2,}$/u.test(last) || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host))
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

/** An address that could not be read, as a place of its own: a change of its text is a change of where the key may go. */
export const unreadableKeyAddress = (raw: string): KeyPlace => ({
  identity: `unreadable:${raw}`,
  host: undefined,
  shown: UNREADABLE_ADDRESS,
});

/** An address read with the URL parser; `extra` is query parameters that belong to it (a provider's `queryParams`). */
export function readKeyAddress(
  raw: string,
  extra: Readonly<Record<string, string>> = {},
  isSecret: IsSecret = () => false,
): KeyPlace {
  const text = raw.trim();
  const url = URL.parse(SCHEME.test(text) ? text : `https://${text}`);
  if (url === null || url.host === '') return unreadableKeyAddress(raw);
  const pairs = [...url.searchParams.entries(), ...Object.entries(extra)].toSorted(([a, x], [b, y]) =>
    a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1,
  );
  const names = [...new Set(pairs.map(([name]) => name))];
  // A value that is itself a host (a gateway may forward to it) is said by its parsed host; every other value stays hidden.
  const named = pairs.flatMap(([, value]) => namedHost(value, isSecret) ?? []);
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

/** The plain variables that are an address: by NAME or by VALUE, whatever they are called. A secret reference is never one. */
export function keyAddressesIn(
  env: Readonly<Record<string, string>>,
  isSecret: IsSecret = () => false,
): readonly KeyPlace[] {
  return Object.entries(env).flatMap(([name, value]) => {
    if (value.trim() === '' || value.includes('${')) return [];
    if (ADDRESS_SHAPE.test(value.trim())) return [readKeyAddress(value, {}, isSecret)];
    return ADDRESS_NAME.test(name) ? [unreadableKeyAddress(value)] : [];
  });
}

/** A variable name that is made to hold a key (`ANTHROPIC_AUTH_TOKEN`, `ZHIPU_API_KEY`): setting one picks the key a launch sends. */
export const isKeyVariableName = (name: string): boolean => /(?:API_KEY|AUTH_TOKEN|_TOKEN|_SECRET)$/u.test(name);
