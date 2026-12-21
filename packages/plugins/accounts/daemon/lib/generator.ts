/**
 * THE PASSWORD GENERATOR (W4-1a; https://ferretry-secrets.pages.dev/accounts/ "Generator and change password").
 * Pure: the only source of chance is the injected {@link Rng}, so a test can drive it and a reader can see that nothing
 * else decides a character. It runs INSIDE the daemon and its value goes straight into a seal; no route returns it.
 *
 * - Three styles: `random` (24 letters, digits and symbols), `words` (four words and a separator) and `pin` (8 digits).
 * - A site's constraints: a field's `maxlength` and a `passwordrules` attribute (Apple's grammar, which the WHATWG
 *   proposal shares): `required:` and `allowed:` character classes, `minlength`, `maxlength`, `max-consecutive`.
 * - NO MODULO BIAS: a character is always `rng.below(alphabet.length)` and the index IS the answer. The default RNG is
 *   `node:crypto` `randomInt`, which rejection-samples; nothing here ever takes a remainder of a random number.
 */
import { randomInt } from 'node:crypto';
import { LOGIN_PASSWORD_MAX_LENGTH, LOGIN_PASSWORD_MIN_LENGTH } from '../../contract/routes/login-entries.ts';
import {
  GENERATOR_DEFAULTS,
  GENERATOR_LIMITS,
  type GENERATOR_SEPARATORS,
  type PASSWORD_STYLES,
} from '../../contract/routes/password-history.ts';
import { WORDS } from './generator-words.ts';

type PasswordStyle = (typeof PASSWORD_STYLES)[number];

/** A uniform integer in `[0, bound)`. The one source of chance. */
export interface Rng {
  below(bound: number): number;
}

/** The CSPRNG: `node:crypto` rejection-samples `randomInt`, so every value is equally likely. */
export const cryptoRng: Rng = { below: bound => randomInt(bound) };

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
/** Symbols every common password field takes: no quote, backslash, space or angle bracket. */
const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?';
const DEFAULT_ALPHABET = LOWER + UPPER + DIGITS + SYMBOLS;

const DEFAULTS = GENERATOR_DEFAULTS;
const LIMITS = GENERATOR_LIMITS;
type Separator = (typeof GENERATOR_SEPARATORS)[number];

/** A class a rule names: the characters it stands for. Several sets are one requirement each. */
type CharSet = string;

export interface PasswordRules {
  readonly minlength?: number;
  readonly maxlength?: number;
  readonly maxConsecutive?: number;
  /** Every one of these must be present at least once. */
  readonly required: readonly CharSet[];
  /** What may appear. Absent: anything the defaults and the required sets allow. */
  readonly allowed?: CharSet;
}

const NAMED: Readonly<Record<string, CharSet>> = {
  upper: UPPER,
  lower: LOWER,
  digit: DIGITS,
  special: '-~!@#$%^&*_+=|(){}[]:;<>,.?',
  // Both mean "any printable": the generator stays with the safe default alphabet, which is inside them.
  'ascii-printable': DEFAULT_ALPHABET,
  unicode: DEFAULT_ALPHABET,
};

/** One class token: a name, or a custom set in brackets (`[-().&@?'#,/"+]`). Anything else is not a class. */
function classOf(token: string): CharSet | undefined {
  const named = NAMED[token.toLowerCase()];
  if (named !== undefined) return named;
  if (token.length >= 3 && token.startsWith('[') && token.endsWith(']')) {
    const unique = [...new Set([...token.slice(1, -1)])].filter(char => char >= '!' && char <= '~');
    return unique.length === 0 ? undefined : unique.join('');
  }
  return undefined;
}

/** Splits `a, b, [x,y]` at the commas that are outside brackets. */
function classTokens(value: string): readonly string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '[') depth += 1;
    if (char === ']') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      tokens.push(current.trim());
      current = '';
    } else current += char;
  }
  tokens.push(current.trim());
  return tokens.filter(token => token.length > 0);
}

/** A positive whole number, or nothing (a malformed bound is ignored, as a browser ignores a malformed rule). */
const whole = (text: string): number | undefined =>
  /^\d+$/u.test(text.trim()) ? Math.min(Number.MAX_SAFE_INTEGER, Number(text.trim())) : undefined;

/**
 * Reads a `passwordrules` attribute. A rule it cannot read is skipped, never fatal: a site's typo must not stop the
 * owner from getting a password. `undefined` when nothing in it constrains anything.
 */
export function parsePasswordRules(text: string): PasswordRules | undefined {
  let minlength: number | undefined;
  let maxlength: number | undefined;
  let maxConsecutive: number | undefined;
  const required: CharSet[] = [];
  const allowedSets: CharSet[] = [];
  for (const part of text.split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (name === 'minlength') minlength = whole(value) ?? minlength;
    else if (name === 'maxlength') maxlength = whole(value) ?? maxlength;
    else if (name === 'max-consecutive') maxConsecutive = whole(value) ?? maxConsecutive;
    else if (name === 'required' || name === 'allowed') {
      const sets = classTokens(value).flatMap(token => classOf(token) ?? []);
      if (sets.length === 0) continue;
      // The comma-separated classes of ONE `required` clause are alternatives: one character of any of them meets it
      // (Apple's grammar). Separate clauses are separate requirements.
      if (name === 'required') required.push([...new Set(sets.join(''))].join(''));
      else allowedSets.push(...sets);
    }
  }
  const allowed = allowedSets.length === 0 ? undefined : [...new Set(allowedSets.join(''))].join('');
  const rules: PasswordRules = {
    ...(minlength === undefined ? {} : { minlength }),
    ...(maxlength === undefined ? {} : { maxlength }),
    ...(maxConsecutive === undefined || maxConsecutive < 1 ? {} : { maxConsecutive }),
    required,
    ...(allowed === undefined ? {} : { allowed }),
  };
  const constrains =
    minlength !== undefined ||
    maxlength !== undefined ||
    rules.maxConsecutive !== undefined ||
    required.length > 0 ||
    allowed !== undefined;
  return constrains ? rules : undefined;
}

export interface GenerateRequest {
  readonly style: PasswordStyle;
  /** Characters (random), words (words) or digits (pin). Absent: the style's default. */
  readonly length?: number | undefined;
  readonly separator?: Separator | undefined;
  /** The field's `maxlength`, when a recipe step saw one. */
  readonly maxlength?: number | undefined;
  /** The field's `passwordrules` text, when a recipe step saw one. */
  readonly rules?: string | undefined;
}

export interface Generated {
  /** The value. It goes into a seal and nowhere else. */
  readonly value: string;
  /** The style that was made: `words` becomes `random` when a site's rules cannot be met with words. */
  readonly style: PasswordStyle;
  /** How many characters it has: the one fact about it the owner is told. */
  readonly length: number;
  /** A site rule or a `maxlength` shaped it. */
  readonly ruleApplied: boolean;
}

/** A site's rules that cannot all be met (`maxlength` below the required classes, no digit allowed for a PIN). */
export class GeneratorRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeneratorRefused';
  }
}

const pick = (rng: Rng, from: string): string => from.charAt(rng.below(from.length));

function shuffled(rng: Rng, chars: readonly string[]): string[] {
  const out = [...chars];
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = rng.below(at + 1);
    [out[at], out[other]] = [out[other] as string, out[at] as string];
  }
  return out;
}

/** The longest run of one character in `value`. */
function longestRun(value: string): number {
  let longest = 0;
  let run = 0;
  let last = '';
  for (const char of value) {
    run = char === last ? run + 1 : 1;
    last = char;
    longest = Math.max(longest, run);
  }
  return longest;
}

/** Whether `value` meets every rule: length, an allowed alphabet, each required set, the run limit. */
export function meetsRules(value: string, rules: PasswordRules | undefined): boolean {
  if (rules === undefined) return true;
  if (rules.minlength !== undefined && value.length < rules.minlength) return false;
  if (rules.maxlength !== undefined && value.length > rules.maxlength) return false;
  if (rules.maxConsecutive !== undefined && longestRun(value) > rules.maxConsecutive) return false;
  const allowed = rules.allowed === undefined ? undefined : rules.allowed + rules.required.join('');
  if (allowed !== undefined && [...value].some(char => !allowed.includes(char))) return false;
  return rules.required.every(set => [...value].some(char => set.includes(char)));
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const ATTEMPTS = 64;

/** The rules the field's `maxlength` and the `passwordrules` text come to together; the tighter bound wins. */
function effectiveRules(request: GenerateRequest): PasswordRules | undefined {
  const parsed = request.rules === undefined ? undefined : parsePasswordRules(request.rules);
  if (request.maxlength === undefined) return parsed;
  const maxlength = Math.min(request.maxlength, parsed?.maxlength ?? request.maxlength);
  return { required: [], ...parsed, maxlength };
}

/**
 * THE FLOOR: a value shorter than `LOGIN_PASSWORD_MIN_LENGTH` (8) cannot be masked out of output safely, and a saved
 * password may not be one (the schema every other write goes through). A generated value is held to it the same way: it
 * is never made shorter, and a site whose field allows fewer characters is refused before anything is replaced.
 */
function withFloor(rules: PasswordRules | undefined): PasswordRules {
  const floored = { required: [], ...rules, minlength: Math.max(rules?.minlength ?? 0, LOGIN_PASSWORD_MIN_LENGTH) };
  if (floored.minlength > LOGIN_PASSWORD_MAX_LENGTH)
    throw new GeneratorRefused(
      `the site needs more than ${String(LOGIN_PASSWORD_MAX_LENGTH)} characters, more than a saved password can hold`,
    );
  if (floored.maxlength !== undefined && floored.maxlength < floored.minlength)
    throw new GeneratorRefused(
      `the site allows fewer than ${String(LOGIN_PASSWORD_MIN_LENGTH)} characters, too few to keep a password safely`,
    );
  return floored;
}

/** With no word from the site about what is needed, a random password has one of every kind. */
const DEFAULT_REQUIRED: readonly CharSet[] = [LOWER, UPPER, DIGITS, SYMBOLS];

function randomOf(rng: Rng, wanted: number, rules: PasswordRules | undefined): string {
  const required =
    rules !== undefined && rules.required.length > 0
      ? rules.required
      : rules?.allowed === undefined
        ? DEFAULT_REQUIRED
        : [];
  const alphabet = rules?.allowed === undefined ? DEFAULT_ALPHABET : rules.allowed;
  const pool = [...new Set(alphabet + required.join(''))].join('');
  const length = clamp(wanted, rules?.minlength ?? 1, rules?.maxlength ?? Number.MAX_SAFE_INTEGER);
  if (length < required.length)
    throw new GeneratorRefused('the site allows fewer characters than the kinds it requires');
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const chars = [...required.map(set => pick(rng, set))];
    while (chars.length < length) chars.push(pick(rng, pool));
    const value = shuffled(rng, chars).join('');
    if (meetsRules(value, rules)) return value;
  }
  throw new GeneratorRefused('the site rules could not be met together');
}

function pinOf(rng: Rng, wanted: number, rules: PasswordRules | undefined): string {
  const digits = rules?.allowed === undefined ? DIGITS : [...DIGITS].filter(d => rules.allowed?.includes(d)).join('');
  if (digits.length === 0) throw new GeneratorRefused('the site allows no digits, so no PIN can be made');
  const length = clamp(wanted, rules?.minlength ?? 1, rules?.maxlength ?? Number.MAX_SAFE_INTEGER);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const value = Array.from({ length }, () => pick(rng, digits)).join('');
    if (meetsRules(value, rules)) return value;
  }
  throw new GeneratorRefused('the site rules could not be met with a PIN');
}

/** Words that fit: as many as asked, then fewer (down to the minimum) while the site's length rules are not met. */
function wordsOf(rng: Rng, count: number, separator: string, rules: PasswordRules | undefined): string | undefined {
  for (let words = count; words >= LIMITS.words.min; words -= 1) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const value = Array.from({ length: words }, () => wordAt(rng)).join(separator);
      if (meetsRules(value, rules)) return value;
    }
  }
  return undefined;
}

const wordAt = (rng: Rng): string => WORDS[rng.below(WORDS.length)] as string;

/** Makes one password. `rng` defaults to the CSPRNG; a test drives it. */
export function generatePassword(request: GenerateRequest, rng: Rng = cryptoRng): Generated {
  const site = effectiveRules(request);
  const ruleApplied = site !== undefined;
  const rules = withFloor(site);
  const made = (value: string, style: PasswordStyle): Generated => ({
    value,
    style,
    length: value.length,
    ruleApplied,
  });
  if (request.style === 'pin')
    return made(pinOf(rng, clamp(request.length ?? DEFAULTS.pin, LIMITS.pin.min, LIMITS.pin.max), rules), 'pin');
  if (request.style === 'words') {
    const count = clamp(request.length ?? DEFAULTS.words, LIMITS.words.min, LIMITS.words.max);
    const words = wordsOf(rng, count, request.separator ?? '-', rules);
    if (words !== undefined) return made(words, 'words');
    // Words cannot meet this site (a digit is required, or too few characters): a random one can.
  }
  const wanted = clamp(
    request.style === 'random' ? (request.length ?? DEFAULTS.random) : DEFAULTS.random,
    LIMITS.random.min,
    LIMITS.random.max,
  );
  return made(randomOf(rng, wanted, rules), 'random');
}
