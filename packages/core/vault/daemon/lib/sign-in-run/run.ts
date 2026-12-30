import {
  SIGN_IN_WAY_MAX_STEPS,
  type ClearJob,
  type ClearOutcome,
  type CodeSource,
  type InputRequestField,
  type InputRequestId,
  type PageFacts,
  type PageFieldFacts,
  type SignInCard,
  type SignInEnd,
  type SignInEndDetail,
  type SignInPageStep,
  type SignInPersonStep,
  type SignInSaved,
  type SignInRun,
  type SignInStepKind,
  type SignInWay,
} from '../../../contract/index.ts';
import { InstantSchema } from '@ferretry/std';
import { digestValue } from '../inputs/digest.ts';
import { FIELD_LABELS, barredFromLoginPassword, pageFieldKind, passwordSignalled } from '../inputs/field-kinds.ts';
import type { InputFieldValue, InputTimers, TypeResult } from '../inputs/ports.ts';
import type { InputFieldElement } from '../inputs/wire.ts';
import type { HeldRole, KeepOutcome, KeptAccount, SignInHolder } from './holder.ts';
import { codeFromOf, guessedWay, nextStepOf, originOf, planOf, rowsAhead, type KnownPlan } from './known-way.ts';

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
  /** Whether a page script ever ran on this address, or one runs now: the sign-in is not typed there. Asked at every step. */
  scripted(origin: string): boolean;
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
  | { readonly how: 'worked'; readonly saved?: { readonly entry: string; readonly signIn: string } }
  | { readonly how: 'unclear' }
  | { readonly how: 'stopped'; readonly why: string }
  | { readonly how: 'vault'; readonly why: 'owner' | 'ferret' | 'time' | 'shutdown' };

/** The owner's request: redrawn, and ended. */
interface RunBoard {
  show(view: RunView): Promise<void>;
  /** The ferret reads the end now (the Save question may still be open for the owner); the request ends when `final`. */
  settle(end: RunSettle, final: boolean): Promise<void>;
  /** The ferret is told it must press or look (`yours`), or no longer (`undefined`): what its wait reads while the tab is open. */
  yours(why: string | undefined): void;
}

/** The ferret's tab: closed to every actor but the owner's own from the first typed value, open the moment the run ends. */
interface RunTab {
  /** Closed to every act but the owner's own: a typed secret may stand in the tab. */
  close(): void;
  /** Before the first typed value: reads stay open and writes are refused, as under any card. */
  freeze(): void;
  open(): void;
}

/** What Accounts keeps of a site: the steps as names only (`input.saved` way members). */
interface RunWays {
  get(start: string): Promise<SignInWay | undefined>;
  keep(way: SignInWay): Promise<void>;
}

/**
 * THE SAVED ACCOUNT THIS SIGN-IN MAY USE (section "a saved account: one press"): the Vault's side of it, bound by the service. Every call
 * reads the account AGAIN; a value comes back only through `fill`, and only for the address it is asked for.
 */
export interface RunSaved {
  /** What the card offers: the account's handle and names, never a value. */
  readonly offer: SignInSaved;
  /** The sign-in the owner was offered (its id), for the audit line of a sign-in done with it alone. */
  readonly signIn: string;
  /** Whether the account is still there and still signs in at `origin`'s host (the card offers it only then). */
  usable(origin: string): Promise<boolean>;
  /** The value `role` types at `origin`: `none` when it cannot be made (a code the account has no key for), `gone` when it may not be used. */
  fill(role: HeldRole, origin: string): Promise<{ readonly text: string } | 'none' | 'gone'>;
  /** Only the saved account signed in: Accounts learns the page is signed in at these hosts. */
  signedIn(hosts: readonly string[]): Promise<void>;
  /** The run worked: the forms it typed into are kept in this sign-in's history as shown (the next run need not ask for their picture). */
  shown?(forms: readonly PageFacts[]): Promise<void>;
}

/**
 * What the Save answer does, for `keepIfWorked`: whether an account already signs in at the password's address (the
 * mark never changes one: the question opens instead), and the daemon's own save, which makes a NEW account or nothing. The run hands it the values through the holder only.
 */
interface RunKeeper {
  /** An account that signs in at `origin` is there already: one of this username, or ANY when no username was typed. Unread: yes. */
  taken(username: string | undefined, origin: string): Promise<boolean>;
  /** `true` only when a NEW account was kept; a no of the store, or an account there now, is `false`. */
  save(account: KeptAccount): Promise<boolean>;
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
  /** What Accounts keeps of a site's way. Required, so a forgotten binding does not type-check. */
  readonly ways: RunWays;
  /** Bounds the wait for a write that has begun, when the run is stopped (the daemon's timer, a fake in tests). */
  readonly timers: InputTimers;
  /** The save the mark "Save for next time, if the sign-in works" asks for. Absent: the question always opens. */
  readonly keeper?: RunKeeper;
  /** The saved account the owner may press for this sign-in. Absent: the owner types. */
  readonly saved?: RunSaved;
}

/** How long a stop waits for a write that has begun, so that what it typed can be emptied before the tab goes back. */
const WRITE_WAIT_MS = 10_000;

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
  scripted: 'A page script ran on this site, so nothing was typed. The sign-in stopped.',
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
  problem?: 'refused' | 'too_old' | 'saved_unusable';
}

type Answered = 'answered' | 'moved' | 'over';

export class VaultSignInRun implements SignInRun {
  readonly request: InputRequestId;
  readonly over: Promise<void>;
  readonly #deps: RunDeps;
  readonly #settleOver: () => void;
  readonly #rows: StepRow[] = [];
  /** The row of the page step last asked and not yet typed: the one row that goes away if the owner does that step by hand. */
  #askedRow: StepRow | undefined;
  /** The steps that were TYPED, then the person steps, in order: what a kept way is made of. */
  readonly #way: { origin: string; kind: SignInStepKind; typed: boolean }[] = [];
  #phase: SignInCard['phase'] = 'typing';
  #number: string | undefined;
  /** The step the owner is asked about now, so the press types at the address that stood on the card. */
  #asking:
    | {
        readonly at: SignInPageStep;
        /** The address each asked value is taken for: its own step's, or the page's when one box is asked at its page. */
        readonly origins: ReadonlyMap<HeldRole, string>;
        /** The press answers the card that asks every box of the known way at once. */
        readonly all: boolean;
        resolve: (answer: Answered) => void;
      }
    | undefined;
  /** A later call takes the place of a waiting one: each call keeps the number it was made under. */
  #epoch = 0;
  #seq = 0;
  #ended = false;
  #closed = false;
  #everTyped = false;
  #refusals = 0;
  /** The Save question was answered "Save": a second press finds nothing open. */
  #saveTaken = false;
  /**
   * The steps that were typed, in order. A step (address and kind) that comes AGAIN means the site began again: what was typed
   * from there on is refused, and the card and the way are cut back to it.
   */
  readonly #typed: {
    readonly origin: string;
    readonly kind: SignInStepKind;
    readonly roles: readonly HeldRole[];
    readonly rowIndex: number;
    readonly wayIndex: number;
    /** The page as the daemon looked right before the write (boxes and their kinds, never a value): what the sign-in's history keeps if the run works. */
    readonly facts: PageFacts;
  }[] = [];
  /** A write that has begun: a later call waits for it to be written down. */
  #writing: Promise<void> | undefined;
  /** A stop is waiting for a write that has begun: nothing more is typed from here on. */
  #stopping = false;
  /** The latest `step` call and its answer to come: what `withdraw` waits for. */
  #walking: Promise<unknown> | undefined;
  /** How many boxes a code is typed into, when the page shows one for each character. */
  #codeLength: number | undefined;
  /** The typed secret fields of the last write, for the clear that gives the tab back. */
  #stands: ClearJob | undefined;
  #usernameShown: string | undefined;
  #saveOffer: SignInCard['save'];
  /** The redraw a taken press asked for. */
  #shown: Promise<void> = Promise.resolve();
  /** The run ended as worked and its way is being kept (the Save question is not open yet). */
  #working = false;
  /** The Vault ended the run while it was being kept. */
  #aborted = false;
  /** Browsers said every address a value was typed at is one site: only then does the account sign in at the username's too. */
  #oneSite = false;
  /** The way Accounts kept for this start, when it begins at the step the run began at: every box is asked at once. */
  #plan: KnownPlan | undefined;
  /** The way was read (once, at the first step). */
  #planRead = false;
  /** The site left the way that was kept: it is asked step by step from there. */
  #changed = false;
  /** The owner pressed Send on the request that asks every box at once with "Save for next time, if the sign-in works" on. */
  #keepMark = false;
  /** The saved account is offered with the question that stands now (it is still usable at this address). */
  #offerNow = false;
  /** The saved account is not offered any more: a value of it was refused, or it could not be used. */
  #savedGone = false;
  /** The steps (address and kind) one press of the saved account covers, each used once: what the card showed at that press. */
  #covered: { readonly origin: string; readonly kind: SignInStepKind }[] = [];
  /** The roles whose held or typed value came from the saved account, and the hosts it was typed at. */
  readonly #savedRoles = new Set<HeldRole>();
  readonly #savedHosts = new Set<string>();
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

  async step(at: SignInPageStep): Promise<'typed' | 'over' | 'moved' | 'by_hand'> {
    const call = this.#walk(at);
    this.#walking = call;
    try {
      return await call;
    } finally {
      if (this.#walking === call) this.#walking = undefined;
    }
  }

  /**
   * Takes back a waiting {@link step}: the turn is taken, a write that has begun is finished and written down, and this settles
   * when the waiting call has its answer (`typed` when its write had begun, else `moved`). So a page that moved while a slow
   * site was still typing never ends a sign-in that worked as one that did not.
   */
  async withdraw(): Promise<void> {
    this.#takeTurn();
    await this.#writing;
    await this.#walking?.catch(() => undefined);
  }

  async #walk(at: SignInPageStep): Promise<'typed' | 'over' | 'moved' | 'by_hand'> {
    if (await this.#timedOut()) return 'over';
    const epoch = this.#takeTurn();
    // A write that has begun is finished and written down first.
    await this.#writing;
    if (this.#ended) return 'over';
    if (epoch !== this.#epoch) return 'moved';
    this.#holdTab();
    if (!(await this.#readPlan(at, epoch))) return this.#ended ? 'over' : 'moved';
    const roles = ROLES_OF[at.kind];
    // A step typed before that comes again is the site saying no: it began again, so what was typed from there on is refused.
    const again = this.#typed.findIndex(each => each.origin === at.origin && each.kind === at.kind);
    if (again >= 0) {
      const refused = this.#typed.splice(again);
      for (const each of refused)
        for (const role of each.roles) {
          this.#deps.holder.refused(role);
          // A saved value the site refused is never offered a second time in this run: that step is asked as typed boxes.
          if (this.#savedRoles.delete(role)) this.#savedGone = true;
        }
      // What was held for the steps after it is let go too: the site began again, so it is asked step by step from here.
      this.#endPlan(false);
      this.#cutBackTo(refused[0] as (typeof refused)[number]);
      this.#refusals += 1;
      if (this.#refusals >= REFUSALS_BEFORE_STOP) {
        await this.#stop(RUN_SENTENCES.refusedThrice);
        return 'over';
      }
    } else {
      this.#enter(at.origin, at.kind);
      // The row of THIS asked step, so a step that ends by hand can take it away (a person's row is never one of these).
      this.#askedRow = this.#rows[this.#rows.length - 1];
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
      // A page script on ANY address of the sign-in stops it: asked at every step, not only at the start.
      if (this.#deps.surface.scripted(at.origin)) {
        this.#deps.holder.letGoUnused();
        await this.#stop(RUN_SENTENCES.scripted);
        return 'over';
      }
      const fits = fitOf(at, facts);
      if (fits === 'elsewhere') {
        // A box in a frame from ANOTHER address: nothing is typed, nothing held stays, and the sign-in ends.
        this.#deps.holder.letGoUnused();
        await this.#stop(RUN_SENTENCES.boxElsewhere);
        return 'over';
      }
      if (fits === 'by_hand') {
        // A captcha, a box the Vault cannot tell or see: nothing is typed, and the owner does this step on the tab. Its row goes
        // away (the person's step stands in its place), so the card never says "sent" of what nobody typed.
        this.#endPlan(true);
        this.#deps.holder.letGoUnused();
        this.#dropAskedRow();
        return 'by_hand';
      }
      // Only the next step of the way takes what is held for it; any other step lets every held value go.
      if (this.#plan !== undefined && !this.#onTheWay(this.#plan, at)) this.#endPlan(true);
      // A step the saved press covers takes its values from the account now, right before the one write, and nowhere earlier.
      const filled = await this.#fillCovered(at, roles, epoch);
      if (filled !== 'ok') return filled;
      const missing = roles.filter(role => !this.#deps.holder.has(role));
      if (missing.length > 0) {
        const all = this.#plan !== undefined && !this.#plan.pressed;
        const answered = await this.#ask(
          at,
          all ? (this.#plan as KnownPlan).asked.map(each => each.role) : missing,
          epoch,
          all,
        );
        if (answered === 'over') return 'over';
        if (answered === 'moved') return 'moved';
        continue;
      }
      const typed = await this.#type(at, facts, roles, epoch);
      this.#afterWrite(at, roles, typed);
      // A split code of the wrong length was let go: it is asked again at its own step.
      if (typed === 'again') continue;
      return typed;
    }
  }

  async person(at: SignInPersonStep): Promise<'noted' | 'over'> {
    if (await this.#timedOut()) return 'over';
    this.#takeTurn();
    await this.#writing;
    if (this.#ended) return 'over';
    this.#holdTab();
    // The owner does this step by hand, so nothing held is typed any more without asking anew. A person's step the kept way
    // does not have says the site changed.
    if (this.#plan !== undefined) this.#endPlan(nextStepOf(this.#plan, at) < 0 && !this.#isCurrent(this.#plan, at));
    this.#deps.holder.letGoUnused();
    this.#dropAskedRow();
    this.#enter(at.origin, at.kind);
    this.#remember(at.origin, at.kind, false);
    this.#phase = 'person';
    this.#number = at.number;
    await this.#show();
    return this.#ended ? 'over' : 'noted';
  }

  async yours(why: string): Promise<'open' | 'closed' | 'over'> {
    if (await this.#timedOut()) return 'over';
    this.#takeTurn();
    await this.#writing;
    if (this.#ended) return 'over';
    // The tab goes back to the ferret: nothing held and not yet typed is typed any more without asking anew.
    this.#endPlan(true);
    this.#deps.holder.letGoUnused();
    // Only once no typed secret stands in the tab: the page is asked to empty the nodes this run typed into.
    if (this.#closed && this.#stands !== undefined) {
      const outcome = await this.#deps.surface.clear(this.#stands).catch((): ClearOutcome => 'unknown');
      if (this.#ended) return 'over';
      if (outcome === 'unknown') return 'closed';
      this.#stands = undefined;
    }
    this.#closed = false;
    this.#deps.tab.open();
    // The ferret's wait reads that it must look or press, for as long as the tab is open to it.
    this.#deps.board.yours(why);
    return 'open';
  }

  async end(how: SignInEnd, detail?: SignInEndDetail): Promise<void> {
    if (this.#ended) return;
    this.#takeTurn();
    await this.#writing;
    if (this.#ended) return;
    if (how !== 'worked') {
      // Nothing is kept: the values go first, then the typed boxes are emptied (once, bounded) before the tab goes back.
      this.#deps.holder.drop();
      await this.#finish(true);
      await this.#deps.board.settle(
        how === 'stopped' ? { how: 'stopped', why: detail?.why ?? RUN_SENTENCES.stoppedByOwner } : { how: 'unclear' },
        true,
      );
      return;
    }
    await this.#finish(false);
    await this.#worked(detail);
  }

  // ─── what the service calls ──────────────────────────────────────────────────────────────────────────────────────

  /** The card now: what the owner reads and the digest a press must carry. */
  view(): RunView {
    const card: SignInCard = {
      start: this.#deps.start,
      mode: this.#plan === undefined ? 'steps' : 'all',
      phase: this.#phase,
      steps: [...this.#rows.map(row => ({ ...row })), ...(this.#plan === undefined ? [] : rowsAhead(this.#plan))],
      ...(this.#changed ? { changed: true as const } : {}),
      ...(this.#number === undefined ? {} : { number: this.#number }),
      ...(this.#saveOffer === undefined ? {} : { save: this.#saveOffer }),
      ...(this.#offerNow && this.#phase === 'ask' && this.#deps.saved !== undefined
        ? { saved: this.#deps.saved.offer }
        : {}),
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
  answer(
    typed: ReadonlyMap<string, string>,
    keepIfWorked = false,
  ): 'taken' | 'not_asked' | 'wrong_boxes' | 'wrong_length' | 'bad_mark' {
    const asking = this.#asking;
    if (asking === undefined || this.#phase !== 'ask') return 'not_asked';
    // The mark belongs to the one press that answers every box of the known way at once: nothing is taken for any other.
    if (keepIfWorked && !asking.all) return 'bad_mark';
    if (typed.size !== this.#fieldIds.size || [...typed.keys()].some(id => !this.#fieldIds.has(id)))
      return 'wrong_boxes';
    // One box for each character of a code: another length is refused before anything is taken.
    const code = typed.get('code');
    if (code !== undefined && this.#codeLength !== undefined && [...code].length !== this.#codeLength)
      return 'wrong_length';
    const plan = asking.all ? this.#plan : undefined;
    for (const [id, text] of typed) {
      const role = this.#fieldIds.get(id) as HeldRole;
      // Each value is taken for the address of ITS OWN step: the way's, never the page the owner pressed Send on.
      const origin = asking.origins.get(role) as string;
      const from = role === 'code' && plan !== undefined ? codeFromOf(plan) : undefined;
      if (!this.#deps.holder.take(role, origin, text, from)) {
        // All or nothing: a press that did not take every value leaves none held.
        this.#deps.holder.letGoUnused();
        return 'wrong_boxes';
      }
      this.#savedRoles.delete(role);
      if (role === 'username') this.#usernameShown = text;
    }
    if (plan !== undefined) plan.pressed = true;
    // Only the first card sets the mark: a later press, on any device, neither sets nor loses it.
    if (asking.all) this.#keepMark = keepIfWorked;
    this.#asking = undefined;
    // The press is taken: the card says `typing` at once, so the owner never sees an empty box again while a slow site writes
    // (a second press finds no question). If the look then says `moved`, the next step asks or types as it always did.
    this.#phase = 'typing';
    this.#shown = this.#show();
    asking.resolve('answered');
    return 'taken';
  }

  /** The card the last press drew is on the board: the deliver's own answer comes after it, so the app reads the new card. */
  async shown(): Promise<void> {
    await this.#shown;
  }

  /** The run has ended (the Save question may still be open): it no longer counts as the ferret's open sign-in. */
  get finished(): boolean {
    return this.#ended;
  }

  /** How many characters the code boxes on this step take, when the page shows one box for each. */
  get codeLength(): number | undefined {
    return this.#codeLength;
  }

  /** The forms this run typed into, as looked at right before each write (a code-only form is left out: the rule joins it by itself). */
  typedForms(): readonly PageFacts[] {
    return this.#typed.filter(each => each.kind !== 'code').map(each => each.facts);
  }

  /** Whether a Save question is open and not yet answered, and its card. */
  get saving(): boolean {
    return this.#phase === 'save' && this.#saveOffer !== undefined && !this.#saveTaken;
  }

  /**
   * The owner answered "Save": the holder hands the typed values to `write` ONCE and everything is gone, kept or not, and the
   * request ends. `none`: no question is open (answered already, closed, or the time is over), so nothing is kept twice.
   */
  async keepAccount(write: (account: KeptAccount) => Promise<void>): Promise<KeepOutcome | 'none'> {
    if (!this.saving) return 'none';
    const outcome = await this.#handOver(write);
    await this.closeSave();
    return outcome;
  }

  /**
   * The mark's own save: the same hand over, once. If it did not make an account the question is no question any more (the values are
   * gone): the offer stays only so the owner reads that the save did not work, and `not_now`, the time or a stop closes it.
   */
  async keepByMark(save: (account: KeptAccount) => Promise<boolean>): Promise<void> {
    if (!this.saving) return;
    let made = false;
    const outcome = await this.#handOver(async account => {
      made = await save(account);
    });
    if (outcome === 'kept' && made) return await this.closeSave();
    const offer = this.#saveOffer;
    if (offer === undefined) return;
    this.#saveOffer = { ...offer, failed: true, askCodeFrom: false };
    await this.#show();
  }

  /** The values go to `write` through the holder, once; taken before the first await so a second press finds no question. */
  async #handOver(write: (account: KeptAccount) => Promise<void>): Promise<KeepOutcome> {
    this.#saveTaken = true;
    return await this.#deps.holder.keep(
      async account =>
        await write(
          this.#oneSite || account.username === undefined
            ? account
            : // Not one site: the account is for the password's address alone, so the username counts as typed there too.
              { ...account, username: { ...account.username, origin: account.password.origin } },
        ),
    );
  }

  /** The Save question failed to keep the account the owner ticked: the request stays so the owner reads it, and closes at `not_now`. */
  get failedSave(): boolean {
    return this.#phase === 'save' && this.#saveOffer?.failed === true;
  }

  // ─── the saved account: one press ────────────────────────────────────────────────────────────────────────────────

  /**
   * THE OWNER PRESSED THE SAVED ACCOUNT on the question that stands. It covers EXACTLY the steps the card shows now that are not done
   * (address and kind), once each, in this run; any other step asks again. Nothing is read from the account here: each value is read
   * at its own step, right before its write.
   */
  pressSaved(entry: string): 'taken' | 'not_asked' | 'wrong_entry' {
    const asking = this.#asking;
    if (asking === undefined || this.#phase !== 'ask') return 'not_asked';
    const saved = this.#deps.saved;
    if (saved === undefined || !this.#offerNow || saved.offer.entry !== entry) return 'wrong_entry';
    this.#covered = this.view()
      .card.steps.filter(step => step.state !== 'done')
      .map(step => ({ origin: step.origin, kind: step.kind }));
    if (this.#plan !== undefined) this.#plan.pressed = true;
    this.#keepMark = false;
    this.#asking = undefined;
    this.#phase = 'typing';
    this.#shown = this.#show();
    asking.resolve('answered');
    return 'taken';
  }

  /** Whether the account is offered with the question for `roles` at `origin`: still usable there, never after a refusal, and a code only if it makes one. */
  async #savedOffered(origin: string, roles: readonly HeldRole[]): Promise<boolean> {
    const saved = this.#deps.saved;
    if (saved === undefined || this.#savedGone) return false;
    if (roles.every(role => role === 'code') && !saved.offer.makesCode) return false;
    return await saved.usable(origin).catch(() => false);
  }

  /** At a covered step: the values it still lacks are read from the account now and held for THIS address, used once. */
  async #fillCovered(at: SignInPageStep, roles: readonly HeldRole[], epoch: number): Promise<'ok' | 'over' | 'moved'> {
    const saved = this.#deps.saved;
    if (saved === undefined || this.#savedGone) return 'ok';
    if (!this.#covered.some(step => step.origin === at.origin && step.kind === at.kind)) return 'ok';
    // The values THIS read put in the holder: only these go when it is cut short, never what a newer step took for itself.
    const took: { readonly role: HeldRole; readonly mark: number }[] = [];
    const letGo = (): void => {
      for (const each of took) {
        // Only the value THIS read made: a newer step that took its own for the role keeps it.
        this.#deps.holder.letGoMarked(each.role, each.mark);
        this.#savedRoles.delete(each.role);
      }
    };
    for (const role of roles) {
      if (this.#deps.holder.has(role)) continue;
      const got = await saved.fill(role, at.origin).catch((): 'gone' => 'gone');
      // Gone from here while the account was read: what was already taken from it goes too, before leaving.
      if (this.#ended || epoch !== this.#epoch) {
        letGo();
        return this.#ended ? 'over' : 'moved';
      }
      if (got === 'none') continue;
      if (got === 'gone' || !this.#deps.holder.take(role, at.origin, got.text)) {
        // The account is gone or may not be used here any more: it is not offered again, and this step is asked as typed boxes.
        this.#savedGone = true;
        this.#covered = [];
        letGo();
        const row = this.#rows[this.#rows.length - 1];
        if (row !== undefined) row.problem = 'saved_unusable';
        return 'ok';
      }
      took.push({ role, mark: this.#deps.holder.markOf(role) as number });
      this.#savedRoles.add(role);
    }
    return 'ok';
  }

  /** After a write: a covered step that was typed is used up; a value read from the account that was not typed is let go, never held between steps. */
  #afterWrite(at: SignInPageStep, roles: readonly HeldRole[], answer: 'typed' | 'over' | 'moved' | 'again'): void {
    if (!roles.some(role => this.#savedRoles.has(role))) return;
    if (answer === 'typed') {
      this.#covered = this.#covered.filter(step => step.origin !== at.origin || step.kind !== at.kind);
      this.#savedHosts.add(new URL(at.origin).host.toLowerCase());
      return;
    }
    this.#deps.holder.letGoUnused();
    for (const role of roles) this.#savedRoles.delete(role);
  }

  /** The owner said where a code comes from: the way kept for this start learns it for its typed code steps. */
  async chooseCodeFrom(source: CodeSource): Promise<void> {
    if (!this.saving || this.#saveOffer?.askCodeFrom !== true) return;
    const { ways } = this.#deps;
    const known = await ways.get(this.#deps.start).catch(() => undefined);
    if (known === undefined) return;
    const steps = known.steps.map(step =>
      step.kind === 'code' && step.codeFrom === undefined ? { ...step, codeFrom: source } : step,
    );
    await ways.keep({ ...known, steps }).catch(() => undefined);
  }

  /**
   * THE VAULT ENDS IT: the owner's Stop, the ferret's end, the time, a shutdown. `over` settles, a waiting call answers,
   * everything held is gone and the tab is open at once.
   */
  async abort(why: 'owner' | 'ferret' | 'time' | 'shutdown'): Promise<void> {
    // A stop is already waiting for the write that has begun: it ends the run, once.
    if (this.#stopping && !this.#ended) return;
    if (this.#phase === 'save' && this.#ended) {
      // The run already ended; only the Save question was open. It closes with "Nothing was saved".
      this.#deps.holder.drop();
      this.#saveOffer = undefined;
      this.#deps.tab.open();
      await this.#deps.board.settle({ how: 'vault', why }, true);
      return;
    }
    if (this.#working) {
      if (this.#aborted) return;
      // The run ended as worked and its way is being kept: the question must never open after this.
      this.#aborted = true;
      this.#deps.holder.drop();
      await this.#deps.board.settle({ how: 'vault', why }, true);
      return;
    }
    if (this.#ended) return;
    this.#deps.holder.drop();
    await this.#finish(true);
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

  /**
   * At the first step: reads the way Accounts kept for this start and, if it begins at this very step and can be asked at once, makes
   * the plan. `false`: the run ended or a later call took over while it was read, so the step answers without a plan being made.
   */
  async #readPlan(at: SignInPageStep, epoch: number): Promise<boolean> {
    if (this.#planRead || this.#rows.length > 0) return true;
    const way = await this.#deps.ways.get(this.#deps.start).catch(() => undefined);
    if (this.#ended || epoch !== this.#epoch) return false;
    let plan = planOf(way, this.#deps.start, at);
    // No kept way that makes a plan: a saved account that can be used at this address is asked ONCE, for the steps a site usually has.
    const saved = this.#deps.saved;
    const guess =
      plan === undefined && saved !== undefined ? guessedWay(this.#deps.start, at, saved.offer.makesCode) : undefined;
    const offered = guess !== undefined && (await this.#savedOffered(at.origin, ROLES_OF[at.kind]));
    // After the wait, whatever it answered: an older call never writes over the plan of a newer one.
    if (this.#ended || epoch !== this.#epoch) return false;
    if (guess !== undefined && offered) {
      const guessed = planOf(guess, this.#deps.start, at);
      if (guessed !== undefined) plan = { ...guessed, guessed: true };
    }
    this.#planRead = true;
    this.#plan = plan;
    return true;
  }

  /** Whether `at` is the way's step the page is at now (asked again after a move) or a later one: the only steps that take what is held. */
  #onTheWay(plan: KnownPlan, at: { readonly origin: string; readonly kind: SignInStepKind }): boolean {
    if (this.#isCurrent(plan, at)) return true;
    // Before the owner's press only the first step may stand here: nothing is asked for a step further on.
    if (!plan.pressed) return false;
    const next = nextStepOf(plan, at);
    if (next < 0) return false;
    plan.pos = next;
    return true;
  }

  #isCurrent(plan: KnownPlan, at: { readonly origin: string; readonly kind: SignInStepKind }): boolean {
    const step = plan.steps[plan.pos];
    return step !== undefined && step.origin === at.origin && step.kind === at.kind;
  }

  /** The kept way is not followed any more: every value not typed yet is let go and it is asked step by step from here. */
  #endPlan(changed: boolean): void {
    const { guessed } = this.#plan ?? {};
    if (this.#plan === undefined) return;
    this.#deps.holder.letGoUnused();
    // The guess is left: the press no longer covers the rows it made up.
    if (this.#plan.guessed === true) this.#covered = [];
    this.#plan = undefined;
    // A site that does not follow a GUESSED way has not changed: nothing was known of it.
    if (changed && guessed !== true) this.#changed = true;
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
  async #finish(emptyFirst: boolean): Promise<void> {
    // A write that has begun is waited for (bounded): it records what it typed, and that is emptied below before the tab opens.
    if (emptyFirst && this.#writing !== undefined) {
      this.#stopping = true;
      await Promise.race([this.#writing, this.#deps.timers.after(WRITE_WAIT_MS)]);
    }
    this.#ended = true;
    this.#closed = false;
    const stands = this.#stands;
    this.#stands = undefined;
    // A stop or an unclear end leaves typed values standing in the page's boxes: the same clear `yours` tries goes first, and
    // the tab opens whatever it said (the surface bounds the wait; the tab is never kept closed on a page that cannot answer).
    if (emptyFirst && stands !== undefined) await this.#deps.surface.clear(stands).catch((): ClearOutcome => 'unknown');
    this.#deps.tab.open();
    const waiting = this.#asking;
    this.#asking = undefined;
    waiting?.resolve('over');
  }

  async #stop(why: string): Promise<void> {
    this.#deps.holder.drop();
    await this.#finish(true);
    this.#settleOver();
    await this.#deps.board.settle({ how: 'stopped', why }, true);
  }

  async #look(at: SignInPageStep): ReturnType<RunSurface['look']> {
    const fields = boxIdsOf(at).map(box => ({
      id: box.id,
      element: { kind: 'selector' as const, selector: box.selector },
    }));
    return await this.#deps.surface.look(fields).catch(() => ({ ok: false as const }));
  }

  /** Asks the owner for `roles` on this step, and waits for the press, a later call, or the end. */
  async #ask(at: SignInPageStep, roles: readonly HeldRole[], epoch: number, all = false): Promise<Answered> {
    this.#phase = 'ask';
    this.#fieldIds = new Map(roles.map(role => [role, role]));
    // An app code that waited too long for its page is asked again, and the card says why.
    const row = this.#rows[this.#rows.length - 1];
    if (row !== undefined && roles.includes('code') && this.#deps.holder.wasTooOld('code')) row.problem = 'too_old';
    const plan = all ? this.#plan : undefined;
    const origins = new Map(
      roles.map(role => [role, (plan === undefined ? undefined : originOf(plan, role)) ?? at.origin]),
    );
    const codeBoxes = boxIdsOf(at).filter(box => box.role === 'code').length;
    this.#codeLength = codeBoxes > 1 ? codeBoxes : undefined;
    this.#lastFields = roles.map(role => fieldOf(role));
    this.#offerNow = await this.#savedOffered(at.origin, roles);
    if (this.#ended || epoch !== this.#epoch) return this.#ended ? 'over' : 'moved';
    const answered = new Promise<Answered>(resolve => {
      this.#asking = { at, origins, all: plan !== undefined, resolve };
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
  ): Promise<'typed' | 'over' | 'moved' | 'again'> {
    // The browser's own word, read a moment ago, not the step that was handed in: the holder compares it with the address
    // each value was taken for.
    const here = { page: facts.pageId, lifetime: facts.pageLifetime ?? '', origin: facts.origin };
    const proceed = (): boolean => !this.#ended && !this.#stopping && epoch === this.#epoch;
    const wasClosed = this.#closed;
    const boxes = boxIdsOf(at);
    let scripted = false;
    let badLength = false;
    let begun = (): void => undefined;
    this.#writing = new Promise<void>(resolve => {
      begun = resolve;
    });
    // Every value is handed over in ONE call and marked used before the one write; a write the target refused before the
    // first key answers `false`, and the values are held and unused again.
    const outcome = await this.#deps.holder.spendAll(roles, here, async texts => {
      // A script that ran meanwhile stops it: asked again, right before the write.
      if (this.#deps.surface.scripted(at.origin)) {
        scripted = true;
        return false;
      }
      const values = valuesOf(boxes, roles, texts);
      if (values === undefined) {
        // A split code of another length than its boxes, held from the start of the way: nothing is typed.
        badLength = true;
        return false;
      }
      this.#phase = 'typing';
      this.#closed = true;
      this.#deps.tab.close();
      const result = await this.#deps.surface.type(values, facts, proceed);
      // Only these three are known to have written nothing; `uncertain` may have typed, so it counts as typed.
      return result !== 'target_gone' && result !== 'target_changed' && result !== 'guard_refused';
    });
    if (outcome === 'untouched' && !wasClosed && this.#stands === undefined && !this.#everTyped) {
      // Nothing reached the page and nothing was typed before: the tab was never closed over a secret, and stays as it was.
      this.#closed = false;
      this.#deps.tab.freeze();
    }
    if (this.#ended) {
      begun();
      this.#writing = undefined;
      return 'over';
    }
    // A write that threw may have left a value half typed in the page: for the TAB it counts as typed (closed, and its nodes
    // cleared before the tab goes back), not for the way and not for the Save.
    if (outcome === 'failed') {
      this.#everTyped = true;
      this.#stands = secretJob(
        facts,
        boxes.map(box => box.id),
      );
    }
    // A write that began is written down whatever was called meanwhile: it typed, so it counts, and it is answered `typed`.
    if (outcome === 'typed') {
      this.#everTyped = true;
      this.#markDone(at);
      this.#stands = secretJob(
        facts,
        boxes.map(box => box.id),
      );
      this.#remember(at.origin, at.kind, true);
      this.#typed.push({
        origin: at.origin,
        kind: at.kind,
        roles,
        rowIndex: this.#rows.length - 1,
        wayIndex: this.#way.length - 1,
        facts,
      });
    }
    begun();
    this.#writing = undefined;
    if (scripted) {
      this.#deps.holder.letGoUnused();
      await this.#stop(RUN_SENTENCES.scripted);
      return 'over';
    }
    if (badLength) {
      // Its length could not be known before its page: the value is let go and the box is asked again here.
      this.#deps.holder.refused('code');
      return 'again';
    }
    if (outcome !== 'typed') return 'moved';
    if (this.#stopping) return 'over';
    await this.#show();
    return 'typed';
  }

  /** The answer to Browsers' end('worked'): the Save question for a typed password, else the end. */
  async #worked(detail: SignInEndDetail | undefined): Promise<void> {
    const holder = this.#deps.holder;
    // A step of the way that never came: what was held for it goes now, whatever the owner decides about saving.
    holder.letGoUnused();
    this.#plan = undefined;
    this.#working = true;
    let askCodeFrom = false;
    try {
      await this.#keepWay();
      // Worked out here, before the phase turns to save: an end that comes during any of these awaits still finds no question.
      askCodeFrom = this.#typedCode() && !(await this.#codeKnown());
    } finally {
      this.#working = false;
    }
    // Stopped or gone while the way was kept: the Vault's own end has settled the request and nothing is asked.
    if (this.#aborted) return;
    this.#oneSite = detail?.oneSite === true;
    const saved = this.#deps.saved;
    if (saved !== undefined && this.#savedRoles.has('password')) {
      // Done with the saved account alone: nothing new to keep and nothing to ask. Accounts learns the page is signed in.
      holder.drop();
      await saved.signedIn([...this.#savedHosts]).catch(() => undefined);
      await saved.shown?.(this.typedForms()).catch(() => undefined);
      await this.#deps.board.settle({ how: 'worked', saved: { entry: saved.offer.entry, signIn: saved.signIn } }, true);
      return;
    }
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
    const landed = detail?.landed;
    const place = this.#markPlace(origins, pressed, landed);
    this.#phase = 'save';
    this.#saveOffer = {
      uses: origins,
      name: nameOf(origins, this.#typedName()),
      ...(this.#typedName() === undefined ? {} : { username: this.#typedName() as string }),
      askCodeFrom,
      ...(pressed === undefined ? {} : { pressed }),
      ...(landed === undefined ? {} : { landed }),
      until: InstantSchema.parse(new Date(until).toISOString()),
    };
    // The ferret reads `delivered` now; the Save question is the owner's alone.
    await this.#deps.board.settle({ how: 'worked' }, false);
    // The mark "Save for next time, if the sign-in works" answers the question before it is asked: the same save, once, and only for
    // an account that is not there yet. A list that cannot be read counts as one there; a stop meanwhile has settled the request.
    const keeper = this.#deps.keeper;
    if (
      place !== undefined &&
      keeper !== undefined &&
      !(await keeper.taken(this.#typedName(), place).catch(() => true))
    ) {
      await this.keepByMark(async account => await keeper.save(account));
      return;
    }
    if (this.saving) await this.#show();
  }

  /**
   * The address the mark would save for, when it saves at all: the mark was pressed on the request that asked every box at once
   * and nothing since made the end less sure (the way was never left, the site refused nothing, no ferret pressed a button, the
   * sign-in landed where it began), and a username the owner typed on it was taken by a step. Whether an account is there already is
   * asked right before the save, never here.
   */
  #markPlace(
    origins: NonNullable<SignInCard['save']>['uses'],
    pressed: SignInEndDetail['pressed'],
    landed: SignInEndDetail['landed'],
  ): string | undefined {
    if (!this.#keepMark || this.#deps.keeper === undefined) return undefined;
    if (this.#changed || this.#refusals > 0 || pressed !== undefined || landed !== undefined) return undefined;
    // A username typed on the card that no step ever took is not the account's: it would be saved without its name.
    if (this.#usernameShown !== undefined && this.#typedName() === undefined) return undefined;
    return origins.find(use => use.role === 'password')?.origin;
  }

  async #keepWay(): Promise<void> {
    const { ways } = this.#deps;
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
    const known = await this.#deps.ways.get(this.#deps.start).catch(() => undefined);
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
      // Another address counts only when Browsers says all of them are ONE site; else the account is the password's alone.
      uses.unshift({ role: 'username', origin: this.#oneSite ? name.origin : password.origin });
    return uses as NonNullable<SignInCard['save']>['uses'];
  }

  /** The username the owner typed, only when a username or login step of this run was typed with it: else it is no part of the account. */
  #typedName(): string | undefined {
    return this.#way.some(step => step.typed && (step.kind === 'username' || step.kind === 'login'))
      ? this.#usernameShown
      : undefined;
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

  /** The row of a step that was asked and never typed goes away: it is neither done nor sent, and the way holds nothing of it. */
  #dropAskedRow(): void {
    const last = this.#rows[this.#rows.length - 1];
    if (last !== undefined && last === this.#askedRow && last.state === 'now' && last.problem === undefined)
      this.#rows.pop();
    this.#askedRow = undefined;
  }

  /** One way step per page step: the same step typed again after a refusal replaces its earlier note. */
  #remember(origin: string, kind: SignInStepKind, typed: boolean): void {
    const last = this.#way[this.#way.length - 1];
    if (last !== undefined && last.origin === origin && last.kind === kind) last.typed = last.typed || typed;
    else this.#way.push({ origin, kind, typed });
  }

  /** The tab as it is held while this run waits on the owner or types: closed once a value was typed, else frozen. */
  #holdTab(): void {
    this.#closed = this.#everTyped;
    if (this.#everTyped) this.#deps.tab.close();
    else this.#deps.tab.freeze();
    this.#deps.board.yours(undefined);
  }

  /** The site began again at `first`: the card and the way are cut back to it, and its row says it was refused. */
  #cutBackTo(first: { readonly rowIndex: number; readonly wayIndex: number }): void {
    this.#rows.length = first.rowIndex + 1;
    this.#way.length = first.wayIndex;
    for (const row of this.#rows) if (row.state === 'now') row.state = 'done';
    const row = this.#rows[first.rowIndex];
    if (row === undefined) return;
    row.state = 'now';
    row.problem = 'refused';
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
function secretJob(facts: PageFacts, boxIds: readonly string[]): ClearJob | undefined {
  const ids = boxIds.filter(id => id !== 'username');
  if (ids.length === 0) return undefined;
  const fields = facts.fields
    .filter(field => (ids as readonly string[]).includes(field.fieldId))
    .map(field => ({ frameId: field.frameId, backendNodeId: field.backendNodeId }));
  return fields.length === 0 ? undefined : { navigationId: facts.navigationId, fields };
}

/** The boxes of a step, each with the id it is looked at and typed by: one box for a role, or `code_1`…`code_n` when the page has a box for each character. */
export function boxIdsOf(at: SignInPageStep): { id: string; role: HeldRole; selector: string }[] {
  const codes = at.fields.filter(field => field.role === 'code');
  let next = 0;
  return at.fields.map(field => {
    if (field.role !== 'code' || codes.length < 2)
      return { id: field.role, role: field.role, selector: field.selector };
    next += 1;
    return { id: `code_${String(next)}`, role: field.role, selector: field.selector };
  });
}

/** What goes into each box: a value into its box, and a code of n boxes one character into each, in the order of the boxes. */
function valuesOf(
  boxes: readonly { id: string; role: HeldRole }[],
  roles: readonly HeldRole[],
  texts: ReadonlyMap<HeldRole, string>,
): InputFieldValue[] | undefined {
  const values: InputFieldValue[] = [];
  for (const role of roles) {
    const mine = boxes.filter(box => box.role === role);
    const text = texts.get(role) as string;
    if (mine.length === 1) {
      values.push({ field: (mine[0] as { id: string }).id, text });
      continue;
    }
    const characters = [...text];
    if (mine.length === 0 || characters.length !== mine.length) return undefined;
    for (const [index, box] of mine.entries()) values.push({ field: box.id, text: characters[index] as string });
  }
  return values;
}

/** A code of this many boxes (one character each) is read as a split code. */
const SPLIT_CODE_BOXES = { min: 4, max: 8 } as const;

/**
 * Whether the boxes of a SPLIT code are proved as one row from the Vault's own look. Most sites mark only the first small box
 * (`autocomplete="one-time-code"`) and call the others "Digit 2": no box of them would prove itself alone, so the row does.
 * True only when: the step is a code of 4 to 8 boxes; every one is an input with no password type or signal, a numeric keypad
 * (inputmode numeric or decimal, or type tel or number) and a `maxlength` of 1 (the first may be 1 to 8); each is visible and
 * read, on the step's address, in one frame and one form (or all in none); and at least one is a code box by the ordinary rule.
 * Anything else is judged box by box as before. A lone box is never a split code.
 */
function splitCodeProved(
  at: SignInPageStep,
  boxes: readonly { id: string; role: HeldRole }[],
  facts: PageFacts,
): boolean {
  if (at.kind !== 'code' || boxes.length < SPLIT_CODE_BOXES.min || boxes.length > SPLIT_CODE_BOXES.max) return false;
  const found = boxes.map(box => facts.fields.find(field => field.fieldId === box.id));
  const proved = found.filter((field): field is PageFieldFacts => field !== undefined);
  if (proved.length !== boxes.length) return false;
  const siblings = facts.fields.map(field => field.field);
  const [first] = proved as [PageFieldFacts, ...PageFieldFacts[]];
  const sameForm = (a: PageFieldFacts['field'], b: PageFieldFacts['field']): boolean =>
    a.formId === b.formId && a.formName === b.formName && a.formAction === b.formAction;
  const each = proved.every((box, index) => {
    const element = box.field;
    const length = element.maxlength === undefined ? Number.NaN : Number(element.maxlength);
    const keypad =
      /^(?:numeric|decimal)$/iu.test(element.inputmode ?? '') || /^(?:tel|number)$/iu.test(element.type ?? '');
    return (
      element.tag === 'input' &&
      element.type?.toLowerCase() !== 'password' &&
      !passwordSignalled(element) &&
      pageFieldKind(element, undefined, siblings) !== 'card' &&
      keypad &&
      Number.isInteger(length) &&
      length >= 1 &&
      length <= (index === 0 ? 8 : 1) &&
      box.visible &&
      box.unread !== true &&
      box.frameOrigin === at.origin &&
      box.frameId === first.frameId &&
      sameForm(element, first.field)
    );
  });
  return each && proved.some(box => pageFieldKind(box.field, undefined, siblings) === 'code');
}

/**
 * Whether every box the drive named is what its role says, on the very address of the step: `elsewhere` when a box's frame is
 * another address, `by_hand` when the Vault will not type here (a captcha, a box it cannot see or tell, a password for a code or
 * card box), else `fits`. A box that is only COVERED (a banner, below the edge) is no reason: it is typed into.
 */
export function fitOf(at: SignInPageStep, facts: PageFacts): 'fits' | 'elsewhere' | 'by_hand' {
  const roles = ROLES_OF[at.kind];
  const boxes = boxIdsOf(at);
  const single = (role: HeldRole): boolean => role === 'code' || boxes.filter(box => box.role === role).length === 1;
  if (
    boxes.some(box => !roles.includes(box.role)) ||
    !roles.every(role => boxes.some(box => box.role === role) && single(role))
  )
    return 'by_hand';
  if (facts.challenge !== undefined) return 'by_hand';
  const siblings = facts.fields.map(field => field.field);
  const split = splitCodeProved(at, boxes, facts);
  for (const box of boxes) {
    const found = facts.fields.find(field => field.fieldId === box.id);
    if (found === undefined || !found.visible || found.unread === true) return 'by_hand';
    if (found.frameOrigin !== at.origin) return 'elsewhere';
    const element = found.field;
    if (box.role === 'password') {
      const typedPassword = element.type?.toLowerCase() === 'password' || /password/iu.test(element.autocomplete ?? '');
      if (
        !typedPassword ||
        barredFromLoginPassword(facts, { id: box.id, label: FIELD_LABELS.secret, sensitivity: 'secret' })
      )
        return 'by_hand';
    } else if (box.role === 'code') {
      // A split code is proved as ONE row (see {@link splitCodeProved}); a lone box, and any other code, one box at a time.
      if (!split && pageFieldKind(element, undefined, siblings) !== 'code') return 'by_hand';
    } else if (
      element.type?.toLowerCase() === 'password' ||
      pageFieldKind(element, undefined, siblings) !== undefined ||
      passwordSignalled(element)
    )
      return 'by_hand';
  }
  return 'fits';
}
