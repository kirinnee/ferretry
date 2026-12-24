/** A plan that says it repeats (`## Repeats`) is the lasting task of a loop: the loop's runs are the work, never the task itself. */
import { specSectionCount } from './spec.ts';

/** Whether a spec has a `## Repeats` heading at all, readable or not. */
export const saysRepeats = (markdown: string): boolean => specSectionCount(markdown, 'Repeats') > 0;
