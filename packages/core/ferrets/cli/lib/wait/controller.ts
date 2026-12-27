import type { FerretResultRead, FerretSummary, FyEvent, WaitedAnswer } from '../../../contract/index.ts';
import { SessionCommandError } from '../session/errors.ts';
import type { WaitFailure } from './failure.ts';
import {
  AWAY_BOUND_MS,
  decideWait,
  doneBeingWritten,
  GAP_BOUND_MS,
  GAP_LOOK_MS,
  type EndedWait,
  helpRequest,
  renderWaitOutcome,
  type WaitNotices,
  waitExitCode,
} from './decide.ts';

/** Flags accepted by `fy wait`. */
export interface WaitOptions {
  readonly json?: boolean;
  readonly timeout?: number;
  readonly untilMarker?: string;
  readonly interval?: number;
}

/** What the loop reads of the world; injected so a poll loop is testable without real time passing. */
export interface WaitPorts {
  /** `signal` is the `--timeout` deadline: a read still in flight when it fires is abandoned, not waited for. */
  get(reference: string, signal?: AbortSignal): Promise<FerretSummary>;
  /** A deadline `milliseconds` away: its signal aborts when it passes; `cancel` drops it once the wait has ended. */
  startDeadline(milliseconds: number): WaitDeadline;
  /** The ferret's journal events after sequence `after`: how a request for a person reaches a wait. */
  events(reference: string, after: number, signal?: AbortSignal): Promise<readonly FyEvent[]>;
  /**
   * What the ferret reported with `signal done`, masked and bounded by the daemon. Read ONCE, when a wait ends settled:
   * it rejects when the daemon cannot say (an older daemon has no such route), and the wait still ends as it did.
   */
  result(reference: string, signal?: AbortSignal): Promise<FerretResultRead>;
  /**
   * Renews this wait's lease (somebody waits for `forSeconds` more) and reads the daemon's word "over without done". A read
   * that fails (a busy daemon) is passed over once and asked again at the next poll.
   */
  waited(reference: string, forSeconds: number, signal?: AbortSignal): Promise<WaitedAnswer>;
  /** Whether the deliverable named by `--until-marker` exists yet. */
  markerExists(path: string): Promise<boolean>;
  nowMs(): number;
  sleep(milliseconds: number): Promise<void>;
  /**
   * Classifies a failed read: a lost daemon ends the wait with its own exit code; anything else is the caller's.
   * `away` is a connection that found no daemon (refused, dropped, or still starting); `updated` is the machine found
   * on ANOTHER build than the one this process had already seen (the client says so itself): the command can send
   * nothing more, and the daemon is not lost.
   */
  transport(error: unknown): WaitFailure | undefined;
}

export interface WaitDeadline {
  readonly signal: AbortSignal;
  cancel(): void;
}

export interface WaitOutput {
  success(message: string): void;
  error(message: string): void;
  setExitCode(code: number): void;
}

/**
 * How long a wait sleeps between asks when the caller names no `--interval`: soon at first, then less often for as long
 * as nothing about the ferret moves, and soon again once something does. A lead waiting on its helpers for minutes at a
 * time, a dozen of them each asking every second, would keep the daemon answering for seconds yet to come.
 */
const POLL_LADDER_MS: readonly number[] = [1_000, 2_000, 3_000, 5_000];
/** How long one poll's lease lasts: three of the slowest polls, so one slow look never lets it lapse. */
const LEASE_SECONDS = 20;
/** How many refusals in a row (a 4xx or 5xx of the over-check route) are said once on stderr: the wait itself goes on. */
const WAITED_REFUSALS_SAID = 10;
/** The HTTP status an error of the daemon's API carries, when it carries one. */
const statusOf = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
const pollDelayMs = (rung: number): number => POLL_LADDER_MS[Math.min(rung, POLL_LADDER_MS.length - 1)] as number;

/** Whether the ferret moved between two asks in a way that makes its end nearer. */
const moved = (before: FerretSummary, after: FerretSummary): boolean =>
  before.state !== after.state || before.stateAt !== after.stateAt || before.waiting?.since !== after.waiting?.since;

/** A word as a shell reads it back unchanged: left bare when it is plain, else in single quotes. */
const shellWord = (word: string): string =>
  /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

function positive(value: number | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) throw new SessionCommandError(`${flag} must be a positive integer`);
  return value;
}

/**
 * Block until a ferret settles, and report WHICH way it settled. The loop is only a loop: every decision belongs to
 * `decideWait`, and every ending sets an exit code a script can branch on.
 */
export class WaitController {
  constructor(
    private readonly ports: WaitPorts,
    private readonly out: WaitOutput,
    private readonly binaryName: string,
  ) {}

  /**
   * The ending: the state line on stdout, then, for a wait that settled on a finished ferret, an empty line and its words.
   * `--json` is the ferret summary plus `result` (the words). The words are read ONCE, here, never on a poll; a read that
   * fails costs one line on stderr and nothing else — the state and the exit code are what they would have been. Nothing is
   * printed of a half-read result: the daemon hands back the whole of it or none.
   */
  private async finish(
    reference: string,
    options: WaitOptions,
    ferret: FerretSummary | undefined,
    outcome: EndedWait,
    signal?: AbortSignal,
  ): Promise<void> {
    if (ferret !== undefined) {
      const words =
        outcome.kind === 'settled' && ferret.state === 'stopped'
          ? await this.#words(ferret.id, reference, signal)
          : undefined;
      if (options.json === true)
        this.out.success(JSON.stringify(words === undefined ? ferret : { ...ferret, result: words }));
      else
        this.out.success(
          words === undefined ? `${reference} is ${ferret.state}` : `${reference} is ${ferret.state}\n\n${words}`,
        );
    }
    const explanation = renderWaitOutcome(outcome);
    if (explanation !== undefined) this.out.error(`${this.binaryName} wait: ${explanation}`);
    if (outcome.kind === 'over') {
      // The helper is NOT stopped: the lead chooses. Its last words come from its transcript; with none, name the way to read its chat.
      if (outcome.lastWords === undefined)
        this.out.error(
          `${this.binaryName} wait: read its chat: ${this.binaryName} transcript ${shellWord(reference)} --tail`,
        );
      this.out.error(
        `${this.binaryName} wait: tell it something: ${this.binaryName} send ${shellWord(reference)} "<message>"`,
      );
      this.out.error(`${this.binaryName} wait: stop it: ${this.binaryName} stop ${shellWord(reference)}`);
    }
    this.out.setExitCode(waitExitCode(outcome));
  }

  /**
   * The ferret's words, or `undefined` with one line on stderr saying why there are none. It asks by the ferret's ID, not
   * by the word typed: a name can pass to a new ferret between the last look and this read, and then the state would be one
   * ferret's and the words another's. An answer about any other ferret than the one that settled is no answer.
   * A read that meets the machine going away or changing build says that waiting again prints the words once it is back.
   */
  async #words(id: string, reference: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const read = await this.ports.result(id, signal);
      if (read.id !== id) throw new Error('the answer is about another ferret');
      if (read.finished && read.summary === undefined)
        this.out.error(`${this.binaryName} wait: the ferret said done without a message, so it reported no result`);
      return read.summary;
    } catch (error) {
      // An answer the daemon gave to this read (its own 503s included) never goes away by waiting: it keeps its own sentence.
      const answered = typeof (error as { status?: unknown } | null)?.status === 'number';
      const failure = answered ? undefined : this.ports.transport(error);
      this.out.error(
        failure === 'unavailable' || failure === 'away' || failure === 'updated'
          ? `${this.binaryName} wait: the machine was restarted before the result could be read; \`${this.binaryName} wait ${reference}\` prints it once the machine is back`
          : `${this.binaryName} wait: the ferret’s result could not be read; ask it, or read its chat`,
      );
      return undefined;
    }
  }

  /** The command that waits again as this one did: the file it waited for, `--json` and `--timeout` when they were given. */
  #again(reference: string, options: WaitOptions): string {
    const parts = [this.binaryName, 'wait', shellWord(reference)];
    if (options.untilMarker !== undefined) parts.push('--until-marker', shellWord(options.untilMarker));
    if (options.json === true) parts.push('--json');
    if (options.timeout !== undefined) parts.push('--timeout', String(options.timeout));
    return parts.join(' ');
  }

  async wait(reference: string, options: WaitOptions): Promise<void> {
    const timeout = positive(options.timeout, '--timeout');
    const fixedSeconds = positive(options.interval, '--interval');
    const fixedMs = fixedSeconds === undefined ? undefined : fixedSeconds * 1_000;
    const deadlineMs = timeout === undefined ? undefined : this.ports.nowMs() + timeout * 1_000;
    const deadline = timeout === undefined ? undefined : this.ports.startDeadline(timeout * 1_000);
    const passed = (): boolean =>
      deadline?.signal.aborted === true || (deadlineMs !== undefined && this.ports.nowMs() >= deadlineMs);
    try {
      await this.#loop(reference, options, fixedMs, deadlineMs, deadline, passed);
    } finally {
      deadline?.cancel();
    }
  }

  async #loop(
    reference: string,
    options: WaitOptions,
    fixedMs: number | undefined,
    deadlineMs: number | undefined,
    deadline: WaitDeadline | undefined,
    passed: () => boolean,
  ): Promise<void> {
    let rung = 0;
    // Refusals of the over-check in a row, and whether they were said (once).
    let refusals = 0;
    let refusalSaid = false;
    let notices: WaitNotices = { missingMarker: false, declaredWait: false, idle: false };
    let last: FerretSummary | undefined;
    // When the wait first saw the gap between a done's stop and its finishedAt (`doneBeingWritten`); `undefined` outside it.
    let gapSince: number | undefined;
    // When the first look failed since the last one that answered, while the daemon was away; `undefined` while it answers.
    let awaySince: number | undefined;
    // The journal sequence this wait has read to, taken at invocation BEFORE the first summary read: a request raised
    // before the wait began was seen by whoever started it, and one raised after is never skipped. `undefined` only
    // when the journal could not be read then; the first read that succeeds takes the baseline instead.
    let cursor: number | undefined = await this.ports
      .events(reference, 0, deadline?.signal)
      .then(held => held.reduce((highest, event) => Math.max(highest, event.sequence), 0))
      .catch(() => undefined);
    for (;;) {
      if (passed()) {
        await this.finish(reference, options, last, {
          kind: 'timed-out',
          ...(last === undefined ? {} : { state: last.state }),
        });
        return;
      }
      let ferret: FerretSummary;
      try {
        ferret = await this.ports.get(reference, deadline?.signal);
      } catch (error) {
        if (passed()) {
          await this.finish(reference, options, last, {
            kind: 'timed-out',
            ...(last === undefined ? {} : { state: last.state }),
          });
          return;
        }
        const failure = this.ports.transport(error);
        if (failure === undefined) throw error;
        const detail = error instanceof Error ? error.message : String(error);
        const restarted = {
          reference,
          again: this.#again(reference, options),
          ...(options.untilMarker === undefined ? {} : { marker: options.untilMarker }),
        };
        // A wait that read nothing yet has no ferret to keep waiting for: it ends as it always did. One that did read
        // it goes on looking while the machine is away (a restart), up to the bound, and says so only if it gives up.
        if (last === undefined) {
          // Nothing was read, so nothing says the machine was ever there for this command: only a classified loss ends it.
          if (failure === 'updated' || failure === 'away') throw error;
          await this.finish(reference, options, last, { kind: 'daemon-unavailable', failure, detail });
          return;
        }
        if (failure === 'updated') {
          await this.finish(reference, options, last, {
            kind: 'daemon-unavailable',
            failure: 'unavailable',
            detail,
            restarted,
          });
          return;
        }
        if (failure === 'unresponsive') {
          await this.finish(reference, options, last, { kind: 'daemon-unavailable', failure, detail });
          return;
        }
        awaySince ??= this.ports.nowMs();
        const stillAway = AWAY_BOUND_MS - (this.ports.nowMs() - awaySince);
        if (stillAway <= 0) {
          await this.finish(reference, options, last, {
            kind: 'daemon-unavailable',
            failure: 'unavailable',
            detail,
            restarted,
          });
          return;
        }
        const awayLook = fixedMs ?? pollDelayMs(rung);
        rung += 1;
        await this.ports.sleep(
          Math.min(
            awayLook,
            stillAway,
            deadlineMs === undefined ? awayLook : Math.max(0, deadlineMs - this.ports.nowMs()),
          ),
        );
        continue;
      }
      awaySince = undefined;
      if (last !== undefined && moved(last, ferret)) rung = 0;
      const inGap = doneBeingWritten(ferret);
      gapSince = inGap ? (gapSince ?? this.ports.nowMs()) : undefined;
      const gapOver = gapSince !== undefined && this.ports.nowMs() - gapSince >= GAP_BOUND_MS;
      last = ferret;
      let request: string | undefined;
      if (ferret.state !== 'stopped') {
        // A courtesy read: a daemon that cannot answer it leaves the wait as it was (the next summary read says if the
        // daemon is lost).
        const seen = await this.ports.events(reference, cursor ?? 0, deadline?.signal).catch(() => undefined);
        if (seen !== undefined) {
          request = cursor === undefined ? undefined : helpRequest(seen);
          cursor = seen.reduce((highest, event) => Math.max(highest, event.sequence), cursor ?? 0);
        }
      }
      const decision = decideWait(
        {
          ferret,
          ...(request === undefined ? {} : { request }),
          ...(options.untilMarker === undefined
            ? {}
            : { marker: { path: options.untilMarker, present: await this.ports.markerExists(options.untilMarker) } }),
          expired: passed(),
          ...(gapOver ? { gapOver: true } : {}),
        },
        notices,
      );
      notices = decision.notices;
      if (decision.outcome.kind !== 'keep-waiting') {
        await this.finish(reference, options, ferret, decision.outcome, deadline?.signal);
        return;
      }
      const word = await this.ports.waited(reference, LEASE_SECONDS, deadline?.signal).then(
        answer => {
          refusals = 0;
          return answer.over;
        },
        (error: unknown) => {
          const status = statusOf(error);
          refusals = status !== undefined && status >= 400 ? refusals + 1 : 0;
          if (refusals === WAITED_REFUSALS_SAID && !refusalSaid) {
            refusalSaid = true;
            this.out.error(
              `${this.binaryName} wait: the daemon refuses the check whether the ferret stopped without done (status ${String(status)}, ${String(WAITED_REFUSALS_SAID)} times in a row); the wait goes on without it`,
            );
          }
          return null;
        },
      );
      if (word !== null) {
        await this.finish(
          reference,
          options,
          ferret,
          { kind: 'over', name: ferret.name, ...(word.lastWords === undefined ? {} : { lastWords: word.lastWords }) },
          deadline?.signal,
        );
        return;
      }
      if (decision.outcome.note !== undefined) this.out.error(`${this.binaryName} wait: ${decision.outcome.note}`);
      // In the gap the next look is soon, whatever the ladder or `--interval` say: the done is being written right now.
      const intervalMs = inGap ? GAP_LOOK_MS : (fixedMs ?? pollDelayMs(rung));
      if (!inGap) rung += 1;
      await this.ports.sleep(
        Math.min(intervalMs, deadlineMs === undefined ? intervalMs : Math.max(0, deadlineMs - this.ports.nowMs())),
      );
    }
  }
}
