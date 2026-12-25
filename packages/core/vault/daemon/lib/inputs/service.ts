import type { FinishOptions } from './finish-options.ts';
import { agentControlRefusal, ApiError } from '@ferretry/kernel/contract';
import {
  type AccountId,
  type AccountKey,
  type CopyMeta,
  copyHandle,
  factorAskWords,
  fillRoleFor,
  type GrantMissReason,
  LOGIN_PASSWORD_MIN_LENGTH,
  LOGIN_USERNAME_MAX_LENGTH,
  type LoginEntryId,
  type PushSubject,
  placeKeys,
  type SignInChoiceContext,
  type SignInId,
  type TwoFactorId,
} from './borrowed.ts';
import { clipAtWord, clipLines, ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { type AgendaId, MAX_AGENDA_TITLE_LENGTH } from './wire.ts';
import {
  codeTargetProblem,
  INPUT_BROWSER_HOLD_SECONDS,
  INPUT_DEFAULT_EXPIRY_SECONDS,
  INPUT_MAX_CHECK_FAILURES,
  INPUT_MAX_REDACTION_SECONDS,
  INPUT_MAX_PENDING_PER_FERRET,
  INPUT_MAX_RAISES_PER_HOUR,
  INPUT_MAX_REBINDS,
  INPUT_PROMPT_MAX_LENGTH,
  INPUT_QUARANTINE_SECONDS,
  type InputFieldRaise,
  type InputRaise,
  type InputSensitivity,
  type InputShot,
  type InputTarget,
  type InputTargetFacts,
  strongestSensitivity,
  pageHostOf,
} from '../../../contract/index.ts';
import {
  INPUT_ERROR_CODES,
  INPUT_JOURNAL_EVENT_TYPES,
  INPUT_CODE_HIDDEN_NOTICE,
  INPUT_PLAIN_VALUE_NOTICE,
  INPUT_SINGLE_FIELD_ID,
  type InputActor,
  type InputAgentView,
  type InputAuditDetail,
  type InputAuditEvent,
  type InputDeliverBody,
  type InputDeliverResult,
  type InputEvent,
  type InputReason,
  type InputRequest,
  type InputRequestField,
  type InputRisk,
  inputRaiseFields,
  inputValueProblem,
  observerByOf,
  savedRolesOf,
  unpadInputValue,
  worstRisk,
} from './wire.ts';
import { LoginEntryError, type LoginFieldValues } from './borrowed.ts';
import type { ClearJob, ClearOutcome } from '../../../contract/index.ts';
import { clearJobOf } from './borrowed-grants.ts';
import type { GrantReservation } from './borrowed-grants.ts';
import { type GrantMatch, type GrantSighting, matchSignInGrant, type SignInGrant } from './borrowed-grants.ts';
import type { ScriptedOriginsView, SignInGrantSource } from './borrowed-grants.ts';
import { grantStops, mergeScriptedOrigins, scriptedSince } from './borrowed-grants.ts';
import { digestFacts } from './digest.ts';
import { CODE_REJECTION_LIMIT, CodeRejections } from './code-rejections.ts';
import type { EphemeralValues } from './ephemeral-values.ts';
import { InputRequestError } from './errors.ts';
import { barredFromLoginPassword, FIELD_LABELS, pickedOnPage } from './field-kinds.ts';
import { lookAlike, matchable, passwordTarget, spellsPassword } from './lock.ts';
import { identityOf, type LoginDelivery, type LoginObserver, placeOf } from './login-observer.ts';
import type {
  InputAgendaPort,
  InputAgentNotifier,
  InputAudit,
  InputCaller,
  InputChoicePort,
  InputCard,
  InputClock,
  InputFieldValue,
  InputIds,
  InputJournal,
  InputLoginPort,
  InputPasteRules,
  InputSealedPort,
  InputSessionDirectory,
  InputTargetField,
  InputTargetPort,
  InputTimers,
  ObserveResult,
  ProfileProgram,
  TypeResult,
} from './ports.ts';
import { PASTE_TITLE } from './ports.ts';
import { actionOriginsOf, bindingOf, mayRebind, replacedAsShown, sameSignIn } from './rebind.ts';
import {
  codeCardKeys,
  type SavedListing,
  savedForFields,
  signInOfAt,
  shortHost,
  someoneElse,
  targetMatchKey,
} from './saved-logins.ts';
import { SessionLock } from './session-lock.ts';

/**
 * THE INPUT REQUEST SERVICE (docs/input-requests.md): an agent stuck at a password prompt raises a request;
 * the owner, and only the owner, types the value; the daemon checks the target is still what the card
 * showed and types it once.
 *
 * ## THE VALUE'S WHOLE LIFE IS ONE CALL
 *
 * `deliver` unpads the value, checks it, holds it in {@link EphemeralValues} (so a read racing the write
 * is already masked), hands it to {@link InputTargetPort.type} and lets go. It is never stored in a
 * request, a delivery record, a journal event, an audit entry, a log line or an error message: every
 * port besides `type` is told ids, states, names and flags.
 *
 * ## THE WRITE IS RECORDED BEFORE IT HAPPENS
 *
 * The journal gets a `delivering` event (the delivery id, no value) before `type` is called, and if that
 * cannot be recorded nothing is typed. A restart that finds `delivering` as a request's last word cannot
 * know whether the value landed, so it ends the request as interrupted and never types again. A write that
 * did not complete cleanly (`uncertain`) ends the request the same way instead of reopening it.
 *
 * ## ONE TURN AT A TIME PER SESSION
 *
 * Raising (observe, capacity, surface), an agent's keystrokes and closes (through {@link exclusive}) and the
 * secure write each run under the session's {@link SessionLock}, so admission cannot overbook a pane or the
 * capacity, and an agent's send cannot slip in between the last check and the write.
 *
 * ## THE REQUEST LIVES IN RAM
 *
 * The journal holds ids and states, so a restart brings a pending request back and re-observes its target
 * before Send is allowed again. What was observed is never persisted, and what is shown to the owner of it
 * (the prompt line, the program's argv) passes the redactor first.
 */

const HOUR_MS = 3_600_000;
const WAIT_CEILING_MS = 600_000;
const FACT_TEXT_LIMIT = 200;
const COMM_TEXT_LIMIT = 64;
const HIDDEN_PROMPT = '[hidden: part of a value typed here is on this line]';
/** How long an unsubmitted page password may sit in its field before the clear: its own fact, never a read barrier. */
const CLEAR_UNSUBMITTED_MS = INPUT_QUARANTINE_SECONDS * 1000;
/** How long after it would have expired a restart still brings an ended request back for `input_wait` (an hour). */
const FINISHED_KEPT_MS = HOUR_MS;

/** What the ferret reads when a request ended and Ferretry cannot say whether the value was typed. */
const OUTCOME_UNKNOWN_AGENT_NOTE =
  "Outcome unknown: the owner's value may have been typed, and Ferretry did not record how this ended. Read the target before you act; raise a fresh request if you still need a value.";

const FINAL = new Set<InputRequest['state']>(['delivered', 'refused', 'expired', 'cancelled']);

const TITLES = {
  secret: 'Needs a secret',
  private: 'Needs a private value',
  code: 'Needs a code',
  plain: 'Needs an answer',
} as const;
const LOGIN_TITLE = 'Needs a login';
/** The longest a chain is counted: a login is a few steps, not a loop. */
const MAX_STEP = 16;

/** Who moved a page a card waits on: `site` (its own redraw or redirect) or `ferret` (it acted, or this could not be told). */
export type PageMovedBy = 'site' | 'ferret';

interface Held {
  request: InputRequest;
  /** The lead that asked on behalf of this ferret (a helper's place), if any: it may wait on the request, state only. */
  askedBy?: string;
  /** The card's own words as raised (never a value), for the one item and the lead's message when the ferret works by itself. */
  ask?: string;
  /** Whether the card blocks its ferret (how urgent the owner's item is). */
  blocking?: boolean;
  /** The card as Ferretry's own item was made of it (set once the owner is really needed): what an expiry tells the lead. */
  reached?: { readonly card: InputCard; readonly id: AgendaId };
  /**
   * What the FERRET reads while a grant fills its card on its own (secrev-1282b F1): the request as it stood when the
   * attempt began. A fill passes through states a card no grant was about never shows (`delivering`, a longer lock)
   * and may still be refused at its last check, so until the request really ends the ferret reads the card as it was.
   */
  agentSees?: InputRequest;
  /** Every name the terminal was seen under (its key and its id). */
  names: readonly string[];
  checkFailures: number;
  /** Times the target changed under the card and was found again, so the card was redrawn instead of failing. */
  rebinds: number;
  /** Which target the card is for (`rebind.ts`): a sighting with this binding may redraw the card. Absent: none may. */
  binding?: string;
  /** The document a page's card was raised on: a card redrawn onto another one says so. */
  raisedOn?: string;
  /** Where the page's forms sent what is typed when the card was raised (`actionOriginsOf`): a card redrawn onto others says so. */
  raisedActions?: string;
  /**
   * Who moved the page since the card was raised, noted when a Send found it on another document
   * ({@link InputRequestService.pageMovedBy}): the site's own redraw or redirect, or a ferret. Once `ferret`, always.
   */
  movedBy?: PageMovedBy;
  /** Where a secure copy was saved, as the ferret is told once it is (the secret's name and place; never a value). */
  saved?: string;
  /** The card’s title as raised, so a fresh card for a code the site did not accept reads the same. */
  readonly title?: string;
  /** The target's key for saved logins (`sudo@studio-box`), from what the DAEMON saw; never from the agent. */
  matchKey?: string;
  /** The browser said this page has no shared profile (secure mode): no saved sign-in is offered, typed by name or filled on it. */
  noSavedSignIns?: true;
  /**
   * The account (or `si_…`) the ferret said it expects. It can only order the sign-ins the daemon matched here
   * (`chosenSignIn`): one it names is the primary, "Ferret chose this"; one matched nowhere here is only tagged.
   */
  readonly hint?: string;
  /**
   * The username the ferret typed into this page's identifier field before the card was raised (typed-identities.ts),
   * taken AT RAISE so the card never changes under the owner. The ferret's word only: it removes a one-tap and pre-fills
   * the owner's editable username under "Save as"; it never chooses or fills an account.
   */
  readonly typedUsername?: string;
  /** Every `deliveryId` seen and what came of it, so a retry gets the first outcome and never types twice. */
  readonly deliveries: Map<string, Promise<InputDeliverResult>>;
  readonly waiters: Set<() => void>;
  /** `outcome_unknown` once the request ended with its outcome unknown: the one reason the ferret's view carries. */
  reason?: InputReason;
  /** A page's fields as a picture, taken at raise before anything was typed: the owner's card only, RAM only. */
  shot?: InputShot;
  /** The `code` fields the daemon saw going into a password (`observedAs`): handled as `secret` from then on. */
  readonly upgraded: Set<string>;
  /** A rule matched this card only through a program from the owner's profile: what the write and the log name. */
  pastedInto?: ProfileProgram;
  /**
   * A Use-automatically rule met a form it has never filled and the owner is asked ONCE, on the picture (W1-12c): the
   * sign-in and the form's identity, as the DAEMON saw them. Cleared when the owner says yes (the form is then kept as
   * seen) or the request ends. RAM only.
   */
  formAsk?: { readonly signIn: SignInId; readonly identity: string };
}

/**
 * A page's names in a grant's clear job. Terminals and pages share one namespace there, so a page's names carry a
 * mark no surface key can start with: a clear on page "app" never touches terminal "app".
 */
const PAGE_MARK = '~page:';
const pageName = (name: string): string => `${PAGE_MARK}${name}`;

/** The names a grant's clear job on a request's target takes: its key and up to three more it was seen under, a page's marked. */
function holdNames(request: InputRequest, seenNames: readonly string[] | undefined): readonly string[] {
  const surfaceNames = [...new Set([request.target.key, ...(seenNames ?? [])])].slice(0, 4);
  return request.target.kind === 'page' ? surfaceNames.map(pageName) : surfaceNames;
}

/** How long before a grant fill's cleanup deadline its clear runs. */
const CLEAR_LEAD_MS = 2_000;

/** Who a ferret that works by itself is, from facts the program holds (never the ferret's own words). */
interface InputByItself {
  /** Its callsign, not its session id. */
  readonly name?: string;
  /** The title of the owner's job it serves (its focus card), when it has one. */
  readonly job?: string;
}

export interface InputRequestServiceDependencies {
  /**
   * Whether this ferret works by itself (Asks' one rule: mode auto, with or without a lead, or one that cannot be read). `undefined` is the
   * owner's own ferret: its card is worded as ever. A ferret by itself gets the SAME card in Ferretry's words: Ferretry asks, naming the
   * ferret and the job it serves. The value goes to its place exactly as today.
   */
  readonly byItself?: (sessionId: string) => Promise<InputByItself | undefined>;
  /** A ferret's callsign for the card's words (the lead that asked for a helper's place); absent or unknown: "a lead". */
  readonly nameOf?: (sessionId: string) => Promise<string | undefined>;
  readonly target: InputTargetPort;
  readonly agenda: InputAgendaPort;
  readonly notifier: InputAgentNotifier;
  readonly journal: InputJournal;
  readonly audit: InputAudit;
  readonly clock: InputClock;
  readonly ids: InputIds;
  readonly timers: InputTimers;
  readonly sessions: InputSessionDirectory;
  readonly values: EphemeralValues;
  /** Masks every known secret and every just-typed value in text shown to the owner; rejects when it cannot. */
  readonly redact: (text: string) => Promise<string>;
  /** Saved logins: offered on the card, typed by name, and kept by "Save as". Absent: none are offered. */
  readonly logins?: InputLoginPort;
  /** The session's project, folder and the owner's defaults, which order the saved logins a card offers. Absent: none. */
  readonly choice?: InputChoicePort;
  /** This machine's host name, for a terminal target's key (`sudo@<host>`). */
  readonly hostName?: string;
  /** Who a page is signing in, as the ferret typed it (typed-identities.ts). Absent: never known. */
  readonly identities?: {
    at(sessionId: string, pageId: string, host: string | undefined): string | undefined;
    /** A password went into the page: the sign-in moved on, so who it was signing in is no longer known. */
    cleared?(sessionId: string, pageId: string): void;
  };
  /** Secure copies a paste types from (docs/secure-copy.md). Absent: a paste is refused. */
  readonly sealed?: InputSealedPort;
  /** The owner's pre-approval rules. Absent: every paste waits for the owner. */
  readonly rules?: InputPasteRules;
  /**
   * Sign-ins the owner approved in advance with a standing rule (`sign-in-grants`): a card a rule covers is filled under
   * it after every check holds again. Absent, or not `enabled()`: every sign-in waits for the owner.
   */
  readonly grants?: SignInGrantSource;
  /**
   * Where page scripts ran across the machine, as Browsers tells Vault (`VaultApi.scriptedOn`, `MachineScripts`): read
   * by a page card's lock beside the grants' own view, either one making the card `scripted` (I98).
   */
  readonly scripts?: { scriptedOrigins(): ScriptedOriginsView };
  /**
   * Asks the phone's buzz to look at the session's board again, with no edit to it: a card raised quiet that a standing
   * rule did not fill after all must buzz like any raise, while its words stay byte-identical to a card no rule was
   * ever about (a ferret reads its own agenda). Absent: such a card buzzes at the next board change or sweep.
   */
  readonly rebuzz?: (sessionId: string) => Promise<void>;
  /**
   * Told about every value typed into a terminal or a page, once it landed: the facts a saved login keeps
   * (docs/input-requests.md, "Login recipes") come only from here, and so does whether a code Ferretry made went
   * through (`codeTyped`). Absent: no facts are kept.
   */
  readonly observer?: Pick<LoginObserver, 'delivered' | 'tainted' | 'shown'> &
    Partial<Pick<LoginObserver, 'codeTyped' | 'pageSteer'>>;
}

const instant = (ms: number): string => new Date(ms).toISOString();

/** The target key a card offers saved accounts for, set from the latest sighting, or cleared when it names none. */
function rekey(held: Held, matchKey: string | undefined, noSavedSignIns: boolean): void {
  if (matchKey === undefined) delete held.matchKey;
  else held.matchKey = matchKey;
  if (noSavedSignIns) held.noSavedSignIns = true;
  else delete held.noSavedSignIns;
}

/** What a card offers from a store that cannot be read: nothing, and the owner can still type. */
const NO_ACCOUNTS: SavedListing = { accounts: [], signIns: [] };

const isFinal = (request: InputRequest): boolean => FINAL.has(request.state);

function groupBySession<T extends { readonly sessionId: string }>(events: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const event of events) {
    const list = grouped.get(event.sessionId);
    if (list === undefined) grouped.set(event.sessionId, [event]);
    else list.push(event);
  }
  return grouped;
}

export class InputRequestService {
  private readonly held = new Map<string, Held>();
  /** Codes the sites refused, by the PLACE the daemon saw (saved or typed alike): times only, never a code. */
  private readonly rejections = new CodeRejections();
  /**
   * What a card being raised is about, by request id, while `agenda.raise` runs: the card's push is made INSIDE that
   * raise (the deadline push, buzz.ts), before the request is held, so `pushSubjectOf` must already know it.
   */
  private readonly raising = new Map<string, { readonly sessionId: string; readonly subject: PushSubject }>();
  private readonly raises = new Map<string, number[]>();
  /** Requests being filled under a grant or a rule right now: their cards do not buzz (`quietCard`). */
  private readonly quiet = new Set<string>();
  private readonly lock = new SessionLock();

  constructor(private readonly deps: InputRequestServiceDependencies) {}

  /** Vault's port uses the request id; the agent tool's view uses its card id. */
  async raiseForFerret(sessionId: string, raise: InputRaise, askedBy?: string): Promise<string> {
    const view = await this.raise(sessionId, raise, askedBy);
    const held = this.byCard(sessionId, view.id);
    if (held === undefined) throw new InputRequestError('not_found', 'no such input request');
    return held.request.id;
  }

  /** The port exposes only the state, never the owner form or its binding facts. */
  async requestState(requestId: string): Promise<InputRequest['state'] | undefined> {
    await this.sweep();
    return this.held.get(requestId)?.request.state;
  }

  /** Cancelling a card is owner-only, before even sweeping or looking up the request (I240, I44). */
  async cancelForFerret(_sessionId: string, _requestId: string): Promise<void> {
    throw new InputRequestError('forbidden', 'only the owner may cancel an input request');
  }

  /** The agent raises. Nothing in `raise` was observed; everything in the answer and the card was. */
  async raise(sessionId: string, raise: InputRaise, askedBy?: string): Promise<InputAgentView> {
    guardFields(raise.target, inputRaiseFields(raise));
    if (raise.target.kind === 'secret' && raise.source === undefined)
      throw new InputRequestError(
        'bad_request',
        'the secret store takes only a secure copy, by secure.paste; the owner adds other secrets in Settings',
      );
    if (raise.source !== undefined && inputRaiseFields(raise).length !== 1)
      throw new InputRequestError('bad_request', 'a paste fills one field: raise it with one field');
    await this.sweep();
    return await this.lock.run(sessionId, async () => {
      if (raise.source === undefined) return await this.admit(sessionId, raise, raise.target, undefined, askedBy);
      // A paste is always a secret, whatever the agent said: the value is one it must not see.
      const copy = this.describeCopy(sessionId, raise.source.name);
      const refused = await this.deps.sealed?.refusal?.(sessionId, raise.source.name, raise.target);
      if (refused !== undefined) throw new InputRequestError('conflict', refused, 'taken_over');
      const secret: InputRaise =
        raise.fields === undefined
          ? { ...raise, sensitivity: 'secret' }
          : { ...raise, fields: raise.fields.map(field => ({ ...field, sensitivity: 'secret' as const })) };
      return await this.admit(sessionId, secret, raise.target, copy, askedBy);
    });
  }

  /** A live copy of this session, or a refusal the agent can act on. */
  private describeCopy(sessionId: string, name: string): CopyMeta {
    const copy = this.deps.sealed?.describe(sessionId, name);
    if (copy === undefined)
      throw new InputRequestError(
        'not_found',
        `there is no live copy named ${copyHandle(name)} in this session; capture it with secure.copy first`,
      );
    return copy;
  }

  /** Runs `work` while no other raise, agent keystroke, close or secure write runs in this session. */
  async exclusive<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    return await this.lock.run(sessionId, work);
  }

  private async admit(
    sessionId: string,
    raise: InputRaise,
    target: InputTarget,
    copy?: CopyMeta,
    askedBy?: string,
  ): Promise<InputAgentView> {
    const now = this.deps.clock.now();
    this.guardRate(sessionId, target, now);
    const raised = inputRaiseFields(raise);
    const seen = await this.deps.target.observe(sessionId, target, raised.map(pointerOf));
    if (!seen.ok) {
      throw new InputRequestError(
        seen.reason === 'target_gone' ? 'not_found' : 'bad_request',
        seen.reason === 'target_gone'
          ? `there is no ${target.kind} named ${target.key} in this session, or a field you named is not on it`
          : (seen.sentence ?? 'that target cannot take an input request'),
      );
    }
    // A place that took three refused codes in ten minutes is asked for NOTHING until the window ends: every raise at it
    // is refused, whatever sensitivity the ferret names (a code box it calls a secret is still the same place), before
    // any picture, projection or card.
    const matchKey = this.matchKeyOf(seen);
    const place = this.placeOf(target.kind, matchKey);
    if (this.rejections.stopped(place, now)) throw new InputRequestError('conflict', codeStopSentence(place, false));
    const shown = await this.project(sessionId, seen.facts);
    const expiresAt = instant(now + (raise.expiresInSeconds ?? INPUT_DEFAULT_EXPIRY_SECONDS) * 1000);
    const requestId = this.deps.ids.requestId();
    // A code aimed at a password is a secret (observedAs): what the card, the lock, the mask and the journal all use.
    const upgraded = new Set<string>();
    const fields = observedAs(
      raised.map(cardField),
      seen.facts,
      upgraded,
      raise.prompt,
      seen.codeProgram === true,
      this.pageSteered(sessionId, seen.facts, instant(now)),
    );
    const sensitivity = strongestSensitivity(fields);
    // A page is pictured now, before the owner is asked and long before anything is typed into it.
    const shot =
      seen.facts.kind === 'page'
        ? await this.deps.target.shoot?.(sessionId, target, seen.facts).catch(() => undefined)
        : undefined;
    const step = raise.chain === undefined ? undefined : this.stepAfter(sessionId, raise.chain);
    const title =
      copy === undefined
        ? ((await this.codeTitle(sessionId, fields, matchKey, raise.secretHint, raise.factor)) ?? titleOf(fields))
        : PASTE_TITLE;
    // A paste a rule covers is reserved BEFORE the card is raised, so the card can be raised quiet: it is filled and
    // closed at once, and must not buzz the owner's phone for the moment it was open (`quietCard`).
    const ruleId =
      copy === undefined ? undefined : this.ruleFor(sessionId, copy, seen.facts, fields, seen.profileProgram);
    const likely = copy === undefined ? this.likelyGrants(sessionId, target, matchKey, now) : [];
    if (ruleId !== undefined || likely.length > 0) this.quiet.add(requestId);
    try {
      return await this.present(sessionId, raise, target, {
        requestId,
        now,
        seen,
        shown,
        expiresAt,
        fields,
        sensitivity,
        shot,
        step,
        matchKey,
        title,
        upgraded,
        ...(copy === undefined ? {} : { copy }),
        ...(ruleId === undefined ? {} : { ruleId }),
        ...(askedBy === undefined ? {} : { askedBy }),
      });
    } finally {
      this.quiet.delete(requestId);
    }
  }

  /** The rest of a raise, once what the card says is decided: the card, the journal, the record and any fill in advance. */
  private async present(
    sessionId: string,
    raise: InputRaise,
    target: InputTarget,
    raised: {
      readonly requestId: string;
      readonly now: number;
      readonly seen: Extract<ObserveResult, { readonly ok: true }>;
      readonly shown: InputTargetFacts;
      readonly expiresAt: string;
      readonly fields: InputRequestField[];
      readonly sensitivity: InputSensitivity;
      readonly shot: InputShot | undefined;
      readonly step: number | undefined;
      readonly matchKey: string | undefined;
      readonly title: string;
      readonly upgraded: Set<string>;
      readonly copy?: CopyMeta;
      readonly ruleId?: string;
      readonly askedBy?: string;
    },
  ): Promise<InputAgentView> {
    const { requestId, now, seen, shown, expiresAt, fields, sensitivity, shot, step, matchKey, title, upgraded, copy } =
      raised;
    let ruleId = raised.ruleId;
    // Raised for the owner (not quiet): a ferret that works by itself is then told to its lead, and Ferretry's own item stands.
    const quietAtRaise = this.quiet.has(requestId);
    const said = await this.inItsWords(
      sessionId,
      title,
      copy === undefined ? askOf(shown, fields) : pasteAskOf(copy, shown),
      raised.askedBy,
    );
    const askLine = said.ask;
    try {
      this.raising.set(requestId, { sessionId, subject: sensitivity === 'code' ? 'one-time-code' : 'other' });
      const card = await this.deps.agenda
        .raise(sessionId, {
          requestId,
          title: said.title,
          ask: askLine,
          prompt: raise.prompt,
          blocking: raise.blocking ?? sensitivity === 'secret',
          expiresAt,
          ...(raise.chain === undefined ? {} : { chain: raise.chain }),
          ...(raised.askedBy === undefined ? {} : { askedBy: raised.askedBy }),
        })
        .finally(() => this.raising.delete(requestId));
      if (!card.ok) throw new InputRequestError('unavailable', card.message);
      const request: InputRequest = {
        id: requestId,
        sessionId,
        agendaItemId: card.id,
        ...(copy === undefined
          ? {}
          : {
              source: {
                kind: 'sealed' as const,
                name: copy.name,
                from: copy.from,
                length: copy.length,
                capturedAt: copy.capturedAt,
              },
            }),
        target: raise.target,
        prompt: raise.prompt,
        sensitivity,
        fields,
        submit: raise.submit,
        raisedAt: instant(now),
        expiresAt,
        ...(raise.chain === undefined ? {} : { chain: raise.chain }),
        ...(step === undefined ? {} : { step }),
        observed: shown,
        risk: pasteRisk(worstRisk(fields.map(field => field.risk)), copy),
        observedDigest: digestFacts(seen.facts),
        ...(shot === undefined ? {} : { pictured: true as const }),
        state: 'pending',
      };
      try {
        await this.journal(request, 'requested');
      } catch {
        await this.deps.agenda.close(sessionId, card.id, 'Input request could not be recorded.');
        throw new InputRequestError(
          'unavailable',
          'Ferretry could not record the request, so it did not ask the owner',
        );
      }
      const held: Held = {
        request,
        ...(raised.askedBy === undefined ? {} : { askedBy: raised.askedBy }),
        ask: askLine,
        blocking: raise.blocking ?? sensitivity === 'secret',
        names: [target.key, ...(seen.names ?? [])],
        checkFailures: 0,
        rebinds: 0,
        binding: bindingOf(seen.facts),
        title,
        ...(seen.facts.kind === 'page'
          ? { raisedOn: seen.facts.navigationId, raisedActions: actionOriginsOf(seen.facts) }
          : {}),
        ...(matchKey === undefined ? {} : { matchKey }),
        ...(seen.noSavedSignIns === true ? { noSavedSignIns: true as const } : {}),
        ...(raise.secretHint === undefined ? {} : { hint: raise.secretHint }),
        ...(await this.redactedTypedUsername(sessionId, seen.facts, matchKey)),
        deliveries: new Map(),
        waiters: new Set(),
        ...(shot === undefined ? {} : { shot }),
        upgraded,
      };
      this.held.set(requestId, held);
      this.noteRaise(sessionId, now);
      await this.record(request, 'input.requested', { kind: 'agent' }, this.auditOf(request));
      if (ruleId !== undefined) {
        const reserved = ruleId;
        ruleId = undefined;
        await this.underRule(held, reserved, seen.facts, raise.submit, seen.profileProgram);
      } else if (copy === undefined) await this.underGrant(held, seen.facts, raise.submit);
      if (!quietAtRaise) await this.reachOwner(held);
      return this.view(held);
    } finally {
      // A rule reserved for a card that was never raised or held is given back: nothing was typed under it.
      if (ruleId !== undefined) this.deps.rules?.release(ruleId);
    }
  }

  /**
   * A paste the owner approved IN ADVANCE: delivered now, under the rule, still as one guarded write with the
   * card raised, audited and closed so it shows in the log. Runs inside the raise's turn of the session lock.
   * Only a target that hides what is typed is pasted unasked. A use is given back only when NOTHING may have
   * been typed; an uncertain write spends it.
   */
  private async underRule(
    held: Held,
    ruleId: string,
    facts: InputTargetFacts,
    submit: InputRaise['submit'],
    profile?: ProfileProgram,
  ): Promise<void> {
    // With no proved program, only the owner's profile could have matched: the write and the log name it.
    if (facts.kind === 'terminal' && facts.program === undefined && profile !== undefined) held.pastedInto = profile;
    const body: InputDeliverBody = {
      deliveryId: crypto.randomUUID(),
      observedDigest: held.request.observedDigest ?? '',
      sealed: true,
      submit: submit === 'owner-default',
    };
    let written = false;
    try {
      await this.attempt(held, body, { kind: 'rule', ruleId }, typed => {
        written = typed === 'typed' || typed === 'uncertain' || typed === 'reader_changed';
      });
      this.deps.rules?.spent(ruleId);
    } catch {
      if (written) this.deps.rules?.spent(ruleId);
      else this.deps.rules?.release(ruleId);
      // The card stays for the owner: it is no longer quiet, and the daemon's edit makes it buzz as any raise does.
      await this.unquiet(held, RULE_MISS_CONTEXT_LINE);
    }
  }

  /**
   * The owner's pre-approval rule a paste may go out under, RESERVED now (before its card is raised) so the card can be
   * raised quiet. Only a target that hides what is typed, and only what a rule may paste unasked (`ruleMayPaste`).
   */
  private ruleFor(
    sessionId: string,
    copy: CopyMeta,
    facts: InputTargetFacts,
    fields: readonly InputRequestField[],
    profile: ProfileProgram | undefined,
  ): string | undefined {
    if (!hidesTyping(facts) || !ruleMayPaste(copy, facts, fields)) return undefined;
    return this.deps.rules?.reserve(sessionId, copy.from, facts, profile?.name);
  }

  /**
   * While a request is being filled under a pre-approval rule, its card is QUIET: it is raised and
   * closed at once, so the push its raise would make (an input card's deadline push fires the moment it is raised) must
   * not buzz the owner's phone. A fill that does not happen clears it, and the card then pushes as any raise does.
   * Daemon-side only: the card on the wire is unchanged.
   */
  quietCard(sessionId: string, requestId: string): boolean {
    if (!this.quiet.has(requestId)) return false;
    const raising = this.raising.get(requestId);
    const held = this.held.get(requestId);
    return (raising?.sessionId ?? held?.request.sessionId) === sessionId;
  }

  /** The grants of this session whose pinned keys hold this target's key: in force first, the soonest to expire first. */
  private grantsAt(
    sessionId: string,
    matchKey: string | undefined,
    grants: SignInGrantSource | undefined = this.deps.grants,
  ): readonly SignInGrant[] {
    if (grants === undefined || matchKey === undefined || !grants.enabled()) return [];
    const here = grants.of(sessionId).filter(grant => grant.pins.placeKeys.includes(matchKey));
    return [...here.filter(grant => grant.state === 'in-force'), ...here.filter(grant => grant.state !== 'in-force')];
  }

  /**
   * The grants about this target that may fill it: in force, or one whose sign-in attempt in this session is still open
   * (a later step continues on the use it spent). Any: the card is raised quiet, and the fill decides after.
   */
  private likelyGrants(
    sessionId: string,
    target: InputTarget,
    matchKey: string | undefined,
    now: number,
  ): readonly SignInGrant[] {
    if (target.kind === 'secret') return [];
    const ledger = this.deps.grants?.ledger;
    return this.grantsAt(sessionId, matchKey).filter(
      grant =>
        grant.expiresAt > now &&
        (grant.state === 'in-force' ||
          (grant.state === 'used-up' && ledger?.joinable(grant.id, sessionId, now) === true)),
    );
  }

  /**
   * A SIGN-IN THE OWNER APPROVED IN ADVANCE, with a standing rule (docs/input-requests.md, "Standing rule
   * fills"): filled now, under the grant, as one guarded write with the card raised, audited and
   * closed so it shows in the history. Runs inside the raise's turn of the session lock, after the card is held.
   *
   * The shared matcher runs here on the raise's facts and again in {@link attempt} on the facts looked at before the
   * write (a standing rule's stored proof and pinned facts are checked again first); every check holds or nothing is
   * typed. A miss leaves the card for the owner with `preapproval` saying which grant did not apply and why (the owner's
   * view only), and suspends a rule when the miss says so. A use is spent synchronously by the one
   * ledger; it is given back only when nothing may have been typed. Total: a fill that cannot be tried is a normal card.
   */
  private async underGrant(held: Held, facts: InputTargetFacts, submit: InputRaise['submit']): Promise<void> {
    // Bound once for the whole fill: reserve, write and settle all happen on one instance, whatever Accounts does meanwhile.
    const grants = this.deps.grants?.bound?.() ?? this.deps.grants;
    const { sessionId } = held.request;
    const here = this.grantsAt(sessionId, held.matchKey, grants);
    // A card raised quiet whose grant ended (revoked, expired) while it was raised is the owner's again, at once. A
    // ferret reads its agenda, and must learn nothing about a rule.
    if (grants === undefined || here.length === 0) return await this.unquiet(held, undefined);
    let chosen: SignInGrant | undefined;
    try {
      const decided = await this.decideGrant(held, facts, here, grants);
      chosen = decided.grant;
      if (!decided.ok) {
        // A Use-automatically rule on a form it has never filled: the card asks ONCE, on the picture (W1-12c).
        const identity = facts.kind === 'page' ? identityOf(facts, placeOf(facts, held.matchKey) ?? '') : undefined;
        if (decided.reason === 'form-unseen' && decided.grant.source === 'rule' && identity !== undefined)
          held.formAsk = { signIn: decided.grant.signIn, identity };
        return await this.grantMissed(held, decided.grant, decided.reason, decided.misses);
      }
      const { grant, match, reservation, project } = decided;
      // The grants tried before this one are carried to whatever this one comes to (R3, C24): a fill still suspends a
      // rule its own miss suspends.
      const before = decided.misses;
      const actor = actorOf(grant);
      if (actor === undefined) {
        grants.ledger.release(reservation);
        return await this.grantMissed(held, grant, undefined, before);
      }
      const body: InputDeliverBody = {
        deliveryId: crypto.randomUUID(),
        observedDigest: held.request.observedDigest ?? '',
        entry: match.account,
        signIn: grant.signIn,
        ...(match.factor !== undefined && match.fills.includes('totp') ? { factor: match.factor } : {}),
        // Under a grant nobody else could press Send: Enter goes after the last value unless the ferret submits itself.
        submit: submit !== 'agent',
      };
      let written = false;
      // The form a fill pins for its field set; a rule's join-only code step pins nothing.
      let identity: string | undefined = match.joinOnly === true ? undefined : match.identity;
      const settle = (): void => {
        if (grants.ledger.spent(reservation, identity)) grants.used(grant, this.deps.clock.now(), sessionId);
      };
      // The ferret reads the card as it stood until the request really ends (a fill, or the card back for the owner).
      held.agentSees = held.request;
      try {
        await this.attempt(
          held,
          body,
          actor,
          typed => {
            written = typed === 'typed' || typed === 'uncertain' || typed === 'reader_changed';
            if (typed === 'typed') held.request = { ...held.request, preapproval: preapprovalOf(grant, 'filled') };
          },
          {
            recheck: async seen => {
              // A standing rule's stored proof and pinned facts, checked again offline (a failure suspends it).
              const verdict = await grants.verify(grant);
              if (!verdict.ok)
                throw verdict.reason === undefined ? new GrantUnchecked() : new GrantMissed(verdict.reason);
              // The grant as it stands NOW (a revoke, an expiry or a stop since the raise counts), on the facts just seen.
              const now = grants.of(sessionId).find(each => each.id === grant.id);
              if (now === undefined) throw new GrantMissed('expired');
              const again = await this.matchAgain(held, seen, now, grants);
              if (!again.ok) throw new GrantMissed(again.reason);
              identity = again.joinOnly === true ? undefined : again.identity;
            },
            held: () => {
              // Synchronous, with nothing awaited before the write: a revoke, an expiry, a stop or a suspension, a
              // narrowing that took a role away, or a page script on a rule's places since the last look ends it here.
              const at = this.deps.clock.now();
              const now = grants.of(sessionId).find(each => each.id === grant.id);
              return (
                // Accounts was turned off, restarted or replaced since the source was bound: it is not asked again.
                grants.current?.() !== false &&
                now !== undefined &&
                now.state !== 'stopped' &&
                now.expiresAt > at &&
                !this.scriptedUnderRule(now) &&
                grants.holds(now, { sessionId, project, roles: match.fills, now: at })
              );
            },
            typed: (job, holdMs) => this.clearBeforeHoldEnds(held, grant, grants, job, holdMs),
            uncertain: async because => await grants.stopped(grant, because).catch(() => undefined),
          },
        );
        settle();
        await this.stopMisses(before);
      } catch (error) {
        if (written) settle();
        else {
          grants.ledger.release(reservation);
        }
        delete held.agentSees;
        await this.grantMissed(held, grant, error instanceof GrantMissed ? error.reason : undefined, before);
      } finally {
        delete held.agentSees;
      }
    } catch {
      // A fill that could not be tried leaves the owner's card as it is.
      if (chosen !== undefined) await this.grantMissed(held, chosen, undefined).catch(() => undefined);
      else await this.unquiet(held, undefined);
    }
  }

  /**
   * Whether the Vault's own record of page scripts bars a standing rule on a page right now: an agent script is running
   * anywhere, or one ran on the rule's login domains (or somewhere unreadable) since the rule was approved. The last
   * check before the write, whatever the source says: Accounts' own record is RAM, and is empty after it was off or a
   * plugin restart. A terminal rule is not about page scripts.
   */
  private scriptedUnderRule(grant: SignInGrant): boolean {
    if (grant.source !== 'rule' || grant.surface !== 'page') return false;
    const machine = this.deps.scripts?.scriptedOrigins();
    return (
      machine !== undefined &&
      (machine.running === true || scriptedSince(machine, grant.pins.placeKeys, grant.approvedAt))
    );
  }

  /**
   * Which grant fills this card: the first in force (soonest to expire) that the matcher passes and the ledger has a use
   * and room for; else the misses, in that order, so a grant spent, stopped or suspended still says why.
   */
  private async decideGrant(
    held: Held,
    facts: InputTargetFacts,
    here: readonly SignInGrant[],
    grants: SignInGrantSource,
  ): Promise<
    | {
        readonly ok: true;
        readonly grant: SignInGrant;
        readonly match: Extract<GrantMatch, { readonly ok: true }>;
        readonly reservation: GrantReservation;
        readonly project: string | undefined;
        /** The grants tried before this one, and why each missed. */
        readonly misses: readonly GrantMiss[];
      }
    | {
        readonly ok: false;
        readonly grant: SignInGrant;
        readonly reason: GrantMissReason | undefined;
        readonly misses: readonly GrantMiss[];
      }
  > {
    const first = here[0] as SignInGrant;
    const seen = await this.sightingOf(held, facts, held.request.fields, here, grants);
    // Accounts that can't be read: a rule says nothing, and is not suspended for it.
    if (seen === undefined) return { ok: false, grant: first, reason: undefined, misses: [] };
    const misses: GrantMiss[] = [];
    for (const grant of here) {
      const match = matchSignInGrant(grant, seen, grants.ledger.pinned(grant.id));
      if (!match.ok) {
        misses.push({ grant, reason: match.reason });
        continue;
      }
      const reservation = grants.ledger.reserve(
        {
          id: grant.id,
          signIn: grant.signIn,
          remaining: grant.remaining,
          ...(grant.source === 'rule' ? { codeJoinsPassword: true } : {}),
        },
        held.request.sessionId,
        match.fills,
        match.fieldSet,
        seen.now,
        {
          place: seen.matchKey,
          ...(facts.kind === 'page' ? { pageId: facts.pageId, navigationId: facts.navigationId } : {}),
          // The ferret did nothing to the session's pages since then (reads and waits are no acts).
          untouchedSince: (at: number) => !this.tainted(held.request.sessionId, at),
        },
      );
      if (typeof reservation !== 'string')
        return { ok: true, grant, match, reservation, project: seen.project, misses: [...misses] };
      misses.push({ grant, reason: reservation });
    }
    // `here` is never empty, so every grant that did not fill left its miss.
    const reported = misses[0] as GrantMiss;
    return { ok: false, ...reported, misses };
  }

  /** The matcher again at the write, on the facts just looked at, with the accounts read again. */
  private async matchAgain(
    held: Held,
    looked: Extract<ObserveResult, { readonly ok: true }>,
    grant: SignInGrant,
    grants: SignInGrantSource,
  ): Promise<GrantMatch> {
    const { request } = held;
    // A copy of the upgrades: the write's own `observedAs` records them; this only reads what the fields are now.
    const fields = observedAs(
      request.fields,
      looked.facts,
      new Set(held.upgraded),
      request.prompt,
      looked.codeProgram === true,
      this.pageSteered(request.sessionId, looked.facts, request.raisedAt),
    );
    const seen = await this.sightingOf(held, looked.facts, fields, [grant], grants);
    if (seen === undefined) return { ok: false, reason: 'sign-in-gone' };
    return matchSignInGrant(grant, seen, grants.ledger.pinned(grant.id));
  }

  /**
   * What the matcher reads: the daemon's facts, the accounts and their keys now, whether the ferret ran a script in this
   * session, where any session ran one on the machine, and the session's stamped project.
   */
  private async sightingOf(
    held: Held,
    facts: InputTargetFacts,
    fields: readonly InputRequestField[],
    grants: readonly SignInGrant[],
    source: SignInGrantSource,
  ): Promise<GrantSighting | undefined> {
    const listing = await this.listingOf(held);
    if (listing === undefined) return undefined;
    const accounts = new Set(
      grants.flatMap(grant => listing.signIns.filter(each => each.id === grant.signIn).map(each => each.account)),
    );
    const keys = new Map<AccountId, AccountKey>();
    for (const account of accounts) {
      const key = await source.keyOf(account);
      if (key !== undefined) keys.set(account, key);
    }
    const { sessionId } = held.request;
    const project = grants.some(grant => grant.scope?.kind === 'project')
      ? await source.projectOf(sessionId).catch(() => undefined)
      : undefined;
    return {
      sessionId,
      facts,
      matchKey: held.matchKey,
      // A secret the page says is a payment or code field is no sign-in's password: the matcher never covers a `private` value.
      fields: fields.map(field =>
        barredFromLoginPassword(facts, field) ? { ...field, sensitivity: 'private' as const } : field,
      ),
      listing,
      keys,
      // Any page script the ferret EVER ran in this session: stricter than "on this document".
      scripted: this.tainted(sessionId, Number.POSITIVE_INFINITY),
      // The source's own account and the Vault's (Browsers' reports, which outlive a plugin restart): a script that ran
      // while Accounts was off or restarting is still a script that ran.
      scriptedOrigins: mergeScriptedOrigins(source.scriptedOrigins(), this.deps.scripts?.scriptedOrigins()),
      ...(project === undefined ? {} : { project }),
      ...(held.hint === undefined ? {} : { hint: held.hint }),
      now: this.deps.clock.now(),
    };
  }

  /**
   * A grant did not fill this card: it stays for the owner, who reads which grant did not apply and why (their view
   * only), and the card is no longer quiet. Every grant tried whose miss suspends it (a rule) is stopped. Audited, never a value. A request that already ended (an uncertain write) says nothing more.
   *
   * What the FERRET reads stays as it would be without the grant: a rule's miss adds nothing at all, so its agenda is
   * byte-identical to a sign-in no rule was ever about, and the card is only made to buzz again.
   */
  private async grantMissed(
    held: Held,
    grant: SignInGrant,
    reason: GrantMissReason | undefined,
    misses: readonly GrantMiss[] = [],
  ): Promise<void> {
    if (held.request.state !== 'pending') {
      this.quiet.delete(held.request.id);
      await this.stopMisses(misses);
      return;
    }
    const shown = grant;
    held.request = { ...held.request, preapproval: preapprovalOf(shown, 'did-not-apply', reason) };
    await this.stopMisses([...misses, { grant, reason }]);
    await this.record(
      held.request,
      'input.requested',
      { kind: 'daemon' },
      {
        ...this.auditOf(held.request),
        preapproval: 'did-not-apply',
        ...(shown.rule === undefined
          ? {}
          : { by: 'rule' as const, signInRule: shown.rule.id, revision: shown.rule.revision }),
        ...(reason === undefined ? {} : { because: reason }),
      },
    );
    await this.unquiet(held, undefined);
  }

  /** Suspends every grant whose miss suspends it (a rule), each once. */
  private async stopMisses(
    misses: readonly { readonly grant: SignInGrant; readonly reason: GrantMissReason | undefined }[],
  ): Promise<void> {
    const stopping = misses.filter(
      (each, index, all): each is { readonly grant: SignInGrant; readonly reason: GrantMissReason } =>
        each.reason !== undefined &&
        grantStops(each.grant, each.reason) &&
        all.findIndex(other => other.grant.id === each.grant.id) === index,
    );
    for (const each of stopping) await this.deps.grants?.stopped(each.grant, each.reason);
  }

  /**
   * A card for a ferret that works by itself is worded as FERRETRY'S: "Ferretry asks for Willow, working on <job>: …", with the ferret's
   * callsign in the title. Only what the program knows is named (never the ferret's own words, which stay under "The agent says"). The
   * owner's own ferret gets its words unchanged. A paste keeps its fixed title (its words are matched on).
   */
  private async inItsWords(
    sessionId: string,
    title: string,
    ask: string,
    askedBy?: string,
  ): Promise<{ title: string; ask: string }> {
    const by = await this.deps.byItself?.(sessionId).catch((): InputByItself => ({}));
    // A lead that asks for its helper's place says so on the card, whoever the helper is: Ferretry's words, with both named.
    const lead =
      askedBy === undefined ? undefined : ((await this.deps.nameOf?.(askedBy).catch(() => undefined)) ?? 'a lead');
    if (by === undefined && lead === undefined) return { title, ask };
    if (by === undefined) {
      const helper = (await this.deps.nameOf?.(sessionId).catch(() => undefined)) ?? 'its helper';
      return { title, ask: `Ferretry asks for ${helper}, at the request of its lead ${lead ?? 'a lead'}: ${ask}` };
    }
    // The callsign as a title names it (`Willow`); a missing name, a placeholder or a session id is "A ferret", never an id.
    const shown = ferretInTitle(by.name);
    const who = shown === 'A ferret' ? 'a ferret' : shown;
    // The job as the owner reads a card: `&F12` (the app shows it with its title), never "card F12".
    const job =
      by.job === undefined || by.job === ''
        ? ''
        : `, working on ${by.job.replace(/^card ([BFIC][1-9][0-9]*)$/u, '&$1')}`;
    const need = /^(Needs|Wants) (.*)$/u.exec(title);
    const named =
      need === null || title === PASTE_TITLE ? title : `${shown} ${(need[1] ?? '').toLowerCase()} ${need[2] ?? ''}`;
    const asker = lead === undefined ? '' : `, at the request of its lead ${lead}`;
    return { title: named, ask: `Ferretry asks for ${who}${asker}${job}: ${ask}` };
  }

  /**
   * THE OWNER IS REALLY NEEDED for this card (nothing filled it): a ferret that works by itself is made Ferretry's own item and its lead is
   * told (the port decides who works by itself). Only after a rule or grant has had its turn, so a sign-in the owner already allowed is
   * filled with no item and no message. Total: the card is raised either way, so the value still goes straight to its place.
   */
  private async reachOwner(held: Held): Promise<void> {
    const { request } = held;
    if (request.state !== 'pending' || held.ask === undefined) return;
    const card = {
      requestId: request.id,
      title: held.title ?? 'Input request',
      ask: held.ask,
      prompt: request.prompt,
      blocking: held.blocking ?? false,
      expiresAt: request.expiresAt,
      ...(held.askedBy === undefined ? {} : { askedBy: held.askedBy }),
    };
    held.reached = { card, id: request.agendaItemId as AgendaId };
    await this.deps.agenda
      .reachOwner?.(
        request.sessionId,
        card,
        request.agendaItemId as AgendaId,
        Math.max(0, Date.parse(request.expiresAt) - this.deps.clock.now()),
      )
      .catch(() => undefined);
  }

  /**
   * A card raised quiet is the owner's to answer after all: it buzzes again. With a `line` (the same words whatever went
   * wrong: the ferret can read its own agenda), the daemon's edit to the card makes the buzz settle at once. Without one
   * (a standing rule's miss), the card is left exactly as raised and the buzz is asked to look again.
   */
  private async unquiet(held: Held, line: string | undefined): Promise<void> {
    const { request } = held;
    if (!this.quiet.delete(request.id) || request.state !== 'pending') return;
    // The rule or grant did not fill it: the owner is needed after all, so a ferret that works by itself is passed on now.
    await this.reachOwner(held);
    if (line === undefined) {
      await this.deps.rebuzz?.(request.sessionId).catch(() => undefined);
      return;
    }
    await this.deps.agenda
      .note?.(
        request.sessionId,
        request.agendaItemId,
        { prompt: request.prompt, ...(request.chain === undefined ? {} : { chain: request.chain }) },
        line,
      )
      .catch(() => undefined);
  }

  /**
   * A password a grant fill typed must not stay in its field. Shortly before the cleanup deadline `holdMs`
   * ({@link CLEAR_LEAD_MS}; submitted 5 s, unsubmitted 120 s), the browser empties any typed field that still holds a value. This takes NO hold on the
   * page (no lock after an answer): it is the field's own cleanup, apart from anyone's access. `cleared` and `unknown`
   * stop the line (`did-not-move-on`): the page didn't move on as the owner approved.
   */
  private clearBeforeHoldEnds(
    held: Held,
    grant: SignInGrant,
    grants: SignInGrantSource,
    job: ClearJob,
    holdMs: number,
  ): void {
    const { sessionId, target } = held.request;
    // The field's own cleanup only: it takes NO hold on the page, so the ferret reads it at once (no lock after an answer).
    void this.deps.timers
      .after(Math.max(0, holdMs - CLEAR_LEAD_MS))
      .then(async () => {
        const outcome: ClearOutcome =
          (await this.deps.target.clear?.(sessionId, target, job).catch(() => 'unknown' as const)) ?? 'unknown';
        if (outcome !== 'moved') await grants.stopped(grant, 'did-not-move-on');
      })
      .catch(() => undefined);
  }

  /**
   * Which step of a login a chained card is: one more than the card it follows. The card it follows must be one
   * of THIS session's input requests that this daemon holds: another session's card, an unknown one, or one from
   * before a restart is refused, so a card never claims to continue a login it is not part of.
   */
  private stepAfter(sessionId: string, chain: AgendaId): number {
    const before = this.byCard(sessionId, chain);
    if (before === undefined)
      throw new InputRequestError(
        'bad_request',
        `chain names ${chain}, which is not an input request of this session; raise this input without chain`,
      );
    return Math.min(MAX_STEP, (before.request.step ?? 1) + 1);
  }

  /** What the agent reads about its request: where it stands, never the value. Waits up to `waitMs` for a final state. */
  async agentView(sessionId: string, id: AgendaId, waitMs: number): Promise<InputAgentView> {
    await this.sweep();
    // The ferret that raised it, or the lead that asked on its behalf (state only: the view never carries a value).
    const held = this.byCard(sessionId, id) ?? this.byAsker(sessionId, id);
    if (held === undefined) throw new InputRequestError('not_found', `no input request ${id} in this session`);
    if (waitMs > 0 && !isFinal(held.request)) {
      await Promise.race([
        new Promise<void>(resolve => held.waiters.add(resolve)),
        this.deps.timers.after(Math.min(waitMs, WAIT_CEILING_MS)),
      ]);
      await this.sweep();
    }
    return this.view(held);
  }

  /** The requests still open, newest last: for one session or, with none named, for all. Owner only. */
  async list(caller: InputCaller, sessionId?: string): Promise<readonly InputRequest[]> {
    requireOwner(caller);
    await this.sweep();
    const open = [...this.held.values()]
      .filter(held => !isFinal(held.request) && (sessionId === undefined || held.request.sessionId === sessionId))
      .sort((a, b) => (a.request.raisedAt < b.request.raisedAt ? -1 : a.request.raisedAt > b.request.raisedAt ? 1 : 0));
    return await Promise.all(open.map(async held => await this.exposed(held)));
  }

  /**
   * THE OWNER SAYS YES TO A FORM'S PICTURE (`POST …/approve-form`, W1-12c): a Use-automatically rule met a form it had
   * never filled, and the card asked once on the daemon's picture of it. Yes records this form as seen (one entry in the
   * sign-in's form history, never a tap) and runs the fill again; every later fill of this form asks nothing. The page is
   * looked at again first and must still be the form the owner was shown (same digest, same identity): a page that changed
   * under the picture records nothing and fills nothing. No is nothing sent: the card stays an ordinary card. Never a value.
   */
  async approveForm(sessionId: string, requestId: string, caller: InputCaller): Promise<InputRequest> {
    requireOwner(caller);
    await this.sweep();
    const held = this.held.get(requestId);
    if (held === undefined || held.request.sessionId !== sessionId)
      throw new InputRequestError('not_found', 'no such input request');
    if (isFinal(held.request)) throw new InputRequestError('gone', `the request is already ${held.request.state}`);
    await this.lock.run(sessionId, async () => {
      const { request, formAsk } = held;
      if (request.state !== 'pending' || formAsk === undefined || request.target.kind !== 'page')
        throw new InputRequestError('conflict', 'no form is waiting for a yes on this request');
      const looked = await this.deps.target
        .observe(sessionId, request.target, request.fields.map(pointerOf))
        .catch((): ObserveResult => ({ ok: false, reason: 'target_gone' }));
      const place = looked.ok ? placeOf(looked.facts, held.matchKey) : undefined;
      if (
        !looked.ok ||
        place === undefined ||
        digestFacts(looked.facts) !== request.observedDigest ||
        identityOf(looked.facts, place) !== formAsk.identity
      )
        throw new InputRequestError('conflict', 'the page is not the form you were shown, so nothing was recorded');
      await this.deps.observer?.shown(formAsk.signIn, looked.facts, held.matchKey);
      delete held.formAsk;
      const { preapproval: _asked, ...rest } = held.request;
      held.request = rest;
      await this.underGrant(held, looked.facts, request.submit);
    });
    return await this.exposed(held);
  }

  /**
   * The owner's card looks at its target again (`POST …/observe`): the same look the Send guard takes, run on request, so
   * a card left open a while is redrawn from what the target shows NOW before anything is typed. The held facts are the
   * only thing that changes: the SAME target with something else changed is redrawn (a new picture, digest and risk),
   * which does not count against the Send's redraw budget; a target that is gone, or no longer the same, is left as it
   * was (the Send that follows refuses it and counts it, as before). Nothing is typed and nothing is counted. The
   * answer is the request as `list` shows it: facts and prompts, never a value.
   */
  async reobserve(sessionId: string, requestId: string, caller: InputCaller): Promise<InputRequest> {
    requireOwner(caller);
    await this.sweep();
    const held = this.held.get(requestId);
    if (held === undefined || held.request.sessionId !== sessionId)
      throw new InputRequestError('not_found', 'no such input request');
    if (isFinal(held.request)) throw new InputRequestError('gone', `the request is already ${held.request.state}`);
    await this.lock.run(sessionId, async () => {
      // A Send in flight (or one that ended while this waited for the lock) is not redrawn under itself.
      if (held.request.state !== 'pending') return;
      const { request } = held;
      const gone = (): ObserveResult => ({ ok: false, reason: 'target_gone' });
      const looked = await this.deps.target
        .observe(sessionId, request.target, request.fields.map(pointerOf))
        .catch(gone);
      if (looked.ok && digestFacts(looked.facts) === request.observedDigest) return;
      const again = await this.refound(held, looked).catch(gone);
      if (!again.ok || digestFacts(again.facts) === request.observedDigest) return;
      if (held.binding === undefined || !mayRebind(held.binding, again.facts) || held.rebinds >= INPUT_MAX_REBINDS)
        return;
      await this.rebind(held, again);
      held.rebinds -= 1;
    });
    return await this.exposed(held);
  }

  /**
   * The request as the owner's client may read it: the prompt line the terminal showed and the program's
   * command line pass the redactor (a screen can echo a value, and an argv can carry one), and are cut to
   * their limits again. Nothing here is the held copy, so the raw binding material stays in RAM.
   */
  private async exposed(held: Held): Promise<InputRequest> {
    const { request } = held;
    const facts = request.observed;
    const prompt = clipLines(await this.deps.redact(request.prompt), INPUT_PROMPT_MAX_LENGTH);
    // A label is the agent's words as much as the prompt is, and could carry a value just the same.
    const fields = await Promise.all(
      request.fields.map(async field => ({
        ...field,
        label: clipAtWord(await this.deps.redact(field.label), 60) || FIELD_LABELS[field.sensitivity],
      })),
    );
    const saved = await this.savedView(held);
    const withSaved = {
      ...request,
      prompt,
      fields,
      ...(saved === undefined ? {} : { saved }),
    };
    if (facts === undefined) return withSaved;
    return { ...withSaved, observed: await this.project(request.sessionId, facts) };
  }

  /** The session's project, folder and defaults; none when nothing is wired or the daemon cannot read them. */
  private async choiceOf(sessionId: string): Promise<Omit<SignInChoiceContext, 'hint'>> {
    return (await this.deps.choice?.of(sessionId).catch(() => undefined)) ?? {};
  }

  /**
   * What the owner's card may offer from the saved accounts: the sign-ins matched to the target, the one first that the
   * ferret's hint or a default chose among THOSE, then what may be picked by hand. A store that cannot be read offers
   * nothing rather than failing the card: the owner can still type the value.
   */
  private async savedView(held: Held): Promise<InputRequest['saved']> {
    const { logins } = this.deps;
    if (logins === undefined || held.request.state !== 'pending') return undefined;
    const listing = (await this.listingOf(held)) ?? NO_ACCOUNTS;
    return savedForFields(loginFields(held), held.matchKey, listing, {
      ...(await this.choiceOf(held.request.sessionId)),
      hint: held.hint,
      codesHere: codesHere(held.request.observed, held.request.fields),
      ...(held.typedUsername === undefined ? {} : { typedUsername: held.typedUsername }),
    });
  }

  /**
   * A code card's title from the 2FA keys of the account the daemon matched here ("Code sent to ••42 (SMS)"), in the
   * OWNER's words: the ferret's `factor` only picks one of that account's keys, and anything else it names is ignored.
   * `undefined` (the plain "Needs a code") for a card whose most careful field is not a code, a target no sign-in
   * matches, a store that cannot be read, or two accounts and nothing to choose between them. A key reads the same
   * whether Ferretry holds its seed, so the title never says one exists.
   */
  private async codeTitle(
    sessionId: string,
    fields: readonly InputRequestField[],
    matchKey: string | undefined,
    hint: string | undefined,
    factor: TwoFactorId | undefined,
  ): Promise<string | undefined> {
    if (strongestSensitivity(fields) !== 'code' || matchKey === undefined) return undefined;
    const listing = await this.deps.logins?.listing().catch(() => undefined);
    if (listing === undefined) return undefined;
    const about = codeCardKeys(matchKey, listing, {
      ...(await this.choiceOf(sessionId)),
      ...(hint === undefined ? {} : { hint }),
      ...(factor === undefined ? {} : { factor }),
    });
    // The title is agenda text, which every ferret reads: it names the place, never the account (the app names it).
    return about === undefined ? undefined : clipped(factorAskWords(about.keys, { place: matchKey }));
  }

  /**
   * What the daemon saw, as it may be shown, stored and audited. The raw text (a prompt line, an argv, a
   * program name) is masked WHOLE and only then cut to its limit, so a clipped echo cannot leave a prefix
   * of a value. A prompt line is one physical row, so a value that wrapped leaves only a piece of itself
   * there that no exact match can find: such a line is replaced outright.
   * The raw facts are the binding material; they are digested and handed to the write, never kept.
   */
  /** The audit detail: ids, kinds and flags, never a program the pane named. */
  private auditOf(request: InputRequest): InputAuditDetail {
    return auditDetail(request);
  }

  /**
   * The key saved sign-ins are matched on, from what the DAEMON saw. None for a page the browser says has no shared profile
   * (a secure ferret's throwaway page): every offer, typed-by-name pick, plan-line fill and standing-rule fill keys on this,
   * so such a page gets no saved sign-in at all, while the owner can still type into its card.
   */
  private matchKeyOf(seen: Extract<ObserveResult, { readonly ok: true }>): string | undefined {
    return seen.noSavedSignIns === true ? undefined : targetMatchKey(seen.facts, this.deps.hostName ?? '');
  }

  /**
   * The saved accounts this card may use: none for a page the browser says has no shared profile (secure mode), whatever the
   * owner or a rule asks for, so an offer, a typed-by-name pick, a plan line and a standing rule all find nothing. `undefined`:
   * the store cannot be read (or none is wired). `swallow: false` lets a read failure reject, for the one caller that wants it.
   */
  private async listingOf(held: Held, swallow = true): Promise<SavedListing | undefined> {
    if (held.noSavedSignIns === true) return NO_ACCOUNTS;
    const read = this.deps.logins?.listing();
    return swallow ? await read?.catch(() => undefined) : await read;
  }

  private async project(sessionId: string, facts: InputTargetFacts): Promise<InputTargetFacts> {
    if (facts.kind === 'page')
      return {
        ...facts,
        fields: facts.fields.map(field => ({
          ...field,
          field: {
            ...field.field,
            ...(field.field.formAction === undefined ? {} : { formAction: displayAction(field.field.formAction) }),
          },
        })),
      };
    if (facts.kind !== 'terminal') return facts;
    const clip = async (text: string, limit: number): Promise<string> =>
      (await this.deps.redact(text)).slice(0, limit).trimEnd();
    return {
      ...facts,
      promptLine: this.deps.values.fragments(sessionId, facts.promptLine)
        ? HIDDEN_PROMPT
        : await clip(facts.promptLine, FACT_TEXT_LIMIT),
      foreground: {
        ...facts.foreground,
        comm: await clip(facts.foreground.comm, COMM_TEXT_LIMIT),
        argv: await clip(facts.foreground.argv, FACT_TEXT_LIMIT),
      },
    };
  }

  /** `text` with any value delivered to this session in the redaction window masked, for an agent's terminal reads. */
  scrub(sessionId: string, text: string): string {
    return this.deps.values.scrub(sessionId, text);
  }

  /**
   * What a request's push is about (`pushUrgencyFor`): a pending card whose strongest field is a one-time `code` is
   * `one-time-code`, and is pushed at high priority; anything else, or a request this daemon does not hold, is `other`.
   */
  pushSubjectOf(sessionId: string, requestId: string): PushSubject {
    const raising = this.raising.get(requestId);
    if (raising !== undefined) return raising.sessionId === sessionId ? raising.subject : 'other';
    const held = this.held.get(requestId);
    if (held === undefined || held.request.sessionId !== sessionId || isFinal(held.request)) return 'other';
    return held.request.sensitivity === 'code' ? 'one-time-code' : 'other';
  }

  /**
   * Whether the session has a card open the owner has not answered yet — what keeps the Warden from moving a ferret
   * in the middle of one. A yes or no, nothing about the card: it needs no owner, and says nothing a value could leak through.
   */
  /** The sessions with a request still open: where a hold decision has a pending card to find. */
  openSessions(): readonly string[] {
    const sessions = new Set<string>();
    for (const { request } of this.held.values()) if (!isFinal(request)) sessions.add(request.sessionId);
    return [...sessions];
  }

  hasOpen(sessionId: string): boolean {
    for (const { request } of this.held.values()) if (request.sessionId === sessionId && !isFinal(request)) return true;
    return false;
  }

  /**
   * The pending request on a surface, so an agent cannot type into the field the owner has been asked about. Asked
   * for `typing`, a card of one-time codes only does not count: the ferret may type a code itself (one it read from
   * an inbox it has), so it is never kept off the surface for one. Any other field on the card still blocks.
   */
  pendingOn(
    sessionId: string,
    target: { readonly kind: string; readonly key: string },
    options?: { readonly typing?: boolean },
  ): AgendaId | undefined {
    const now = this.deps.clock.now();
    for (const { request } of this.held.values()) {
      if (request.sessionId !== sessionId || isFinal(request)) continue;
      // A request past its expiry no longer holds, even in the seconds before the sweep writes its final state.
      if (Date.parse(request.expiresAt) <= now) continue;
      if (options?.typing === true && request.fields.every(field => field.sensitivity === 'code')) continue;
      if (request.target.kind === target.kind && request.target.key === target.key) return request.agendaItemId;
    }
    return undefined;
  }

  /**
   * The owner types the value. Owner only, twice: the route refuses an agent before it reads the body, and
   * this refuses any caller that is not the host or a paired device. A retry of a `deliveryId` returns the
   * first outcome and writes nothing.
   */
  async deliver(
    sessionId: string,
    requestId: string,
    body: InputDeliverBody,
    caller: InputCaller,
  ): Promise<InputDeliverResult> {
    const owner = requireOwner(caller);
    await this.sweep();
    const held = this.held.get(requestId);
    if (held === undefined || held.request.sessionId !== sessionId)
      throw new InputRequestError('not_found', 'no such input request');
    const earlier = held.deliveries.get(body.deliveryId);
    if (earlier !== undefined) return await earlier;
    const attempt = this.lock.run(sessionId, async () => {
      try {
        this.guardDeliverable(held);
      } catch (error) {
        held.deliveries.delete(body.deliveryId);
        throw error;
      }
      // The owner is told in the owner's words when Browsers' page target refused the Send (ruling #42 SF1).
      return await this.attempt(held, body, owner).catch((error: unknown) => {
        throw inOwnerWords(error, held.request.target.kind);
      });
    });
    held.deliveries.set(body.deliveryId, attempt);
    return await attempt;
  }

  /**
   * An OPEN card's target key as the DAEMON saw it (never the agent's word), for a 2FA seed set up from that card:
   * it saves only to an account that signs in there (docs/secrets.md, "2FA keys"). `undefined`: no such open card.
   */
  cardTarget(requestId: string): { readonly matchKey?: string; readonly observedDigest?: string } | undefined {
    const held = this.held.get(requestId);
    if (held === undefined || isFinal(held.request)) return undefined;
    const { observedDigest } = held.request;
    return {
      ...(held.matchKey === undefined ? {} : { matchKey: held.matchKey }),
      ...(observedDigest === undefined ? {} : { observedDigest }),
    };
  }

  /**
   * "USE IT NOW": the owner just saved a 2FA seed with a passkey from this OPEN code card, so the daemon makes the key's
   * first code and types it into the card, as a "Use code from Ferretry" tap would — through {@link deliver}, so every
   * check of that tap holds (the matched account's key, the exact place, the field, the upgrade to a secret). Only a card
   * that is all one-time codes. Whether it was typed; never the code. Total.
   */
  async useNow(
    requestId: string,
    use: {
      readonly account: AccountId;
      readonly factor: TwoFactorId;
      /** The card as the owner saw it when they set the key up: a card redrawn since is refused, nothing typed. */
      readonly observedDigest: string;
      readonly submit?: boolean;
      readonly actor: Extract<InputActor, { readonly kind: 'host' | 'device' }>;
    },
  ): Promise<boolean> {
    const held = this.held.get(requestId);
    if (held === undefined || held.request.state !== 'pending') return false;
    if (!held.request.fields.every(field => fillRoleFor(field.sensitivity) === 'totp')) return false;
    const caller: InputCaller = {
      kind: 'owner',
      actor: use.actor,
      carrier: use.actor.kind === 'device' ? 'direct' : 'loopback',
    };
    const body: InputDeliverBody = {
      deliveryId: crypto.randomUUID(),
      observedDigest: use.observedDigest,
      entry: use.account,
      factor: use.factor,
      submit: use.submit ?? held.request.submit === 'owner-default',
    };
    return await this.deliver(held.request.sessionId, requestId, body, caller).then(
      result => result.state === 'delivered',
      () => false,
    );
  }

  /**
   * CHECKED BY USE: the observer watches whether a submitted code went through. For a code Ferretry made it keeps that on
   * the key (it orders the buttons; it grants nothing). A code the site did not accept is never sent again: it ends in
   * {@link rejected}. Total.
   */
  private async checkCode(
    held: Held,
    typed: {
      readonly account?: AccountId;
      readonly factor?: TwoFactorId;
      readonly facts: InputTargetFacts;
      readonly deliveredAt: number;
    },
  ): Promise<void> {
    const check = this.deps.observer?.codeTyped;
    if (check === undefined) return;
    const { request } = held;
    try {
      const worked = await check.call(this.deps.observer, {
        sessionId: request.sessionId,
        ...(typed.account === undefined || typed.factor === undefined
          ? {}
          : { account: typed.account, factor: typed.factor }),
        target: request.target,
        facts: typed.facts,
        surfaces: [...held.names],
        deliveredAt: typed.deliveredAt,
      });
      if (worked === false) await this.rejected(held);
    } catch {
      // A check not made is a check not made: the code was typed either way.
    }
  }

  /**
   * THE SITE REJECTED A CODE (the page stayed, the same prompt came back). The code is never sent again (nothing types
   * from what is held; its redaction mask stays for its normal window, since the page or the screen may still show it),
   * and the owner is asked for a new one on a NEW request (a new id, a new card that says the last code was not
   * accepted). The third rejection for one PLACE (the daemon-seen host or program@host, saved and typed codes alike)
   * inside ten minutes asks for nothing: the account would lock, so the owner is handed the page and the ferret is
   * told to stop, and a new code request for that place is refused until the window ends. Only a card of one-time codes, only while nothing else waits on that target and the target is
   * still there; otherwise the ferret is told and nothing is raised.
   */
  private async rejected(held: Held): Promise<void> {
    const { sessionId } = held.request;
    await this.lock.run(sessionId, async () => {
      const { request } = held;
      if (request.state !== 'delivered' || (await this.deps.sessions.ended(sessionId))) return;
      const before = request.agendaItemId;
      // Each of these is its OWN message: the card was already told of when it was delivered (finish), under the same send id.
      const tell = async (message: string, followUp: string): Promise<void> =>
        await this.deps.notifier.tell(sessionId, before, message, followUp);
      const where = `%${toolWord(request.target.kind)}:${request.target.key}`;
      const now = this.deps.clock.now();
      const place = this.placeOf(request.target.kind, held.matchKey);
      if (this.rejections.record(place, now) === 'stop') {
        await this.deps.agenda.handOver?.(sessionId, `${request.id}:stopped`, codeStopSentence(place, true));
        return await tell(`${before}: ${codeStopSentence(place, false)} (${where}).`, 'stopped');
      }
      const cannot = `${before}: the code was not accepted on ${where}. Read it, and if it still asks for a code, raise a fresh ${toolWord(request.target.kind)}_request_input.`;
      const busy = [...this.held.values()].some(
        other =>
          other !== held &&
          other.request.sessionId === sessionId &&
          !isFinal(other.request) &&
          other.request.target.kind === request.target.kind &&
          other.request.target.key === request.target.key,
      );
      if (busy || !request.fields.every(field => fillRoleFor(field.sensitivity) === 'totp'))
        return await tell(cannot, 'rejected');
      const seen = await this.deps.target.observe(sessionId, request.target, request.fields.map(pointerOf));
      if (!seen.ok) return await tell(cannot, 'rejected');
      const expiresAt = instant(now + INPUT_DEFAULT_EXPIRY_SECONDS * 1000);
      const names = [...new Set([...held.names, request.target.key, ...(seen.names ?? [])])];
      const upgraded = new Set(held.upgraded);
      const fields = observedAs(
        request.fields,
        seen.facts,
        upgraded,
        request.prompt,
        seen.codeProgram === true,
        this.pageSteered(request.sessionId, seen.facts, request.raisedAt),
      );
      const shown = await this.project(sessionId, seen.facts);
      const shot =
        seen.facts.kind === 'page'
          ? await this.deps.target.shoot?.(sessionId, request.target, seen.facts).catch(() => undefined)
          : undefined;
      const id = this.deps.ids.requestId();
      this.raising.set(id, { sessionId, subject: 'one-time-code' });
      const card = await this.deps.agenda
        .raise(sessionId, {
          requestId: id,
          ...(await this.inItsWords(
            sessionId,
            held.title ?? titleOf(fields),
            `${CODE_NOT_ACCEPTED} ${askOf(shown, fields)}`,
            held.askedBy,
          )),
          ...(held.askedBy === undefined ? {} : { askedBy: held.askedBy }),
          prompt: request.prompt,
          blocking: true,
          expiresAt,
          ...(request.chain === undefined ? {} : { chain: request.chain }),
        })
        .finally(() => this.raising.delete(id));
      if (!card.ok) return await tell(cannot, 'rejected');
      const { outcome: _outcome, ...rest } = request;
      const matchKey = this.matchKeyOf(seen);
      const fresh: Held = {
        request: {
          ...rest,
          id,
          agendaItemId: card.id,
          state: 'pending',
          raisedAt: instant(now),
          expiresAt,
          fields,
          sensitivity: strongestSensitivity(fields),
          observed: shown,
          risk: worstRisk(fields.map(field => field.risk)),
          observedDigest: digestFacts(seen.facts),
          ...(shot === undefined ? {} : { pictured: true as const }),
        },
        names,
        checkFailures: 0,
        rebinds: 0,
        binding: bindingOf(seen.facts),
        ...(held.title === undefined ? {} : { title: held.title }),
        ...(seen.facts.kind === 'page'
          ? { raisedOn: seen.facts.navigationId, raisedActions: actionOriginsOf(seen.facts) }
          : {}),
        ...(matchKey === undefined ? {} : { matchKey }),
        ...(seen.noSavedSignIns === true ? { noSavedSignIns: true as const } : {}),
        ...(held.hint === undefined ? {} : { hint: held.hint }),
        ...(held.typedUsername === undefined ? {} : { typedUsername: held.typedUsername }),
        deliveries: new Map(),
        waiters: new Set(),
        ...(shot === undefined ? {} : { shot }),
        upgraded,
      };
      this.held.set(id, fresh);
      await this.journalQuietly(fresh.request, 'requested');
      await this.record(fresh.request, 'input.requested', { kind: 'daemon' }, this.auditOf(fresh.request));
      await tell(
        `${before}: the code was not accepted on ${where} and is not sent again, so the owner is asked for a new one on ${card.id}. Wait on ${card.id}.`,
        `rejected:${card.id}`,
      );
    });
  }

  /** Where a request's value goes, for a route that gates by destination: names only, never a value. */
  targetOf(sessionId: string, requestId: string): InputRequest['target'] | undefined {
    const held = this.held.get(requestId);
    return held === undefined || held.request.sessionId !== sessionId ? undefined : held.request.target;
  }

  /** The owner declines. Owner only, before anything is read or changed. Only a pending request can be cancelled. */
  async cancel(sessionId: string, requestId: string, caller: InputCaller): Promise<InputRequest> {
    const owner = requireOwner(caller);
    await this.sweep();
    const held = this.held.get(requestId);
    if (held === undefined || held.request.sessionId !== sessionId)
      throw new InputRequestError('not_found', 'no such input request');
    if (isFinal(held.request)) throw new InputRequestError('gone', `the request is already ${held.request.state}`);
    if (held.request.state === 'delivering')
      throw new InputRequestError('conflict', 'the value is being typed now', INPUT_ERROR_CODES.alreadyDelivered);
    await this.finish(held, 'cancelled', 'owner_declined', owner, { closeCard: true, tellAgent: true });
    return await this.exposed(held);
  }

  /** The owner dismissed the card without answering: the request ends, and the card is already closed. */
  async cardDismissed(sessionId: string, id: AgendaId): Promise<void> {
    const held = this.byCard(sessionId, id);
    // Only the card the request is on now: a card it was on before is closed already, and says nothing of this one.
    if (held === undefined || held.request.state !== 'pending' || held.request.agendaItemId !== id) return;
    await this.finish(held, 'cancelled', 'owner_declined', undefined, { closeCard: false, tellAgent: true });
  }

  /**
   * A person took a page over (told by Browsers): every paste still waiting for the owner into THAT page ends as refused
   * (`taken_over`) now, rather than only when someone allows it. Nothing is opened or typed; the card closes and the ferret
   * is told. A paste into another page, a terminal or another session is untouched. `keys` are the page's name and id: a
   * request names it by either.
   */
  async pageTakenOver(sessionId: string, keys: readonly string[]): Promise<void> {
    const named = new Set(keys);
    for (const held of [...this.held.values()]) {
      const { request } = held;
      if (
        request.sessionId !== sessionId ||
        request.source === undefined ||
        request.state !== 'pending' ||
        request.target.kind !== 'page' ||
        !named.has(request.target.key)
      )
        continue;
      await this.lock.run(sessionId, async () => {
        // A delivery that held the lock ended it first: only a card still waiting is refused.
        if (held.request.state !== 'pending') return;
        await this.finish(held, 'refused', 'taken_over', undefined, { closeCard: true, tellAgent: true });
      });
    }
  }

  /**
   * A session ended: whatever it was holding for redaction is let go, and a request still waiting on its
   * owner ends as interrupted, because the agent that asked is gone.
   */
  async sessionEnded(sessionId: string): Promise<void> {
    this.deps.values.drop(sessionId);
    for (const held of [...this.held.values()]) {
      if (held.request.sessionId === sessionId && held.request.state === 'pending')
        await this.finish(held, 'cancelled', 'interrupted', undefined, { closeCard: true, tellAgent: false });
    }
  }

  /** Expire every pending request whose time has passed. Cheap; called before every read and by a timer. */
  async sweep(): Promise<void> {
    this.deps.values.purge();
    for (const sessionId of this.deps.values.sessions()) {
      if (await this.deps.sessions.ended(sessionId)) await this.sessionEnded(sessionId);
    }
    const now = this.deps.clock.now();
    for (const held of [...this.held.values()]) {
      if (held.request.state === 'pending' && Date.parse(held.request.expiresAt) <= now)
        await this.finish(held, 'expired', 'expired', undefined, { closeCard: true, tellAgent: true });
    }
  }

  /**
   * Bring pending requests back after a restart from the session journals, and re-observe each target. A
   * request whose session or terminal is gone ends as `interrupted`; `observed` stays empty until the daemon
   * has seen the target again, so Send is disabled until then.
   */
  async restore(): Promise<void> {
    const now = this.deps.clock.now();
    const requested = await this.deps.sessions.all();
    const sessionIds = [...new Set(requested)];
    // One read of every request; `revive` ignores what `replay` refuses, so those are not even looked up.
    const replay = (state: InputEvent['state'], expiresAt: string): boolean =>
      state === 'delivering' || Date.parse(expiresAt) > (FINAL.has(state) ? now - FINISHED_KEPT_MS : now);
    const requests = groupBySession(await this.deps.journal.history(replay));
    for (const sessionId of sessionIds) {
      const latest = new Map<string, InputEvent>();
      for (const event of requests.get(sessionId) ?? []) latest.set(event.requestId, event);
      for (const event of latest.values()) await this.revive(event, now);
    }
  }

  /** The picture of a page request's fields for the owner's card, while it waits. Owner only; never the agent's. */
  shot(caller: InputCaller, sessionId: string, requestId: string): InputShot {
    requireOwner(caller);
    const held = this.held.get(requestId);
    if (held === undefined || held.request.sessionId !== sessionId || held.request.state !== 'pending')
      throw new InputRequestError('not_found', 'no picture for that input request');
    if (held.shot === undefined) throw new InputRequestError('not_found', 'Ferretry has no picture of this target');
    return held.shot;
  }

  private async revive(event: InputEvent, now: number): Promise<void> {
    if (event.type === INPUT_JOURNAL_EVENT_TYPES.delivering) return await this.interrupt(event);
    if (FINAL.has(event.state)) return await this.revived(event, now);
    if (event.type !== INPUT_JOURNAL_EVENT_TYPES.requested || event.expiresAt === undefined) return;
    if (Date.parse(event.expiresAt) <= now) return;
    const prompt = await this.deps.agenda.promptOf(event.sessionId, event.agendaItemId);
    if (prompt === undefined || this.held.has(event.requestId)) return;
    const target: InputTarget = { kind: event.target.kind, key: event.target.key };
    const request: InputRequest = {
      id: event.requestId,
      sessionId: event.sessionId,
      agendaItemId: event.agendaItemId,
      target,
      prompt,
      sensitivity: event.sensitivity,
      fields: [restoredField(event.sensitivity)],
      submit: event.submit ?? 'offer-owner',
      raisedAt: event.at,
      expiresAt: event.expiresAt,
      state: 'pending',
    };
    const held: Held = {
      request,
      names: [target.key],
      checkFailures: 0,
      rebinds: 0,
      deliveries: new Map(),
      waiters: new Set(),
      upgraded: new Set(),
    };
    this.held.set(request.id, held);
    // A paste's copy lived in the memory of the daemon that stopped: it is gone, so the paste is too.
    if (event.sealed !== undefined) {
      await this.finish(held, 'cancelled', 'copy_gone', undefined, { closeCard: true, tellAgent: true });
      return;
    }
    // A page's fields are named by elements the journal does not keep (they are the agent's words), and a page
    // rarely outlives the daemon: its card ends, and the agent raises it again if it still needs the values.
    if (target.kind === 'page') {
      await this.finish(held, 'cancelled', 'interrupted', undefined, { closeCard: true, tellAgent: true });
      return;
    }
    const seen = await this.deps.target.observe(request.sessionId, target, request.fields.map(pointerOf));
    if (!seen.ok) {
      await this.finish(held, 'cancelled', 'interrupted', undefined, { closeCard: true, tellAgent: true });
      return;
    }
    held.names = [target.key, ...(seen.names ?? [])];
    held.binding = bindingOf(seen.facts);
    // Always the key of what was seen NOW: a prompt that left line mode (or a page that names no key) keeps no one-tap.
    rekey(held, this.matchKeyOf(seen), seen.noSavedSignIns === true);
    const fields = observedAs(
      request.fields,
      seen.facts,
      held.upgraded,
      request.prompt,
      seen.codeProgram === true,
      this.pageSteered(request.sessionId, seen.facts, request.raisedAt),
    );
    held.request = {
      ...request,
      fields,
      sensitivity: strongestSensitivity(fields),
      observed: await this.project(request.sessionId, seen.facts),
      risk: worstRisk(fields.map(field => field.risk)),
      observedDigest: digestFacts(seen.facts),
    };
  }

  /** A write was begun and never recorded as done: it may have landed, so the request ends and never types again. */
  private async interrupt(event: InputEvent): Promise<void> {
    if (this.held.has(event.requestId)) return;
    const prompt = (await this.deps.agenda.promptOf(event.sessionId, event.agendaItemId)) ?? 'input request';
    const request: InputRequest = {
      id: event.requestId,
      sessionId: event.sessionId,
      agendaItemId: event.agendaItemId,
      target: { kind: event.target.kind, key: event.target.key },
      prompt,
      sensitivity: event.sensitivity,
      fields: [restoredField(event.sensitivity)],
      submit: event.submit ?? 'offer-owner',
      raisedAt: event.at,
      expiresAt: event.expiresAt ?? event.at,
      state: 'delivering',
    };
    const held: Held = {
      request,
      names: [request.target.key],
      checkFailures: 0,
      rebinds: 0,
      deliveries: new Map(),
      waiters: new Set(),
      upgraded: new Set(),
    };
    this.held.set(request.id, held);
    await this.finish(held, 'cancelled', 'outcome_unknown', undefined, {
      closeCard: true,
      tellAgent: true,
      uncertain: true,
    });
  }

  /**
   * A request a restart finds already ended: its true final state comes back, so `input_wait` after a restart reads what
   * happened, never `not_found`. Kept for {@link FINISHED_KEPT_MS} after it would have expired, then let go. Only the
   * state is known: who answered, and how, is not journalled.
   */
  private async revived(event: InputEvent, now: number): Promise<void> {
    if (this.held.has(event.requestId) || event.expiresAt === undefined) return;
    if (Date.parse(event.expiresAt) <= now - FINISHED_KEPT_MS) return;
    const prompt = (await this.deps.agenda.promptOf(event.sessionId, event.agendaItemId)) ?? 'input request';
    const request: InputRequest = {
      id: event.requestId,
      sessionId: event.sessionId,
      agendaItemId: event.agendaItemId,
      target: { kind: event.target.kind, key: event.target.key },
      prompt,
      sensitivity: event.sensitivity,
      fields: [restoredField(event.sensitivity)],
      submit: event.submit ?? 'offer-owner',
      raisedAt: event.at,
      expiresAt: event.expiresAt,
      state: event.state,
    };
    this.held.set(request.id, {
      request,
      names: [request.target.key],
      checkFailures: 0,
      rebinds: 0,
      deliveries: new Map(),
      waiters: new Set(),
      upgraded: new Set(),
      ...(event.reason === 'outcome_unknown' ? { reason: event.reason } : {}),
    });
  }

  /**
   * WHERE a refused code was typed, as the DAEMON saw it: the page's host or the terminal's `program@host` (the same key
   * the saved logins use). A target with no proved place (a terminal whose program the daemon could not prove) counts under
   * this machine's own identity for that kind of surface, never the name the ferret gave it, so a new name starts no new count.
   */
  private placeOf(kind: InputTarget['kind'], matchKey: string | undefined): string {
    return matchKey ?? `unproved-${kind}@${shortHost(this.deps.hostName ?? '') ?? 'this-machine'}`;
  }

  private guardRate(sessionId: string, target: InputTarget, now: number): void {
    const open = [...this.held.values()].filter(h => h.request.sessionId === sessionId && !isFinal(h.request));
    if (open.length >= INPUT_MAX_PENDING_PER_FERRET)
      throw new InputRequestError(
        'capacity',
        `${INPUT_MAX_PENDING_PER_FERRET} input requests are already waiting on the owner; wait for one to be answered`,
        INPUT_ERROR_CODES.rateLimited,
      );
    const recent = (this.raises.get(sessionId) ?? []).filter(at => at > now - HOUR_MS);
    if (recent.length >= INPUT_MAX_RAISES_PER_HOUR)
      throw new InputRequestError(
        'capacity',
        `this session has raised ${INPUT_MAX_RAISES_PER_HOUR} input requests in the last hour; try again later`,
        INPUT_ERROR_CODES.rateLimited,
      );
    if (open.some(h => h.request.target.kind === target.kind && h.request.target.key === target.key))
      throw new InputRequestError('conflict', `an input request is already waiting on ${target.key}`);
  }

  private noteRaise(sessionId: string, now: number): void {
    this.raises.set(sessionId, [...(this.raises.get(sessionId) ?? []).filter(at => at > now - HOUR_MS), now]);
  }

  private guardDeliverable(held: Held): void {
    const { state } = held.request;
    if (state === 'delivering' || state === 'delivered')
      throw new InputRequestError(
        'conflict',
        'this request was already answered with another delivery',
        INPUT_ERROR_CODES.alreadyDelivered,
      );
    if (state !== 'pending') throw new InputRequestError('gone', `the request is ${state}`, INPUT_ERROR_CODES.gone);
    if (held.request.observed === undefined)
      throw new InputRequestError('unavailable', 'Ferretry is looking at the target again; try Send in a moment');
  }

  private async attempt(
    held: Held,
    body: InputDeliverBody,
    by: InputActor,
    /** Told what the one write came to, the moment it returns: a caller that must know whether a value may be in the target. */
    wrote?: (typed: TypeResult) => void,
    /** A fill under a standing rule: the grant is matched again on the facts looked at, and a page password is cleared later. */
    grant?: GrantWrite,
  ): Promise<InputDeliverResult> {
    const { request } = held;
    held.request = { ...request, state: 'delivering' };
    try {
      const pasted = request.source?.name;
      if (pasted !== undefined && body.sealed !== true)
        throw new InputRequestError(
          'bad_request',
          `this input pastes ${copyHandle(pasted)}: allow it, there is nothing to type`,
        );
      if (pasted === undefined && body.sealed === true)
        throw new InputRequestError('bad_request', 'this input pastes no secure copy; type the value instead');
      const typed = pasted === undefined ? typedValues(request, body) : new Map<string, string>();
      if (body.entry !== undefined && this.deps.logins === undefined)
        throw new InputRequestError('bad_request', 'this daemon keeps no accounts; type the value instead');
      const kept = body.save === undefined ? undefined : await this.guardSave(held, typed, body.save);
      // The owner's card is older than the request (it was redrawn since): nothing is wrong with the target, so
      // nothing is counted; the card reads the request again and the owner checks it before sending.
      if (body.observedDigest !== request.observedDigest) throw targetRebound(request.target.kind);
      // A paste into the store may be saved under another name or scope than the card showed: that place, or the request's.
      const target = body.place === undefined ? request.target : placedTarget(request, pasted, body.place);
      // The fields a saved account fills with a one-time code the DAEMON makes from one of its 2FA keys.
      const codeFields =
        body.entry === undefined
          ? []
          : request.fields.filter(field => !typed.has(field.id) && fillRoleFor(field.sensitivity) === 'totp');
      if (body.factor !== undefined && codeFields.length === 0)
        throw new InputRequestError(
          'bad_request',
          'this input has no code field for a 2FA key to fill: type the value instead. Nothing was typed',
        );
      // A saved account is typed only as the card offers it NOW, and the tapped sign-in must be its offer's: the rules of
      // the card are the daemon's, not only the app's list. Checked before anything is opened or typed.
      const factor =
        body.entry === undefined
          ? undefined
          : await this.guardOffered(held, body.entry, body.signIn, typed, codeFields.length > 0, body.factor);
      const submitted = body.submit && request.submit !== 'agent';
      const looked = await this.deps.target.observe(request.sessionId, target, request.fields.map(pointerOf));
      // The same place under another spelling (the default scope picked by name) is no edit; any other place saves NEW or nothing.
      const moved = target !== request.target && !samePlaceFacts(looked, request.observed);
      if (moved) refuseEditedPlace(looked);
      const seen =
        moved || (looked.ok && digestFacts(looked.facts) === request.observedDigest)
          ? (looked as Extract<ObserveResult, { readonly ok: true }>)
          : await this.lookAgain(held, looked, grant !== undefined);
      if (codeFields.length > 0) this.guardCodeTarget(held, seen, codeFields);
      // A fill under a grant: every check holds again on what was just seen, before anything is opened or typed.
      await grant?.recheck(seen);
      // A secure copy is opened HERE, like a saved value: after every check that can refuse without typing, and only to be typed.
      if (pasted !== undefined)
        typed.set((request.fields[0] as InputRequestField).id, await this.openCopy(held, pasted));
      // A saved value is opened HERE, inside the use boundary, after every check that can refuse without
      // typing, and only to be typed: it is in no request, event, audit entry, result or error.
      const values: InputFieldValue[] = [];
      for (const field of request.fields) {
        const text = typed.get(field.id) ?? (await this.fill(field, body.entry as LoginEntryId, factor));
        values.push({ field: field.id, text });
      }
      held.names = [...new Set([...held.names, target.key, ...(seen.names ?? [])])];
      // Checked again at the write, AFTER any saved value was opened (so a saved login still fills the role the owner
      // chose): a code field now going into a password is held, masked and recorded as a secret. Never back.
      const fields = observedAs(
        request.fields,
        seen.facts,
        held.upgraded,
        request.prompt,
        seen.codeProgram === true,
        this.pageSteered(request.sessionId, seen.facts, request.raisedAt),
      );
      held.request = { ...held.request, fields, sensitivity: strongestSensitivity(fields) };
      try {
        await this.journal(held.request, 'delivering', undefined, undefined, body.deliveryId);
      } catch {
        throw new InputRequestError('unavailable', 'Ferretry could not record the attempt, so nothing was typed');
      }
      // A grant fill that types a password into a page has its fields emptied on `pagehide` (armed before the write) and
      // checked before the hold ends.
      const clear =
        grant === undefined
          ? undefined
          : clearJobOf(
              seen.facts,
              fields.filter(field => field.sensitivity === 'secret').map(field => field.id),
            );
      // How long the typed password may stay in its field before the clear (and the grant's did-not-move-on check): the
      // browser-only window. It holds nothing from the ferret (no lock after an answer).
      const clearMs = clear === undefined || !submitted ? CLEAR_UNSUBMITTED_MS : INPUT_BROWSER_HOLD_SECONDS * 1000;
      // Every value that is masked is held before it is typed, so a read racing the write already hides it.
      for (const [index, field] of fields.entries())
        if (maskedFromReads(field))
          // A code is held the longest: a device code can live 15 minutes or more, and the terminal keeps what it echoed.
          this.deps.values.hold(
            request.sessionId,
            (values[index] as InputFieldValue).text,
            request.agendaItemId,
            field.sensitivity === 'code' ? INPUT_MAX_REDACTION_SECONDS : undefined,
          );
      // A grant fill types only while its line is still held: a revoke, an expiry or a stop since the last look ends it
      // here, with nothing awaited between this check and the write.
      if (grant !== undefined && !grant.held()) {
        await this.journalQuietly({ ...held.request, state: 'pending' }, 'requested');
        throw new GrantMissed('expired');
      }
      // The takeover check a paste repeats inside the target's own turn, right before the write (secure-clip-1 fix1, P1-1).
      const takeover: { sentence?: string } = {};
      // A sealed paste's protection (the scrollback mask, the page's origins) is installed INSIDE the target's own write turn,
      // before the first byte, and stays on whatever the write comes to: bytes may have landed. A protection that cannot be
      // installed types nothing.
      const unprotected: { sentence?: string } = {};
      const sealed = this.deps.sealed;
      const protect =
        pasted === undefined || sealed === undefined
          ? undefined
          : (where: { readonly origins: readonly string[] }): void => {
              try {
                // The copy check repeated HERE, synchronously, right before the protection and the write: the target's own check
                // can be followed by an await, and a copy discarded, expired or captured again since is not protected or typed.
                if (!this.copyPinned(request, pasted)) {
                  lost.copy = true;
                  throw new Error(COPY_ENDED);
                }
                // Bound to the capture this card is for, so the protection can never reopen another one under the name.
                sealed.protect(request.sessionId, pasted, target, where, request.source?.capturedAt);
              } catch (error) {
                if (lost.copy) throw error;
                unprotected.sentence =
                  error instanceof Error && error.message !== ''
                    ? error.message
                    : 'Ferretry could not protect this paste, so nothing was typed.';
                throw error;
              }
            };
      // The page a copy saved into the store was read on: that host is the new secret's only host (docs/secure-copy.md). Only a
      // copy from a command has none; a browser or clipboard copy whose origin the daemon did not observe whole, or whose
      // origin is opaque, saves nothing and the card says so.
      const savesToStore = pasted !== undefined && request.target.kind === 'secret';
      const fromCommand = request.source?.from.kind === 'command';
      const limitHost = savesToStore && !fromCommand ? pageHostOf(request.source?.from.origin) : undefined;
      if (savesToStore && !fromCommand && limitHost === undefined) {
        await this.finish(held, 'refused', 'interrupted', undefined, { closeCard: true, tellAgent: true });
        throw new InputRequestError('unavailable', NO_PAGE_HOST);
      }
      // The copy's end seen inside that same turn (secure-clip-1 fix2, R4): discarded, expired or captured again since it was opened.
      const lost = { copy: false };
      const outcome: TypeResult = await this.deps.target
        .type(request.sessionId, target, values, submitted, seen.facts, {
          // A code left visible on the strength of a proven code program is typed only while one still holds it.
          codeProgram: seen.codeProgram === true && fields.some(field => field.sensitivity === 'code'),
          ...(by.kind === 'rule' && held.pastedInto !== undefined ? { profileProgram: held.pastedInto } : {}),
          ...(clear === undefined ? {} : { armClear: true }),
          // A secure paste asks the takeover check once more inside that turn: a person who took the page over while the
          // write waited in the queue, or while the attempt was journalled and the page held, receives nothing.
          // The same turn asks, first, whether the copy is still live and still the capture the card was raised for: one
          // discarded, expired or captured again while the attempt was journalled, the page held or the write queued ends
          // as copy_gone with nothing typed, whatever the value opened earlier was.
          ...(pasted === undefined || this.deps.sealed === undefined
            ? {}
            : {
                refuse: async () => {
                  if (!this.copyPinned(request, pasted)) {
                    lost.copy = true;
                    return COPY_ENDED;
                  }
                  const sentence = await this.deps.sealed?.refusal?.(request.sessionId, pasted, target);
                  if (sentence !== undefined) takeover.sentence = sentence;
                  return sentence;
                },
              }),
          // Asked again inside the target's own turn: a write that waited in the page's queue may find the line gone.
          ...(grant === undefined ? {} : { proceed: () => grant.held() }),
          ...(protect === undefined ? {} : { protect }),
          // A copy read on a page is saved as a NEW secret limited to that page's host; a limit that cannot be set saves nothing.
          ...(limitHost === undefined
            ? {}
            : { limitToHost: limitHost, notSaved: (sentence: string) => (unprotected.sentence = sentence) }),
          // A standing rule's terminal fill: the reader proved again before Enter, and a refused guard said as such.
          ...(grant !== undefined && by.kind === 'sign-in-rule' && request.target.kind === 'terminal'
            ? { reprove: true }
            : {}),
        })
        // A copy that ended before the protection typed nothing either: the protection's own throw is not an uncertain write.
        .catch((): TypeResult => (unprotected.sentence === undefined && !lost.copy ? 'uncertain' : 'target_gone'));
      wrote?.(outcome);
      if (lost.copy && outcome !== 'typed' && outcome !== 'uncertain') {
        // Refused inside the target's turn: the copy ended after it was opened. Nothing was typed; no value is returned.
        await this.finish(held, 'cancelled', 'copy_gone', undefined, {
          closeCard: true,
          tellAgent: true,
          restoration: unprotected.sentence,
        });
        throw new InputRequestError(
          'gone',
          // A held hand-back of narrowed host limits (notSaved) is said too: the copy ending must not hide it.
          `${copyHandle(pasted as string)} was discarded or expired, so there is nothing to paste` +
            (unprotected.sentence === undefined ? '' : ` ${unprotected.sentence}`),
          INPUT_ERROR_CODES.gone,
        );
      }
      if (takeover.sentence !== undefined && outcome !== 'typed' && outcome !== 'uncertain') {
        // Refused inside the target's turn: nothing was typed. The request ends refused, like a takeover seen at the open.
        await this.finish(held, 'refused', 'taken_over', undefined, { closeCard: true, tellAgent: true });
        throw new InputRequestError('conflict', takeover.sentence, 'taken_over');
      }
      if (unprotected.sentence !== undefined) {
        // Nothing was typed: the protection could not be installed first (or the new secret's host limit could not be set). The card ends with the sentence.
        await this.finish(held, 'refused', 'interrupted', undefined, { closeCard: true, tellAgent: true });
        throw new InputRequestError('unavailable', unprotected.sentence);
      }
      // Taken before anything else is awaited: what the ferret does after this counts against a sign-in's facts.
      const deliveredAt = this.deps.clock.now();
      const stored = async (uncertain: boolean): Promise<void> => {
        if (seen.facts.kind !== 'secret') return;
        await this.deps.audit
          .stored({
            sessionId: request.sessionId,
            requestId: request.id,
            actor: by,
            name: seen.facts.name,
            replaced: seen.facts.exists,
            ...(seen.facts.scope === undefined || seen.facts.scopeId === undefined
              ? {}
              : { scope: seen.facts.scope, scopeId: seen.facts.scopeId }),
            ...(request.source?.from.origin === undefined ? {} : { from: hostOf(request.source.from.origin) }),
            ...(uncertain ? { uncertain: true as const } : {}),
          })
          .catch(() => undefined);
      };
      if (outcome === 'uncertain' || outcome === 'reader_changed') {
        this.signInMovedOn(request, seen.facts);
        // A grant fill's password may have landed (secrev-1282b F2): it gets the same clear, and the clear's own hold for
        // the full window, as a typed one, and the grant stops (`did-not-move-on`): the sign-in did not go as approved.
        if (grant !== undefined) {
          if (clear !== undefined) grant.typed(clear, clearMs, holdNames(request, held.names));
          // A reader that changed before Enter is the race a standing terminal rule bounds (secrev-1301 M1).
          await grant.uncertain(outcome === 'reader_changed' ? 'program-changed' : 'did-not-move-on');
        }
        await stored(true);
        await this.finish(held, 'cancelled', 'outcome_unknown', undefined, {
          closeCard: true,
          tellAgent: true,
          uncertain: true,
        });
        throw new InputRequestError(
          'unavailable',
          `Ferretry could not confirm the value was typed cleanly, so it stopped and will not type it again; check the ${surfaceWord(request.target.kind)}`,
        );
      }
      if (outcome === 'target_changed' && grant !== undefined && !grant.held()) {
        // The target refused because the line ended while the write waited its turn: nothing was typed, and nothing is
        // wrong with the target, so no check is counted. The card is the owner's.
        await this.journalQuietly({ ...held.request, state: 'pending' }, 'requested');
        throw new GrantMissed('expired');
      }
      if (outcome === 'guard_refused' && grant !== undefined) {
        // tmux's own guard refused a standing rule's terminal write after a look that matched (secrev-1301 M1): the
        // reader changed in the race between the kernel's look and the write. Nothing was typed, and the rule is
        // suspended, so it cannot be retried under that approval; the card is the owner's.
        await this.journalQuietly({ ...held.request, state: 'pending' }, 'requested');
        throw new GrantMissed('program-changed');
      }
      if (outcome !== 'typed') {
        await this.journalQuietly({ ...held.request, state: 'pending' }, 'requested');
        // A grant fill is a miss here, with nothing redrawn or counted: no owner tapped anything (C25).
        if (grant !== undefined) throw new GrantUnchecked();
        // Nothing was typed: the target changed between the last look and the write. The same target found
        // again redraws the card; it is never typed into within this Send.
        const gone: ObserveResult = { ok: false, reason: 'target_gone' };
        return await this.redrawOrRefuse(
          held,
          await this.refound(held, gone),
          outcome === 'guard_refused' ? 'target_changed' : outcome,
        );
      }
      this.signInMovedOn(request, seen.facts);
      // Opening a saved value is not delivery. Only a saved credential (never a username alone), on THIS proved page,
      // is told on, after the target answered typed. A reporting failure cannot undo or retry the write.
      if (body.entry !== undefined && fields.some(field => !typed.has(field.id) && field.sensitivity !== 'plain'))
        await this.deps.logins?.delivered?.(body.entry as LoginEntryId, seen.facts, deliveredAt).catch(() => undefined);
      if (clear !== undefined) grant?.typed(clear, clearMs, holdNames(request, held.names));
      if (pasted !== undefined) this.deps.sealed?.used(request.sessionId, pasted, target);
      if (seen.facts.kind === 'secret') held.saved = savedWords(seen.facts);
      await stored(false);
      const saved =
        body.save === undefined || kept === undefined ? undefined : await this.save(held, body.save, kept, by);
      // Not awaited: the facts are looked for after the submit, and nothing about them may hold up or fail the Send.
      void this.observeLogin(
        held,
        seen.facts,
        values,
        submitted,
        deliveredAt,
        body.entry ?? (saved?.ok === true ? body.save?.entry : undefined),
        body.signIn,
        // EXHAUSTIVE, no default (secrev-1271 L1a): a new actor kind fails typecheck in observerByOf until it is mapped,
        // instead of reaching the observer as the owner's own tap and qualifying a sign-in for a standing rule.
        observerByOf(by),
        // At least one landed password came from this account, even if the owner supplied another secret field.
        // Explicitly saving a successfully delivered password also belongs to the saved account.
        saved?.ok === true || request.fields.some(field => field.sensitivity === 'secret' && !typed.has(field.id)),
      );
      const made = codeFields.length > 0 && factor !== undefined ? factor : undefined;
      // A code card is one whose every field is a one-time code, made by Ferretry or typed by the owner.
      const codeCard = request.fields.every(field => fillRoleFor(field.sensitivity) === 'totp');
      await this.finish(held, 'delivered', undefined, by, {
        closeCard: true,
        tellAgent: true,
        submitted,
        ...(pasted === undefined ? {} : { sealed: true }),
        ...(body.entry === undefined ? {} : { entry: body.entry }),
        ...(saved === undefined ? {} : { saved: saved.ok }),
        ...(made === undefined ? {} : { factor: made }),
        ...(by.kind === 'sign-in-rule' && body.signIn !== undefined ? { signIn: body.signIn } : {}),
      });
      // Not awaited either: whether a submitted code went through is seen after the submit, by the observer.
      if (codeCard && submitted)
        void this.checkCode(held, {
          ...(made === undefined ? {} : { account: body.entry as AccountId, factor: made }),
          facts: seen.facts,
          deliveredAt,
        });
      return {
        id: request.id,
        deliveryId: body.deliveryId,
        state: 'delivered',
        submitted,
        ...(saved === undefined ? {} : { saved }),
      };
    } catch (error) {
      if (held.request.state === 'delivering') held.request = { ...held.request, state: 'pending' };
      throw error;
    }
  }

  /**
   * A password went (or may have gone) into a page: the sign-in moved past the step that said who it signs in, so the
   * page's typed username is forgotten (typed-identities.ts). The next card there knows no one until the ferret says again.
   */
  /**
   * Who the page is signing in, as the ferret typed it, through the redactor like every other word of the ferret's on the
   * card (its prompt, its labels): a value the redactor would change is no username, and is dropped whole.
   */
  private async redactedTypedUsername(
    sessionId: string,
    facts: InputTargetFacts,
    matchKey: string | undefined,
  ): Promise<Pick<Held, 'typedUsername'>> {
    const typed = typedUsernameAt(this.deps.identities, sessionId, facts, matchKey).typedUsername;
    if (typed === undefined) return {};
    const shown = await this.deps.redact(typed).catch(() => undefined);
    return shown === typed ? { typedUsername: typed } : {};
  }

  private signInMovedOn(request: InputRequest, facts: InputTargetFacts): void {
    if (facts.kind !== 'page' || !request.fields.some(field => field.sensitivity === 'secret')) return;
    this.deps.identities?.cleared?.(request.sessionId, facts.pageId);
  }

  /**
   * "Save as" is checked before anything is typed, so a save that could never happen refuses the whole
   * Send with nothing typed rather than typing and then failing to keep it.
   */
  private async guardSave(
    held: Held,
    typed: ReadonlyMap<string, string>,
    save: NonNullable<InputDeliverBody['save']>,
  ): Promise<CheckedSave> {
    const { request } = held;
    if (this.deps.logins === undefined)
      throw new InputRequestError('bad_request', 'this daemon keeps no accounts; send without saving');
    if (loginFields(held).some(field => field.barred))
      throw new InputRequestError(
        'bad_request',
        'a payment or code field is not kept as a login password; send without saving',
      );
    const roles = savedRolesOf(request.fields);
    if (roles === undefined)
      throw new InputRequestError(
        'bad_request',
        request.fields.every(field => field.sensitivity === 'private' || field.sensitivity === 'code')
          ? 'a one-time code is not saved; add the 2FA key to the account in Settings instead'
          : 'this input cannot be kept as one account (it has two usernames or two passwords); send without saving',
      );
    const kept: { username?: string; password?: string } = {};
    for (const [id, role] of roles) {
      const value = typed.get(id);
      if (value === undefined)
        throw new InputRequestError(
          'bad_request',
          'Save as keeps the values you typed: type every field it keeps, or send without saving',
        );
      if (role === 'password' && [...value].length < LOGIN_PASSWORD_MIN_LENGTH)
        throw new InputRequestError(
          'bad_request',
          `a saved password is at least ${LOGIN_PASSWORD_MIN_LENGTH} characters, so it can be masked safely; send it without saving`,
        );
      if (
        role === 'username' &&
        (value.trim() === '' || value.length > LOGIN_USERNAME_MAX_LENGTH || /\p{Cc}/u.test(value))
      )
        throw new InputRequestError('bad_request', 'that value cannot be kept as a username; send it without saving');
      kept[role] = value;
    }
    if (save.username !== undefined) {
      if ([...roles.values()].includes('username'))
        throw new InputRequestError(
          'bad_request',
          'this input types the username itself, so Save as keeps that one; nothing was typed',
        );
      kept.username = save.username;
    }
    return { fields: kept, mode: await this.guardSaveMode(held, save, kept) };
  }

  /**
   * The owner's "New account" or "Update", checked on the store as it is NOW and again under its lock when it is kept
   * (`LoginDirectory.saveFields`): a new account never lands on a CLI name another account has, and an update never on
   * an account that is not there or is someone else (another username). Nothing is typed when it would not hold.
   */
  private async guardSaveMode(
    held: Held,
    save: NonNullable<InputDeliverBody['save']>,
    kept: LoginFieldValues,
  ): Promise<'new' | 'update'> {
    const listing = await this.deps.logins?.listing().catch(() => undefined);
    if (listing === undefined)
      throw new InputRequestError('unavailable', 'Ferretry could not read the saved accounts, so nothing was typed');
    const account = listing.accounts.find(each => each.id === save.entry);
    // No choice sent (an older app): only a NEW account. Writing into an existing one takes the owner's explicit Update.
    if (save.mode !== 'update') {
      if (account !== undefined)
        throw new InputRequestError(
          'conflict',
          save.mode === 'new'
            ? `${save.entry} is already the CLI name of ${account.label}: choose Update, or give the new account another CLI name. Nothing was typed`
            : `${account.label} is already saved: update the app, which asks whether to update it or save a new account. Nothing was typed`,
        );
      return 'new';
    }
    if (account === undefined)
      throw new InputRequestError(
        'not_found',
        `there is no account ${save.entry} to update: save it as a new account. Nothing was typed`,
      );
    // Only the account this card offers to update, decided again now from the store and the page (never any handle).
    const offered = savedForFields(loginFields(held), held.matchKey, listing, {
      ...(await this.choiceOf(held.request.sessionId)),
      ...(held.typedUsername === undefined ? {} : { typedUsername: held.typedUsername }),
    }).update;
    if (offered?.id !== account.id)
      throw new InputRequestError(
        'bad_request',
        `${account.label} is not the account this input can update: save it as a new account. Nothing was typed`,
      );
    // Another person: the page signs in someone the account is not (or the account has no username to say it is), or
    // the owner's box names another username than the one saved. Checked again under the store lock.
    const page = held.typedUsername;
    if (
      (page !== undefined && someoneElse(page, account)) ||
      (account.username !== undefined && kept.username !== undefined && someoneElse(kept.username, account))
    )
      throw new InputRequestError(
        'conflict',
        `the page is signing in someone else than ${account.label}: save it as a new account. Nothing was typed`,
      );
    return 'update';
  }

  /**
   * Hands a landed delivery to the login observer: the facts the card was drawn from, the fields, the values that
   * were not plain (for the observer's own yes-or-no echo look; they are already held in the redaction window) and
   * the account typed or kept and the SIGN-IN its facts go to: the one the owner tapped (already checked to be the
   * account's), else the account's sign-in the daemon matched to this target, else none (picked by hand elsewhere: no
   * fact is kept). Total.
   */
  private async observeLogin(
    held: Held,
    facts: InputTargetFacts,
    values: readonly InputFieldValue[],
    submitted: boolean,
    deliveredAt: number,
    login: LoginEntryId | undefined,
    tapped: SignInId | undefined,
    filledBy: LoginDelivery['by'],
    accountPassword: boolean,
  ): Promise<void> {
    const observer = this.deps.observer;
    const { request } = held;
    if (observer === undefined || request.target.kind === 'secret' || request.source !== undefined) return;
    try {
      const listing = login === undefined ? undefined : await this.listingOf(held, false);
      const account = listing?.accounts.find(each => each.id === login);
      const signIn =
        listing === undefined || account === undefined
          ? undefined
          : tapped === undefined
            ? signInOfAt(account.id, held.matchKey, listing)
            : listing.signIns.find(each => each.id === tapped && each.account === account.id);
      const secrets = request.fields
        .map((field, index) => (field.sensitivity === 'plain' ? undefined : values[index]?.text))
        .filter((text): text is string => text !== undefined);
      await observer.delivered({
        sessionId: request.sessionId,
        ...(account === undefined ? {} : { login: account.id }),
        ...(signIn === undefined ? {} : { signIn: signIn.id }),
        domains: signIn?.place.kind === 'site' ? placeKeys(signIn.place) : [],
        target: request.target,
        facts,
        fields: request.fields,
        secrets,
        submitted,
        ...(held.matchKey === undefined ? {} : { matchKey: held.matchKey }),
        surfaces: [...held.names],
        since: Date.parse(request.raisedAt),
        deliveredAt,
        by: filledBy,
        accountPassword,
      });
    } catch {
      // A fact not kept is a fact not kept: the delivery already happened.
    }
  }

  /**
   * Whether the ferret could have steered a page: it ran a page script in this session, or drove a page since `since`.
   * With no observer wired nothing is known, so every page counts as steered (the lock stays long). What a grant fill
   * and its ledger read; a page card's LOCK reads {@link steerOf}, per page.
   */
  private tainted(sessionId: string, since: number): boolean {
    return this.deps.observer?.tainted(sessionId, 'browser', since) ?? true;
  }

  /**
   * Whether the ferret could have steered THIS page since the card was raised ({@link LoginObserver.pageSteer}): what
   * decides if a code's card may say "the ferret never sees it". Fails closed: no observer, an unreadable time, a
   * terminal or a secret target all answer `true` for a page and `false` for the rest (a terminal reads its program).
   */
  private pageSteered(sessionId: string, facts: InputTargetFacts, raisedAt: string): boolean {
    if (facts.kind !== 'page') return false;
    const since = Date.parse(raisedAt);
    const pageSteer = this.deps.observer?.pageSteer;
    if (pageSteer === undefined) return true;
    return (
      pageSteer.call(this.deps.observer, sessionId, { id: facts.pageId, host: hostOf(facts.origin) }, since) !==
      undefined
    );
  }

  /**
   * A deliver that types from a saved account types only what the card would offer NOW, drawn by the same
   * `savedForFields` over the fields the owner did not type: never a 2FA code from an account that does not sign in here,
   * nothing by hand on a page a sign-in reaches through a provider, never a provider where it is not matched. A
   * `signIn` must be one of `entry`'s account (the same refusal whether it is another account's or none at all), and
   * the one the daemon matched here for that offer: the one tap is that sign-in's, and the facts of the write go to it.
   */
  private async guardOffered(
    held: Held,
    entry: LoginEntryId,
    signIn: SignInId | undefined,
    typed: ReadonlyMap<string, string>,
    makesCode: boolean,
    factor: TwoFactorId | undefined,
  ): Promise<TwoFactorId | undefined> {
    const listing = await this.listingOf(held);
    if (listing === undefined)
      throw new InputRequestError('unavailable', 'Ferretry could not read the saved accounts, so nothing was typed');
    if (!listing.accounts.some(account => account.id === entry))
      throw new InputRequestError('not_found', `there is no account ${entry}; nothing was typed`);
    if (signIn !== undefined && listing.signIns.find(each => each.id === signIn)?.account !== entry)
      throw new InputRequestError('bad_request', `that sign-in is not one of ${entry}; nothing was typed`);
    // At least one: an `entry` with every field typed was already refused (`typedValues`).
    const filled = loginFields(held).filter(field => !typed.has(field.id));
    const offer = savedForFields(filled, held.matchKey, listing, {
      ...(await this.choiceOf(held.request.sessionId)),
      hint: held.hint,
      codesHere: codesHere(held.request.observed, filled),
      ...(held.typedUsername === undefined ? {} : { typedUsername: held.typedUsername }),
    }).offers.find(each => each.id === entry);
    if (offer === undefined)
      throw new InputRequestError('bad_request', `${entry} is not offered for this target; nothing was typed`);
    if (signIn !== undefined && offer.signIn !== signIn)
      throw new InputRequestError(
        'bad_request',
        `that sign-in of ${entry} is not the one that signs in here; nothing was typed`,
      );
    if (!makesCode) return undefined;
    // The key a code is made from is one of THIS offer's buttons: the matched account's, holding a seed. Absent, the
    // first button, which is the key the vault would choose: named here so the code and its check are about one key.
    const keys = offer.codes ?? [];
    if (factor !== undefined && !keys.some(key => key.factor === factor))
      throw new InputRequestError(
        'bad_request',
        `that 2FA key is not one ${entry} makes codes from for this target; nothing was typed`,
      );
    return factor ?? keys[0]?.factor;
  }

  /**
   * At the write: a code the DAEMON makes never goes into a field that now looks like a password (R0b's upgrade wins:
   * that field is a secret from now on, and a code is not what it asks for). Refused before anything is opened, with
   * nothing typed. Where it may go ({@link codeTargetProblem}) was checked by {@link guardOffered} on the card's facts,
   * and `seen` is those very facts (the digest compare, or a look again that found them), so it holds here too; only
   * whether a code program reads the prompt is seen afresh, and that is what this checks.
   */
  private guardCodeTarget(
    held: Held,
    seen: Extract<ObserveResult, { readonly ok: true }>,
    codeFields: readonly InputRequestField[],
  ): void {
    const { request } = held;
    const now = observedAs(
      request.fields,
      seen.facts,
      held.upgraded,
      request.prompt,
      seen.codeProgram === true,
      this.pageSteered(request.sessionId, seen.facts, request.raisedAt),
    );
    if (codeFields.some(field => now.find(each => each.id === field.id)?.sensitivity === 'secret')) {
      held.request = { ...held.request, fields: now, sensitivity: strongestSensitivity(now) };
      throw new InputRequestError(
        'bad_request',
        'that field now looks like a password field, and Ferretry never types a code it made into one: type the value yourself. Nothing was typed',
      );
    }
  }

  /** The value a saved login types for one field. Refuses with the entry's name, never its value. */
  /**
   * The value of the copy a paste names, opened only to be typed. A copy that ended since the card was raised ends
   * the request: it can never be pasted now. One with a line break or a control character would press keys.
   */
  /**
   * Whether the copy under `name` is still live AND still the capture this card was raised for. Never the value: the
   * daemon's own record of it (`describe`). Asked inside the target's turn, right before the write.
   */
  private copyPinned(request: InputRequest, name: string): boolean {
    const meta = this.deps.sealed?.describe(request.sessionId, name);
    if (meta === undefined || meta.state !== 'live') return false;
    const pinned = request.source?.capturedAt;
    return pinned === undefined || meta.capturedAt === pinned;
  }

  private async openCopy(held: Held, name: string): Promise<string> {
    // A person may have taken the page over since the card was raised: nothing is typed, and the card ends.
    const refused = await this.deps.sealed?.refusal?.(held.request.sessionId, name, held.request.target);
    if (refused !== undefined) {
      await this.finish(held, 'refused', 'taken_over', undefined, { closeCard: true, tellAgent: true });
      throw new InputRequestError('conflict', refused, 'taken_over');
    }
    // Opened for the capture THIS card was raised for: a copy discarded and captured again under the name is another value.
    const value = this.deps.sealed?.open(held.request.sessionId, name, held.request.source?.capturedAt);
    if (value === undefined) {
      await this.finish(held, 'cancelled', 'copy_gone', undefined, { closeCard: true, tellAgent: true });
      throw new InputRequestError(
        'gone',
        `${copyHandle(name)} was discarded or expired, so there is nothing to paste`,
        INPUT_ERROR_CODES.gone,
      );
    }
    if (inputValueProblem(value, 'secret') !== undefined)
      throw new InputRequestError(
        'bad_request',
        `${copyHandle(name)} holds a line break or a control character, which would press keys; it cannot be pasted here`,
      );
    return value;
  }

  private async fill(field: InputRequestField, entry: LoginEntryId, factor: TwoFactorId | undefined): Promise<string> {
    const logins = this.deps.logins as InputLoginPort;
    const role = fillRoleFor(field.sensitivity);
    const value = await logins
      .fill(entry, role, this.deps.clock.now(), role === 'totp' && factor !== undefined ? { factor } : {})
      .catch((error: unknown) => {
        throw error instanceof LoginEntryError
          ? new InputRequestError(
              error.refusal === 'unknown_login' ? 'not_found' : 'bad_request',
              `${error.message}; nothing was typed`,
            )
          : new InputRequestError('unavailable', 'Ferretry could not open the account, so nothing was typed');
      });
    const problem = inputValueProblem(value, field.sensitivity);
    if (problem !== undefined)
      throw new InputRequestError('bad_request', 'that account cannot be typed here; nothing was typed');
    return value;
  }

  /**
   * Keeps the typed values in a saved login once they have been typed, in ONE change: a login card's username and
   * password land together. A failure never undoes the delivery: it says what happened in a fixed sentence and
   * the owner can save it from Settings. The record is KEPT, one per field kept.
   */
  private async save(
    held: Held,
    save: NonNullable<InputDeliverBody['save']>,
    kept: CheckedSave,
    by: InputActor,
  ): Promise<NonNullable<InputDeliverResult['saved']>> {
    const logins = this.deps.logins;
    if (logins === undefined) return { entry: save.entry, ok: false, problem: 'not saved' };
    try {
      await logins.save(save.entry, save.label, held.matchKey, kept.fields, kept.mode, held.typedUsername);
    } catch (error) {
      // The store changed between the check and the save (another card saved first): said plainly, never written over.
      const raced =
        error instanceof LoginEntryError &&
        (error.refusal === 'login_exists' || error.refusal === 'unknown_login' || error.refusal === 'invalid_change');
      return {
        entry: save.entry,
        ok: false,
        problem: raced
          ? clipAtWord(
              `The value was typed, but not saved: ${error.message}. Nothing saved was changed; save it from Settings › Accounts.`,
              240,
            )
          : 'The value was typed, but Ferretry could not keep it; save it from Settings › Accounts.',
      };
    }
    for (const field of ['username', 'password'] as const) {
      if (kept.fields[field] === undefined) continue;
      await this.deps.audit
        .saved({ sessionId: held.request.sessionId, requestId: held.request.id, actor: by, entry: save.entry, field })
        .catch(() => undefined);
    }
    return { entry: save.entry, ok: true };
  }

  /**
   * The look before the write found the target not as the card showed it (`looked`). It is looked for AGAIN
   * ({@link refound}); found exactly as the card showed it (a stale ref that still finds the same node), those facts
   * are typed into. Anything else is {@link redrawOrRefuse}d.
   */
  /**
   * The target looked for again when it is not as the card showed. For a grant fill (`underGrant`) nobody tapped
   * anything, so it neither redraws the card nor counts a failed check (R4, C25): it is a miss, and the card is the
   * owner's as raised.
   */
  private async lookAgain(
    held: Held,
    looked: ObserveResult,
    underGrant = false,
  ): Promise<Extract<ObserveResult, { readonly ok: true }>> {
    const again = await this.refound(held, looked);
    // Several look-alikes (`ambiguous`): the facts are what the card SHOWS, never what is typed into. The owner decides.
    const alone = again.ok && again.ambiguous !== true;
    if (alone && digestFacts(again.facts) === held.request.observedDigest) return again;
    // A page that re-rendered the field as the owner read the card: the ONE element PROVED the same (its label, form, frame and
    // document included) is typed into at once. A fact that differs is another kind of field maybe (a label that became a card's),
    // so the card is redrawn and classified again from what is seen now (`rebind`), and the owner approves what it says.
    // A code box is found again by what it is FOR, in the same sign-in the site moved, or the page did not (`sameSignIn`); any other field is
    // proved by being the very same one, nearly where it was (`replacedAsShown`).
    if (!underGrant && alone && this.provedSame(held, again.facts)) return again;
    if (underGrant) throw new GrantUnchecked();
    return await this.redrawOrRefuse(held, again, looked.ok ? 'target_changed' : 'target_gone');
  }

  /**
   * The target the card is for, looked for again (`InputTargetPort.refind`): a page looks for the same field (the
   * approved node first, then exactly one), a terminal is looked at again. A terminal sighting that is already the
   * same target needs no second look; a page's always gets one, because a pointer's first match is not "exactly one".
   */
  private async refound(held: Held, looked: ObserveResult): Promise<ObserveResult> {
    const { request, binding } = held;
    if (request.target.kind !== 'page' && binding !== undefined && looked.ok && mayRebind(binding, looked.facts))
      return looked;
    if (request.observed === undefined || this.deps.target.refind === undefined) return looked;
    return await this.deps.target.refind(
      request.sessionId,
      request.target,
      request.fields.map(pointerOf),
      request.observed,
    );
  }

  /**
   * What a target that is not as the card showed comes to. Nothing is typed either way:
   *
   * - the SAME target (`rebind.ts`) with something else changed: the card is redrawn — a new picture, digest and
   *   risk — nothing is counted, and the owner is asked to check it and send again;
   * - anything else (another origin, no such field, several look-alikes, a password field that became a text field,
   *   another program): a failed check, counted.
   *
   * A target that keeps changing ends the request once it was redrawn {@link INPUT_MAX_REBINDS} times.
   */
  private async redrawOrRefuse(held: Held, again: ObserveResult, code: InputReason): Promise<never> {
    const { request, binding } = held;
    if (binding === undefined || !again.ok || !mayRebind(binding, again.facts)) {
      await this.checkFailed(held, code);
      throw targetChanged(request.target.kind);
    }
    if (held.rebinds >= INPUT_MAX_REBINDS) {
      await this.finish(held, 'refused', 'check_failures', undefined, {
        closeCard: true,
        tellAgent: true,
        unsettled: true,
      });
      throw targetUnsettled(request.target.kind);
    }
    await this.rebind(held, again);
    throw targetRebound(request.target.kind);
  }

  /**
   * The card is redrawn from what was seen now: the same target, so the fields' risk, the picture and the digest are
   * taken again and the request waits for the owner. Nothing is typed and nothing is counted; it is audited.
   */
  private async rebind(held: Held, seen: Extract<ObserveResult, { readonly ok: true }>): Promise<void> {
    const { request } = held;
    held.rebinds += 1;
    held.names = [...new Set([...held.names, request.target.key, ...(seen.names ?? [])])];
    // Always the key of what was seen NOW: a prompt that left line mode (or a page that names no key) keeps no one-tap.
    rekey(held, this.matchKeyOf(seen), seen.noSavedSignIns === true);
    // A card redrawn onto another document than the one it was raised on says so, above any other flag but red.
    const moved =
      seen.facts.kind === 'page' && held.raisedOn !== undefined && seen.facts.navigationId !== held.raisedOn;
    if (moved) this.noteMove(held, seen.facts);
    // A form that now sends what is typed to another origin says so the same way, whatever else the card says.
    const flags = [
      ...(moved ? [NEW_DOCUMENT_FLAG] : []),
      ...(held.raisedActions !== undefined && actionOriginsOf(seen.facts) !== held.raisedActions
        ? [ACTION_MOVED_FLAG]
        : []),
    ];
    const classified = observedAs(
      request.fields,
      seen.facts,
      held.upgraded,
      request.prompt,
      seen.codeProgram === true,
      this.pageSteered(request.sessionId, seen.facts, request.raisedAt),
    );
    const fields = classified.map(field =>
      flags.length === 0 ? field : { ...field, risk: worstRisk([...flags, field.risk]) as InputRisk },
    );
    // The new picture is taken before the owner is asked again, exactly as at raise.
    const shot =
      seen.facts.kind === 'page'
        ? await this.deps.target.shoot?.(request.sessionId, request.target, seen.facts).catch(() => undefined)
        : undefined;
    if (shot === undefined) delete held.shot;
    else held.shot = shot;
    const copy =
      request.source === undefined ? undefined : this.deps.sealed?.describe(request.sessionId, request.source.name);
    const { pictured: _pictured, ...rest } = request;
    held.request = {
      ...rest,
      state: 'pending',
      fields,
      sensitivity: strongestSensitivity(fields),
      observed: await this.project(request.sessionId, seen.facts),
      risk: pasteRisk(worstRisk(fields.map(field => field.risk)), copy),
      risks: [...flags, ...classified.flatMap(field => (field.risk === undefined ? [] : [field.risk]))],
      observedDigest: digestFacts(seen.facts),
      ...(shot === undefined ? {} : { pictured: true as const }),
    };
    await this.record(held.request, 'input.rebound', { kind: 'daemon' }, this.auditOf(held.request));
  }

  /**
   * Files WHO moved the page (docs/input-requests.md, "Who moved the page"): the site when the login observer says the
   * ferret never acted on this page (or one sharing its storage) or ran a script in this session, else the ferret. It
   * asks from the beginning of time, not from the raise: the ferret picks when the card is raised, and an act it made
   * just before can land after it. The commit time of the raised-on document is not known, so every act counts. No
   * observer, or one that cannot be asked, files the ferret: what cannot be told is never trusted.
   */
  private noteMove(held: Held, facts: InputTargetFacts): void {
    if (held.movedBy === 'ferret') return;
    const { request } = held;
    const observer = this.deps.observer;
    const page = { id: request.target.key, host: placeOf(facts, undefined) };
    const unsteered =
      observer?.pageSteer !== undefined &&
      observer.pageSteer(request.sessionId, page, Number.NEGATIVE_INFINITY) === undefined;
    held.movedBy = unsteered ? 'site' : 'ferret';
  }

  /**
   * Whether what a re-find saw is the field the card showed, typed into on the same approval: a code card's box by what it is for
   * in the same sign-in ({@link sameSignIn}, once who moved the page is filed), any other field by being provably the same one.
   */
  private provedSame(held: Held, now: InputTargetFacts): boolean {
    const shown = held.request.observed;
    if (!held.request.fields.every(field => field.sensitivity === 'code'))
      return held.binding !== undefined && replacedAsShown(held.binding, shown, now);
    if (now.kind === 'page' && held.raisedOn !== undefined && now.navigationId !== held.raisedOn)
      this.noteMove(held, now);
    // The page's own word for the field may have changed what it is (a label that became a card number): that is a redraw.
    return (
      sameSignIn(shown, now, { movedBy: held.movedBy }) &&
      observedAs(held.request.fields, now, new Set(held.upgraded), held.request.prompt, false, false).every(
        field => field.sensitivity === 'code',
      )
    );
  }

  /**
   * Who moved the page this request waits on, once a Send found it on another document than the one it was raised on:
   * `site` (a redraw or redirect only the site made, which a re-find may trust) or `ferret`. `undefined`: the page has
   * not been seen to move, or the request is not a page's, or it has ended. The daemon's own record, never shown to a ferret.
   */
  pageMovedBy(requestId: string): PageMovedBy | undefined {
    const held = this.held.get(requestId);
    return held === undefined || isFinal(held.request) ? undefined : held.movedBy;
  }

  /** A check failed: nothing was typed. Three failures end the request; fewer leave it pending. */
  private async checkFailed(held: Held, reason: InputReason): Promise<void> {
    held.checkFailures += 1;
    held.request = { ...held.request, state: 'pending' };
    if (held.checkFailures >= INPUT_MAX_CHECK_FAILURES)
      await this.finish(held, 'refused', 'check_failures', undefined, { closeCard: true, tellAgent: true });
    else
      await this.record(held.request, 'input.refused', { kind: 'daemon' }, { ...this.auditOf(held.request), reason });
  }

  private async finish(
    held: Held,
    state: 'delivered' | 'refused' | 'expired' | 'cancelled',
    reason: InputReason | undefined,
    by: InputActor | undefined,
    options: FinishOptions,
  ): Promise<void> {
    // The request ends here: the ferret reads it as it is from now on.
    delete held.agentSees;
    const at = instant(this.deps.clock.now());
    const source =
      options.sealed === true
        ? ('sealed' as const)
        : options.entry === undefined
          ? ('typed' as const)
          : ('saved' as const);
    const outcome =
      state === 'delivered' && by !== undefined
        ? {
            at,
            by,
            submitted: options.submitted ?? false,
            source,
            ...(options.entry === undefined ? {} : { entry: options.entry }),
          }
        : undefined;
    const seen = held.request;
    const { observed: _seen, observedDigest: _digest, pictured: _pictured, ...rest } = held.request;
    const ended: InputRequest = {
      ...rest,
      state,
      ...(outcome === undefined ? {} : { outcome }),
    };
    // The picture was for the owner deciding; once the request ends nobody may need it, so it is let go.
    delete held.shot;
    const kind =
      state === 'delivered'
        ? 'delivered'
        : state === 'expired'
          ? 'expired'
          : state === 'refused'
            ? 'refused'
            : 'cancelled';
    // The final outcome is DURABLE before anyone is told it, in RAM or to a waiter: until the write lands the request still
    // reads `delivering`, as the journal does, so no reader can see `delivered` that a restart would not find. A value that
    // WAS typed and whose end could not be recorded is told as it is, an unknown outcome (the journal still says
    // `delivering`, so a restart reads the same), never as `delivered`. Only the audit, the card and the notice follow.
    const recorded = await this.journal(ended, kind, reason, options.submitted).then(
      () => true,
      () => false,
    );
    const unrecorded = !recorded && state === 'delivered';
    const request: InputRequest = unrecorded ? { ...rest, state: 'cancelled' } : ended;
    held.request = request;
    if (unrecorded || reason === 'outcome_unknown') held.reason = 'outcome_unknown';
    for (const wake of held.waiters) wake();
    held.waiters.clear();
    await this.record(ended, `input.${kind}`, by ?? { kind: 'daemon' }, {
      ...this.auditOf(seen),
      ...(reason === undefined ? {} : { reason }),
      ...(state === 'delivered'
        ? {
            source,
            submitted: options.submitted ?? false,
            ...(options.entry === undefined ? {} : { entry: options.entry }),
            ...(options.factor === undefined ? {} : { factor: options.factor }),
            ...(options.signIn === undefined ? {} : { signIn: options.signIn }),
            ...(options.saved === undefined ? {} : { saved: options.saved }),
            ...(held.pastedInto === undefined ? {} : { profileProgram: held.pastedInto.path }),
          }
        : {}),
    });
    if (options.closeCard)
      await this.deps.agenda.close(
        request.sessionId,
        request.agendaItemId,
        // A rule fill closes in a tap fill's words: every ferret reads every agenda, so naming the rule there would let
        // ferrets list which places have one (C26). The owner's input card says it, from `preapproval`.
        noteOf(state, reason, request.target.kind, options.unsettled === true) +
          (options.restoration === undefined ? '' : ` ${options.restoration}`),
      );
    // Nothing ends unseen: a card of a ferret that works by itself that ran out unanswered is told to its lead once, or said in words.
    if (state === 'expired' && held.reached !== undefined)
      await this.deps.agenda.expired?.(request.sessionId, held.reached.card, held.reached.id).catch(() => undefined);
    if (options.tellAgent)
      await this.deps.notifier.tell(
        request.sessionId,
        request.agendaItemId,
        tellOf(
          request,
          request.state,
          held.reason ?? reason,
          options.uncertain === true || held.reason === 'outcome_unknown',
          options.unsettled === true,
        ) + (options.restoration === undefined ? '' : ` ${options.restoration}`),
      );
  }

  /** The request a lead asked for on behalf of its helper, by its card. */
  private byAsker(lead: string, id: AgendaId): Held | undefined {
    for (const held of this.held.values()) {
      if (held.askedBy === lead && held.request.agendaItemId === id) return held;
    }
    return undefined;
  }

  private byCard(sessionId: string, id: AgendaId): Held | undefined {
    for (const held of this.held.values()) {
      if (held.request.sessionId === sessionId && held.request.agendaItemId === id) return held;
    }
    return undefined;
  }

  private view(held: Held): InputAgentView {
    const request = held.agentSees ?? held.request;
    const facts = request.observed;
    const terminal = facts?.kind === 'terminal' ? facts : undefined;
    const page = facts?.kind === 'page' ? facts : undefined;
    const pending = request.state === 'pending';
    return {
      id: request.agendaItemId,
      state: request.state,
      ...(terminal === undefined
        ? {}
        : {
            observed: {
              consumer: terminal.foreground.comm,
              echo: terminal.echo,
              recognised: terminal.recognisedConsumer,
            },
          }),
      ...(page === undefined ? {} : { observed: { consumer: hostOf(page.origin) } }),
      ...(request.outcome === undefined
        ? {}
        : { submitted: request.outcome.submitted, source: request.outcome.source }),
      ...(held.reason === 'outcome_unknown' ? { reason: held.reason, note: OUTCOME_UNKNOWN_AGENT_NOTE } : {}),
      ...(request.state === 'delivered' && held.saved !== undefined ? { note: held.saved } : {}),
      ...(pending && page?.challenge !== undefined
        ? {
            note: `The page is showing a captcha: hand it to the owner with browser_ask_owner ("complete the captcha") and wait; never try to solve it. ${request.agendaItemId} waits for the owner too.`,
          }
        : pending
          ? {
              // A standing rule's miss says NOTHING: the view is byte-identical to a sign-in no rule was ever about.
              note: `Waiting for the owner on ${request.agendaItemId}.`,
            }
          : request.outcome?.by.kind === 'rule'
            ? { note: 'Pasted under a rule the owner approved in advance.' }
            : request.outcome?.by.kind === 'sign-in-rule'
              ? { note: RULE_FILLED_AGENT_NOTE }
              : {}),
    };
  }

  /** A move that has already happened: the journal is a record of it, so a failure to write it is not fatal. */
  private async journalQuietly(
    request: InputRequest,
    kind: keyof typeof INPUT_JOURNAL_EVENT_TYPES,
    reason?: InputReason,
    submitted?: boolean,
  ): Promise<void> {
    await this.journal(request, kind, reason, submitted).catch(() => undefined);
  }

  /** A move that has NOT happened yet (a request, a write): it must be recorded first, and a failure is the caller's. */
  private async journal(
    request: InputRequest,
    kind: keyof typeof INPUT_JOURNAL_EVENT_TYPES,
    reason?: InputReason,
    submitted?: boolean,
    deliveryId?: string,
  ): Promise<void> {
    await this.deps.journal.publish(
      request.sessionId,
      {
        type: INPUT_JOURNAL_EVENT_TYPES[kind],
        requestId: request.id,
        agendaItemId: request.agendaItemId,
        sessionId: request.sessionId,
        target: { kind: request.target.kind, key: request.target.key },
        sensitivity: request.sensitivity,
        submit: request.submit,
        ...(request.source === undefined ? {} : { sealed: request.source.name }),
        state: request.state,
        ...(deliveryId === undefined ? {} : { deliveryId }),
        ...(submitted === undefined ? {} : { submitted }),
        ...(reason === undefined ? {} : { reason }),
        ...(kind === 'requested' || kind === 'delivering' ? { expiresAt: request.expiresAt } : {}),
        at: instant(this.deps.clock.now()),
      },
      request,
    );
  }

  private async record(
    request: InputRequest,
    event: InputAuditEvent,
    actor: Parameters<InputAudit['record']>[0]['actor'],
    detail: InputAuditDetail,
  ): Promise<void> {
    await this.deps.audit
      .record({
        event,
        sessionId: request.sessionId,
        actor,
        requestId: request.id,
        detail,
      })
      .catch(() => undefined);
  }
}

function requireOwner(caller: InputCaller): InputActor {
  if (caller.kind !== 'owner')
    throw new InputRequestError('forbidden', 'only the owner answers an input request; an agent cannot');
  return caller.actor;
}

/**
 * The owner's words for a Send the page target refused because "What agents may control › Browsers" is off (ruling #42
 * SF1, tightened by design: today the owner's Send typed whatever the switch said). Browsers' `PageInputTarget` is the
 * ONE gate, and it refuses in the agents' sentence (`agentControlRefusal('browser')`), which tells an agent to ask the
 * person. This only re-words that exact refusal for the person at the card, with the remedy; it checks no switch, and
 * any other error passes through as it came. Nothing was typed or held, and the card is pending again, so it can be
 * sent once Browsers is back on.
 */
const BROWSERS_OFF_FOR_OWNER =
  'Agents may no longer control browsers on this machine, so this input was not typed into the page. Turn on Browsers under What agents may control and try again, or dismiss the input.';

function inOwnerWords(error: unknown, kind: InputTarget['kind']): unknown {
  const browsersOff =
    kind === 'page' &&
    error instanceof ApiError &&
    error.code === 'forbidden' &&
    error.message === agentControlRefusal('browser');
  return browsersOff ? new InputRequestError('forbidden', BROWSERS_OFF_FOR_OWNER) : error;
}

function targetChanged(kind: InputTarget['kind']): InputRequestError {
  return new InputRequestError(
    'conflict',
    `what is on the ${surfaceWord(kind)} is no longer what the input showed; nothing was typed`,
    INPUT_ERROR_CODES.targetChanged,
  );
}

/** The target changed under the card but is the same target: the card was redrawn and nothing was counted. */
/**
 * The target a paste is SAVED at when the owner edited the card's name or scope (`body.place`): the request's own secret
 * target with that name and scope. Only a secure copy into the secret store may be moved; the project and the ferret are
 * never named here, the store resolves them from who asked.
 */
function placedTarget(
  request: InputRequest,
  pasted: string | undefined,
  place: NonNullable<InputDeliverBody['place']>,
): InputTarget {
  if (pasted === undefined || request.target.kind !== 'secret')
    throw new InputRequestError(
      'bad_request',
      'only a secure copy saved into the secret store has a name and scope to change',
    );
  const scope = place.scope ?? request.target.scope;
  return { kind: 'secret', key: place.name ?? request.target.key, ...(scope === undefined ? {} : { scope }) };
}

/** Whether the look at an edited place found the very place the card showed (so nothing was edited at all). */
function samePlaceFacts(looked: ObserveResult, shown: InputTargetFacts | undefined): boolean {
  return (
    looked.ok &&
    looked.facts.kind === 'secret' &&
    shown?.kind === 'secret' &&
    looked.facts.name === shown.name &&
    looked.facts.scope === shown.scope &&
    looked.facts.scopeId === shown.scopeId
  );
}

/** An edited place saves a NEW secret or nothing: a place that cannot be seen, or already holds a value, is refused in words. */
function refuseEditedPlace(looked: ObserveResult): void {
  if (!looked.ok)
    throw new InputRequestError(
      'bad_request',
      `${looked.sentence ?? 'Ferretry could not look at that place'}. Nothing was saved`,
    );
  if (looked.facts.kind === 'secret' && looked.facts.exists)
    throw new InputRequestError(
      'bad_request',
      `the secret ${looked.facts.name}${scopeWords(looked.facts)} already holds a value: a changed name or scope saves a new secret and never replaces one. Pick another name. Nothing was saved`,
    );
}

/** Where a saved copy is told to the ferret: the name and place, never a value. */
function savedWords(facts: Extract<InputTargetFacts, { readonly kind: 'secret' }>): string {
  return `Saved as the secret ${facts.name}${scopeWords(facts)}.`;
}

function targetRebound(kind: InputTarget['kind']): InputRequestError {
  return new InputRequestError(
    'conflict',
    `the ${surfaceWord(kind)} changed since the input was drawn, but it is the same ${kind === 'terminal' ? 'prompt' : 'field'}: Ferretry looked again and redrew the input; check it and send again. Nothing was typed`,
    INPUT_ERROR_CODES.targetRebound,
  );
}

/** The last failed check ended the request: the owner is told why in plain words, and what to do. */
function targetUnsettled(kind: InputTarget['kind']): InputRequestError {
  return new InputRequestError(
    'gone',
    `the ${surfaceWord(kind)} kept changing, so nothing was typed and this request ended; ask the ferret to request again`,
    INPUT_ERROR_CODES.targetUnsettled,
  );
}

const surfaceWord = (kind: InputTarget['kind']): string =>
  kind === 'terminal' ? 'terminal' : kind === 'secret' ? 'secret store' : 'page';

/** The host of an origin the browser reported, or the origin itself when it does not parse. */
function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

const NO_PAGE_HOST =
  'Ferretry could not establish which page this copy came from, so nothing was saved (a saved page copy is limited to its page)';

/** The field a raise names, as the card holds it before the daemon has looked: labelled, no risk yet. */
function cardField(field: InputFieldRaise): InputRequestField {
  return {
    id: field.id,
    label: field.label ?? FIELD_LABELS[field.sensitivity],
    sensitivity: field.sensitivity,
    ...(field.element === undefined ? {} : { element: field.element }),
  };
}

/** A field brought back from the journal, which keeps only the sensitivity: a terminal's one value. */
function restoredField(sensitivity: InputSensitivity): InputRequestField {
  return { id: INPUT_SINGLE_FIELD_ID, label: FIELD_LABELS[sensitivity], sensitivity };
}

/** What the target adapter is told about a field: its id and the element it names, never its label. */
function pointerOf(field: { readonly id: string; readonly element?: InputRequestField['element'] }): InputTargetField {
  return field.element === undefined ? { id: field.id } : { id: field.id, element: field.element };
}

const UPGRADED_FLAG = 'Treated as a secret: this is a password field.';
/** The ferret's words that ask for a password, PIN or passphrase. */
const PASSWORD_WORDS = /pass(?:word|phrase|wd)|(?:^|[^a-z])pin(?:[^a-z]|$)/iu;
const AMBER_AT_LEAST: Readonly<Record<InputRisk['level'], InputRisk['level']>> = {
  green: 'amber',
  neutral: 'amber',
  amber: 'amber',
  red: 'red',
};

/**
 * The fields as the daemon handles them, each with its flag. A page's own word for a field (`pickedOnPage`: a code, a card)
 * beats the ferret's pick. A `code` field whose target is a password (`passwordTarget`) is a `secret` from then on
 * (`upgraded`, never undone): hidden, locked, masked, blocking the ferret's typing, journalled as `secret`, flagged amber.
 */
function observedAs(
  fields: readonly InputRequestField[],
  facts: InputTargetFacts,
  upgraded: Set<string>,
  prompt: string,
  /** The daemon saw a code program this account cannot replace in the foreground (`ObserveResult.codeProgram`). */
  codeProgram: boolean,
  /** The ferret could have steered the page this card is on ({@link LoginObserver.pageSteer}); never for a terminal. */
  steered: boolean,
): InputRequestField[] {
  return fields.map(raised => {
    const field = pickedOnPage(facts, raised, FIELD_LABELS);
    // The ferret's own words (prompt, label, id) only ever RAISE a code to a secret; look-alike spellings count (lock.ts).
    const said = [prompt, field.label, field.id].some(
      word => PASSWORD_WORDS.test(matchable(word)) || spellsPassword(word) || lookAlike(word),
    );
    if (field.sensitivity === 'code' && (said || passwordTarget(facts, field.id, codeProgram))) upgraded.add(field.id);
    if (!upgraded.has(field.id)) return { ...field, risk: riskOf(field, facts, { codeProgram, steered }) };
    const secret = { ...field, sensitivity: 'secret' as const };
    return {
      ...secret,
      risk: { level: AMBER_AT_LEAST[riskOf(secret, facts, { codeProgram, steered }).level], reason: UPGRADED_FLAG },
    };
  });
}

/** A held card's fields as the saved-login view reads them: each secret the page says is a card or code field is barred. */
function loginFields(held: Held): readonly (InputRequestField & { readonly barred: boolean })[] {
  const facts = held.request.observed;
  return held.request.fields.map(field => ({
    ...field,
    barred: facts !== undefined && barredFromLoginPassword(facts, field),
  }));
}

/**
 * A raise's fields must suit its surface: a terminal shows ONE prompt at a time, so it takes one value with no
 * element (a second prompt is a chained request); every field of a page names the element it goes into.
 */
function guardFields(target: InputTarget, fields: readonly InputFieldRaise[]): void {
  if (target.kind === 'secret') {
    if (fields.length !== 1 || fields[0]?.element !== undefined)
      throw new InputRequestError('bad_request', 'a secret holds one value: raise it with one field and no element');
    return;
  }
  if (target.kind === 'terminal') {
    if (fields.length !== 1)
      throw new InputRequestError(
        'bad_request',
        'a terminal shows one prompt at a time: ask for one value, then raise the next with chain',
      );
    if (fields[0]?.element !== undefined)
      throw new InputRequestError('bad_request', 'a terminal field names no element: the value goes to its prompt');
    return;
  }
  if (fields.some(field => field.element === undefined))
    throw new InputRequestError('bad_request', 'name the element each field goes into: a ref or a selector');
}

/**
 * The typed values of a Send, each by its field and checked for what its field may take, before anything is
 * looked at or typed. Every field is covered: typed here, or left to the saved login the Send names.
 */
function typedValues(request: InputRequest, body: InputDeliverBody): Map<string, string> {
  const typed = new Map<string, string>();
  const take = (field: InputRequestField | undefined, padded: string): void => {
    if (field === undefined) throw new InputRequestError('bad_request', 'that field is not on this input');
    const value = unpadInputValue(padded);
    if (value === undefined) throw new InputRequestError('bad_request', 'the value was not sent in the expected form');
    const problem = inputValueProblem(value, field.sensitivity);
    if (problem !== undefined) throw new InputRequestError('bad_request', problem);
    typed.set(field.id, value);
  };
  if (body.padded !== undefined) {
    if (request.fields.length !== 1)
      throw new InputRequestError('bad_request', 'this input asks for several values: send each by its field');
    take(request.fields[0], body.padded);
  }
  for (const each of body.fields ?? [])
    take(
      request.fields.find(field => field.id === each.field),
      each.padded,
    );
  const missing = request.fields.filter(field => !typed.has(field.id));
  if (missing.length > 0 && body.entry === undefined)
    throw new InputRequestError(
      'bad_request',
      `fill every field before Send: ${missing.map(field => field.id).join(', ')} ${missing.length === 1 ? 'is' : 'are'} empty`,
    );
  if (missing.length === 0 && body.entry !== undefined && body.padded === undefined && body.fields !== undefined)
    throw new InputRequestError(
      'bad_request',
      'every field was typed, so there is nothing for the saved login to fill',
    );
  return typed;
}

/**
 * Whether a delivered value is held in the redaction window (masked from every read): everything but a `plain` value.
 * A one-time `code` is masked like a `secret` (owner ruling 17 Dec: typed for the ferret, never shown to it), whether
 * the owner typed it or the daemon made it from a saved 2FA seed. Fails closed: a sensitivity this does not name is masked.
 */
function maskedFromReads(field: InputRequestField): boolean {
  return field.sensitivity !== 'plain';
}

const PLAIN_FLAG = INPUT_PLAIN_VALUE_NOTICE;
/**
 * A page card redrawn onto a new document: the field looks the same, but the page may not be the one you were asked
 * on. The card shows the origin and the picture, not the address, so that is what the owner is sent to check.
 */
const NEW_DOCUMENT_FLAG: InputRisk = {
  level: 'amber',
  reason:
    'The page loaded a new document since you were asked: check the picture, and open the page if you are not sure it is the one you meant.',
};
/** A form that now sends what is typed to another origin than when the owner was asked: the card shows the page, not the form. */
const ACTION_MOVED_FLAG: InputRisk = {
  level: 'amber',
  reason:
    'The form this field belongs to now sends what you type to another site than when you were asked: do not send unless you meant that.',
};
const PRIVATE_FLAG =
  'This value will show on screen as it is typed, and the ferret can read the terminal as soon as you send it.';
/**
 * A one-time code at a PROVED reader (a recognised program, or a code program Ferretry proved, on a page the ferret did
 * not steer): Ferretry holds it out of every read of the ferret, so the card says so, neutral. It is never shown for a
 * reader that is not proved: the code reaches that program in clear and the ferret may read what it writes
 * ({@link riskOf}, {@link pageRiskOf}).
 */
const CODE_FLAG: InputRisk = { level: 'neutral', reason: INPUT_CODE_HIDDEN_NOTICE };
/** A code where the reader is not proved: it is held out of the ferret's reads, but the card promises nothing more. */
const CODE_UNPROVED_ASK =
  'One-time code: Ferretry holds it out of what the ferret reads, but where it goes is not proved.';
/** A code on a page the ferret used since it asked: a script of the ferret's own could read or re-encode it. */
const CODE_STEERED_FLAG: InputRisk = {
  level: 'amber',
  reason:
    'The ferret used this page after asking you, so it could read the code as you type it: send it only if you meant this page.',
};

/**
 * The flag a card carries, from what was seen at the target: it is never a refusal, the owner decides. The
 * sentence is fixed text (no program name, nothing the terminal showed), so it is safe to show and to log.
 */
function riskOf(
  field: Pick<InputRequestField, 'id' | 'sensitivity'>,
  facts: InputTargetFacts,
  seen: { readonly codeProgram: boolean; readonly steered: boolean },
): InputRisk {
  const { sensitivity } = field;
  if (sensitivity === 'plain') return { level: 'red', reason: PLAIN_FLAG };
  if (facts.kind === 'secret')
    return facts.exists
      ? { level: 'amber', reason: 'This replaces the value the secret holds now; the old value is gone for good.' }
      : {
          level: 'green',
          reason: `Saved encrypted${scopeWords(facts)}; ferrets can use it by name and never read it.`,
        };
  if (facts.kind === 'page') return pageRiskOf(field, facts, seen.steered);
  if (sensitivity === 'private') return { level: 'amber', reason: PRIVATE_FLAG };
  // A code may echo, so the echo checks are skipped, but WHO reads it is checked first: "the ferret never sees it" is
  // promised only for a proved reader, never for a program Ferretry could not prove (it may write the code where the ferret reads it).
  if (sensitivity === 'code') {
    if (facts.program === undefined) return UNVERIFIED_FLAG;
    if (facts.canonical !== true) return RELAY_FLAG;
    if (!facts.recognisedConsumer && !seen.codeProgram) return UNKNOWN_PROGRAM_FLAG;
    return CODE_FLAG;
  }
  if (facts.echo === 'on')
    return {
      level: 'amber',
      reason:
        'The terminal is echoing what is typed, so the value will show on screen; Ferretry hides it from the ferret for a while.',
    };
  if (facts.echo !== 'off')
    return {
      level: 'amber',
      reason: 'Ferretry could not tell whether the terminal echoes, so the value may show on screen.',
    };
  if (facts.program === undefined) return UNVERIFIED_FLAG;
  if (facts.canonical !== true) return RELAY_FLAG;
  if (!facts.recognisedConsumer) return UNKNOWN_PROGRAM_FLAG;
  return { level: 'green', reason: 'Typing is hidden and the program is one known to ask for a password.' };
}

const UNKNOWN_PROGRAM_FLAG: InputRisk = {
  level: 'amber',
  reason:
    'The program reading the terminal is a bare shell or not one known to ask for secrets, so the value may land somewhere unexpected.',
};

/**
 * The program reading the terminal could not be PROVED: a process of its foreground group is not a program the kernel
 * shows came from a root-controlled place (a shell that renamed itself `sudo`, a `read -s` in a pipeline sudo leads),
 * or a process of another session holds the terminal open. Never green, and the lock stays full.
 */
const UNVERIFIED_FLAG: InputRisk = {
  level: 'amber',
  reason:
    'Unverified: Ferretry could not prove which program is reading the terminal, so the name it shows may be a disguise and the value may land somewhere unexpected.',
};

/**
 * The proved program reads the terminal key by key (raw or readline mode, or a mode that could not be read): a relay
 * such as `ssh -t` or `docker exec -it` passes every key on to a reader outside this machine's foreground group. A
 * real password prompt (getpass, readpassphrase, Go's ReadPassword) reads in line mode. Never green.
 */
const RELAY_FLAG: InputRisk = {
  level: 'amber',
  reason:
    'The terminal is not reading a line, so the program may be passing each key on to something else (a remote shell or a container) rather than asking for a password itself.',
};

const PAGE_PRIVATE_FLAG = 'This value will show on the page, and the ferret can read the page as soon as you send it.';
/**
 * A page field's flag, worst first: the field the agent named is missing or hidden, covered or off screen, the page is not secure (http
 * crosses the network in the clear), the field sits in a frame from another site, or a secret is going into a
 * field that is not a password field (it will show on the page). Fixed sentences only, like the terminal's.
 */
function pageRiskOf(
  field: Pick<InputRequestField, 'id' | 'sensitivity'>,
  facts: Extract<InputTargetFacts, { readonly kind: 'page' }>,
  /** The ferret could have steered this page since it asked ({@link LoginObserver.pageSteer}). */
  steered = true,
): InputRisk {
  const found = facts.fields.find(each => each.fieldId === field.id);
  if (found === undefined || !found.visible)
    return {
      level: 'amber',
      reason: 'Ferretry could not see this field on the page, so the value may land somewhere unexpected.',
    };
  if (found.covered === true)
    return {
      level: 'amber',
      reason: 'Something on the page covers this field, or it is off screen, so you cannot see where the value goes.',
    };
  if (!facts.secure)
    return { level: 'amber', reason: 'The page is not https, so the value crosses the network unencrypted.' };
  if (found.frameOrigin !== facts.origin)
    return { level: 'amber', reason: 'This field is inside a frame from another site, not the page itself.' };
  if (field.sensitivity === 'private') return { level: 'amber', reason: PAGE_PRIVATE_FLAG };
  // Where a code lands still counts (the checks above): a code typed into the wrong place is the one way to abuse it.
  // A page the ferret steered is one its own script could read, so the card promises nothing there.
  if (field.sensitivity === 'code') return steered ? CODE_STEERED_FLAG : CODE_FLAG;
  // Only a password input masks what is typed. `autocomplete="current-password"` is a hint about the field's role
  // and leaves a text input showing the value, so it never earns green.
  if (found.field.type?.toLowerCase() !== 'password')
    return { level: 'amber', reason: 'This is not a password field, so the value will show on the page.' };
  return { level: 'green', reason: 'A password field on a secure page, as the browser reported it.' };
}

/** What a fresh code request says first: the site did not accept the last code. */
const CODE_NOT_ACCEPTED = 'The last code was not accepted: send a new one.';

/**
 * What is said when a third code for one place in ten minutes was refused: nothing more is asked, so the account is not
 * locked. The owner's line (`forOwner`) says what to do; the ferret's says to raise no more.
 */
function codeStopSentence(place: string, forOwner: boolean): string {
  const said = `Ferretry stopped asking for codes for ${place} after ${String(CODE_REJECTION_LIMIT)} rejected codes in 10 minutes.`;
  return forOwner
    ? `${said} Take the page to finish signing in.`
    : `${said} Do not raise another code request for it; the owner takes the page to finish signing in.`;
}

/** A title cut to what an agenda card holds, on a word where it can be. */
function clipped(title: string): string {
  if (title.length <= MAX_AGENDA_TITLE_LENGTH) return title;
  return clipAtWord(title, MAX_AGENDA_TITLE_LENGTH);
}

/**
 * Whether the daemon may type a code it made into a card's code fields, from what IT saw ({@link codeTargetProblem}):
 * the card offers "Use code from Ferretry" only then. A card with no code field offers none.
 */
function codesHere(facts: InputTargetFacts | undefined, fields: readonly InputRequestField[]): boolean {
  const ids = fields.filter(field => fillRoleFor(field.sensitivity) === 'totp').map(field => field.id);
  return ids.length > 0 && codeTargetProblem(facts, ids) === undefined;
}

/**
 * Who the page a card is raised on is signing in: what the ferret typed into an identifier field of THAT page (by the
 * browser's page id) in a document on the card's own host. Nothing for a terminal, another page, or another host.
 */
/** What "Save as" keeps once the value is typed, as `guardSave` checked it: the fields and the owner's choice. */
interface CheckedSave {
  readonly fields: LoginFieldValues;
  readonly mode: 'new' | 'update';
}

function typedUsernameAt(
  identities: InputRequestServiceDependencies['identities'],
  sessionId: string,
  facts: InputTargetFacts,
  matchKey: string | undefined,
): Pick<Held, 'typedUsername'> {
  if (identities === undefined || facts.kind !== 'page' || matchKey === undefined) return {};
  const typed = identities.at(sessionId, facts.pageId, matchKey);
  return typed === undefined ? {} : { typedUsername: typed };
}

function titleOf(fields: readonly InputRequestField[]): string {
  const kinds = new Set(fields.map(field => field.sensitivity));
  if (fields.length > 1 && kinds.has('secret') && kinds.has('plain')) return LOGIN_TITLE;
  return TITLES[strongestSensitivity(fields)];
}

function askOf(facts: InputTargetFacts, fields: readonly InputRequestField[]): string {
  // The ask repeats the card's promise, so it makes it only where the field's own flag does (a code at a proved reader).
  const codeAsk = fields.some(field => field.sensitivity === 'code' && field.risk?.level !== 'neutral')
    ? CODE_UNPROVED_ASK
    : INPUT_CODE_HIDDEN_NOTICE;
  const it = fields.length === 1 ? 'it' : 'them';
  const where = facts.kind === 'terminal' ? 'Type it into the terminal' : `Type ${it} into the page`;
  if (fields.some(field => field.sensitivity === 'plain')) return `${where}. ${PLAIN_FLAG}`;
  return fields.some(field => field.sensitivity === 'code') ? `${where}. ${codeAsk}` : where;
}

function auditDetail(request: InputRequest): InputAuditDetail {
  const facts = request.observed;
  return {
    targetKind: request.target.kind,
    sensitivity: request.sensitivity,
    ...(facts?.kind === 'terminal' ? { recognised: facts.recognisedConsumer } : {}),
    ...(request.source === undefined ? {} : { copy: request.source.name }),
  };
}

/** Where a secret applies, as the card and the agenda say it: a machine save says so too. */
function scopeWords(facts: Extract<InputTargetFacts, { readonly kind: 'secret' }>): string {
  return facts.scope === undefined
    ? ' on this machine'
    : facts.scope === 'project'
      ? ` in project ${facts.scopeId ?? ''}`
      : ' for this ferret only';
}

/** A paste's ask: what is pasted and where it came from, in the daemon's words. There is nothing to type. */
function pasteAskOf(copy: CopyMeta, facts: InputTargetFacts): string {
  const from = copy.from.origin ?? copy.from.path ?? copy.from.program ?? copy.from.kind;
  const into =
    facts.kind === 'terminal'
      ? 'the terminal'
      : facts.kind === 'secret'
        ? `the secret ${facts.name}${scopeWords(facts)}${facts.exists ? ', replacing its value' : ''}`
        : `a field on ${hostOf(facts.origin)}`;
  return `Paste the secure copy ${copy.name} into ${into}. It is ${copy.handle}, ${String(copy.length)} characters, from ${from}. You type nothing.`;
}

/** What the target's own turn answers when the copy ended after it was opened; it never reaches the ferret or the card. */
const COPY_ENDED = 'the copy ended before it could be typed';

const SEEN_FLAG = 'The ferret saw this value before it was sealed, so it is not protected; consider rotating it.';
const UNKNOWN_FLAG =
  'Ferretry could not check whether the ferret already saw this value, so it may not be protected; consider rotating it if it matters.';
const PAGE_READ_FLAG =
  'The ferret may have read this value on the page before it was sealed, so it may not be protected; consider rotating it if it matters.';

/**
 * A copy is green only when nothing says the ferret may have seen it. One it saw (`found`) is not protected, and one whose
 * confidentiality was never established (a transcript that could not be read, a page the ferret may have read first) may
 * not be: both are amber, and the card says which without claiming that anything leaked.
 */
function pasteRisk(risk: InputRisk | undefined, copy: CopyMeta | undefined): InputRisk | undefined {
  if (copy === undefined) return risk;
  const reason =
    copy.exposure.transcript === 'found'
      ? SEEN_FLAG
      : copy.exposure.transcript === 'unknown'
        ? UNKNOWN_FLAG
        : copy.exposure.pageReadBeforeCapture === true
          ? PAGE_READ_FLAG
          : undefined;
  if (reason === undefined) return risk;
  // What the target already said (a replaced secret is gone for good, say) stays: the exposure is said AFTER it, never instead.
  const said = risk !== undefined && risk.level !== 'green' && risk.reason !== '' ? `${risk.reason} ` : '';
  return { level: risk?.level === 'red' ? 'red' : 'amber', reason: `${said}${reason}` };
}

/**
 * What a rule never does unasked, whatever it names: paste a copy the ferret had already seen (it is not
 * protected, and the owner should be told), replace a value the secret store holds now (the old one is gone
 * for good), or paste into a page field the card would flag. Each waits for the owner on the card, which says so.
 */
function ruleMayPaste(copy: CopyMeta, facts: InputTargetFacts, fields: readonly InputRequestField[]): boolean {
  // An exposed value always asks: one the ferret saw, one it MAY have seen (a transcript that could not be read, a page it
  // read before the copy), and so one nothing can promise is still a secret.
  if (copy.exposure.transcript !== 'clean' || copy.exposure.pageReadBeforeCapture === true) return false;
  if (facts.kind === 'secret') return !facts.exists;
  // On a page, a rule names the TOP page's origin, so it pastes unasked only where the card would be green for
  // every field: a visible, uncovered password field of that very page (not a frame from another site), on https,
  // with no challenge showing. Anything the card would flag waits for the owner.
  if (facts.kind === 'page')
    return facts.challenge === undefined && fields.every(field => pageRiskOf(field, facts).level === 'green');
  return true;
}

/** A target that does not show what is typed: a terminal with echo off, or a page whose fields are all password fields. */
function hidesTyping(facts: InputTargetFacts): boolean {
  if (facts.kind === 'secret') return true;
  return facts.kind === 'terminal'
    ? facts.echo === 'off'
    : facts.fields.every(field => field.field.type === 'password');
}

/** The owner sees origin/path only; even synthetic adapter facts cannot expose query or fragment material. */
function displayAction(action: string): string {
  try {
    const url = new URL(action);
    const hash = action.indexOf('#');
    const query = action.indexOf('?');
    const suffix = (query >= 0 && (hash < 0 || query < hash) ? '?[redacted]' : '') + (hash >= 0 ? '#[redacted]' : '');
    return (url.origin + url.pathname).slice(0, 256 - suffix.length) + suffix;
  } catch {
    return '[unreadable destination]';
  }
}

/**
 * How a card closes, in plain words. A target that kept changing under the card and one that became ANOTHER target
 * end with the same reason but are told apart: only the first invites the ferret to simply ask again.
 */
function noteOf(state: string, reason: InputReason | undefined, kind: InputTarget['kind'], unsettled: boolean): string {
  if (reason === 'check_failures')
    return unsettled
      ? `The ${surfaceWord(kind)} kept changing, so nothing was typed. Ask the ferret to request again.`
      : `The ${surfaceWord(kind)} is no longer what you approved, so nothing was typed. Look at it before the ferret asks again.`;
  // An expiry says so once: "Input request expired.", not "Input request expired: expired."
  return reason === undefined || reason === state
    ? `Input request ${state}.`
    : `Input request ${state}: ${reason.replaceAll('_', ' ')}.`;
}

/** Why a request ended, in the words the ferret is told: never a bare wire code. */
function reasonWords(reason: InputReason, kind: InputTarget['kind'], unsettled: boolean): string {
  if (reason !== 'check_failures') return reason.replaceAll('_', ' ');
  return unsettled
    ? `the ${surfaceWord(kind)} kept changing`
    : `the ${surfaceWord(kind)} is no longer what the owner approved`;
}

function tellOf(
  request: InputRequest,
  state: string,
  reason: InputReason | undefined,
  uncertain: boolean,
  unsettled: boolean,
): string {
  const { key } = request.target;
  const kind = request.target.kind;
  // The ferret names a page by its tool and reference words, `browser` (`browser_request_input`, `%browser:app`).
  const named = toolWord(kind);
  const surface = surfaceWord(kind);
  const tool = `${named}_request_input`;
  if (kind === 'secret') return storeTellOf(request, state, reason, uncertain, unsettled);
  if (uncertain)
    return `${request.agendaItemId} was interrupted while the owner's value was going into %${named}:${key}; it may be partly or fully typed there. Read the ${surface} before you act at once; if you still need a value, raise a fresh ${tool}, or ask the owner to take over the ${surface}.`;
  if (state === 'delivered' && request.outcome?.by.kind === 'sign-in-rule')
    return `${request.agendaItemId}: Ferretry filled the sign-in on %${named}:${key} under a rule the owner approved in advance. Read the ${surface} to continue.`;
  if (state === 'delivered' && request.source !== undefined)
    return `${request.agendaItemId}: ${copyHandle(request.source.name)} was pasted into %${named}:${key}. Read the ${surface} to continue.`;
  if (state === 'delivered')
    return `${request.agendaItemId} was answered and typed into %${named}:${key}. Read the ${surface} to continue.`;
  return `${request.agendaItemId} ended without a value (${state}${reason === undefined ? '' : `: ${reasonWords(reason, kind, unsettled)}`}). If you still need a value, raise a fresh ${tool}, or ask the owner to take over the ${surface}.`;
}

/** What the agent is told about a paste into the secret store: it never reads the store, so it is told whether the name now holds the copy. */
function storeTellOf(
  request: InputRequest,
  state: string,
  reason: InputReason | undefined,
  uncertain: boolean,
  unsettled: boolean,
): string {
  const { key } = request.target;
  const handle = copyHandle(request.source?.name ?? '');
  if (uncertain)
    return `${request.agendaItemId} was interrupted while ${handle} was being saved as the secret ${key}; it may or may not hold it now. Ask the owner to check the secret in Settings before you use \${secret:${key}}.`;
  if (state === 'delivered')
    return `${request.agendaItemId}: ${handle} was saved as the secret ${key}. Use it as \${secret:${key}}; you can never read it.`;
  return `${request.agendaItemId} ended without saving ${handle} (${state}${reason === undefined ? '' : `: ${reasonWords(reason, request.target.kind, unsettled)}`}). If you still need it saved, ask the owner.`;
}

/** What the ferret's view says once a standing rule filled its card: never which rule, never the account. */
const RULE_FILLED_AGENT_NOTE = 'Filled under a rule the owner approved in advance.';

/** The line a paste card that a rule did not fill after all carries: the same words whatever went wrong. */
const RULE_MISS_CONTEXT_LINE = "A paste rule you approved didn't apply here, so you're asked as usual.";

/**
 * The owner's note on a card about the grant tried on it: filled, or did not apply (and why, when
 * known). `undefined` for a grant that names no rule (it fills nothing either: `actorOf`).
 */
function preapprovalOf(
  grant: SignInGrant,
  outcome: 'filled' | 'did-not-apply',
  reason?: GrantMissReason,
): InputRequest['preapproval'] {
  const why = outcome === 'did-not-apply' && reason !== undefined ? { reason } : {};
  return grant.rule === undefined
    ? undefined
    : { by: 'rule', rule: grant.rule.id, revision: grant.rule.revision, outcome, ...why };
}

/** Who a grant fill is recorded as: the standing rule at the revision the passkey approved. */
function actorOf(grant: SignInGrant): InputActor | undefined {
  return grant.rule === undefined
    ? undefined
    : { kind: 'sign-in-rule', rule: grant.rule.id, revision: grant.rule.revision };
}

/** One grant that was tried on a card and did not fill it, and why. */
interface GrantMiss {
  readonly grant: SignInGrant;
  readonly reason: GrantMissReason;
}

/** A grant's second match, at the write, failed: nothing is typed, and the card stays for the owner. */
class GrantMissed extends Error {
  constructor(readonly reason: GrantMissReason) {
    super('a pre-approval did not cover this input; nothing was typed');
    this.name = 'GrantMissed';
  }
}

/** A grant could not be checked again before the write (its registry or the accounts unreadable): nothing is typed. */
class GrantUnchecked extends Error {
  constructor() {
    super('a pre-approval could not be checked again; nothing was typed');
    this.name = 'GrantUnchecked';
  }
}

/** What a write under a grant does beyond a tap's: matches again on what was looked at, and clears a password later. */
interface GrantWrite {
  /** Throws (nothing typed) when the grant, read again, no longer covers the facts just seen. */
  recheck(seen: Extract<ObserveResult, { readonly ok: true }>): Promise<void>;
  /** Whether the grant is still held, asked synchronously as the last thing before the write. */
  held(): boolean;
  /** A page password was typed, or may have been: what to check and empty before the hold (`holdMs`, on `names`) ends. */
  typed(job: ClearJob, holdMs: number, names: readonly string[]): void;
  /**
   * The write may have typed something and could not say (`did-not-move-on`), or a standing rule's terminal reader
   * changed before Enter (`program-changed`): the grant stops.
   */
  uncertain(because: 'did-not-move-on' | 'program-changed'): Promise<void>;
}

/** The word a ferret's tools and references use for a target kind: a page is the browser's (`%browser:`, §4.7). */
function toolWord(kind: InputTarget['kind']): string {
  return kind === 'page' ? 'browser' : kind;
}
