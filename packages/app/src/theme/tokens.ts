import { ALL_TOKENS, COLOUR_TOKENS, ThemeSchema, type Theme, type ThemeToken } from '@ferretry/plugin-layouts/contract';
import { outOfBoundsTokens, type Readability, unreadableTokens } from './contrast-floor.ts';
export { COLOUR_TOKENS, TYPE_TOKENS, SPACING_TOKENS, type ThemeToken } from '@ferretry/plugin-layouts/contract';

/** The app consumes exactly the theme accepted by the Layouts boundary. */
export const ThemeItemSchema = ThemeSchema;
export type ThemeItem = Theme;

/** The custom properties a theme item sets for one resolved mode: `{ '--accent': '#123456', … }`. */
export function themeProperties(item: ThemeItem, mode: 'light' | 'dark'): Readonly<Record<string, string>> {
  const tokens = item[mode] as Partial<Record<ThemeToken, string>>;
  const properties: Record<string, string> = {};
  for (const token of ALL_TOKENS) {
    const value = tokens[token];
    if (value !== undefined) properties[`--${token}`] = value;
  }
  return properties;
}

/**
 * Writes a theme item's properties on the root, so that what is drawn is readable. EVERY token property is cleared first (an
 * earlier theme is never the ground of this one). Then a size outside its bounds is left out; the colours are written and
 * the page is READ (`contrast-floor.ts`): a pair that falls below the palettes' own contrast, or that cannot be measured,
 * loses the theme's colours in it, and the page is read again until nothing more comes off. A page that cannot measure a colour
 * (`readability` undefined) writes none of the theme's colours: what cannot be measured is left out. Returns the tokens the theme set
 * that were left out, so Settings can say so.
 */
export function applyThemeItem(
  root: { style: { setProperty(name: string, value: string): void; removeProperty(name: string): void } },
  item: ThemeItem | undefined,
  mode: 'light' | 'dark',
  readability: Readability | undefined,
): readonly ThemeToken[] {
  for (const token of ALL_TOKENS) root.style.removeProperty(`--${token}`);
  if (item === undefined) return [];
  const own = item[mode] as Partial<Record<ThemeToken, string>>;
  const properties = themeProperties(item, mode);
  const dropped = new Set<ThemeToken>(outOfBoundsTokens(own));
  if (readability === undefined) for (const token of COLOUR_TOKENS) dropped.add(token);
  const write = (): Partial<Record<ThemeToken, string>> => {
    const written: Partial<Record<ThemeToken, string>> = {};
    for (const [name, value] of Object.entries(properties)) {
      const token = name.slice(2) as ThemeToken;
      if (dropped.has(token)) root.style.removeProperty(name);
      else {
        root.style.setProperty(name, value);
        written[token] = value;
      }
    }
    return written;
  };
  let written = write();
  // Each round drops at least one token, so this ends; the bound is only a belt.
  for (let round = 0; readability !== undefined && round < ALL_TOKENS.length; round += 1) {
    const bad = unreadableTokens(written, readability);
    if (bad.size === 0) break;
    for (const token of bad) dropped.add(token);
    written = write();
  }
  // What the theme set and the page did not take: the person is told (Settings › This device).
  return Object.keys(properties)
    .map(name => name.slice(2) as ThemeToken)
    .filter(token => dropped.has(token));
}
