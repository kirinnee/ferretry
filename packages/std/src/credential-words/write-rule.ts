/**
 * The raw-secret detector: a configuration file may NEVER hold a secret value (docs/config-files.md).
 *
 * A secret lives in the secret store (`<binary> secret set NAME`) and a file names it as `${secret:NAME}`;
 * Ferretry puts the value into the one child process that needs it and nowhere else
 * (docs/secrets.md). A key pasted into a YAML file instead is readable by every editor of the
 * directory, copied by Clone and Export, and shown by "Edit as YAML" — so a file that holds one is
 * refused, exactly like a file that does not parse, and its last good version stays in effect.
 *
 * Two tests, either of which flags a value:
 *
 * 1. **A known key shape** anywhere in a string: `sk-`, `sk-ant-`, `sk-or-`, `AKIA…`, `ghp_`,
 *    `github_pat_`, `xox…-`, `gsk_`, `csk-`, `AIza…`, `glpat-`. These prefixes are what providers
 *    issue, so they are flagged under any key.
 * 2. **A high-entropy value under a key that names a credential** — `…KEY`, `…TOKEN`, `…SECRET`,
 *    `…PASSWORD`, `…CREDENTIAL(S)` — that is not a reference.
 *
 * WHAT IT NEVER DOES is repeat the value: an issue names where the value is and how to fix it, so a
 * secret that was pasted by mistake travels no further than the file it was pasted into.
 *
 * A third test, for the write path only, is {@link findFlagSecrets}: a raw secret given to a FLAG (`--token <v>`).
 *
 * Pure: no IO.
 */
import { createHash } from 'node:crypto';
import { judgedText } from './shell-reference.ts';
import { endsInCredentialWord, HIDDEN_VALUE_TEXT, namesCredential, urlPasswordCuts } from './words.ts';

/**
 * A located finding: the path to the value inside the document, never the value.
 *
 * A KEY shaped like a token is a finding too (`ghp_…: true`): then `path` is the object that holds it, so no message
 * built from `path` can repeat the key, and `atKey` is the full path to the key, for the line number only.
 */
export interface SecretFinding {
  readonly path: readonly (string | number)[];
  /** Set when the secret-shaped thing is a key: the path INCLUDING it. Locate with it; never print it. */
  readonly atKey?: readonly (string | number)[];
}

/**
 * The longest text any pattern in this module is run over at once. A file is at most 256 KiB and a line of it can be
 * all of that, so a long line (or a long value) is looked at in windows of this size and no pattern ever sees more:
 * the cost of each test is bounded by the window, whatever the text. Every pattern here is linear anyway (see each);
 * the window is the second wall.
 */
const SCAN_WINDOW = 4096;

/**
 * How far two windows overlap: more than the shortest text any known shape can match (`AIza` and 30 more, 34
 * characters) plus one character of context on each side, so a key that one window cuts is whole in the next.
 */
const SCAN_OVERLAP = 64;

/**
 * Linear: each is a `\b`, a fixed literal, then ONE character class repeated, and nothing after it but (for AKIA) a
 * `\b`. A start that does not spell the literal fails in a few characters, and the class is never followed by
 * anything it could give characters back to, so no start costs more than the run it reads.
 */
const KNOWN_SHAPES: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}/u,
  /\bsk-or-[A-Za-z0-9_-]{8,}/u,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/u,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/u,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/u,
  /\bgsk_[A-Za-z0-9]{20,}/u,
  /\bcsk-[A-Za-z0-9]{20,}/u,
  /\bAIza[0-9A-Za-z_-]{30,}/u,
  /\bglpat-[A-Za-z0-9_-]{16,}/u,
];

/** The same shapes, to list every match in one window from a chosen start (a match a cut may have faked is skipped). */
const KNOWN_SHAPES_EVERYWHERE: readonly RegExp[] = KNOWN_SHAPES.map(shape => new RegExp(shape.source, 'gu'));

/**
 * Where every known key shape is in `text` ({@link KNOWN_SHAPES}): what the outbound file projection masks by shape. The
 * caller hands it bounded stretches; every shape is linear, so the cost is the text's length times the shape count.
 */
export function knownShapeRanges(text: string): readonly { readonly start: number; readonly end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const shape of KNOWN_SHAPES_EVERYWHERE) {
    shape.lastIndex = 0;
    for (let match = shape.exec(text); match !== null; match = shape.exec(text))
      ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  /(?:)/u.exec('');
  return ranges;
}

/**
 * A path or a URL: a scheme and `://`, or a leading `/`, `~` or `.`. Linear: anchored at the start, one class run, then
 * a fixed literal; tested on the value's first {@link SCAN_WINDOW} characters only.
 */
const PLACE = /^(?:[a-z][a-z0-9+.-]*:\/\/|[/~.])/iu;

/** The one setting that NAMES a cloud's own sign-in on this machine and never holds it. */
const CLOUD_REFERENCE_KEY = 'cloudCredential';

/**
 * What stands there: `aws-profile:<name>` or `gcloud-adc:<file>`. A profile's name is often long and holds an account's number
 * (`AdministratorAccess-123456789012`), so read as a value it looked random. Only under that very key, only the whole reference, and
 * only after the known key shapes were tried on it. Linear: anchored, one fixed word, one bounded run.
 */
const CLOUD_REFERENCE = /^(?:aws-profile:[A-Za-z0-9_.+=,@-]{1,64}|gcloud-adc:~?\/[^\s$`"'\\]{1,480})$/u;

/** An AWS secret key put where a profile's name belongs: 40 signs of letters, digits, plus and slash, large and small mixed. */
const AWS_SECRET_KEY = /^aws-profile:(?=[^a-z]*[a-z])(?=[^A-Z]*[A-Z])(?=[^0-9]*[0-9])[A-Za-z0-9+/]{40}$/u;

/** One whitespace character. Linear: a single class, tested one window at a time. */
const WHITESPACE = /\s/u;

/** The shortest value the entropy test considers; shorter strings are words, not keys. */
const MIN_SECRET_LENGTH = 16;

/** Bits per character above which a value under a credential key reads as random. */
const ENTROPY_THRESHOLD = 3.5;

/** Shannon entropy of a string, in bits per character. */
export function shannonEntropy(value: string): number {
  const characters = [...value];
  const counts = new Map<string, number>();
  for (const character of characters) counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / characters.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * Whether any known key shape is anywhere in `text`, no pattern ever seeing more than {@link SCAN_WINDOW} characters.
 *
 * Windows overlap by {@link SCAN_OVERLAP}, and each after the first starts one character early so a `\b` sees what is
 * really before it — and is searched from its SECOND character: the borrowed one is context only, never the start of a
 * match. (A match let start there would be fake, since that character's own boundary is unknown; and skipping it after
 * it was found was not enough, because the search goes on after the END of a match, and a fake one could swallow a
 * real key that starts inside it: `sk-ant-AAAA-sk-ant-…` with the first `s` borrowed.) A shape at the borrowed
 * character is found by the previous window, where it began a full overlap before the end.
 *
 * A match running into a cut may be ending only because the window does, so one that also begins inside the next
 * window's own region is skipped: it is whole, with its true context, in that window. Nothing after it is lost — the
 * search resumes at the cut, and any match after it would begin in that region too.
 */
function holdsKnownShape(text: string): boolean {
  if (text.length <= SCAN_WINDOW) return KNOWN_SHAPES.some(shape => shape.test(text));
  const step = SCAN_WINDOW - SCAN_OVERLAP;
  for (let start = 0; start < text.length; start += step) {
    const from = start === 0 ? 0 : start - 1;
    const window = text.slice(from, start + SCAN_WINDOW);
    const last = start + SCAN_WINDOW >= text.length;
    for (const shape of KNOWN_SHAPES_EVERYWHERE) {
      shape.lastIndex = start - from;
      for (let match = shape.exec(window); match !== null; match = shape.exec(window)) {
        const cut = !last && match.index + match[0].length === window.length;
        if (cut && from + match.index >= start + step) continue;
        return true;
      }
    }
    if (last) break;
  }
  return false;
}

/** Whether `text` holds a whitespace character, each test seeing one window. */
function holdsWhitespace(text: string): boolean {
  for (let start = 0; start < text.length; start += SCAN_WINDOW) {
    if (WHITESPACE.test(text.slice(start, start + SCAN_WINDOW))) return true;
  }
  return false;
}

/** Whether `value`, found under `key`, looks like a raw secret. */
export function looksLikeRawSecret(key: string | number | undefined, value: string): boolean {
  if (holdsKnownShape(value)) return true;
  if (typeof key !== 'string' || !endsInCredentialWord(key)) return false;
  if (key === CLOUD_REFERENCE_KEY && value.length <= SCAN_WINDOW && CLOUD_REFERENCE.test(value))
    return AWS_SECRET_KEY.test(value);
  const whole = value.trim();
  // A shell reference is read for what it holds (shell-reference.ts): a pointer or an error message holds nothing, and a
  // default (`${X:-lit}`) holds its LITERAL, which is judged ALONE — a long plain NAME must not dilute it, and an empty
  // or path literal must not be refused for the key it is written under. A known shape was tried on the whole above.
  const trimmed = judgedText(whole).trim();
  if (trimmed.length < MIN_SECRET_LENGTH || holdsWhitespace(trimmed)) return false;
  // A path or a URL under a "…key" name (a key file, a JWKS endpoint) is where a secret is, not one.
  if (PLACE.test(trimmed.slice(0, SCAN_WINDOW))) return false;
  return shannonEntropy(trimmed) >= ENTROPY_THRESHOLD;
}

/** One step of a path into a document: an object's key or a list's index. */
type PathStep = string | number;

/** A node being walked: the children still to read. */
interface WalkFrame {
  readonly node: unknown;
  readonly children: readonly (readonly [PathStep, unknown])[];
  readonly nearest: string | undefined;
  next: number;
}

/** The (key or index, child) pairs of an object or a list; `undefined` for anything else. */
function childrenOf(node: unknown): readonly (readonly [PathStep, unknown])[] | undefined {
  if (Array.isArray(node)) return Array.from(node as unknown[], (item, index) => [index, item] as const);
  if (node !== null && typeof node === 'object') return Object.entries(node);
  return undefined;
}

/**
 * Every node of a document, parents before their children and siblings in order, with an explicit stack and one
 * path that grows and shrinks, so a document nested as deep as the parser allows cannot overflow the call stack and
 * the cost is the document's size, not its depth squared. `visit` is given the node, its path (the walker's own: copy
 * it to keep it), the node that holds it and the nearest KEY above it (`undefined` for none: an item in a list under
 * `api_keys:` is named by `api_keys`); `false` is "do not walk below this node".
 */
export function walkDocument(
  root: unknown,
  visit: (node: unknown, path: readonly PathStep[], parent: unknown, nearest: string | undefined) => boolean | void,
): void {
  const path: PathStep[] = [];
  const stack: WalkFrame[] = [];
  const enter = (node: unknown, parent: unknown, nearest: string | undefined): void => {
    const children = visit(node, path, parent, nearest) === false ? undefined : childrenOf(node);
    if (children !== undefined) stack.push({ node, children, nearest, next: 0 });
  };
  enter(root, undefined, undefined);
  for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
    // Back to the path of the node whose children these are (the last child's steps are dropped).
    path.length = stack.length - 1;
    const child = frame.children[frame.next];
    if (child === undefined) {
      stack.pop();
      continue;
    }
    frame.next += 1;
    path.push(child[0]);
    enter(child[1], frame.node, typeof child[0] === 'string' ? child[0] : frame.nearest);
  }
}

/** Every string in `document` that looks like a raw secret, by path. */
export function findRawSecrets(document: unknown): readonly SecretFinding[] {
  const findings: SecretFinding[] = [];
  walkDocument(document, (value, path, _parent, nearest) => {
    // A key shaped like a token is refused like a value, and nothing below it is walked: any path under it would
    // carry the key into a message. The finding is the object that holds it.
    const key = path.at(-1);
    if (typeof key === 'string' && looksLikeRawSecret(undefined, key)) {
      findings.push({ path: path.slice(0, -1), atKey: [...path] });
      return false;
    }
    // The nearest KEY names the value — an item in a list under `api_keys:` is still a key.
    if (typeof value === 'string' && looksLikeRawSecret(nearest, value)) findings.push({ path: [...path] });
    return undefined;
  });
  return findings;
}

// ── A raw secret given to a flag (CFG-LEAK-W) ────────────────────────────────────────────────────────────────────────

/**
 * A raw secret given to a flag, found by the write rule: where it is, and a digest of `<name>\0<value>`. The digest is
 * in memory only — it tells a write whether a finding is one the file on disk already holds — and is never returned,
 * logged or put in an issue.
 */
export interface FlagFinding {
  readonly path: readonly (string | number)[];
  readonly digest: string;
}

/** A word that is exactly a flag: one or two dashes and a name, no value in it. */
const FLAG_ONLY = /^-{1,2}([A-Za-z0-9][A-Za-z0-9_.-]*)$/u;

/** A flag glued to its value by `=`: `--token=v`, `-k=v`. */
const FLAG_GLUED = /^-{1,2}([A-Za-z0-9][^=\s]*)=([\s\S]*)$/u;

/** A word that starts with `NAME=` or `NAME:` and a value: `API_KEY=v`, `Authorization: Bearer v`. */
const NESTED_PAIR = /^([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*[:=][ \t]*([\s\S]*)$/u;

/** A header's name that is a credential by itself, whatever it ends in. */
const CREDENTIAL_HEADER = /^(?:authorization|cookie)$/iu;

/** The scheme word an `Authorization` value may start with; the credential is what follows it. */
const AUTH_SCHEME = /^(?:bearer|basic|token)[ \t]+/iu;

/** One pair of matching quotes around a value. */
const QUOTED_VALUE = /^(["'])([\s\S]*)\1$/u;

/** The shortest URL password the rule judges: a URL password has no entropy convention (E6). */
const MIN_URL_PASSWORD = 8;

/** White space in a string, and a run of it to split at. */
const ANY_BLANK = /\s/u;
const BLANK_RUNS = /\s+/u;

export const flagDigest = (name: string, value: string): string =>
  createHash('sha256').update(`${name.toLowerCase()}\0${value}`, 'utf8').digest('hex');

/** The value as the secret test reads it: unquoted, and past an `Authorization` scheme word. */
function secretPart(value: string): string {
  const inner = QUOTED_VALUE.exec(value)?.[2] ?? value;
  return inner.trim().replace(AUTH_SCHEME, '');
}

/** The pairs of one word: `[name, value]` of each raw secret it gives to a flag. `next` is the word after it, if any. */
function pairsOf(
  word: string,
  next: string | undefined,
): readonly { readonly name: string; readonly value: string; readonly onNext: boolean }[] {
  const pairs: { name: string; value: string; onNext: boolean }[] = [];
  const judged = (name: string, value: string, onNext = false): void => {
    const secret = secretPart(value);
    if (looksLikeRawSecret('token', secret)) pairs.push({ name, value: secret, onNext });
  };
  // A value that holds a nested key, from a flag or on its own: `--header=Authorization: Bearer v`, `API_KEY=v`.
  const nested = (text: string): void => {
    const pair = NESTED_PAIR.exec(text);
    const name = pair?.[1] ?? '';
    if (namesCredential(name) || CREDENTIAL_HEADER.test(name)) judged(name, pair?.[2] ?? '');
  };
  const glued = FLAG_GLUED.exec(word);
  if (glued !== null) {
    const [, name = '', value = ''] = glued;
    if (namesCredential(name)) judged(name, value);
    nested(value);
  }
  const flag = FLAG_ONLY.exec(word);
  if (flag !== null && next !== undefined && !next.startsWith('-') && namesCredential(flag[1] ?? ''))
    judged(flag[1] ?? '', next, true);
  nested(word);
  for (const [from, to] of urlPasswordCuts(word)) {
    const password = word.slice(from, to);
    // The mask's own stand-in is no password: a cut URL is not a finding (the net in `shownConfigText` reads shown text).
    if (to - from >= MIN_URL_PASSWORD && password !== HIDDEN_VALUE_TEXT)
      pairs.push({ name: 'password', value: password, onNext: false });
  }
  return pairs;
}

/**
 * Every raw secret a document gives to a FLAG (CFG-LEAK-W), by place and digest.
 *
 * Every list of strings, at any key and any depth, is a command line read as words; every string with blanks outside a
 * list is split into words at them; every other string is one word. A string with blanks is judged as a whole too, so
 * a nested key written with its blank (`Authorization: Bearer v`) is seen. Per word:
 * - **W1** `--token=v`, **W2** `--token` then `v` (the next word does not start with `-`);
 * - **W3** a nested `NAME=v` or `NAME: v` (`-e API_KEY=v`, `Authorization: Bearer v`), also inside a W1 or W2 value;
 * - **W4** a URL's user password (`scheme://user:PASS@host`) of at least {@link MIN_URL_PASSWORD} characters.
 *
 * The NAME test is the one a raw-secret key uses ({@link endsInCredentialWord}, shared with the read mask) on the name with its dashes stripped, or
 * `Authorization` / `Cookie` as a nested key: `--token`, `--api-key`, `--client-secret`, `--password`, `--key` count;
 * `--token-file`, `--auth`, `--auth-mode`, `--header` and a one-letter flag do not. The VALUE test is
 * {@link looksLikeRawSecret} past its name gate: unquoted, at least 16 characters, no white space, no pointer
 * (`${secret:NAME}`, `$NAME`, `${NAME}`), no path or URL, entropy 3.5. A read mask may over-hide; a write rule must not
 * over-refuse, so this is the narrow, certain one, and every pair it finds is cut by the read mask, or the text
 * holding it is withheld.
 *
 * Linear in the document: each word is read a bounded number of times, whatever it holds.
 */
export function findFlagSecrets(document: unknown): readonly FlagFinding[] {
  const found = new Map<string, FlagFinding>();
  const add = (path: readonly (string | number)[], name: string, value: string): void => {
    const digest = flagDigest(name, value);
    found.set(JSON.stringify([path, digest]), { path, digest });
  };
  const judge = (
    word: string,
    next: string | undefined,
    path: readonly (string | number)[],
    nextPath: readonly (string | number)[],
  ): void => {
    for (const pair of pairsOf(word, next)) add(pair.onNext ? nextPath : path, pair.name, pair.value);
  };
  /** One string: as a whole, and — with blanks in it — as the words it is made of. */
  const judgeString = (
    text: string,
    next: string | undefined,
    path: readonly (string | number)[],
    nextPath: readonly (string | number)[],
  ): void => {
    judge(text, next, path, nextPath);
    if (!ANY_BLANK.test(text)) return;
    const words = text.split(BLANK_RUNS).filter(word => word !== '');
    words.forEach((word, index) => {
      judge(word, words[index + 1], path, path);
    });
  };
  walkDocument(document, (value, path, parent) => {
    if (typeof value !== 'string') return;
    const here = [...path];
    if (!Array.isArray(parent)) return judgeString(value, undefined, here, here);
    // An item of a list: the word after it is the item after it, when that is a string too.
    const index = path.at(-1) as number;
    const after: unknown = parent[index + 1];
    judgeString(value, typeof after === 'string' ? after : undefined, here, [...path.slice(0, -1), index + 1]);
  });
  return [...found.values()];
}

/** Whether `character` is one character of whitespace (what `\s` and `trim` both mean). */
const isBlank = (character: string): boolean => character !== '' && character.trim() === '';

/**
 * A line's `key: value` — the key and the value without quotes or a list dash: enough to ask
 * {@link looksLikeRawSecret}. Read by hand, left to right, each character looked at a bounded number of times: a
 * pattern for this (a lazy key beside `\s*`, a lazy value before `\s*$`) backtracks cubically on a line of blanks, and
 * one 4 KiB line of spaces took seconds.
 *
 * The shape it reads: blanks; an optional `-` and at least one blank; an optional quote; the KEY, one or more
 * characters up to the first `:`, quote or `#`; an optional closing quote and blanks; the `:`; then the VALUE, the
 * rest, trimmed, without one opening and one closing quote. A `#` before the colon is a comment, so no key: a comment
 * line is looked at for known key shapes only. A key that ends at the colon is trimmed; one closed by a quote is kept
 * as quoted.
 */
function keyValueOfLine(line: string): { readonly key: string; readonly value: string } | undefined {
  let rest = line.trimStart();
  if (rest.startsWith('-')) {
    const afterDash = rest.slice(1).trimStart();
    if (afterDash.length < rest.length - 1) rest = afterDash;
  }
  if (rest.startsWith('"') || rest.startsWith("'")) rest = rest.slice(1);
  let end = 0;
  while (end < rest.length && !':"\'#'.includes(rest.charAt(end))) end += 1;
  if (end === 0 || end === rest.length) return undefined;
  let colon = end;
  const quoted = rest.charAt(end) === '"' || rest.charAt(end) === "'";
  if (quoted) {
    colon += 1;
    while (isBlank(rest.charAt(colon))) colon += 1;
  }
  if (rest.charAt(colon) !== ':') return undefined;
  const key = quoted ? rest.slice(0, end) : rest.slice(0, end).trimEnd();
  let value = rest.slice(colon + 1).trim();
  if (value.startsWith('"') || value.startsWith("'")) value = value.slice(1);
  if (value.endsWith('"') || value.endsWith("'")) value = value.slice(0, -1);
  return { key, value };
}

/**
 * The first line (1-based) of the RAW TEXT of a file that holds anything shaped like a secret, or `undefined`. It
 * scans what {@link findRawSecrets} cannot: a file that does not parse, and a comment or a tag of one that does (the
 * parsed walk sees values only). Line by line: a known key shape anywhere on the line, or a high-entropy value under a
 * key that names a credential. It answers a line number and nothing else: never WHAT is there.
 *
 * Linear in the text: lines are cut at `\n` by hand (a trailing `\r` dropped), each line is read once by
 * {@link keyValueOfLine}, and every pattern sees at most {@link SCAN_WINDOW} characters at a time.
 */
export function rawTextSecretLine(text: string): number | undefined {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? '';
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (looksLikeRawSecret(undefined, line)) return index + 1;
    const pair = keyValueOfLine(line);
    if (pair !== undefined && looksLikeRawSecret(pair.key, pair.value)) return index + 1;
  }
  return undefined;
}

/** Whether {@link rawTextSecretLine} finds a line: a caller that gets `true` withholds the text. */
export function rawTextHoldsSecret(text: string): boolean {
  return rawTextSecretLine(text) !== undefined;
}
