/**
 * SOMETHING REAL ASKS (piece 7, 1b, item 8): an approval, a sign-in, a passkey, a held change. While it does, the face is HIDDEN,
 * not dimmed: that is how a person tells a real question from a face that paints one ("a real question never stands on top of a
 * game"). The app below shows it, and the face returns when it is answered.
 *
 * Two sources, either one is enough:
 *  - any open modal of the app (`role="dialog"` with `aria-modal`, `role="alertdialog"`, `<dialog open>`, or a node that marks itself
 *    `data-fy-real-ask`): the passkey prompt, the Requests modal, an MCP sheet, the command bar. A modal that opens from the
 *    chat itself hides the face for as long as it is open as well: failing safe costs a flicker and never a fake "Allow";
 *  - a plugin that says so through the feed (`FaceFeed.realAsk`).
 *
 * The check is `modalIsOpen(root)`: a function over the document, read at most once a frame while the page changes.
 */
const REAL_ASK_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [data-fy-real-ask]';

/** Whether a modal of the app is open anywhere under `root`, ignoring `ignore` (our own parts). */
export function modalIsOpen(root: ParentNode, ignore?: Element | null): boolean {
  for (const node of root.querySelectorAll(REAL_ASK_SELECTOR)) {
    if (ignore?.contains(node) === true) continue;
    // A node that is not drawn asks nothing.
    if (node instanceof HTMLElement && (node.hidden || node.getAttribute('aria-hidden') === 'true')) continue;
    return true;
  }
  return false;
}

/**
 * Follows the document and calls `changed(open)` when the answer differs from the last one. Coalesced to one read a frame.
 * Returns the stop function.
 */
export function watchRealAsk(root: HTMLElement, ignore: Element | null, changed: (open: boolean) => void): () => void {
  let last: boolean | undefined;
  let frame: number | undefined;
  const read = (): void => {
    frame = undefined;
    const open = modalIsOpen(root, ignore);
    if (open !== last) {
      last = open;
      changed(open);
    }
  };
  const schedule = (): void => {
    if (frame !== undefined) return;
    frame =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(read)
        : (setTimeout(read, 16) as unknown as number);
  };
  read();
  const observer = new MutationObserver(schedule);
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['role', 'aria-modal', 'open', 'hidden', 'aria-hidden', 'data-fy-real-ask'],
  });
  return () => {
    observer.disconnect();
    if (frame !== undefined) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      else clearTimeout(frame);
    }
  };
}
