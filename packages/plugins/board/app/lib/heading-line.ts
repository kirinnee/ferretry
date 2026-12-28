/**
 * ONE LINE READ AS A HEADING, for the search in a document and for what changed in one. The rule is the daemon's (`contract/work/spec.ts`):
 * closing hashes count only after a space, so `## Use C#` keeps its `#`. Each step walks the line once: a page is somebody else's text and
 * may hold a line of any length.
 */
export interface HeadingLine {
  readonly level: number;
  /** As written between the marks, without the spaces round it. */
  readonly words: string;
}

const MARKS = /^ {0,3}(#{1,6})(?=[ \t])/u;

/** `null`: the line is no heading. */
export const headingLine = (line: string): HeadingLine | null => {
  const found = MARKS.exec(line);
  const level = found?.[1]?.length;
  if (found === null || level === undefined) return null;
  const rest = line.slice(found[0].length);
  // The marks and one space, with nothing after them: the daemon reads no heading here.
  if (rest.length < 2) return null;
  const words = rest.trim();
  let end = words.length;
  while (end > 0 && words[end - 1] === '#') end -= 1;
  const before = words[end - 1];
  return { level, words: before === ' ' || before === '\t' ? words.slice(0, end).trimEnd() : words };
};
