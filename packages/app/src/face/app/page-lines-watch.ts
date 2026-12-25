/**
 * THE PAGE'S OWN LINES (what came of an act, drawn by the app's frame in a column under the title, above the look): one comes and goes
 * under a finger that was aimed at something else. It is the same case as every other change of what stands on the screen, so the
 * layer puts its wait up when one comes or goes while the look (or our chat) is the screen.
 *
 * Only the marked column is read (`data-page-lines`, always mounted by the frame, its children are the lines): nothing of what a line SAYS.
 */
const REGION = '[data-page-lines]';

/** Calls `changed` whenever a line is added to or removed from the column; finds the column when it is mounted later. Returns the stop. */
export function watchPageLines(changed: () => void): () => void {
  let watched: Element | null = null;
  const lines = new MutationObserver(records => {
    if (records.some(record => record.addedNodes.length > 0 || record.removedNodes.length > 0)) changed();
  });
  const find = (): void => {
    const now = document.querySelector(REGION);
    if (now === watched) return;
    watched = now;
    lines.disconnect();
    if (now !== null) lines.observe(now, { childList: true });
  };
  const body = new MutationObserver(find);
  body.observe(document.body, { childList: true });
  find();
  return () => {
    body.disconnect();
    lines.disconnect();
  };
}
