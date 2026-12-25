/**
 * THE RESULT OF A PASS AND "REPAIR THEM ALL", wired in one place so `wiring.ts` needs one line: `results` for the engine, `repair`
 * for the Board's hook `board.result-repair`, and the one small job that finishes repairs whose ferret has ended. The Board's call
 * (`work.loopResult`) may not exist on the Board that is running: then a pass hands nothing in, quietly, and nothing else breaks.
 */
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { seconds } from '@ferretry/std';
import type { RebuildSettings, RoundRunRow } from '../../../contract/index.ts';
import type { BookStore } from './book-store.ts';
import { planOf } from './plan.ts';
import type { LoopFerrets, LoopParts, LoopResults, Tries } from './ports.ts';
import { type Pressed, RepairAll } from './repair.ts';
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
}

/** The Board's own hand-in, if this Board has one. A Board that is off or has no such call: nothing is handed, nothing is thrown. */
type HandIn = (task: string, record: ResultRecordOut) => Promise<{ readonly ok: boolean; readonly error?: unknown }>;

export function resultsWiring(input: {
  readonly kernel: Pick<KernelPorts, 'jobs'>;
  readonly board: () => BoardApi | undefined;
  readonly parts: Pick<LoopParts, 'runs' | 'board'>;
  readonly books: Pick<BookStore, 'read'>;
  readonly tries: Pick<Tries, 'open' | 'land' | 'close'>;
  readonly ferrets: Pick<LoopFerrets, 'start' | 'look'>;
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
  const board = {
    loopResult: async (task: string, record: ResultRecordOut): Promise<void> => {
      const handIn = (input.board()?.work as { loopResult?: HandIn } | undefined)?.loopResult;
      if (handIn === undefined) return;
      const answered = await handIn(task, record);
      if (!answered.ok) warn('the Board did not take the result of a pass', { task, why: String(answered.error) });
    },
  };
  const repairs = new RepairAll({
    run: async task => await parts.runs.get(task),
    book: async task => await books.read(task),
    facts,
    tries: input.tries,
    ferrets: input.ferrets,
    board,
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
    repair: {
      repair: async (task, at) =>
        await repairs.press(task, at).catch(
          (error: unknown): Pressed => ({ kind: 'refused', why: `it could not be started: ${String(error)}` }),
        ),
    },
  };
}
