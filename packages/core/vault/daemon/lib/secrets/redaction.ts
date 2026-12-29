/**
 * Scrubbing known secret values out of anything this daemon is about to store or render.
 *
 * THIS IS THE PIECE THAT MAKES THE CLAIM TRUE. "A secret never appears in your transcripts" rests on
 * the daemon knowing the values and removing them; without it the promise is only "we did not put it
 * there on purpose", which is not a property anyone can rely on.
 *
 * IT FAILS CLOSED. A vault that cannot be opened means this daemon does not know what to scrub, and
 * text it cannot scrub is text it must not serve — so the failure travels to the caller, which turns
 * it into a refusal. Serving the raw text with a warning would be the leak; serving a blank would be
 * the "damaged state read as empty state" defect. A store that has simply never been written is a
 * different fact: there is nothing to mask and the text passes through unchanged.
 *
 * THE VAULT IS MATCHED, NEVER OPENED, BY A READ. The vault's values are decrypted once per vault VERSION into a
 * {@link KeyedMatcher} (keyed digests, no plaintext) that every read shares; a rotation, a new secret or a delete makes
 * the next read use a new one. What a read still opens fresh, and revokes when the work returns, are the values that are
 * NOT the vault's: the saved logins and 2FA seeds a plugin contributes, typed input, and the values a launch injected.
 * `batch` leases both and hands the work pure functions over them; a scrub kept past its work throws rather than
 * masking with a matcher or values the daemon has let go of.
 */

import { secretMask } from '../../../contract/index.ts';
import { mergeRanges, type TextRange } from './policy.ts';
import { encodedValuesIn } from './encoded-values.ts';
import { firstEscaped } from './json-spelling.ts';
import {
  ANCHOR_CHARS,
  contentInText,
  fingerprintOfValues,
  jsonSpellingsOf,
  type KeyedMatch,
  type KeyedMatcher,
} from './keyed-matcher.ts';

/**
 * The most characters the SYNCHRONOUS `text`, `cells` and `lines` take (joined). They cannot hand the event loop back, and an
 * agent can flood a text with a key's public prefix so that every copy costs an HMAC; 64 KiB of that is a few milliseconds.
 * More than this is a programming error (a caller whose text may be larger uses `textAsync`, `cellsAsync` or
 * `linesAsync`), so each throws a size sentence instead of masking: nothing unmasked leaves, and the sentence carries no text.
 */
export const SYNC_MASK_LIMIT = 64 * 1024;

/**
 * What a CUT output loses at its end: the last characters, replaced by a visible marker. A value the cut split leaves a
 * prefix of itself at the end; a prefix of 12 or more characters is recognised by the vault's matcher (its 32-bit anchor on
 * a value's first 12 characters), a shorter one cannot be (a short hash of it is brute-forceable), so the last 11 are
 * blanked whatever they are — no knowledge of any value needed. The cost is up to 11 real characters at a cut, counted
 * from before any trailing U+FFFD a split character left (the decoder's replacement characters hide nothing). (This
 * code serves a finished, capped child output only; it has no chunk boundary to hold characters back across.)
 */
const CUT_BLANK_CHARS = ANCHOR_CHARS - 1;
const CUT_ENTRY: MaskValue = { name: 'cut', value: '', marker: '…[cut]' };

/**
 * Values opened for ONE read and revoked after it: the saved logins and 2FA seeds a plugin contributes, and test
 * fixtures. Not the vault's — those are matched by digest (see {@link KeyedMaskSource}).
 */
interface RedactionValueSource {
  values(): Promise<ReadonlyMap<string, string>>;
}

/** A source that answers a matcher over its values instead of the values (the vault). It never opens one per read. */
interface KeyedMaskSource {
  matcher(): Promise<KeyedMatcher>;
}

/** What one read masks with: plaintext that lives for the read, and matchers that hold none. */
export interface OpenedMasks {
  readonly transient: ReadonlyMap<string, string>;
  readonly matchers: readonly KeyedMatcher[];
}

/** Where the masks of one read come from. A source that cannot open REJECTS, so the redactor fails closed. */
export interface MaskSources {
  open(): Promise<OpenedMasks>;
}

const NOTHING: OpenedMasks = { transient: new Map(), matchers: [] };

/** Anything a read may mask from: a value source, a keyed one (checked first: the vault also has `values()`), or both composed. */
export type MaskInput = RedactionValueSource | KeyedMaskSource | MaskSources;

export function maskSourcesOf(input: MaskInput): MaskSources {
  if ('open' in input) return input;
  if ('matcher' in input) return { open: async () => ({ transient: new Map(), matchers: [await input.matcher()] }) };
  return { open: async () => ({ transient: await input.values(), matchers: [] }) };
}

/**
 * Several sources as one, for masking. Their names cannot collide (a saved login is keyed
 * `login:<ID>:<field>`, a shape no vault name takes), and one that rejects rejects the whole open.
 */
export function combinedValues(...inputs: readonly MaskInput[]): MaskSources {
  return {
    open: async () => {
      const merged = new Map<string, string>();
      const matchers: KeyedMatcher[] = [];
      for (const opened of await Promise.all(inputs.map(async input => await maskSourcesOf(input).open()))) {
        for (const [name, value] of opened.transient) merged.set(name, value);
        matchers.push(...opened.matchers);
      }
      return { transient: merged, matchers };
    },
  };
}

/**
 * The masks of one read, as pure functions.
 *
 * Valid ONLY while the `batch` that handed it over is running: a scrub kept past that throws rather
 * than masking with values the daemon has since let go of. So the work given to `batch` is
 * synchronous by design — an `await` inside it would end the batch before the scrubbing after it.
 */
export interface Scrub {
  /**
   * ASYNC on purpose: a file verdict is scanned in slices with the event loop handed back between them, so a 32 MiB
   * file never holds the main thread. The masks are captured when it is called, so the read ending mid-scan costs
   * nothing; the caller must still await it inside the read.
   */
  holdsEncodedValue(
    bytes: Uint8Array,
    minimumValueLength?: number,
    wideOnly?: boolean,
    additional?: readonly MaskValue[],
  ): Promise<boolean>;
  /** Synchronous: it cannot hand the event loop back, so it takes at most 64 KiB and throws above that (fail closed); a caller whose text may be large (a transcript, a tool output) uses {@link textAsync}. */
  text(text: string, cut?: boolean, additional?: readonly MaskValue[]): string;
  /** {@link text} for a text of any size: sliced by work, the event loop handed back between slices. Await it inside the read. */
  textAsync(text: string, cut?: boolean, additional?: readonly MaskValue[]): Promise<string>;
  data(value: unknown, additional?: readonly MaskValue[]): unknown;
  /** {@link data} for a value of any size: every string through {@link textAsync}'s cover, and the loop handed a turn wherever the walk has held it for a slice. */
  dataAsync(value: unknown, additional?: readonly MaskValue[]): Promise<unknown>;
  /** WHERE `text` holds a known value: merged ranges of UTF-16 offsets, never the value. For masking by position. Synchronous: it cannot hand the event loop back, so a caller with a large text uses {@link coverAsync}. */
  cover(text: string, additional?: readonly MaskValue[], minimumValueLength?: number): readonly TextRange[];
  /** {@link cover} for a text of any size: sliced by work, the event loop handed back between slices. Await it inside the read. */
  coverAsync(
    text: string,
    additional?: readonly MaskValue[],
    minimumValueLength?: number,
  ): Promise<readonly TextRange[]>;
  /**
   * How many trailing characters of `text` could be the START of a known value that a longer text would complete: what a
   * GROWING text (a reply draft) must keep back until more arrives. The rule is the cut output's: a prefix of 12 or more
   * characters is found by the matcher's anchor (and a plain value's exact prefix), and a shorter one cannot be known
   * without a hash of a short prefix, so the last 11 characters are always held. Never less than min(11, length). Synchronous,
   * so at most 64 KiB (it throws above that, as {@link text} does).
   */
  heldBack(text: string, additional?: readonly MaskValue[]): number;
  /** A keyed digest of every value this scrub masks, for keeping a verdict while the set is unchanged. Never a value. */
  fingerprint(additional?: readonly MaskValue[]): string;
}

/** Daemon-only entries for one masking pass; duplicate names preserve both sides of a rotation. */
export interface MaskValue {
  readonly name: string;
  readonly value: string;
  readonly input?: true;
  readonly marker?: string;
}

export const namedMasks = (values: ReadonlyMap<string, string>): readonly MaskValue[] =>
  [...values].map(([name, value]) => ({ name, value }));

/**
 * What the operator read surface asks of redaction, expressed where that surface can depend on it
 * without depending on the secret subsystem at all.
 */
export interface TextRedactor {
  redact(text: string): Promise<string>;
  redactData(value: unknown): Promise<unknown>;
  /** Many strings under ONE vault open. A vault that cannot be opened rejects before `work` runs. */
  batch<T>(work: (scrub: Scrub) => T): Promise<T>;
  /**
   * ONE open held across ASYNC work (a child run): the values are opened first, so a source that cannot open rejects
   * before `work` starts, and are revoked when `work` settles. The plaintext lives for that one run and no longer.
   */
  scoped<T>(work: (scrub: Scrub) => Promise<T>): Promise<T>;
}

/** The scrub of a daemon with nothing to hide. */
const IDENTITY_SCRUB = scrubValues(() => NOTHING);

/** A redactor for a daemon with no secret store wired: it has nothing to scrub and says so by
 *  returning its input. It exists so the read surface has one shape to depend on. */
export const NO_REDACTION: TextRedactor = {
  redact: async text => text,
  redactData: async value => value,
  batch: async work => work(IDENTITY_SCRUB),
  scoped: async work => await work(IDENTITY_SCRUB),
};

/** Masks every known value. See `policy.redactSecretValues` for exactly what that does and does not
 *  catch — in particular that a value an agent deliberately transformed is not recognisable. */
export class SecretRedactor implements TextRedactor {
  private readonly masks: MaskSources;

  constructor(masks: MaskInput) {
    this.masks = maskSourcesOf(masks);
  }

  async redact(text: string): Promise<string> {
    return await this.scoped(async scrub => await scrub.textAsync(text));
  }

  async redactData(value: unknown): Promise<unknown> {
    return await this.scoped(async scrub => await scrub.dataAsync(value));
  }

  async batch<T>(work: (scrub: Scrub) => T): Promise<T> {
    const { scrub, release } = await this.lease();
    try {
      return work(scrub);
    } finally {
      release();
    }
  }

  async scoped<T>(work: (scrub: Scrub) => Promise<T>): Promise<T> {
    const { scrub, release } = await this.lease();
    try {
      return await work(scrub);
    } finally {
      release();
    }
  }

  /** One open of the values, and the way to revoke it, so a scrub that escaped its work holds nothing. */
  private async lease(): Promise<{ readonly scrub: Scrub; readonly release: () => void }> {
    let opened: OpenedMasks | undefined = await this.masks.open();
    const current = (): OpenedMasks => {
      if (opened === undefined) throw new Error('a scrub was used after the batch that opened its values ended');
      return opened;
    };
    return {
      scrub: scrubValues(current),
      release: () => {
        opened = undefined;
      },
    };
  }
}

/** One value set and one pass over ORIGINAL bytes, for vault, contributed, injected and typed values. */
export function scrubValues(opened: () => OpenedMasks): Scrub {
  /** The plaintext entries (contributed, typed, injected) and the matchers, read once per call so a revoked scrub throws. */
  const masks = (additional: readonly MaskValue[] = []): Masks => {
    const now = opened();
    return { plain: [...namedMasks(now.transient), ...additional], matchers: now.matchers };
  };
  const data = (value: unknown, found: Masks): unknown => {
    if (typeof value === 'string') return redactOutput(value, found, false);
    if (Array.isArray(value)) return value.map(item => data(item, found));
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [redactOutput(key, found, false), data(item, found)]),
      );
    return value;
  };
  /**
   * {@link data} walking the same shapes, every string masked by the sliced cover, and a turn handed back wherever the walk
   * has held the thread for a slice. The walk is paced by WORK: a string, a key and every other node (a number, a null, a
   * list's item) each count, so a value of a million numbers or an object of a hundred thousand keys is not one long run.
   */
  const dataAsync = async (value: unknown, found: Masks, pace: Pace): Promise<unknown> => {
    if (typeof value === 'string') {
      const masked = await redactOutputAsync(value, found, false);
      await pace(STRING_UNITS);
      return masked;
    }
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) {
        // A leaf that is not text (a number, a boolean, null) is itself, with no call of its own.
        items.push(isLeaf(item) ? item : await dataAsync(item, found, pace));
        await pace(NODE_UNITS);
      }
      return items;
    }
    if (value !== null && typeof value === 'object') {
      // Built key by key (what `Object.fromEntries` does in one step): a key named `__proto__` stays an own property.
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        const masked = await redactOutputAsync(key, found, false);
        Object.defineProperty(out, masked, {
          value: await dataAsync(item, found, pace),
          writable: true,
          enumerable: true,
          configurable: true,
        });
        await pace(STRING_UNITS);
      }
      return out;
    }
    return value;
  };
  return {
    holdsEncodedValue: async (bytes, minimumValueLength, wideOnly, additional) => {
      const found = masks(additional);
      for (const matcher of found.matchers) if (await matcher.holds(bytes, minimumValueLength, wideOnly)) return true;
      return encodedValuesIn(
        bytes,
        found.plain.map(entry => entry.value),
        minimumValueLength,
        wideOnly,
      );
    },
    text: (text, cut = false, additional) => {
      const found = masks(additional);
      if (text.length > SYNC_MASK_LIMIT)
        throw new Error(`${text.length} characters are too large for the synchronous text; use textAsync`);
      return redactOutput(text, found, cut);
    },
    textAsync: async (text, cut = false, additional) => await redactOutputAsync(text, masks(additional), cut),
    heldBack: (text, additional) => {
      const found = masks(additional);
      if (text.length > SYNC_MASK_LIMIT)
        throw new Error(`${text.length} characters are too large for the synchronous heldBack`);
      return heldBackOf(text, found);
    },
    data: (value, additional) => data(value, masks(additional)),
    dataAsync: async (value, additional) => await dataAsync(value, masks(additional), pacer()),
    cover: (text, additional, minimumValueLength) =>
      mergeRanges(
        matches(text, masks(additional), false, minimumValueLength).map(({ start, end }) => ({ start, end })),
      ),
    coverAsync: async (text, additional, minimumValueLength) =>
      mergeRanges(
        (await matchesAsync(text, masks(additional), false, minimumValueLength)).map(({ start, end }) => ({
          start,
          end,
        })),
      ),
    fingerprint: additional => {
      const found = masks(additional);
      return fingerprintOfValues(
        found.plain.map(entry => entry.value),
        found.matchers.flatMap(matcher => matcher.valueDigests),
      );
    },
  };
}

/** The two kinds of mask one pass runs: plaintext entries that live for the read, and matchers that hold none. */
interface Masks {
  readonly plain: readonly MaskValue[];
  readonly matchers: readonly KeyedMatcher[];
}

interface Match extends TextRange {
  readonly entry: MaskValue;
}

/** What a page may put between the digits of a number it reformats: spaces (no-break too), dots, hyphens, dashes, the minus sign, a soft hyphen and zero-width characters. */
const DIGIT_GAP = '[\\s.\\u2010-\\u2015\\u2212\\u00AD\\u200B-\\u200D\\u2060-]*';
const NUMBER_SHAPE = /^[\d\s.\u2010-\u2015\u2212\u00AD\u200B-\u200D\u2060-]+$/u;
const MIN_NUMBER_DIGITS = 8;

/** Cached per held entry, so the pattern is built once per read and goes when the entry does. */
const numberPatterns = new WeakMap<MaskValue, RegExp | null>();

/**
 * A just-typed number (a card number) is found however the page spaces it ("4111 1111 1111 1111", "4111-1111-..."):
 * eight or more digits and nothing but digits and gaps. The digits must all be present and in order, so a different
 * number is not matched. Any other value is a plain exact match.
 */
function numberPattern(entry: MaskValue): RegExp | undefined {
  if (entry.input !== true) return undefined;
  let pattern = numberPatterns.get(entry);
  if (pattern === undefined) {
    const digits = entry.value.replace(/\D/gu, '');
    pattern =
      digits.length < MIN_NUMBER_DIGITS || !NUMBER_SHAPE.test(entry.value)
        ? null
        : new RegExp([...digits].join(DIGIT_GAP), 'gu');
    numberPatterns.set(entry, pattern);
  }
  return pattern ?? undefined;
}

/**
 * What `text` may hold of a value: itself, itself without its last line break, and how JSON writes it. Those of JSON are made only for a text
 * that could hold one: it has a backslash and, where it is asked for `whole` ones, the value's beginning up to the first character JSON
 * writes another way.
 */
function spellingsOf(value: string, text: string, whole: boolean): readonly string[] {
  const content = contentInText(value);
  const spelled = content === undefined ? [value] : [value, content];
  if (!text.includes('\\')) return spelled;
  const plain = firstEscaped(value);
  if (plain === -1 || (whole && !text.includes(value.slice(0, plain)))) return spelled;
  return [...spelled, ...jsonSpellingsOf(value)];
}

function occurrences(text: string, entry: MaskValue): TextRange[] {
  const found: TextRange[] = [];
  const pattern = numberPattern(entry);
  if (pattern !== undefined) {
    pattern.lastIndex = 0;
    for (let hit = pattern.exec(text); hit !== null; hit = pattern.exec(text))
      found.push({ start: hit.index, end: hit.index + hit[0].length });
    return found;
  }
  for (const value of spellingsOf(entry.value, text, true))
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1))
      found.push({ start: at, end: at + value.length });
  return found;
}

function matches(text: string, masks: Masks, cut: boolean, minimumValueLength = 0): Match[] {
  return collect(
    text,
    masks,
    cut,
    minimumValueLength,
    masks.matchers.flatMap(matcher => matcher.matches(text, minimumValueLength)),
  );
}

/** {@link matches}, with the vault's matchers asked through their sliced scan: the event loop is handed back wherever a budget of work has passed. */
async function matchesAsync(text: string, masks: Masks, cut: boolean, minimumValueLength = 0): Promise<Match[]> {
  const vault: KeyedMatch[] = [];
  // A loop, not `push(...found)`: a text full of a short value has more matches than a call may take as arguments.
  for (const matcher of masks.matchers)
    for (const match of await matcher.matchesAsync(text, minimumValueLength)) vault.push(match);
  return collect(text, masks, cut, minimumValueLength, vault);
}

/** Milliseconds the walk of a large value holds the thread before it hands the event loop a turn (a macrotask: `Bun.sleep(0)`, never `setImmediate`). */
const SLICE_MS = 8;

/** A value the walk returns as it is: neither text, a list nor an object. */
const isLeaf = (value: unknown): boolean => typeof value !== 'string' && (value === null || typeof value !== 'object');

/**
 * `await pace(units)` hands the event loop a turn once the caller has held the thread for {@link SLICE_MS}. The clock is
 * read only after {@link LOOK_UNITS} of work have been reported (a clock read per number would cost more than the number):
 * a string or a key is a whole look, a plain node a small part of one.
 */
type Pace = (units: number) => Promise<void>;
const LOOK_UNITS = 256;
const STRING_UNITS = LOOK_UNITS;
const NODE_UNITS = 1;
function pacer(): Pace {
  let turn = performance.now();
  let owed = 0;
  return async units => {
    owed += units;
    if (owed < LOOK_UNITS) return;
    owed = 0;
    if (performance.now() - turn < SLICE_MS) return;
    await Bun.sleep(0);
    turn = performance.now();
  };
}

/** Every match of one text, given what the vault's matchers found in it (sync or sliced: the caller chose). */
function collect(
  text: string,
  masks: Masks,
  cut: boolean,
  minimumValueLength: number | undefined,
  vault: readonly KeyedMatch[],
): Match[] {
  const found: Match[] = [];
  // The vault's matches come first, so on a tie the vault's name labels the run, as it did when it led the list.
  for (const { start, end, name } of vault) found.push({ start, end, entry: { name, value: '' } });
  const ordered = masks.plain
    .filter(entry => entry.value !== '' && entry.value.length >= (minimumValueLength ?? 0))
    .sort((a, b) => b.value.length - a.value.length);
  for (const entry of ordered) for (const { start, end } of occurrences(text, entry)) found.push({ start, end, entry });
  if (cut) {
    const tails: Match[] = [];
    const plain = cutValue(text, ordered);
    if (plain !== undefined) tails.push(plain);
    for (const matcher of masks.matchers) {
      const tail = matcher.cut(text);
      if (tail !== undefined) tails.push({ start: tail.start, end: tail.end, entry: { name: tail.name, value: '' } });
    }
    // The longest tail wins; on a tie the earlier source (plaintext, then the vault) keeps it.
    const longest = tails.reduce<Match | undefined>(
      (best, tail) => (best === undefined || tail.end - tail.start > best.end - best.start ? tail : best),
      undefined,
    );
    if (longest !== undefined) found.push(longest);
    if (text.length > 0) {
      // The last 11 characters BEFORE any trailing U+FFFD: a split character's replacement is not one of them, so it
      // cannot push a value's 10th or 11th character out of the blank.
      let body = text.length;
      while (body > 0 && text.charCodeAt(body - 1) === 0xfffd) body--;
      found.push({ start: Math.max(0, body - CUT_BLANK_CHARS), end: text.length, entry: CUT_ENTRY });
    }
  }
  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}

/**
 * Where a cut output would be masked from, as a count of trailing characters: the SAME rule {@link collect} applies to a cut
 * output (the longest plain-value prefix, the matcher's anchor hit, the last 11 characters before any trailing U+FFFD),
 * answered as a length so a caller can hold those characters back from a text that is still growing.
 */
function heldBackOf(text: string, masks: Masks): number {
  const ordered = masks.plain.filter(entry => entry.value !== '');
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0xfffd) end--;
  let start = Math.max(0, end - CUT_BLANK_CHARS);
  const plain = cutValue(text, ordered);
  if (plain !== undefined) start = Math.min(start, plain.start);
  for (const matcher of masks.matchers) {
    const tail = matcher.cut(text);
    if (tail !== undefined) start = Math.min(start, tail.start);
  }
  return text.length - start;
}

/** Today's whole-value and cut-prefix rules, with their ranges collected before replacing any bytes. */
function redactOutput(text: string, masks: Masks, cut: boolean): string {
  return replaced(text, matches(text, masks, cut));
}

/** {@link redactOutput} with the matching sliced by work: for a text of any size. */
async function redactOutputAsync(text: string, masks: Masks, cut: boolean): Promise<string> {
  return replaced(text, await matchesAsync(text, masks, cut));
}

/** The text with every run of `found` (sorted by start) replaced by its marker. */
function replaced(text: string, found: readonly Match[]): string {
  let output = '';
  let at = 0;
  for (let index = 0; index < found.length; ) {
    const first = found[index++];
    if (first === undefined) break;
    let end = first.end;
    const run = [first];
    // Touching matches keep their own labels; overlapping matches must hide the entire union.
    for (let next = found[index]; next !== undefined && next.start < end; next = found[++index]) {
      end = Math.max(end, next.end);
      run.push(next);
    }
    // A real match that covers the whole run names it (the cut's blank only widens a run, it labels nothing a secret did).
    const same = run.filter(match => match.start === first.start && match.end === end);
    const covering = same.find(match => match.entry !== CUT_ENTRY) ?? same[0];
    const real = run.filter(match => match.entry !== CUT_ENTRY);
    const mixed = real.some(match => match.entry.input) && real.some(match => !match.entry.input);
    const marker =
      covering === undefined || mixed ? '[redacted]' : (covering.entry.marker ?? secretMask(covering.entry.name));
    output += text.slice(at, first.start) + marker;
    at = end;
  }
  return output + text.slice(at);
}

/**
 * Masks the BEGINNING of a value that a cut left at the very end of the text.
 *
 * A WHOLE-VALUE MATCH CANNOT SEE IT. Output is capped before it reaches redaction — and a timeout
 * kills the child mid-write — so a value straddling the cut arrives as a prefix that is not the value
 * and passes straight through, handing the reader that many characters of the credential. The cost of
 * the fix is that a truncated output whose last characters merely LOOK like the start of a value loses
 * them to a mask; on output that was already cut short that is the right side to err on.
 *
 * A byte cut can split a character, which the decoder writes as U+FFFD, so trailing replacement
 * characters are set aside before matching — otherwise one would shield the prefix in front of it.
 */
function cutValue(text: string, values: readonly MaskValue[]): Match | undefined {
  // A loop, not a regex: a regular expression that matches keeps its input reachable (`RegExp.input`), and this input is unmasked.
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0xfffd) end--;
  const body = text.slice(0, end);
  let longest: { readonly entry: MaskValue; readonly length: number } | undefined;
  for (const entry of values)
    for (const value of spellingsOf(entry.value, body, false))
      for (let length = Math.min(value.length - 1, body.length); length > (longest?.length ?? 0); length--)
        if (body.endsWith(value.slice(0, length))) {
          longest = { entry, length };
          break;
        }
  return longest === undefined
    ? undefined
    : { start: body.length - longest.length, end: text.length, entry: longest.entry };
}
