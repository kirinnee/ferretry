import { z } from 'zod';
import type { RecordSource } from './unified.ts';

/** Existing shortened-body provenance, or the short opened-file identity of a complete user input. */
export const RecordSourceSchema = z.object({
  via: z.enum(['transcript', 'pane', 'protocol']),
  file: z.string().max(4096).optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().nonnegative().optional(),
  identity: z
    .string()
    .regex(/^[a-f0-9]{16}$/u)
    .optional(),
}) satisfies z.ZodType<RecordSource>;
