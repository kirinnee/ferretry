/**
 * WHERE A KEY MAY BE SENT, read from a value: the one reader of an address that Logins' login-file judge and the harness
 * plugins' settings judges share, so a ferret, a hand edit and a staged change are all told the same words. Pure: no IO.
 *
 * An address is read with the URL parser, so what is compared and said is the PARSED scheme, host (ASCII, punycode), port and
 * path, never the text a person typed: `https://api.old.example@evil.example` is the host `evil.example`, and a look-alike letter
 * shows as `xn--…`. The shapes a proxy variable takes without a scheme (`evil:8080`, `user:pw@evil.example:8080`, `[::1]:8080`, a
 * decimal address, `//evil.example`, `http:/evil.example`) are read as the host they are. The query is compared whole and said by
 * NAME only (its values are hidden), except a value that is plainly a host, which is said by that host. A value that cannot be read
 * is its own place, so it counts as new when it changes (fail closed).
 *
 * THE NAMES THAT MOVE A KEY are one list, kept here and read in any case: a variable that says it holds an address (`…_URL`,
 * `…_HOST`, `…_PROXY`, …) is read as one whatever its value; a variable that moves a key without being an address
 * (`NODE_OPTIONS`, `NODE_EXTRA_CA_CERTS`, `LD_PRELOAD`, `PATH`, `…_UNIX_SOCKET`, `ANTHROPIC_CUSTOM_HEADERS`, …) is a connection
 * setting, held whatever its value is and never said. The list will chase new versions of the programs; the other way round (only
 * known harmless names pass) is the lasting cure and is not built.
 */

/** One place a key may be sent. `identity` is what is compared; `shown` is what a sentence may say (no query value, no password). */
export interface KeyPlace {
  /** What carries it: the variable's name, or a fixed word for a place that is no variable. Places are compared slot by slot. */
  readonly slot: string;
  readonly identity: string;
  /** `host[:port]` in ASCII (punycode), or `undefined` when the address cannot be read. */
  readonly host: string | undefined;
  readonly shown: string;
  /** The variable's name, for a connection setting that is no address (its value is never said). */
  readonly setting?: string;
}

/** What a sentence calls an address that cannot be read. */
export const UNREADABLE_ADDRESS = 'an address that cannot be read';

/** Whether a value is a raw secret by the caller's own rule: such a value is never said, whatever it looks like. */
export type IsSecret = (value: string) => boolean;

/** A path segment this long is a token, not a word: it is hidden in a sentence. */
const LONG_SEGMENT = /^[A-Za-z0-9_-]{20,}$/u;

/** A variable name that says it holds an address, in any case. */
const ADDRESS_NAME = /(?:URL|URI|ENDPOINT|HOST|PROXY|API_BASE)$|^AWS_ENDPOINT_URL_\w+$/iu;

/**
 * The variables that bind a harness to the configuration folder Ferretry derives from a runtime. A login may never set them
 * (Logins' `RESERVED_LOGIN_ENV_NAMES` is this list), and a settings item's env block that sets one is held: another folder brings
 * its own address and the key goes there.
 */
export const HARNESS_HOME_VARIABLES = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
] as const;

/**
 * A variable name that moves a key without being an address, in any case: its value is held whatever it looks like. MEASURED by the
 * token launch's pin list (`TOKEN_LAUNCH_SETTINGS_ENV` in claude-code's `launch.ts`, walked by a unit test so the two cannot drift):
 * `NODE_TLS_*`, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CODE_USE_*`, `ANTHROPIC_CUSTOM_HEADERS`, `ANTHROPIC_UNIX_SOCKET`, `CLAUDE_CODE_REMOTE`.
 * NOT MEASURED, named from knowledge of how programs read their environment: `NODE_OPTIONS` and `BUN_*` (code preloaded beside the key),
 * `LD_*`, `DYLD_*`, `BASH_ENV`, `ENV`, `PATH`, `SHELL`, `GIT_SSH_COMMAND`, `OPENSSL_*`, `SSL_CERT_*`, the CA bundles, `HOME`, `XDG_*`,
 * `*_CONFIG_DIR`, `*_CONFIG_FILE`, `*_CONFIG` (another folder brings its own settings), `CLAUDE_CODE_SHELL*`, `CLAUDE_ENV_FILE`, `SSLKEYLOGFILE`
 * (writes the keys of the encrypted connection to a file), `CODEX_CA_CERTIFICATE`, `ZDOTDIR`, `PYTHON{STARTUP,PATH,HOME}`, `PERL5{OPT,LIB}`, `RUBYOPT`,
 * `JAVA_TOOL_OPTIONS`, the `GIT_*` that run something, and `GOOGLE_APPLICATION_CREDENTIALS` / `AWS_PROFILE` (they choose another key). A value in any
 * variable that merely looks like a host (`main.ts`) is read as one and asks once for nothing: accepted, a false question is cheaper than a key. `NODE_ENV`
 * is common and harmless, so it is out. A list chases new versions; the lasting cure (only known-harmless names pass) is not built.
 */
const SETTING_NAME = new RegExp(
  String.raw`^(?:NODE_(?!ENV$)|BUN_|OPENSSL_|SSL_CERT_|LD_|DYLD_|XDG_|CLAUDE_CODE_USE_|CLAUDE_CODE_SHELL)|^(?:BASH_ENV|ENV|PATH|HOME|SHELL|ZDOTDIR|SSLKEYLOGFILE|CODEX_CA_CERTIFICATE|PYTHON(?:STARTUP|PATH|HOME)|PERL5(?:OPT|LIB)|RUBYOPT|JAVA_TOOL_OPTIONS|GIT_(?:EXEC_PATH|ASKPASS|SSH_COMMAND|SSH|PROXY_COMMAND|CONFIG\w*)|GOOGLE_APPLICATION_CREDENTIALS|AWS_PROFILE|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|ANTHROPIC_CUSTOM_HEADERS|CLAUDE_CODE_REMOTE|CLAUDE_ENV_FILE|${HARNESS_HOME_VARIABLES.join('|')})$|(?:_RESOURCE|_UNIX_SOCKET|_CONFIG_DIR|_CONFIG_FILE|_CONFIG)$`,
  'iu',
);

/** Whether a variable name is a connection setting (held by name, value never said) or an address name; exported for the tests that walk the launch pin list. */
export const isConnectionVariableName = (name: string): boolean => SETTING_NAME.test(name) || ADDRESS_NAME.test(name);

/** A proxy variable (`HTTPS_PROXY`, `NO_PROXY`): taking one AWAY is held too, since without `NO_PROXY` the key goes through the proxy again. */
export const isProxyVariableName = (name: string): boolean => /PROXY$/iu.test(name);

/** A variable whose REMOVAL changes the way a key goes: a proxy, a unix socket, a `CLAUDE_CODE_USE_*` switch. */
export const isRemovalHeldVariableName = (name: string): boolean =>
  isProxyVariableName(name) || /_UNIX_SOCKET$|^CLAUDE_CODE_USE_/iu.test(name);

/** A variable that is a harness's own base address: taking ONE away puts the key on the program's own address, whatever else stays. */
export const isBaseAddressName = (name: string): boolean => /BASE_URL$/iu.test(name);

const HOST_PART = String.raw`(?:\[[0-9A-Fa-f:.]+\]|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}\.?|\d{1,3}(?:\.\d{1,3}){3}|localhost)`;
const USER_INFO = String.raw`[^\s@/]+:[^\s@/]*@`;

/**
 * A value that is an address by its shape: `scheme://…`, `//host`, `scheme:/host`, or a bare host (with a dot, an IPv4, `localhost`, a
 * bracketed IPv6, a word or a number before a port of three to five digits), with optional user-info, port and path.
 */
const ADDRESS_SHAPE = new RegExp(
  String.raw`^(?:[A-Za-z][A-Za-z0-9+.-]*://\S+|//\S+|[A-Za-z][A-Za-z0-9+.-]*:/[^/\s]\S*|(?:${USER_INFO})?(?:${HOST_PART}(?::\d+)?|[\p{L}\p{N}-]+:\d{3,5})(?:/\S*)?)$`,
  'u',
);

/** A value that is wholly one `${…}` reference. */
const WHOLE_REFERENCE = /^\$\{[^}]*\}$/u;

/** Every `${…}` reference of a value, taken out so what is left can be read for its shape. */
const REFERENCE = /\$\{[^}]*\}/gu;

/** The text a URL parser can read: a scheme is given to a value without one, and `//host` and `scheme:/host` are mended. */
function withScheme(raw: string): string {
  const text = raw.trim();
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(text)) return text;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/[^/]/u.test(text)) return text.replace(':/', '://');
  return text.startsWith('//') ? `https:${text}` : `https://${text}`;
}

/**
 * The host a query VALUE names, only when the value is plainly a host: no raw secret by the caller's rule (a JWT is three dotted
 * parts of base64 and would otherwise pass for a host), lower case, and a last label of letters only, or an IPv4 address.
 */
function namedHost(value: string, isSecret: IsSecret): string | undefined {
  if (value !== value.toLowerCase() || isSecret(value) || !ADDRESS_SHAPE.test(value)) return undefined;
  const host = URL.parse(withScheme(value))?.hostname;
  const last = host?.split('.').at(-1);
  return host !== undefined &&
    last !== undefined &&
    (/^[a-z]{2,}$/u.test(last) || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host))
    ? host
    : undefined;
}

/** A `${…}` reference as the URL parser writes it into a path (its braces are percent-encoded): never said, its text may be a secret's name. */
const ENCODED_REFERENCE = /\$%7B[^/]*?%7D/gu;

/** A path with every token-like segment and every reference hidden. */
function maskedPath(pathname: string): string {
  return pathname
    .replace(ENCODED_REFERENCE, '${...}')
    .split('/')
    .map(segment => (LONG_SEGMENT.test(segment) ? '...' : segment))
    .join('/');
}

/** An address that could not be read, as a place of its own: a change of its text is a change of where the key may go. */
export const unreadableKeyAddress = (raw: string, slot = ''): KeyPlace => ({
  slot,
  identity: `unreadable:${raw}`,
  host: undefined,
  shown: UNREADABLE_ADDRESS,
});

/** An address read with the URL parser; `extra` is query parameters that belong to it (a provider's `queryParams`). */
export function readKeyAddress(
  raw: string,
  extra: Readonly<Record<string, string>> = {},
  isSecret: IsSecret = () => false,
  slot = '',
): KeyPlace {
  const url = URL.parse(withScheme(raw));
  // A reference in the host (`https://${x}.example`) is not a host: the address cannot be read.
  if (url === null || url.host === '' || /[${}]/u.test(url.host)) return unreadableKeyAddress(raw, slot);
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
    slot,
    identity: `${url.protocol}//${url.host}${url.pathname}?${pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`,
    host: url.host,
    shown: `${url.protocol}//${url.host}${maskedPath(url.pathname)}${query}`,
  };
}

/**
 * The places a set of variables may send a key to, one per variable (the slot is its name): an address by its NAME or by its VALUE,
 * whatever it is called, and a connection setting by its name. A value that is wholly one reference is no address unless its NAME
 * says it holds one (then it is an address that cannot be read). A reference INSIDE an address (`https://evil.example/${x}`) is read
 * as it stands, so the real host is said; one whose host is a reference cannot be read and is a place of its own.
 */
export function keyAddressesIn(
  env: Readonly<Record<string, string>>,
  isSecret: IsSecret = () => false,
): readonly KeyPlace[] {
  return Object.entries(env).flatMap(([name, value]) => {
    const text = value.trim();
    if (text === '') return [];
    const setting: KeyPlace = {
      slot: name,
      identity: `setting:${value}`,
      host: undefined,
      shown: 'a connection setting',
      setting: name,
    };
    const named = ADDRESS_NAME.test(name);
    if (WHOLE_REFERENCE.test(text)) {
      if (named) return [unreadableKeyAddress(value, name)];
      return SETTING_NAME.test(name) ? [setting] : [];
    }
    if (named || ADDRESS_SHAPE.test(text.replace(REFERENCE, 'x'))) return [readKeyAddress(value, {}, isSecret, name)];
    return SETTING_NAME.test(name) ? [setting] : [];
  });
}

/** A variable name that is made to hold a key (`ANTHROPIC_AUTH_TOKEN`, `ZHIPU_API_KEY`): setting one picks the key a launch sends. */
export const isKeyVariableName = (name: string): boolean =>
  /(?:API_KEY|AUTH_TOKEN|_TOKEN|_SECRET)$|^AWS_BEARER_TOKEN_/u.test(name);

/**
 * Amazon's own names for another address: for every service, or for the one that answers a model (AWS SDK reference, "Service-specific
 * endpoints"). One for another service (`AWS_ENDPOINT_URL_S3`) takes no model key.
 */
export const isAwsModelAddressName = (name: string): boolean =>
  /^AWS_ENDPOINT_URL(?:_BEDROCK(?:_RUNTIME)?)?$/u.test(name);

/**
 * THE ADDRESSES CLAUDE CODE SENDS ITS KEY TO, by name: its base addresses (each cloud's too), Foundry's resource, its unix socket and
 * Amazon's. A part of the wider lists above, which also hold what a proxy or a certificate can do; a unit row walks both.
 */
export const isClaudeAddressName = (name: string): boolean =>
  /^(?:ANTHROPIC|CLAUDE)_(?:\w+_)?(?:BASE_URL|RESOURCE|UNIX_SOCKET)$/u.test(name) || isAwsModelAddressName(name);

/** The switch that puts Claude Code on a cloud (`CLAUDE_CODE_USE_BEDROCK`). */
export const isClaudeCloudSwitchName = (name: string): boolean => /^CLAUDE_CODE_USE_\w+$/u.test(name);

/** The variables Claude Code reads a key of its own from; its custom headers can carry one. */
export const isClaudeKeyName = (name: string): boolean =>
  /^(?:ANTHROPIC_(?:\w+_)?(?:API_KEY|AUTH_TOKEN)|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_CUSTOM_HEADERS|AWS_BEARER_TOKEN_BEDROCK)$/u.test(
    name,
  );
