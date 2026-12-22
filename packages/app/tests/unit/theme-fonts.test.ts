/** The browser preloads a style's text faces only once. */
import { describe, expect, it } from 'bun:test';
import { preloadThemeFonts, STYLE_FONT_FILES, type PreloadHost } from '../../src/theme/fonts.ts';

describe('preloadThemeFonts', () => {
  const host = (): { readonly host: PreloadHost; readonly added: HTMLLinkElement[] } => {
    const added: HTMLLinkElement[] = [];
    return {
      added,
      host: {
        head: { append: (...nodes: (Node | string)[]) => void added.push(...(nodes as HTMLLinkElement[])) },
        createElement: () => ({}) as HTMLLinkElement,
      },
    };
  };

  it('hints a style’s text faces once, and nothing for an unknown or font-less style', () => {
    const page = host();
    preloadThemeFonts('geist', page.host);
    const first = page.added.length;
    expect(first).toBe(STYLE_FONT_FILES.geist?.text.length ?? -1);
    preloadThemeFonts('geist', page.host);
    expect(page.added.length).toBe(first);
    preloadThemeFonts('contrast', page.host);
    preloadThemeFonts('nope', page.host);
    preloadThemeFonts(undefined, page.host);
    expect(page.added.length).toBe(first);
    for (const link of page.added) expect(link).toMatchObject({ rel: 'preload', as: 'font', crossOrigin: 'anonymous' });
  });
});
