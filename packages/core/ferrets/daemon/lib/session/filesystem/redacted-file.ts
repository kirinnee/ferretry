import type { RedactionScope } from '@ferretry/kernel/contract';
import { MIN_SECRET_VALUE_LENGTH } from '@ferretry/std/secret-reference';
import { unnamedSecretRanges } from '@ferretry/std/credential-words';
import { scopeLines } from './scope-lines.ts';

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
 */
export interface MaskedText {
  readonly text: string;
  /** Whether the scope reported ANY coverage. A refusal rests on this, never on how the text compares. */
  readonly covered: boolean;
  /** A differently encoded value was found: withhold the whole file rather than emit a damaged encoding. */
  readonly withheld?: true;
}

export async function redactedFile(text: string, scope: RedactionScope): Promise<MaskedText> {
  // Some UTF-16 files contain no NUL or invalid UTF-8 byte, so the filesystem also presents them as ordinary text.
  if (await wideHoldsValue(Buffer.from(text, 'utf8'), scope)) return { text: '', covered: true, withheld: true };
  return await maskText(text, scope);
}

async function maskText(text: string, scope: RedactionScope): Promise<MaskedText> {
  const row = await coverage(text, scope);
  if (!row.includes(true)) return { text, covered: false };
  let out = '';
  for (let unit = 0; unit < text.length; unit++) {
    const char = text.charAt(unit);
    out += row[unit] === true && char !== '\n' && char !== '\r' ? '*' : char;
  }
  return { text: out, covered: true };
}

export async function redactedFileText(text: string, scope: RedactionScope): Promise<string> {
  return (await redactedFile(text, scope)).text;
}

/**
 * Which UTF-16 units of the text the scope covers: the union of THREE looks. As it is; with the `\r` before each line
 * break left out (a value stored with LF); and with every line break made CRLF (a value stored with CRLF, served from a
 * file that has LF). The last two only change the break, so positions in the line's content line up.
 */
async function coverage(text: string, scope: RedactionScope): Promise<boolean[]> {
  const lines = text.split('\n').map((line, at, all) => (at < all.length - 1 ? `${line}\n` : line));
  const contents = lines.map(line => line.replace(/\r?\n?$/, ''));
  const raw = await scopeLines(scope, lines);
  const lf = await scopeLines(
    scope,
    contents.map(content => `${content}\n`),
  );
  const crlf = await scopeLines(
    scope,
    contents.map(content => `${content}\r\n`),
  );
  const row: boolean[] = [];
  lines.forEach((line, at) => {
    const content = contents[at] ?? '';
    for (let unit = 0; unit < line.length; unit++) {
      const inContent = unit < content.length;
      row.push(
        (inContent && (raw[at] ?? line).charAt(unit) !== line.charAt(unit)) ||
          (inContent && (lf[at] ?? '').charAt(unit) !== content.charAt(unit)) ||
          (inContent && (crlf[at] ?? '').charAt(unit) !== content.charAt(unit)),
      );
    }
  });
  for (const { start, end } of unnamedSecretRanges(text)) row.fill(true, start, end);
  return row;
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
  if (await wideHoldsValue(bytes, scope)) return { base64: '', covered: true, withheld: true };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    const masked = await redactedBytes(bytes, base64, scope);
    // Compare both projections of the ORIGINAL bytes. Masking a short ASCII value first could otherwise break a
    // longer UTF-8 match and make a second scan miss it, leaving most of that credential visible.
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    if (decoder.decode(Buffer.from(masked.base64, 'base64')) !== (await maskText(decoder.decode(bytes), scope)).text)
      return { base64: '', covered: true, withheld: true };
    return masked;
  }
  const masked = await maskText(text, scope);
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
  if (unnamedSecretRanges(Buffer.from(bytes).toString('latin1')).length > 0) return true;
  if (scope.holdsEncodedValue !== undefined) return await scope.holdsEncodedValue(bytes, minimumValueLength);
  const buffer = Buffer.from(bytes);
  return (
    (await covers(new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer), scope, minimumValueLength)) ||
    (await covers(buffer.toString('latin1'), scope, minimumValueLength)) ||
    (await wideHoldsValue(buffer, scope, minimumValueLength))
  );
}

/** No encoding guess: scan both UTF-16 byte orders, including values embedded at an odd byte offset in media. */
async function wideHoldsValue(bytes: Uint8Array, scope: RedactionScope, minimumValueLength = 0): Promise<boolean> {
  if (await scope.holdsEncodedValue?.(bytes, minimumValueLength, true)) return true;
  for (const encoding of ['utf-16le', 'utf-16be']) {
    for (const offset of [0, 1]) {
      const text = new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes.subarray(offset));
      if (
        unnamedSecretRanges(text).length > 0 ||
        (scope.holdsEncodedValue === undefined && (await covers(text, scope, minimumValueLength)))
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
async function covers(text: string, scope: RedactionScope, minimumValueLength = 0): Promise<boolean> {
  const lines = text.split('\n').map((line, at, all) => (at < all.length - 1 ? `${line}\n` : line));
  const contents = lines.map(line => line.replace(/\r?\n?$/, ''));
  const looks: readonly (readonly [readonly string[], readonly string[] | undefined])[] = [
    [lines, lines],
    [contents.map(content => `${content}\n`), undefined],
    [contents.map(content => `${content}\r\n`), undefined],
  ];
  for (const [look, fallback] of looks) {
    const masked = await scopeLines(scope, look, minimumValueLength);
    if (contents.some((content, at) => (masked[at] ?? fallback?.[at] ?? '').slice(0, content.length) !== content))
      return true;
  }
  return false;
}

async function redactedBytes(
  bytes: Buffer,
  base64: string,
  scope: RedactionScope,
): Promise<{ readonly base64: string; readonly covered: boolean }> {
  const latin = bytes.toString('latin1');
  const row = await coverage(latin, scope);
  const out = Buffer.from(bytes);
  let changed = false;
  for (let at = 0; at < latin.length; at++) {
    if (row[at] === true) {
      changed = true;
      if (latin[at] !== '\n' && latin[at] !== '\r') out[at] = 0x2a;
    }
  }
  return changed ? { base64: out.toString('base64'), covered: true } : { base64, covered: false };
}
