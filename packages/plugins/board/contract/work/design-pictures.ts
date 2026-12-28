/**
 * A DESIGN HAS NO PICTURES YET (pure). The app does not draw them, and nobody may say yes to a page whose picture they cannot see. So `fy` and the
 * daemon both refuse a design that has one. The store, the contract and the reading of pictures are there: the build that draws them takes this away.
 */
import { writtenLines } from './plan-letters.ts';

export const NO_PICTURES_YET =
  'Pictures in a design come with the next version. Describe it in words or as a mermaid block, or put the picture’s link in the text.';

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
