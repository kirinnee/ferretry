import type { DaemonCaller } from '../shell.ts';
import type {
  ImportPreview,
  AccountList,
  AccountLookAlike,
  AccountHintList,
  SignInWaysView,
  ForgottenSignInWay,
  GeneratedPassword,
  PasswordChangeResult,
  RaisePasswordChangeRequest,
  GeneratePasswordRequest,
  AccountSummary,
  AddSignInRequest,
  AddTwoFactorKeyRequest,
  PutAccountDefaultRequest,
  PutAccountDefaultResult,
  PutAccountRequest,
  PutSignInRequest,
  RemovedAccount,
  RemovedSignIn,
  RemovedTwoFactorKey,
  SignInSummary,
  TwoFactorKeySummary,
} from '../../contract/routes/index.ts';

/**
 * The daemon calls `fy account` needs, over `/v1/accounts*`. There is no read of a value: a summary never carries one.
 * Every write is the OWNER's (a person route): the daemon refuses a ferret, and nothing here retries with another
 * credential.
 */
export interface IAccountGateway {
  list(): Promise<AccountList>;
  /** Create the account or change the fields named; a password travels IN here and nowhere else. */
  putAccount(id: string, body: PutAccountRequest): Promise<AccountSummary>;
  renameAccount(id: string, to: string): Promise<AccountSummary>;
  /** The daemon makes a password and keeps it as the current one. The answer is its length, never the value. */
  generatePassword(id: string, body: GeneratePasswordRequest): Promise<GeneratedPassword>;
  removeAccount(id: string): Promise<RemovedAccount>;
  /** W4-1b: the owner's own change of a password on its site (their call is the yes); never a value in either direction. */
  changePassword(id: string, body: RaisePasswordChangeRequest): Promise<PasswordChangeResult>;
  /** W4-1b: where the site changes a password (`null` forgets it). */
  setChangeUrl(id: string, changeUrl: string | null): Promise<void>;
  /** W4-1b: a typed-but-unproven new password becomes the current one, or is forgotten. */
  actOnPending(id: string, act: 'promote' | 'discard'): Promise<{ readonly acted: boolean }>;
  /** Fold `from` into `id`: its sign-ins and 2FA keys move; the daemon refuses different seeds or an overlapping place. */
  merge(id: string, from: string): Promise<AccountSummary>;
  /** Record that `id` and `from` are NOT one account, so they are never offered as look-alikes of each other. */
  apart(id: string, from: string): Promise<AccountSummary>;
  lookAlike(): Promise<AccountLookAlike>;
  /** What a ferret may know about signing in to a site, one entry per sign-in. */
  hint(site: string): Promise<AccountHintList>;
  /** The steps kept for each site, the one that worked last first. */
  signInWays(): Promise<SignInWaysView>;
  /** Forgets the steps of ONE exact address; nothing else. */
  forgetSignInWay(start: string): Promise<ForgottenSignInWay>;
  addSignIn(account: string, body: AddSignInRequest): Promise<SignInSummary>;
  putSignIn(signIn: string, body: PutSignInRequest): Promise<SignInSummary>;
  removeSignIn(signIn: string): Promise<RemovedSignIn>;
  decideRecipe(signIn: string, proposalId: string, decision: 'approve' | 'decline'): Promise<SignInSummary>;
  /** The owner route: one line of `config/account-defaults.yaml`, or `account: null` to remove it. */
  putDefault(body: PutAccountDefaultRequest): Promise<PutAccountDefaultResult>;
  /** A 2FA key with no value (sms, email, push, security key, an authenticator only the owner holds). */
  addFactor(account: string, body: AddTwoFactorKeyRequest): Promise<TwoFactorKeySummary>;
  removeFactor(account: string, factor: string): Promise<RemovedTwoFactorKey>;
  /** Stages an export file's text on the daemon and answers its preview (names, hosts, flags; never a value). */
  stageImport(text: string): Promise<ImportPreview>;
}

/**
 * The only ways a value enters these commands: a hidden read from a terminal a person is sitting at.
 * `IPrompt` satisfies it structurally. No flag, argument, environment variable or pipe supplies one.
 */
export interface IAccountPrompt {
  ask(message: string): Promise<string>;
  askHidden(message: string): Promise<string>;
}

interface IAccountOutput {
  success(message: string): void;
}

/** The only client capability the account gateway consumes: the plugin client's `call`. */
export type AccountApiClient = DaemonCaller;

/** Everything a `fy account` run needs besides its words and flags. */
export interface AccountPorts {
  readonly gateway: IAccountGateway;
  readonly out: IAccountOutput;
  readonly prompt: IAccountPrompt;
  /** Whether stdin and stdout are a terminal a person is typing at. */
  readonly interactive: boolean;
  readonly readRecipe: (file: string, limitBytes?: number) => Promise<string>;
}
