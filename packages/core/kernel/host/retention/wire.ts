import { milliseconds } from '@ferretry/std';
import type { ConfigFilesWriter } from '../../contract/index.ts';
import { RetentionConfigFile } from '../../contract/retention-config.ts';
import type { JobRunner } from '../jobs.ts';
import type { RetentionRunnerDeps } from './runner.ts';
import { RETENTION_JOB, RETENTION_TICK_MS, RetentionRunner } from './runner.ts';

/** `deleteAfter: off` for one kind: the one key, so every other rule and every comment of the file stays. It keeps more, so it is never held. */
export const switchDeletingOff =
  (writer: Pick<ConfigFilesWriter, 'write'> | undefined) =>
  async (kind: string): Promise<void> => {
    const outcome = await writer?.write(
      { plugin: 'kernel', def: RetentionConfigFile },
      { patch: { kinds: { [kind]: { deleteAfter: 'off' } } }, within: ['kinds'], deep: true },
    );
    if (outcome?.kind !== 'written')
      throw new Error(
        'config/retention.yaml could not be changed, so nothing was switched off. Look at Settings › Files.',
      );
  };

/**
 * The retention runner (CORE-20) and its one housekeeping job, wired at boot (kept out of `host.ts`, a declared-oversize file):
 * every minute it asks each offered kind what is due, never a walk. Returns the runner so the purge routes share it.
 */
export function wireRetention(jobs: JobRunner, deps: Omit<RetentionRunnerDeps, 'deletedBySetting'>): RetentionRunner {
  const runner = new RetentionRunner({
    ...deps,
    deletedBySetting: report =>
      deps.log.info('retention deleted by the setting', {
        kind: report.kind,
        deleted: report.deleted,
        skipped: report.skipped.length,
      }),
  });
  jobs.portFor('kernel').add({
    id: RETENTION_JOB,
    schedule: { every: milliseconds(RETENTION_TICK_MS) },
    lane: 'worker',
    run: async signal => await runner.tick(signal),
  });
  return runner;
}
