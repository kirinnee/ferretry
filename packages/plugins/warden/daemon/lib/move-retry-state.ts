import { z } from 'zod';

export const MoveRetrySchema = z.object({ key: z.string(), after: z.number() });
export const LaunchReadHoldSchema = z.object({
  key: z.string(),
  looks: z.number(),
  since: z.number(),
  told: z.boolean(),
});
