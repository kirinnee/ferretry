/**
 * WHAT STANDS IN A FIELD, FOUND BY ITS PLACE. Three figures can not be looked for all over a page: a price or a year would vanish with them. The page's
 * accessibility tree says which text stands in a box, so a short value is taken out there alone.
 */

/** The roles Playwright's tree gives a box a person types into. */
const BOX = 'textbox|searchbox|spinbutton|combobox';
/** A line of such a box: its name and states, then what it holds, or nothing when that follows on lines of its own (a box with a placeholder). */
const BOX_LINE = new RegExp(
  `^( *)(- '?(?:${BOX})(?: "(?:[^"\\\\]|\\\\.)*"| /.*?/)?(?: \\[[^\\]]*\\])*'?:)(?: (.*))?$`,
  'u',
);
const TEXT_LINE = /^( *- text:) (.*)$/u;
const MARKER = JSON.stringify('[redacted]');

/** A value the way the tree writes it. */
export const boxText = (value: string): string =>
  value
    .replace(/[\u200b\u00ad]/gu, '')
    .trim()
    .replace(/\s+/gu, ' ');

/** The text of a scalar of the tree, in quotes or bare. */
function scalar(text: string): string {
  if (!text.startsWith('"')) return text;
  try {
    return String(JSON.parse(text.replace(/\\(?:x([0-9a-f]{2})|.)/gu, (all, code) => (code ? `\\u00${code}` : all))));
  } catch {
    return text;
  }
}

/** The tree without what stands in its boxes where `isHidden` says so. Every other text stays, also the same one elsewhere. */
export function withoutBoxes(tree: string, isHidden: (value: string) => boolean): string {
  /** How far in the box stands whose lines follow. */
  let inside: number | undefined;
  return tree
    .split('\n')
    .map(line => {
      const depth = line.length - line.trimStart().length;
      if (inside !== undefined && depth <= inside) inside = undefined;
      const box = BOX_LINE.exec(line);
      if (box !== null) {
        const [, indent = '', key = '', value] = box;
        if (value === undefined) inside = depth;
        else if (isHidden(scalar(value))) return `${indent}${key} ${MARKER}`;
        return line;
      }
      const text = inside === undefined ? null : TEXT_LINE.exec(line);
      return text !== null && isHidden(scalar(text[2] ?? '')) ? `${text[1] ?? ''} ${MARKER}` : line;
    })
    .join('\n');
}

/** A script's answer that is what stands in a hidden box and nothing else. */
export function withoutAnswer(answer: string, isHidden: (value: string) => boolean): string {
  return answer.startsWith('"') && isHidden(boxText(scalar(answer))) ? MARKER : answer;
}
