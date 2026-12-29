/**
 * A LONG FILE, PART BY PART (pure). A file may hold a million characters, and the view that reads it holds a text to limits. So it is drawn in
 * parts, the next one by a press, and every character of the file stands in exactly one part: nothing is left out unsaid.
 *
 * A part ends at an empty line outside every fence, before a line that is not indented: no paragraph, table, code or point of a list is cut, and
 * no part begins with a line that would be drawn as code. Without one it ends before any line that is not indented (the next point of a long list),
 * else at a line, and a fence that is open there is closed and opened again in the next part. A line longer than a part is cut, never through one character.
 */

/** The most characters of the file one part holds. */
export const PART_CHARS = 30_000;

export interface FilePart {
  /** What is read: the file's own characters, and the fence around them when a part begins or ends in one. */
  readonly text: string;
  /** Where in the file it ends. */
  readonly end: number;
  /** The line that opened the fence still open at the end. */
  readonly fence?: string | undefined;
}

/** A fence opens at up to three spaces, or right behind the mark of a list (that comes first). One of backticks has none behind it in its line. */
const OPENS = /^( {0,3}(?:(?:[-*+]|\d{1,9}[.)]) +)*)(`{3,}(?!.*`)|~{3,})/u;

/** The line that closes the fence `open` opened, as deep as that one stands. */
const closing = (open: string): string => {
  const [, before = '', mark = ''] = OPENS.exec(open) ?? [];
  return `${' '.repeat(before.length)}${mark}`;
};

/** The fence open after `line`: `open` is the line that opened the one it stands in. */
function after(line: string, open: string | undefined): string | undefined {
  const opens = OPENS.test(line) ? line : undefined;
  if (open === undefined) return opens;
  const close = closing(open);
  const inList = open.slice(0, close.length).trimStart() !== close.trimStart();
  // A list is over at a line that is not indented, and its code with it.
  if (inList && /^\S/u.test(line)) return opens;
  const mark = line.trim();
  const closes = mark.startsWith(close.trim()) && /^(`+|~+)$/u.test(mark) && (inList || /^ {0,3}\S/u.test(line));
  return closes ? undefined : open;
}

/** The part of `file` that begins at `from`, where `open` is the fence the part before ended in. */
export function filePart(file: string, from: number, open?: string, limit = PART_CHARS): FilePart {
  const lead = open === undefined ? '' : `${open}\n`;
  if (file.length - from <= limit) return { text: `${lead}${file.slice(from)}`, end: file.length };
  const close = (fence: string | undefined): string => (fence === undefined ? '' : `\n${closing(fence)}`);
  let at = from;
  let fence = open;
  let gap = from;
  let seam = from;
  for (;;) {
    const stop = file.indexOf('\n', at);
    if (stop < 0 || stop + 1 - from > limit) break;
    const line = file.slice(at, stop);
    fence = after(line, fence);
    at = stop + 1;
    if (fence !== undefined || /\s/u.test(file.charAt(at))) continue;
    seam = at;
    if (line.trim() === '') gap = at;
  }
  const whole = gap > from ? gap : seam;
  if (whole > from) return { text: `${lead}${file.slice(from, whole)}`, end: whole };
  if (at > from) return { text: `${lead}${file.slice(from, at - 1)}${close(fence)}`, end: at, fence };
  let end = from + limit;
  const last = file.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: `${lead}${file.slice(from, end)}${close(open)}`, end, fence: open };
}

/** The first `count` parts of `file`, or all of them when there are fewer. */
export function fileParts(file: string, count: number, limit = PART_CHARS): readonly FilePart[] {
  const parts: FilePart[] = [];
  let last: FilePart | undefined;
  while (parts.length < count && (last === undefined || last.end < file.length)) {
    last = filePart(file, last?.end ?? 0, last?.fence, limit);
    parts.push(last);
  }
  return parts;
}
