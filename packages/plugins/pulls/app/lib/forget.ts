import { forgetKeptWords } from '../features/compose/kept-words.ts';
import { forgetOpenPulls } from '../features/project-side/open-pr.ts';

/** What this device holds of one computer's pull requests when it is unpaired: the open PR of each ferret and the unsent words. */
export function forgetPullsOf(daemon: string): void {
  forgetOpenPulls(daemon);
  forgetKeptWords(daemon);
}
