import { z } from 'zod';

export const GitSshRequestSchema = z.strictObject({
  argv: z
    .array(
      z
        .string()
        .max(4096)
        .refine(value => !value.includes('\0')),
    )
    .min(2)
    .max(32),
});
export type GitSshRequest = z.infer<typeof GitSshRequestSchema>;

/** Paths and public SSH options only. The daemon never sends a key or a credential. */
export const GitSshAnswerSchema = z.union([
  z.strictObject({
    program: z
      .string()
      .max(4096)
      .refine(value => value.startsWith('/') && !value.includes('\0')),
    argv: z.array(z.string().max(8192)).min(2).max(64),
  }),
  z.strictObject({ refused: z.string().min(1).max(1000) }),
]);
export type GitSshAnswer = z.infer<typeof GitSshAnswerSchema>;
