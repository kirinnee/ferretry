/**
 * HOW THE ACCOUNTS LIST IS KEPT AND READ (W3-1 part 2; https://ferretry-secrets.pages.dev/accounts/): the words for each
 * kind, which accounts a filter and a search show, and what the screen says before it does something that cannot be
 * undone. Pure; nothing here holds a value, and a search reads names, labels, tags, kinds and hosts only.
 */

import { factorsWords, fieldsWords } from './accounts-screen.ts';
import {
  type AccountKind,
  type AccountList,
  type AccountSummary,
  type ExtraFieldSummary,
  type PutAccountRequest,
  normalisedTag,
  searchAccounts,
} from '../../contract/routes/index.ts';

export const KIND_OPTIONS: readonly { readonly kind: AccountKind; readonly label: string; readonly for: string }[] = [
  { kind: 'login', label: 'Login', for: 'A website or app sign-in' },
  { kind: 'api-key', label: 'API key', for: 'A key or token for a service' },
  { kind: 'authenticator', label: 'Authenticator', for: 'A 2FA seed on its own' },
  { kind: 'recovery-codes', label: 'Recovery codes', for: 'Backup codes for a 2FA account' },
  { kind: 'secure-note', label: 'Secure note', for: 'Text only you need' },
  { kind: 'ssh-key', label: 'SSH key', for: 'A key your machine signs with, for servers you pick' },
];

export const kindWords = (kind: AccountKind): string => KIND_OPTIONS.find(each => each.kind === kind)?.label ?? kind;

/** The recovery-code line an account's row and card carry: "8 of 10 left", or "none left". */
export function recoveryWords(account: Pick<AccountSummary, 'recoveryCodes'>): string | undefined {
  const codes = account.recoveryCodes;
  if (codes === undefined) return undefined;
  return codes.left === 0
    ? `no recovery codes left of ${String(codes.total)}`
    : `${String(codes.left)} of ${String(codes.total)} codes left`;
}

/** What a row says of an account beyond its name: only what its kind has (a note has no password to speak of). */
export function kindLine(account: AccountSummary): readonly string[] {
  switch (account.kind) {
    case 'login':
      return [fieldsWords(account), factorsWords(account)];
    case 'api-key':
      return [account.fields.password ? 'key saved' : 'no key saved'];
    case 'authenticator':
      return [factorsWords(account)];
    case 'recovery-codes':
      return [recoveryWords(account) ?? 'no codes saved'];
    case 'secure-note':
      return [account.note === undefined ? 'no note yet' : account.note.sealed ? 'private note' : 'note'];
    case 'ssh-key': {
      const servers = account.ssh?.servers.length ?? 0;
      return [
        account.ssh === undefined ? 'no key yet' : 'key held by this machine',
        servers === 0 ? 'no servers' : `${String(servers)} server${servers === 1 ? '' : 's'}`,
      ];
    }
  }
}

export type ListView = 'all' | 'favourites' | 'archived';

export interface ListFilter {
  readonly view: ListView;
  /** One tag, normalised, or none. */
  readonly tag?: string | undefined;
  readonly query: string;
}

/** The list a filter shows: archived accounts only under Archived, then the view, the tag and the search. */
export function visibleList(list: AccountList, filter: ListFilter): AccountList {
  const inView = list.accounts.filter(account => {
    if (filter.view === 'archived') return account.archived === true;
    if (account.archived === true) return false;
    return filter.view === 'all' || account.favourite === true;
  });
  const tagged =
    filter.tag === undefined ? inView : inView.filter(account => account.tags?.includes(filter.tag as string) === true);
  const found = searchAccounts({ accounts: tagged, signIns: list.signIns }, filter.query);
  const ids = new Set(found.map(account => account.id));
  return { ...list, accounts: [...found], signIns: list.signIns.filter(signIn => ids.has(signIn.account)) };
}

/** How many accounts each view holds and every tag in use (of accounts not archived), for the filter chips. */
export function listCounts(list: AccountList): {
  readonly all: number;
  readonly favourites: number;
  readonly archived: number;
  readonly tags: readonly { readonly tag: string; readonly count: number }[];
} {
  const active = list.accounts.filter(account => account.archived !== true);
  const counts = new Map<string, number>();
  for (const account of active) for (const tag of account.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return {
    all: active.length,
    favourites: active.filter(account => account.favourite === true).length,
    archived: list.accounts.length - active.length,
    tags: [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([tag, count]) => ({ tag, count })),
  };
}

/** The tags after the person types one in: normalised, and a repeat or an empty one changes nothing. */
export const withTag = (tags: readonly string[] | undefined, typed: string): readonly string[] => {
  const tag = normalisedTag(typed);
  return tag === '' || (tags ?? []).includes(tag) ? (tags ?? []) : [...(tags ?? []), tag];
};

/** One recovery code per line, as the site printed them; blank lines and surrounding spaces dropped. */
export const codesFromText = (text: string): readonly string[] =>
  text
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '');

/** Said before codes are REPLACED: it throws away what is saved and which codes were already used. */
export const replaceCodesWarning = (account: Pick<AccountSummary, 'recoveryCodes'>): string =>
  `This replaces all ${String(account.recoveryCodes?.total ?? 0)} saved codes and forgets which ones you already used: every new code starts unused. Only do it after the site gave you a fresh set. To keep what is saved, add codes instead.`;

export const ADD_CODES_WORDS = 'Add codes keeps the saved ones and which of them are crossed off.';

/** The extra fields as a write, kept as they are but for the one added or removed. A value is sent only for the new one. */
export function extrasWrite(
  extras: readonly ExtraFieldSummary[] | undefined,
  change:
    | { readonly add: { readonly label: string; readonly value: string; readonly sealed: boolean } }
    | { readonly remove: string },
): NonNullable<PutAccountRequest['extras']> {
  const kept = (extras ?? [])
    .filter(field => !('remove' in change) || field.id !== change.remove)
    .map(field => ({ id: field.id, label: field.label, sealed: field.sealed }));
  return 'add' in change ? [...kept, change.add] : kept;
}

/** What archiving says it does, before the button. */
export const ARCHIVE_WORDS =
  'Archive hides this account from ferrets completely and from this list. You can unarchive it any time; it comes back to Ask first, never Use automatically.';
