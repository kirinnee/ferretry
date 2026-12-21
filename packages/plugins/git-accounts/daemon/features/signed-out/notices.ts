/**
 * "Sign in again" for a GitHub account GitHub no longer accepts (design: site-warden limits, case 14): ONE notice per
 * sign-out, closed by itself once the account works again.
 *
 * The sign-out is written on the account (`signedOut`), so a restart neither forgets it nor says it twice. A notice the
 * owner dismissed stays dismissed: it is raised once (`told`), and only a NEW sign-out raises another. Only a 401 makes
 * one (`GitAccountsService`); a 403, a rate limit, an outage or no answer says nothing about the sign-in.
 */
import { type AsksApiV2, RaiseKeySchema, closeRequest, openRequests } from '@ferretry/core-asks/contract/v2';
import type { GitAccount, GitAccountId } from '../../../contract/index.ts';
import type { AccountBook } from '../../lib/accounts.ts';

/** `git-accounts.signed-out:<account>:<when, in ms>`: the one notice of one sign-out. */
const PREFIX = 'git-accounts.signed-out:';
const signedOutKey = (id: GitAccountId, at: string): string => `${PREFIX}${id}:${Date.parse(at)}`;

const HOW_TO_RESOLVE =
  'Sign in again (or add a new token) in Settings › Git accounts. This closes by itself once GitHub accepts the account.';
const WHY =
  'GitHub no longer accepts this account’s sign-in. Ferrets cannot push, open pull requests or read CI with it until you sign in again.';

interface SignedOutDeps {
  readonly asks: () => AsksApiV2 | undefined;
  readonly book: Pick<AccountBook, 'list' | 'markSignedOut' | 'markSignedIn' | 'markSignedOutTold'>;
  readonly now: () => string;
  readonly warn: (message: string) => void;
}

export class SignedOutNotices {
  /** One pass at a time: a sign-out and its recovery never write over each other. */
  #tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SignedOutDeps) {}

  /** GitHub just refused (`true`) or accepted (`false`) the account's credential. */
  changed(id: GitAccountId, refused: boolean): Promise<void> {
    return this.#queued(async () => {
      if (refused) await this.deps.book.markSignedOut(id, this.deps.now());
      else await this.deps.book.markSignedIn(id);
      await this.#pass();
    });
  }

  /** Makes the open notices match the accounts: at start, and after an account is removed. */
  reconcile(): Promise<void> {
    return this.#queued(() => this.#pass());
  }

  /** A failure is said and never thrown: the next change or start runs the whole pass again. */
  #queued(work: () => Promise<void>): Promise<void> {
    this.#tail = this.#tail.then(work).catch(() => this.deps.warn('git-accounts: the sign-in notice was not written'));
    return this.#tail;
  }

  async #pass(): Promise<void> {
    const asks = this.deps.asks();
    if (asks === undefined) return;
    const live = new Set<string>();
    for (const account of await this.deps.book.list()) {
      if (account.signedOut === undefined) continue;
      const key = signedOutKey(account.id, account.signedOut.at);
      live.add(key);
      if (account.signedOut.told) continue;
      await this.#raise(asks, account, key);
      await this.deps.book.markSignedOutTold(account.id);
    }
    for (const open of await openRequests(asks, PREFIX, ['notice']))
      if (!live.has(open.key))
        await closeRequest(asks, open.key, { reason: 'withdrawn' }, `git-accounts.close:${open.id}`);
  }

  async #raise(asks: AsksApiV2, account: GitAccount, key: string): Promise<void> {
    await asks.raise(
      {
        kind: 'notice',
        title: `GitHub account @${account.login} needs signing in again`,
        why: WHY,
        howToResolve: HOW_TO_RESOLVE,
        urgency: 2,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: `git-accounts.raise:${key}`, raiseKey: RaiseKeySchema.parse(key), mode: 'standing' },
    );
  }
}
