/**
 * WHAT AN INTERACTIVE PART PAINTS ITSELF WITH, so that a page without a frame of its own reads as part of the text around it: the reader's mode and the
 * app's theme tokens as computed where the part stands, plus the ink and the face of the text. Values that are on the screen already, handed over as data
 * and read again at each change of the theme; no background, since the page is transparent on the text's own ground.
 */
import { FY_RENDER_HTML_PAGE_TOKENS, FY_RENDER_HTML_TOKENS } from '@ferretry/app';

export interface PagePaint {
  readonly scheme: 'dark' | 'light';
  readonly tokens: Readonly<Record<string, string>>;
}

const OF_THE_TEXT: ReadonlySet<string> = new Set(FY_RENDER_HTML_PAGE_TOKENS);

export function pagePaint(element: Element, scheme: PagePaint['scheme']): PagePaint {
  const own = getComputedStyle(element);
  const tokens = Object.fromEntries(
    [
      ['page-fg', own.color],
      ['page-font', own.fontFamily],
      ...FY_RENDER_HTML_TOKENS.filter(name => !OF_THE_TEXT.has(name)).map(name => [
        name,
        own.getPropertyValue(`--${name}`).trim(),
      ]),
    ].filter(([, value]) => value !== ''),
  ) as Record<string, string>;
  return { scheme, tokens };
}
