import { milliseconds } from '@ferretry/std';
import {
  ArchiveKeeps,
  DeleteWarningFile,
  FerretChanged,
  type FerretId,
  KeptFerretsFile,
} from '../../contract/index.ts';
import { dueFerretsRoutes } from '../lib/runtime/mounts/due-ferrets.ts';
import { sessionArchiveRoutes } from '../lib/runtime/mounts/session-archive.ts';
import { tryParseSessionId } from '../lib/session-id.ts';
import { DeleteWarning } from '../lib/registry/delete-warning.ts';
import { archivedSummaryReader } from '../lib/registry/ferret-disk.ts';
import { ferretRemover } from '../lib/registry/ferret-purge.ts';
import { KeptFerrets } from '../lib/registry/kept-ferrets.ts';
import { purgeUses } from '../lib/registry/purge-uses.ts';
import { ARCHIVE_ANSWER_TIMEOUT_MS, buildArchive, evictArchived } from '../modules/archive.ts';
import { ferretFileRemover, ferretUnfinished } from '../modules/purge.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry, sessionStore, log, storeLoaded, agentPins, lineageStore, lineageFlush } = f;
  // The archive (U6): finished autonomous ferrets leave the live set when the kernel's retention runner (CORE-20) says so
  // and Board and Agenda have both said what keeps a ferret live. Nothing moves, only a write revives, and the list below
  // reads and writes nothing. The same runner deletes an archived one (`remove`): in its own lane, tombstoned first.
  const isFerretSession = (id: string) => tryParseSessionId(id);
  sessionStore.setPurgedCheck(id => registry.lineage.isPurged(String(id) as FerretId));
  const kept = new KeptFerrets({
    read: async () => {
      const read = await kernel.state.read(KeptFerretsFile);
      if (!read.ok) throw new Error('kept-ferrets.json cannot be read');
      return read.value ?? { kept: {}, letGo: {} };
    },
    write: async all => {
      await kernel.state.write(KeptFerretsFile, all);
    },
    now: () => kernel.clock.now(),
    keepable: id => registry.lineage.isArchived(id) && !registry.lineage.isPurged(id),
  });
  const unfinished = ferretUnfinished({
    roots: kernel.roots,
    state: kernel.state,
    receipts: async caller => await kernel.retention.unsettled(caller),
    uses: purgeUses({
      sources: () =>
        hooks.contributions(ArchiveKeeps).flatMap(({ item }) => (item.kind === 'unfinished' ? [item] : [])),
      after: (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
      answerWaitMs: ARCHIVE_ANSWER_TIMEOUT_MS,
    }),
  });
  let warning: DeleteWarning | undefined;
  const archive = buildArchive({
    kept: async () => await kept.held(),
    storage: sessionStore,
    lineage: { index: registry.lineage, store: lineageStore },
    // Archived ferrets leave memory (their lineage row stays) and the change is announced, exactly as the contract says;
    // the archived mark is COMMITTED first (see `evictArchived`).
    archived: evictArchived({
      registry,
      retain: async id => {
        const session = tryParseSessionId(id);
        if (session !== undefined) await sessionStore.retainSession(session);
      },
      announce: (ferret, state) => hooks.observe(FerretChanged, { ferret, state, change: 'archived' }),
      log,
    }),
    remove: ferretRemover({
      lineage: registry.lineage,
      flush: lineageFlush,
      inLane: async (id, work) => {
        const session = isFerretSession(id);
        if (session === undefined) throw new Error(`${id} is not a session id`);
        return await sessionStore.inLane(session, work);
      },
      held: id => registry.get(id) !== undefined,
      inUse: async id => {
        // Read before `kept` below asks it; a list that cannot be read rejects, and nothing is deleted.
        await kept.held();
        return await unfinished(id);
      },
      openItem: async id => {
        for (const { item } of hooks.contributions(ArchiveKeeps))
          if (item.kind === 'agenda' && (await item.hasOpenItem(id))) return true;
        return false;
      },
      kept: id => kept.holds(id),
      removeFiles: ferretFileRemover({
        state: kernel.state,
        roots: kernel.roots,
      }),
      warn: (message, fields) => log.warn(message, fields),
    }),
    warning: due => {
      const summary = archivedSummaryReader(kernel.state, registry);
      const brake = new DeleteWarning({
        read: async () => {
          const read = await kernel.state.read(DeleteWarningFile);
          if (!read.ok) throw new Error('delete-warning.json cannot be read');
          return read.value;
        },
        write: async state => {
          if (state === undefined) await kernel.state.remove(DeleteWarningFile);
          else await kernel.state.write(DeleteWarningFile, state);
        },
        due: async (cutoff, limit) => await due('delete', cutoff, limit),
        kept: async id => await kept.has(id),
        staysUntil: async id => await kept.staysUntil(id),
        describe: async id => await summary(id as FerretId),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        asks: f.needs.asks,
        switchOff: async () => await kernel.retention.neverDelete('ferret'),
        nowMs: () => kernel.clock.nowMs(),
        log,
      });
      warning = brake;
      return async deleteAfter => await brake.mayDelete(deleteAfter);
    },
    nowMs: () => kernel.clock.nowMs(),
    pinned: async () => await agentPins.pinnedAt(),
    keeps: () => hooks.contributions(ArchiveKeeps).map(contribution => contribution.item),
    // Kept by the record whatever the session document says: a ferret still running, and one the record does not say is
    // autonomous (a record with no `mode` is read as interactive, as the signal path reads it).
    isLive: ferret => {
      const record = registry.get(ferret as FerretId);
      return record !== undefined && (record.state !== 'stopped' || record.mode !== 'auto');
    },
    loaded: async () => await storeLoaded,
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
    // A view names its session's folder, and 5.0 names no state folder to any caller: the ferret's own id stands for it.
    directory: id => `sessions/${id}`,
    after: (delayMs, fire) => kernel.clock.after(milliseconds(delayMs), fire),
    log,
  });
  // The archive and the purge are driven by the kernel's retention job: this plugin offers a kind and owns no timer.
  kernel.retention.offer(archive.archivable);
  const archived = sessionArchiveRoutes(archive.subsystem);

  const due = dueFerretsRoutes({
    list: async scope => (await warning?.list(scope)) ?? { ferrets: [], total: 0, kept: 0 },
    begin: async ask => (await warning?.begin(ask)) ?? false,
    never: async () => await warning?.never(),
    everyOne: async scope => (await warning?.everyOne(scope)) ?? [],
    set: async (ferrets, keep) => await kept.set(ferrets, keep),
  });

  return { routes: { ...archived, ...due } };
}

export default { id: 'archive', register } satisfies FerretsFeature;
