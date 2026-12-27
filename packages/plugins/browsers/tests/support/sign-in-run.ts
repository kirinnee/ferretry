import type {
  InputRequestId,
  SignInEnd,
  SignInEndDetail,
  SignInPageStep,
  SignInRun,
} from '@ferretry/core-vault/contract';
import type { BrowserLoginFacts } from '../../contract/port.ts';
import type { DriveTab, SignInDrivePorts, TabAct } from '../../daemon/tools/sign-in-drive.ts';
import type { RecoverySnapshot, Settled } from '../../daemon/tools/recovery-page.ts';

/**
 * A SMALL FAKE OF THE VAULT'S HALF (`SignInRun`), for the drive's rows until the real one is joined: it records what the drive
 * asked and answers as a script says. It holds no value (the real one never lets Browsers see one either).
 */
export class FakeRun implements SignInRun {
  readonly request = 'req_fake' as InputRequestId;
  readonly steps: SignInPageStep[] = [];
  readonly persons: { readonly kind: string; readonly number?: string }[] = [];
  readonly yoursSaid: string[] = [];
  readonly ended: { readonly how: SignInEnd; readonly detail?: SignInEndDetail }[] = [];
  /** What each step answers; the default types it. Called after the step was recorded. */
  onStep: (at: SignInPageStep, count: number) => 'typed' | 'moved' | 'by_hand' | 'over' | 'wait' = () => 'typed';
  /** The call that waits for the owner (`wait`): answered by a test, or `moved` when a later call takes its place. */
  waiting: ((answer: 'typed' | 'moved' | 'by_hand' | 'over') => void) | undefined;
  onPerson: () => 'noted' | 'over' = () => 'noted';
  /** How many times a waiting step was taken back, and what its answer is then (a slow write that had begun is `typed`). */
  withdrawn = 0;
  onWithdraw: () => 'typed' | 'moved' = () => 'moved';
  yoursAnswers: ('open' | 'closed' | 'over')[] = [];
  readonly over: Promise<void>;
  private settle: () => void = () => undefined;

  constructor() {
    this.over = new Promise<void>(resolve => {
      this.settle = resolve;
    });
  }

  /** The Vault ended it first (Stop, the time, a shutdown). */
  finish(): void {
    this.settle();
  }

  async step(at: SignInPageStep): Promise<'typed' | 'moved' | 'by_hand' | 'over'> {
    this.steps.push(at);
    this.waiting?.('moved');
    this.waiting = undefined;
    const said = this.onStep(at, this.steps.length);
    if (said !== 'wait') return said;
    return await new Promise(resolve => {
      this.waiting = resolve;
    });
  }

  async withdraw(): Promise<void> {
    this.withdrawn += 1;
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.(this.onWithdraw());
  }

  async person(at: {
    readonly kind: 'phone' | 'person';
    readonly origin: string;
    readonly number?: string;
  }): Promise<'noted' | 'over'> {
    this.persons.push({ kind: at.kind, ...(at.number === undefined ? {} : { number: at.number }) });
    return this.onPerson();
  }

  async yours(why: string): Promise<'open' | 'closed' | 'over'> {
    this.yoursSaid.push(why);
    return this.yoursAnswers.shift() ?? 'open';
  }

  async end(how: SignInEnd, detail?: SignInEndDetail): Promise<void> {
    if (this.ended.length > 0) return;
    this.ended.push({ how, ...(detail === undefined ? {} : { detail }) });
  }

  get result(): SignInEnd | undefined {
    return this.ended[0]?.how;
  }
}

const LOGIN = 'https://login.example.com';

type Page = { readonly origin: string; readonly path: string; readonly doc: string };

/** One page the drive reads: what the step reader would answer for it. */
export function snapshot(
  kind: 'username' | 'password' | 'login' | 'code' | 'home' | 'picker' | 'verify' | 'press' | 'consent',
  page: Partial<Page> & {
    readonly passwordForm?: boolean;
    /** Whether the page has any sign-in evidence (a sign-in button, a password form, a chooser); default by kind. */
    readonly login?: boolean;
    /** The box's selector, when a page shows the same step with another box. */
    readonly selector?: string;
    /** Words like "Sign in with a passkey" sit beside the boxes: the page reads `verify`, its boxes still read as this step. */
    readonly passkeyWords?: boolean;
    /** The buttons the page shows: what a press names by its selector. */
    readonly buttons?: readonly { readonly selector: string; readonly label: string }[];
  } = {},
): RecoverySnapshot {
  const origin = page.origin ?? LOGIN;
  const path = page.path ?? (kind === 'home' ? '/home' : '/step');
  const doc = page.doc ?? `${origin}${path}`;
  const role = kind === 'login' ? undefined : (kind as 'username' | 'password' | 'code');
  const fields =
    kind === 'login'
      ? [
          { selector: '#u', role: 'username' as const },
          { selector: '#p', role: 'password' as const },
        ]
      : role === undefined || !['username', 'password', 'code'].includes(role)
        ? []
        : [{ selector: page.selector ?? `#${kind}`, role }];
  const step: BrowserLoginFacts['step'] =
    kind === 'username' || kind === 'password' || kind === 'login' || kind === 'code'
      ? { kind, fields }
      : kind === 'picker'
        ? { kind: 'picker' }
        : kind === 'consent'
          ? { kind: 'consent', asks: ['a'] }
          : kind === 'verify'
            ? { kind: 'unknown', why: 'verify' }
            : { kind: 'unknown', why: 'no-step' };
  const facts: BrowserLoginFacts = {
    url: `${origin}${path}`,
    host: new URL(origin).host,
    passwordForm: page.passwordForm ?? (kind === 'password' || kind === 'login'),
    fields,
    buttons: (page.buttons ?? []).map(button => ({ ...button, signIn: false, auth: false })),
    verify: kind === 'verify' || page.passkeyWords === true,
    login: page.login ?? (kind === 'press' || kind === 'username' || kind === 'password' || kind === 'login'),
    chooser: kind === 'picker',
    step: page.passkeyWords === true ? { kind: 'unknown', why: 'verify' } : step,
    ...(page.passkeyWords === true ? { boxesStep: step } : {}),
  };
  return {
    facts,
    document: doc,
    names: [],
    top: origin,
  };
}

/** A tab that shows `pages[at]`; a test moves `at` (usually from `FakeRun.onStep`). */
export class FakeTab implements DriveTab {
  at = 0;
  lifetimeId: string | undefined = 'life';
  reads = 0;
  readonly handed: RecoverySnapshot[] = [];
  /** What the owner's part comes to when the tab is handed over; runs when the hand-over happens, never before. */
  handOverWork: () => Promise<'answered' | 'refused' | 'timeout'> = async () => 'answered';
  /** Called before each read. */
  beforeRead: () => void = () => undefined;
  /** Reads that answer nothing (the page cannot be verified). */
  unreadable = false;

  constructor(readonly pages: RecoverySnapshot[]) {}

  async read(): Promise<RecoverySnapshot | undefined> {
    this.reads += 1;
    this.beforeRead();
    return this.unreadable ? undefined : this.pages[Math.min(this.at, this.pages.length - 1)];
  }

  async handOver(look: RecoverySnapshot): Promise<{ readonly handedBack: Settled }> {
    this.handed.push(look);
    return { handedBack: this.handOverWork() };
  }
}

/** A clock that only moves when the drive sleeps: no real wait anywhere. */
export class StepClock {
  t = 0;
  onSleep: (now: number) => void = () => undefined;
  readonly sleep = async (ms: number): Promise<void> => {
    this.t += ms;
    this.onSleep(this.t);
  };
  readonly nowMs = (): number => this.t;
}

export interface DriveWorld {
  readonly run: FakeRun;
  readonly tab: FakeTab;
  readonly clock: StepClock;
  readonly acts: TabAct[];
  turn: boolean;
  readonly ports: SignInDrivePorts;
}

/** The drive's ports over fakes. `pages[0]` is where the run began. */
export function driveWorld(
  pages: RecoverySnapshot[],
  over: Partial<Pick<SignInDrivePorts, 'began' | 'opener' | 'ferretTab' | 'phone' | 'busy' | 'acts'>> = {},
): DriveWorld {
  const run = new FakeRun();
  const tab = new FakeTab(pages);
  const clock = new StepClock();
  const acts: TabAct[] = [];
  const world: DriveWorld = {
    run,
    tab,
    clock,
    acts,
    turn: true,
    get ports() {
      return {
        tab,
        run,
        began: over.began ?? LOGIN,
        opener: over.opener ?? over.began ?? LOGIN,
        ferretTab: over.ferretTab ?? true,
        names: [],
        acts: over.acts ?? ((after: number) => ({ list: acts.slice(after), newest: acts.length })),
        turn: () => world.turn,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        ...(over.phone === undefined ? {} : { phone: over.phone }),
        ...(over.busy === undefined ? {} : { busy: over.busy }),
      };
    },
  };
  return world;
}

/** What a run watching the tab would read from this list since now, as the list of acts after a mark taken here. */
export function actsSince(
  acts: {
    since(
      ferret: string,
      page: string,
    ): (after: number) => { readonly list: readonly TabAct[]; readonly newest: number };
  },
  ferret: string,
  page: string,
): () => readonly TabAct[] {
  const read = acts.since(ferret, page);
  const mark = read(Number.POSITIVE_INFINITY).newest;
  return () => read(mark).list;
}
