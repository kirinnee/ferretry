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
     * Set for a push: the full ref names (`refs/heads/main`) it may not change by itself. The helper reads the pushed refs
     * before ssh sends them and, for one named here, asks `ssh/ask` (owner Q4, D18: a direct push to the default branch is
     * a merge with no pull request, so the owner is asked about it).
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
     * Set for a push while the daemon could not read which branch is the default: the
     * push may only CREATE branches (a new branch cannot be the current default). The helper reads the pushed refs, as for
     * `protect`, and prints this sentence and ends the push if any command changes or deletes an existing ref.
     */
    createOnly: z.string().min(1).max(1000).optional(),
  }),
  z.strictObject({ refused: z.string().min(1).max(1400) }),
]);
export type GitSshAnswer = z.infer<typeof GitSshAnswerSchema>;

/** `POST /v1/git-accounts/ssh/pushed`: nothing to say back; the poke is best effort. */
export const GitSshPushedAnswerSchema = z.strictObject({ poked: z.boolean() });
export type GitSshPushedAnswer = z.infer<typeof GitSshPushedAnswerSchema>;

const PushRefSchema = z
  .string()
  .max(300)
  .regex(/^refs\/heads\/[^\0\s]+$/u);
const PushOidSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);

/** `POST /v1/git-accounts/ssh/ask`: the push the helper is holding would move `ref` from `from` to `to` (all zeros: none). */
export const GitSshAskRequestSchema = z.strictObject({
  ...GitSshRequestSchema.shape,
  ref: PushRefSchema,
  from: PushOidSchema,
  to: PushOidSchema,
});
export type GitSshAskRequest = z.infer<typeof GitSshAskRequestSchema>;

/**
 * `POST /v1/git-accounts/ssh/let`: a person lets one refused push (or other Git command over ssh) of one ferret through, once. `change`: the
 * refusal was about this change of a protected branch, and the yes is for no other.
 */
export const GitSshLetRequestSchema = z.strictObject({
  ferret: z.string().min(1).max(160),
  ...GitSshRequestSchema.shape,
  change: GitSshAskRequestSchema.omit({ argv: true }).optional(),
});
export type GitSshLetRequest = z.infer<typeof GitSshLetRequestSchema>;
export const GitSshLetAnswerSchema = z.strictObject({ told: z.string().min(1).max(300) });

export const GitSshAskAnswerSchema = z.union([
  z.strictObject({ allowed: z.literal(true) }),
  z.strictObject({ refused: z.string().min(1).max(2000) }),
]);
export type GitSshAskAnswer = z.infer<typeof GitSshAskAnswerSchema>;
