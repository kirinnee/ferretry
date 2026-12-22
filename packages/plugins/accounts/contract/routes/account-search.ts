import { type AccountSummary, type SignInSummary, placeHosts } from './accounts.ts';
import { normalisedTag } from './account-organise.ts';

/**
 * SEARCHING THE OWNER'S LIST (W3-1 part 2). A search looks at names, labels, tags, kind and the hosts an account signs in
 * on, and NOTHING ELSE: not a username, not a note, not a field's text and never a value. It answers the summaries it
 * was handed, so it cannot show more than the list already does. Pure.
 */

/** The words one account can be found by: its handle, label, tags, kind, extra-field LABELS and sign-in hosts. */
function foundBy(account: AccountSummary, signIns: readonly SignInSummary[]): string {
  const hosts = signIns.filter(signIn => signIn.account === account.id).flatMap(signIn => placeHosts(signIn.place));
  return normalisedTag(
    [
      account.id,
      account.label,
      account.kind,
      ...(account.tags ?? []),
      ...(account.extras ?? []).map(field => field.label),
      ...hosts,
    ].join('\n'),
  );
}

/** The accounts every word of `query` finds. An empty query finds them all, in the order given. */
export function searchAccounts(
  list: { readonly accounts: readonly AccountSummary[]; readonly signIns: readonly SignInSummary[] },
  query: string,
): readonly AccountSummary[] {
  const words = normalisedTag(query)
    .split(' ')
    .filter(word => word !== '');
  if (words.length === 0) return list.accounts;
  return list.accounts.filter(account => {
    const haystack = foundBy(account, list.signIns);
    return words.every(word => haystack.includes(word));
  });
}
