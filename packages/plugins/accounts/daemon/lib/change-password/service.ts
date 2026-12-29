import { type CloseReason, clipAtWord } from '@ferretry/core-asks/contract/v2';
import type {
  BrowserChangeValues,
  BrowserStopAsk,
  BrowserStopRaised,
  BrowsersMachineSignIn,
} from '@ferretry/plugin-browsers/contract';
import type {
  AccountId,
  AccountList,
  AccountRef,
  ChangeAskedBy,
  PasswordChangeAnswer,
  PasswordChangeCard,
  PasswordChangeId,
  PasswordChangeResult,
} from '../../../contract/routes/index.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import type { CallCap } from '../sign-in-tool/cap.ts';
import { cryptoRng, generatePassword, type Rng } from '../generator.ts';
import { hostOf, locate, noPageWords, requestOf, stoppedWords } from './plan.ts';

/**
 * CHANGE A PASSWORD (W4-1b; https://ferretry-secrets.pages.dev/accounts/ "Generator and change password"; grant.mdx "What you still
 * approve": "Change a password — One yes"). The owner (or a ferret asking) says "change the GitHub work password"; the owner taps ONE
 * yes; the machine opens the site's change page in its own window, types the old and a freshly made new password, and keeps the old
 * one usable until a fresh sign-in with the new one works.
 *
 * - A FERRET CAN ONLY ASK. `ask` raises one request naming the account, the site and who asked; nothing happens until the OWNER
 *   answers `yes` (a standing rule or "Use automatically" never answers it). A tricked ferret therefore cannot rotate anything.
 * - HOST-BOUND. The page is `/.well-known/change-password` when the site has it, else the address recorded on the account, else
 *   nothing: the run stops and says what to record. Whatever it is, it must be an https page of the account's own site.
 * - THE NEW PASSWORD IS MADE INSIDE THIS DAEMON (the W4-1a generator, shaped by the site's own box), sealed as PENDING and typed once.
 *   The account's current password and every sign-in stay as they were.
 * - IT BECOMES CURRENT ONLY AFTER PROOF. A second, fresh window signs in with the pending password; only then does pending replace the
 *   current one (the old one goes to history, never deleted). Anything else (a stop, an unclear page, a crash) leaves current = old
 *   and the pending password visible to the owner, with a picture of where it stopped (W1-17).
 * - USE, NEVER READ. No value, old or new, is in a request, an answer, a tool result, an audit line or a ferret's message: the words
 *   here are fixed sentences, an account's label and a host.
 */

interface ChangeAsksPort {
  raise(
    ferret: string,
    card: {
      readonly id: PasswordChangeId;
      /** What the ferret wants, to follow its name in the title. */
      readonly ferretDoes: string;
      /** One sentence: what a yes does. */
      readonly why: string;
      readonly context: string;
      readonly howToResolve: string;
    },
  ): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }>;
  close(id: string, reason: CloseReason, note: string): Promise<void>;
  /** The change requests Asks still holds open (after a restart none is answerable). */
  openChanges(): Promise<readonly { readonly id: string }[]>;
}

export interface PasswordChangeDeps {
  readonly asks: ChangeAsksPort;
  /** Tells a ferret how its asked change ended, once. Total. */
  readonly notifier: { tell(ferret: string, id: string, message: string): Promise<void> };
  readonly accounts: {
    listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'> & { readonly keys: ReadonlyMap<string, string> }>;
    /** Seals and holds the new PENDING password atomically; never returns its value. */
    beginPending(id: AccountId, host: string, value: string, key: string, hold: true): Promise<string>;
    releasePending(id: AccountId, seal: string): void;
    promotePending(id: AccountId, expected: string): Promise<boolean>;
  };
  readonly switchOf: (account: AccountId) => AccountSwitch | Promise<AccountSwitch>;
  /** The values, opened only for the closures handed to Browsers. */
  readonly values: {
    password(id: AccountId, which: 'current' | 'pending'): Promise<string | undefined>;
    username(id: AccountId): Promise<string | undefined>;
  };
  /** Browsers' machine window; absent: the change cannot run. */
  readonly browsers: () => Pick<BrowsersMachineSignIn, 'change' | 'verify'> | undefined;
  /** The browser profile the ferret signs in from (its project's home profile). Total. */
  readonly profileOf: (ferret: string) => Promise<string>;
  /** The stop request with the machine's picture (W1-17). `undefined`: it could not be raised. */
  readonly stopped: (ask: BrowserStopAsk) => Promise<BrowserStopRaised | undefined>;
  /** Account, host and outcome ONLY: the security log's line. */
  readonly audit: (event: {
    readonly account: AccountId;
    readonly host: string;
    readonly outcome: 'changed' | 'stopped' | 'declined';
  }) => Promise<void>;
  readonly cap: Pick<CallCap, 'take'>;
  readonly nowMs: () => number;
  readonly ids: () => PasswordChangeId;
  readonly rng?: Rng;
}

interface Held {
  readonly card: PasswordChangeCard;
  readonly raisedMs: number;
  readonly key: string;
  readonly username: string | undefined;
}

type Outcome = Extract<PasswordChangeResult, { status: 'changed' | 'stopped' }>;

/** How long a request waits for the owner before it is closed and the ferret told. */
const CHANGE_WAIT_MS = 30 * 60_000;

const WHAT = 'wants to change a password';
const HOW_TO = 'Open the request and choose Change it or Not now. Nothing changes until you do.';
const LIMIT_WORDS = 'You have asked for a password change 10 times in the last hour. Wait, or ask the owner.';
const NO_ACCOUNT = 'No account like that is saved on this machine. Ask the owner which account to change.';
const NEVER_WORDS = 'The owner set this account to Never for ferrets, so nothing was asked.';
const NOT_A_SITE_WORDS = 'An SSH key account is not a website sign-in, so there is no website password to change.';
const NO_PASSWORD_WORDS = 'This account holds no password, so there is nothing to change.';
const BUSY_WORDS = 'A change of this account is already running. Wait for it to end.';
const READ_WORDS = 'The accounts cannot be read right now; ask the owner to check Settings.';
const NO_BROWSERS = 'Browsers is not available, so the machine cannot open a window to change the password.';
const DECLINED_WORDS =
  'The owner chose not to change this password now. Nothing was typed. Do not ask again on your own.';
const GONE_WORDS = 'The owner did not answer the password change in time. Nothing was typed. Ask the owner.';
const FAILED_WORDS = 'The machine could not finish the change.';
const PENDING_WORDS = 'Resolve the pending password before starting another change.';

/** One fixed key: a ferret's pending outcome for one account, told once. */
const outcomeKey = (ferret: string, account: AccountId): string => `${ferret}\0${account}`;

export class PasswordChanges {
  readonly #held = new Map<PasswordChangeId, Held>();
  readonly #running = new Map<AccountId, string>();
  /** How a change a ferret asked for ended, handed to its next call once. In memory: a restart forgets it, the account does not. */
  readonly #outcomes = new Map<string, Outcome>();

  constructor(private readonly deps: PasswordChangeDeps) {}

  /**
   * A ferret's `change_password`. Answers how an earlier ask of the same account ended (once), else raises the owner's ONE request and
   * answers `waiting`. Total: every refusal is a fixed sentence.
   */
  async ask(ferret: string, account: string, host?: string): Promise<PasswordChangeResult> {
    try {
      const list = await this.deps.accounts.listing();
      const saved = this.#account(list, account);
      if (saved === undefined) return { status: 'stopped', why: NO_ACCOUNT };
      const ended = this.#outcomes.get(outcomeKey(ferret, saved.id));
      if (ended !== undefined) {
        this.#outcomes.delete(outcomeKey(ferret, saved.id));
        return ended;
      }
      if (!this.deps.cap.take(ferret)) return { status: 'stopped', why: LIMIT_WORDS };
      const found = await this.#resolve(account, host, list);
      if (!found.ok) return { status: 'stopped', why: found.why };
      if (found.pending) return { status: 'stopped', why: PENDING_WORDS };
      const open = [...this.#held.values()].find(held => held.card.account.id === found.account.id);
      if (open !== undefined) return { status: 'waiting', request: open.card.ask };
      if (this.#running.has(found.account.id)) return { status: 'stopped', why: BUSY_WORDS };
      return await this.#raise(ferret, found.account, found.host, found.key, found.username);
    } catch {
      return { status: 'stopped', why: READ_WORDS };
    }
  }

  /** The owner's own ask (the route they called IS the yes: it is a person's route, behind their passkey). `ferret` is the session whose browser the window uses. */
  async start(ferret: string, account: string, host?: string): Promise<PasswordChangeResult> {
    try {
      const found = await this.#resolve(account, host);
      if (!found.ok) return { status: 'stopped', why: found.why };
      if (found.pending) return { status: 'stopped', why: PENDING_WORDS };
      if (this.#running.has(found.account.id)) return { status: 'stopped', why: BUSY_WORDS };
      this.#begin({ kind: 'owner' }, ferret, found.account, found.host, found.key, found.username);
      return { status: 'started', account: found.account, host: found.host };
    } catch {
      return { status: 'stopped', why: READ_WORDS };
    }
  }

  /** The open requests, for the owner's cards. */
  cards(): readonly PasswordChangeCard[] {
    return [...this.#held.values()].map(held => held.card);
  }

  /** The accounts whose change is running now. */
  running(): readonly AccountId[] {
    return [...this.#running.keys()];
  }

  /** Whether a request this ferret asked for is open (the Warden counts it as waiting on the owner). */
  hasOpen(ferret: string): boolean {
    return [...this.#held.values()].some(
      held => held.card.askedBy.kind === 'ferret' && held.card.askedBy.ferret === ferret,
    );
  }

  /** The owner's ONE answer. `yes` starts the change and returns at once; `no` ends it. A request that is gone answers `no-request`. */
  async answer(id: PasswordChangeId, choice: 'yes' | 'no'): Promise<PasswordChangeAnswer> {
    const held = this.#held.get(id);
    if (held === undefined) return { kind: 'no-request' };
    this.#held.delete(id);
    await this.deps.asks
      .close(
        held.card.ask,
        choice === 'yes' ? 'approved' : 'refused',
        choice === 'yes' ? 'The owner said yes.' : 'The owner said not now.',
      )
      .catch(() => undefined);
    const { askedBy } = held.card;
    const ferret = askedBy.kind === 'ferret' ? askedBy.ferret : undefined;
    if (choice === 'no') {
      await this.deps
        .audit({ account: held.card.account.id, host: held.card.host, outcome: 'declined' })
        .catch(() => undefined);
      if (ferret !== undefined)
        await this.#end(ferret, held.card.account, { status: 'stopped', why: DECLINED_WORDS }, id);
    } else if (
      ferret !== undefined &&
      !this.#begin(askedBy, ferret, held.card.account, held.card.host, held.key, held.username)
    )
      await this.#end(ferret, held.card.account, { status: 'stopped', why: BUSY_WORDS }, id);
    return { kind: 'answered', choice };
  }

  /** A ferret ended: its requests close and nothing runs for it. Nobody is told: it is gone. */
  async ferretEnded(ferret: string): Promise<void> {
    for (const [id, held] of [...this.#held])
      if (held.card.askedBy.kind === 'ferret' && held.card.askedBy.ferret === ferret) {
        this.#held.delete(id);
        await this.deps.asks.close(held.card.ask, 'source-gone', 'The ferret ended.').catch(() => undefined);
      }
    for (const key of [...this.#outcomes.keys()]) if (key.startsWith(`${ferret}\0`)) this.#outcomes.delete(key);
  }

  /** Requests the owner left too long close, and the ferret is told. */
  async sweep(): Promise<void> {
    const now = this.deps.nowMs();
    for (const [id, held] of [...this.#held])
      if (now - held.raisedMs >= CHANGE_WAIT_MS) {
        this.#held.delete(id);
        await this.deps.asks
          .close(held.card.ask, 'expired', 'The owner did not answer in time.')
          .catch(() => undefined);
        if (held.card.askedBy.kind === 'ferret')
          await this.#end(held.card.askedBy.ferret, held.card.account, { status: 'stopped', why: GONE_WORDS }, id);
      }
  }

  /** After a restart no request can be answered: any still open is closed. */
  async closeOrphans(): Promise<void> {
    for (const open of await this.deps.asks.openChanges().catch(() => []))
      await this.deps.asks
        .close(open.id, 'source-gone', 'The machine restarted before this was answered.')
        .catch(() => undefined);
  }

  #account(list: Pick<AccountList, 'accounts'>, named: string) {
    const folded = named.trim().toLowerCase();
    const matches = list.accounts.filter(each => each.id === named.trim() || each.label.toLowerCase() === folded);
    return matches.length === 1 ? matches[0] : undefined;
  }

  async #resolve(
    named: string,
    wanted: string | undefined,
    known?: Awaited<ReturnType<PasswordChangeDeps['accounts']['listing']>>,
  ): Promise<
    | {
        readonly ok: true;
        readonly account: AccountRef;
        readonly host: string;
        readonly key: string;
        readonly username: string | undefined;
        readonly pending: boolean;
      }
    | { readonly ok: false; readonly why: string }
  > {
    const list = known ?? (await this.deps.accounts.listing());
    const account = this.#account(list, named);
    if (account === undefined) return { ok: false, why: NO_ACCOUNT };
    if ((await this.deps.switchOf(account.id)) === 'never') return { ok: false, why: NEVER_WORDS };
    const key = list.keys.get(account.id);
    if (key === undefined) return { ok: false, why: NO_ACCOUNT };
    // Only a login account has a website password; an SSH key account never does, whatever else it holds. (A Git account is not on this list at all.)
    if (account.kind === 'ssh-key') return { ok: false, why: NOT_A_SITE_WORDS };
    if (!account.fields.password) return { ok: false, why: NO_PASSWORD_WORDS };
    const host = hostOf(
      list.signIns.filter(signIn => signIn.account === account.id),
      wanted,
    );
    return host.ok
      ? {
          ok: true,
          account: { id: account.id, label: account.label },
          host: host.host,
          key,
          username: account.username,
          pending: account.pendingChange !== undefined,
        }
      : { ok: false, why: host.why };
  }

  async #raise(
    ferret: string,
    account: AccountRef,
    host: string,
    key: string,
    username: string | undefined,
  ): Promise<PasswordChangeResult> {
    const id = this.deps.ids();
    const raised = await this.deps.asks.raise(ferret, {
      id,
      ferretDoes: WHAT,
      why: `A yes changes the password of ${clipAtWord(account.label, 45)} on ${clipAtWord(host, 45)}. Nothing changes before it.`,
      context: [
        `Account: ${account.label}`,
        `Site: ${host}`,
        `The machine opens the site's change page in its own window and types a new password it makes.`,
        'It keeps the old password until a sign-in with the new one works.',
      ].join('\n'),
      howToResolve: HOW_TO,
    });
    if (!raised.ok) return { status: 'stopped', why: clipAtWord(raised.message, 600) };
    this.#held.set(id, {
      card: {
        id,
        ask: raised.id as PasswordChangeCard['ask'],
        account,
        host,
        askedBy: { kind: 'ferret', ferret },
        raisedAt: new Date(this.deps.nowMs()).toISOString(),
      },
      raisedMs: this.deps.nowMs(),
      key,
      username,
    });
    return { status: 'waiting', request: raised.id as PasswordChangeCard['ask'] };
  }

  /** Runs one change in the background, after the owner's yes. Never throws; always ends with one outcome. */
  #begin(
    by: ChangeAskedBy,
    ferret: string,
    account: AccountRef,
    host: string,
    key: string,
    username: string | undefined,
  ): boolean {
    if (this.#running.has(account.id)) return false;
    this.#running.set(account.id, ferret);
    void this.#run(ferret, account, host, key, username)
      .catch((): Outcome => ({ status: 'stopped', why: stoppedWords(FAILED_WORDS, { pending: false, typed: false }) }))
      .then(async outcome => {
        this.#running.delete(account.id);
        await this.deps.audit({ account: account.id, host, outcome: outcome.status }).catch(() => undefined);
        if (by.kind === 'ferret') await this.#end(ferret, account, outcome, `${account.id}`);
        else this.#outcomes.set(outcomeKey(ferret, account.id), outcome);
      });
    return true;
  }

  async #end(ferret: string, account: AccountRef, outcome: Outcome, id: string): Promise<void> {
    this.#outcomes.set(outcomeKey(ferret, account.id), outcome);
    const words =
      outcome.status === 'changed'
        ? `The password of ${account.label} on ${outcome.host} was changed. A fresh sign-in with the new one worked and it is now the current one. Call change_password again to read this answer.`
        : `${outcome.why} Call change_password again to read this answer.`;
    await this.deps.notifier.tell(ferret, id, words).catch(() => undefined);
  }

  async #run(
    ferret: string,
    account: AccountRef,
    host: string,
    key: string,
    username: string | undefined,
  ): Promise<Outcome> {
    const stop = async (
      why: string,
      step: string,
      ctx: { pending: boolean; typed: boolean; picture?: string | undefined },
    ) => {
      if (ctx.picture !== undefined)
        await this.deps
          .stopped({ ferret, identity: await this.deps.profileOf(ferret), host, step, why, picture: ctx.picture })
          .catch(() => undefined);
      return { status: 'stopped' as const, why: stoppedWords(why, ctx) };
    };
    const authorized = async (): Promise<boolean> => {
      const list = await this.deps.accounts.listing();
      const live = list.accounts.find(each => each.id === account.id);
      if (
        list.keys.get(account.id) !== key ||
        live === undefined ||
        live.username !== username ||
        !live.fields.password ||
        (await this.deps.switchOf(account.id)) === 'never'
      )
        return false;
      const eligible = hostOf(
        list.signIns.filter(each => each.account === account.id),
        host,
      );
      return eligible.ok && eligible.host === host;
    };
    if (!(await authorized()))
      return await stop('This approval no longer matches an eligible account and website.', 'approval', {
        pending: false,
        typed: false,
      });
    const browser = this.deps.browsers();
    if (browser?.change === undefined || browser.verify === undefined)
      return await stop(NO_BROWSERS, 'unknown', { pending: false, typed: false });
    const listed = (await this.deps.accounts.listing()).accounts.find(each => each.id === account.id);
    if (listed?.pendingChange !== undefined)
      return await stop('Resolve the pending password before starting another change.', 'password', {
        pending: true,
        typed: false,
      });
    const located = locate(host, listed?.changeUrl);
    const profile = await this.deps.profileOf(ferret);
    const rng = this.deps.rng ?? cryptoRng;
    let made = false;
    let held = false;
    let seal: string | undefined;
    let pending: string | undefined;
    const released = async (get: () => Promise<string | undefined>): Promise<string | undefined> => {
      if (!(await authorized())) return undefined;
      const value = await get();
      return (await authorized()) ? value : undefined;
    };
    const values: BrowserChangeValues = {
      username: async () => await released(async () => await this.deps.values.username(account.id)),
      current: async () => await released(async () => await this.deps.values.password(account.id, 'current')),
      next: async limits => {
        if (!(await authorized()) || seal !== undefined) return undefined;
        const request = requestOf(limits);
        if (request === undefined) return undefined;
        try {
          const value = generatePassword(request, rng).value;
          seal = await this.deps.accounts.beginPending(account.id, host, value, key, true);
          pending = value;
          made = true;
          held = true;
          return (await authorized()) ? value : undefined;
        } catch {
          return undefined;
        }
      },
    };
    try {
      if (!(await authorized()))
        return await stop('This approval no longer matches an eligible account and website.', 'approval', {
          pending: false,
          typed: false,
        });
      const changed = await browser.change({
        ferret: ferret as never,
        profile,
        host,
        url: located.url,
        ...(located.fallback === undefined ? {} : { fallback: located.fallback }),
        values,
      });
      if (changed.status === 'stopped')
        return await stop(
          changed.noForm === true && located.fallback === undefined
            ? noPageWords(host)
            : `The change stopped at the ${changed.step} step: ${changed.why}.`,
          changed.step,
          {
            pending: made,
            typed: changed.typed,
            picture: changed.picture,
          },
        );
      if (!held || seal === undefined || pending === undefined)
        return await stop('The pending password changed before verification.', 'password', {
          pending: made,
          typed: true,
        });
      const verified = await browser.verify({
        ferret: ferret as never,
        profile,
        host,
        url: `https://${host}/`,
        username: async () => await released(async () => await this.deps.values.username(account.id)),
        password: async () => ((await authorized()) ? pending : undefined),
      });
      if (verified.status === 'stopped')
        return await stop(
          `The new password was typed, but a fresh sign-in with it was not proven (${verified.why}).`,
          verified.step,
          {
            pending: true,
            typed: true,
            picture: verified.picture,
          },
        );
      if (!(await authorized()) || !(await this.deps.accounts.promotePending(account.id, seal)))
        return await stop('The new password could not be made current.', 'unknown', { pending: true, typed: true });
      return { status: 'changed', account, host };
    } catch {
      return await stop(FAILED_WORDS, 'unknown', { pending: made, typed: made });
    } finally {
      if (held && seal !== undefined) this.deps.accounts.releasePending(account.id, seal);
    }
  }
}
