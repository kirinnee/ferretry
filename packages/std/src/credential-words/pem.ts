/**
 * A PEM PRIVATE KEY BLOCK, one fact owned here: where its body is, so the file body net, the `fs/file` stretching and the
 * diff all agree. The BEGIN and END lines are labels and stay visible; everything strictly between them is the key.
 */

/** The longest body masked: a block with no END in reach is masked up to here (fail closed), never further. */
export const PEM_MAX = 64 * 1024;

/** The BEGIN line of a private key: `-----BEGIN PRIVATE KEY-----`, `… RSA PRIVATE KEY-----`, `… OPENSSH PRIVATE KEY-----`, a PGP block. */
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/gu;

/** The marker that closes any PEM block. */
const PEM_END = '-----END';

/** A line of a PEM body: base64 and nothing else. */
const BODY_LINE = /^[A-Za-z0-9+/=]+$/u;

/** Whether `line` is a private key's BEGIN line (anywhere in it). */
export function isPemBegin(line: string): boolean {
  PEM_BEGIN.lastIndex = 0;
  const found = PEM_BEGIN.test(line);
  PEM_BEGIN.lastIndex = 0;
  return found;
}

/** Whether `line` carries an END marker. */
export function isPemEnd(line: string): boolean {
  return line.includes(PEM_END);
}

/** Whether `line` can be a body line of a PEM block (base64 only; a blank line is not one). */
export function isPemBodyLine(line: string): boolean {
  return BODY_LINE.test(line.trimEnd());
}

/**
 * Where a PEM private key's body sits in `text`: from the end of each BEGIN line to the start of the matching END marker
 * (or {@link PEM_MAX} past the BEGIN when no END is in reach). Linear: a BEGIN is searched once, an END is searched from it,
 * and the scan resumes after the block.
 */
export function pemBodyRanges(text: string): { readonly start: number; readonly end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const begin = new RegExp(PEM_BEGIN.source, 'gu');
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    const start = match.index + match[0].length;
    const close = text.indexOf(PEM_END, start);
    const bound = Math.min(text.length, start + PEM_MAX);
    const end = close === -1 || close > bound ? bound : close;
    if (end > start) ranges.push({ start, end });
    begin.lastIndex = Math.max(end, match.index + 1);
  }
  return ranges;
}

/**
 * Where a stretch ending at `end` must really end so it does not stop inside a PEM private key block: the end of the END
 * line when a BEGIN before `end` has no END before it, within {@link PEM_MAX}; `end` itself otherwise.
 */
export function pemReach(text: string, start: number, end: number): number {
  const at = text.lastIndexOf('-----BEGIN', end - 1);
  if (at < start) return end;
  const lineEnd = text.indexOf('\n', at);
  if (!isPemBegin(text.slice(at, lineEnd === -1 ? text.length : lineEnd))) return end;
  const close = text.indexOf(PEM_END, at);
  if (close !== -1 && close < end) return end;
  const bound = Math.min(text.length, at + PEM_MAX);
  if (close === -1 || close > bound) return Math.max(end, bound);
  const after = text.indexOf('\n', close);
  return Math.max(end, after === -1 ? text.length : after);
}

/** Whether `line` carries the END marker of a PRIVATE key block (not a certificate's). */
export function isPemPrivateEnd(line: string): boolean {
  return line.includes(PEM_END) && line.includes('PRIVATE KEY');
}
