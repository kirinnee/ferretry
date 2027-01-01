import { z } from 'zod';

/**
 * THE LINE OF ONE LIVE TERMINAL, between the pane here and this daemon. In the pane runs `fy remote terminal-line <file>` and no shell of this
 * computer. It shows the word that stands in the file, once, and from then on carries bytes both ways: a binary frame is what is typed or
 * printed, a text frame is one of these.
 */
const size = { cols: z.number().int().min(1).max(10_000), rows: z.number().int().min(1).max(10_000) };

/** From the pane. The first frame is a `hello`, and nothing else counts before it. */
export const LineFromPaneSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('hello'), word: z.string().regex(/^[a-f0-9]{64}$/u), ...size }),
  z.strictObject({ t: z.literal('size'), ...size }),
]);
export type LineFromPane = z.infer<typeof LineFromPaneSchema>;

/** To the pane: a line of ours in it, or the last one. */
export const LineToPaneSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('said'), line: z.string() }),
  z.strictObject({ t: z.literal('over'), line: z.string() }),
]);
export type LineToPane = z.infer<typeof LineToPaneSchema>;

/** How long a word counts, from when the pane was opened. */
export const WORD_LASTS_MS = 15_000;
