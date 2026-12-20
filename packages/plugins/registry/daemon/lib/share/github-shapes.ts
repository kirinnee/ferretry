import { RegistrySkillFileSchema } from '../../../contract/wire/shared-registry.ts';
import { z } from 'zod';
import { GitHubCommitSchema, GitHubFolderPathSchema, GitHubRepositorySchema } from '../../../contract/github.ts';
import type { GitHubEntry } from '../../../contract/github.ts';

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
export const TreeResponseSchema = z.looseObject({
  truncated: z.literal(false),
  tree: z
    .array(
      z.looseObject({
        path: RegistrySkillFileSchema.shape.path,
        mode: z.enum(['100644', '100755', '040000', '120000', '160000']),
        type: z.enum(['blob', 'tree', 'commit']),
        size: z.number().int().nonnegative().optional(),
      }),
    )
    .max(GITHUB_LIMITS.entries),
});
export type GitHubTree = z.infer<typeof TreeResponseSchema>['tree'];
export const MarketplaceSchema = z.looseObject({
  plugins: z
    .array(
      z.looseObject({
        name: z.string().min(1).max(256),
        source: z.unknown(),
      }),
    )
    .max(200),
});
const ExternalSourceSchema = z.looseObject({
  source: z.literal('github'),
  repo: GitHubRepositorySchema,
  sha: GitHubCommitSchema,
  path: GitHubFolderPathSchema.optional(),
});

export function publicSource(repository: string, commit: string, path: string) {
  return {
    type: 'public' as const,
    url: `https://github.com/${repository}/tree/${commit}${path === '' ? '' : `/${path.split('/').map(encodeURIComponent).join('/')}`}`,
    namespace: repository,
    revision: commit,
    signedByPerson: false as const,
  };
}
export function marketplaceEntry(name: string, source: unknown, repository: string, commit: string): GitHubEntry {
  let path: string;
  if (typeof source === 'string') {
    if (!source.startsWith('./'))
      throw new GitHubIntakeError(
        'github_source_unsupported',
        'Only a relative folder or a GitHub source with a full commit hash can be read.',
      );
    path = GitHubFolderPathSchema.parse(source.slice(2));
  } else {
    const external = ExternalSourceSchema.safeParse(source);
    if (!external.success)
      throw new GitHubIntakeError(
        'github_source_unpinned',
        'This source needs a full GitHub commit hash; branch and tag names are not pins.',
      );
    repository = external.data.repo;
    commit = external.data.sha;
    path = external.data.path ?? '';
  }
  return { name, kind: 'claude-plugin', repository, commit, path, source: publicSource(repository, commit, path) };
}

export function regularFiles(tree: GitHubTree, folder: string): GitHubTree {
  const prefix = folder === '' ? '' : `${folder}/`;
  const selected = tree.filter(entry => entry.path.startsWith(prefix));
  if (selected.some(entry => entry.mode === '120000' || entry.mode === '160000' || entry.type === 'commit'))
    throw new GitHubIntakeError('github_links_refused', 'Links and submodules are not carried. Nothing was written.');
  const files = selected.filter(entry => entry.type === 'blob' && ['100644', '100755'].includes(entry.mode));
  if (
    files.length === 0 ||
    files.length > GITHUB_LIMITS.files ||
    files.some(file => file.size === undefined || file.size > GITHUB_LIMITS.fileBytes) ||
    files.reduce((sum, file) => sum + (file.size ?? 0), 0) > GITHUB_LIMITS.folderBytes
  )
    throw new GitHubIntakeError(
      'github_folder_limit',
      'This folder is empty, too large, or has too many files. Nothing was written.',
    );
  return files;
}
