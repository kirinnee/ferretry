import { forgetKeptWords } from '../features/compose/kept-words.ts';
import { forgetOpenThings } from '../features/project-side/open-things.ts';

/** What this device holds of one computer's pull requests when it is unpaired: what each ferret has open beside its chat and the unsent words. */
export function forgetPullsOf(daemon: string): void {
  forgetOpenThings(daemon);
  forgetKeptWords(daemon);
}
