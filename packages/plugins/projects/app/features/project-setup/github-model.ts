/**
 * THE PURE HALF OF THE GITHUB STEP: does the project have GitHub repos, which connected account is picked, and what the
 * press writes. The person picks the account BY HAND; nothing here reads an SSH nickname or proposes one. No I/O; the
 * section draws it.
 */
import type { ProjectRepo } from '../../../contract/index.ts';
import type { GitAccountRow } from '../create-project/accounts-api.ts';

/** Whether a scan found any GitHub repo: with none there is no account to pick. */
export const hasGithubRepos = (repos: readonly ProjectRepo[]): boolean =>
  repos.some(repo => repo.provider === 'github');

/** The account the project already uses (its first), when that account is still connected. */
const currentAccount = (
  linked: readonly string[] | undefined,
  accounts: readonly GitAccountRow[],
): GitAccountRow | undefined => accounts.find(account => account.id === linked?.[0]);

/** The account the person picked now, else the one the project already has. */
export const chosenAccount = (
  picked: string | null,
  linked: readonly string[] | undefined,
  accounts: readonly GitAccountRow[],
): GitAccountRow | undefined =>
  (picked === null ? undefined : accounts.find(account => account.id === picked)) ?? currentAccount(linked, accounts);

/**
 * What the press writes: the picked account first (the project's account), then any account a repo of this project
 * names for itself, so a per-repo choice never loses its link.
 */
export const accountsAfter = (picked: string, repos: readonly ProjectRepo[]): readonly string[] => [
  ...new Set([picked, ...repos.flatMap(repo => (repo.account === undefined ? [] : [repo.account]))]),
];

/** The pick is a change: the project has no account yet, or the person picked another one. */
export const isChange = (chosen: GitAccountRow | undefined, linked: readonly string[] | undefined): boolean =>
  chosen !== undefined && chosen.id !== linked?.[0];

/** The account the project holds now, as the daemon saved it: the one a save just wrote, else the project's first. */
export const savedAccount = (
  savedId: string | undefined,
  accounts: readonly GitAccountRow[],
): GitAccountRow | undefined => accounts.find(account => account.id === savedId);

/** The one line that says what a saved account means. Said only when the account has a Ferretry push key. */
export const pushLine = (login: string): string => `Ferrets here push as @${login}.`;

/** Said when the saved account has no push key yet: honest that the push still goes through the person's own SSH setup. */
export const noKeyLine = (login: string): string =>
  `Linked @${login}, but it has no push key yet. Until it has one, ferrets here push with your own SSH setup.`;

/** Honest about what skipping means today (the push check itself is not built yet). */
export const SKIP_LINE = 'Until you set this up, ferrets here push with your own SSH setup, unchecked.';
/** Said beside a pick: it is a note for now, and the check is coming. */
export const CHECK_LINE = 'The push check is coming. Until then this is a note, not a fence.';
export const NO_GITHUB_LINE = "No GitHub repos here. You can set this later in the project's settings.";
export const NO_ACCOUNT_LINE = 'No GitHub account is connected yet. Connect one to pick it.';
