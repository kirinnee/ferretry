import type { RedactionScope } from '@ferretry/kernel/contract';
import { MIN_SECRET_VALUE_LENGTH } from '@ferretry/std/secret-reference';
import { fileSecretRanges, pemReach } from '@ferretry/std/credential-words';
import { scopeLines, sliced, turn, withoutBreak, type Pace } from './scope-lines.ts';

/**
 * A FILE AS IT LEAVES THE DAEMON, with every secret the read's scope knows masked.
 *
 * The outbound projection only: the bytes on disk are never touched. Masking is POSITIONAL (a covered character
 * becomes `*` where it stood), so the file keeps its length in characters and its line count: a line break (`\n`,
 * and the `\r` before it) is never starred, so a masked multi-line value is one mask per original line. The lines are
 * matched as one run by the scope, so a value that spans lines is found whole, and each line on its own is covered by
 * the same look.
 *
 * A CRLF file is looked at TWO ways and the coverage is the union: as it is (a value stored with `\r` in it, such as
 * a CRLF key file or `token\r`, is found) and with the `\r` before each line break left out (a value stored with LF
 * is found). Positions line up, because the second look only loses `\r` units, which are never covered.
 *
 * THE READER NEVER HOLDS THE MAIN THREAD FOR LONG. Its own passes (the UTF-16 decodes and their unnamed-secret scans, the
 * three looks' line building, the per-unit coverage, the starring) hand the event loop a turn wherever they have held it for
 * a slice, and a line the looks left as they were costs one string compare, not one step per unit. No regular expression
 * match is left behind: the line breaks are sliced, and the unnamed-secret scan resets `RegExp.input` (where a match
 * would keep an unmasked line) as it returns.
 */
export interface MaskedText {
  readonly text: string;
  /** Whether the scope reported ANY coverage. A refusal rests on this, never on how the text compares. */
  readonly covered: boolean;
  /** A differently encoded value was found: withhold the whole file rather than emit a damaged encoding. */
  readonly withheld?: true;
}

export async function redactedFile(text: string, scope: RedactionScope): Promise<MaskedText> {
  const pace = sliced();
  // Some UTF-16 files contain no NUL or invalid UTF-8 byte, so the filesystem also presents them as ordinary text.
  if (await wideHoldsValue(Buffer.from(text, 'utf8'), scope, 0, pace))
    return { text: '', covered: true, withheld: true };
  return await maskText(text, scope, pace);
}

/** Units a loop steps between two asks of the pacer: a clock read per unit would cost more than the unit. */
const STEP = 8192;

async function maskText(text: string, scope: RedactionScope, pace: Pace): Promise<MaskedText> {
  const row = await coverage(text, scope, pace);
  let start = row.indexOf(1);
  if (start === -1) return { text, covered: false };
  // Only the covered runs are rebuilt: the text between them is sliced, never walked.
  const parts: string[] = [];
  let at = 0;
  while (start !== -1) {
    let end = start;
    while (end < row.length && row[end] === 1) {
      end++;
      if (end % STEP === 0) await pace();
    }
    const run = text.slice(start, end);
    parts.push(text.slice(at, start), starredRun(run));
    at = end;
    start = row.indexOf(1, end);
    await pace();
  }
  parts.push(text.slice(at));
  return { text: parts.join(''), covered: true };
}

/** A covered run with every character a `*` except a line break, which is never starred. */
function starredRun(run: string): string {
  if (!run.includes('\n') && !run.includes('\r')) return '*'.repeat(run.length);
  let out = '';
  for (let unit = 0; unit < run.length; unit++) {
    const char = run.charAt(unit);
    out += char === '\n' || char === '\r' ? char : '*';
  }
  return out;
}

export async function redactedFileText(text: string, scope: RedactionScope): Promise<string> {
  return (await redactedFile(text, scope)).text;
}

/**
 * Which UTF-16 units of the text the scope covers: the union of THREE looks. As it is; with the `\r` before each line
 * break left out (a value stored with LF); and with every line break made CRLF (a value stored with CRLF, served from a
 * file that has LF). The last two only change the break, so positions in the line's content line up.
 */
async function coverage(text: string, scope: RedactionScope, pace: Pace): Promise<Uint8Array> {
  const lines = await linesOf(text, pace);
  const contents: string[] = [];
  for (const line of lines) {
    contents.push(withoutBreak(line));
    if (contents.length % STEP === 0) await pace();
  }
  const lfLines = await withBreak(contents, '\n', pace);
  const crlfLines = await withBreak(contents, '\r\n', pace);
  const raw = await scopeLines(scope, lines);
  await turn();
  const lf = await scopeLines(scope, lfLines);
  await turn();
  const crlf = await scopeLines(scope, crlfLines);
  await turn();
  const row = new Uint8Array(text.length);
  let offset = 0;
  for (const [at, line] of lines.entries()) {
    // A line none of the three looks changed is covered nowhere: one compare each, not a step per unit. (A look that
    // answered fewer lines than it was asked is not equal, and is read unit by unit as before.)
    if (raw[at] !== line || lf[at] !== lfLines[at] || crlf[at] !== crlfLines[at]) {
      const content = contents[at] ?? '';
      for (let unit = 0; unit < content.length; unit++)
        if (
          (raw[at] ?? line).charAt(unit) !== line.charAt(unit) ||
          (lf[at] ?? '').charAt(unit) !== content.charAt(unit) ||
          (crlf[at] ?? '').charAt(unit) !== content.charAt(unit)
        )
          row[offset + unit] = 1;
    }
    offset += line.length;
    await pace();
  }
  for (const { start, end } of await unnamedRanges(text, pace)) row.fill(1, start, end);
  return row;
}

/** The text's lines, each with the `\n` that ended it (the last has none). */
async function linesOf(text: string, pace: Pace): Promise<string[]> {
  const parts = text.split('\n');
  const lines: string[] = [];
  for (const [at, line] of parts.entries()) {
    lines.push(at < parts.length - 1 ? `${line}\n` : line);
    if (at % STEP === STEP - 1) await pace();
  }
  return lines;
}

/** Every content with `ending` after it. */
async function withBreak(contents: readonly string[], ending: string, pace: Pace): Promise<string[]> {
  const out: string[] = [];
  for (const content of contents) {
    out.push(content + ending);
    if (out.length % STEP === 0) await pace();
  }
  return out;
}

/** How far past a stretch's end the scan reaches for the end of the line, so a key and its value are seen together. */
const LINE_REACH = 4096;

/** The longest stretch of text one unnamed-secret scan is given. A single token longer than this is not cut (its entropy is of the whole run). */
const SCAN_CHARS = 128 * 1024;

/** Whether a character may be inside a stretch the unnamed-secret rule reads as one run: its alphabet and the `=` padding. */
function inRun(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2b ||
    code === 0x2f ||
    code === 0x5f ||
    code === 0x2d ||
    code === 0x3d
  );
}

/**
 * `fileSecretRanges` of the text (a long high-entropy run, a key shape such as `AKIA…`, a credential-named key's value, a
 * URL password: what the file body shows starred whatever the vault holds), scanned in stretches that end where no run of its alphabet (or its `=` padding)
 * can cross, so every run is seen whole and the ranges are the very ones the whole text gives. `first` stops at the first.
 */
export async function unnamedRanges(
  text: string,
  pace: Pace,
  first = false,
): Promise<{ start: number; end: number }[]> {
  const found: { start: number; end: number }[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(text.length, start + SCAN_CHARS);
    while (end < text.length && inRun(text.charCodeAt(end))) end++;
    // A key and its value (`password = …`, a URL's `user:PASS@`) are not one run: end the stretch at the line's end when
    // it is near, so a key is never cut from its value. A line longer than that is cut where no run crosses, as before.
    const line = text.indexOf('\n', end);
    if (end < text.length && line !== -1 && line - end <= LINE_REACH) end = line;
    // A PEM private key is read whole: a stretch never ends between its BEGIN and its END (its short last line is no run).
    end = pemReach(text, start, end);
    for (const range of fileSecretRanges(text.slice(start, end)))
      found.push({ start: start + range.start, end: start + range.end });
    if (first && found.length > 0) return found;
    start = end;
    await pace();
  }
  return found;
}

/**
 * A base64 read of a TEXT file is the same bytes in another coat, so it is masked too: decoded, masked as text, and
 * encoded again, and that holds when the text has a NUL in it (a NUL is just a unit). Bytes that are NOT valid UTF-8
 * get a byte-for-byte pass for ASCII values. UTF-16 LE/BE is inspected too, with or without a BOM and at either byte
 * alignment. A match in those views, or in UTF-8 surrounded by invalid bytes, withholds the file: positional UTF-8
 * masking cannot safely preserve that encoding. Compressed/encrypted containers remain outside this guard.
 */
export async function redactedFileBase64(
  base64: string,
  scope: RedactionScope,
  media = false,
): Promise<{ readonly base64: string; readonly covered: boolean; readonly withheld?: true }> {
  const pace = sliced();
  const bytes = Buffer.from(base64, 'base64');
  // Binary previews apply the media floor before every mask/encoding look. Keep the existing positional
  // projection where it is safe, and withhold differently encoded matches as before.
  if (media) {
    const original = scope;
    const inspect = original.holdsEncodedValue;
    const sliced = original.linesAsync;
    scope = {
      ...original,
      lines: lines => original.lines(lines, MIN_SECRET_VALUE_LENGTH),
      // `...original` carries the sliced reader too, and `scopeLines` prefers it: without the floor here every short
      // value would be starred inside binary media.
      ...(sliced === undefined
        ? {}
        : { linesAsync: async lines => await sliced.call(original, lines, MIN_SECRET_VALUE_LENGTH) }),
      ...(inspect === undefined
        ? {}
        : {
            holdsEncodedValue: (bytes, _minimum, wideOnly) => inspect(bytes, MIN_SECRET_VALUE_LENGTH, wideOnly),
          }),
    };
  }
  if (await wideHoldsValue(bytes, scope, 0, pace)) return { base64: '', covered: true, withheld: true };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    await pace();
    const masked = await redactedBytes(bytes, base64, scope, pace);
    // Compare both projections of the ORIGINAL bytes. Masking a short ASCII value first could otherwise break a
    // longer UTF-8 match and make a second scan miss it, leaving most of that credential visible.
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const shown = decoder.decode(Buffer.from(masked.base64, 'base64'));
    await pace();
    if (shown !== (await maskText(decoder.decode(bytes), scope, pace)).text)
      return { base64: '', covered: true, withheld: true };
    return masked;
  }
  await pace();
  const masked = await maskText(text, scope, pace);
  return masked.covered
    ? { base64: Buffer.from(masked.text, 'utf8').toString('base64'), covered: true }
    : { base64, covered: false };
}

/**
 * Whether the scope covers anything in these bytes, read the way {@link redactedFileBase64} reads them. Nothing is
 * masked and nothing is returned but the answer: it is what an agent refusal rests on.
 */
export async function fileHoldsValue(
  bytes: Uint8Array,
  scope: RedactionScope,
  minimumValueLength = 0,
): Promise<boolean> {
  const pace = sliced();
  if ((await unnamedRanges(Buffer.from(bytes).toString('latin1'), pace, true)).length > 0) return true;
  if (scope.holdsEncodedValue !== undefined) return await scope.holdsEncodedValue(bytes, minimumValueLength);
  const buffer = Buffer.from(bytes);
  return (
    (await covers(new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer), scope, minimumValueLength, pace)) ||
    (await covers(buffer.toString('latin1'), scope, minimumValueLength, pace)) ||
    (await wideHoldsValue(buffer, scope, minimumValueLength, pace))
  );
}

/** No encoding guess: scan both UTF-16 byte orders, including values embedded at an odd byte offset in media. */
async function wideHoldsValue(
  bytes: Uint8Array,
  scope: RedactionScope,
  minimumValueLength: number,
  pace: Pace,
): Promise<boolean> {
  if (await scope.holdsEncodedValue?.(bytes, minimumValueLength, true)) return true;
  await turn();
  for (const encoding of ['utf-16le', 'utf-16be']) {
    for (const offset of [0, 1]) {
      const text = new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes.subarray(offset));
      await pace();
      if (
        (await unnamedRanges(text, pace, true)).length > 0 ||
        (scope.holdsEncodedValue === undefined && (await covers(text, scope, minimumValueLength, pace)))
      )
        return true;
    }
  }
  return false;
}

/**
 * Whether ANY of {@link coverage}'s three looks covers anything, decided line by line with string comparisons instead of
 * one cell per unit: the same answer as `coverage(text, scope).includes(true)`, without the row of booleans, so it
 * stays cheap on a media file of tens of mebibytes (the streamed media route asks it once per file, and keeps the answer).
 */
async function covers(text: string, scope: RedactionScope, minimumValueLength: number, pace: Pace): Promise<boolean> {
  const lines = await linesOf(text, pace);
  const contents: string[] = [];
  for (const line of lines) {
    contents.push(withoutBreak(line));
    if (contents.length % STEP === 0) await pace();
  }
  const looks: readonly (readonly [readonly string[], readonly string[] | undefined])[] = [
    [lines, lines],
    [await withBreak(contents, '\n', pace), undefined],
    [await withBreak(contents, '\r\n', pace), undefined],
  ];
  for (const [look, fallback] of looks) {
    const masked = await scopeLines(scope, look, minimumValueLength);
    await turn();
    for (const [at, content] of contents.entries()) {
      if ((masked[at] ?? fallback?.[at] ?? '').slice(0, content.length) !== content) return true;
      if (at % STEP === STEP - 1) await pace();
    }
  }
  return false;
}

async function redactedBytes(
  bytes: Buffer,
  base64: string,
  scope: RedactionScope,
  pace: Pace,
): Promise<{ readonly base64: string; readonly covered: boolean }> {
  const latin = bytes.toString('latin1');
  const row = await coverage(latin, scope, pace);
  const out = Buffer.from(bytes);
  let changed = false;
  let stepped = 0;
  for (let at = row.indexOf(1); at !== -1; at = row.indexOf(1, at + 1)) {
    changed = true;
    if (latin[at] !== '\n' && latin[at] !== '\r') out[at] = 0x2a;
    if (++stepped % STEP === 0) await pace();
  }
  await pace();
  return changed ? { base64: out.toString('base64'), covered: true } : { base64, covered: false };
}
