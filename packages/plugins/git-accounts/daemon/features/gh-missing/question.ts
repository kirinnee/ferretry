/**
 * THE ONE QUESTION WHEN A LINKED PROJECT HAS NO `gh`.
 *
 * A ferret in a project linked to GitHub opens its pull requests with Ferretry's `gh`, which runs the `gh` of this computer. Where there is
 * none, the OWNER gets ONE item for the computer, however many ferrets and projects ask: "Install gh on <computer>?". The item installs
 * nothing: its press opens Settings, Computer tools. It is looked for when the daemon starts, when a project is linked, when a ferret
 * starts in a linked project and when a ferret's `gh` finds none. While the item is open the daemon looks once a minute and closes it when
 * `gh` is there.
 *
 * A NO IS A NO: an item the person closed comes back only when one more project is linked. A ferret's failed `gh` and a restart never bring
 * it back; the press on the project's GitHub page stays.
 *
 * What is kept in memory is the timer and which projects were linked; whether an item is open or was refused is read from Asks, so a
 * restart changes nothing. A failure is logged once and never fails a ferret's start or its `gh`.
 */
import { type AsksApiV2, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { milliseconds } from '@ferretry/std';
import { NO_GH_KEY } from '../../../contract/index.ts';
import type { GhSight } from '../../lib/gh-locator.ts';

/** How often an open item looks for `gh`. */
export const NO_GH_LOOK_MS = 60_000;
/** The item's how-to: true on every computer (without a password for sudo it shows a line and installs nothing). */
export const NO_GH_HOW = 'Open Settings, Computer tools. It installs gh for you, or shows the line to run.';
const NO_GH_CLOSED = 'gh is installed.';
const NO_PROJECT_CLOSED = 'No project is linked to GitHub any more.';

/** The title is "Install gh on <name>?": a name that would push it past the checker's title length is left out, never cut in half. */
const TITLE_HEAD = 'Install gh on ';

/** How the owner stands to the question: it waits for them, they said no, or nobody asked them. */
type Standing = 'open' | 'declined' | 'unasked';

const DO_NOT = 'Do not install it yourself; use git meanwhile.';
/** What a ferret is told, true in each case: "has been asked" only while the item really waits. */
const TOLD: Readonly<Record<Standing, string>> = {
  open: `The person has been asked to install it. ${DO_NOT}`,
  declined: `The person was asked and said no. ${DO_NOT}`,
  unasked: `${DO_NOT} Tell the person once that Settings, Computer tools installs it.`,
};
const missingWords = (elsewhere: string | undefined): string =>
  elsewhere === undefined
    ? 'gh is missing on this computer.'
    : `gh is there (${elsewhere}), but Ferretry uses only one from Homebrew, Nix or the system's own packages.`;

/** What a person reads who runs Ferretry's `gh` themselves. */
export const personWords = (elsewhere?: string): string =>
  `${missingWords(elsewhere)} Settings, Computer tools installs it.`;

export interface GhQuestionDeps {
  /** The Asks port as it is NOW; nothing while Asks is off. */
  readonly asks: () => Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'> | undefined;
  readonly sight: () => Promise<GhSight>;
  /** The projects that are linked to an account, by id. */
  readonly linked: () => Promise<readonly string[]>;
  readonly computerName: () => string;
  readonly clock: { every(interval: ReturnType<typeof milliseconds>, fn: () => void): () => void };
  /** Said once when the item could not be raised, read or closed. */
  readonly failed: (error: unknown) => void;
}

export class GhQuestion {
  #line: Promise<unknown> = Promise.resolve();
  #stopLooking: (() => void) | undefined;
  #told = false;
  /** The projects that were linked at the last look: one more than these is a new link. */
  #known: ReadonlySet<string> | undefined;

  constructor(private readonly deps: GhQuestionDeps) {}

  /** At the daemon's start: an open item is looked after again; a linked project without `gh` asks, unless the person said no before. */
  start(): Promise<void> {
    return this.#queue(async () => {
      this.#known = new Set(await this.deps.linked());
      await this.#ask(false);
    }, undefined);
  }

  /** The projects or their accounts changed: one that was not linked before is a new reason to ask. */
  projectsMoved(): Promise<void> {
    return this.#queue(async () => {
      const linked = await this.deps.linked();
      const before = this.#known;
      this.#known = new Set(linked);
      if (before !== undefined && linked.some(id => !before.has(id))) await this.#ask(true);
    }, undefined);
  }

  /**
   * What a FERRET is told of a `gh` that is not there, after the owner was asked (when that is due). A look that cannot tell says nothing
   * is missing. Never throws: with Asks away the sentence promises nothing.
   */
  async told(seen?: GhSight): Promise<string | undefined> {
    const sight = seen ?? (await this.deps.sight().catch(() => undefined));
    if (sight === undefined || sight.here) return undefined;
    const standing = await this.#queue<Standing>(async () => await this.#ask(false, sight), 'unasked');
    return `${missingWords(sight.elsewhere)} ${TOLD[standing]}`;
  }

  /** Ends the timer. */
  stop(): void {
    this.#stopLooking?.();
    this.#stopLooking = undefined;
  }

  /** One at a time, so two ferrets never raise two; a failure is said once and answers `otherwise`. */
  #queue<T>(work: () => Promise<T>, otherwise: T): Promise<T> {
    const next = this.#line.then(work).catch((error: unknown) => {
      if (!this.#told) this.deps.failed(error);
      this.#told = true;
      return otherwise;
    });
    this.#line = next;
    return next;
  }

  async #ask(newlyLinked: boolean, seen?: GhSight): Promise<Standing> {
    const asks = this.deps.asks();
    if (asks === undefined) return 'unasked';
    const open = (await asks.find({ key: NO_GH_KEY, state: ['open'], limit: 1 })).rows[0];
    if (open !== undefined) {
      this.#look();
      return 'open';
    }
    // `gh --version` in a folder of no linked project is no reason to ask anybody.
    if ((await this.deps.linked()).length === 0) return 'unasked';
    const sight = seen ?? (await this.deps.sight());
    if (sight === undefined || sight.here) return 'unasked';
    const closed = (
      await asks.find({ key: NO_GH_KEY, state: ['answered', 'dismissed', 'archived'], sort: '-at', limit: 1 })
    ).rows[0];
    // ANY close but our own (`source-gone`) is the person saying no, whether they dismissed it or pressed Done without a `gh`.
    const reason = closed === undefined ? undefined : (await asks.show(closed.id))?.closeReason;
    if (closed !== undefined && reason !== 'source-gone' && !newlyLinked) return 'declined';
    const named = this.deps.computerName().replaceAll(/\s+/gu, ' ').trim();
    const computer =
      named !== '' && TITLE_HEAD.length + named.length + 1 <= NOTICE_TITLE_LENGTH ? named : 'this computer';
    await asks.raise(
      {
        kind: 'task',
        title: `${TITLE_HEAD}${computer}?`,
        why: `${missingWords(sight.elsewhere)} Without it ferrets cannot open pull requests in your linked projects.`,
        howToResolve: NO_GH_HOW,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      // A new request after a closed one: the key names one open item, and the id says which episode this is.
      { requestId: `${NO_GH_KEY}:${closed?.id ?? 'first'}`, raiseKey: NO_GH_KEY, mode: 'standing' },
    );
    this.#look();
    return 'open';
  }

  /** Starts the once-a-minute look, if it is not running. It ends itself when no item is open. */
  #look(): void {
    this.#stopLooking ??= this.deps.clock.every(milliseconds(NO_GH_LOOK_MS), () => {
      void this.#queue(async () => await this.#tick(), undefined);
    });
  }

  async #tick(): Promise<void> {
    const asks = this.deps.asks();
    const open =
      asks === undefined ? undefined : (await asks.find({ key: NO_GH_KEY, state: ['open'], limit: 1 })).rows[0];
    if (asks === undefined || open === undefined) return this.stop();
    const here = (await this.deps.sight())?.here === true;
    if (!here && (await this.deps.linked()).length > 0) return;
    await asks.close(
      open.id,
      { reason: 'source-gone', note: here ? NO_GH_CLOSED : NO_PROJECT_CLOSED },
      { requestId: `${NO_GH_KEY}-close:${open.id}` },
    );
    this.stop();
  }
}
