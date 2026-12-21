import { z } from 'zod';

/** No ferret or folder in the request: the daemon reads its caller's credential and work-folder record. */
export const TrashPathsRequestSchema = z.strictObject({ paths: z.array(z.string().min(1).max(4096)).min(1).max(100) });
export const TrashPathsAnswerSchema = z.strictObject({
  moved: z.array(z.strictObject({ path: z.string(), trash: z.string() })),
  refused: z.array(z.strictObject({ path: z.string(), reason: z.string() })),
  uncertain: z.array(z.strictObject({ path: z.string(), trash: z.string(), reason: z.string() })).optional(),
});
export type TrashPathsAnswer = z.infer<typeof TrashPathsAnswerSchema>;
