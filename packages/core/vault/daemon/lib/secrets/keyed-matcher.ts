/**
 * Finding known secret values in text and bytes WITHOUT holding them: the vault's one matcher per vault version.
 *
 * THE RULE THIS FILE KEEPS (it replaces "nothing is retained" for the VAULT, owner decision Q1): after
 * {@link KeyedMatcher.build} returns, nothing it holds can be read back as a value. It holds a random per-boot key,
 * keyed HMAC-SHA256 digests (ONE per value or spelling), ONE 32-bit rolling number per value (or per spelling, below),
 * lengths and secret NAMES. The plaintext map the build was given is the caller's, and the caller lets it go. No regular
 * expression ever touches a value here: a successful match leaves its whole input in the engine's `RegExp.input` /
 * `lastMatch` statics, which would keep a PEM key alive after the build (a test reads the heap right after the build).
 *
 * HOW A MATCH IS FOUND, in two steps so the cheap one runs everywhere and the strong one almost nowhere:
 *   1. a rolling hash over the first min(length, 12) units of each value is slid across the text, one multiply per
 *      unit, and looked up in a bitset. That says "a value MIGHT start here", with a ~1/2^22 false alarm per position.
 *   2. only on a hit is the whole window hashed with HMAC-SHA256 and compared to the stored digest. A hash collision
 *      costs one HMAC; it can never mask text that is not a value, because the digest decides.
 * Bytes are scanned with the SAME text anchors: UTF-8 and latin1 read each byte as a unit, UTF-16 reads 16-bit units
 * (little and big endian, both byte alignments), and a hit is verified by an HMAC of the window as the value's text.
 *
 * WHAT A HEAP-HOLDER LEARNS, named here so nobody describes this as more than it is. Someone who reads the daemon's
 * whole memory holds the key too, so they can test a guess against a digest: a value of fewer than 12 characters, or of
 * low entropy (a PIN), falls to that by brute force, and no storage choice prevents it. For a longer value of n
 * characters they hold ONE 32-bit equation on its first 12 characters (the anchor) and ONE full digest. Meet in the middle
 * on the anchor lists the ~95^12 / 2^32 = 1.3e14 first-12 candidates (printable ASCII); each must then be extended by the
 * other n-12 characters against the digest, so a random printable value costs about 1.3e14 x 95^(n-12) HMACs (n = 16:
 * ~1e22; n = 20: ~8e29). Only the characters after the 12th, and the entropy of the first 12, keep the value out of
 * reach: do not describe "12+ characters" as safe. Nothing else depends on the characters of a value: no per-length
 * prefix hash and no digest of a PART of a value exists (a partial digest would split the search into a sum: 1.3e14 +
 * 95^(n-12)), and a regression test pins that every entry holds exactly ONE Buffer, its full digest. The equations that
 * are still added, declared: (a) a value with a character above U+007F gets one more anchor over its first 12 UTF-8
 * BYTES; (b) a multi-line value's LF-only, CRLF-only and no-trailing-break forms get their own anchor where a line
 * break falls inside the first 12 characters; (c) a form or value shorter than 12 characters is one whole-value anchor
 * (brute-forceable anyway); (d) a value or form that JSON writes another way (a quote, a backslash, a line break, another
 * control character) gets one more digest, of that spelling, and an anchor of its own where such a character is among the first 12. A cut output is handled with the anchor alone: an exact 32-bit hit on a surviving prefix of
 * 12 or more characters names the tail from there (a false hit only hides more of an already truncated output); the 11
 * characters before the cut are blanked by the caller (`redaction.ts`). What a LOG READER learns is nothing: no log,
 * route or event carries a digest, a hash or a key. Today's masking kept plaintext only while one read ran; this keeps
 * none at all, at that cost. The launch path still decrypts per use, and typed or contributed values (not the vault)
 * still live for one read only.
 *
 * NEVER BLOCK THE MAIN THREAD. Every slow job here is cut by WORK, not by bytes: a file verdict and a large text are
 * driven in steps and the event loop is handed back whenever a budget of work has passed (bytes scanned, plus the bytes
 * hashed by an HMAC weighted x4), then the scan resumes at the same position. So a file flooded with a key's public
 * prefix, whose every copy costs an HMAC of the whole value, still holds the thread for about one budget at a time. The
 * synchronous {@link KeyedMatcher.matches} cannot yield, so a caller with a large text uses {@link KeyedMatcher.matchesAsync}
 * (`read-scope.ts` bounds the synchronous `lines` at 64 KiB and throws above it). A build yields once it has held the
 * thread for a few milliseconds, between two STEPS (a secret, or one other spelling of it), so a single very large
 * multi-line value is not one long run either.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { MIN_SECRET_VALUE_LENGTH } from '../../../contract/index.ts';
import { jsonSpelling } from './json-spelling.ts';

/** Fresh for every process: a digest means nothing outside the daemon that made it and cannot be tabulated. */
const KEY = randomBytes(32);

/** An odd multiplier above 2^16, random per boot, so the rolling number cannot be predicted or flooded. */
const BASE = (randomBytes(4).readUInt32LE() | 0x10001) >>> 0;

/** The bitset that makes the common "no value starts here" answer cost one load: 2^22 bits. */
const FILTER_BITS = 22;

/** Keyed digest of a value as text (its UTF-16 code units), the identity a secret has everywhere in this file. */
function digestOfText(value: string): Buffer {
  return createHmac('sha256', KEY).update(value, 'utf16le').digest();
}

/** Keyed digest of bytes. Over the UTF-16LE bytes of a text it equals {@link digestOfText} of that text. */
function digestOfBytes(bytes: Uint8Array): Buffer {
  return createHmac('sha256', KEY).update(bytes).digest();
}

/**
 * A keyed digest of the DISTINCT non-empty values, order and names aside: equal exactly when the set of values is equal.
 * What a caller keeping a verdict about some bytes needs to know. It is not a value and goes nowhere but memory.
 */
export function fingerprintOfValues(values: Iterable<string>, digests: Iterable<string> = []): string {
  const all = new Set<string>(digests);
  for (const value of values) if (value !== '') all.add(digestOfText(value).toString('hex'));
  const hmac = createHmac('sha256', KEY);
  for (const digest of [...all].sort()) hmac.update(digest);
  return hmac.digest('hex');
}

/** One match: positions in the scanned text, and the NAME of the secret (never a value). */
export interface KeyedMatch {
  readonly start: number;
  readonly end: number;
  readonly name: string;
}

/** A value, or one other spelling of it, as the matcher knows it. */
interface Entry {
  /** Length in scanned units: UTF-16 code units for a text entry, bytes for a UTF-8 one. */
  readonly length: number;
  /** The value's length in characters, for the caller's minimum-length filter. */
  readonly chars: number;
  readonly digest: Buffer;
  /** Another spelling of a value, not the value itself. */
  readonly form: boolean;
  /** Found in text too: a value, the same without its last line break, and how JSON writes any spelling. An LF-only or CRLF-only form is found in bytes alone. */
  readonly inText: boolean;
  readonly names: string[];
}

/**
 * How many characters of a value an anchor covers at most. One 32-bit hash of the first 12 characters cannot be
 * inverted by itself (about 95^12 / 2^32 candidates fit it). A value SHORTER than this is brute-forceable from a heap
 * dump whatever is stored — its own digest is — and that is a declared residual, not something this file can fix.
 */
export const ANCHOR_CHARS = 12;

/** Entries that share one anchor width: the rolling hash of their first `window` units, and a bitset in front of it. */
class Anchors {
  readonly filter = new Int32Array(1 << (FILTER_BITS - 5));
  private readonly byHash = new Map<number, Entry[]>();
  /** BASE^(window-1), what rolling the first unit out of the window multiplies by. */
  readonly drop: number;

  constructor(readonly window: number) {
    this.drop = power(BASE, window - 1);
  }

  add(anchor: number, entry: Entry): void {
    const bit = anchor >>> (32 - FILTER_BITS);
    this.filter[bit >>> 5] = (this.filter[bit >>> 5] ?? 0) | (1 << (bit & 31));
    const bucket = this.byHash.get(anchor);
    if (bucket === undefined) this.byHash.set(anchor, [entry]);
    else bucket.push(entry);
  }

  /** Might some entry start at a window with this hash? One load; no allocation. */
  maybe(hash: number): boolean {
    const bit = hash >>> (32 - FILTER_BITS);
    return ((this.filter[bit >>> 5] ?? 0) & (1 << (bit & 31))) !== 0;
  }

  candidates(hash: number): readonly Entry[] {
    return this.byHash.get(hash) ?? [];
  }
}

/** The anchors of one scanning domain, one `Anchors` per distinct window width. */
class Domain {
  private readonly widths = new Map<number, Anchors>();

  add(window: number, anchor: number, entry: Entry): void {
    const held = this.widths.get(window);
    const anchors = held ?? new Anchors(window);
    if (held === undefined) this.widths.set(window, anchors);
    anchors.add(anchor, entry);
  }

  get all(): readonly Anchors[] {
    return [...this.widths.values()];
  }
}

function power(base: number, exponent: number): number {
  let result = 1;
  for (let index = 0; index < exponent; index++) result = Math.imul(result, base);
  return result >>> 0;
}

/** The rolling hash of the first `window` units a reader hands back. */
function rolling(read: (index: number) => number, window: number): number {
  let hash = 0;
  for (let index = 0; index < window; index++) hash = (Math.imul(hash, BASE) + read(index)) | 0;
  return hash >>> 0;
}

/** The fixed text every build ends on ({@link KeyedMatcher.build}). */
const FIXED_TEXT: ReadonlyMap<string, string> = new Map([['fixed', 'a fixed "text"\nwith a second line and é']]);

/** Whether the text holds a line break. No regular expression: a successful match would keep the whole value in `RegExp.input`. */
const hasBreak = (text: string): boolean => text.includes('\n') || text.includes('\r');

/** Whether any code unit of the text is above `limit`. A plain loop, for the same reason as {@link hasBreak}. */
function above(text: string, limit: number): boolean {
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) > limit) return true;
  return false;
}

/** A value without its last line break. */
export const contentOf = (value: string): string =>
  value.endsWith('\r\n')
    ? value.slice(0, -2)
    : value.endsWith('\n') || value.endsWith('\r')
      ? value.slice(0, -1)
      : value;

/**
 * A value stored with a line break at its end (a paste, an `echo` into the command that stores it) as a text prints it, without that break,
 * or `undefined`: it has none, or the rest is shorter than any value the vault takes and would hide too much of a text.
 */
export function contentInText(value: string): string | undefined {
  const content = contentOf(value);
  return content === value || content.length < MIN_SECRET_VALUE_LENGTH ? undefined : content;
}

/**
 * The other texts a multi-line value may rest as in a file: LF-only, CRLF-only, each with and without its last break.
 * Made ONE AT A TIME, in the order a set of them would hold them (each once, never the value itself or an empty text),
 * so the build can hand the event loop a turn between two of them: each is a split and join of the whole value.
 */
function* formsOf(value: string): Generator<string> {
  if (!hasBreak(value)) return;
  const content = contentOf(value);
  const lf = (text: string): string => text.split('\r\n').join('\n');
  const crlf = (text: string): string => lf(text).split('\n').join('\r\n');
  const made = new Set<string>([value, '']);
  const candidates: (() => string)[] = [() => lf(value), () => crlf(value)];
  if (content !== '' && content !== value)
    candidates.push(
      () => content,
      () => lf(content),
      () => crlf(content),
    );
  for (const make of candidates) {
    const form = make();
    if (made.has(form)) continue;
    made.add(form);
    yield form;
  }
}

/** How JSON writes a value and each of its other line breaks, for those it writes another way: for a value that is held as it is. */
export function jsonSpellingsOf(value: string): readonly string[] {
  return [value, ...formsOf(value)].flatMap(form => jsonSpelling(form) ?? []);
}

/** The digest of `window` read as latin1 text: spent only on an anchor hit. */
const digestOfLatin1 = (window: Uint8Array): Buffer =>
  digestOfText(Buffer.from(window.buffer, window.byteOffset, window.byteLength).toString('latin1'));

/**
 * How much work a scan may do before the event loop gets a turn. Work is BYTES SCANNED (a 16-bit unit read both ways
 * counts as 2 bytes) plus the bytes an HMAC hashed, weighted {@link HMAC_WEIGHT}x: a hit costs an HMAC of the value's
 * whole length, so a text flooded with a key's public prefix is paid for by the hits, not only by its size.
 */
const WORK_BUDGET = 2 << 20;

/** What an HMAC byte costs against a scanned byte: measured at roughly this ratio, and a bound is only a bound if it is high. */
const HMAC_WEIGHT = 4;

/** What one HMAC costs before its first byte (key setup, the window string, the result): a short value's hits are not free. */
const HMAC_SETUP = 512;

/** Positions a hot loop scans before it reports back to its driver (which then decides whether to hand the loop a turn). */
const CHUNK = 1 << 14;

/** Milliseconds a build holds the thread before it hands it back (between two steps). */
const BUILD_SLICE_MS = 16;

/** The work done since the event loop last had a turn. One per scan, shared by every pass of it. */
class Meter {
  work = 0;

  /** Charges one HMAC of `bytes` bytes: its fixed cost and its length. */
  hashed(bytes: number): void {
    this.work += HMAC_WEIGHT * bytes + HMAC_SETUP;
  }

  /** Whether a budget has passed; the caller then yields, and the count starts again. */
  get spent(): boolean {
    if (this.work < WORK_BUDGET) return false;
    this.work = 0;
    return true;
  }
}

/**
 * The digests of the windows that start at ONE place, each length once: many keys begin alike and are as long as each other, so their
 * entries ask for the same window, and a text full of that beginning costs a hash per length and not one per entry.
 */
class Windows {
  private at = -1;
  private readonly byLength = new Map<number, Buffer>();

  constructor(private readonly meter: Meter) {}

  /** The digest of the window of `length` units (`bytes` of them hashed) at `at`. */
  digest(at: number, length: number, bytes: number, make: () => Buffer): Buffer {
    if (at !== this.at) {
      this.at = at;
      this.byLength.clear();
    }
    let digest = this.byLength.get(length);
    if (digest === undefined) {
      this.meter.hashed(bytes);
      digest = make();
      this.byLength.set(length, digest);
    }
    return digest;
  }
}

/** What one call of a job reports: more to do (the driver may hand the loop a turn first), finished, or an entry decided. */
const MORE = 0;
const DONE = 1;
const FOUND = 2;
type Step = typeof MORE | typeof DONE | typeof FOUND;

/**
 * A pass over text or bytes that can stop and resume at the same position: each call scans a chunk (or less, when the
 * budget passes at a hit) and says whether there is more. The hot loop inside is plain, so it stays as fast as one loop.
 */
type Job = () => Step;

/** Gives the event loop back for a turn; the daemon runs on Bun, whose `sleep(0)` is a macrotask. */
const yieldToLoop = async (): Promise<void> => await Bun.sleep(0);

/** Runs the jobs one after the other, handing the event loop a turn whenever the meter says a budget has passed. */
async function drive(jobs: Iterable<Job>, meter: Meter): Promise<boolean> {
  for (const job of jobs)
    for (;;) {
      const step = job();
      if (step === FOUND) return true;
      if (meter.spent) await yieldToLoop();
      if (step === DONE) break;
    }
  return false;
}

/** Runs the jobs straight through, for a text the caller has bounded. */
function finish(jobs: Iterable<Job>): boolean {
  for (const job of jobs)
    for (;;) {
      const step = job();
      if (step === FOUND) return true;
      if (step === DONE) break;
    }
  return false;
}

/** Where a one-unit-per-step pass stands: the next position and the rolling hash of the window that starts there. */
interface Cursor {
  at: number;
  hash: number;
  started: boolean;
}

/**
 * The hot loop of a 32 MiB first-file scan, one byte per unit: one multiply and one load per byte, no call, no
 * allocation. `visit` runs only where the bitset says an entry may start, and charges the meter for the HMAC it spends.
 * One call scans at most {@link CHUNK} positions, and stops sooner when a hit has used up the budget.
 */
function scanUnits(
  bytes: Uint8Array,
  anchors: Anchors,
  visit: (at: number, entry: Entry) => boolean,
  meter: Meter,
  cursor: Cursor,
): Step {
  const { window, drop, filter } = anchors;
  if (bytes.length < window) return DONE;
  const last = bytes.length - window;
  if (!cursor.started) {
    cursor.started = true;
    cursor.hash = rolling(index => bytes[index] ?? 0, window);
  }
  const from = cursor.at;
  const stop = Math.min(last, from + CHUNK);
  let { at, hash } = cursor;
  let paused = false;
  for (;;) {
    const bit = hash >>> (32 - FILTER_BITS);
    if (((filter[bit >>> 5] as number) & (1 << (bit & 31))) !== 0) {
      for (const entry of anchors.candidates(hash)) if (visit(at, entry)) return FOUND;
      if (meter.work >= WORK_BUDGET) paused = true;
    }
    if (at === last) {
      meter.work += at - from;
      return DONE;
    }
    hash = (Math.imul((hash - Math.imul(bytes[at] as number, drop)) | 0, BASE) + (bytes[at + window] as number)) >>> 0;
    at++;
    if (at > stop || paused) break;
  }
  meter.work += at - from;
  cursor.at = at;
  cursor.hash = hash;
  return MORE;
}

/**
 * How many bytes of a file are viewed at once. A verdict over a 32 MiB file is a run of slices, each reaching past its
 * end by the longest spelling of a value so a value across a boundary is still found whole, and each costing at most one
 * odd-alignment copy of this size (a view needs an even offset). How long the thread is held is NOT decided by this: the
 * work meter is, and it yields in the middle of a slice just as well.
 */
export const SLICE_BYTES = 1 << 20;

const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * The 16-bit little-endian units of `bytes` from byte `align`, as a typed view (one load per unit in the hot loop).
 * A view needs an even byte offset, so an odd one is copied; a big-endian host swaps the copy.
 */
function wideUnits(bytes: Uint8Array, align: number): Uint16Array {
  const units = (bytes.length - align) >> 1;
  if (units <= 0) return new Uint16Array(0);
  const from = bytes.byteOffset + align;
  if (from % 2 === 0 && HOST_LITTLE_ENDIAN) return new Uint16Array(bytes.buffer, from, units);
  const copy = Buffer.from(bytes.subarray(align, align + 2 * units));
  return new Uint16Array((HOST_LITTLE_ENDIAN ? copy : copy.swap16()).buffer, copy.byteOffset, units);
}

/** Where a 16-bit pass stands: the next unit and the little- and big-endian rolling hashes of the window that starts there. */
interface WideCursor {
  at: number;
  little: number;
  big: number;
  started: boolean;
}

/**
 * The same scan over 16-bit units, little- and big-endian at once (two rolling hashes over the same load). `visit` gets
 * the UNIT index of the window and whether it was the big-endian reading that hit.
 */
function scanWideUnits(
  units: Uint16Array,
  anchors: Anchors,
  visit: (unitAt: number, entry: Entry, bigEndian: boolean) => boolean,
  meter: Meter,
  cursor: WideCursor,
): Step {
  const { window, drop, filter } = anchors;
  if (units.length < window) return DONE;
  const last = units.length - window;
  if (!cursor.started) {
    cursor.started = true;
    let little = 0;
    let big = 0;
    for (let index = 0; index < window; index++) {
      const unit = units[index] as number;
      little = (Math.imul(little, BASE) + unit) | 0;
      big = (Math.imul(big, BASE) + (((unit & 0xff) << 8) | (unit >> 8))) | 0;
    }
    cursor.little = little >>> 0;
    cursor.big = big >>> 0;
  }
  const from = cursor.at;
  const stop = Math.min(last, from + CHUNK);
  let { at, little, big } = cursor;
  let paused = false;
  for (;;) {
    const littleBit = little >>> (32 - FILTER_BITS);
    if (((filter[littleBit >>> 5] as number) & (1 << (littleBit & 31))) !== 0) {
      for (const entry of anchors.candidates(little)) if (visit(at, entry, false)) return FOUND;
      if (meter.work >= WORK_BUDGET) paused = true;
    }
    const bigBit = big >>> (32 - FILTER_BITS);
    if (((filter[bigBit >>> 5] as number) & (1 << (bigBit & 31))) !== 0) {
      for (const entry of anchors.candidates(big)) if (visit(at, entry, true)) return FOUND;
      if (meter.work >= WORK_BUDGET) paused = true;
    }
    if (at === last) {
      // Two bytes and two rolling hashes per unit.
      meter.work += 2 * (at - from);
      return DONE;
    }
    const out = units[at] as number;
    const into = units[at + window] as number;
    little = (Math.imul((little - Math.imul(out, drop)) | 0, BASE) + into) >>> 0;
    big =
      (Math.imul((big - Math.imul(((out & 0xff) << 8) | (out >> 8), drop)) | 0, BASE) +
        (((into & 0xff) << 8) | (into >> 8))) >>>
      0;
    at++;
    if (at > stop || paused) break;
  }
  meter.work += 2 * (at - from);
  cursor.at = at;
  cursor.little = little;
  cursor.big = big;
  return MORE;
}

/** Where a text pass stands (see {@link Cursor}). */
type TextCursor = Cursor;

/** The text twin of {@link scanUnits}: one pass of one window width over the characters of `text`. */
function scanText(
  text: string,
  anchors: Anchors,
  visit: (at: number, entry: Entry) => void,
  meter: Meter,
  cursor: TextCursor,
): Step {
  const { window, drop } = anchors;
  if (text.length < window) return DONE;
  const last = text.length - window;
  if (!cursor.started) {
    cursor.started = true;
    cursor.hash = rolling(index => text.charCodeAt(index), window);
  }
  const from = cursor.at;
  const stop = Math.min(last, from + CHUNK);
  let { at, hash } = cursor;
  let paused = false;
  for (;;) {
    if (anchors.maybe(hash)) {
      for (const entry of anchors.candidates(hash)) visit(at, entry);
      if (meter.work >= WORK_BUDGET) paused = true;
    }
    if (at === last) {
      meter.work += at - from;
      return DONE;
    }
    hash = (Math.imul((hash - Math.imul(text.charCodeAt(at), drop)) | 0, BASE) + text.charCodeAt(at + window)) >>> 0;
    at++;
    if (at > stop || paused) break;
  }
  meter.work += at - from;
  cursor.at = at;
  cursor.hash = hash;
  return MORE;
}

export class KeyedMatcher {
  private constructor(
    /** Every value and form, by the anchor of its first min(length, 12) characters: text matching and UTF-16 scans. */
    private readonly text: Domain,
    /** The subset whose characters all fit in one byte: read byte by byte, it is the UTF-8 (ASCII) and latin1 spelling. */
    private readonly narrow: Domain,
    /** UTF-8 spellings of texts with a character above U+007F, anchored on their first 12 BYTES. */
    private readonly utf8: Domain,
    private readonly longest: number,
    /** The most bytes any spelling of a value takes in a file: 2 per character in UTF-16, one per byte in UTF-8. */
    private readonly longestBytes: number,
    private readonly digests: readonly string[],
  ) {}

  /**
   * Builds from the values it is handed and keeps NONE of them. The caller owns the map and drops it on return.
   * Names that share a value share its match; the earlier name in iteration order is the one a cut reports.
   * Cooperative: once the build has held the thread for {@link BUILD_SLICE_MS} it hands the event loop a turn between
   * two steps (a secret, or one other spelling of a secret).
   */
  static async build(values: ReadonlyMap<string, string>, endsOnFixedText = true): Promise<KeyedMatcher> {
    const text = new Domain();
    const narrow = new Domain();
    const utf8 = new Domain();
    const entries = new Map<string, Entry>();
    const bases = new Set<string>();
    let longest = 0;
    let longestBytes = 0;
    const add = (name: string, source: string, kind: 'value' | 'form' | 'text', value: string): void => {
      const digest = digestOfText(source);
      const form = kind !== 'value';
      const inText = kind !== 'form';
      const id = `${kind}:${digest.toString('hex')}`;
      const held = entries.get(id);
      if (held !== undefined) {
        if (!held.names.includes(name)) held.names.push(name);
      } else {
        const window = Math.min(source.length, ANCHOR_CHARS);
        const entry: Entry = {
          length: source.length,
          chars: value.length,
          digest,
          form,
          inText,
          names: [name],
        };
        entries.set(id, entry);
        longestBytes = Math.max(longestBytes, 2 * source.length);
        const anchor = rolling(index => source.charCodeAt(index), window);
        text.add(window, anchor, entry);
        if (!above(source, 0xff)) narrow.add(window, anchor, entry);
        if (!form) bases.add(digest.toString('hex'));
      }
      // The UTF-8 bytes of a text with a character above U+007F are not its code units: their own (declared) anchor.
      if (above(source, 0x7f)) {
        const bytes = Buffer.from(source, 'utf8');
        const byteDigest = digestOfBytes(bytes);
        const key = `u:${byteDigest.toString('hex')}`;
        const spelled = entries.get(key);
        if (spelled !== undefined) {
          if (!spelled.names.includes(name)) spelled.names.push(name);
          return;
        }
        const spelledEntry: Entry = {
          length: bytes.length,
          chars: value.length,
          digest: byteDigest,
          form: true,
          // Its anchor is over bytes: a text is never asked for it.
          inText: false,
          names: [name],
        };
        entries.set(key, spelledEntry);
        longestBytes = Math.max(longestBytes, bytes.length);
        const window = Math.min(bytes.length, ANCHOR_CHARS);
        utf8.add(
          window,
          rolling(index => bytes[index] ?? 0, window),
          spelledEntry,
        );
      }
    };
    /** How JSON writes a spelling, where that is another text: a printed file or a tool's own JSON holds it so. */
    const addJson = (name: string, source: string, value: string): void => {
      const spelled = jsonSpelling(source);
      if (spelled === undefined) return;
      longest = Math.max(longest, spelled.length);
      add(name, spelled, 'text', value);
    };
    let turnStart = performance.now();
    /** After each step (a digest, a form of a value): once the build has held the thread for a slice, hand it back. */
    const slice = async (): Promise<void> => {
      if (performance.now() - turnStart < BUILD_SLICE_MS) return;
      await yieldToLoop();
      turnStart = performance.now();
    };
    for (const [name, value] of values) {
      if (value === '') continue;
      longest = Math.max(longest, value.length);
      add(name, value, 'value', value);
      addJson(name, value, value);
      await slice();
      const content = contentInText(value);
      for (const form of formsOf(value)) {
        add(name, form, form === content ? 'text' : 'form', value);
        addJson(name, form, value);
        await slice();
      }
    }
    // Every build ends with one more build, of a fixed text, whose answer is dropped.
    if (endsOnFixedText) await KeyedMatcher.build(FIXED_TEXT, false);
    // The engine keeps the input of the last successful match in its legacy statics; a match on nothing resets them, so
    // not even a value that some other code matched can outlive this build in `RegExp.input`.
    /(?:)/u.exec('');
    return new KeyedMatcher(text, narrow, utf8, longest, longestBytes, [...bases].sort());
  }

  /** The keyed digest of every distinct value held, for a set fingerprint. Never a value. */
  get valueDigests(): readonly string[] {
    return this.digests;
  }

  /**
   * Every occurrence (overlapping ones too) of a value of at least `minimumLength` characters, in text order. Runs to the
   * end without handing the event loop back, so a caller with a text of unbounded size uses {@link matchesAsync}.
   */
  matches(text: string, minimumLength = 0): KeyedMatch[] {
    const found: KeyedMatch[] = [];
    finish(this.textJobs(text, minimumLength, found, new Meter()));
    return found;
  }

  /** {@link matches}, with the event loop handed back whenever a budget of work has passed: for a large text. */
  async matchesAsync(text: string, minimumLength = 0): Promise<KeyedMatch[]> {
    const found: KeyedMatch[] = [];
    const meter = new Meter();
    await drive(this.textJobs(text, minimumLength, found, meter), meter);
    return found;
  }

  private *textJobs(text: string, minimumLength: number, found: KeyedMatch[], meter: Meter): Generator<Job> {
    for (const anchors of this.text.all) {
      const cursor: TextCursor = { at: 0, hash: 0, started: false };
      const windows = new Windows(meter);
      const visit = (at: number, entry: Entry): void => {
        if (!entry.inText || entry.chars < minimumLength || at + entry.length > text.length) return;
        const actual = windows.digest(at, entry.length, 2 * entry.length, () =>
          digestOfText(text.slice(at, at + entry.length)),
        );
        if (timingSafeEqual(actual, entry.digest))
          for (const name of entry.names) found.push({ start: at, end: at + entry.length, name });
      };
      yield () => scanText(text, anchors, visit, meter, cursor);
    }
  }

  /**
   * The earliest place in the last `longest - 1` characters of `text` where a value's first {@link ANCHOR_CHARS}
   * characters begin, as a cut left it: that is the longest surviving prefix. The 32-bit anchor alone decides: no digest
   * of a part of a value exists to confirm it (that would split a search for the value into a sum), so a false hit,
   * about `values x longest / 2^32` per cut output, only hides more of an output that was already cut short. Trailing
   * U+FFFD from a split character is set aside first, so one cannot shield the prefix in front of it. It reports the span
   * to the END of `text`; when a value's first 12 characters also occur later in a cut output the whole tail is hidden,
   * which is acceptable for a cut. A shorter surviving prefix is not recognised here: the caller blanks the last
   * ANCHOR_CHARS - 1 characters of any cut output, which needs no hash of a short prefix.
   */
  cut(text: string): KeyedMatch | undefined {
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === 0xfffd) end--;
    const from = Math.max(0, end - (this.longest - 1));
    if (end - from < ANCHOR_CHARS) return undefined;
    for (const anchors of this.text.all) {
      if (anchors.window !== ANCHOR_CHARS) continue;
      let hash = rolling(index => text.charCodeAt(from + index), ANCHOR_CHARS);
      for (let at = from; ; at++) {
        if (anchors.maybe(hash))
          for (const entry of anchors.candidates(hash)) {
            // A whole value is `matches`'s job; a spelling of files alone is never a text.
            if (!entry.inText || entry.length <= ANCHOR_CHARS || end - at >= entry.length) continue;
            return { start: at, end: text.length, name: entry.names[0] as string };
          }
        if (at + ANCHOR_CHARS >= end) break;
        hash =
          (Math.imul((hash - Math.imul(text.charCodeAt(at), anchors.drop)) | 0, BASE) +
            text.charCodeAt(at + ANCHOR_CHARS)) >>>
          0;
      }
    }
    return undefined;
  }

  /**
   * Whether `bytes` holds a value in UTF-8, latin1 or UTF-16 LE/BE (either byte alignment), as the value rests, with
   * a trailing line break dropped, with LF or CRLF throughout, and as JSON writes any of these. `wideOnly` inspects UTF-16 alone; the minimum
   * filters values by character length first.
   */
  async holds(bytes: Uint8Array, minimumLength = 0, wideOnly = false): Promise<boolean> {
    const meter = new Meter();
    return await drive(
      this.byteJobs(
        bytes,
        minimumLength,
        wideOnly,
        () => true,
        () => false,
        meter,
      ),
      meter,
    );
  }

  /** The names of the values spelled anywhere in `bytes` (UTF-8 or any other spelling held), each once. */
  async namesIn(bytes: Uint8Array): Promise<readonly string[]> {
    const names = new Set<string>();
    const meter = new Meter();
    await drive(
      this.byteJobs(
        bytes,
        0,
        false,
        entry => {
          for (const name of entry.names) names.add(name);
          return false;
        },
        // An entry whose names are all found has nothing left to say: its hits are not hashed.
        entry => entry.names.every(name => names.has(name)),
        meter,
      ),
      meter,
    );
    return [...names];
  }

  /**
   * The passes of a file scan, made one at a time as the driver asks: the file is viewed in slices of {@link SLICE_BYTES},
   * each reaching past its end by the longest spelling minus one byte (a value that starts in a slice is wholly inside
   * it). Slices start on even offsets, so the two UTF-16 alignments are still both read inside each one. The event loop is
   * handed back by WORK, not by slice: wherever the meter says a budget has passed, in the middle of a pass too, and the
   * pass resumes at the same position.
   */
  private *byteJobs(
    bytes: Uint8Array,
    minimumLength: number,
    wideOnly: boolean,
    stopAt: (entry: Entry) => boolean,
    skip: (entry: Entry) => boolean,
    meter: Meter,
  ): Generator<Job> {
    const reach = Math.max(0, this.longestBytes - 1);
    for (let start = 0; start < bytes.length; start += SLICE_BYTES) {
      const end = Math.min(bytes.length, start + SLICE_BYTES + reach);
      yield* this.sliceJobs(bytes.subarray(start, end), minimumLength, wideOnly, stopAt, skip, meter);
      if (end === bytes.length) break;
    }
  }

  private *sliceJobs(
    bytes: Uint8Array,
    minimumLength: number,
    wideOnly: boolean,
    stopAt: (entry: Entry) => boolean,
    skip: (entry: Entry) => boolean,
    meter: Meter,
  ): Generator<Job> {
    if (!wideOnly) {
      // UTF-8 (ASCII) and latin1: the text anchors read a byte at a time, the HMAC is of the window decoded as latin1.
      for (const anchors of this.narrow.all) {
        const cursor: Cursor = { at: 0, hash: 0, started: false };
        const windows = new Windows(meter);
        const visit = (at: number, entry: Entry): boolean => {
          if (entry.chars < minimumLength || at + entry.length > bytes.length || skip(entry)) return false;
          const actual = windows.digest(at, entry.length, entry.length, () =>
            digestOfLatin1(bytes.subarray(at, at + entry.length)),
          );
          return timingSafeEqual(actual, entry.digest) && stopAt(entry);
        };
        yield () => scanUnits(bytes, anchors, visit, meter, cursor);
      }
      // UTF-8 of a text with a character above U+007F: its own anchor over the bytes, the HMAC is of the bytes.
      for (const anchors of this.utf8.all) {
        const cursor: Cursor = { at: 0, hash: 0, started: false };
        const windows = new Windows(meter);
        const visit = (at: number, entry: Entry): boolean => {
          if (entry.chars < minimumLength || at + entry.length > bytes.length || skip(entry)) return false;
          const actual = windows.digest(at, entry.length, entry.length, () =>
            digestOfBytes(bytes.subarray(at, at + entry.length)),
          );
          return timingSafeEqual(actual, entry.digest) && stopAt(entry);
        };
        yield () => scanUnits(bytes, anchors, visit, meter, cursor);
      }
    }
    // UTF-16, little and big endian, at both byte alignments: the same text anchors over 16-bit units.
    for (const align of [0, 1]) {
      const units = wideUnits(bytes, align);
      // A view costs nothing; an odd alignment is a copy of the slice.
      if (align === 1) meter.work += units.length * 2;
      for (const anchors of this.text.all) {
        const cursor: WideCursor = { at: 0, little: 0, big: 0, started: false };
        const byteOrder = [new Windows(meter), new Windows(meter)] as const;
        const visit = (unitAt: number, entry: Entry, bigEndian: boolean): boolean => {
          const byteAt = align + 2 * unitAt;
          const size = 2 * entry.length;
          if (entry.chars < minimumLength || byteAt + size > bytes.length || skip(entry)) return false;
          // A text digest is an HMAC of the text's UTF-16LE bytes, so a big-endian window is swapped on a copy first.
          const actual = byteOrder[bigEndian ? 1 : 0].digest(byteAt, entry.length, size, () => {
            const window = bytes.subarray(byteAt, byteAt + size);
            return digestOfBytes(bigEndian ? Buffer.from(window).swap16() : window);
          });
          return timingSafeEqual(actual, entry.digest) && stopAt(entry);
        };
        yield () => scanWideUnits(units, anchors, visit, meter, cursor);
      }
    }
  }
}
