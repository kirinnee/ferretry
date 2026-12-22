import type { Page } from 'playwright-core';

/**
 * Puts a LIVE page in another look (style x palette) without reloading it. A scene reads `?style=&palette=` once, at boot, into
 * three attributes on <html>; the CSS keys on those, so setting them again draws the new look. The last look's keyboard walk and
 * scroll position must not decide where the next one starts, so focus and every scroll go back to the top first.
 */
export async function setLook(tab: Page, style: string, palette: string): Promise<void> {
  await tab.evaluate(
    ([nextStyle, nextPalette]) => {
      const html = document.documentElement;
      html.setAttribute('data-style', nextStyle as string);
      html.setAttribute('data-palette', nextPalette as string);
      (document.activeElement as HTMLElement | null)?.blur();
      for (const node of document.querySelectorAll<HTMLElement>('*')) if (node.scrollTop > 0) node.scrollTop = 0;
      window.scrollTo(0, 0);
      getSelection()?.collapse(document.body, 0);
    },
    [style, palette],
  );
}
