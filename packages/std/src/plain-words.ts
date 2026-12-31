/**
 * ONE LINE OF MARKDOWN AS ITS WORDS. A ferret writes Durian Markdown wherever it writes, a title too ("**Ship** the `relay`"). Where a text
 * stands in one line (a title, a row, a tooltip) there is no room to draw it, and the marks themselves must not show. What stands in code ticks is
 * kept letter by letter; a mark inside a word or a file's name (`2*3*4`, `snake_case_name`, `__init__.py`) is no mark. Only what is SHOWN goes through this: the text stays as
 * written wherever it is kept, sent or compared. Pure.
 */
/** A letter, a digit, a slash or a colon beside a mark: it stands in a word, a path or the name of a branch, and is no mark. (A colon and a space end the word before them.) */
const EDGE = String.raw`(?<![\p{L}\p{N}/:])`;
const EDGE_AFTER = String.raw`(?!\.?[\p{L}\p{N}]|/|:\S)`;
/** A pair of marks and what stands between them, on one line and of bounded length: the reading of a hostile line stays linear. No mark of the pair stands beside or between them. */
const pair = (mark: string): RegExp =>
  new RegExp(
    `${EDGE}(?<!(?:${mark}))${mark}(?=[^\\s/])((?:(?!(?:${mark})).){1,400}?)(?<=[^\\s/])${mark}(?!(?:${mark}))${EDGE_AFTER}`,
    'gu',
  );

const CODE = /`([^`\n]+)`/gu;
const HEADING = /^\s{0,3}#{1,6}\s+/u;
const LINK = /!?\[([^\][\n]{0,400})\]\([^()\n]{0,2000}\)/gu;
const MARKS = [pair(String.raw`\*\*`), pair('__'), pair('~~'), pair(String.raw`\*`), pair('_')];

/** What stands for a piece of code while the marks around it are read: two characters no title holds, and its place. */
const HELD = /\uE000(\d+)\uE001/gu;

export function plainWords(text: string): string {
  if (!/[`*_~[#]/u.test(text)) return text;
  const code: string[] = [];
  const held = text
    .replace(HEADING, '')
    .replace(CODE, (_whole, inside: string) => `\uE000${String(code.push(inside) - 1)}\uE001`)
    .replace(LINK, '$1');
  const plain = MARKS.reduce((line, mark) => line.replace(mark, '$1'), held).replace(
    HELD,
    (_whole, at: string) => code[Number(at)] ?? '',
  );
  return plain.trim() === '' ? text : plain;
}
