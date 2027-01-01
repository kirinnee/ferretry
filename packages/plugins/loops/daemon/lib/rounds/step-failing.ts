/**
 * A run that does not move says so, in plain words, where the owner reads: after five minutes of the same standstill the run's own
 * `reason` carries ONE line ("Stuck since 4:05 PM: ..."), it goes the moment a step of that run works, and after 45 minutes the owner gets one
 * agenda item for the run (items/stuck-run-items.ts). No raw error ever reaches a line: it may hold a path, a command or a key, and it says
 * nothing to a person; the error stays in the log.
 *
 * Three standstills: a step that throws at every look, a lead whose record cannot be read (silent for the first five minutes: the records are
 * still loading after a start), and a start the computer has no room for (never a failed launch; the cause is named because a full disk does
 * not empty itself). The count runs from the FIRST failure since a step last worked, whatever the error says each time. Only an empty reason or
 * one of these lines is ever replaced: a reason another wait wrote (the limits) is never overwritten, and a line left by an earlier daemon is
 * cleared by the first step that works.
 */
import { instantFromEpochMs } from '@ferretry/std';
import type { RoundRunRow } from '../../../contract/index.ts';
import { pacificTime } from '../watch/wake.ts';
import type { StepOutcome } from './step-outcome.ts';

export const STEP_FAILING_AFTER_MS = 5 * 60_000;
/** After this long in the same standstill the owner gets an item. */
export const STUCK_ITEM_AFTER_MS = 45 * 60_000;

type Run = Pick<RoundRunRow, 'task' | 'generation' | 'lead' | 'startedAt' | 'reason'>;

/** Why a start was refused for lack of room: the four sentences of the machine's own hold (`machine-start-hold.ts`). */
export type BusyCause = 'disk' | 'memory' | 'daemon-memory' | 'load';

/** The computer's own refusal, read back by its four known openings: anything else (a login that ended, a runtime that is gone) is not a busy computer. */
export const busyCauseOf = (refusal: string): BusyCause | undefined =>
  // This one goes on with what is free and what it waits for.
  /^The disk is nearly full[;:]/u.test(refusal)
    ? 'disk'
    : refusal.startsWith('Memory is low;')
      ? 'memory'
      : refusal.startsWith('Ferretry itself is using a lot of memory;')
        ? 'daemon-memory'
        : refusal.startsWith('The machine is overloaded;')
          ? 'load'
          : undefined;

type Standstill =
  | { readonly kind: 'step' }
  | { readonly kind: 'lead-record' }
  | { readonly kind: 'busy'; readonly cause: BusyCause };

const keyOf = (what: Standstill): string => (what.kind === 'busy' ? `busy:${what.cause}` : what.kind);

const BUSY_WORDS: Record<BusyCause, string> = {
  load: 'this computer is too busy to start another ferret. It starts by itself as soon as there is room.',
  memory: 'this computer is low on memory. It starts by itself as soon as there is room.',
  'daemon-memory': 'Ferretry is using a lot of memory. It starts by itself as soon as there is room.',
  disk: 'the disk of this computer is nearly full. Free some space: it starts by itself as soon as there is room.',
};

/** What the owner reads on the run: plain words, no raw error. */
export const standstillLine = (sinceMs: number, what: Standstill): string => {
  const since = pacificTime(instantFromEpochMs(sinceMs));
  if (what.kind === 'busy') return `Waiting since ${since}: ${BUSY_WORDS[what.cause]}`;
  return what.kind === 'lead-record'
    ? `Stuck since ${since}: Ferretry cannot read the record of the ferret that leads this task. It keeps trying by itself.`
    : `Stuck since ${since}: Ferretry could not carry out a step of this round. It keeps trying by itself.`;
};

/** How such a line begins: the run still carries it after a restart in the middle of a standstill. */
const OWN_LINE = /^(?:Stuck|Waiting) since /u;

/** What the lead is told ONCE when a start waits for room; it is told once more when it starts (`startedToLead`). */
export const busyToLead = (round: number, role: string, cause: BusyCause): string => {
  const why: Record<BusyCause, string> = {
    load: 'this computer is too busy',
    memory: 'the computer is short of memory',
    'daemon-memory': 'Ferretry is using a lot of memory',
    disk: 'the disk is nearly full: free some space',
  };
  return `Round ${String(round)}: the ${role} waits: ${why[cause]}. It starts by itself, and you are told.`;
};

export const startedToLead = (round: number, role: string): string =>
  `Round ${String(round)}: the ${role} has started.`;

export interface StuckRun {
  readonly task: string;
  readonly generation: number;
  readonly line: string;
  readonly kind: Standstill['kind'];
  readonly cause?: BusyCause;
  readonly sinceMs: number;
  /** Who leads the run. */
  readonly lead: string;
  /** The occasion: when a step last worked, or else when it was first seen. One an earlier daemon wrote its line about has the start of the run: that is said already. */
  readonly from: number;
}

export interface StepFailingDeps {
  readonly nowMs: () => number;
  /** Writes the line (or clears it with `null`); `true` only when the run's reason is now what was asked (a reason of another wait is not touched). */
  readonly setReason: (run: Run, reason: string | null, requestId: string) => Promise<boolean>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

interface Open {
  readonly run: Run;
  readonly what: Standstill;
  /** The first failure since a step last worked. */
  readonly since: number;
  readonly from: number;
  /** The standstill whose line is on the run now, if any. */
  readonly wrote: string | undefined;
}

export class StepFailing {
  readonly #open = new Map<string, Open>();
  /** Runs this daemon has already tried to clear once: a line left by an earlier daemon is cleared by the first step that works. */
  readonly #cleared = new Set<string>();
  /** The tasks whose latest outcome is a step that worked: the only proof an item may be closed on, with when that was (never "the list is empty"). Leaves when the task stands still again. */
  readonly #moved = new Map<string, number>();
  #seq = 0;

  constructor(private readonly deps: StepFailingDeps) {}

  /** What one look of a run returned: a wait for a lead nobody can read is a standstill, a refused start is its own call, anything else worked. */
  async looked(run: Run, outcome: StepOutcome): Promise<void> {
    if (outcome?.kind === 'waits' && outcome.reason === 'lead-unknown')
      return await this.stuck(run, { kind: 'lead-record' });
    if (outcome?.kind === 'waits' && outcome.reason === 'start-refused') return;
    await this.worked(run);
  }

  /** A step threw (the error itself belongs to the log). Never throws. */
  async failed(run: Run): Promise<void> {
    await this.stuck(run, { kind: 'step' });
  }

  /** A start was refused for lack of room. */
  async busy(run: Run, cause: BusyCause): Promise<void> {
    await this.stuck(run, { kind: 'busy', cause });
  }

  /** A start was refused for another reason: a busy line, if the run carries one, is no longer true. */
  async notBusy(run: Run): Promise<void> {
    if (this.#open.get(run.task)?.what.kind === 'busy') await this.worked(run);
  }

  /** The runs that have been in the same standstill long enough to be said, with the line they carry. */
  stuckRuns(): readonly StuckRun[] {
    const now = this.deps.nowMs();
    return [...this.#open.values()]
      .filter(each => now - each.since >= STUCK_ITEM_AFTER_MS)
      .map(each => ({
        task: each.run.task,
        generation: each.run.generation,
        lead: each.run.lead,
        from: each.from,
        line: standstillLine(each.since, each.what),
        kind: each.what.kind,
        ...(each.what.kind === 'busy' ? { cause: each.what.cause } : {}),
        sinceMs: each.since,
      }));
  }

  /** The tasks whose latest step worked. Not emptied by reading: an item is settled by its own reconcile, and a task leaves when it stands still again. */
  recovered(): readonly string[] {
    return [...this.#moved.keys()];
  }

  private async stuck(run: Run, what: Standstill): Promise<void> {
    try {
      const now = this.deps.nowMs();
      const before = this.#open.get(run.task);
      const from = before?.from ?? this.#moved.get(run.task) ?? (OWN_LINE.test(run.reason ?? '') ? run.startedAt : now);
      const current: Open = { run, what, since: before?.since ?? now, from, wrote: before?.wrote };
      this.#open.set(run.task, current);
      this.#cleared.delete(run.task);
      this.#moved.delete(run.task);
      const key = keyOf(what);
      if (now - current.since < STEP_FAILING_AFTER_MS || current.wrote === key) return;
      const applied = await this.deps.setReason(run, standstillLine(current.since, what), this.requestId(run, now));
      // Written only when the run's reason is now ours: another wait's reason stays, and this line is tried again at the next look.
      if (applied) this.#open.set(run.task, { ...current, wrote: key });
    } catch (problem) {
      this.deps.warn('the line of a run that does not move could not be written', { error: String(problem) });
    }
  }

  /** A step of the run worked: the line goes (once per standstill, and once after a start for a line an earlier daemon left). */
  async worked(run: Run): Promise<void> {
    try {
      const had = this.#open.delete(run.task);
      this.#moved.set(run.task, this.deps.nowMs());
      if (!had && this.#cleared.has(run.task)) return;
      await this.deps.setReason(run, null, this.requestId(run, this.deps.nowMs()));
      this.#cleared.add(run.task);
    } catch (problem) {
      this.deps.warn('the line of a run that does not move could not be cleared', { error: String(problem) });
    }
  }

  private requestId(run: Run, now: number): string {
    this.#seq += 1;
    return `loops.stuck:${run.task}:g${String(run.generation)}:${String(now)}:${String(this.#seq)}`;
  }
}
