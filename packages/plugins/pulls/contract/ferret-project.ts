/**
 * How a ferret's own project stands on GitHub: the answer behind `fy project status`, and what `fy pr status` says on the default
 * branch. Out of what the watch holds already (`repoFacts`, the words every screen uses), so it asks GitHub nothing.
 *
 * A ferret asks about ITS project only. No title, no commit line, no author: a stranger's words have no place here. No token.
 */
import { z } from 'zod';
import { FERRET_PULL_WHYS } from './ferret-pull.ts';
import {
  FerretFolderSchema,
  type FerretRepoStatus,
  FerretRepoStatusSchema,
  MAX_FAILING_NAMED,
} from './ferret-repo-status.ts';
import { CI_NOT_READ, NO_COMMITS_WORD, repoFacts } from './repo-facts.ts';
import { MAX_WATCHED_REPOS, type WatchedRepo, type WatchProjectView } from './watch.ts';
import { RepoRefSchema } from './wire.ts';

/** Scan rows and attached repositories: every one a project's watch can hold. */
const MAX_REPOS = MAX_WATCHED_REPOS;

export const FerretProjectSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('project'),
    project: z.uuid(),
    name: z.string().min(1),
    /** Ferretry looks at its repositories by itself. Off, what is here is from the last look. */
    watch: z.boolean(),
    repos: z.array(FerretRepoStatusSchema).max(MAX_REPOS),
    /** Folders of repositories with no GitHub address. */
    elsewhere: z.array(FerretFolderSchema).max(MAX_REPOS),
  }),
  z.strictObject({
    outcome: z.literal('unavailable'),
    why: z.enum(FERRET_PULL_WHYS),
    message: z.string().min(1).max(300),
  }),
]);
export type FerretProject = z.infer<typeof FerretProjectSchema>;

/** `GET /v1/pulls/for-ferret/:ferret/project`. */
export const FERRET_PROJECT_ROUTE = 'GET /v1/pulls/for-ferret/:ferret/project';

const GITHUB_REMOTE = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/iu;
const keyOf = (repo: { readonly owner: string; readonly name: string }): string =>
  `${repo.owner}/${repo.name}`.toLowerCase();

export function ferretRepoStatus(watched: WatchedRepo, folder?: string): FerretRepoStatus {
  const facts = repoFacts(watched);
  const failing = watched.pulls.filter(pull => pull.ci === 'failing').map(pull => pull.number);
  return {
    repo: watched.repo,
    ...(folder === undefined ? {} : { folder }),
    ...(facts.branch === undefined ? {} : { branch: facts.branch }),
    // The commit the word is about: with "CI fails, 1 commit ago" the newest one is not the red one.
    ...(facts.ci.sha === undefined ? {} : { sha: facts.ci.sha }),
    ci: facts.ci.code,
    word: facts.mainState === 'empty' ? NO_COMMITS_WORD : facts.ci.word,
    pulls: {
      open: facts.openPulls,
      ...(facts.openPullsMore ? { more: true } : {}),
      failing: facts.failingPulls,
      numbers: failing.slice(0, MAX_FAILING_NAMED),
    },
    ...(watched.main === undefined ? {} : { lookedAt: watched.main.lookedAt }),
    ...(facts.unread === undefined ? {} : { notReadSince: facts.unread.since }),
  };
}

/** What this reads of a project's record: a contract names no other plugin's. */
interface ProjectRepositories {
  readonly id: string;
  readonly name: string;
  readonly repos?: readonly { readonly path: string; readonly remote?: string | undefined }[] | undefined;
  readonly extraRepos?: readonly { readonly path: string; readonly remote?: string | undefined }[] | undefined;
}

/** Every repository of the project in the order its folder lists them, each with what the watch holds; one never looked at says so. */
export function ferretProjectStatus(
  project: ProjectRepositories,
  view: Pick<WatchProjectView, 'watch' | 'repos' | 'needsAccount'> | undefined,
): Extract<FerretProject, { outcome: 'project' }> {
  const watched = new Map((view?.repos ?? []).map(repo => [keyOf(repo.repo), repo]));
  const unread = new Set((view?.needsAccount ?? []).map(keyOf));
  const repos = new Map<string, FerretRepoStatus>();
  const elsewhere: string[] = [];
  for (const row of [...(project.repos ?? []), ...(project.extraRepos ?? [])]) {
    const match = GITHUB_REMOTE.exec(row.remote ?? '');
    const repo = RepoRefSchema.safeParse({ provider: 'github', owner: match?.[1], name: match?.[2] });
    if (!repo.success) {
      elsewhere.push(row.path);
      continue;
    }
    const key = keyOf(repo.data);
    if (repos.has(key)) continue;
    const known = watched.get(key);
    repos.set(
      key,
      known === undefined
        ? {
            repo: repo.data,
            folder: row.path,
            ci: 'not-read',
            word: CI_NOT_READ,
            ...(unread.has(key) ? { needsAccount: true } : {}),
          }
        : ferretRepoStatus(known, row.path),
    );
  }
  return {
    outcome: 'project',
    project: project.id,
    name: project.name,
    watch: view?.watch ?? false,
    repos: [...repos.values()],
    elsewhere,
  };
}
