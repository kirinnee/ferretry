/** Builds the rebuild loop over the rows both loops share: the one place that knows who answers which of its ports. */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { seconds } from '@ferretry/std';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import {
  type Book,
  type Finding,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  type RebuildSettings,
  type RoundRunRow,
  readRebuild,
} from '../../../contract/index.ts';
import type { RoundStore } from '../round-store.ts';
import { ownerWordsBlock } from '../rounds/owner-words.ts';
import type { LoopsStore } from '../store.ts';
import { type AnswerSink, BookStore } from './book-store.ts';
import { checksIn } from './checks.ts';
import { RebuildEngine } from './engine.ts';
import { loopFerrets } from './ferrets.ts';
import { History } from './history.ts';
import { leadFolder } from './lead-folder.ts';
import { NowSource } from './now.ts';
import { type RepairTaker, resultsWiring } from './pass-results-wiring.ts';
import type { LoopChoice, LoopElsewhere, LoopParts } from './ports.ts';
import { missingRuntimes } from './runtimes-here.ts';
import { type SeatOfFerret, SeatStore } from './seat-store.ts';
import { RebuildStart, passWords } from './start.ts';
import { stopWords } from './stop-words.ts';
import { triesAdapter } from './tries-adapter.ts';
import { createSeatWords } from './words.ts';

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
  /** Why a run of this loop is over, in its own words. */
  readonly stopWords: (run: RoundRunRow) => Promise<string | undefined>;
  /** What a ferret in the machine's start line waits for. */
  readonly waitsFor: (ferret: string) => Promise<string | undefined>;
  /** Contributed to the Board (`board.loop-now`). */
  readonly now: NowSource;
  /** Takes "Repair them all" from the Board (`board.result-repair`). */
  readonly repair: RepairTaker;
  /** Something was said or somebody ended: look now. Never throws, never waits. */
  readonly kick: () => void;
  /** Every look under way is over. */
  readonly idle: () => Promise<void>;
}

/** The Board's own answer to "with or without a loop"; a Board that cannot say leaves it open, as today. */
const choiceOf = (board: () => BoardApi | undefined): LoopChoice => ({
  loopOf: async task => {
    const work = board()?.work as { loopOf?(task: string): Promise<'yes' | 'no' | undefined> } | undefined;
    return await work?.loopOf?.(task);
  },
});

export function buildRebuild(input: {
  readonly kernel: KernelPorts;
  readonly db: WorkerDb;
  readonly store: LoopsStore;
  readonly rounds: RoundStore;
  readonly needs: { readonly ferrets: FerretsApi };
  readonly uses: {
    readonly board: { current(): BoardApi | undefined };
    readonly placement: { current(): PlacementApi | undefined };
    readonly runtimes: { current(): RuntimesApi | undefined };
  };
  readonly parts: LoopParts;
}): RebuildWiring {
  const { kernel, parts, rounds, uses } = input;
  const host = {
    spawn: kernel.spawn,
    clock: kernel.clock,
    work: (ferret: FerretId) => kernel.roots.root('work', { ferret }),
    worktrees: () => kernel.roots.root('worktrees'),
    placement: () => uses.placement.current(),
  };
  const settings = (project: string): RebuildSettings =>
    readRebuild(
      kernel.config.file(LOOP_CEILING_CONFIG),
      kernel.config.collection(LOOP_PROJECTS_CONFIG).get(project),
    );
  const choice = choiceOf(() => uses.board.current());
  const tries = triesAdapter(host);
  const nowMs = (): number => kernel.clock.nowMs();
  const warn = (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>): void =>
    kernel.log.warn(`loops: ${what}`, detail);
  const kick = (): void => kernel.jobs.kick(REBUILD_JOB);
  const books = new BookStore(kernel.state);
  const seats = new SeatStore(input.store, input.db);
  const ferrets = loopFerrets(input.needs.ferrets, parts.ferrets, missingRuntimes(() => uses.runtimes.current()));
  const history = new History(rounds, books);
  const shared = { ...parts, rounds, books, seats, ferrets, choice, settings, nowMs, warn };
  const now = new NowSource({ ...shared, whyWaits: task => engine.whyWaits(task) });
  const commands = checksIn(host);
  const { results, repair } = resultsWiring({
    kernel,
    board: () => uses.board.current(),
    parts,
    books,
    seats,
    tries,
    ferrets,
    commands,
    nowMs,
    settings,
    warn,
  });
  const engine: RebuildEngine = new RebuildEngine({
    ...shared,
    commands,
    leadFolder: leadFolder(host),
    tries,
    words: createSeatWords({ ownerWords: async (task, role) => ownerWordsBlock(role, task, await parts.board.words(task)) }),
    results,
    changed: task => now.changed(task),
  });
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
    stopWords: async run => stopWords(run, await books.read(run.task)),
    waitsFor: async ferret => (await ferrets.look(ferret)).waitsFor,
    now,
    repair,
    kick,
    idle: async () => await engine.idle(),
  };
}
