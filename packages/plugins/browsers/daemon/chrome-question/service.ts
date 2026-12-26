/**
 * THE QUESTION WHEN A FERRET FINDS NO CHROME.
 *
 * A ferret opens a page and this computer has no Chrome. The ferret is told so in one sentence (and not to install it itself), and the
 * OWNER gets ONE item, however many ferrets ask and however often: "Install Google Chrome on <computer>?". The item never installs
 * anything: Settings, Computer tools is where a person does that. While the item is open the daemon looks once a minute whether a Chrome
 * program exists (the SAME look a launch makes, nothing is started) and closes the item when one does.
 *
 * What it keeps in memory is only the timer. Which item is ours is found again by its raise key, so a restart changes nothing: it
 * looks for an open item once at the start, and runs no timer at all when there is none. A ferret is not told when Chrome arrives (that
 * would need a message to it, and the list of who asked does not survive a restart), so its sentence says "try again later".
 *
 * Raising and closing never fail or slow a browser call: the caller gets its sentence at once, the rest runs behind it, and a failure
 * is logged once.
 */
import { type AsksApiV2, ferretInTitle, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { milliseconds } from '@ferretry/std';
import { BrowserSessionError } from '../pages/service.ts';
import { BrowserTransportError } from '../worker/protocol.ts';

/** The ask's raise key: ONE item for this computer, found again after a restart. */
export const NO_CHROME_KEY = 'browsers.no-chrome';
/** An item the owner closed (dismissed, or Done with Chrome still missing) does not come back for this long. */
export const NO_CHROME_QUIET_MS = 24 * 60 * 60 * 1000;
/** How often an open item looks for Chrome. */
export const NO_CHROME_LOOK_MS = 60_000;

/**
 * What a ferret is told. It is true in every case: after a dismissal, after a restart, and on a computer where the Agenda is off (the
 * item then exists but no screen shows it), so it promises no item and no answer: the ferret tells the owner where the way is.
 */
export const NO_CHROME_SENTENCE =
  'There is no Chrome on this computer. Do not install it yourself: tell the owner once that Settings, Computer tools has the way to install it. Go on without a browser if you can, or try again later.';
/** The item's how-to: true on every machine (Nix, or no sudo, shows a line and installs nothing). */
export const NO_CHROME_HOW = 'Open Settings, Computer tools. It installs Chrome for you, or shows the line to run.';
/** The note an item closes with when Chrome is there. */
export const NO_CHROME_CLOSED = 'Chrome is installed.';

/** The item's title carries the computer's name, cut so a long name cannot crowd out the question. */
/** The title is "Install Google Chrome on <name>?": a name that would push it past the checker's title length is left out, never cut in half. */
const TITLE_HEAD = 'Install Google Chrome on ';

export interface ChromeQuestionDeps {
  /** The Asks port as it is NOW; nothing while Asks is off (then the ferret keeps today's sentence and no item is raised). */
  readonly asks: () => Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'> | undefined;
  /** Whether a launch right now would find a Chrome program: the launch's own look, with the launch's own environment. */
  readonly chromeHere: () => boolean;
  /** `FY_CHROME_BIN`, when one is named: a named program that is missing is a different failure and raises nothing. */
  readonly override: () => string | undefined;
  readonly ferretName: (ferret: string) => Promise<string | undefined>;
  readonly computerName: () => string;
  readonly clock: {
    nowMs(): number;
    every(interval: ReturnType<typeof milliseconds>, fn: () => void): () => void;
  };
  /** Said once when the ask could not be raised or closed. */
  readonly failed: (error: unknown) => void;
}

export class ChromeQuestion {
  #line: Promise<void> = Promise.resolve();
  #stopLooking: (() => void) | undefined;
  #told = false;

  constructor(private readonly deps: ChromeQuestionDeps) {}

  /**
   * A launch for `ferret` failed. Returns the sentence the ferret is handed when this is KNOWN to be a missing Chrome: asks are on, no
   * program is named, and a look made right now finds none. Otherwise nothing, and the ferret keeps the words it has always had.
   */
  asked(ferret: string): string | undefined {
    if (this.deps.asks() === undefined) return undefined;
    if ((this.deps.override() ?? '').trim() !== '') return undefined;
    if (this.deps.chromeHere()) return undefined;
    this.#queue(async () => await this.#raise(ferret));
    return NO_CHROME_SENTENCE;
  }

  /** At the daemon's start: an item still open under the key means the look goes on; none means no timer. */
  start(): void {
    this.#queue(async () => {
      const asks = this.deps.asks();
      if (asks === undefined) return;
      if ((await this.#open(asks)) !== undefined) this.#look();
    });
  }

  /** Ends the timer. */
  stop(): void {
    this.#stopLooking?.();
    this.#stopLooking = undefined;
  }

  /** Resolves when everything queued so far is done (the tests' and the shutdown's wait). */
  async idle(): Promise<void> {
    await this.#line;
  }

  #queue(work: () => Promise<void>): void {
    this.#line = this.#line.then(work).catch(error => {
      if (this.#told) return;
      this.#told = true;
      this.deps.failed(error);
    });
  }

  async #open(asks: Pick<AsksApiV2, 'find'>) {
    return (await asks.find({ key: NO_CHROME_KEY, state: ['open'], limit: 1 })).rows[0];
  }

  async #raise(ferret: string): Promise<void> {
    const asks = this.deps.asks();
    if (asks === undefined) return;
    // One item: an open one is enough, and the look is already running or is started again.
    if ((await this.#open(asks)) !== undefined) return this.#look();
    // The newest closed one: ANY close but our own (Chrome was there: source-gone) is the owner saying no for now, whether they
    // dismissed it or pressed Done while Chrome was still missing.
    const found = await asks.find({
      key: NO_CHROME_KEY,
      state: ['answered', 'dismissed', 'archived'],
      sort: '-at',
      limit: 1,
    });
    const closed = found.rows[0];
    const before = closed === undefined ? undefined : await asks.show(closed.id);
    if (before !== undefined && before.closeReason !== 'source-gone') {
      const at = before.closedAt === undefined ? Number.NaN : Date.parse(before.closedAt);
      if (!Number.isFinite(at) || this.deps.clock.nowMs() - at < NO_CHROME_QUIET_MS) return;
    }
    const name = await this.deps.ferretName(ferret).catch(() => undefined);
    const named = this.deps.computerName().replaceAll(/\s+/gu, ' ').trim();
    const computer =
      named !== '' && TITLE_HEAD.length + named.length + 1 <= NOTICE_TITLE_LENGTH ? named : 'this computer';
    await asks.raise(
      {
        kind: 'task',
        title: `Install Google Chrome on ${computer}?`,
        why: `${ferretInTitle(name)} wants to open a web page, and there is no Chrome on this computer.`,
        howToResolve: NO_CHROME_HOW,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      // A new request after a closed one: the key names one open item, and the id says which episode this is.
      { requestId: `browsers.no-chrome:${closed?.id ?? 'first'}`, raiseKey: NO_CHROME_KEY, mode: 'standing' },
    );
    this.#look();
  }

  /** Starts the once-a-minute look, if it is not running. It ends itself when no item is open. */
  #look(): void {
    if (this.#stopLooking !== undefined) return;
    this.#stopLooking = this.deps.clock.every(milliseconds(NO_CHROME_LOOK_MS), () =>
      this.#queue(async () => await this.#tick()),
    );
  }

  async #tick(): Promise<void> {
    const asks = this.deps.asks();
    const open = asks === undefined ? undefined : await this.#open(asks);
    if (asks === undefined || open === undefined) return this.stop();
    if (!this.deps.chromeHere()) return;
    await asks.close(
      open.id,
      { reason: 'source-gone', note: NO_CHROME_CLOSED },
      { requestId: `browsers.no-chrome-close:${open.id}` },
    );
    this.stop();
  }
}

/** What the browser tools hold of the question: told of a failed launch for a ferret, it says the ferret's sentence or nothing. */
export interface ChromeAsked {
  asked(ferret: string): string | undefined;
}

/**
 * The sentence a FERRET's own failed launch is answered with when it is KNOWN to be a missing Chrome, else nothing (and the failure keeps
 * its words). A launch is a session's or the worker's `launch_failed`; a person's own call (the app's browser panel) never raises the item.
 */
export function chromeSentence(
  error: unknown,
  scope: { readonly agent: boolean; readonly ferret: string } | undefined,
  question: ChromeAsked | undefined,
): string | undefined {
  // A launch on ANOTHER computer (a remote identity) says nothing about this computer's Chrome.
  const here = (error instanceof BrowserSessionError && !error.remote) || error instanceof BrowserTransportError;
  const launch = here && error.code === 'launch_failed';
  return launch && scope?.agent === true ? question?.asked(scope.ferret) : undefined;
}
