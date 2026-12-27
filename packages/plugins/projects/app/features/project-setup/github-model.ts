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

/** The one line that says what a saved account means. True once the project is linked: Ferretry makes it its own key then. */
export const pushLine = (login: string): string => `Ferrets here push as @${login}.`;

/** Honest about what skipping means: a project with no account is not checked (the push check only runs for a project with an account). */
export const SKIP_LINE = 'Until you set this up, ferrets here push with your own SSH setup, unchecked.';
/** Said beside a saved pick: the push check is on. */
export const CHECK_LINE = "Ferretry checks this project's pushes and GitHub writes against its repos.";
export const NO_GITHUB_LINE = 'No GitHub repos here yet. The account you pick is used when one comes.';
/** Said BEFORE the press: linking an account makes a key at GitHub, with or without a repo here; skipping makes none. */
export const keyNoticeLine = (login: string): string =>
  `Pressing Use this account makes a key for this project on @${login} at GitHub. Skipping makes none.`;
export const NO_ACCOUNT_LINE = 'No GitHub account is connected yet. Connect one to pick it.';
/** For a person with no GitHub account at all: GitHub itself makes it; Ferretry never does. */
export const GITHUB_SIGNUP_URL = 'https://github.com/signup';
