/**
 * ONE LINE READ AS A HEADING: the one rule for the daemon's reading of a spec and the app's. Closing hashes count only after a space, so
 * `## Use C#` keeps its `#`. Each step walks the line once: headings are read in one pass, however long the line is.
 */
export interface HeadingLine {
  readonly level: number;
  /** As written between the marks, without the spaces round it. */
  readonly words: string;
}

const MARKS = /^ {0,3}(#{1,6})(?=[ \t])/u;
/** A line that holds one of these is more than one line to a reader of Markdown. */
const BREAKS = /[\r\u2028\u2029]/u;
const isSpace = (char: string | undefined): boolean => char === ' ' || char === '\t';

/** `null`: the line is no heading. */
export const headingLine = (line: string): HeadingLine | null => {
  const found = MARKS.exec(line);
  const level = found?.[1]?.length;
  if (found === null || level === undefined) return null;
  // The marks and one space, with nothing after them, are no heading.
  if (line.length - found[0].length < 2 || BREAKS.test(line)) return null;
  let end = line.length;
  while (end > found[0].length && isSpace(line[end - 1])) end -= 1;
  let hashes = end;
  while (hashes > found[0].length && line[hashes - 1] === '#') hashes -= 1;
  // Only spaces before the hashes: they are the heading's own words, as in `## ###`.
  const before = line.slice(found[0].length, hashes);
  const closed = hashes < end && isSpace(line[hashes - 1]) && /[^ \t]/u.test(before);
  return { level, words: line.slice(found[0].length, closed ? hashes : end).trim() };
};
