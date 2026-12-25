/**
 * The end: the only code here that signals anything. Two phases, so the answer comes in about two seconds however many rows:
 *
 * PHASE 1, row by row, for each listed process (the number AND start a card or a pass named):
 *  1. a table of every process is read and the whole never-list judged AGAIN for each row: before EVERY signal, never once per
 *     card. One table may serve the rows of one call while it is younger than 250 ms (reading 3,000 processes once per row of
 *     fifty would not finish); step 3 below is what keeps that safe;
 *  2. the process must still be what was listed (same start, program file, group, and the same answer to "whose", asked of the
 *     registry again for THIS row: Ferrets' read can wait, and a read that fails leaves the row `unproved`);
 *  3. that ONE number is read once more as the very last thing before the signal (a table of thousands takes time, so what it
 *     said of this row is already old) and must still be the same start, program and group. Nothing is awaited between that read
 *     and the signal: whose it is was asked of the registry BEFORE it;
 *  4. one TERM, or for a row that means a whole ferret Ferrets' CONDITIONAL stop: "only if it is still in the launch the card
 *     saw", decided inside the ferret's own queue, with the number and start still being there as the confirm. A stop that waits
 *     behind a restart can therefore never end the NEW launch.
 *
 * PHASE 2, ONE common look of up to two seconds over every row that was signalled: only a process seen gone is `ended`; what is
 * still there is `left` with the reason `still-running`. THERE IS NO KILL, here or anywhere after.
 *
 * A read that FAILS (no free file handles, a busy computer) is never taken for "gone": before a signal the row is left `unproved`
 * and nothing is signalled (a table with a hole is no table); while looking it is not `ended` but `unproved`.
 *
 * It stops accidents, not intent: a plain `kill` still works, and between the last read and the signal a number can in theory be
 * used again (no pidfd is used here). Every seam is injected: a test signals nothing real.
 */
import { END_LOOK_MS, type EndLeftReason, type EndMeans, type EndWhose } from '../../../contract/index.ts';
import { neverSet, neverVerdictOf, type NeverContext } from './never.ts';
import {
  type ProcFacts,
  type ProcSource,
  type ProcTable,
  programOf,
  readProcFacts,
  readProcTable,
} from './proc-facts.ts';
import { whoseOf, type WhoseContext } from './whose.ts';

/** What a card showed and a yes covered: the process as it was. */
export interface ListedProcess {
  readonly id: string;
  readonly pid: number;
  readonly start: string;
  /** The program as {@link programOf} read it when listed. */
  readonly program: string | undefined;
  /** For a row that means a whole ferret: the launch (runner handle) the card saw. Without it that row is left. */
  readonly launch?: string | undefined;
  readonly cgroup: string | undefined;
  readonly whose: EndWhose;
  readonly means: EndMeans;
  readonly ferret?: string | undefined;
}

/** The moment the first stop of a request began, for the one bound they share. */
interface StopBudget {
  startedAt: number | undefined;
}

export type RowOutcome =
  | { readonly id: string; readonly result: 'ended' | 'gone' | 'changed' }
  | { readonly id: string; readonly result: 'left'; readonly why: EndLeftReason };

export interface EnderDeps {
  readonly source: ProcSource;
  readonly neverContext: () => NeverContext | Promise<NeverContext>;
  /** Asked again for EACH row; a failed read throws and the row is `unproved`. */
  readonly whoseContext: () => WhoseContext | Promise<WhoseContext>;
  /** The ferret that asked: its own group is never "outside". */
  readonly caller: string;
  /** One TERM to one number. May throw (the number is gone, or not ours). */
  readonly terminate: (pid: number) => void;
  /**
   * Ferrets' conditional stop (`stop(…, only: { launch, confirm })`): stops that ferret only if it is still in `launch` and
   * `confirm` answers true, decided in the ferret's own queue. True when it was done; false when it was declined or moved.
   */
  readonly stopFerret: (
    ferret: string,
    only: { readonly launch: string; readonly confirm: () => Promise<boolean>; readonly byPass: boolean },
  ) => Promise<boolean>;
  /**
   * Asked SYNCHRONOUSLY right after the last read of a number and right before its signal (nothing awaited between): false leaves this
   * row and every row after it `not-covered`. A pass uses it so that a pass taken back, replaced or past its moment stops the ending.
   */
  readonly permit?: () => boolean;
  /**
   * How long, in all, the whole request waits for the stops of whole ferrets (`ferrets.stop` can queue and take long): after it a stop
   * is still asked but not waited for, and the look says what is still there. Unset: waited for without a bound (a test's).
   */
  readonly stopBudgetMs?: number;
  /** The clock for the table's age; default `performance.now` (it never goes back). */
  readonly nowMs?: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly lookMs?: number;
  readonly pollMs?: number;
}

const POLL_MS = 50;
/** One table serves the rows of one call while it is younger than this. */
const TABLE_MAX_AGE_MS = 250;

const left = (row: ListedProcess, why: EndLeftReason): RowOutcome => ({ id: row.id, result: 'left', why });

/** The same incarnation, program and group as listed: what can be checked from the process alone. */
function sameIdentity(facts: ProcFacts, row: ListedProcess): boolean {
  return facts.start === row.start && programOf(facts.exe) === row.program && facts.cgroup === row.cgroup;
}

/** Whether a fresh read is still the process the card listed, including whose it is (asked of the registry now). */
async function sameAsListed(
  facts: ProcFacts,
  row: ListedProcess,
  deps: EnderDeps,
  table: ProcTable,
  context: WhoseContext,
): Promise<boolean | 'unplaced'> {
  if (!sameIdentity(facts, row)) return false;
  const now = await whoseOf(facts, deps.caller, context, table);
  if (now.kind === 'unplaced') return 'unplaced';
  return now.kind === 'process' && now.whose === row.whose && now.means === row.means && now.ferret === row.ferret;
}

/** Reads the table, or reuses the one read less than 250 ms ago in this call. A failed read throws. */
function tableReader(deps: EnderDeps): () => Promise<ProcTable> {
  // A clock that never goes back, so a table's age is never negative however the wall clock is set.
  const now = deps.nowMs ?? (() => performance.now());
  let held: { readonly table: ProcTable; readonly at: number } | undefined;
  return async () => {
    // A clock set back gives a negative age: that table is stale, not young.
    const age = held === undefined ? Number.POSITIVE_INFINITY : now() - held.at;
    if (held !== undefined && age >= 0 && age < TABLE_MAX_AGE_MS) return held.table;
    const table = await readProcTable(deps.source);
    held = { table, at: now() };
    return table;
  };
}

/** Ends each listed process: judged and signalled one by one, then looked at together. Never throws: what could not be done is a row. */
export async function endListed(listed: readonly ListedProcess[], deps: EnderDeps): Promise<readonly RowOutcome[]> {
  const outcomes = new Map<string, RowOutcome>();
  const signalled: ListedProcess[] = [];
  const table = tableReader(deps);
  const budget: StopBudget = { startedAt: undefined };
  for (const row of listed) {
    const outcome = await signalOne(row, deps, table, budget).catch((): RowOutcome | 'signalled' =>
      left(row, 'unproved'),
    );
    if (outcome === 'signalled') signalled.push(row);
    else outcomes.set(row.id, outcome);
  }
  for (const [id, outcome] of await lookTogether(signalled, deps)) outcomes.set(id, outcome);
  return listed.map(row => outcomes.get(row.id) ?? left(row, 'unproved'));
}

/** Phase 1 for one row: everything up to and including the signal. `signalled` means the look is still to come. */
async function signalOne(
  row: ListedProcess,
  deps: EnderDeps,
  readTable: () => Promise<ProcTable>,
  budget: StopBudget,
): Promise<RowOutcome | 'signalled'> {
  const table = await readTable();
  const context = await deps.neverContext();
  const verdict = neverVerdictOf(row, table, neverSet(table, context), context);
  if (verdict.kind === 'never') return left(row, 'never-list');
  if (verdict.kind === 'reread') {
    // Not in the table, or in it with another start: read the number once more. Gone is gone; another start is another process.
    const again = await readProcFacts(deps.source, row.pid);
    if (again === undefined) return { id: row.id, result: 'gone' };
    if (again.start !== row.start) return { id: row.id, result: 'changed' };
    // The same process, yet the table did not hold it (it was read while it moved): nothing can be proved, so it is left.
    return left(row, 'changed');
  }
  const facts = table.get(row.pid);
  if (facts === undefined) return { id: row.id, result: 'gone' };
  const whoseNow = await deps.whoseContext();
  const same = await sameAsListed(facts, row, deps, table, whoseNow);
  // In a running ferret's slice with nothing to place it: never signalled, and said so.
  if (same === 'unplaced') return left(row, 'unproved');
  if (!same) return { id: row.id, result: 'changed' };

  // The very last read of exactly this number, and NOTHING awaited between it and the signal: the registry was asked above, so a slow
  // answer from it can never leave the number to change hands after this read.
  const last = await readProcFacts(deps.source, row.pid);
  if (last === undefined) return { id: row.id, result: 'gone' };
  if (!sameIdentity(last, row)) return { id: row.id, result: 'changed' };
  if (deps.permit !== undefined && !deps.permit()) return left(row, 'not-covered');

  if (row.means === 'ends-ferret') {
    // Without the ferret and the launch the card saw there is nothing to stop conditionally, and it never falls through to a signal.
    if (row.ferret === undefined || row.launch === undefined) return left(row, 'not-covered');
    // A stop that was refused or moved did not ask the process to end: it is not "still running after being asked".
    // The stop waits in the ferret's own queue and acts LATER: what it decides then is asked again, the number and, under a pass, the pass.
    const confirm = async (): Promise<boolean> => {
      const again = await readProcFacts(deps.source, row.pid);
      return again !== undefined && sameIdentity(again, row) && (deps.permit?.() ?? true);
    };
    // Under a pass the person did not answer THIS request: the reason the stop is recorded with says so.
    const stop = deps
      .stopFerret(row.ferret, { launch: row.launch, confirm, byPass: deps.permit !== undefined })
      .catch(() => false);
    // ONE common bound for all the stops of a request (like the common look), not one per row: a ferret's polite stop can take long.
    if (deps.stopBudgetMs === undefined) return (await stop) ? 'signalled' : left(row, 'not-covered');
    budget.startedAt ??= performance.now();
    const started = budget.startedAt;
    const remaining = Math.max(0, deps.stopBudgetMs - (performance.now() - started));
    const answer = await Promise.race([stop, deps.sleep(remaining).then(() => 'late' as const)]);
    // Late is not refused: the stop was asked and stands in the queue; the look that follows says what is still there.
    return answer === false ? left(row, 'not-covered') : 'signalled';
  }
  try {
    deps.terminate(row.pid);
  } catch {
    // The number may have left a moment ago: look, and say gone if so; else it is not ours to end.
    const check = await readProcFacts(deps.source, row.pid);
    if (check === undefined || check.start !== row.start) return { id: row.id, result: 'gone' };
    return left(row, 'not-covered');
  }
  return 'signalled';
}

/**
 * Phase 2: ONE look, up to two seconds in all, over every signalled row. A row whose number is gone (or has another start)
 * is `ended`; a read that fails is `unproved`; what is still there at the end is `still-running`.
 */
async function lookTogether(
  signalled: readonly ListedProcess[],
  deps: EnderDeps,
): Promise<ReadonlyMap<string, RowOutcome>> {
  const done = new Map<string, RowOutcome>();
  const poll = deps.pollMs ?? POLL_MS;
  const rounds = Math.max(1, Math.ceil((deps.lookMs ?? END_LOOK_MS) / poll));
  let waiting = [...signalled];
  for (let round = 0; waiting.length > 0 && round <= rounds; round += 1) {
    const still: ListedProcess[] = [];
    for (const row of waiting) {
      try {
        const facts = await readProcFacts(deps.source, row.pid);
        if (facts === undefined || facts.start !== row.start) done.set(row.id, { id: row.id, result: 'ended' });
        else still.push(row);
      } catch {
        done.set(row.id, left(row, 'unproved'));
      }
    }
    waiting = still;
    if (waiting.length > 0 && round < rounds) await deps.sleep(poll);
  }
  for (const row of waiting) done.set(row.id, left(row, 'still-running'));
  return done;
}
