import { type RefObject, useLayoutEffect } from 'react';

/**
 * J4: THE FOLDER LEAVES THE ROW WHERE IT WOULD CUT THE TITLE. A row's folder suffix is the quietest part of its line (the whole
 * folder is also in the row's tooltip), so when the title does not show whole WITH the folder beside it, the folder is not
 * drawn and the title takes the room. The title's own width is the test: `scrollWidth` is the whole text, `clientWidth` what shows.
 * It decides in one synchronous pass (show, measure, decide) so no frame is painted in between: after every render (a rename, a
 * count, a mark changes the words) and whenever the line changes size. A row with no folder, and a browser with no
 * ResizeObserver, are left alone.
 */
const decideCut = (line: HTMLElement): void => {
  const dir = line.querySelector<HTMLElement>('[data-sbar-dir]');
  const name = line.querySelector<HTMLElement>('.fy-sbar__name');
  if (dir === null || name === null) return;
  dir.removeAttribute('data-sbar-dir-cut');
  if (name.scrollWidth > name.clientWidth + 1) dir.setAttribute('data-sbar-dir-cut', '');
};

export function useDirCut(line: RefObject<HTMLElement | null>, hasDir: boolean): void {
  // After every render: the words, the count or a mark may have changed what fits.
  useLayoutEffect(() => {
    if (hasDir && line.current !== null) decideCut(line.current);
  });
  useLayoutEffect(() => {
    const node = line.current;
    if (node === null || !hasDir || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => decideCut(node));
    watch.observe(node);
    return () => watch.disconnect();
  }, [line, hasDir]);
}
