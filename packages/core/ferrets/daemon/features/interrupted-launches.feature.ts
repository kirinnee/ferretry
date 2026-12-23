import { StorageResumeRepository } from '../adapters/session/resume/storage-resume-repository.ts';
import { buildInterruptedLaunches, INTERRUPTED_LAUNCH_JOB } from '../modules/interrupted-launches.ts';
import { START_QUEUE_JOB } from '../lib/ferrets/start-queue-tick.ts';
import type { FerretId } from '../../contract/index.ts';
import { unsettledSessions } from '../lib/ferrets/session-document.ts';
import type { SessionId } from '../lib/session-id.ts';
import { buildInterruptedMoves } from '../modules/interrupted-moves.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, sessionStore, sessionFiles, log, ready, storeLoaded, appendHistory, runnerOf } = f;
  // The launches a host restart interrupted (today's `InterruptedLaunchReconciler`, run at boot): a record the dead daemon
  // left `created` or `starting`, whose terminal the runner PROVES is not there, is recorded failed with the reason, so it
  // stops counting as a running sub-ferret and reads as what it is. Once the daemon serves, under each ferret's own queue,
  // at most one pass cap of them; a launch this process began since it booted is never touched.
  // Only a session that may be unsettled is read (`unsettledSessions`): a launch in flight is a `starting` record or a document
  // the index says is not ended, so an ended ferret's documents are never read. (The moves pass still reads every config: a crash
  // between a move's restamp and its retarget can leave the intent beside a stopped record.)
  // A ferret waiting in the start line has no launch to interrupt: it is not failed, the line's own pass keeps it.
  const live = (): readonly SessionId[] =>
    [...unsettledSessions(registry, sessionStore.listSessions())].filter(
      id => f.late.startLine?.has(id as unknown as FerretId) !== true,
    );
  const bootedAtMs = kernel.clock.nowMs();
  const pass = buildInterruptedLaunches({
    live,
    repository: new StorageResumeRepository(sessionStore),
    serial: sessionFiles.serial,
    gate: sessionFiles.launchGate,
    record: ferret => registry.get(ferret),
    bootedAtMs,
    gone: async ferret => {
      const runner = runnerOf(ferret);
      return runner?.gone === undefined ? undefined : await runner.gone(ferret);
    },
    history: appendHistory,
    clock: { now: () => kernel.clock.now() },
    log,
    settleRegistry: async ferret => await f.service.settleInterruptedStart(ferret, bootedAtMs),
  });
  // The moves a crash cut in half, settled in the same boot job (one job, no new registration): config.json restamped for a
  // target while the record and the pane are still on the source is put back to the source (`interrupted-moves.ts`).
  const moves = buildInterruptedMoves({
    storage: sessionStore,
    serial: sessionFiles.serial,
    record: ferret => registry.get(ferret),
    bootedAtMs: kernel.clock.nowMs(),
    history: appendHistory,
    log,
  });
  kernel.jobs.add({
    id: INTERRUPTED_LAUNCH_JOB,
    schedule: { onceAfterStart: true },
    // The start line rebuilds itself from its files first, so a waiting ferret is known to it before this pass looks.
    after: [START_QUEUE_JOB],
    run: async () => {
      await ready();
      await storeLoaded.catch(() => undefined);
      await pass.run().catch((error: unknown) =>
        log.warn('the interrupted-launch pass stopped early', {
          error: error instanceof Error ? error.name : 'unknown',
        }),
      );
      await moves.run().catch((error: unknown) =>
        log.warn('the interrupted-move pass stopped early', {
          error: error instanceof Error ? error.name : 'unknown',
        }),
      );
    },
  });

  return undefined;
}

export default { id: 'interrupted-launches', register } satisfies FerretsFeature;
