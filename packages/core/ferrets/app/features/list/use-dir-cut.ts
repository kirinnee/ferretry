import { type RefObject, useLayoutEffect } from 'react';

/**
 * J4: THE FOLDER LEAVES THE ROW WHERE IT WOULD CUT THE TITLE. A row's folder suffix is the quietest part of its line (the whole
 * folder is also in the row's tooltip), so when the title does not show whole WITH the folder beside it, the folder is not
 * drawn and the title takes the room. The title's own width is the test: `scrollWidth` is the whole text, `clientWidth` what shows.
 * It decides in one synchronous pass (show, measure, decide) so no frame is painted in between, and again whenever the line
 * changes size or the words change. A row with no folder, and a browser with no ResizeObserver, are left alone.
 */
export function useDirCut(line: RefObject<HTMLElement | null>, title: string, hasDir: boolean): void {
  useLayoutEffect(() => {
    const node = line.current;
    if (node === null || !hasDir) return undefined;
    const dir = node.querySelector<HTMLElement>('[data-sbar-dir]');
    const name = node.querySelector<HTMLElement>('.fy-sbar__name');
    if (dir === null || name === null) return undefined;
    const decide = (): void => {
      dir.removeAttribute('data-sbar-dir-cut');
      if (name.scrollWidth > name.clientWidth + 1) dir.setAttribute('data-sbar-dir-cut', '');
    };
    decide();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(decide);
    watch.observe(node);
    return () => watch.disconnect();
  }, [line, title, hasDir]);
}
