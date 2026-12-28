/** What the manifest fragments of Loops share: the capabilities, the audit lines and the words every route repeats. Not a fragment: the generator lists only `actions/*.actions.ts`. */
import { audit, cap } from '@ferretry/core-gate/contract';

export const use = cap('fleet', 'use');
export const configure = cap('fleet', 'configure');
export const configured = audit('fleet.configured');
export const watched = audit('fleet.configured:watch');

export const READ = { skip: 'a read of a watch' } as const;
export const TEXT = {
  none: 'what the ferrets and the owner wrote of a watch; no pane, page or vault text',
} as const;
export const STORED = 'a retry with the same request id answers the stored result (loops.sqlite `requests`)';
