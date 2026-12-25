/** Builds the rebuild loop over the rows both loops share: the one place that knows who answers which of its ports. */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { seconds } from '@ferretry/std';
import type { Book, Finding, RebuildSettings } from '../../../contract/index.ts';
import type { RoundStore } from '../round-store.ts';
import type { LoopsStore } from '../store.ts';
import type { RoundCommands } from '../rounds/ports.ts';
import { type AnswerSink, BookStore } from './book-store.ts';
import { RebuildEngine } from './engine.ts';
import { loopFerrets } from './ferrets.ts';
import { History } from './history.ts';
import { NowSource } from './now.ts';
import type { LeadFolder, LoopChoice, LoopElsewhere, LoopParts, LoopResults, SeatWords, Tries } from './ports.ts';
import { type SeatOfFerret, SeatStore } from './seat-store.ts';
import { RebuildStart, passWords } from './start.ts';

/** How often every run is looked at. An answer, a start and an ended ferret make it look at once. */
const REBUILD_TICK_SECONDS = 15;
const REBUILD_JOB = 'loops-rebuild';

/** Who sits where, what a weighing is about, and the one write of an answer (which makes the engine look at once). */
export interface LoopAnswers {
  seatOf(task: string, ferret: string): Promise<SeatOfFerret | undefined>;
  weighContext(
    task: string,
    seat: Pick<SeatOfFerret, 'generation' | 'round'>,
  ): Promise<{ readonly head: string; readonly findings: readonly Finding[]; readonly unsettled: readonly string[] }>;
  readBook(task: string): Promise<Book>;
  readonly sink: AnswerSink;
  nowMs(): number;
}

export interface RebuildWiring {
  /** What today's runner leaves to this loop. */
  readonly elsewhere: LoopElsewhere;
  readonly start: RebuildStart;
  /** What the dampener's, the checkpointer's and the redesign check's answers are held against. */
  readonly answers: LoopAnswers;
  /** Contributed to the Board (`board.loop-now`). */
  readonly now: NowSource;
  /** Something was said or somebody ended: look now. Never throws, never waits. */
  readonly kick: () => void;
}

export function buildRebuild(input: {
  readonly kernel: KernelPorts;
  readonly db: WorkerDb;
  readonly store: LoopsStore;
  readonly rounds: RoundStore;
  readonly ferrets: FerretsApi;
  readonly parts: LoopParts;
  readonly choice: LoopChoice;
  readonly tries: Tries;
  readonly leadFolder: LeadFolder;
  /** The checks' clean copy, inside the try folder. */
  readonly checks: Pick<RoundCommands, 'open'>;
  readonly words: SeatWords;
  readonly results: LoopResults;
  readonly settings: (project: string) => RebuildSettings;
}): RebuildWiring {
  const { kernel, parts, choice, tries, words, results, settings, rounds } = input;
  const nowMs = (): number => kernel.clock.nowMs();
  const warn = (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>): void =>
    kernel.log.warn(`loops: ${what}`, detail);
  const kick = (): void => kernel.jobs.kick(REBUILD_JOB);
  const books = new BookStore(kernel.state);
  const seats = new SeatStore(input.store, input.db);
  const ferrets = loopFerrets(input.ferrets, parts.ferrets);
  const history = new History(rounds, books);
  const shared = { ...parts, rounds, books, seats, ferrets, choice, settings, nowMs, warn };
  const now = new NowSource(shared);
  const engine = new RebuildEngine({ ...shared, commands: input.checks, leadFolder: input.leadFolder, tries, words, results, changed: task => now.changed(task) });
  kernel.jobs.add({
    id: REBUILD_JOB,
    schedule: { every: seconds(REBUILD_TICK_SECONDS) },
    run: async () => {
      await engine.tick();
    },
  });
  return {
    elsewhere: {
      owns: run => RebuildEngine.owns(run),
      stop: async (run, reason) => await engine.stop(run, reason),
      passWords: passWords({ runs: parts.runs, books, board: parts.board, tries, settings }),
    },
    start: new RebuildStart({ ...shared, kick }),
    answers: {
      seatOf: async (task, ferret) => await seats.seatOf(task, ferret),
      weighContext: async (task, { generation, round }) => {
        const row = await rounds.round(task, round);
        if (row === undefined) throw new Error(`round ${String(round)} of ${task} is not there`);
        const { findings, unsettled } = await history.toWeigh({ task, generation }, row);
        return { head: row.headSha ?? '', findings, unsettled: unsettled.map(need => need.finding.id) };
      },
      readBook: async task => await books.read(task),
      sink: {
        record: async (task, at, answer) => {
          const recorded = await books.record(task, at, answer);
          kick();
          return recorded;
        },
      },
      nowMs,
    },
    now,
    kick,
  };
}
