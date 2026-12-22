/**
 * WHAT THE PERSON TICKS: the rows, what each says, and the selection that becomes the wire's own request.
 *
 * Pure. Nothing here holds a value: a row is a name, a title and facts. A secret the other machine already holds is marked
 * (it is KEPT: a copy only adds); a sign-in secret, an SSH key account and a Git account are listed and cannot be ticked, each with
 * its reason. "Copy 2FA codes too" exists only while a ticked account has a seed, and is off until the person turns it on.
 */
import {
  CloneAccountIdSchema,
  type CopyAccountBlock,
  type CopyAccountRow,
  isSignInSecretName,
  MAX_CLONE_ACCOUNTS,
  type SecretCloneAccountsAsk,
  type SecretList,
  SecretCloneNamesSchema,
} from '../../../contract/index.ts';
import type { CopyAsk } from './copy-wire.ts';

/** Whether the other machine holds a secret: said, or not known (its list could not be read). */
export type Presence = 'there' | 'not-there' | 'unknown';

export interface SecretChoice {
  readonly name: string;
  /** Set for a sign-in: listed, never tickable. */
  readonly blocked?: string;
  readonly presence: Presence;
}

export interface AccountChoice {
  readonly id: string;
  readonly title: string;
  readonly seed: boolean;
  readonly blocked?: string;
}

export const SIGN_IN_WHY = 'A sign-in is not copied. Sign in again on the other machine.';
const ACCOUNT_WHY: Record<CopyAccountBlock, string> = {
  'ssh-key': 'A private key never leaves its machine. Make a new key on the other one.',
  'git-account': 'Connect this Git account again on the other machine.',
};

/** This machine's own secrets (a project's or a ferret's are not copied), each with what the other machine holds. */
export function secretChoices(list: SecretList, held: readonly string[] | undefined): readonly SecretChoice[] {
  const there = new Set(held);
  return list.secrets
    .filter(secret => secret.scope === undefined)
    .map(secret => ({
      name: secret.name,
      presence: held === undefined ? 'unknown' : there.has(secret.name) ? 'there' : 'not-there',
      ...(isSignInSecretName(secret.name) ? { blocked: SIGN_IN_WHY } : {}),
    }));
}

export const accountChoices = (rows: readonly CopyAccountRow[]): readonly AccountChoice[] =>
  rows.map(row => ({
    id: row.id,
    title: row.title,
    seed: row.seed,
    ...(row.blocked === undefined ? {} : { blocked: ACCOUNT_WHY[row.blocked] }),
  }));

/** What is ticked. Sets are replaced, never edited, so React sees each change. */
export interface Ticks {
  readonly secrets: ReadonlySet<string>;
  readonly accounts: ReadonlySet<string>;
  /** "Copy 2FA codes too": only counts while a ticked account has a seed ({@link seedsGo}). */
  readonly seeds: boolean;
  readonly query: string;
}

export const NO_TICKS: Ticks = { secrets: new Set(), accounts: new Set(), seeds: false, query: '' };

export const seedsOffered = (accounts: readonly AccountChoice[], ticks: Ticks): boolean =>
  accounts.some(account => ticks.accounts.has(account.id) && account.seed);

/** Seeds travel only when the person turned the tick on AND a ticked account has one. */
export const seedsGo = (accounts: readonly AccountChoice[], ticks: Ticks): boolean =>
  ticks.seeds && seedsOffered(accounts, ticks);

const matches = (query: string, ...words: readonly string[]): boolean => {
  const needle = query.trim().toLowerCase();
  return needle === '' || words.some(word => word.toLowerCase().includes(needle));
};

export const visibleSecrets = (rows: readonly SecretChoice[], query: string): readonly SecretChoice[] =>
  rows.filter(row => matches(query, row.name));
export const visibleAccounts = (rows: readonly AccountChoice[], query: string): readonly AccountChoice[] =>
  rows.filter(row => matches(query, row.title, row.id));

const toggled = (set: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> => {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};

export const tickSecret = (ticks: Ticks, name: string, on: boolean): Ticks => ({
  ...ticks,
  secrets: toggled(ticks.secrets, name, on),
});
/** A change of the ticked accounts turns "Copy 2FA codes too" off: that choice was made for the accounts it was made on. */
export const tickAccount = (ticks: Ticks, id: string, on: boolean): Ticks => ({
  ...ticks,
  accounts: toggled(ticks.accounts, id, on),
  seeds: ticks.accounts.has(id) === on ? ticks.seeds : false,
});

/** "Select all" over what the search shows: every tickable row of the section, or, when all are ticked, none of them. */
export function selectAllSecrets(ticks: Ticks, shown: readonly SecretChoice[]): Ticks {
  const open = shown.filter(row => row.blocked === undefined && row.presence !== 'there').map(row => row.name);
  const all = open.length > 0 && open.every(name => ticks.secrets.has(name));
  const next = new Set(ticks.secrets);
  for (const name of open) {
    if (all) next.delete(name);
    else next.add(name);
  }
  return { ...ticks, secrets: next };
}
export function selectAllAccounts(ticks: Ticks, shown: readonly AccountChoice[]): Ticks {
  const open = shown.filter(row => row.blocked === undefined).map(row => row.id);
  const all = open.length > 0 && open.every(id => ticks.accounts.has(id));
  const next = new Set(ticks.accounts);
  for (const id of open) {
    if (all) next.delete(id);
    else next.add(id);
  }
  const changed = next.size !== ticks.accounts.size || [...next].some(id => !ticks.accounts.has(id));
  return { ...ticks, accounts: next, seeds: changed ? false : ticks.seeds };
}

/** Whether every tickable row the search shows is ticked: what the "Select all" box reads. */
export const secretsAllTicked = (shown: readonly SecretChoice[], ticks: Ticks): boolean => {
  const open = shown.filter(row => row.blocked === undefined && row.presence !== 'there');
  return open.length > 0 && open.every(row => ticks.secrets.has(row.name));
};
export const accountsAllTicked = (shown: readonly AccountChoice[], ticks: Ticks): boolean => {
  const open = shown.filter(row => row.blocked === undefined);
  return open.length > 0 && open.every(row => ticks.accounts.has(row.id));
};

/**
 * The wire's own request for what is ticked, in the order the lists show it, or the sentence that says why it cannot be made
 * yet (nothing ticked; too many). A blocked row can never be named: it is dropped even if a tick somehow held it.
 */
export function askOf(
  secrets: readonly SecretChoice[],
  accounts: readonly AccountChoice[],
  ticks: Ticks,
): { readonly ask: CopyAsk } | { readonly problem: string } {
  const names = secrets.filter(row => row.blocked === undefined && ticks.secrets.has(row.name)).map(row => row.name);
  const ids = accounts.filter(row => row.blocked === undefined && ticks.accounts.has(row.id)).map(row => row.id);
  if (names.length === 0 && ids.length === 0) return { problem: 'Tick at least one thing to copy.' };
  if (names.length > 0 && !SecretCloneNamesSchema.safeParse(names).success)
    return { problem: 'That is too many secrets for one copy.' };
  if (ids.length > MAX_CLONE_ACCOUNTS) return { problem: 'That is too many accounts for one copy.' };
  if (ids.length > 0 && !ids.every(id => CloneAccountIdSchema.safeParse(id).success))
    return { problem: 'One of the ticked accounts cannot be named in a copy.' };
  const asked: SecretCloneAccountsAsk | undefined =
    ids.length === 0 ? undefined : { ids, seeds: seedsGo(accounts, ticks) };
  return { ask: { names, ...(asked === undefined ? {} : { accounts: asked }) } };
}
