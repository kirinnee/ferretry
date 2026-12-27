/**
 * The repositories a project's folder holds, as its own record names them, for a screen that must show them with NO GitHub read
 * behind them (no account linked, or not read yet): what is local stands there anyway, GitHub is an extra. Pure.
 */
export interface LocalRepo {
  /** What a watched repository is matched by: `owner/name` lower-cased, or `path:<relative path>` for a folder with no GitHub address. */
  readonly key: string;
  readonly label: string;
  /** The folder, relative to the project's. */
  readonly path: string;
}

const GITHUB_REMOTE = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/u;

export const localRepoOf = (
  entry: { readonly path: string; readonly remote?: string | undefined },
  folder: string,
): LocalRepo => {
  const match = entry.remote === undefined ? null : GITHUB_REMOTE.exec(entry.remote);
  const address = match === null ? undefined : `${match[1] as string}/${match[2] as string}`;
  const last = entry.path === '.' ? folder : (entry.path.split('/').at(-1) ?? entry.path);
  return {
    key: address === undefined ? `path:${entry.path}` : address.toLowerCase(),
    label: address ?? last,
    path: entry.path,
  };
};

/** Why a project with local repositories shows no CI or pull request for them, in plain words. */
export const LOCAL_ONLY_WORDS = {
  noAccount: 'No GitHub account is linked, so CI and pull requests are not shown.',
  stopped: 'You stopped watching this project, so CI and pull requests are not shown.',
  notRead: 'Not read from GitHub yet. CI and pull requests follow.',
} as const;
export const LINK_ACCOUNT_WORDS = 'Link an account';

/** The local repositories no watched repository stands for. */
export const unwatched = (local: readonly LocalRepo[], watchedKeys: ReadonlySet<string>): readonly LocalRepo[] =>
  local.filter(repo => !watchedKeys.has(repo.key));
