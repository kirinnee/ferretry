/** Builds the rebuild loop over the rows both loops share: the one place that knows who answers which of its ports. */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { seconds } from '@ferretry/std';
import type { RebuildSettings } from '../../../contract/index.ts';
import type { RoundStore } from '../round-store.ts';
import type { LoopsStore } from '../store.ts';
import { BookStore } from './book-store.ts';
import { RebuildEngine } from './engine.ts';
import { loopFerrets } from './ferrets.ts';
import { NowSource } from './now.ts';
import type { LoopChoice, LoopElsewhere, LoopParts, LoopResults, SeatWords, Tries } from './ports.ts';
import { SeatStore } from './seat-store.ts';
import { RebuildStart, passWords } from './start.ts';

/** How often every run is looked at. An answer, a start and an ended ferret make it look at once. */
const REBUILD_TICK_SECONDS = 15;
const REBUILD_JOB = 'loops-rebuild';

export interface RebuildWiring {
  /** What today's runner leaves to this loop. */
  readonly elsewhere: LoopElsewhere;
  readonly start: RebuildStart;
  readonly books: BookStore;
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
  const ferrets = loopFerrets(input.ferrets);
  const shared = { ...parts, rounds, books, seats, ferrets, choice, settings, nowMs, warn };
  const now = new NowSource(shared);
  const engine = new RebuildEngine({ ...shared, tries, words, results, changed: task => now.changed(task) });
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
    books,
    now,
    kick,
  };
}
