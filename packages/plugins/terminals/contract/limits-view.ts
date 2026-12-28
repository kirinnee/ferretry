import { z } from 'zod';

/**
 * WHAT THE FERRET LIMITS PANEL READS of `GET /v1/cgroups/config`: the daemon's own plain-words answer, nothing it would have to
 * compute. The daemon owns the whole view (`daemon/lib/protocol/limits.ts`; a half never imports its own daemon files, so the browser
 * never bundles its arithmetic); a reader is promised only these fields, so a field the daemon adds later cannot make the page
 * refuse the answer, and a field it stops sending fails the parse here rather than drawing a guess. The rest of the view passes
 * as the daemon wrote it.
 */
export const LimitsPanelViewSchema = z.looseObject({
  switchedOn: z.boolean(),
  enforcement: z.enum(['cgroups', 'priority', 'none']),
  file: z.string().min(1),
  lines: z.array(z.string().min(1)),
  warnings: z.array(z.string()),
  /** Limits are on and this computer cannot keep them: why, and what to do. Absent when all is well (and from an older daemon). */
  noMemoryLimit: z
    .object({
      because: z.string().min(1),
      say: z.string().min(1),
      command: z.string().min(1).optional(),
      also: z.string().min(1).optional(),
      order: z.string().min(1).optional(),
    })
    .optional(),
});
export type LimitsPanelView = z.infer<typeof LimitsPanelViewSchema>;
