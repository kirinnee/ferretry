/**
 * THE ATTRIBUTES THAT SAY WHICH THEME THE PAGE WEARS: the three axes the app's root carries (`data-style`, `data-palette`,
 * `data-mode`) and the older single `data-theme` (the palette and the mode). A watcher must hear all of them: a
 * switch of the style alone changes corners and faces, and not `data-theme`.
 */
export const THEME_ATTRIBUTES: readonly string[] = ['data-theme', 'data-style', 'data-palette', 'data-mode'];

/** What a theme switch changes, as one string: it differs after a change of any axis, so a repaint can be keyed on it. */
export const documentThemeName = (): string =>
  typeof document === 'undefined'
    ? ''
    : THEME_ATTRIBUTES.map(attribute => document.documentElement.getAttribute(attribute) ?? '').join('|');

/** The reader's mode: the root's `data-mode`, or, on a page that carries only the older `data-theme`, its `-light` / `-dark` end. */
export const documentMode = (): 'light' | 'dark' => {
  if (typeof document === 'undefined') return 'dark';
  const root = document.documentElement;
  const mode = root.getAttribute('data-mode');
  if (mode === 'light' || mode === 'dark') return mode;
  return (root.getAttribute('data-theme') ?? '').includes('light') ? 'light' : 'dark';
};
