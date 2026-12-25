/**
 * B8: a step of a run that fails every time used to write one log line per look and nothing else. After five minutes of the SAME
 * failure the run says so in its own `reason` ("Not moving since 4:05 PM: ..."), and the line is gone the moment a step of that run
 * works again. No agenda item and no message to a ferret: this is the line the owner reads where the run is shown.
 *
 * The same holds for a lead whose record cannot be read (`lead-unknown`): silent while the records are still loading after a start
 * (the first five minutes), then the line. It only ever touches a reason that is empty or already ITS OWN: a reason another wait wrote (the
 * limits) is never overwritten, and a line of this file is never left behind by a daemon that ended while it stood.
 */
import { instantFromEpochMs } from '@ferretry/std';
import type { RoundRunRow } from '../../../contract/index.ts';
import { pacificTime } from '../watch/wake.ts';
import type { StepOutcome } from './round-waits.ts';

export const NOT_MOVING = 'Not moving since';
export const STEP_FAILING_AFTER_MS = 5 * 60_000;
/** How much of the error the line carries. */
const SHOWN = 160;

type Run = Pick<RoundRunRow, 'task' | 'generation'>;

export interface StepFailingDeps {
  readonly nowMs: () => number;
  /** Writes the line (or clears it with `null`); only a reason that is empty or one of these lines is ever replaced. */
  readonly setReason: (run: Run, reason: string | null, requestId: string) => Promise<void>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

/** What the owner reads: which step, since when, and what happens next. */
export const notMovingLine = (sinceMs: number, step: string, error: string): string =>
  `${NOT_MOVING} ${pacificTime(instantFromEpochMs(sinceMs))}: ${step}: ${error.replace(/\s+/gu, ' ').slice(0, SHOWN)}. It is tried again at every look; this line goes when a step works.`;

/** The same failure reads the same whatever number it carries (a time, a count, a pid). */
const keyOf = (step: string, error: string): string => `${step}\u0000${error.replace(/\d+/gu, '#').slice(0, SHOWN)}`;

interface Open {
  readonly key: string;
  readonly since: number;
  readonly step: string;
  readonly error: string;
  /** The key whose line is on the run now, if any. */
  readonly wrote: string | undefined;
}

export class StepFailing {
  readonly #open = new Map<string, Open>();
  /** Runs this daemon has already tried to clear once: a line left by an earlier daemon is cleared by the first step that works. */
  readonly #cleared = new Set<string>();
  #seq = 0;

  constructor(private readonly deps: StepFailingDeps) {}

  /** What one look of a run returned: a wait for a lead nobody can read is a failure, everything else is a step that worked. */
  async looked(run: Run, outcome: StepOutcome): Promise<void> {
    if ('waits' in outcome && outcome.waits === 'lead-unknown')
      return await this.failed(run, 'the look at the lead', 'the lead’s record cannot be read');
    await this.worked(run);
  }

  /** A step threw. Never throws itself. */
  async failed(run: Run, step: string, error: unknown): Promise<void> {
    try {
      const text = error instanceof Error ? error.message : String(error);
      const key = keyOf(step, text);
      const now = this.deps.nowMs();
      const before = this.#open.get(run.task);
      const current: Open =
        before === undefined || before.key !== key
          ? { key, since: now, step, error: text, wrote: before?.wrote }
          : before;
      this.#open.set(run.task, current);
      this.#cleared.delete(run.task);
      if (now - current.since < STEP_FAILING_AFTER_MS || current.wrote === key) return;
      await this.deps.setReason(run, notMovingLine(current.since, step, text), this.requestId(run, now));
      this.#open.set(run.task, { ...current, wrote: key });
    } catch (problem) {
      this.deps.warn('the line of a run that does not move could not be written', { error: String(problem) });
    }
  }

  /** A step of the run worked: the line goes (once per failure, and once after a start for a line an earlier daemon left). */
  async worked(run: Run): Promise<void> {
    try {
      const had = this.#open.delete(run.task);
      if (!had && this.#cleared.has(run.task)) return;
      await this.deps.setReason(run, null, this.requestId(run, this.deps.nowMs()));
      this.#cleared.add(run.task);
    } catch (problem) {
      this.deps.warn('the line of a run that does not move could not be cleared', { error: String(problem) });
    }
  }

  private requestId(run: Run, now: number): string {
    this.#seq += 1;
    return `loops.not-moving:${run.task}:g${String(run.generation)}:${String(now)}:${String(this.#seq)}`;
  }
}
