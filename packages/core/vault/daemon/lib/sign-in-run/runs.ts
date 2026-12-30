import type { FerretId } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import {
  INPUT_MAX_EXPIRY_SECONDS,
  SIGN_IN_HOLD_SECONDS,
  SIGN_IN_SAVED_HERE,
  isSignInOrigin,
  type InputRequestField,
  type InputTarget,
  type PageFacts,
  type SignInRun,
  type SignInRunAsk,
  type SignInSaveBody,
  type SignInSaveResult,
} from '../../../contract/index.ts';
import { automaticKeysInOfferOrder, matchedSignIns, suggestedNewAccount, type PlaceKey } from '../inputs/borrowed.ts';
import { someoneElse, type SavedListing } from '../inputs/saved-logins.ts';
import { scriptedSince } from '../inputs/borrowed-grants.ts';
import { InputRequestError } from '../inputs/errors.ts';
import type { SetHost } from '../inputs/secret-set.ts';
import { SIGN_IN_TITLE } from '../inputs/ports.ts';
import type { Held } from '../inputs/service.ts';
import {
  INPUT_ERROR_CODES,
  inputValueProblem,
  unpadInputValue,
  type InputActor,
  type InputAgentView,
  type InputDeliverBody,
  type InputDeliverResult,
  type InputRequest,
} from '../inputs/wire.ts';
import { SignInHolder, type KeptAccount } from './holder.ts';
import { boxIdsOf, fitOf, RUN_SENTENCES, VaultSignInRun, type RunSaved, type RunSettle } from './run.ts';

/**
 * THE SIGN-IN RUNS OF ONE INPUT SERVICE (docs/input-requests.md, "A sign-in is one request"): it opens a run when Browsers
 * asks (`VaultApi.openSignIn`), draws the owner's ONE request, takes the owner's press, holds the tab and ends the request.
 * What decides a step (looking, fitting, typing once, refusing) is {@link VaultSignInRun}; this is the service's side of it.
 *
 * It lives in its own file so the 3,700-line input service gains only the few lines that route a `sign-in` target here
 * (the pattern of `secret-set.ts`). The request, its journal and its finish are still the service's own ({@link SetHost}).
 */

const ASK = 'Type what the sign-in asks for; each value goes straight into the page and the ferret is not shown it.';
const PROMPT = 'A sign-in on a ferret page';
/** The longest the page is waited for when its typed boxes are emptied. */
const CLEAR_MS = 2000;
/** The request outlives the run's own 15 minutes, so the Save question's time is the holder's end and never the sweep's. */
const REQUEST_SECONDS = 2 * SIGN_IN_HOLD_SECONDS;

/** The sentences a refused open says. Nothing was raised: the caller (Browsers) then raises today's request. */
export const OPEN_REFUSALS = {
  accountsOff: 'Saved sign-ins are off on this machine, so the sign-in was not started as one request.',
  runOpen: 'This ferret already has a sign-in open.',
  badAddress: 'The page is not at an address a sign-in can be typed into.',
  notTyped: 'Ferretry would not type into this page, so the sign-in was not started as one request.',
  scripted: 'A page script ran on this site, so the sign-in was not started as one request.',
  noSharedProfile: 'This page is not on the machine’s shared browser profile, so the sign-in was not started.',
  savedHere: SIGN_IN_SAVED_HERE,
  savedNotUsable: 'The saved account cannot sign in here, so the sign-in was not started as one request.',
  cannotLook: 'Ferretry could not look at the page, so the sign-in was not started.',
  cannotRecord: 'Ferretry could not record the request, so it did not ask the owner.',
} as const;

/** What the Save answer says: fixed sentences and the account's own name; never a value. */
const SAVE_SENTENCES = {
  nothing: 'Nothing was saved.',
  saved: 'Saved. Ferretry will ask you before it signs in with it.',
  failed: 'Ferretry could not save it, so nothing was saved.',
  thereNow: 'An account of this name is there now, so nothing was saved.',
  noQuestion: 'There is no question about saving open now.',
} as const;

const NOT_ASKING = 'The sign-in is not asking for anything now. Look at the request again.';

/** The saved account `sign_in` chose, as the Vault read it from the listing. */
interface Chosen {
  readonly signIn: string;
  readonly account: string;
  readonly label: string;
  readonly username?: string;
  readonly makesCode: boolean;
}

interface Active {
  run: VaultSignInRun;
  readonly holder: SignInHolder;
  readonly held: Held;
  readonly page: string;
  /** The page's own lifetime, so a report names the very page that was signed in. */
  readonly lifetime: string;
  /** When the run ended as worked (ms): what the signed-in report says, since the Save question may stand a while after. */
  endedAt?: number;
  readonly sessionId: string;
  /** The sign-in the saved account is offered for, when one is (its id): a press must name no other. */
  signIn?: string;
  /** `frozen`: nothing typed yet, writes refused as under any card. `closed`: from the first typed value, every act refused. `open`: given back. */
  tab: 'frozen' | 'closed' | 'open';
  /** What the ferret reads while the tab is open to it and it must look or press (`yours`). */
  yours: string | undefined;
  /** Who pressed Send last, for the outcome the ferret reads. */
  by: InputActor | undefined;
  /** Who ticked "Save for next time, if the sign-in works": the save is written down in this name. Set once, by the first card. */
  ticked?: InputActor;
  /** The ferret was already told it worked (the Save question is still open), so the end does not tell it again. */
  told: boolean;
  scheduled: boolean;
}

export class SignInRuns {
  readonly #active = new Map<string, Active>();

  constructor(private readonly host: SetHost) {}

  /** What the tab of `target` is held to now: `closed` (every act refused), `frozen` (writes refused, as under any card) or nothing. */
  hold(target: { readonly kind: string; readonly key: string }): 'closed' | 'frozen' | undefined {
    if (target.kind !== 'page') return undefined;
    for (const active of this.#active.values()) {
      if (active.page !== target.key || active.tab === 'open') continue;
      return active.tab === 'closed' ? 'closed' : 'frozen';
    }
    return undefined;
  }

  /** Whether `requestId` is a run's request. */
  has(requestId: string): boolean {
    return this.#active.has(requestId);
  }

  /** What the ferret reads of a run's request: the state and one fixed sentence, never a value, an account or a question. */
  view(held: Held): InputAgentView | undefined {
    if (held.request.target.kind !== 'sign-in') return undefined;
    const request = held.agentSees ?? held.request;
    const base = { id: request.agendaItemId, state: request.state, kind: 'sign-in' } as const;
    if (request.state === 'pending') {
      // The tab was given back to the ferret for a look or a press: it reads that, not "the owner is signing in".
      const yours = this.#active.get(request.id)?.yours;
      return { ...base, note: yours ?? `The owner is signing in on this tab (${request.agendaItemId}).` };
    }
    const sentence = this.#sentences.get(request.id);
    return sentence === undefined ? base : { ...base, note: sentence };
  }

  readonly #sentences = new Map<string, string>();

  // ─── opening ─────────────────────────────────────────────────────────────────────────────────────────────────────

  async open(ferret: FerretId, ask: SignInRunAsk): Promise<Result<SignInRun, string>> {
    const { host } = this;
    const sessionId = ferret as string;
    const { deps } = host;
    if (deps.logins === undefined) return err(OPEN_REFUSALS.accountsOff);
    // A run that has ended (only its Save question is open) is not the ferret's open sign-in any more.
    if ([...this.#active.values()].some(each => each.sessionId === sessionId && !each.run.finished))
      return err(OPEN_REFUSALS.runOpen);
    if (!isSignInOrigin(ask.start)) return err(OPEN_REFUSALS.badAddress);
    const hostKey = new URL(ask.start).host.toLowerCase();
    if (this.#scriptedAt(ask.start)) return err(OPEN_REFUSALS.scripted);
    await host.sweep();
    const now = deps.clock.now();
    const target: InputTarget = { kind: 'sign-in', key: 'run' };
    try {
      host.guardRate(sessionId, target, now);
    } catch (error) {
      if (error instanceof InputRequestError) return err(error.message);
      throw error;
    }
    const page: InputTarget = { kind: 'page', key: ask.page };
    const looked = boxIdsOf(ask.first).map(box => ({
      id: box.id,
      element: { kind: 'selector' as const, selector: box.selector },
    }));
    const seen = await deps.target.observe(sessionId, page, looked).catch(() => undefined);
    if (seen === undefined || !seen.ok || seen.facts.kind !== 'page') return err(OPEN_REFUSALS.cannotLook);
    if (seen.noSavedSignIns === true) return err(OPEN_REFUSALS.noSharedProfile);
    if (seen.facts.origin !== ask.start || seen.facts.pageId !== ask.page) return err(OPEN_REFUSALS.cannotLook);
    // What the Vault would not type into opens no run: nothing is raised, and Browsers raises today's request.
    if (fitOf(ask.first, seen.facts) !== 'fits') return err(OPEN_REFUSALS.notTyped);
    const listing = await deps.logins.listing().catch(() => undefined);
    // Fails closed: a store that cannot tell is a store that may hold an account for this place.
    if (listing === undefined) return err(OPEN_REFUSALS.savedHere);
    // `sign_in` chose ONE saved account (Ask first) and the owner's one press signs in with it; the Vault checks it by its own
    // listing. Without that choice, a saved account that signs in here means today's way.
    const chosen = ask.signIn === undefined ? undefined : this.#chosen(listing, ask.signIn, hostKey);
    if (ask.signIn !== undefined && chosen === undefined) return err(OPEN_REFUSALS.savedNotUsable);
    if (ask.signIn === undefined && matchedSignIns(hostKey as PlaceKey, listing.signIns).length > 0)
      return err(OPEN_REFUSALS.savedHere);
    return ok(await this.#raise(sessionId, ask, seen.facts.pageLifetime ?? '', now, chosen));
  }

  /** Whether a page script ever ran on `origin`'s site, or one runs now. Asked at the start and at every step. */
  #scriptedAt(origin: string): boolean {
    const scripts = this.host.deps.scripts?.scriptedOrigins();
    if (scripts === undefined) return false;
    try {
      const host = new URL(origin).host.toLowerCase();
      return scripts.running === true || scriptedSince(scripts, [host as PlaceKey], undefined);
    } catch {
      return true;
    }
  }

  /**
   * The saved account a press may sign in with: the sign-in is a PASSWORD sign-in on a page, not through another account, it matches
   * the host the sign-in begins at, and the account holds a password. `undefined`: not all true. Read from the listing every time.
   */
  #chosen(listing: SavedListing, signInId: string, hostKey: string): Chosen | undefined {
    const signIn = listing.signIns.find(each => each.id === signInId);
    if (signIn === undefined || signIn.place.kind !== 'site' || signIn.method.kind !== 'password') return undefined;
    if (signIn.method.via !== undefined || signIn.via !== undefined) return undefined;
    if (matchedSignIns(hostKey as PlaceKey, [signIn]).length === 0) return undefined;
    const account = listing.accounts.find(each => each.id === signIn.account);
    if (account === undefined || !account.fields.password) return undefined;
    return {
      signIn: signIn.id,
      account: account.id,
      label: account.label,
      ...(account.username === undefined ? {} : { username: account.username }),
      makesCode: automaticKeysInOfferOrder(account.factors).length > 0,
    };
  }

  /** The saved account of a run, with every call reading the account AGAIN: removed, or no longer signing in there, is "gone". */
  #savedOf(chosen: Chosen, active: Active): RunSaved {
    const { deps } = this.host;
    const still = async (origin: string): Promise<Chosen | undefined> => {
      const listing = await deps.logins?.listing().catch(() => undefined);
      return listing === undefined
        ? undefined
        : this.#chosen(listing, chosen.signIn, new URL(origin).host.toLowerCase());
    };
    return {
      offer: {
        entry: chosen.account,
        label: chosen.label,
        ...(chosen.username === undefined ? {} : { username: chosen.username }),
        makesCode: chosen.makesCode,
      },
      signIn: chosen.signIn,
      usable: async origin => (await still(origin))?.account === chosen.account,
      fill: async (role, origin) => {
        const mine = await still(origin);
        if (mine === undefined || mine.account !== chosen.account) return 'gone';
        if (role === 'code' && !mine.makesCode) return 'none';
        const text = await deps.logins
          ?.fill(chosen.account as never, role === 'code' ? 'totp' : role, deps.clock.now())
          .catch(() => undefined);
        // A value that is not one line, or empty, is never typed: the account is treated as not usable.
        const problem = text === undefined ? 'none' : inputValueProblem(text, role === 'password' ? 'secret' : 'plain');
        return text === undefined || problem !== undefined ? 'gone' : { text };
      },
      shown: async forms => await this.#formsShown(forms, each => each.id === chosen.signIn),
      signedIn: async hosts => {
        for (const host of hosts)
          await deps.logins
            ?.signedIn?.({
              account: chosen.account as never,
              page: active.page,
              lifetime: active.lifetime,
              host,
              at: new Date(deps.clock.now()).toISOString(),
            })
            .catch(() => undefined);
      },
    };
  }

  async #raise(
    sessionId: string,
    ask: SignInRunAsk,
    lifetime: string,
    now: number,
    chosen: Chosen | undefined,
  ): Promise<SignInRun> {
    const { host } = this;
    const { deps } = host;
    const requestId = deps.ids.requestId();
    const expiresAt = new Date(now + Math.min(REQUEST_SECONDS, INPUT_MAX_EXPIRY_SECONDS) * 1000).toISOString();
    host.raising.set(requestId, { sessionId, subject: 'other' });
    const card = await deps.agenda
      .raise(sessionId, {
        requestId,
        title: SIGN_IN_TITLE,
        ask: ASK,
        prompt: PROMPT,
        blocking: true,
        expiresAt,
      })
      .finally(() => host.raising.delete(requestId));
    if (!card.ok) throw new InputRequestError('unavailable', card.message);
    const holder = new SignInHolder(
      { values: deps.values, clock: deps.clock, timers: deps.timers },
      { ferret: sessionId, page: ask.page, lifetime },
    );
    const first: InputRequestField = { id: 'username', label: 'Username', sensitivity: 'plain' };
    const request: InputRequest = {
      id: requestId,
      sessionId,
      agendaItemId: card.id,
      target: { kind: 'sign-in', key: 'run' },
      prompt: PROMPT,
      sensitivity: 'secret',
      fields: [first],
      submit: 'owner-default',
      raisedAt: new Date(now).toISOString(),
      expiresAt,
      state: 'pending',
    };
    const held: Held = {
      request,
      names: [ask.page],
      checkFailures: 0,
      rebinds: 0,
      deliveries: new Map(),
      waiters: new Set(),
      upgraded: new Set(),
    };
    try {
      await host.journal(request, 'requested');
    } catch {
      await deps.agenda.close(sessionId, card.id, 'Input request could not be recorded.');
      throw new InputRequestError('unavailable', OPEN_REFUSALS.cannotRecord);
    }
    const pageTarget: InputTarget = { kind: 'page', key: ask.page };
    // The run is set right below: the board and the tab it is built with only act once it exists.
    const active = {
      holder,
      held,
      page: ask.page,
      lifetime,
      sessionId,
      tab: 'frozen',
      ...(chosen === undefined ? {} : { signIn: chosen.signIn }),
      yours: undefined,
      by: undefined,
      told: false,
      scheduled: false,
    } as Active;
    const run = new VaultSignInRun({
      timers: deps.timers,
      request: requestId as never,
      page: ask.page,
      lifetime,
      start: ask.start,
      holder,
      surface: {
        look: async fields => {
          const looked = await deps.target.observe(
            sessionId,
            pageTarget,
            fields.map(field => ({ id: field.id, element: field.element })),
          );
          return looked.ok && looked.facts.kind === 'page' ? { ok: true, facts: looked.facts } : { ok: false };
        },
        type: async (values, expected, proceed) =>
          await deps.target.type(sessionId, pageTarget, values, true, expected, { proceed, armClear: 'try' }),
        // Emptying the typed boxes waits for the page at most CLEAR_MS: a page that does not answer is "unknown", never a held tab.
        clear: async job =>
          await Promise.race([
            (async () => (await deps.target.clear?.(sessionId, pageTarget, job)) ?? 'unknown')().catch(
              () => 'unknown' as const,
            ),
            deps.timers.after(CLEAR_MS).then(() => 'unknown' as const),
          ]),
        scripted: origin => this.#scriptedAt(origin),
      },
      ...(chosen === undefined ? {} : { saved: this.#savedOf(chosen, active) }),
      // The save the mark asks for is the Save answer's own `#keep`, run by the holder with the values.
      keeper: {
        taken: async (username, origin) =>
          this.#signsInAt(await deps.logins?.listing().catch(() => undefined), new URL(origin).host, username),
        // Written down in the name of whoever ticked, not of whoever pressed last (an email code may come from another device).
        save: async account => {
          return (
            await this.#keep(active, account, { choice: 'save' }, active.ticked ?? active.by ?? { kind: 'host' }, true)
          ).saved;
        },
      },
      // The way of a site is Accounts' (`input.saved`): none kept, or a provider without it, is simply no way.
      ways: {
        get: async start => await deps.logins?.way?.(start),
        keep: async way => await deps.logins?.keepWay?.(way),
      },
      board: {
        show: async view => {
          held.request = this.#shown(held.request, view);
          host.moved();
          await host.journal(held.request, 'requested').catch(() => undefined);
        },
        settle: async (end, final) => await this.#settle(active, end, final),
        yours: why => {
          if (active.yours === why) return;
          active.yours = why;
          // The ferret's wait wakes and reads that it must look or press (or that the owner is signing in again).
          for (const wake of held.waiters) wake();
          held.waiters.clear();
        },
      },
      tab: {
        close: () => {
          active.tab = 'closed';
        },
        freeze: () => {
          active.tab = 'frozen';
        },
        open: () => {
          active.tab = 'open';
        },
      },
    });
    active.run = run;
    held.request = this.#shown(held.request, run.view());
    this.#active.set(requestId, active);
    host.held.set(requestId, held);
    host.noteRaise(sessionId, now);
    // Now, not at the ask: the ask was announced before the list held this request, so a page that read then found nothing.
    host.moved();
    await host.record(request, 'input.requested', { kind: 'agent' }, host.auditOf(request));
    // Nobody types for 15 minutes: the run ends. (Once a value is held, its own end is the holder's, scheduled at the first press.)
    void deps.timers
      .after(SIGN_IN_HOLD_SECONDS * 1000)
      .then(async () => {
        if (holder.deadline() === undefined) await run.abort('time');
      })
      .catch(() => undefined);
    return run;
  }

  /** The request with the card now on it. A card with no box asked (typing, a person's step, the Save question) keeps the last boxes: a request always has one. */
  #shown(request: InputRequest, view: ReturnType<VaultSignInRun['view']>): InputRequest {
    const fields = view.fields.length > 0 ? [...view.fields] : request.fields;
    return { ...request, signIn: view.card, fields, observedDigest: view.digest };
  }

  // ─── the owner's press ───────────────────────────────────────────────────────────────────────────────────────────

  async deliver(held: Held, body: InputDeliverBody, by: InputActor): Promise<InputDeliverResult> {
    const active = this.#active.get(held.request.id);
    if (active === undefined) throw new InputRequestError('gone', 'the sign-in has ended', INPUT_ERROR_CODES.gone);
    if (body.padded !== undefined || body.sealed === true || body.save !== undefined)
      throw new InputRequestError('bad_request', 'this request takes only the values it asks for');
    if (body.observedDigest !== held.request.observedDigest)
      throw new InputRequestError(
        'conflict',
        'the sign-in moved on; look at the request again and press Send',
        INPUT_ERROR_CODES.targetRebound,
      );
    if (body.entry !== undefined) return await this.#pressSaved(active, held, body, by);
    const typed = new Map<string, string>();
    for (const each of body.fields ?? []) {
      const field = held.request.fields.find(candidate => candidate.id === each.field);
      const value = unpadInputValue(each.padded);
      if (field === undefined || value === undefined)
        throw new InputRequestError('bad_request', 'the value was not sent in the expected form');
      const problem = inputValueProblem(value, field.sensitivity);
      if (problem !== undefined) throw new InputRequestError('bad_request', problem);
      typed.set(field.id, value);
    }
    const taken = active.run.answer(typed, body.keepIfWorked === true);
    if (taken === 'bad_mark')
      throw new InputRequestError('bad_request', 'only the request that asks every box at once takes this mark');
    if (taken === 'not_asked') throw new InputRequestError('conflict', NOT_ASKING);
    if (taken === 'wrong_boxes')
      throw new InputRequestError('bad_request', 'send exactly the values the request asks for');
    if (taken === 'wrong_length')
      throw new InputRequestError('bad_request', `The site asks for ${String(active.run.codeLength)} digits.`);
    active.by = by;
    if (body.keepIfWorked === true) active.ticked ??= by;
    this.#scheduleEnd(active);
    await active.run.shown();
    return { id: held.request.id, deliveryId: body.deliveryId, state: 'pending', submitted: false };
  }

  /**
   * THE OWNER'S ONE PRESS ON THE SAVED ACCOUNT: `entry` alone, the account the request offers, no value. Nothing is read here; the run
   * reads each value at its own step. A press with boxes, a mark or another account takes nothing.
   */
  async #pressSaved(active: Active, held: Held, body: InputDeliverBody, by: InputActor): Promise<InputDeliverResult> {
    if (
      (body.fields?.length ?? 0) > 0 ||
      body.keepIfWorked !== undefined ||
      (body.signIn !== undefined && body.signIn !== active.signIn)
    )
      throw new InputRequestError('bad_request', 'the saved account is pressed alone, with no value');
    const taken = active.run.pressSaved(body.entry as string);
    if (taken === 'not_asked') throw new InputRequestError('conflict', NOT_ASKING);
    if (taken === 'wrong_entry') throw new InputRequestError('bad_request', 'this request does not offer that account');
    active.by = by;
    // Nothing is held yet, so the holder's own end is not scheduled: the sign-in ends 15 minutes after this press at the latest.
    if (!active.scheduled) {
      active.scheduled = true;
      void this.host.deps.timers
        .after(SIGN_IN_HOLD_SECONDS * 1000)
        .then(async () => await active.run.abort('time'))
        .catch(() => undefined);
    }
    await active.run.shown();
    return { id: held.request.id, deliveryId: body.deliveryId, state: 'pending', submitted: false };
  }

  /** The holder ends 15 minutes after the first value: the run ends with it, whatever the owner is doing. */
  #scheduleEnd(active: Active): void {
    const deadline = active.holder.deadline();
    if (active.scheduled || deadline === undefined) return;
    active.scheduled = true;
    void this.host.deps.timers
      .after(Math.max(0, deadline - this.host.deps.clock.now()))
      .then(async () => await active.run.abort('time'))
      .catch(() => undefined);
  }

  // ─── the Save question ──────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The owner's answer to the question at the end. `save` hands the typed values to the daemon's own save ONCE (the holder
   * runs it; nothing here reads a value), `not_now` keeps nothing; either closes the request. A second answer, one after the
   * time or one on a closed card finds no question: nothing is saved twice and nothing after the end.
   */
  async save(sessionId: string, requestId: string, body: SignInSaveBody, by: InputActor): Promise<SignInSaveResult> {
    const active = this.#active.get(requestId);
    const failed = active?.run.failedSave === true;
    // A save the tick asked for that did not work is no question: only "Not now" closes it.
    if (active === undefined || active.sessionId !== sessionId || !(active.run.saving || failed))
      throw new InputRequestError('conflict', SAVE_SENTENCES.noQuestion, INPUT_ERROR_CODES.gone);
    if (failed && body.choice === 'save')
      throw new InputRequestError('conflict', SAVE_SENTENCES.noQuestion, INPUT_ERROR_CODES.gone);
    // Where a code comes from is said once and kept with the way, whether or not the account is saved.
    if (body.codeFrom !== undefined) await active.run.chooseCodeFrom(body.codeFrom);
    if (body.choice === 'not_now') {
      await active.run.closeSave();
      return { saved: false, sentence: SAVE_SENTENCES.nothing };
    }
    let result: SignInSaveResult = { saved: false, sentence: SAVE_SENTENCES.nothing };
    await active.run.keepAccount(async account => {
      result = await this.#keep(active, account, body, by);
    });
    return result;
  }

  /**
   * Whether an account already signs in at `here`: one of this username, or ANY when no username was typed (a site that knows the
   * name asks the password alone, and a nameless save would sit beside it). A listing that cannot be read counts as one there.
   */
  #signsInAt(listing: SavedListing | undefined, here: string, username: string | undefined): boolean {
    if (listing === undefined) return true;
    if (username !== undefined) return this.#accountAt(listing, here, username) !== undefined;
    return listing.signIns.some(each => matchedSignIns(here as PlaceKey, [each]).length > 0);
  }

  /** The account of this username that already signs in at `here` (a host), if any: what the Save answer would update. */
  #accountAt(listing: SavedListing | undefined, here: string, username: string | undefined) {
    if (listing === undefined || username === undefined) return undefined;
    const signedInHere = listing.signIns.filter(each => matchedSignIns(here as PlaceKey, [each]).length > 0);
    return listing.accounts.find(
      each => signedInHere.some(place => place.account === each.id) && !someoneElse(username, each),
    );
  }

  /**
   * THE RUN WORKED (W1-12c): each form it typed into is kept in the history of the sign-in that covers its address, as shown, so a
   * standing rule does not ask for that form's picture again. A form at an address the sign-in does not cover keeps nothing.
   */
  async #formsShown(
    forms: readonly PageFacts[],
    wanted: (each: SavedListing['signIns'][number]) => boolean,
  ): Promise<void> {
    const { deps } = this.host;
    if (deps.observer === undefined || forms.length === 0) return;
    const listing = await deps.logins?.listing().catch(() => undefined);
    if (listing === undefined) return;
    for (const form of forms) {
      const key = new URL(form.origin).host.toLowerCase() as PlaceKey;
      for (const signIn of matchedSignIns(key, listing.signIns.filter(wanted)))
        await deps.observer.shown(signIn.id, form, undefined).catch(() => undefined);
    }
  }

  /**
   * Keeps the account: a NEW one, or an UPDATE of the one with this username that already signs in at the password's address.
   * The account signs in at the password's address. It signs in at the username's address too ONLY when the run was told every
   * address is one site (a second `update` that adds the place and no value): a name typed at a shop must not make a
   * password typed at a sign-in company be offered at the shop. Otherwise the run hands the username over as typed at the
   * password's address, so no second place is added. The store matches by host and port; the scheme is not part of what it
   * keeps (https, or http on this machine only).
   */
  async #keep(
    active: Active,
    account: KeptAccount,
    body: SignInSaveBody,
    by: InputActor,
    onlyNew = false,
  ): Promise<SignInSaveResult> {
    const { deps } = this.host;
    const failed: SignInSaveResult = { saved: false, sentence: SAVE_SENTENCES.failed };
    const logins = deps.logins;
    if (logins === undefined) return failed;
    const listing = await logins.listing().catch(() => undefined);
    if (listing === undefined) return failed;
    const here = new URL(account.password.origin).host;
    const username = account.username?.value;
    const existing = this.#accountAt(listing, here, username);
    // The mark makes a NEW account or nothing: one that came in since the question was skipped is never changed.
    if (onlyNew && existing !== undefined) return { saved: false, sentence: SAVE_SENTENCES.thereNow };
    const id = existing?.id ?? suggestedNewAccount(here, username, new Set(listing.accounts.map(each => each.id))).id;
    const label = existing?.label ?? body.name ?? suggestedNewAccount(here, username, new Set()).label;
    const mode = existing === undefined ? 'new' : 'update';
    const fields = { password: account.password.value, ...(username === undefined ? {} : { username }) };
    try {
      await logins.save(id, label, here, fields, mode, username);
    } catch {
      return failed;
    }
    // The account IS saved from here on. If the username's own address cannot be added, it is saved for the password's alone.
    let onlyHere = false;
    const nameHere = account.username === undefined ? undefined : new URL(account.username.origin).host;
    if (nameHere !== undefined && nameHere !== here)
      await logins.save(id, label, nameHere, {}, 'update', username).catch(() => {
        onlyHere = true;
      });
    for (const field of ['username', 'password'] as const) {
      if (field === 'username' && username === undefined) continue;
      await deps.audit
        .saved({ sessionId: active.sessionId, requestId: active.held.request.id, actor: by, entry: id, field })
        .catch(() => undefined);
    }
    await this.#formsShown(active.run.typedForms(), each => (each.account as string) === id);
    // The run proved the page is signed in; the account is saved, so Accounts learns it for every host the save covers.
    if (active.endedAt !== undefined)
      for (const covered of onlyHere || nameHere === undefined || nameHere === here ? [here] : [here, nameHere])
        await logins
          .signedIn?.({
            account: id as never,
            page: active.page,
            lifetime: active.lifetime,
            host: covered.toLowerCase(),
            at: new Date(active.endedAt).toISOString(),
          })
          .catch(() => undefined);
    const sentence = onlyHere
      ? `Saved, but only for ${here}.`
      : existing === undefined
        ? SAVE_SENTENCES.saved
        : `The password of ${label} was changed.`;
    return { saved: true, sentence };
  }

  // ─── the Vault ends it ───────────────────────────────────────────────────────────────────────────────────────────

  /** The owner's Stop, the time, the ferret's end or a shutdown. `false`: this request is not a run's, the caller ends it. */
  async abort(requestId: string, why: 'owner' | 'ferret' | 'time' | 'shutdown', by?: InputActor): Promise<boolean> {
    const active = this.#active.get(requestId);
    if (active === undefined) return false;
    if (by !== undefined) active.by = by;
    await active.run.abort(why);
    return true;
  }

  /** A ferret's session ended: every run of it ends and everything it held is gone. */
  async sessionEnded(sessionId: string): Promise<void> {
    for (const [id, active] of [...this.#active]) if (active.sessionId === sessionId) await this.abort(id, 'ferret');
  }

  /** What ends every run when the daemon stops. */
  async shutdown(): Promise<void> {
    for (const id of [...this.#active.keys()]) await this.abort(id, 'shutdown');
  }

  // ─── how the request ends ────────────────────────────────────────────────────────────────────────────────────────

  async #settle(active: Active, end: RunSettle, final: boolean): Promise<void> {
    const { host } = this;
    const { held } = active;
    const request = held.request;
    const id = request.agendaItemId;
    const page = `%browser:${active.page}`;
    const tell = async (sentence: string): Promise<void> => {
      await host.deps.notifier.tell(request.sessionId, id, sentence);
    };
    const finish = async (
      state: 'delivered' | 'cancelled' | 'expired',
      reason: Parameters<typeof host.finish>[2],
      by: InputActor | undefined,
      sentence: string | undefined,
      told: boolean,
      saved?: { readonly entry: string; readonly signIn: string },
    ): Promise<void> => {
      if (sentence !== undefined) this.#sentences.set(request.id, sentence);
      this.#active.delete(request.id);
      active.tab = 'open';
      const { signIn: _card, ...plain } = held.request;
      held.request = plain;
      await host.finish(held, state, reason, by, {
        closeCard: true,
        tellAgent: false,
        submitted: state === 'delivered',
        ...(saved === undefined ? {} : { entry: saved.entry as never, signIn: saved.signIn as never }),
      });
      if (!told && sentence !== undefined) await tell(`${id}: ${sentence}`);
    };
    if (end.how === 'worked') {
      const now = new Date(host.deps.clock.now()).toISOString();
      if (!final) {
        // The ferret reads `delivered` and is told once; the Save question is the owner's alone.
        active.endedAt = host.deps.clock.now();
        const outcome = active.by && { outcome: { at: now, by: active.by, submitted: true, source: 'typed' as const } };
        const { signIn: _card, ...seen } = request;
        held.agentSees = { ...seen, state: 'delivered', ...outcome } as InputRequest;
        active.told = true;
        for (const wake of held.waiters) wake();
        held.waiters.clear();
        await tell(`${id} was answered and the sign-in on ${page} worked. Read the page to continue.`);
        return;
      }
      await finish('delivered', undefined, active.by, undefined, active.told, end.saved);
      if (!active.told) await tell(`${id} was answered and the sign-in on ${page} worked. Read the page to continue.`);
      return;
    }
    if (end.how === 'unclear')
      return await finish('cancelled', 'outcome_unknown', undefined, RUN_SENTENCES.notWorked, false);
    if (end.how === 'stopped') return await finish('cancelled', 'interrupted', undefined, end.why, false);
    // The Vault's own end. A run that ended while the Save question was open says nothing new to the ferret.
    const told = active.told;
    if (end.why === 'owner')
      return await finish('cancelled', 'owner_declined', active.by, RUN_SENTENCES.stoppedByOwner, told);
    if (end.why === 'time') return await finish('expired', 'expired', undefined, RUN_SENTENCES.time, told);
    if (end.why === 'shutdown')
      return await finish('cancelled', 'interrupted', undefined, RUN_SENTENCES.shutdown, told);
    return await finish('cancelled', 'interrupted', undefined, RUN_SENTENCES.ferretEnded, true);
  }
}
