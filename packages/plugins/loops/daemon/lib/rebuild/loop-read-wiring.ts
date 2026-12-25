/**
 * Who answers the loop read: the run and round rows, the task's book, Ferrets for the model, the start line for what a ferret waits
 * for and Usage for tokens, money and context. Usage is a plugin that may be off: its absence leaves those facts "not known".
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { UsageApi } from '@ferretry/plugin-usage/contract';
import {
  EMPTY_BOOK,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  readRebuild,
  REBUILD_BOOKS,
} from '../../../contract/index.ts';
import type { RoundStore } from '../round-store.ts';
import type { RunStore } from '../rounds/run-store.ts';
import { LoopReadService } from './loop-read-service.ts';

/** What the daemon's composition root already holds: this builder takes the objects whole so the root adds one line. */
export interface LoopReadParts {
  readonly kernel: Pick<KernelPorts, 'state' | 'config'>;
  readonly runner: { readonly runs: Pick<RunStore, 'get'> };
  readonly records: { readonly rounds: Pick<RoundStore, 'roundsOf' | 'roles'> };
  readonly needs: { readonly ferrets: Pick<FerretsApi, 'get'> };
  readonly uses: { readonly usage: { current(): Pick<UsageApi, 'sessionSpend'> | undefined } };
  /** The engine's `LoopFerrets.look`: what a ferret in the start line waits for. Absent: nothing is said to wait. */
  readonly waitsFor?: (ferret: string) => Promise<string | undefined>;
}

export const buildLoopRead = (parts: LoopReadParts): LoopReadService => {
  const { kernel } = parts;
  return new LoopReadService({
    runs: parts.runner.runs,
    rounds: parts.records.rounds,
    book: async task => {
      const read = await kernel.state.read(REBUILD_BOOKS, task);
      // A damaged book is not "nothing was decided": the read then shows no decisions rather than invent them, and the engine says why.
      return read.ok ? (read.value ?? EMPTY_BOOK) : EMPTY_BOOK;
    },
    ferrets: { get: async ferret => await parts.needs.ferrets.get(ferret as FerretId) },
    waiting: async ferret => await parts.waitsFor?.(ferret),
    spend: async ferrets => {
      const usage = parts.uses.usage.current();
      return usage === undefined ? new Map() : await usage.sessionSpend(ferrets);
    },
    roundLimit: run =>
      readRebuild(
        kernel.config.file(LOOP_CEILING_CONFIG),
        kernel.config.collection(LOOP_PROJECTS_CONFIG).get(run.project),
      ).rounds,
  });
};
