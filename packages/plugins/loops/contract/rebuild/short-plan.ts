/**
 * THE SHORT PLAN of a tiny task (`state/loops/plans/<task>.json`): three lines the lead gives when it starts the loop, kept by Loops
 * itself, never on the Board and never asked about. One small file per task and a new file of its own, so no key is added to a file that
 * exists (an older build refuses a key it does not know).
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The most letters of a short plan: three lines are far less, and the request and the file are held to the same number. */
export const SHORT_PLAN_LETTERS = 4000;
const SHORT_PLAN_BYTES = 64 * 1024;

export const ShortPlanSchema = z.strictObject({
  text: z.string().trim().min(1).max(SHORT_PLAN_LETTERS),
  /** Who gave it: `owner` or the ferret. */
  by: z.string().min(1).max(100),
  /** When it was given (ms). */
  at: z.number().int(),
});
export type ShortPlan = z.infer<typeof ShortPlanSchema>;

/** A damaged file stops only its own task's loop: the reader throws, and it is never read as "no plan". */
export const SHORT_PLANS = defineState({
  name: 'short-plans',
  path: 'plans/*.json',
  store: 'json',
  format: 1,
  maxBytes: SHORT_PLAN_BYTES,
  schema: ShortPlanSchema,
});

/** The lines of the text that still hold a place of the form (`<...>`) nobody filled in: each as it stands, once. */
export const unfilledLines = (text: string): readonly string[] => {
  const places = [...tinyPlanForm().matchAll(/<[^<>\n]+>/gu)].map(found => found[0]);
  const lines = text.split('\n').map(line => line.trim());
  return [...new Set(lines.filter(line => places.some(place => line.includes(place))))];
};

/** What a tiny task's lead writes into a file: the wish, what says it is done, and the one command that checks it. */
export const tinyPlanForm = (): string =>
  [
    '## Goal',
    '',
    '<what is wanted, in one line>',
    '',
    '## Done when',
    '',
    '- G1: <what is true when it is done>',
    '',
    '## Built check',
    '',
    '- run: <the one command that shows G1> (proves G1)',
    '',
  ].join('\n');
