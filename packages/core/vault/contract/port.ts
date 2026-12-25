import { defineEvent, definePort, type FerretId, type TargetRef } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { OwnerReachView } from './owner-reach.ts';
import { z } from 'zod';
import type { EveryTerminalOutcome } from './every-terminal.ts';
import type { InputRaise, InputRequestId, InputRequestState } from './inputs.ts';
import type { PhoneApprovalAgentView, PhoneApprovalAsk } from './phone.ts';
import type { ObserveResult, PushNumberRead } from './targets.ts';
import type {
  AuthorizedOutcome,
  CredentialPlacement,
  MintedExchangeOutcome,
  MintedExchangeRequest,
  OutboundHttpRequest,
  SecretName,
  SecretSummary,
  SecretUseCommand,
  SecretUseBoundary,
  SecretUseRefusal,
  SecretUseResult,
} from './secrets.ts';

/** The opaque child environment lives in the kernel leaf (lead decision 9: the kernel opens it at exec time). */
export type { ChildEnvironment } from '@ferretry/kernel/contract';
import type { ChildEnvironment } from '@ferretry/kernel/contract';

/**
 * The page a ferret's act touched, as the sign-in lock groups acts (today's `ActedPage`): its id, whether it shares
 * storage with others (incognito, a popup's opener) and the hosts it and its popups were on around the act. No
 * `hosts` widens the act to every host (I100).
 */
export interface ActedPage {
  readonly id: string;
  readonly incognito?: true;
  readonly openerId?: string;
  readonly hosts?: readonly string[];
}

/** One page act, told BEFORE it runs; until `placed` says which page, it counts on every page (I100). */
export interface PageActNote {
  placed(page: ActedPage | undefined): void;
}

/** What a secure copy runs: no shell, an allowlisted environment, a timeout and a byte cap (`VaultApi.captureCommand`). */
export interface SecureCopyCommand {
  readonly command: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

/** What running it produced. Raw: the caller seals stdout and masks stderr before anybody else sees either. */
export interface SecureCopyCommandOutcome {
  readonly outcome: 'exited' | 'timeout' | 'spawn_failed';
  readonly program?: string;
  readonly replaceable?: true;
  readonly exitCode?: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

/** What {@link VaultApi.putNew} found: the value was filed, or the name was already held and nothing changed. */
export type PutNewOutcome = 'stored' | 'exists';

/**
 * THE ONE GETTER (docs/secrets.md › The one exception), and so NOT a member of {@link VaultApi}: a type that every caller
 * holds cannot carry a getter. Only MCP and the ChatGPT sign-in may declare `permissions.revealMinted` (the kernel's boot
 * refuses any other plugin that does) and are handed it; it reads {@link mintedValueOf} to find out. It answers the current value of
 * a secret the Vault's mint ledger says THIS caller filed (`put` / `putNew`), or `undefined` for a name not held, an
 * owner's value, another plugin's and a value written since by anybody else. It adds nothing the caller did not already
 * hold when it minted the value. A store that cannot be read raises.
 */
export interface MintedValueReader {
  mintedValue(name: SecretName): Promise<string | undefined>;
}

/** The getter, for the one plugin the Vault handed it; `undefined` for every other caller. */
export const mintedValueOf = (api: VaultApi): MintedValueReader | undefined =>
  typeof (api as Partial<MintedValueReader>).mintedValue === 'function'
    ? (api as VaultApi & MintedValueReader)
    : undefined;

/**
 * The Vault port (§2.2, §3.7): secrets by NAME only. There is no getter, and none may be added (it would delete the
 * feature): `run` executes a command with the values in that child's environment and returns masked output;
 * `authorizeFetch` places ONE named secret on ONE request to an allowlisted host and returns only what came back.
 */
export interface VaultApi {
  /** Accounts only: masks a just-revealed current TOTP code from every other read for two minutes. */
  maskOwnerCode?(code: string): void;
  names(): Promise<readonly SecretSummary[]>;
  /** Whether a secret of this name is held. Never its value. */
  has(name: SecretName): Promise<boolean>;
  /**
   * Presence only for Relocate's target preflight. Handed to Relocate alone: a name must be referenced by this
   * runtime, as Runtimes answers afresh inside the Vault. Unrelated and missing names both answer false.
   * This grants no listing, use, value, length or digest, and does not widen `has` or `names` for any caller.
   */
  hasForRuntime?(runtime: string, name: SecretName): Promise<boolean>;
  /** A value in; person-only at the route. */
  put(name: SecretName, value: string): Promise<void>;
  remove(name: SecretName): Promise<boolean>;
  /**
   * CREATE-ONLY: files a value under a name the Vault does not hold yet, and answers `stored`, or `exists` having written
   * NOTHING (the held value, its times and its mint record are untouched). The check and the write are one turn, so a name
   * that appears meanwhile is kept. The write is recorded in the mint ledger as the caller's. Additive, and handed only to a
   * core caller and to a non-core plugin whose manifest declares `permissions.createSecrets` (Runtimes' import of a
   * machine's own keys): such a plugin may add a name, never replace, remove or read one. A store that cannot be read or is
   * full raises. The caller names the secret by NAME and the answer carries no value.
   * An optional filing receipt is a request UUID: stored may acknowledge this caller's exact current write recorded
   * under that same receipt, inside the write turn. Submitted values are never compared on this path.
   */
  putNew?(name: SecretName, value: string, receipt?: string): Promise<PutNewOutcome>;
  /**
   * Whether `name` still holds EXACTLY `value` AND that entry is one this caller's own create-only write filed (the mint
   * ledger says the entry's current write is this caller's): what a retried import asks to reuse a key it already filed
   * instead of filing `NAME_2`. The comparison happens inside the Vault; the answer is one boolean, never a value or a
   * digest. A name the owner or another plugin wrote, a value the owner replaced since, and a name not held all answer `false`, so
   * it cannot be used to test a guess at somebody else's secret. A store that cannot be read raises. Handed only with
   * unrestricted import grants only; prefix-restricted filing grants receive no equality member.
   */
  filedSame?(name: SecretName, value: string): Promise<boolean>;
  /**
   * Takes back what THIS caller's own {@link putNew} filed, by name: removes the entry only while its current write is
   * still this caller's, and answers whether it did. No value is read out, and it grants no read of the name. Handed
   * only with unrestricted import grants; prefix-restricted filing grants receive no deletion member.
   */
  takeBackNew?(name: SecretName): Promise<boolean>;
  run(
    command: SecretUseCommand,
    ferret?: FerretId,
    boundary?: SecretUseBoundary,
  ): Promise<Result<SecretUseResult, SecretUseRefusal>>;
  authorizeFetch(
    name: SecretName,
    hostAllowlist: readonly string[],
    request: OutboundHttpRequest,
    placement?: CredentialPlacement,
  ): Promise<AuthorizedOutcome>;
  /**
   * Sends ONE request with a secret the CALLER MINTED placed on it (default `authorization: Bearer`), and answers a
   * SANITIZED reply built inside the Vault (status, masked statusText, allowlisted headers, a masked or dropped body),
   * never the raw one. Additive, and offered to NON-core needers only: a core needer is
   * never narrowed to what it minted. Refused (nothing sent) unless the Vault's own mint ledger says this needer wrote
   * the secret's CURRENT value: an owner's value under a matching name, a name another plugin minted and a name a
   * manifest merely declares are all refused, whatever a pattern says. The destination must be a host the needer's own
   * `network` already allows; a redirect is never followed. The needer never holds the value.
   */
  fetchMinted?(
    name: SecretName,
    request: MintedExchangeRequest,
    placement?: CredentialPlacement,
  ): Promise<MintedExchangeOutcome>;
  /**
   * Resolves `${secret:NAME}` in `env` for one ferret's child; a missing secret refuses the launch. A variable whose
   * whole value is an optional reference (`${secret?:NAME}`, {@link optionalSecretReference}) is set when the secret
   * is held and left out of the child's environment when it is not.
   */
  childEnvironment(
    ferret: FerretId,
    env: Readonly<Record<string, string>>,
    /** Refuse an Anthropic subscription credential for this launch; enforced INSIDE the sealed use path on all resolved variable values. */
    refuseSubscriptionLogin?: boolean,
    /**
     * The program this launch runs (the harness's binary). Given, each secret a reference resolves to is asked its own
     * PROGRAM limit against it, and a refused one refuses the launch (`secret_limited`, with a plain `sentence` naming the
     * secret and its limit, never a value). `''` is "could not be told": a program-limited secret then fails closed.
     * Absent: no program is checked (a plugin's own check or tool, which launches no harness).
     */
    program?: string,
  ): Promise<
    Result<
      ChildEnvironment,
      {
        readonly unknown: readonly SecretName[];
        readonly code?: 'subscription_login' | 'secret_limited';
        /** The plain sentence for `secret_limited`. */
        readonly sentence?: string;
      }
    >
  >;
  /**
   * A launch's program admission, asked AGAIN just before the harness is started, with the program that will run NOW (the
   * harness's binary read afresh). A handle admitted for a program (`childEnvironment`'s `program`) is judged for this one by
   * the same decision and the same limits, BEFORE the handle is opened: a sentence (never a value) says which secret's limit
   * refuses it; `undefined` = still fine, or nothing was admitted for this handle. `''` is "could not be told".
   * Present on the Vault's own port; a stand-in that launches nothing need not carry it.
   */
  stillAdmitted?(env: ChildEnvironment, program: string): Promise<string | undefined>;
  /**
   * {@link childEnvironment} for ONE command started for `runtime`: besides what the caller may use, the secrets that
   * runtime's profile references (`ProfileSecrets`, Runtimes' answer) are allowed, for this call only; nothing is kept,
   * so the next call is asked afresh. Present only for a plugin whose manifest declares `permissions.profileSecrets`.
   */
  childEnvironmentForRuntime?(
    runtime: string,
    env: Readonly<Record<string, string>>,
  ): Promise<Result<ChildEnvironment, { readonly unknown: readonly SecretName[] }>>;
  /**
   * "IN EVERY TERMINAL" (docs/secrets.md): the secrets the owner marked, as `NAME → value`, for the environment of ONE
   * terminal or job being opened, resolved afresh and kept by nothing. A marked secret the store no longer holds (or a
   * store that cannot be read) refuses the whole answer, naming the secret and never a value, so the open is refused.
   * Additive, and handed to Terminals ALONE (`EVERY_TERMINAL_READER`): it is the third place a value leaves the Vault, and
   * the one the owner asked for ("all terminals and process should contain it"). Absent for every other needer.
   */
  everyTerminalEnvironment?(): Promise<EveryTerminalOutcome>;
  /** Input requests: a ferret raises one, the owner answers on its card. */
  /**
   * `askedBy` is a LEAD asking for its helper's place: `ferret` is the helper whose terminal or page it is, `askedBy` the lead that
   * leads it (the caller checked that with `helperOf`). The request is bound to the helper's surface exactly as today; the card says who
   * asks; the value goes from the owner straight there. The lead may wait on it (`input_wait`, state only) and never reads the value.
   */
  raiseInput(ferret: FerretId, raise: InputRaise, askedBy?: FerretId): Promise<Result<InputRequestId, string>>;
  /**
   * May this ferret reach the owner ITSELF? Asks' one rule (`AsksApiV2.ownerReach`), handed on to the plugins that hold no Asks view (Terminals,
   * Browsers) so their "hand it to the owner" doors can ask it. Read-only, per call, never cached. Absent: the door refuses (a read that
   * cannot be made is never an allowance).
   */
  ownerReach?(ferret: FerretId): Promise<OwnerReachView>;
  /**
   * Ferretry's own ONE item for a ferret that works by itself and has nobody live above it (`AsksApiV2.passToOwner`), handed on to Terminals and
   * Browsers for the same reason as `ownerReach`. A QUESTION in words only: a value, a code or a phone approval is never asked this way.
   * Throws when it cannot be raised (the door then says what it can). Absent: the door says the sentence alone.
   */
  passToOwner?(ferret: FerretId, question: string): Promise<void>;
  cancelInput(ferret: FerretId, id: InputRequestId): Promise<void>;
  inputState(id: InputRequestId): Promise<InputRequestState | undefined>;
  /**
   * WHAT A FERRET DID TO A PAGE, told by Browsers (lead DECISIONS-2 #5; today's `loginActs.acted`, I98–I100): a ferret
   * is about to act on a page of its own, or run a page script (`script`). A sign-in's after-submit facts the ferret
   * could have steered are not kept, and a page card's lock reads it per page. Additive: absent, the kernel's
   * host-less act notes are all the lock hears (stricter, never looser).
   */
  pageActed?(ferret: FerretId, script: boolean): PageActNote;
  /**
   * A person took a ferret's page over, told by Browsers with the page's name and id: a secure paste still waiting for the
   * owner into it ends as refused (`taken_over`) at once, instead of only when someone allows it. Browsers alone is handed
   * it (any other plugin could only cancel cards with it). Additive: absent, a waiting paste is refused when it is allowed.
   */
  pageTakenOver?(ferret: FerretId, keys: readonly string[]): Promise<void>;
  /**
   * WHICH PAGE A BROWSER IDENTITY IS ON, told by Browsers (W-124 U6): the identity's key, the top frame's host, the hosts it
   * passed through and whether its address moved; keys, hosts and a time, never a path, a value or a page's text. It is
   * handed on to whichever service provides `input.saved` (Accounts), which learns which identity a sign-in lives in.
   * Browsers alone is handed it. Additive: absent, nothing is told. Never throws: a report nobody takes is dropped.
   */
  pageNoticed?(report: unknown): Promise<void>;
  /**
   * A page script is about to run, anywhere on the machine (today's `RuleSignInGrants.running`): until the returned
   * call, every page card counts as scripted. Memory only: a restart ends every script.
   */
  scriptRunning?(): () => void;
  /**
   * A page script ran on `host`, or on a page whose origin could not be read (`undefined`: it may have been any)
   * (today's `RuleSignInGrants.scriptedOn`): every page on that site counts as scripted from now on.
   */
  scriptedOn?(host: string | undefined): void;
  /**
   * An OPEN input card's target key as the DAEMON saw it (never the agent's word), for a 2FA seed set up from that card
   * (today's `InputRequestService.cardTarget`): Accounts saves it only to an account that signs in there. `undefined`:
   * no such open card. Additive.
   */
  cardTarget?(requestId: string): { readonly matchKey?: string; readonly observedDigest?: string } | undefined;
  /**
   * Whether this ferret has an input card the owner has not answered yet: a yes or no, never a card, a field or a
   * value. It is one of the reads behind the ferret-level owner hold Accounts answers for the Warden (a move would
   * kill the pane the owner is about to type into). Additive, and handed to Accounts alone: any other needer is
   * handed none, so no one else learns which ferret has a card open.
   */
  inputOpen?(ferret: FerretId): boolean;
  /**
   * "USE IT NOW" (today's `InputRequestService.useNow`): the owner just saved a 2FA seed with a passkey from this OPEN
   * code card, so the Vault types the new key's first code into that card through every check a "Use code from Ferretry"
   * tap gets, against `observedDigest` (the card as the owner saw it). Whether it was typed; never the code. Additive.
   */
  useNow?(
    requestId: string,
    use: {
      readonly account: string;
      readonly factor: string;
      readonly observedDigest: string;
      readonly submit?: boolean;
      readonly actor: { readonly kind: 'host' } | { readonly kind: 'device'; readonly deviceId: string };
    },
  ): Promise<boolean>;
  /**
   * APPROVE ON YOUR PHONE, the reads Accounts' approval makes (docs/input-requests.md). Additive and optional, and
   * ABSENT for every needer but Accounts: the Vault owns the `input.targets` adapters and the sign-in lock, and an
   * approval looks at them only through these. An absent member means no approval is raised (fail closed).
   *
   * The push number the ferret's page `key` shows now, read in the page's own queue from a provider's own challenge
   * view only, never an element a ferret points at. Nothing: no such page, or the target cannot read one.
   */
  pushNumber?(
    ferret: FerretId,
    key: string,
  ): Promise<{ readonly pageId: string; readonly read: PushNumberRead } | undefined>;
  /** What the input bridge observes at the ferret's terminal `key` (its prompt line and program); never its screen. */
  observeTerminal?(ferret: FerretId, key: string): Promise<ObserveResult>;
  /**
   * DEVICE CODES (W3-2): the ferret's terminal `key` as the daemon sees it now, its screen and the program the KERNEL proved in
   * front of it (absent when nothing is proved). Handed to Accounts alone and only to read a device code the program printed; the
   * text is never published. Nothing: no such terminal, or the adapter cannot read one.
   */
  terminalLook?(
    ferret: FerretId,
    key: string,
  ): Promise<{ readonly program?: string; readonly screen: string } | undefined>;
  /**
   * Whether the ferret could have steered a surface of `kind` (today's `LoginObserver.tainted`): for a page, it ran a
   * page script in this session; or it acted on that kind of surface at or after `since` (ms; unreadable counts as acted).
   */
  tainted?(ferret: FerretId, kind: 'browser' | 'terminal', since: number): boolean;
  /**
   * A ferret's `push: true` raise on a request tool (Browsers' `browser_request_input`): handed to whichever service
   * provides `input.phone-approval` (Accounts). Refused with {@link PHONE_APPROVAL_UNAVAILABLE} while none is bound.
   * Present only for the plugins whose tools carry the raise; the ferret is the CALLER's credential, never a body.
   */
  raisePhoneApproval?(
    ferret: FerretId,
    ask: PhoneApprovalAsk,
    askedBy?: FerretId,
  ): Promise<Result<PhoneApprovalAgentView, string>>;
  /**
   * SECURE COPY (docs/secure-copy.md). Additive, optional and present for Accounts and the trusted core callers (which are
   * handed the Vault's full reach), and ABSENT for every other needer: the Vault owns the
   * child runner and the masking registry, so a copy reaches both only through these two members. An absent member means
   * no copy is captured (fail closed).
   *
   * Runs `command` with NO shell, in `cwd`, with an allowlisted environment (no admin token, none of the daemon's own
   * secrets), stdin closed, a timeout and a byte cap, and answers its raw output ONCE, to the service that seals it.
   * Never a log line, never an error message: the caller masks before anyone else sees a byte.
   */
  captureCommand?(spec: SecureCopyCommand): Promise<SecureCopyCommandOutcome>;
  /**
   * The masking registry (`EphemeralValues`), for a secure copy: from `hold` on, `value` is masked as `marker` in every
   * read of the ferret's surfaces, the owner's transcript and the journal, until `until` (epoch milliseconds); `retime`
   * brings the end of every hold of `marker` forward. Neither returns a value.
   */
  maskCopy?: {
    hold(ferret: FerretId, value: string, marker: string, until: number): void;
    retime(ferret: FerretId, marker: string, until: number): void;
    /**
     * A copy was PASTED INTO A TERMINAL: `value` stays masked as `marker` in that ferret's reads for the life of its session
     * (the scrollback the terminal keeps), not for the copy's own life. A later `retime` of `marker` does not shorten it.
     */
    holdScrollback(ferret: FerretId, value: string, marker: string): boolean;
    /**
     * Whether this ferret already keeps as many DIFFERENT copies masked in scrollback as it may, and `marker` is not one of
     * them: a mask is never dropped while its value can still be read, so a new paste is refused instead.
     */
    scrollbackFull(ferret: FerretId, marker: string): boolean;
  };
}

export const VaultPort = definePort<VaultApi>('vault');

/** The set of secret names changed (never a value). A wake-up. */
export const SecretsChanged = defineEvent('vault.secrets-changed', z.strictObject({ generation: z.number().int() }));

/** A hold began or ended on a target; the guard generation moved. A wake-up; the truth is `OutputGuard`. */
export const HoldsChanged = defineEvent(
  'vault.holds-changed',
  z.strictObject({ target: z.strictObject({ kind: z.string(), key: z.string() }), generation: z.number().int() }),
);
export type HoldsChangedPayload = { readonly target: TargetRef; readonly generation: number };
