/**
 * Format 1 to 2 of `commands/<worker>.jsonl`, one line at a time. Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ line: z.enum(['sent', 'over']) });

/** Format 2 only adds a line for a live terminal, so a line of format 1 is one already: it is checked and handed on. */
export const sameLine = (old: unknown): unknown => FormatOne.parse(old);
