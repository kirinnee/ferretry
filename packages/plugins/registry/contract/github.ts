/** Anonymous GitHub intake. Mutable names are resolved once; every subsequent read names the full commit. */
import { z } from 'zod';
import { RegistrySkillFileSchema } from './wire/shared-registry.ts';
import { RegistrySourceSchema } from './items/package.ts';
import { RegistryReviewEntrySchema, RegistryInstallWarningSchema } from './wire/shared-registry-review.ts';

export const GITHUB_LIST_MAX_ITEMS = 1000;
export const GITHUB_HOSTS = ['api.github.com', 'raw.githubusercontent.com'] as const;

export const GitHubRepositorySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/u)
  .refine(value => !['.', '..'].includes(value.split('/')[1] ?? ''));
export const GitHubCommitSchema = z.string().regex(/^[0-9a-f]{40}$/u, 'a full 40-character commit hash is required');
export const GitHubFolderPathSchema = z.union([z.literal(''), RegistrySkillFileSchema.shape.path]);
export const GitHubResolveRequestSchema = z.strictObject({
  repository: GitHubRepositorySchema,
  ref: z
    .string()
    .min(1)
    .max(256)
    .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value))
    .optional(),
});
export const GitHubPinSchema = z.strictObject({
  repository: GitHubRepositorySchema,
  commit: GitHubCommitSchema,
  committedAt: z.iso.datetime({ offset: true }),
  signedByPerson: z.literal(false),
});
export const GitHubListRequestSchema = z.strictObject({
  repository: GitHubRepositorySchema,
  commit: GitHubCommitSchema,
  kind: z.enum(['skills', 'claude-marketplace']),
});
export type GitHubListRequest = z.infer<typeof GitHubListRequestSchema>;
const GitHubEntrySchema = z.strictObject({
  name: z.string().min(1).max(256),
  kind: z.enum(['skill', 'claude-plugin']),
  repository: GitHubRepositorySchema,
  commit: GitHubCommitSchema,
  path: GitHubFolderPathSchema,
  skills: z.array(GitHubFolderPathSchema).max(200).optional(),
  source: RegistrySourceSchema.options[1],
});
export type GitHubEntry = z.infer<typeof GitHubEntrySchema>;
export const GitHubListSchema = z.strictObject({
  repository: GitHubRepositorySchema,
  commit: GitHubCommitSchema,
  signedByPerson: z.literal(false),
  entries: z.array(GitHubEntrySchema).max(GITHUB_LIST_MAX_ITEMS),
  unavailable: z
    .array(z.strictObject({ name: z.string().min(1).max(256), reason: z.string().min(1).max(500) }))
    .max(GITHUB_LIST_MAX_ITEMS),
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
  note: z.string().max(500).optional(),
});
export const GitHubReadRequestSchema = GitHubEntrySchema.omit({ source: true, name: true });
export type GitHubReadRequest = z.infer<typeof GitHubReadRequestSchema>;
export const GitHubFolderSchema = z.strictObject({
  source: RegistrySourceSchema.options[1],
  kind: z.enum(['skill', 'claude-plugin']),
  files: z.array(RegistrySkillFileSchema).min(1).max(200),
  review: z.array(RegistryReviewEntrySchema),
  warnings: z.array(RegistryInstallWarningSchema),
});
