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
    /**
     * Set for a push by a ferret that holds no merge grant: the full ref names (`refs/heads/main`) the push may not change.
     * The helper reads the pushed refs before ssh sends them and refuses the push if one is named (owner Q4: a helper
     * never merges, and a lead only with the owner's grant, so the default branch is not pushed to directly).
     */
    protect: z
      .array(
        z
          .string()
          .max(300)
          .regex(/^refs\/heads\/[^\0\s]+$/u),
      )
      .min(1)
      .max(8)
      .optional(),
    /**
     * Set for a push by a ferret that holds no merge grant while the daemon could not read which branch is the default: the
     * push may only CREATE branches (a new branch cannot be the current default). The helper reads the pushed refs, as for
     * `protect`, and prints this sentence and ends the push if any command changes or deletes an existing ref.
     */
    createOnly: z.string().min(1).max(1000).optional(),
  }),
  z.strictObject({ refused: z.string().min(1).max(1000) }),
]);
export type GitSshAnswer = z.infer<typeof GitSshAnswerSchema>;

/** `POST /v1/git-accounts/ssh/pushed`: nothing to say back; the poke is best effort. */
export const GitSshPushedAnswerSchema = z.strictObject({ poked: z.boolean() });
export type GitSshPushedAnswer = z.infer<typeof GitSshPushedAnswerSchema>;
