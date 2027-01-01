/** The in-process reader (`in-process-reader.tsx`), with the wait of a suite that draws in a DOM with no browser. */
import { interact, settleUntil } from '@ferretry/app/testing';

export { inProcessReader, withDurianReader } from './in-process-reader.tsx';

/** Waits until `selector` stands in what was drawn: words are read by a worker, which answers after the page has drawn. */
export const untilDrawn = (container: ParentNode, selector: string): Promise<void> =>
  settleUntil(() => container.querySelector(selector) !== null, `${selector} to be drawn`, interact);
