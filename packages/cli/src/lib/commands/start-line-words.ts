import { z } from 'zod';

/** The ferret list the start-line line of `fy daemon status` counts from: only the fields it reads. */
export const StartLineRowsSchema = z.array(
  z.object({
    state: z.string(),
    waiting: z.object({ since: z.string(), condition: z.string().optional() }).optional(),
  }),
);

/**
 * The words of the `start line` of `fy daemon status`: how many ferrets wait for the machine to have room (still `starting`, with the
 * line's words) and what the first of them waits for. Nothing when none wait. Pure: the list is the daemon's, and no clock is read.
 */
export function startLineWords(rows: z.infer<typeof StartLineRowsSchema>): readonly string[] {
  const waiting = rows
    .filter(row => row.state === 'starting' && row.waiting?.condition !== undefined)
    .sort((a, b) => (a.waiting?.since ?? '').localeCompare(b.waiting?.since ?? ''));
  const first = waiting[0]?.waiting?.condition;
  if (first === undefined) return [];
  return [
    `start line ${String(waiting.length)} waiting for the machine to have room (the first: ${first.split(/[:,]/u)[0] ?? first})`,
  ];
}
