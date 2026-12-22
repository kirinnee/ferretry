/**
 * What a plugin's test needs to resolve a theme colour the way the browser would, without reaching into the app's files: the
 * palettes and styles, their stylesheets, and the token resolver. Reached as `@ferretry/app/testing/theme-colours`.
 */
export { readPaletteCss, readStyleFile, readStylePackCss } from '../../src/testing/theme-css.ts';
export { PALETTE_IDS, STYLE_IDS } from '../../src/theme/catalog.ts';
export { type Rgba, resolveColour, type ThemeMode, tokenMap } from './theme-tokens.ts';
