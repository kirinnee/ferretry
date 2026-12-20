import {
  type AccountId,
  type AccountList,
  chosenSignIn,
  type SignInChoiceContext,
  type SignInSummary,
} from '../../../contract/routes/index.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';

/**
 * WHICH ACCOUNT A `sign_in` CALL MEANS, as one pure function (W1-13). Nothing here reads a store or a clock.
 *
 * - A **remembered pick** (the owner's project, folder or site line, `chosenSignIn`) always wins. A ferret's words never
 *   override it, whatever they say: words only break a tie the owner has not settled.
 * - The owner's **switch** comes first: an account set to Never is not on, so the words can never reach it, and a
 *   remembered pick that names a Never account STOPS the call (it does not slide to some other account).
 * - **Words** choose only among the accounts that are on. They are matched against an account's LABEL and handle, never its
 *   username, so a ferret cannot use them to probe which usernames the owner holds.
 */

/** The matched sign-ins' accounts and what the pick needs of each. */
type Listing = Pick<AccountList, 'accounts' | 'signIns'>;

/** The pick, or the step and reason the call stops at. */
export type Picked =
  | { readonly ok: true; readonly signIn: SignInSummary }
  | { readonly ok: false; readonly step: 'account' | 'switch'; readonly why: string };

/** Words a ferret adds around the one that matters ("my work account"): not a reason to pick anything. */
const FILLER = new Set(['my', 'the', 'a', 'an', 'account', 'login', 'sign', 'in', 'to', 'for', 'on', 'please', 'with']);

/** The words that can choose, lowercase; none when the ferret named nothing but filler. */
export const wordsOf = (words: string | undefined): readonly string[] =>
  (words ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length > 0 && !FILLER.has(word));

const lowest = (signIns: readonly SignInSummary[]): SignInSummary | undefined =>
  [...signIns].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];

/**
 * The sign-in `call` means among `matched` (the sign-ins at the place the ferret named), or why not.
 * `context` is the calling ferret's own (project, folder, the defaults file); it never carries a hint.
 */
export function pickSignIn(input: {
  readonly key: string | undefined;
  readonly matched: readonly SignInSummary[];
  readonly list: Listing;
  readonly context: Omit<SignInChoiceContext, 'hint'>;
  readonly switchOf: (account: AccountId) => AccountSwitch;
  readonly words?: string | undefined;
  /** The place, in words, for a sentence: "github.com", "sudo". */
  readonly place: string;
}): Picked {
  const { matched, place } = input;
  if (matched.length === 0)
    return {
      ok: false,
      step: 'account',
      why: `No saved account signs in at ${place}. The owner can add one in Accounts.`,
    };
  const remembered = chosenSignIn(input.key, matched, { ...input.context, hint: undefined });
  if (remembered !== undefined && remembered.why !== 'only') {
    const chosen = matched.find(each => each.id === remembered.signIn);
    if (chosen !== undefined) return refusedIfNever(chosen, input.switchOf, place);
  }
  const on = matched.filter(each => input.switchOf(each.account) !== 'never');
  if (on.length === 0)
    return {
      ok: false,
      step: 'switch',
      why: `Every account that signs in at ${place} is set to Never for ferrets. Ask the owner to change it if you need it.`,
    };
  const labelled = on.map(signIn => ({ signIn, text: textOf(signIn, input.list) }));
  const tokens = wordsOf(input.words);
  const named =
    tokens.length === 0 ? labelled : labelled.filter(each => tokens.every(word => each.text.includes(word)));
  const accounts = new Set(named.map(each => each.signIn.account));
  if (accounts.size === 1) return { ok: true, signIn: lowest(named.map(each => each.signIn)) as SignInSummary };
  if (accounts.size === 0)
    return {
      ok: false,
      step: 'account',
      why: `No account that is on for ferrets at ${place} matches "${tokens.join(' ')}". Say other words, or none if only one account signs in there.`,
    };
  return {
    ok: false,
    step: 'account',
    why:
      tokens.length === 0
        ? `${String(accounts.size)} accounts sign in at ${place} and none is the owner's default here. Call sign_in again with a word or two from the account's name, like "work".`
        : `${String(accounts.size)} accounts at ${place} match "${tokens.join(' ')}". Add a word that tells them apart.`,
  };
}

/** What a word is matched against: the account's label and handle. Never its username. */
function textOf(signIn: SignInSummary, list: Listing): string {
  const label = list.accounts.find(account => account.id === signIn.account)?.label ?? '';
  return `${label} ${signIn.account}`.toLowerCase();
}

function refusedIfNever(signIn: SignInSummary, switchOf: (account: AccountId) => AccountSwitch, place: string): Picked {
  return switchOf(signIn.account) === 'never'
    ? {
        ok: false,
        step: 'switch',
        why: `The account the owner chose for ${place} is set to Never for ferrets. Ask the owner to change it if you need it.`,
      }
    : { ok: true, signIn };
}
