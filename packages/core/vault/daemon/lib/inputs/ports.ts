import type {
  AccountList,
  CopyMeta,
  CopyName,
  CopyOrigin,
  LoginEntryId,
  LoginFieldRole,
  SignInChoiceContext,
  TwoFactorId,
} from './borrowed.ts';
import type {
  AgendaId,
  InputActor,
  InputAuditDetail,
  InputAuditEvent,
  InputEvent,
  InputFieldElement,
  InputRequest,
} from './wire.ts';
import type { InputShot, InputTarget, InputTargetFacts } from '../../../contract/index.ts';
import type { ClearJob, ClearOutcome, SignInWay } from '../../../contract/index.ts';

/**
 * THE SEAMS THE INPUT-REQUEST SERVICE STANDS ON (docs/input-requests.md).
 *
 * Nothing here has a place to put a value except the `text` {@link InputTargetPort.type} is handed, which is
 * the one write; every other port is told ids, names, states and flags.
 */

/** A program proved through the owner's own profile: its name and the store file it runs. */
export interface ProfileProgram {
  readonly name: string;
  readonly path: string;
}

export type ObserveResult =
  | {
      readonly ok: true;
      readonly facts: InputTargetFacts;
      /** Every name the surface is known by (its key and its id), so a quarantine holds whichever a reader uses. */
      readonly names?: readonly string[];
      /**
       * The terminal's foreground runs a code program (`CODE_PROGRAMS`) from an executable this account cannot
       * replace: the only way an echo-off prompt may stay a one-time code. The daemon's own, never on the wire.
       */
      readonly codeProgram?: true;
      /**
       * The page is not on the machine's shared browser profile (a secure ferret's throwaway page): no saved sign-in is offered,
       * typed by name, or filled on it. Set by the browser from the page's profile scope; the owner's own typing still works.
       */
      readonly noSavedSignIns?: true;
      /** A re-find only: several elements could be the field, so these facts are what the card SHOWS and are never typed into. */
      readonly ambiguous?: true;
      /**
       * A program every process of the foreground group runs, proved ONLY through the owner's own Nix profile, and
       * one no root-controlled folder holds and no password or code program. The daemon's own, never on the wire:
       * only a secure-copy rule the owner allowed for it reads it (`allowProfileTargets`).
       */
      readonly profileProgram?: ProfileProgram;
    }
  | {
      readonly ok: false;
      readonly reason: 'target_gone' | 'unsupported';
      /** A fixed sentence the ferret is told when the target refuses it in words (a secret's scope it may not use). */
      readonly sentence?: string;
    };

/**
 * What came of the one write. `target_gone` and `target_changed` mean NOTHING was written. `uncertain` means the
 * write was attempted and did not complete cleanly: the value may be in the terminal, so the request ends and
 * is never retried. Only a write asked to `reprove` (a standing rule's terminal fill) answers the last two:
 * `guard_refused`, nothing written because tmux's own guard refused after a look that matched the card's facts; and
 * `reader_changed`, the value went in but the reader the kernel proved no longer led the terminal before Enter, so it may
 * be with another program (handled as `uncertain`).
 */
export type TypeResult = 'typed' | 'target_gone' | 'target_changed' | 'uncertain' | 'guard_refused' | 'reader_changed';

/** A field as the target needs it to find where a value goes: its id and, on a page, the element the agent named. */
export interface InputTargetField {
  readonly id: string;
  readonly element?: InputFieldElement;
}

/** One value to type, by the field it goes into. The only place a value crosses a port. */
export interface InputFieldValue {
  readonly field: string;
  readonly text: string;
}

/**
 * Looks at, and types into, the surface a request names. The daemon observes; the agent never states a fact.
 * A reusable seam: anything that must put a value the owner supplied into a terminal or a page field goes
 * through it, so the binding check below runs for every such write.
 */
export interface InputTargetPort {
  /**
   * What is at the target right now, for these fields. A terminal answers pane proof, foreground program, echo
   * and the cursor row; a page answers its origin and, per field, the element the browser resolved.
   */
  observe(sessionId: string, target: InputTarget, fields: readonly InputTargetField[]): Promise<ObserveResult>;
  /**
   * The target the card showed (`expected`), found AGAIN after it changed under the card: a page whose field was
   * re-rendered as a new node, a terminal that redrew its prompt. A page looks for the same field (the agent's
   * pointer, else the one visible look-alike); a terminal is simply looked at again. It never types, and whether
   * what it found may take the card's place is the service's decision (`input-requests/rebind.ts`). Absent: a
   * changed target is only ever a failed check.
   */
  refind?(
    sessionId: string,
    target: InputTarget,
    fields: readonly InputTargetField[],
    expected: InputTargetFacts,
  ): Promise<ObserveResult>;
  /**
   * The values, each into its own field in order, with Enter after the last when `submit`. `expected` is what
   * the card showed: an adapter that finds anything about the target different (the pane, the foreground
   * program, echo, the prompt, the page's document, a field's element) writes nothing and answers
   * `target_changed`, or `target_gone` when it cannot find it.
   */
  type(
    sessionId: string,
    target: InputTarget,
    values: readonly InputFieldValue[],
    submit: boolean,
    expected: InputTargetFacts,
    /** The card kept a code visible only because a code program was proved: the write proves it again, or refuses. */
    options?: TypeOptions,
  ): Promise<TypeResult>;
  /** A picture of where the values go, for the owner's card, taken before anything is typed; nothing when none can be had. */
  shoot?(sessionId: string, target: InputTarget, facts: InputTargetFacts): Promise<InputShot | undefined>;
  /** The document a session's page shows now (a page target only), or nothing when it cannot be told. */
  document?(sessionId: string, key: string): Promise<string | undefined>;
  /**
   * The dummy probe (a page target only; lock.ts): types a throwaway value into the named password fields, looks for
   * it in every read of the page and empties them again. `aborted` for anything but a clean run. Never a terminal.
   */
  probe?(
    sessionId: string,
    target: InputTarget,
    facts: InputTargetFacts,
    fieldIds: readonly string[],
  ): Promise<'hidden' | 'shown' | 'aborted'>;
  /**
   * Before a grant fill's page hold ends (a page target only): empties each typed password field that STILL holds a value
   * (same document, node still connected, not empty), and says what it found: `cleared`, `moved` (none holds one) or
   * `unknown`. No value is sent: only which nodes (`sign-in-grants/clear.ts`).
   */
  clear?(sessionId: string, target: InputTarget, job: ClearJob): Promise<ClearOutcome>;
}

/**
 * A terminal's own adapter: one prompt, so one value, in ONE write of `text` with Enter appended when
 * `submit`, in a single command. The router ({@link InputTargetRouter}) adapts it to {@link InputTargetPort}.
 */
export interface TerminalInputTargetPort {
  observe(sessionId: string, target: InputTarget): Promise<ObserveResult>;
  type(
    sessionId: string,
    target: InputTarget,
    text: string,
    submit: boolean,
    expected: InputTargetFacts,
    options?: TypeOptions,
  ): Promise<TypeResult>;
}

/** What a write must prove again, beyond the facts the card was drawn from. */
export interface TypeOptions {
  /** A code program (`ObserveResult.codeProgram`) must still hold the terminal, or nothing is typed. */
  readonly codeProgram?: boolean;
  /**
   * A rule pasted into this profile program (`ObserveResult.profileProgram`): the same name AND the same store file
   * must still hold the terminal, so the file the log names is the one typed into.
   */
  readonly profileProgram?: ProfileProgram;
  /**
   * A grant fill types a password into a page: before the first value goes in, the browser arms (its own `inputArm`
   * call) a `pagehide` listener in an isolated world of each password field's frame that empties every password input
   * when the page is hidden (the back/forward cache would otherwise keep the value). Arming fails or is refused (an
   * older worker): nothing is typed. `try` (an owner's value Ferretry does not submit, held while the page shows that
   * document): armed if it can be, typed either way, and {@link armed} is told which.
   */
  readonly armClear?: boolean | 'try';
  /** With `armClear: 'try'`: whether the pagehide clear was armed before the first key. */
  readonly armed?: (armed: boolean) => void;
  /**
   * A grant fill: whether it may still go ahead, asked synchronously INSIDE the target's own turn (the page's queue, or
   * just before the terminal's guarded write), right before arming and right before the first key. `false`: nothing is
   * typed (`target_changed`). A write that waited in the page's queue behind the ferret's acts is asked again there.
   */
  readonly proceed?: () => boolean;
  /**
   * A standing rule's terminal fill (secrev-1301 M1): the value goes in WITHOUT Enter, then the kernel proves again that
   * the same setuid process still leads the foreground group, still the same program, echo off, line mode, and only
   * then is Enter sent (a line-mode reader can't read the value before it). A reader that changed answers
   * `reader_changed` (the line is erased); a guard that refuses answers `guard_refused`, never a plain `target_changed`.
   */
  readonly reprove?: boolean;
  /**
   * A secure paste's takeover check, asked INSIDE the target's own turn (the page's queue) right before the write, after
   * every other check. A sentence refuses: nothing is typed and the target answers `guard_refused`. It exists because a
   * person can take a page over while the write waits its turn, and nothing the Vault looked at earlier can see that.
   */
  readonly refuse?: () => Promise<string | undefined>;
  /**
   * A secure copy saved as a NEW secret from a page: the host the copy was read on (`host[:port]`, lowercase). The secret store
   * writes it as the new secret's only host limit in the same turn as the value, before it, and refuses the save when it
   * cannot (docs/secure-copy.md › The source host). Absent: a copy from a command or a replaced value, which gets none.
   */
  readonly limitToHost?: string;
  /** With {@link limitToHost}: told the sentence when the limit could not be set, and so nothing was saved (never a value). */
  readonly notSaved?: (sentence: string) => void;
  /**
   * A sealed paste's protection, installed from INSIDE the target's own write turn after every check that can refuse and
   * before the first byte: `origins` are the document and frame origins the target reports now (empty for a terminal). It
   * throws when it cannot protect, and the target then types nothing.
   */
  readonly protect?: (where: { readonly origins: readonly string[] }) => void;
}

/** The title of the card of a paste: the card says by it that nothing is typed, so the words and the buttons the owner is told of follow it. */
export const PASTE_TITLE = 'Wants to paste a secure copy';

/** The card the owner answers. The daemon words the title and ask; the agent's prompt rides as `prompt` only. */
/** The title of a sign-in's card: the one wording the adapter knows a sign-in by, with no name, address or id in it. */
export const SIGN_IN_TITLE = 'A ferret signs in';

export interface InputCard {
  readonly requestId: string;
  readonly title: string;
  readonly ask: string;
  readonly prompt: string;
  readonly blocking: boolean;
  readonly expiresAt: string;
  readonly chain?: AgendaId;
  /** Which card of the request this is: 0 for the first, one more each time a card is raised again (a code that did not go through). */
  readonly generation?: number;
}

export type InputCardResult =
  | { readonly ok: true; readonly id: AgendaId }
  | { readonly ok: false; readonly message: string };

/** The agenda, as the input service needs it: raise a `kind: 'input'` card, close it when the request ends. */
export interface InputAgendaPort {
  raise(sessionId: string, card: InputCard): Promise<InputCardResult>;
  /** Resolve the card as the daemon's own act; never throws for a card that is already gone. */
  close(sessionId: string, id: AgendaId, note: string): Promise<void>;
  /** The agent's prompt stored on the open card, so a restart can rebuild its request; nothing when there is no such card. */
  promptOf(sessionId: string, id: AgendaId): Promise<string | undefined>;
  /**
   * Adds one line of the daemon's own above the card's context (the card as raised, so the agent's prompt stays where a
   * restart reads it). A daemon edit, so the card buzzes as any raise does once it is the owner's to answer. Total.
   */
  note?(sessionId: string, id: AgendaId, card: Pick<InputCard, 'prompt' | 'chain'>, line: string): Promise<void>;
  /**
   * Puts a plain sentence for the OWNER on the agenda that belongs to no input card (Ferretry stopped asking for codes and
   * the owner must take the page). `key` makes it once per act. Total: never rejects.
   */
  handOver?(sessionId: string, key: string, line: string): Promise<void>;
}

/** Tells the raising agent its request ended, in plain words with no value. Total: never rejects. */
export interface InputAgentNotifier {
  /**
   * `followUp` names a SECOND thing told about a card that was already told of (a rejected code's new card, the stop):
   * each follow-up is its own message, so the one told when the card ended is never mistaken for it.
   */
  tell(sessionId: string, agendaId: AgendaId, message: string, followUp?: string): Promise<void>;
}

/** The session journal: ids and states only (`InputEvent`). `history` and `quarantines` are replayed on start. */
export interface InputJournal {
  /** `request`: the request as it stands, so a store that keeps the request itself (not only events) can. */
  publish(sessionId: string, event: InputEvent, request?: InputRequest): Promise<void>;
  /**
   * Every session's requests, read in ONE pass (each event carries its `sessionId`). `replay` says whether a request
   * in that state, expiring then, can still come back: one that cannot is not looked up on its card.
   */
  history(replay: (state: InputEvent['state'], expiresAt: string) => boolean): Promise<readonly InputEvent[]>;
}

export interface InputAuditEntry {
  readonly event: InputAuditEvent;
  readonly sessionId: string;
  readonly actor: InputActor | { readonly kind: 'agent' } | { readonly kind: 'daemon' };
  /** Absent for an act that belongs to no request (the owner ending a quarantine). */
  readonly requestId?: string;
  readonly detail: InputAuditDetail;
}

/** A typed value kept in a saved login from a card: the KEPT record `fy secret set` writes, by name only. */
export interface InputSaveAuditEntry {
  readonly sessionId: string;
  readonly requestId: string;
  readonly actor: InputActor;
  readonly entry: LoginEntryId;
  readonly field: Exclude<LoginFieldRole, 'totp'>;
}

export interface InputAudit {
  record(entry: InputAuditEntry): Promise<void>;
  /** The owner saved a typed value to a saved login: kept, like every change to the secret store. */
  saved(entry: InputSaveAuditEntry): Promise<void>;
  /** A secure copy was pasted into the secret store under `name`: kept, like `fy secret set`. */
  stored(entry: InputStoreAuditEntry): Promise<void>;
}

export interface InputStoreAuditEntry {
  readonly sessionId: string;
  readonly requestId: string;
  readonly actor: InputActor;
  readonly name: string;
  /** The name held a value before: the paste replaced it. */
  readonly replaced: boolean;
  /** Where it was filed when that is not the machine (never a value), and the site the copy came from (a host, never a URL). */
  readonly scope?: 'project' | 'ferret';
  readonly scopeId?: string;
  readonly from?: string;
  /** The write was cut off: the store may or may not hold the copy now. */
  readonly uncertain?: true;
}

/**
 * SAVED LOGINS, as the input service needs them. `fill` is the USE BOUNDARY: the value it answers is typed
 * into the request's target and goes nowhere else — not into a request, an event, an audit entry, a result
 * or an error. Every other method answers names, labels and flags.
 */
export interface InputLoginPort {
  /**
   * THE WAY KEPT for a sign-in's exact start (names only, parsed): none when the provider has none, keeps none or answers
   * something unreadable. Never rejects, so a way that cannot be had is never an error in a sign-in. Optional: a store with no
   * ways learns and keeps nothing.
   */
  way?(start: string): Promise<SignInWay | undefined>;
  /** Keeps the way a sign-in at its start was seen to take: addresses and kinds only, never a value. */
  keepWay?(way: SignInWay): Promise<void>;
  /** A saved credential was successfully typed: proved target facts only, never values. Optional fact reporting. */
  delivered?(id: LoginEntryId, facts: InputTargetFacts, nowMs: number): Promise<void>;
  /**
   * A sign-in run that WORKED had its account saved: the page is signed in at this host (names and times only). Sent once for
   * each host the save covers, after the save went through; `at` is the moment the run ended. Optional and additive: a provider
   * that refuses it changes nothing for the owner.
   */
  signedIn?(report: {
    readonly account: LoginEntryId;
    readonly page: string;
    readonly lifetime: string;
    readonly host: string;
    readonly at: string;
  }): Promise<void>;
  /**
   * Every account and every sign-in, as the owner's listing shows them (names, places, methods, which fields exist and
   * the facts the daemon saw; never a value). Rejects when the store cannot tell.
   */
  listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>>;
  /**
   * The value an entry's field types: the username, the password, or the 2FA code for `nowMs` from the key `factor`
   * names (which must be the entry's and hold a seed), else from its first key in offer order. Rejects for a missing one.
   */
  fill(
    id: LoginEntryId,
    role: LoginFieldRole,
    nowMs: number,
    options?: { readonly factor?: TwoFactorId },
  ): Promise<string>;
  /**
   * Keeps typed values in an entry in ONE change: a new entry labelled `label` matching `match`, or the
   * existing one (its label kept, `match` added). The username and password of one card go together. The
   * whole read-merge-write runs under the store-wide lock, so concurrent saves and edits never lose one. `mode`, the
   * owner's "New account" or "Update", is checked under that lock (`LoginDirectory.saveFields`).
   */
  save(
    id: LoginEntryId,
    label: string,
    match: string | undefined,
    fields: { readonly username?: string; readonly password?: string },
    mode?: 'new' | 'update',
    /** Who the page is signing in, as the ferret typed it: an update into an account that is not them is refused. */
    pageUsername?: string,
  ): Promise<void>;
}

/**
 * WHO IS ASKING, for the order of a sign-in card: the calling session's board project and folder and the defaults the
 * owner set. Answered from what the daemon knows of the session, never from the raise; nothing in it makes a sign-in a
 * match, it only orders the ones the daemon matched.
 */
export interface InputChoicePort {
  of(sessionId: string): Promise<Omit<SignInChoiceContext, 'hint'>>;
}

export interface InputClock {
  now(): number;
}

export interface InputIds {
  requestId(): string;
}

/** Sessions that exist now. */
export interface InputSessionDirectory {
  /** The session is gone or has finished (completed, failed or stopped): nothing it was given is held for it any more. */
  ended(sessionId: string): Promise<boolean>;
  /** Every session with a journal, for restore. */
  all(): Promise<readonly string[]>;
}

/** Lets a wait end early or at its limit; the daemon's wall-clock timer, a fake in tests. */
export interface InputTimers {
  after(milliseconds: number): Promise<void>;
}

/** Who is acting on a request: the raising agent, or the owner (host, or a paired device) over a named carrier. */
export type InputCaller =
  | { readonly kind: 'agent'; readonly sessionId: string }
  | {
      readonly kind: 'owner';
      readonly actor: InputActor;
      readonly carrier: 'loopback' | 'direct' | 'relay';
    };

/**
 * Secure copies (docs/secure-copy.md), as a paste needs them. `open` is the second place a value leaves this
 * port set, beside {@link InputTargetPort.type}'s `text`: it is called once per write, after every check that
 * can refuse without typing, and its answer goes only to `type`.
 */
export interface InputSealedPort {
  /** What the daemon recorded about a live copy of this session, or nothing: never the value. */
  describe(sessionId: string, name: CopyName): CopyMeta | undefined;
  /**
   * The live copy's value, for the one write; nothing once it was discarded or expired, and nothing when `capturedAt` is
   * given and the copy now under that name was captured at another instant: a card is for ONE capture, never for
   * whatever value happens to hold its name by the time the owner allows it.
   */
  open(sessionId: string, name: CopyName, capturedAt?: string): string | undefined;
  /** A paste of it was typed into `target` (a count: the protection was installed by {@link protect}, before the write). */
  used(sessionId: string, name: CopyName, target: InputTarget): void;
  /**
   * Installs the protection a paste needs (a terminal's scrollback kept masked, a page's origins kept closed) from inside the
   * target's own write turn, before any byte can land. THROWS when it cannot, with a sentence: then nothing is typed.
   */
  protect(
    sessionId: string,
    name: CopyName,
    target: InputTarget,
    where: { readonly origins: readonly string[] },
    /** The capture the card is for: the protection is for THAT capture, never for whatever holds the name now. */
    capturedAt?: string,
  ): void;
  /**
   * A sentence when this paste may not go to `target` now (a person has taken the page over), or nothing. Asked when the
   * paste is raised and again right before the write. Absent: no check, as for a daemon that knows no takeover.
   */
  refusal?(sessionId: string, name: CopyName, target: InputTarget): Promise<string | undefined>;
}

/**
 * The owner's pre-approval rules, as a paste asks them: the rule that allows this paste is RESERVED (its count
 * taken) synchronously, so two pastes can never both spend a rule's last use. Matched on what the daemon saw.
 */
export interface InputPasteRules {
  /** `profile`: the name of a program proved only through the owner's profile (`ObserveResult.profileProgram`). */
  reserve(sessionId: string, from: CopyOrigin, facts: InputTargetFacts, profile?: string): string | undefined;
  /** The paste a rule was reserved for was not typed: its use is given back. */
  release(ruleId: string): void;
  /** It was typed. */
  spent(ruleId: string): void;
}
