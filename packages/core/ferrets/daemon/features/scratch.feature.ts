import type { FerretId } from '@ferretry/kernel/contract';
import {
  ScratchTrashRequestSchema,
  type FerretSummary,
  type FerretsApi,
  type TrashAuthorization,
} from '../../contract/index.ts';
import { StateScratchRegistry } from '../adapters/scratch/state-registry.ts';
import { kernelScratchDisk } from '../adapters/scratch/kernel-disk.ts';
import { scratchInUse } from '../adapters/scratch/scratch-use.ts';
import { SCRATCH_ENDED_KEEP_MS } from '../lib/scratch/policy.ts';
import type { OwnerFact, ScratchRoster } from '../lib/scratch/ports.ts';
import { type Blessed, ScratchTrash } from '../lib/scratch/service.ts';
import { refuse } from '../lib/runtime/mounts/worktrees.ts';
import { harnessFrom } from '../lib/harnesses.ts';
import type { FerretsFeature } from './types.ts';

/** How many archived ferrets one proof reads from disk: the rest are looked at on later passes. */
const ARCHIVED_PER_LOOK = 50;

/**
 * POSITIVE proof that the ferret opened its own conversation: a launch that began a NEW one is recorded, no later launch named
 * another, and nothing says the conversation was adopted. A failed start, a start that only continued a conversation and a
 * record from before launch evidence existed leave no such proof, so their folder is never theirs.
 */
const ownConversation = (summary: FerretSummary): boolean =>
  summary.transcript?.identity !== 'adopted' &&
  summary.earlierConversation !== true &&
  summary.launches?.some(launch => launch.fresh) === true;

const factOf = (summary: FerretSummary, archived: boolean): OwnerFact => ({
  id: summary.id,
  folder: summary.folder,
  state: summary.state,
  endedAtMs: summary.state === 'stopped' ? Date.parse(summary.stateAt) : undefined,
  mode: summary.mode,
  birth: summary.birth,
  machine: summary.machine,
  conversation: summary.harnessConversation,
  // A conversation the request named (a start that continues one) or that a later launch replaced is not proved to be this
  // ferret's own: `earlierConversation` is set when the first launch did not open its conversation.
  adopted: !ownConversation(summary),
  archived,
});

/**
 * Claude Code's scratch folders of finished ferrets (docs/scratch-cleanup.md): Core proves the owner and moves, restores and
 * removes through the kernel's narrow `scratch` root; Warden schedules and holds the setting. A host with no scratch base
 * (not Linux) serves none of it, and every member then says so.
 */
export default {
  id: 'scratch',
  register: ({ kernel, hooks, registry, ready, service, lineageFlush, archivedSummary }) => {
    const root = kernel.roots.root('scratch');
    const base = root.resolve('.');
    if (!base.ok) return undefined;
    let tail: Promise<unknown> = Promise.resolve();
    const exclusive = <T>(act: () => Promise<T>): Promise<T> => {
      const run = tail.then(act, act);
      tail = run.catch(() => undefined);
      return run;
    };
    let archivedAfter: string | undefined;
    const roster = async (owner?: string): Promise<ScratchRoster> => {
      await ready();
      if (!(await service.rosterComplete()) || !(await lineageFlush())) return { complete: false, facts: [] };
      const facts = registry
        .list()
        .filter(row => !registry.lineage.isPurged(row.id))
        .map(row => factOf(row, registry.lineage.isArchived(row.id)));
      const old = registry.lineage
        .archivedRows()
        .filter(
          row =>
            row.state === 'stopped' &&
            Number.isFinite(row.endedAtMs) &&
            kernel.clock.nowMs() - row.endedAtMs! > SCRATCH_ENDED_KEEP_MS,
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const from = archivedAfter === undefined ? 0 : old.findIndex(row => row.id > archivedAfter!);
      const window =
        owner === undefined
          ? [...old.slice(from < 0 ? 0 : from), ...old.slice(0, from < 0 ? 0 : from)].slice(0, ARCHIVED_PER_LOOK)
          : old.filter(row => row.id === owner);
      if (owner === undefined && window.length > 0) archivedAfter = window.at(-1)!.id;
      for (const row of window) {
        const summary = await archivedSummary(row.id);
        // A ferret that cannot be read is simply not in the roster: nothing it owns is ever proved.
        if (summary !== undefined && !facts.some(fact => fact.id === summary.id)) facts.push(factOf(summary, true));
      }
      return { complete: true, facts };
    };
    const trash = new ScratchTrash({
      base: base.value,
      registry: new StateScratchRegistry(kernel.state),
      disk: kernelScratchDisk(root),
      roster,
      live: async () => {
        await ready();
        return registry
          .list()
          .filter(row => row.state !== 'stopped' && row.folder !== undefined && row.machine === undefined)
          .sort((a, b) => a.id.localeCompare(b.id))
          .map(row => ({ id: row.id, conversation: row.harnessConversation }));
      },
      named: async ferret => {
        const record = registry.get(ferret as FerretId);
        const found = record === undefined ? undefined : harnessFrom(hooks, record.harness);
        return await found?.scratchFolder?.(ferret as FerretId);
      },
      inUse: folder => scratchInUse(kernel.hostFacts, folder),
      clock: kernel.clock,
      exclusive,
      kept: (path, reason) => kernel.log.info('scratch.trash_kept', { path, reason }),
    });
    return {
      port: {
        recordScratch: async authorization => await trash.record(authorization).catch(refuse),
        scratchTrashCandidates: async () => await trash.candidates().catch(refuse),
        trashScratch: async (request, authorization) =>
          await trash.trash(ScratchTrashRequestSchema.parse(request), authorization).catch(refuse),
        listTrashedScratch: async () => await trash.list().catch(refuse),
        restoreScratch: async path => await trash.restore(path).catch(refuse),
        purgeScratch: async (authorization: TrashAuthorization, blessed?: Blessed) =>
          await trash.purge(authorization, blessed).catch(refuse),
      },
    };
  },
} satisfies FerretsFeature;

/** Only Warden schedules scratch cleanup. */
export function scratchPortFor(needer: string, port: Partial<FerretsApi>): Partial<FerretsApi> {
  const {
    recordScratch,
    scratchTrashCandidates,
    trashScratch,
    listTrashedScratch,
    restoreScratch,
    purgeScratch,
    ...reads
  } = port;
  void [recordScratch, scratchTrashCandidates, trashScratch, listTrashedScratch, restoreScratch, purgeScratch];
  return needer === 'warden' ? port : reads;
}
