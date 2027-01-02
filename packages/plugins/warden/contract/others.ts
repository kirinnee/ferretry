/**
 * STAND-INS for the ports Warden `uses` and cannot import (a new workspace dependency would change the Bun install
 * inputs and so the pinned Nix `outputHash`). §2.3: Usage, Logins and Accounts each provide the real port; the generator
 * matches ports by NAME, so each stand-in states only the members the Warden reads, structurally, and the provider's own
 * interface is assignable to it. Replace with the real contract imports when a dependency is added for another reason
 * (a manifest may import another contract; a contract file may not).
 */
import { definePort } from '@ferretry/kernel/contract';

/** What a ferret's pane proved about a login's limit, as Usage's `paneLimits` carries it. */
interface UsagePaneLimit {
  readonly login?: string;
  readonly runtime?: string;
  readonly notice: string;
  readonly spend: boolean;
  readonly retryAt?: number;
}

export interface UsageHeadroomApi {
  /** The zone an owner's device really reported (memory only), or `undefined` before any has. A sentence that names a time says it there. */
  reportedTimeZone?(): string | undefined;
  /** Percent of the quota left for a login, or `undefined` when unknown. */
  headroomPercent(login: string): Promise<number | undefined>;
  /** The limits live ferrets' panes prove (the Move's own "is this login out of quota" evidence). */
  paneLimits?(): Promise<readonly UsagePaneLimit[]>;
  /** What one finished session cost in dollars (a keyed read of its analytics row), or `undefined` until it is priced. */
  sessionCostUsd?(session: string): Promise<number | undefined>;
  /**
   * Usage's shared steady-read job: it reads busy logins every 15 s and idle ones hourly, and Warden only says which are busy.
   * A row carries `freshAt` ONLY when a provider endpoint measured it just now; a cached native reading never does.
   */
  readings?(request: {
    readonly logins: readonly string[];
    readonly busy: readonly string[];
  }): Promise<readonly UsageSteadyReading[]>;
}

/** One login's row of {@link UsageHeadroomApi.readings}, as far as Warden reads it. */
export interface UsageSteadyReading {
  readonly login: string;
  /** The reading itself, read by shape at the boundary: Warden keeps it only when it looks like a login's usage. */
  readonly reading?: unknown;
  readonly freshAt?: string;
  readonly source: 'provider' | 'cached-native';
}
export const UsagePort = definePort<UsageHeadroomApi>('usage');

/**
 * Logins' list; each row is read as `FleetCredentialView` (`daemon/lib/foreign-pack.ts`): its sign-in word, quota windows and budget.
 * A row now also carries
 * `provider` (`anthropic` | `openai`), and while a login is ended an `ended` fact (`LoginViewSchema`). Nothing reads them yet.
 */
export interface LoginFactsApi {
  list(): Promise<{ readonly logins: readonly object[] }>;
  /**
   * Renew this login now, asked because `reporter` failed on it (the stray-login catcher). The outcome is a closed word:
   * `renewed`, `no_change`, `needs_you`, `ended` or `refused`. Absent: a Logins without it, and the catcher does nothing.
   */
  renewNow?(
    loginId: string,
    options: { readonly reporter: string },
  ): Promise<{ readonly outcome: string; readonly why?: string }>;
  /**
   * Read these logins' usage NOW, once, because a move is about to be made to one of them (a ferret stands near its limit and
   * the number of its targets is too old). Never rejects. The free usage read only, on demand, at most once a minute for
   * each login, nothing kept but the number; it never refreshes a token and never reads the terminal's own sign-in (`store: host`).
   * Answers the logins nobody was asked about because another move had just asked: for those this was no try.
   * Absent: a Logins without it, and the numbers stay as they were.
   */
  observeForMove?(loginIds: readonly string[]): Promise<readonly string[]>;
  /**
   * What the owner has said about the automatic moves of each allowed login (`yes` in words, `unset` where nobody said anything), and `from` when
   * (epoch milliseconds) an unset one may be moved to and from: an hour after the notice about it. No `from`: not yet. A read that fails allows nothing.
   */
  autoMoveAnswers?(): Promise<{
    readonly logins: Readonly<Record<string, string>>;
    /** Where each of them goes, as its file says it; `''` is its maker. One that is missing goes nobody knows where. */
    readonly addresses: Readonly<Record<string, string>>;
    readonly from?: number;
    /** From when the Warden may stop background jobs where `warden.yaml` says nothing of them. None: not yet. */
    readonly jobsFrom?: number;
  }>;
  /**
   * Hand over how to ask what the settings say of background jobs in the way of an automatic move: Logins says it in its one quiet line
   * about those moves. Absent: a Logins without it, and nothing is said.
   */
  jobsUnderMoves?(ask: () => Promise<{ readonly says: 'no' | 'unset'; readonly minutes: number } | undefined>): void;
}
export const LoginsPort = definePort<LoginFactsApi>('logins');

/**
 * Logins' reviewed changes, as far as the one-press save reads them: stage one change, apply exactly what was staged. The
 * port is Logins' own (`logins.changes`); this states only these two members.
 */
export interface LoginChangesStandIn {
  stage(change: object): Promise<{ readonly id: string }>;
  apply(id: string): Promise<{ readonly outcome: string; readonly sentences?: readonly string[] }>;
}
export const LoginChangesPort = definePort<LoginChangesStandIn>('logins.changes');

/** Accounts' one yes or no: is anything of the owner's open on this ferret? Never what, never a value. */
export interface OwnerHoldApi {
  ownerHold?(ferret: string): boolean;
}
export const AccountsPort = definePort<OwnerHoldApi>('accounts');
