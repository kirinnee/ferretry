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
    /** Set for a push (`git-receive-pack`): when ssh then exits 0 the helper says so (`ssh/pushed`) so the PR strip looks now. */
    pushed: z.literal(true).optional(),
  }),
  z.strictObject({ refused: z.string().min(1).max(1000) }),
]);
export type GitSshAnswer = z.infer<typeof GitSshAnswerSchema>;

/** `POST /v1/git-accounts/ssh/pushed`: nothing to say back; the poke is best effort. */
export const GitSshPushedAnswerSchema = z.strictObject({ poked: z.boolean() });
export type GitSshPushedAnswer = z.infer<typeof GitSshPushedAnswerSchema>;
