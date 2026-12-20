import { z } from 'zod';
import {
  GitHubCommitSchema,
  GitHubFolderPathSchema,
  GitHubRepositorySchema,
  type GitHubEntry,
} from '../../../contract/github.ts';
import { GitHubIntakeError } from './github-shapes.ts';

export const MarketplacePluginSchema = z.looseObject({
  name: z
    .string()
    .min(1)
    .max(256)
    .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value)),
  source: z.unknown(),
  skills: z.array(z.string()).max(200).optional(),
});
const ExternalSourceSchema = z.discriminatedUnion('source', [
  z.looseObject({
    source: z.literal('github'),
    repo: GitHubRepositorySchema,
    sha: GitHubCommitSchema,
    path: z.string().optional(),
  }),
  z.looseObject({
    source: z.literal('url'),
    url: z.string().max(2048),
    sha: GitHubCommitSchema,
    path: z.string().optional(),
  }),
  z.looseObject({
    source: z.literal('git-subdir'),
    url: z.string().max(2048),
    sha: GitHubCommitSchema,
    path: z.string(),
  }),
]);
const folderPath = (value: string) => GitHubFolderPathSchema.parse(value.startsWith('./') ? value.slice(2) : value);
export function historyFields(repository: string, confirmed = false) {
  return {
    repositoryHistory: confirmed ? ('confirmed' as const) : ('not-checked-yet' as const),
    historyNote: confirmed
      ? `This commit is confirmed in ${repository}'s own history.`
      : `This commit's membership in ${repository}'s own history is not checked yet.`,
  };
}
export function publicSource(repository: string, commit: string, path: string) {
  return {
    type: 'public' as const,
    url: `https://github.com/${repository}/tree/${commit}${path === '' ? '' : `/${path.split('/').map(encodeURIComponent).join('/')}`}`,
    namespace: repository,
    revision: commit,
    signedByPerson: false as const,
  };
}
function githubRepository(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new GitHubIntakeError('github_source_unsupported', 'The source is not a GitHub repository URL.');
  }
  const repository = GitHubRepositorySchema.safeParse(
    url.pathname
      .replace(/^\//u, '')
      .replace(/\.git\/?$/u, '')
      .replace(/\/$/u, ''),
  );
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    !repository.success
  )
    throw new GitHubIntakeError(
      'github_source_unsupported',
      'Only https://github.com/owner/repo(.git) sources are supported.',
    );
  return repository.data;
}
export function marketplaceEntry(
  name: string,
  source: unknown,
  repository: string,
  commit: string,
  skills?: readonly string[],
): GitHubEntry {
  let path: string;
  if (typeof source === 'string') {
    if (!source.startsWith('./'))
      throw new GitHubIntakeError(
        'github_source_unsupported',
        'Only a relative folder or a GitHub source with a full commit hash can be read.',
      );
    path = folderPath(source);
  } else {
    if (source !== null && typeof source === 'object' && 'source' in source && source.source === 'command')
      throw new GitHubIntakeError('github_source_unsupported', 'Command sources are not supported and are never run.');
    const external = ExternalSourceSchema.safeParse(source);
    if (!external.success)
      throw new GitHubIntakeError(
        'github_source_unpinned',
        'This source needs a full GitHub commit hash; branch and tag names are not pins.',
      );
    repository = external.data.source === 'github' ? external.data.repo : githubRepository(external.data.url);
    commit = external.data.sha;
    path = folderPath(external.data.path ?? '');
  }
  return {
    name,
    kind: 'claude-plugin',
    repository,
    commit,
    path,
    ...(skills === undefined ? {} : { skills: skills.map(folderPath) }),
    source: publicSource(repository, commit, path),
    ...historyFields(repository),
  };
}
