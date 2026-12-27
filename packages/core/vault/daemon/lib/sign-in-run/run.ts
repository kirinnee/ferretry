import {
  SIGN_IN_WAY_MAX_STEPS,
  type ClearJob,
  type ClearOutcome,
  type CodeSource,
  type InputRequestField,
  type InputRequestId,
  type PageFacts,
  type SignInCard,
  type SignInEnd,
  type SignInEndDetail,
  type SignInPageStep,
  type SignInPersonStep,
  type SignInRun,
  type SignInStepKind,
  type SignInWay,
} from '../../../contract/index.ts';
import { InstantSchema } from '@ferretry/std';
import { digestValue } from '../inputs/digest.ts';
import { FIELD_LABELS, barredFromLoginPassword, pageFieldKind, passwordSignalled } from '../inputs/field-kinds.ts';
import type { InputFieldValue, TypeResult } from '../inputs/ports.ts';
import type { InputFieldElement } from '../inputs/wire.ts';
import type { HeldRole, SignInHolder } from './holder.ts';

/**
 * ONE SIGN-IN UNDER WAY, from the Vault's side (docs/input-requests.md, "A sign-in is one request"): the part of
 * {@link SignInRun} that decides WHETHER a value fits a step, WHEN a step seen again means the site refused it, when the
 * tab is closed to the ferret and what the owner's card says. Browsers decides which step a page is at and whether it moved
 * on; this class never reads a page's words and never answers a value.
 *
 * It is built on ports, so a unit row drives it with fakes: the page ({@link RunSurface}), the owner's request
 * ({@link RunBoard}), the tab's closing ({@link RunTab}) and the way Accounts keeps ({@link RunWays}). The service's
 * `open.ts` binds the real ones.
 *
 * THE ORDER OF EVERY STEP, and why: LOOK first (the daemon's own look, not the step that was handed in minutes ago), check
 * every fact, and only then hand a held value to the write, so a page that moved on types nothing and the value stays held.
 * A value is typed only into the field of its kind on the very address it was taken for (`SignInHolder.use`).
 */

/** The page, as the Vault looks at it and types into it. Every call is the daemon's own; none takes the ferret's word. */
export interface RunSurface {
  /** The daemon's own look at the run's page, for the boxes named. */
  look(
    fields: readonly { readonly id: string; readonly element: InputFieldElement }[],
  ): Promise<{ readonly ok: true; readonly facts: PageFacts } | { readonly ok: false }>;
  /** One write of every value, then submit. Nothing is typed when `proceed` says no inside the target's own turn. */
  type(values: readonly InputFieldValue[], expected: PageFacts, proceed: () => boolean): Promise<TypeResult>;
  /** Empties each typed field that still holds a value and says what it found (`ClearJob` of the typed nodes). */
  clear(job: ClearJob): Promise<ClearOutcome>;
}

/** What the owner's request shows right now. Names, states and the fields' labels: never a value. */
export interface RunView {
  readonly card: SignInCard;
  readonly fields: readonly InputRequestField[];
  /** Changes with every redraw: a press made on an older card is refused and redrawn (`observedDigest`). */
  readonly digest: string;
}

/** How the owner's request ends. The service turns it into the request's state, the journal and the ferret's words. */
export type RunSettle =
  | { readonly how: 'worked' }
  | { readonly how: 'unclear' }
  | { readonly how: 'stopped'; readonly why: string }
  | { readonly how: 'vault'; readonly why: 'owner' | 'ferret' | 'time' | 'shutdown' };

/** The owner's request: redrawn, and ended. */
export interface RunBoard {
  show(view: RunView): Promise<void>;
  /** The ferret reads the end now (the Save question may still be open for the owner); the request ends when `final`. */
  settle(end: RunSettle, final: boolean): Promise<void>;
}

/** The ferret's tab: closed to every actor but the owner's own from the first typed value, open the moment the run ends. */
export interface RunTab {
  close(): void;
  open(): void;
}

/** What Accounts keeps of a site: the steps as names only (`input.saved` way members). */
export interface RunWays {
  get(start: string): Promise<SignInWay | undefined>;
  keep(way: SignInWay): Promise<void>;
}

export interface RunDeps {
  readonly request: InputRequestId;
  readonly page: string;
  /** The page's lifetime as the first look read it. */
  readonly lifetime: string;
  readonly start: string;
  readonly holder: SignInHolder;
  readonly surface: RunSurface;
  readonly board: RunBoard;
  readonly tab: RunTab;
  readonly ways?: RunWays;
}

const REFUSALS_BEFORE_STOP = 3;
const ROLES_OF: Readonly<Record<'username' | 'password' | 'login' | 'code', readonly HeldRole[]>> = {
  username: ['username'],
  password: ['password'],
  login: ['username', 'password'],
  code: ['code'],
};

/** What the card says on its own: fixed sentences, never a word of a page. */
export const RUN_SENTENCES = {
  stoppedByOwner: 'You stopped the sign-in.',
  boxElsewhere: 'A box on this page belongs to another address, so nothing was typed. The sign-in stopped.',
  boxNotRight:
    'Ferretry could not tell that a box is the one it was asked to fill, so nothing was typed. The sign-in stopped.',
  tooManySteps: 'The sign-in has more steps than Ferretry follows, so it stopped.',
  refusedThrice: 'The site did not take the sign-in three times, so Ferretry stopped.',
  notWorked: 'Ferretry could not see whether the sign-in worked. Read the page.',
  ferretEnded: 'The ferret that asked for the sign-in is gone, so it stopped.',
  time: 'The sign-in took too long, so it stopped and nothing was kept.',
  shutdown: 'The computer was restarted, so the sign-in stopped.',
} as const;

const FIELD_OF: Readonly<
  Record<HeldRole, { readonly label: string; readonly sensitivity: 'plain' | 'secret' | 'code' }>
> = {
  username: { label: 'Username', sensitivity: 'plain' },
  password: { label: FIELD_LABELS.secret, sensitivity: 'secret' },
  code: { label: FIELD_LABELS.code, sensitivity: 'code' },
};

const RISK_OF: Readonly<Record<'plain' | 'secret' | 'code', { level: 'green' | 'neutral'; reason: string }>> = {
  plain: { level: 'neutral', reason: 'Goes only into the sign-in on the address shown; the ferret is not shown it.' },
  secret: { level: 'green', reason: 'Goes only into the sign-in on the address shown; the ferret is not shown it.' },
  code: { level: 'neutral', reason: 'A one-time code: it goes only into the sign-in on the address shown.' },
};

interface StepRow {
  origin: string;
  kind: SignInStepKind;
  state: 'done' | 'now' | 'next';
  problem?: 'refused' | 'too_old';
}

type Answered = 'answered' | 'moved' | 'over';

export class VaultSignInRun implements SignInRun {
  readonly request: InputRequestId;
  readonly over: Promise<void>;
  readonly #deps: RunDeps;
  readonly #settleOver: () => void;
  readonly #rows: StepRow[] = [];
  /** The steps that were TYPED, then the person steps, in order: what a kept way is made of. */
  readonly #way: { origin: string; kind: SignInStepKind; typed: boolean }[] = [];
  #phase: SignInCard['phase'] = 'typing';
  #number: string | undefined;
  /** The step the owner is asked about now, so the press types at the address that stood on the card. */
  #asking: { readonly at: SignInPageStep; resolve: (answer: Answered) => void } | undefined;
  /** A later call takes the place of a waiting one: each call keeps the number it was made under. */
  #epoch = 0;
  #seq = 0;
  #ended = false;
  #closed = false;
  #everTyped = false;
  #refusals = 0;
  /** The last step that was typed: the same kind on the same address again means the site refused it. */
  #lastTyped:
    | { readonly origin: string; readonly kind: SignInStepKind; readonly roles: readonly HeldRole[] }
    | undefined;
  /** The typed secret fields of the last write, for the clear that gives the tab back. */
  #stands: ClearJob | undefined;
  #usernameShown: string | undefined;
  #saveOffer: SignInCard['save'];
  #lastFields: readonly InputRequestField[] = [];
  #fieldIds = new Map<string, HeldRole>();

  constructor(deps: RunDeps) {
    this.#deps = deps;
    this.request = deps.request;
    let settle: () => void = () => undefined;
    this.over = new Promise<void>(resolve => {
      settle = resolve;
    });
    this.#settleOver = settle;
    this.#lastFields = [fieldOf('username')];
  }

  // ─── what the drive calls ────────────────────────────────────────────────────────────────────────────────────────

  async step(at: SignInPageStep): Promise<'typed' | 'over' | 'moved'> {
    if (await this.#timedOut()) return 'over';
    const epoch = this.#takeTurn();
    const roles = ROLES_OF[at.kind];
    // The same kind on the same address again is the site saying no to what was typed.
    if (this.#lastTyped !== undefined && this.#lastTyped.origin === at.origin && this.#lastTyped.kind === at.kind) {
      const refused = this.#lastTyped;
      this.#lastTyped = undefined;
      for (const role of refused.roles) this.#deps.holder.refused(role);
      this.#refusals += 1;
      this.#markRefused(at);
      if (this.#refusals >= REFUSALS_BEFORE_STOP) {
        await this.#stop(RUN_SENTENCES.refusedThrice);
        return 'over';
      }
    } else {
      this.#enter(at.origin, at.kind);
    }
    for (;;) {
      // LOOK FIRST: what the page is now, from the browser, never from the step handed in a while ago.
      const seen = await this.#look(at);
      if (this.#ended) return 'over';
      if (epoch !== this.#epoch) return 'moved';
      if (!seen.ok) return 'moved';
      const { facts } = seen;
      if (
        facts.origin !== at.origin ||
        facts.pageId !== this.#deps.page ||
        (facts.pageLifetime ?? '') !== this.#deps.lifetime
      )
        return 'moved';
      const fits = fitOf(at, facts);
      if (fits !== 'fits') {
        // A frame from elsewhere or a box that is not what its role says: nothing is typed, nothing held stays.
        this.#deps.holder.letGoUnused();
        await this.#stop(fits === 'elsewhere' ? RUN_SENTENCES.boxElsewhere : RUN_SENTENCES.boxNotRight);
        return 'over';
      }
      const missing = roles.filter(role => !this.#deps.holder.has(role));
      if (missing.length > 0) {
        const answered = await this.#ask(at, missing, epoch);
        if (answered === 'over') return 'over';
        if (answered === 'moved') return 'moved';
        continue;
      }
      return await this.#type(at, facts, roles, epoch);
    }
  }

  async person(at: SignInPersonStep): Promise<'noted' | 'over'> {
    if (await this.#timedOut()) return 'over';
    this.#takeTurn();
    // The owner does this step by hand, so nothing held is typed any more without asking anew.
    this.#deps.holder.letGoUnused();
    this.#lastTyped = undefined;
    this.#enter(at.origin, at.kind);
    this.#remember(at.origin, at.kind, false);
    this.#phase = 'person';
    this.#number = at.number;
    await this.#show();
    return this.#ended ? 'over' : 'noted';
  }

  async yours(_why: string): Promise<'open' | 'closed' | 'over'> {
    if (await this.#timedOut()) return 'over';
    this.#takeTurn();
    // Only once no typed secret stands in the tab: the page is asked to empty the nodes this run typed into.
    if (this.#closed && this.#stands !== undefined) {
      const outcome = await this.#deps.surface.clear(this.#stands).catch((): ClearOutcome => 'unknown');
      if (this.#ended) return 'over';
      if (outcome === 'unknown') return 'closed';
      this.#stands = undefined;
    }
    this.#closed = false;
    this.#deps.tab.open();
    return 'open';
  }

  async end(how: SignInEnd, detail?: SignInEndDetail): Promise<void> {
    if (this.#ended) return;
    this.#takeTurn();
    this.#finish();
    if (how === 'stopped') {
      this.#deps.holder.drop();
      await this.#deps.board.settle({ how: 'stopped', why: detail?.why ?? RUN_SENTENCES.stoppedByOwner }, true);
      return;
    }
    if (how === 'unclear') {
      this.#deps.holder.drop();
      await this.#deps.board.settle({ how: 'unclear' }, true);
      return;
    }
    await this.#worked(detail);
  }

  // ─── what the service calls ──────────────────────────────────────────────────────────────────────────────────────

  /** The card now: what the owner reads and the digest a press must carry. */
  view(): RunView {
    const card: SignInCard = {
      start: this.#deps.start,
      mode: 'steps',
      phase: this.#phase,
      steps: this.#rows.map(row => ({ ...row })),
      ...(this.#number === undefined ? {} : { number: this.#number }),
      ...(this.#saveOffer === undefined ? {} : { save: this.#saveOffer }),
    };
    return { card, fields: this.#lastFields, digest: digestValue({ seq: this.#seq, card, fields: this.#lastFields }) };
  }

  /** Whether the owner is asked for these boxes now. */
  asked(): readonly string[] {
    return this.#asking === undefined ? [] : [...this.#fieldIds.keys()];
  }

  /**
   * THE OWNER'S PRESS on an ask. `typed` is each box's text by its field id; the service checked the card's digest and the
   * length rules. The origin each value is taken for is the one on the card the owner pressed Send on, never the page's now.
   */
  answer(typed: ReadonlyMap<string, string>): 'taken' | 'not_asked' | 'wrong_boxes' {
    const asking = this.#asking;
    if (asking === undefined || this.#phase !== 'ask') return 'not_asked';
    if (typed.size !== this.#fieldIds.size || [...typed.keys()].some(id => !this.#fieldIds.has(id)))
      return 'wrong_boxes';
    for (const [id, text] of typed) {
      const role = this.#fieldIds.get(id) as HeldRole;
      if (!this.#deps.holder.take(role, asking.at.origin, text)) return 'wrong_boxes';
      if (role === 'username') this.#usernameShown = text;
    }
    this.#asking = undefined;
    asking.resolve('answered');
    return 'taken';
  }

  /** Whether a Save question is open, and its card. */
  get saving(): boolean {
    return this.#phase === 'save' && this.#saveOffer !== undefined;
  }

  /**
   * THE VAULT ENDS IT: the owner's Stop, the ferret's end, the time, a shutdown. `over` settles, a waiting call answers,
   * everything held is gone and the tab is open at once.
   */
  async abort(why: 'owner' | 'ferret' | 'time' | 'shutdown'): Promise<void> {
    if (this.#phase === 'save' && this.#ended) {
      // The run already ended; only the Save question was open. It closes with "Nothing was saved".
      this.#deps.holder.drop();
      this.#saveOffer = undefined;
      this.#deps.tab.open();
      await this.#deps.board.settle({ how: 'vault', why }, true);
      return;
    }
    if (this.#ended) return;
    this.#finish();
    this.#deps.holder.drop();
    this.#settleOver();
    await this.#deps.board.settle({ how: 'vault', why }, true);
  }

  /** The Save question was answered or closed: the request ends. */
  async closeSave(): Promise<void> {
    this.#saveOffer = undefined;
    this.#deps.holder.drop();
    this.#phase = 'typing';
    await this.#deps.board.settle({ how: 'worked' }, true);
  }

  // ─── the parts ───────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Whether the run is over: ended already, or its 15 minutes ran out (the holder says so by the injected clock), in which case it
   * ends now as the Vault's own end, so a late call never asks the owner for a value nothing can hold.
   */
  async #timedOut(): Promise<boolean> {
    if (this.#ended) return true;
    if (!this.#deps.holder.over) return false;
    await this.abort('time');
    return true;
  }

  #takeTurn(): number {
    this.#epoch += 1;
    const waiting = this.#asking;
    if (waiting !== undefined) {
      this.#asking = undefined;
      // What the owner half typed stays on the card when the same box is asked again (the app keeps its own boxes).
      waiting.resolve('moved');
    }
    return this.#epoch;
  }

  /** Every end: the call is over, the tab is the ferret's again, in the same moment and with no timer after it. */
  #finish(): void {
    this.#ended = true;
    this.#closed = false;
    this.#stands = undefined;
    this.#deps.tab.open();
    const waiting = this.#asking;
    this.#asking = undefined;
    waiting?.resolve('over');
  }

  async #stop(why: string): Promise<void> {
    this.#finish();
    this.#deps.holder.drop();
    await this.#deps.board.settle({ how: 'stopped', why }, true);
  }

  async #look(at: SignInPageStep): ReturnType<RunSurface['look']> {
    const fields = at.fields.map(field => ({
      id: field.role,
      element: { kind: 'selector' as const, selector: field.selector },
    }));
    return await this.#deps.surface.look(fields).catch(() => ({ ok: false as const }));
  }

  /** Asks the owner for `roles` on this step, and waits for the press, a later call, or the end. */
  async #ask(at: SignInPageStep, roles: readonly HeldRole[], epoch: number): Promise<Answered> {
    this.#phase = 'ask';
    this.#fieldIds = new Map(roles.map(role => [role, role]));
    this.#lastFields = roles.map(role => fieldOf(role));
    const answered = new Promise<Answered>(resolve => {
      this.#asking = { at, resolve };
    });
    await this.#show();
    if (this.#ended || epoch !== this.#epoch) return this.#ended ? 'over' : 'moved';
    return await answered;
  }

  async #type(
    at: SignInPageStep,
    facts: PageFacts,
    roles: readonly HeldRole[],
    epoch: number,
  ): Promise<'typed' | 'over' | 'moved'> {
    // The browser's own word, read a moment ago, not the step that was handed in: the holder compares it with the address
    // each value was taken for.
    const here = { page: facts.pageId, lifetime: facts.pageLifetime ?? '', origin: facts.origin };
    const proceed = (): boolean => !this.#ended && epoch === this.#epoch;
    const wasClosed = this.#closed;
    // Every value is handed over in ONE call and marked used before the one write; a write the target refused before the
    // first key answers `false`, and the values are held and unused again.
    const outcome = await this.#deps.holder.spendAll(roles, here, async texts => {
      this.#phase = 'typing';
      this.#closed = true;
      this.#deps.tab.close();
      const values = roles.map((role): InputFieldValue => ({ field: role, text: texts.get(role) as string }));
      const result = await this.#deps.surface.type(values, facts, proceed);
      // Only these three are known to have written nothing; `uncertain` may have typed, so it counts as typed.
      return result !== 'target_gone' && result !== 'target_changed' && result !== 'guard_refused';
    });
    if (outcome === 'untouched' && !wasClosed && this.#stands === undefined && !this.#everTyped) {
      // Nothing reached the page and nothing was typed before: the tab was never closed over a secret.
      this.#closed = false;
      this.#deps.tab.open();
    }
    if (this.#ended) return 'over';
    if (epoch !== this.#epoch) return 'moved';
    if (outcome !== 'typed') return 'moved';
    this.#everTyped = true;
    this.#lastTyped = { origin: at.origin, kind: at.kind, roles };
    this.#markDone(at);
    this.#stands = secretJob(facts, roles);
    this.#remember(at.origin, at.kind, true);
    await this.#show();
    return 'typed';
  }

  /** The answer to Browsers' end('worked'): the Save question for a typed password, else the end. */
  async #worked(detail: SignInEndDetail | undefined): Promise<void> {
    const holder = this.#deps.holder;
    await this.#keepWay();
    if (!holder.canKeep()) {
      holder.drop();
      await this.#deps.board.settle({ how: 'worked' }, true);
      return;
    }
    const until = holder.deadline();
    const origins = this.#origins();
    if (until === undefined || origins === undefined) {
      holder.drop();
      await this.#deps.board.settle({ how: 'worked' }, true);
      return;
    }
    const pressed = detail?.pressed;
    this.#phase = 'save';
    this.#saveOffer = {
      uses: origins,
      name: nameOf(origins, this.#usernameShown),
      ...(this.#usernameShown === undefined ? {} : { username: this.#usernameShown }),
      askCodeFrom: this.#typedCode() && !(await this.#codeKnown()),
      ...(pressed === undefined ? {} : { pressed }),
      until: InstantSchema.parse(new Date(until).toISOString()),
    };
    // The ferret reads `delivered` now; the Save question is the owner's alone.
    await this.#deps.board.settle({ how: 'worked' }, false);
    await this.#show();
  }

  async #keepWay(): Promise<void> {
    const ways = this.#deps.ways;
    if (ways === undefined) return;
    const steps = this.#way.map(step => ({ origin: step.origin, kind: step.kind }));
    if (steps.length === 0 || steps.length > SIGN_IN_WAY_MAX_STEPS) return;
    const known = await ways.get(this.#deps.start).catch(() => undefined);
    const kept: SignInWay = {
      start: this.#deps.start,
      steps: steps.map((step, index) => {
        const before = known?.steps[index];
        const carried: CodeSource | undefined =
          before !== undefined && before.kind === 'code' && step.kind === 'code' && before.origin === step.origin
            ? before.codeFrom
            : undefined;
        return carried === undefined ? step : { ...step, codeFrom: carried };
      }),
    };
    await ways.keep(kept).catch(() => undefined);
  }

  async #codeKnown(): Promise<boolean> {
    const known = await this.#deps.ways?.get(this.#deps.start).catch(() => undefined);
    return known?.steps.some(step => step.kind === 'code' && step.codeFrom !== undefined) === true;
  }

  #typedCode(): boolean {
    return this.#way.some(step => step.typed && step.kind === 'code');
  }

  /** The address each saved value goes to: where it was typed, the username's apart when it is another one. */
  #origins(): NonNullable<SignInCard['save']>['uses'] | undefined {
    const password = this.#way.find(step => step.typed && (step.kind === 'password' || step.kind === 'login'));
    if (password === undefined) return undefined;
    const name = this.#way.find(step => step.typed && (step.kind === 'username' || step.kind === 'login'));
    const uses: { role: 'username' | 'password'; origin: string }[] = [{ role: 'password', origin: password.origin }];
    if (name !== undefined && this.#usernameShown !== undefined)
      uses.unshift({ role: 'username', origin: name.origin });
    return uses as NonNullable<SignInCard['save']>['uses'];
  }

  /** A new row for this step; earlier rows are done, and a way longer than the limit ends the run. */
  #enter(origin: string, kind: SignInStepKind): void {
    for (const row of this.#rows) if (row.state === 'now') row.state = 'done';
    const last = this.#rows[this.#rows.length - 1];
    if (last !== undefined && last.origin === origin && last.kind === kind) {
      last.state = 'now';
      return;
    }
    this.#rows.push({ origin, kind, state: 'now' });
  }

  /** One way step per page step: the same step typed again after a refusal replaces its earlier note. */
  #remember(origin: string, kind: SignInStepKind, typed: boolean): void {
    const last = this.#way[this.#way.length - 1];
    if (last !== undefined && last.origin === origin && last.kind === kind) last.typed = last.typed || typed;
    else this.#way.push({ origin, kind, typed });
  }

  #markRefused(at: SignInPageStep): void {
    for (const row of this.#rows) if (row.state === 'now') row.state = 'done';
    const row = [...this.#rows].reverse().find(each => each.origin === at.origin && each.kind === at.kind);
    if (row === undefined) this.#rows.push({ origin: at.origin, kind: at.kind, state: 'now', problem: 'refused' });
    else {
      row.state = 'now';
      row.problem = 'refused';
    }
  }

  #markDone(at: SignInPageStep): void {
    for (const row of this.#rows)
      if (row.origin === at.origin && row.kind === at.kind && row.state === 'now') row.state = 'done';
  }

  async #show(): Promise<void> {
    this.#seq += 1;
    if (this.#rows.length > SIGN_IN_WAY_MAX_STEPS) {
      await this.#stop(RUN_SENTENCES.tooManySteps);
      return;
    }
    await this.#deps.board.show(this.view()).catch(() => undefined);
  }
}

function fieldOf(role: HeldRole): InputRequestField {
  const spec = FIELD_OF[role];
  return { id: role, label: spec.label, sensitivity: spec.sensitivity, risk: RISK_OF[spec.sensitivity] };
}

/** The name a saved account would get: the host and the username, as the account list names them. */
function nameOf(origins: NonNullable<SignInCard['save']>['uses'], username: string | undefined): string {
  const host = new URL(origins[origins.length - 1]?.origin ?? 'https://example.com').host;
  return username === undefined ? host : `${host} · ${username}`.slice(0, 120);
}

/** The nodes of the password and code boxes this write typed into, for the clear that gives the tab back. */
function secretJob(facts: PageFacts, roles: readonly HeldRole[]): ClearJob | undefined {
  const ids = roles.filter(role => role !== 'username');
  if (ids.length === 0) return undefined;
  const fields = facts.fields
    .filter(field => (ids as readonly string[]).includes(field.fieldId))
    .map(field => ({ frameId: field.frameId, backendNodeId: field.backendNodeId }));
  return fields.length === 0 ? undefined : { navigationId: facts.navigationId, fields };
}

/**
 * Whether every box the drive named is what its role says, on the very address of the step: `elsewhere` when a box's frame
 * is another address, `not_right` when it is not what its role says (a password into a code or a card box), else `fits`.
 */
export function fitOf(at: SignInPageStep, facts: PageFacts): 'fits' | 'elsewhere' | 'not_right' {
  const roles = ROLES_OF[at.kind];
  if (at.fields.length !== roles.length || !roles.every(role => at.fields.some(field => field.role === role)))
    return 'not_right';
  if (facts.challenge !== undefined) return 'not_right';
  const siblings = facts.fields.map(field => field.field);
  for (const role of roles) {
    const found = facts.fields.find(field => field.fieldId === role);
    if (found === undefined || !found.visible || found.covered === true || found.unread === true) return 'not_right';
    if (found.frameOrigin !== at.origin) return 'elsewhere';
    const box = found.field;
    if (role === 'password') {
      const typedPassword = box.type?.toLowerCase() === 'password' || /password/iu.test(box.autocomplete ?? '');
      if (
        !typedPassword ||
        barredFromLoginPassword(facts, { id: role, label: FIELD_LABELS.secret, sensitivity: 'secret' })
      )
        return 'not_right';
    } else if (role === 'code') {
      if (pageFieldKind(box, undefined, siblings) !== 'code') return 'not_right';
    } else if (
      box.type?.toLowerCase() === 'password' ||
      pageFieldKind(box, undefined, siblings) !== undefined ||
      passwordSignalled(box)
    )
      return 'not_right';
  }
  return 'fits';
}
