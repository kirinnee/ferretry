/**
 * THE PURE HALF OF "A FOLDER THAT IS THERE ALREADY": what each repository row says, which account is suggested, and what the one press does.
 * Rules, all from the daemon's answer and nothing else:
 *  - `accounts` ABSENT = not asked (never "none"); EMPTY = no account is connected (Connect); `accountsHidden` = this device may not see accounts.
 *  - "push" is GitHub's own word; a read-only account is suggested only when nobody can push; `unknown` is "cannot say", never "none".
 *  - A repository that is already in another project has no tick and the press does nothing with it ("already in <name>").
 *  - One account for the project: the first that may push to EVERY repository that counts; else the person picks, said openly.
 */
import type { FolderRepo, FolderReposAnswer } from '../../../contract/index.ts';

export type RowState =
  | { readonly kind: 'elsewhere'; readonly projectId: string; readonly projectName: string }
  | { readonly kind: 'not-github' }
  | { readonly kind: 'hidden'; readonly why: 'no-right' | 'step-up' }
  | { readonly kind: 'not-asked' }
  | { readonly kind: 'no-accounts' }
  | { readonly kind: 'push'; readonly accounts: readonly { readonly id: string; readonly login: string }[] }
  | { readonly kind: 'read-only'; readonly accounts: readonly { readonly id: string; readonly login: string }[] }
  | { readonly kind: 'none' }
  | { readonly kind: 'cannot-say'; readonly cause: string | undefined };

export const rowState = (repo: FolderRepo, hidden: FolderReposAnswer['accountsHidden']): RowState => {
  if (repo.project !== undefined)
    return { kind: 'elsewhere', projectId: repo.project.id, projectName: repo.project.name };
  if (repo.provider !== undefined && repo.provider !== 'github') return { kind: 'not-github' };
  if (repo.remote === undefined) return { kind: 'not-github' };
  if (hidden !== undefined) return { kind: 'hidden', why: hidden };
  if (repo.accounts === undefined) return { kind: 'not-asked' };
  if (repo.accounts.length === 0) return { kind: 'no-accounts' };
  const pick = (word: 'push' | 'read') =>
    repo.accounts?.filter(account => account.reach === word).map(({ id, login }) => ({ id, login })) ?? [];
  const push = pick('push');
  if (push.length > 0) return { kind: 'push', accounts: push };
  const read = pick('read');
  if (read.length > 0) return { kind: 'read-only', accounts: read };
  if (repo.accounts.every(account => account.reach === 'none')) return { kind: 'none' };
  return { kind: 'cannot-say', cause: repo.accounts.find(account => account.cause !== undefined)?.cause };
};

export type AccountPlan =
  | { readonly kind: 'none-needed' }
  | { readonly kind: 'one'; readonly id: string; readonly login: string }
  /** Several repositories, no single account may push to all: the person picks (said openly). */
  | { readonly kind: 'pick'; readonly options: readonly { readonly id: string; readonly login: string }[] }
  | { readonly kind: 'connect' }
  /** Every repository answered "cannot say" (no net, a limit, signed out): NOT "no account can reach it". Try again, or pick from all, or go on without. */
  | { readonly kind: 'cannot-say-now'; readonly options: readonly { readonly id: string; readonly login: string }[] };

/** Which account the project is suggested to be linked with. Repositories "elsewhere" and "not on GitHub" do not count. */
export const planAccount = (answer: FolderReposAnswer): AccountPlan => {
  const states = answer.repos.map(repo => rowState(repo, answer.accountsHidden));
  const counted = states.filter(state => state.kind !== 'elsewhere' && state.kind !== 'not-github');
  if (counted.length === 0) return { kind: 'none-needed' };
  if (counted.some(state => state.kind === 'hidden' || state.kind === 'not-asked')) return { kind: 'none-needed' };
  if (counted.every(state => state.kind === 'no-accounts' || state.kind === 'none')) return { kind: 'connect' };
  const first = counted.find(state => state.kind === 'push');
  const candidates = first?.kind === 'push' ? first.accounts : [];
  const everyPush = candidates.find(account =>
    counted.every(state => state.kind === 'push' && state.accounts.some(each => each.id === account.id)),
  );
  if (everyPush !== undefined) return { kind: 'one', ...everyPush };
  const any = new Map<string, { id: string; login: string }>();
  for (const state of counted)
    if (state.kind === 'push' || state.kind === 'read-only') for (const a of state.accounts) any.set(a.id, a);
  if (
    any.size === 0 &&
    counted.every(state => state.kind === 'cannot-say' || state.kind === 'none' || state.kind === 'no-accounts') &&
    counted.some(state => state.kind === 'cannot-say')
  )
    return { kind: 'cannot-say-now', options: everyAccount(answer) };
  return any.size === 0 ? { kind: 'connect' } : { kind: 'pick', options: [...any.values()] };
};

/** Every connected account the answer names (the accounts asked), once each, in the order they came. */
export const everyAccount = (answer: FolderReposAnswer): { id: string; login: string }[] => {
  const seen = new Map<string, { id: string; login: string }>();
  for (const repo of answer.repos) for (const a of repo.accounts ?? []) seen.set(a.id, { id: a.id, login: a.login });
  return [...seen.values()];
};

/** What the folder already is: the page says so and offers to open it, never a second project. */
export const folderIsProject = (answer: FolderReposAnswer): { id: string; name: string } | undefined =>
  answer.project === undefined ? undefined : { id: answer.project.id, name: answer.project.name };

/** The sentence under a row. */
export const rowLine = (state: RowState): string => {
  switch (state.kind) {
    case 'elsewhere':
      return `Already in ${state.projectName}.`;
    case 'not-github':
      return 'A repository that is not on GitHub.';
    case 'hidden':
      return state.why === 'step-up'
        ? 'Unlock this device to see which of your GitHub accounts can reach it.'
        : 'This device may not see your GitHub accounts.';
    case 'not-asked':
      return 'Ferretry did not ask GitHub about this one.';
    case 'no-accounts':
      return 'No GitHub account is connected yet.';
    case 'push':
      return `${state.accounts[0]?.login ?? 'An account'} can push here.`;
    case 'read-only':
      return `${state.accounts[0]?.login ?? 'An account'} can only read this one.`;
    case 'none':
      return 'None of your connected accounts can reach it.';
    case 'cannot-say':
      return state.cause === 'signed-out'
        ? 'An account is signed out, so Ferretry cannot say.'
        : state.cause === 'limit'
          ? 'GitHub is limiting requests right now, so Ferretry cannot say.'
          : 'Ferretry cannot say which account can reach it.';
  }
};
