/**
 * "Sign in again" for a GitHub account GitHub no longer accepts (design: site-warden limits, case 14): ONE notice per
 * sign-out, closed by itself once the account works again.
 *
 * The sign-out is written on the account (`signedOut`), so a restart neither forgets it nor says it twice. A notice the
 * owner dismissed stays dismissed: it is raised once (`told`), and only a NEW sign-out raises another. Only a 401 makes
 * one (`GitAccountsService`); a 403, a rate limit, an outage or no answer says nothing about the sign-in.
 */
import {
  type AsksApiV2,
  RaiseKeySchema,
  clipAtWord,
  closeRequest,
  openRequests,
} from '@ferretry/core-asks/contract/v2';
import type { GitAccount, GitAccountId } from '../../../contract/index.ts';
import type { AccountBook } from '../../lib/accounts.ts';

/** `git-accounts.signed-out:<account>:<when, in ms>`: the one notice of one sign-out. */
const PREFIX = 'git-accounts.signed-out:';
const signedOutKey = (id: GitAccountId, at: string): string => `${PREFIX}${id}:${Date.parse(at)}`;

const HOW_TO_RESOLVE =
  'Sign in again (or add a new token) in Settings › GitHub accounts. This closes by itself once GitHub accepts the account.';
const WHY = 'Sign in again in Settings › GitHub accounts. Ferrets cannot push or open pull requests until then.';

/** The details, one point per line; the account's whole name is here, whatever the title cut. */
const contextOf = (login: string): string =>
  [
    `GitHub no longer accepts the sign-in of @${login}.`,
    'Ferrets cannot push, open pull requests or read CI with it.',
    'Sign-ins made now renew themselves; one made before that needs this one last sign-in.',
    'This closes by itself once GitHub accepts the account.',
  ].join('\n');

interface SignedOutDeps {
  readonly asks: () => AsksApiV2 | undefined;
  readonly book: Pick<AccountBook, 'list' | 'markSignedOut' | 'markSignedIn' | 'markSignedOutTold'>;
  readonly now: () => string;
  readonly warn: (message: string) => void;
}

export class SignedOutNotices {
  /** One pass at a time: a sign-out and its recovery never write over each other. */
  #tail: Promise<void> = Promise.resolve();
  /** Passes queued or running: while any is, an answer cannot be judged against `#settled`. */
  #waiting = 0;
  /**
   * What the last COMPLETE pass left for an account: `true` refused and told, `false` accepted with nothing open. The
   * same answer again then costs nothing; a pass that failed (or had no Asks) leaves it unset, and ANY failure forgets
   * every account's entry, so the next answer retries whatever it is.
   */
  readonly #settled = new Map<GitAccountId, boolean>();

  constructor(private readonly deps: SignedOutDeps) {}

  /**
   * GitHub just refused (`true`) or accepted (`false`) the account's credential — told on EVERY 401 and good answer.
   * Once the account is settled that way this returns at once; otherwise the whole pass runs again, so a notice that
   * failed to raise or close is retried by the very next answer even when GitHub keeps saying the same thing.
   */
  changed(id: GitAccountId, refused: boolean): Promise<void> {
    if (this.#waiting === 0 && this.#settled.get(id) === refused) return Promise.resolve();
    return this.#queued(async () => {
      if (this.#settled.get(id) === refused) return;
      if (refused) await this.deps.book.markSignedOut(id, this.deps.now());
      else await this.deps.book.markSignedIn(id);
      this.#settle(await this.#pass());
    });
  }

  /** Makes the open notices match the accounts: at start, and after an account is removed. */
  reconcile(): Promise<void> {
    return this.#queued(async () => {
      this.#settled.clear();
      this.#settle(await this.#pass());
    });
  }

  #settle(found: ReadonlyMap<GitAccountId, boolean> | undefined): void {
    for (const [id, refused] of found ?? []) this.#settled.set(id, refused);
  }

  /** A failure is said and never thrown: the next answer or start runs the whole pass again. */
  #queued(work: () => Promise<void>): Promise<void> {
    this.#waiting += 1;
    this.#tail = this.#tail
      .then(work)
      .catch(() => {
        // A failed step leaves the books and Asks apart: nothing remembered as "settled" can be trusted any more.
        this.#settled.clear();
        this.deps.warn('git-accounts: the sign-in notice was not written');
      })
      .finally(() => {
        this.#waiting -= 1;
      });
    return this.#tail;
  }

  /** What each account stands at when the pass ends; `undefined` when there is no Asks to write to yet. */
  async #pass(): Promise<ReadonlyMap<GitAccountId, boolean> | undefined> {
    const asks = this.deps.asks();
    if (asks === undefined) return undefined;
    const live = new Set<string>();
    const standing = new Map<GitAccountId, boolean>();
    for (const account of await this.deps.book.list()) {
      standing.set(account.id, account.signedOut !== undefined);
      if (account.signedOut === undefined) continue;
      const key = signedOutKey(account.id, account.signedOut.at);
      live.add(key);
      if (account.signedOut.told) continue;
      await this.#raise(asks, account, key);
      await this.deps.book.markSignedOutTold(account.id);
    }
    const stale = (await openRequests(asks, PREFIX, ['notice'])).filter(open => !live.has(open.key));
    for (const open of stale)
      await closeRequest(asks, open.key, { reason: 'withdrawn' }, `git-accounts.close:${open.id}`);
    // `closeRequest` swallows a close Asks rejected: only looking again tells a close that happened from one that did not.
    if (stale.length > 0 && (await openRequests(asks, PREFIX, ['notice'])).some(open => !live.has(open.key)))
      throw new Error('git-accounts: a sign-in notice is still open');
    return standing;
  }

  async #raise(asks: AsksApiV2, account: GitAccount, key: string): Promise<void> {
    await asks.raise(
      {
        kind: 'notice',
        title: `GitHub @${clipAtWord(account.login, 24)} needs signing in`,
        why: WHY,
        context: contextOf(account.login),
        howToResolve: HOW_TO_RESOLVE,
        urgency: 2,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: `git-accounts.raise:${key}`, raiseKey: RaiseKeySchema.parse(key), mode: 'standing' },
    );
  }
}
