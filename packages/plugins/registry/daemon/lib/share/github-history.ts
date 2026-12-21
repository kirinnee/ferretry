/** GitHub can serve a fork object through its parent's URL. A hash alone never establishes the named repository. */
import { z } from 'zod';
import { GitHubCommitSchema, GitHubNamedRefSchema, GitHubPinSchema } from '../../../contract/github.ts';
import { CommitResponseSchema, GitHubIntakeError } from './github-shapes.ts';
export type GitHubJsonReader = <T>(schema: z.ZodType<T>, path: string) => Promise<T>;
const RepositorySchema = z.looseObject({ default_branch: z.string().min(1).max(256) });
const ObjectSchema = z.looseObject({ type: z.enum(['commit', 'tag']), sha: GitHubCommitSchema });
const ReferenceSchema = z.looseObject({ ref: z.string(), object: ObjectSchema });
const TagSchema = z.looseObject({ sha: GitHubCommitSchema, object: ObjectSchema });
const CompareSchema = z.looseObject({ status: z.enum(['ahead', 'behind', 'identical', 'diverged']) });
const TagsSchema = z.array(z.looseObject({ commit: z.looseObject({ sha: GitHubCommitSchema }) })).max(100);
const refPath = (ref: string) => `git/ref/${ref.slice('refs/'.length).split('/').map(encodeURIComponent).join('/')}`;

async function optionalReference(read: GitHubJsonReader, ref: string) {
  try {
    return await read(ReferenceSchema, refPath(ref));
  } catch (error) {
    if (error instanceof GitHubIntakeError && error.code === 'github_not_found') return undefined;
    throw error;
  }
}
export async function resolveGitHub(repository: string, input: string | undefined, read: GitHubJsonReader) {
  if (input !== undefined) GitHubNamedRefSchema.parse(input);
  const ref = input === undefined ? `refs/heads/${(await read(RepositorySchema, '')).default_branch}` : input;
  GitHubNamedRefSchema.parse(ref);
  const qualified = ref.startsWith('refs/');
  const branch = qualified ? ref : `refs/heads/${ref}`;
  let value = await optionalReference(read, branch);
  let expected = branch;
  if (value === undefined && !qualified && input !== undefined) {
    expected = `refs/tags/${ref}`;
    value = await optionalReference(read, expected);
  }
  if (value === undefined)
    throw new GitHubIntakeError('github_ref_unknown', 'This repository has no branch or tag with that name.', 404);
  if (value.ref !== expected || (expected.startsWith('refs/heads/') && value.object.type !== 'commit'))
    throw new GitHubIntakeError('github_ref_mismatch', 'GitHub returned a different branch or tag than requested.');
  let object = value.object;
  for (let depth = 0; object.type === 'tag'; depth += 1) {
    if (depth >= 3) throw new GitHubIntakeError('github_tag_limit', 'This tag is nested too deeply to resolve.');
    const tag = await read(TagSchema, `git/tags/${object.sha}`);
    if (tag.sha !== object.sha)
      throw new GitHubIntakeError('github_ref_mismatch', 'The annotated tag does not match its pinned object.');
    object = tag.object;
  }
  const commit = await read(CommitResponseSchema, `commits/${object.sha}`);
  if (commit.sha !== object.sha)
    throw new GitHubIntakeError('github_ref_mismatch', 'The commit does not match the selected branch or tag.');
  return GitHubPinSchema.parse({
    repository,
    commit: commit.sha,
    committedAt: commit.commit.committer.date,
    ref: expected,
    repositoryHistory: 'confirmed',
    signedByPerson: false,
  });
}

/** Called only when one item is opened. Listing 1,000 items never spends 1,000 membership checks. */
export async function confirmGitHubHistory(repository: string, commit: string, read: GitHubJsonReader): Promise<void> {
  const { default_branch: branch } = await read(RepositorySchema, '');
  try {
    const comparison = await read(CompareSchema, `compare/${encodeURIComponent(branch)}...${commit}`);
    if (comparison.status === 'behind' || comparison.status === 'identical') return;
  } catch (error) {
    if (!(error instanceof GitHubIntakeError && error.code === 'github_not_found')) throw error;
  }
  // GitHub's tags endpoint peels annotated tags to their commit. At most 1,000 tag targets are examined.
  for (let page = 1; page <= 10; page += 1) {
    const tags = await read(TagsSchema, `tags?per_page=100&page=${page}`);
    if (tags.some(tag => tag.commit.sha === commit)) return;
    if (tags.length < 100) break;
  }
  throw new GitHubIntakeError(
    'github_commit_unconfirmed',
    `This commit is not part of ${repository}'s own history (not confirmed).`,
  );
}
