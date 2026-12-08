/**
 * Finding known secret values in text and bytes WITHOUT holding them: the vault's one matcher per vault version.
 *
 * THE RULE THIS FILE KEEPS (it replaces "nothing is retained" for the VAULT, owner decision Q1): after
 * {@link KeyedMatcher.build} returns, nothing it holds can be read back as a value. It holds a random per-boot key,
 * keyed HMAC-SHA256 digests of each value (and of its byte spellings), short rolling-hash numbers, lengths and secret
 * NAMES. The plaintext map the build was given is the caller's, and the caller lets it go.
 *
 * HOW A MATCH IS FOUND, in two steps so the cheap one runs everywhere and the strong one almost nowhere:
 *   1. a rolling hash over the first min(length, 12) units of each value is slid across the text, one multiply per
 *      unit, and looked up in a bitset. That says "a value MIGHT start here", with a ~1/2^22 false alarm per position.
 *   2. only on a hit is the whole window hashed with HMAC-SHA256 and compared to the stored digest. A hash collision
 *      costs one HMAC; it can never mask text that is not a value, because the digest decides.
 *
 * WHAT A HEAP-HOLDER LEARNS, named here so nobody describes this as more than it is. Someone who reads the daemon's
 * whole memory holds the key too, so they can test a guess against a digest: a value of fewer than 12 characters, or of
 * low entropy (a PIN), falls to that by brute force, and no storage choice prevents it. A value of 12 or more
 * high-entropy characters does not (95^12 guesses). The 32-bit anchor and prefix hashes cover at most the first 12
 * characters of a value (at most 12 BYTES of a file spelling: 6 characters of a UTF-16 one), and a 32-bit number
 * cannot name that many characters: it narrows, it does not reveal. No prefix hash of fewer than 12
 * characters is held (it would extend character by character): a cut output hides a split value by blanking its last 11
 * characters instead (`redaction.ts`). What a LOG READER learns is nothing: no log, route or event carries a digest, a
 * hash or a key. Today's masking kept plaintext only while one read ran; this keeps none at all, at that cost. The
 * launch path still decrypts per use, and typed or contributed values (not the vault) still live for one read only.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Fresh for every process: a digest means nothing outside the daemon that made it and cannot be tabulated. */
const KEY = randomBytes(32);

/** Two odd multipliers above 2^16, random per boot, so the rolling numbers cannot be predicted or flooded. */
const BASE_A = (randomBytes(4).readUInt32LE() | 0x10001) >>> 0;
const BASE_B = (randomBytes(4).readUInt32LE() | 0x10001) >>> 0;

/** The bitset that makes the common "no value starts here" answer cost one load: 2^22 bits. */
const FILTER_BITS = 22;

/** Keyed digest of a value as text (its UTF-16 code units), the identity a secret has everywhere in this file. */
function digestOfText(value: string): Buffer {
  return createHmac('sha256', KEY).update(value, 'utf16le').digest();
}

/** Keyed digest of bytes (a spelling of a value in one encoding). */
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

/** A value, or one spelling of it, as the matcher knows it. */
interface Entry {
  /** Length in scanned units: UTF-16 code units for text, bytes for a spelling. */
  readonly length: number;
  /** The value's length in characters, for the caller's minimum-length filter. */
  readonly chars: number;
  readonly digest: Buffer;
  /** Spelled as UTF-16 (either order), the only spelling a `wideOnly` scan inspects. */
  readonly wide: boolean;
  readonly names: string[];
}

/** Hashes of a proper prefix of a value, for a value that a cut left at the very end of text. */
interface Prefix {
  readonly second: number;
  readonly length: number;
  readonly names: string[];
}

/**
 * How many characters of a value an anchor or prefix hash covers at most. A 32-bit hash of the first 12 characters
 * cannot be inverted (about 95^12 / 2^32 candidates fit it), whereas one of the first 4 would fall to ~81M guesses by
 * anyone holding the heap, key included. A value SHORTER than this is brute-forceable from a heap dump whatever is
 * stored — its own digest is — and that is a declared residual, not something this file can fix.
 */
export const ANCHOR_CHARS = 12;

/** Entries that share one anchor width: the rolling hash of their first `window` units, and a bitset in front of it. */
class Anchors {
  readonly filter = new Int32Array(1 << (FILTER_BITS - 5));
  private readonly byHash = new Map<number, Entry[]>();
  /** BASE^(window-1), what rolling the first unit out of the window multiplies by. */
  readonly drop: number;

  constructor(readonly window: number) {
    this.drop = power(BASE_A, window - 1);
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

/** The anchors of one scanning domain (text units or bytes), one `Anchors` per distinct window width. */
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
  for (let index = 0; index < window; index++) hash = (Math.imul(hash, BASE_A) + read(index)) | 0;
  return hash >>> 0;
}

/** The pieces of one value's byte spellings the file verdict inspects. */
function spellings(value: string): { readonly bytes: Buffer; readonly wide: boolean }[] {
  const content = value.replace(/\r?\n$|\r$/u, '');
  const lf = (text: string): string => text.replace(/\r\n/gu, '\n');
  const crlf = (text: string): string => lf(text).replace(/\n/gu, '\r\n');
  const forms = new Set<string>([value, lf(value), crlf(value)]);
  if (content !== '' && content !== value) for (const text of [content, lf(content), crlf(content)]) forms.add(text);
  const found: { bytes: Buffer; wide: boolean }[] = [];
  for (const text of forms) {
    if (text === '') continue;
    found.push({ bytes: Buffer.from(text, 'utf8'), wide: false });
    // Buffer's latin1 encoder truncates Unicode: only inspect lossless spellings.
    if (![...text].some(char => char.charCodeAt(0) > 255))
      found.push({ bytes: Buffer.from(text, 'latin1'), wide: false });
    const little = Buffer.from(text, 'utf16le');
    found.push({ bytes: little, wide: true }, { bytes: Buffer.from(little).swap16(), wide: true });
  }
  return found;
}

export class KeyedMatcher {
  private constructor(
    private readonly text: Domain,
    private readonly bytes: Domain,
    private readonly prefixes: ReadonlyMap<number, readonly Prefix[]>,
    private readonly longest: number,
    private readonly powersA: Uint32Array,
    private readonly powersB: Uint32Array,
    private readonly digests: readonly string[],
  ) {}

  /**
   * Builds from the values it is handed and keeps NONE of them. The caller owns the map and drops it on return.
   * Names that share a value share its match; the earlier name in iteration order is the one a cut reports.
   */
  static build(values: ReadonlyMap<string, string>): KeyedMatcher {
    const text = new Domain();
    const bytes = new Domain();
    const textEntries = new Map<string, Entry>();
    const byteEntries = new Map<string, Entry>();
    const prefixes = new Map<number, Prefix[]>();
    let longest = 0;
    for (const [name, value] of values) {
      if (value === '') continue;
      longest = Math.max(longest, value.length);
      const digest = digestOfText(value);
      const id = digest.toString('hex');
      const held = textEntries.get(id);
      if (held !== undefined) {
        if (!held.names.includes(name)) held.names.push(name);
      } else {
        const entry: Entry = { length: value.length, chars: value.length, digest, wide: false, names: [name] };
        textEntries.set(id, entry);
        const window = Math.min(value.length, ANCHOR_CHARS);
        text.add(
          window,
          rolling(index => value.charCodeAt(index), window),
          entry,
        );
      }
      // Prefix hashes, only from the anchor width up, so no hash held says anything about fewer than 12 of a value's
      // characters (a short hash extends character by character and would recover the rest cheaply). A cut that leaves
      // fewer than 12 is handled without any knowledge of a value: its last 11 characters are blanked (`redaction.ts`).
      let first = 0;
      let second = 0;
      for (let index = 0; index < value.length - 1; index++) {
        const unit = value.charCodeAt(index);
        first = (Math.imul(first, BASE_A) + unit) | 0;
        second = (Math.imul(second, BASE_B) + unit) | 0;
        const length = index + 1;
        if (length < ANCHOR_CHARS) continue;
        const bucket = prefixes.get(first >>> 0);
        const found = bucket?.find(item => item.second === second >>> 0 && item.length === length);
        if (found !== undefined) {
          if (!found.names.includes(name)) found.names.push(name);
        } else if (bucket === undefined) prefixes.set(first >>> 0, [{ second: second >>> 0, length, names: [name] }]);
        else bucket.push({ second: second >>> 0, length, names: [name] });
      }
      for (const spelling of spellings(value)) {
        const spelledDigest = digestOfBytes(spelling.bytes);
        const key = `${spelling.wide ? 'w' : 'n'}:${spelledDigest.toString('hex')}`;
        const spelled = byteEntries.get(key);
        if (spelled !== undefined) {
          if (!spelled.names.includes(name)) spelled.names.push(name);
          continue;
        }
        const spelledEntry: Entry = {
          length: spelling.bytes.length,
          chars: value.length,
          digest: spelledDigest,
          wide: spelling.wide,
          names: [name],
        };
        byteEntries.set(key, spelledEntry);
        // ONE window width in bytes for every spelling, so a scan of a large file is one pass, not one per encoding. A wide
        // spelling's 12 bytes are 6 characters, whose 32-bit hash several hundred billion strings share: it narrows, never names.
        const spelledWindow = Math.min(spelling.bytes.length, ANCHOR_CHARS);
        bytes.add(
          spelledWindow,
          rolling(index => spelling.bytes[index] ?? 0, spelledWindow),
          spelledEntry,
        );
      }
    }
    const powersA = new Uint32Array(longest + 1);
    const powersB = new Uint32Array(longest + 1);
    powersA[0] = 1;
    powersB[0] = 1;
    for (let index = 1; index <= longest; index++) {
      powersA[index] = Math.imul(powersA[index - 1] ?? 1, BASE_A) >>> 0;
      powersB[index] = Math.imul(powersB[index - 1] ?? 1, BASE_B) >>> 0;
    }
    return new KeyedMatcher(text, bytes, prefixes, longest, powersA, powersB, [...textEntries.keys()].sort());
  }

  /** The keyed digest of every distinct value held, for a set fingerprint. Never a value. */
  get valueDigests(): readonly string[] {
    return this.digests;
  }

  /** Every occurrence (overlapping ones too) of a value of at least `minimumLength` characters, in text order. */
  matches(text: string, minimumLength = 0): KeyedMatch[] {
    const found: KeyedMatch[] = [];
    for (const anchors of this.text.all) {
      const { window, drop } = anchors;
      if (text.length < window) continue;
      let hash = rolling(index => text.charCodeAt(index), window);
      for (let at = 0; ; at++) {
        if (anchors.maybe(hash))
          for (const entry of anchors.candidates(hash)) {
            if (entry.chars < minimumLength || at + entry.length > text.length) continue;
            const actual = createHmac('sha256', KEY)
              .update(text.slice(at, at + entry.length), 'utf16le')
              .digest();
            if (timingSafeEqual(actual, entry.digest))
              for (const name of entry.names) found.push({ start: at, end: at + entry.length, name });
          }
        if (at + window >= text.length) break;
        hash =
          (Math.imul((hash - Math.imul(text.charCodeAt(at), drop)) | 0, BASE_A) + text.charCodeAt(at + window)) >>> 0;
      }
    }
    return found;
  }

  /**
   * The longest proper prefix of a value, of at least {@link ANCHOR_CHARS} characters, that ends `text`, as a cut left it
   * (trailing U+FFFD from a split character is set aside first, so one cannot shield the prefix in front of it). It
   * reports the span to the END of `text`. A shorter surviving prefix is not recognised here: the caller blanks the
   * last ANCHOR_CHARS - 1 characters of any cut output, which needs no hash of a short prefix.
   */
  cut(text: string): KeyedMatch | undefined {
    if (this.longest < 2) return undefined;
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === 0xfffd) end--;
    const reach = Math.min(this.longest - 1, end);
    let first = 0;
    let second = 0;
    let best: { readonly length: number; readonly name: string } | undefined;
    for (let length = 1; length <= reach; length++) {
      const unit = text.charCodeAt(end - length);
      first = (first + Math.imul(unit, this.powersA[length - 1] ?? 1)) | 0;
      second = (second + Math.imul(unit, this.powersB[length - 1] ?? 1)) | 0;
      if (length < ANCHOR_CHARS) continue;
      const hit = this.prefixes.get(first >>> 0)?.find(item => item.length === length && item.second === second >>> 0);
      const name = hit?.names[0];
      if (name !== undefined) best = { length, name };
    }
    return best === undefined ? undefined : { start: end - best.length, end: text.length, name: best.name };
  }

  /**
   * Whether `bytes` holds a value in UTF-8, latin1 or UTF-16 LE/BE (either byte alignment), as the value rests, with
   * a trailing line break dropped, and with LF or CRLF throughout. `wideOnly` inspects UTF-16 alone; the minimum
   * filters values by character length first.
   */
  holds(bytes: Uint8Array, minimumLength = 0, wideOnly = false): boolean {
    return this.scanBytes(bytes, minimumLength, wideOnly, () => true);
  }

  /** The names of the values spelled anywhere in `bytes` (UTF-8 or any other spelling held), each once. */
  namesIn(bytes: Uint8Array): readonly string[] {
    const names = new Set<string>();
    this.scanBytes(bytes, 0, false, entry => {
      for (const name of entry.names) names.add(name);
      return false;
    });
    return [...names];
  }

  private scanBytes(
    bytes: Uint8Array,
    minimumLength: number,
    wideOnly: boolean,
    stopAt: (entry: Entry) => boolean,
  ): boolean {
    for (const anchors of this.bytes.all) {
      const { window, drop, filter } = anchors;
      if (bytes.length < window) continue;
      let hash = rolling(index => bytes[index] ?? 0, window);
      // The hot loop of a 32 MiB first-file scan: one multiply and one load per byte, no call, no allocation.
      const last = bytes.length - window;
      for (let at = 0; at <= last; at++) {
        const bit = hash >>> (32 - FILTER_BITS);
        if (((filter[bit >>> 5] as number) & (1 << (bit & 31))) !== 0)
          for (const entry of anchors.candidates(hash)) {
            if (entry.chars < minimumLength || (wideOnly && !entry.wide) || at + entry.length > bytes.length) continue;
            const actual = createHmac('sha256', KEY)
              .update(bytes.subarray(at, at + entry.length))
              .digest();
            if (timingSafeEqual(actual, entry.digest) && stopAt(entry)) return true;
          }
        if (at === last) break;
        hash =
          (Math.imul((hash - Math.imul(bytes[at] as number, drop)) | 0, BASE_A) + (bytes[at + window] as number)) >>> 0;
      }
    }
    return false;
  }
}
