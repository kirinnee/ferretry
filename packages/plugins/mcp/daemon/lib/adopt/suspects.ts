/**
 * Which parts of a command line or an address may hold a key. Deliberately eager: a part named here is neither shown nor
 * stored, and its server is refused with the part's name. A wrong refusal costs a person one manual step; a miss puts a
 * key in a settings file.
 */
import { knownShapeRanges, looksLikeRawSecret, shownWords } from '@ferretry/std/credential-words';

/** A flag, variable or query key with one of these in its name carries a credential. */
const CREDENTIAL_NAMED = /key|token|secret|pass|auth|credential|cookie|bearer/iu;
/** A flag whose value is a whole header: every header value is treated as a key. */
const HEADER_FLAG = /^-H$|header/iu;
/** A flag whose `NAME=value` is an environment variable for what it starts. */
const ENV_FLAG = /^(?:-e|--env)$/u;
const FLAG = /^(-{1,2}[A-Za-z0-9_][A-Za-z0-9_.-]*)(?:[=:]([\s\S]*))?$/u;
/** `NAME=value`, `name: value`, quoted or not. */
const ASSIGNED = /^["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[=:]\s*([\s\S]*)$/u;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;
/** A piece of a long word that reads like words or a number, as in a package name, a host or a file name. */
const WORD_LIKE =
  /^(?:\d{1,8}|[a-z]{1,24}\d{0,4}|[A-Z]{1,24}\d{0,4}|(?:[A-Z]?[a-z]{2,24})(?:[A-Z][a-z]{1,24})*\d{0,4})$/u;
/** A file path: `/…`, `./…`, `../…`, `~/…`, `C:\…`. */
const PATH = /^(?:\.{0,2}\/|~\/|[A-Za-z]:[\\/])/u;
const LONG = 20;

/** A long string that is not a path, a package name or a plain host. */
export function looksRandom(text: string): boolean {
  if (UUID.test(text)) return true;
  if (text.length < LONG || PATH.test(text)) return false;
  return text
    .split(/[^A-Za-z0-9]+/u)
    .filter(part => part !== '')
    .some(part => !WORD_LIKE.test(part));
}

const knownKey = (text: string): boolean => looksLikeRawSecret(undefined, text) || knownShapeRanges(text).length > 0;

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const addressPartHoldsKey = (text: string): boolean => knownKey(decoded(text)) || looksRandom(decoded(text));

export interface AddressSuspects {
  readonly signIn: boolean;
  /** Query names whose value may be a key. */
  readonly query: ReadonlySet<string>;
  /** Path segments that may be a key, as written. */
  readonly path: ReadonlySet<string>;
  readonly fragment: boolean;
}

export function addressSuspects(url: URL): AddressSuspects {
  return {
    signIn: url.username !== '' || url.password !== '',
    query: new Set(
      [...url.searchParams]
        .filter(
          ([name, value]) =>
            addressPartHoldsKey(name) || (value !== '' && (CREDENTIAL_NAMED.test(name) || wordHoldsKey(value))),
        )
        .map(([name]) => name),
    ),
    path: new Set(url.pathname.split('/').filter(segment => segment !== '' && addressPartHoldsKey(segment))),
    fragment: url.hash !== '' && (CREDENTIAL_NAMED.test(url.hash) || addressPartHoldsKey(url.hash.slice(1))),
  };
}

/** The first part of an address that may hold a key, named without its value. */
export function addressField(url: URL): string | undefined {
  const found = addressSuspects(url);
  if (found.signIn) return 'the sign-in details before its host';
  const [query] = found.query;
  if (query !== undefined)
    return addressPartHoldsKey(query) ? 'a query value of its address' : `the “${query}” value of its address`;
  if (found.path.size > 0) return 'a part of its address path';
  return found.fragment ? 'the part of its address after “#”' : undefined;
}

/** Whether one word, on its own, may hold a key. */
function wordHoldsKey(word: string): boolean {
  if (knownKey(word)) return true;
  if (word.includes('{') && CREDENTIAL_NAMED.test(word)) return true;
  const assigned = ASSIGNED.exec(word);
  // `https://…` also reads as `name: value`; a value that starts `//` is the rest of an address.
  if (assigned !== null && assigned[2]?.startsWith('//') !== true) {
    const [, name = '', value = ''] = assigned;
    return value !== '' && (CREDENTIAL_NAMED.test(name) || wordHoldsKey(value));
  }
  const parts = word.split(/\s+/u).filter(part => part !== '');
  // A shell line in one word (`sh -c "…"`) is read as the words it becomes.
  if (parts.length > 1) return suspectWords(parts.map(part => part.replace(/^["']+|["';]+$/gu, ''))).size > 0;
  const url = word.includes('://') ? URL.parse(word) : null;
  if (url !== null) return addressField(url) !== undefined;
  return looksRandom(word);
}

/** The positions of a command line's words that may hold a key, each with the flag it follows (`''`: none to name). */
export function suspectWords(words: readonly string[]): ReadonlyMap<number, string> {
  const found = new Map<number, string>();
  const mark = (index: number, flag = ''): void => {
    if (index < words.length && !found.has(index)) found.set(index, flag);
  };
  words.forEach((word, index) => {
    const flag = FLAG.exec(word);
    if (flag === null) {
      if (wordHoldsKey(word)) mark(index);
      return;
    }
    const [, name = '', inline] = flag;
    const carries = CREDENTIAL_NAMED.test(name) || HEADER_FLAG.test(name);
    if (inline !== undefined) {
      if (inline !== '' && (carries || wordHoldsKey(inline))) mark(index);
    } else if (carries) {
      if (words[index + 1]?.startsWith('--') === false) mark(index + 1, looksRandom(name) ? '' : name);
    } else if (ENV_FLAG.test(name) && words[index + 1]?.includes('=') === true) mark(index + 1, name);
    else if (knownKey(word)) mark(index);
  });
  // What the shared mask already hides is hidden here too, so nothing is stored that the screen cannot show.
  shownWords(words).forEach((shown, index) => {
    if (shown.hidden) mark(index);
  });
  return found;
}
