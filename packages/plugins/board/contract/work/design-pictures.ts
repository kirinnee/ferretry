/**
 * WHICH PICTURES OF A DESIGN ITS READER WOULD SEE (pure). Nobody may say yes to a page whose picture they cannot see, so `fy` and the daemon both
 * refuse a design with a picture the page would leave as words, and one with a picture that no page shows.
 */
import { pageParts } from './page-parts.ts';
import { writtenLines } from './plan-letters.ts';

export const PICTURE_ALONE =
  'A picture is shown only on a line of its own, with an empty line before and after it, by its name in the folder: ![words](pictures/bed.png).';

/**
 * The lines of a page that show a picture, `![words](file)` or `<img>`, from 1 on; never what stands in code. Read by the reader that puts the page
 * before the person, so nothing that is a picture to one is code to the other. It rather names one too many: any `![` outside code counts,
 * unless a backslash makes the `!` a word (`\![a link](there)`).
 */
export const pictureLines = (markdown: string): readonly number[] => {
  const numbered = markdown
    .split(/\r\n|\r|\n/u)
    .map((line, at) =>
      line
        .replace(/(?<!\\)((?:\\\\)*)!\[/gu, `$1![${String(at + 1)};`)
        .replace(/<img(?![\w-])/giu, `<img ${String(at + 1)};`),
    )
    .join('\n');
  const found = new Set<number>();
  let code = false;
  for (const line of writtenLines(numbered)) {
    if (line.opens !== undefined) code = true;
    else if (line.closes === true) code = false;
    else if (!code) for (const mark of line.text.matchAll(/(?:!\\\[|&lt;img )(\d+);/gu)) found.add(Number(mark[1]));
  }
  return [...found];
};

/** Of one page: the lines with a picture that would stay words, and the paths of the pictures it draws. */
export const picturesOfPage = (
  markdown: string,
  pictures: readonly { readonly path: string }[],
): { readonly unseen: readonly number[]; readonly drawn: readonly string[] } => {
  const drawn = pageParts(markdown, {}, pictures).flatMap(part => (part.kind === 'picture' ? [part] : []));
  const lines = new Set(drawn.map(part => part.line));
  return {
    unseen: pictureLines(markdown).filter(line => !lines.has(line)),
    drawn: drawn.map(part => part.picture.path),
  };
};
