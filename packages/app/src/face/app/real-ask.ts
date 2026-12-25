/**
 * SOMETHING REAL ASKS (piece 7, 1b, item 8): an approval, a sign-in, a passkey, a held change. While it does, the face is HIDDEN,
 * not dimmed: that is how a person tells a real question from a face that paints one ("a real question never stands on top of a
 * game"). The app below shows it, and the face returns when it is answered.
 *
 * One source: any open modal of the app (`role="dialog"` with `aria-modal`, `role="alertdialog"`, `<dialog open>`, or a node that marks itself
 *    `data-fy-real-ask`): the passkey prompt, the Requests modal, an MCP sheet, the command bar. A modal that opens from the
 *    chat itself hides the face for as long as it is open as well: failing safe costs a flicker and never a fake "Allow".
 *    (An ask of the chat that is open IN the look is not read here: the app reads it from the Ferrets feed and from the cards its
 *    own chat box draws, and keeps OUR chat over the whole window.)
 *
 * The check is `modalIsOpen(root)`: a function over the document, read at most every 50 ms while the page changes.
 */
const REAL_ASK_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [data-fy-real-ask]';

/** The most often the document is read while it changes (the chat streams all the time): a modal shows within this. */
const READ_GAP_MS = 50;

/** Whether a change of the document is, or holds, something that asks (or stopped asking). */
function touchesAsk(record: MutationRecord): boolean {
  if (record.type === 'attributes') return record.target instanceof Element;
  for (const node of [...record.addedNodes, ...record.removedNodes]) {
    if (!(node instanceof Element)) continue;
    if (node.matches(REAL_ASK_SELECTOR) || node.querySelector(REAL_ASK_SELECTOR) !== null) return true;
  }
  return false;
}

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
 * Follows the document and calls `changed(open)` when the answer differs from the last one. At most one read every 50 ms.
 * Returns the stop function.
 */
export function watchRealAsk(root: HTMLElement, ignore: Element | null, changed: (open: boolean) => void): () => void {
  let last: boolean | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = (): void => {
    timer = undefined;
    const open = modalIsOpen(root, ignore);
    if (open !== last) {
      last = open;
      changed(open);
    }
  };
  const schedule = (): void => {
    if (timer !== undefined) return;
    timer = setTimeout(read, READ_GAP_MS);
  };
  read();
  // A change that is, or holds, a window of the app is read AT ONCE, inside the observer (it runs before the next press): a finger that taps
  // five times a second must not find the window pressable for the 50 ms the timer takes. The rest waits for the timer.
  const observer = new MutationObserver(records => {
    if (records.some(record => touchesAsk(record))) {
      if (timer !== undefined) clearTimeout(timer);
      read();
    } else schedule();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['role', 'aria-modal', 'open', 'hidden', 'aria-hidden', 'data-fy-real-ask'],
  });
  return () => {
    observer.disconnect();
    if (timer !== undefined) clearTimeout(timer);
  };
}
