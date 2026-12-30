/**
 * WHAT HAPPENED TO A TASK THAT ITS LEAD HAS NOT HEARD YET (`state/board/lead-news.json`). An event moves no card: it is one line for the lead, laid beside
 * the next message that goes to it anyway (docs/board.md "Only a lead moves a task").
 */
import { z } from 'zod';
import { CardIdSchema } from '../refs.ts';
import { CardStageSchema } from './phases.ts';

/** The longest line. */
export const MAX_NEWS_LINE = 1_500;

export const NewsLineSchema = z.strictObject({
  task: CardIdSchema,
  /** What happened: the same thing about a task is one line. */
  key: z.string().min(1).max(80),
  line: z.string().min(1).max(MAX_NEWS_LINE),
  /** Where the task stood: once it moved, the line is no news any more. */
  stage: CardStageSchema,
  /** It is news only while nobody is on the task. */
  unheld: z.literal(true).optional(),
});
export type NewsLine = z.infer<typeof NewsLineSchema>;

export const LeadNewsFileSchema = z.strictObject({ format: z.literal(1), lines: z.array(NewsLineSchema) });
export type LeadNewsFile = z.infer<typeof LeadNewsFileSchema>;
