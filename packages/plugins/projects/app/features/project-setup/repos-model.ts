/** THE PURE HALF OF THE REPOS STEP: what a scan found, as rows and the sentences around them. */
import { MAX_PROJECT_REPOS, type ProjectRef, type ProjectRepo, type RepoTruncation } from '../../../contract/index.ts';

/** The folders the daemon's scan opens at most (`MAX_SCAN_FOLDERS`, daemon-side), named in the sentence for a cut walk. */
const SCAN_FOLDER_LIMIT = 4000;

/** What a running scan has counted so far. */
export interface ScanProgress {
  readonly foldersChecked: number;
  readonly reposFound: number;
}

export interface RepoRow {
  readonly key: string;
  /** `Owner/name` for a GitHub repo, else the host's path or the folder. */
  readonly address: string;
  readonly detail: string;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The live line while a scan walks. */
export const scanLine = ({ foldersChecked, reposFound }: ScanProgress): string =>
  `${plural(foldersChecked, 'folder')} checked · ${plural(reposFound, 'repo')} found`;

/** `https://github.com/AcmeHarbor/lantern.zinc` reads `AcmeHarbor/lantern.zinc`. */
const addressOf = (repo: ProjectRepo): string =>
  repo.remote === undefined ? repo.path : repo.remote.replace(/^[a-z]+:\/\/[^/]+\//i, '');

const hostingOf = (repo: ProjectRepo): string =>
  repo.provider === 'github' ? 'GitHub' : repo.remote === undefined ? 'local only' : 'not on GitHub';

/** One row per repo, never per checkout. */
export const repoRows = (repos: readonly ProjectRepo[]): readonly RepoRow[] =>
  repos.map(repo => ({
    key: repo.path,
    address: addressOf(repo),
    detail: [...((repo.checkouts ?? 1) > 1 ? [plural(repo.checkouts ?? 1, 'checkout')] : []), hostingOf(repo)].join(
      ' · ',
    ),
  }));

/** "4 repos, 9 checkouts." (the checkouts only when a repo has more than one). */
export const reposSummary = (repos: readonly ProjectRepo[]): string => {
  const checkouts = repos.reduce((sum, repo) => sum + (repo.checkouts ?? 1), 0);
  return `${plural(repos.length, 'repo')}${checkouts > repos.length ? `, ${plural(checkouts, 'checkout')}` : ''}.`;
};

/** Why the list may be short, in plain words; `undefined` when the scan saw everything. */
export const truncationNote = (by: RepoTruncation | undefined): string | undefined =>
  by === 'folders'
    ? `Stopped after ${SCAN_FOLDER_LIMIT.toLocaleString('en-US')} folders. Repos deeper in may be missing.`
    : by === 'time'
      ? 'Stopped early because the scan ran out of time. Repos in folders not reached may be missing.'
      : by === 'repos'
        ? `Showing the first ${MAX_PROJECT_REPOS.toLocaleString('en-US')} repos. There may be more.`
        : by === 'refused'
          ? 'Some folders could not be read, so repos in them may be missing.'
          : undefined;

/** An older project that sits inside this one: said, never acted on. */
export const containedNote = (project: ProjectRef): string =>
  `${project.name} is also its own project. It stays separate for now.`;
