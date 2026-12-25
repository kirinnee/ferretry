/**
 * THE RESULT OF A PASS AND "REPAIR THEM ALL", wired in one place so `wiring.ts` needs one line: `results` for the engine, `repair`
 * for the Board's hook `board.result-repair`, and the one small job that finishes repairs whose ferret has ended. The Board's call
 * (`work.loopResult`) may not exist on the Board that is running: then a pass hands nothing in, quietly, and nothing else breaks.
 */
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { seconds } from '@ferretry/std';
import type { RebuildSettings, RoundRunRow } from '../../../contract/index.ts';
import type { RoundCommands } from '../rounds/ports.ts';
import type { BookStore } from './book-store.ts';
import { planOf } from './plan.ts';
import type { LoopFerrets, LoopParts, LoopResults, Tries } from './ports.ts';
import { type Pressed, RepairAll } from './repair.ts';
import type { SeatStore } from './seat-store.ts';
import { type ResultFacts, type ResultRecordOut, RebuildResults, passSentence, roundsOf } from './results.ts';

/** How often a repair whose ferret has ended is looked for. A repair is minutes of work, so this is not hurried. */
const REPAIR_LOOK_SECONDS = 30;
const REPAIR_JOB = 'loops-repair-results';

/** What the Board's hook `board.result-repair` takes; the same shape as the Board declares, so it is contributed as it is. */
export interface RepairTaker {
  repair(task: string, at: number): Promise<Pressed>;
}

export interface ResultsWiring {
  readonly results: LoopResults;
  readonly repair: RepairTaker;
  /** Whether this ferret is at work on a repair. */
  readonly repairs: (ferret: string) => Promise<boolean>;
}

/** The Board's own hand-in, if this Board has one. A Board that is off or has no such call: nothing is handed, nothing is thrown. */
type HandIn = (task: string, record: ResultRecordOut) => Promise<{ readonly ok: boolean; readonly error?: unknown }>;

export function resultsWiring(input: {
  readonly kernel: Pick<KernelPorts, 'jobs'>;
  readonly board: () => BoardApi | undefined;
  readonly parts: Pick<LoopParts, 'runs' | 'board' | 'limits'>;
  readonly books: Pick<BookStore, 'read' | 'beginRepair' | 'changeRepair'>;
  /** Its `finishedSince` finds the repairs under way after a start (as the engine finds finished runs: a task whose newer run still goes on is among them); its `tellAfter` is the lead's line. */
  readonly seats: Pick<SeatStore, 'finishedSince' | 'tellAfter'>;
  readonly tries: Pick<Tries, 'open' | 'land' | 'close'>;
  readonly ferrets: Pick<LoopFerrets, 'start' | 'look' | 'stopAll' | 'leadStanding'>;
  /** The engine's own clean-copy runner (`checksIn`): the repair's checks run exactly as the loop's did. */
  readonly commands: RoundCommands;
  readonly nowMs: () => number;
  readonly settings: (project: string) => RebuildSettings;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}): ResultsWiring {
  const { parts, books, warn } = input;
  const facts = async (run: RoundRunRow): Promise<ResultFacts> => {
    const task = await parts.board.facts(run.task);
    const plan = task === undefined ? undefined : planOf(task, input.settings(task.project));
    const read = plan?.ok === true ? plan.value : undefined;
    return {
      title: read?.title ?? task?.title ?? run.task,
      words: passSentence(roundsOf(await books.read(run.task), run.generation), read?.onGitHub.length ?? 0),
      checks: read?.checks.map(check => check.command) ?? [],
    };
  };
  /** The plan's checks as they stand now: `undefined` when it cannot be read. */
  const checks = async (run: RoundRunRow) => {
    const task = await parts.board.facts(run.task);
    const plan = task === undefined ? undefined : planOf(task, input.settings(task.project));
    return plan?.ok === true ? plan.value.checks : undefined;
  };
  /**
   * A pass with no Board to take it stays quiet (the engine's pass() asks nothing of it). A REPAIR is not done until its result was
   * taken, so for it a Board that is missing or refuses THROWS and the next look tells it again.
   */
  const boardFor = (strict: boolean) => ({
    loopResult: async (task: string, record: ResultRecordOut): Promise<void> => {
      const handIn = (input.board()?.work as { loopResult?: HandIn } | undefined)?.loopResult;
      if (handIn === undefined) {
        if (strict) throw new Error('the Board cannot take a result yet');
        return;
      }
      const answered = await handIn(task, record);
      if (answered.ok) return;
      warn('the Board did not take the result of a pass', { task, why: String(answered.error) });
      if (strict) throw new Error(`the Board did not take the result: ${String(answered.error)}`);
    },
  });
  const board = boardFor(false);
  const repairs = new RepairAll({
    run: async task => await parts.runs.get(task),
    books,
    facts,
    checks,
    minutes: run => input.settings(run.project).minutes.builder,
    tries: input.tries,
    ferrets: input.ferrets,
    commands: input.commands,
    board: boardFor(true),
    kick: () => input.kernel.jobs.kick(REPAIR_JOB),
    shut: async run => {
      const gate = await parts.limits.gate(run.project);
      return gate.open ? undefined : gate.reason;
    },
    tellLead: async (run, kind, text) => await input.seats.tellAfter(run, kind, text, input.nowMs()),
    // Runs that ended or were followed by a newer run, and runs that still go on: one whose build passed may wait for its branch and already show its item.
    endedTasks: async () => [
      ...new Set([
        ...(await input.seats.finishedSince(0)).map(each => each.task),
        ...(await parts.runs.active()).map(each => each.task),
      ]),
    ],
    nowMs: input.nowMs,
    warn,
  });
  input.kernel.jobs.add({
    id: REPAIR_JOB,
    schedule: { every: seconds(REPAIR_LOOK_SECONDS) },
    run: async () => {
      await repairs.settle();
    },
  });
  return {
    results: new RebuildResults({ book: async task => await books.read(task), facts, board }),
    // A press that throws was not written down, so nothing here goes on with it: the Board must hear that and hand it to somebody.
    repair: { repair: async (task, at) => await repairs.press(task, at) },
    repairs: async ferret => await repairs.holds(ferret),
  };
}
