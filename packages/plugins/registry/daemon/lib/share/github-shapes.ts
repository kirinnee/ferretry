import { z } from 'zod';
import { GitHubCommitSchema, GITHUB_LIST_MAX_ITEMS } from '../../../contract/github.ts';
export const GITHUB_LIMITS = {
  metadataBytes: 2 * 1024 * 1024,
  totalBytes: 8 * 1024 * 1024,
  fileBytes: 256 * 1024,
  folderBytes: 2 * 1024 * 1024,
  files: 200,
  entries: 4096,
  timeoutMs: 60_000,
} as const;
export class GitHubIntakeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 422,
    readonly retryAt?: string,
  ) {
    super(message);
  }
}
export const CommitResponseSchema = z.looseObject({
  sha: GitHubCommitSchema,
  commit: z.looseObject({ committer: z.looseObject({ date: z.iso.datetime({ offset: true }) }) }),
});
/** Path/type rules belong to the folder that holds an entry, not to the entire repository. */
export const TreeResponseSchema = z.looseObject({
  truncated: z.boolean(),
  tree: z.array(
    z.looseObject({
      path: z.string(),
      mode: z.string(),
      type: z.string(),
      size: z.number().int().nonnegative().optional(),
    }),
  ),
});
export type GitHubTree = z.infer<typeof TreeResponseSchema>['tree'];
export const MarketplaceSchema = z.looseObject({ plugins: z.array(z.unknown()) }).transform(value => ({
  plugins: value.plugins.slice(0, GITHUB_LIST_MAX_ITEMS),
  total: value.plugins.length,
}));
export type Marketplace = z.infer<typeof MarketplaceSchema>;
