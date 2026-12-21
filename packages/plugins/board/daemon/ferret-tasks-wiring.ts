/**
 * What Board does when Ferrets tells it about a ferret's life, kept out of `wiring.ts` (a hot, oversize composition
 * root): a ferret started (`ferret.started`: its task, as today's SessionCards made it) and a ferret said `signal done`
 * (`ferret.done`: the done is recorded on that task). Both never reject: the signal or the start is already recorded.
 */
import type { FerretDonePayload, FerretsApi, FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import type { TaskId } from '../contract/index.ts';
import type { FerretTasks } from './lib/board/ferret-tasks.ts';

const DAEMON_WORKER_LABELS: ReadonlySet<string> = new Set(['ferretry-learning', 'ferretry-guide-builder']);

export interface FerretLife {
  readonly ferretStarted: (started: FerretStartedPayload) => Promise<void>;
  readonly ferretDone: (done: FerretDonePayload) => Promise<void>;
}

export const ferretLife = (
  ferretTasks: Pick<FerretTasks, 'startOn' | 'takeOver' | 'open' | 'signalled'>,
  ferrets: Pick<FerretsApi, 'stop'>,
  log: { readonly info: (message: string) => void; readonly warn: (message: string) => void },
): FerretLife => ({
  ferretStarted: async started => {
    // The board's own start assigned its task already; a daemon worker (a learning miner, a guide builder) is not work
    // on a board. GAP: a warden's lineage is not in the payload, so a warden's helper is not told apart.
    if (started.by === 'board' || (started.label !== undefined && DAEMON_WORKER_LABELS.has(started.label))) return;
    try {
      if (started.card !== undefined) {
        // `--task`: handed over, or the ferret is stopped with the reason (today refused it before the launch; the
        // observe hook runs once the record is written, so the stop comes just after).
        const stop = async (reason: string): Promise<void> => {
          log.warn(`stopping ${started.ferret}: ${reason}`);
          await ferrets.stop(started.ferret, 'now', reason);
        };
        const handed = await ferretTasks.startOn(started.parent, started.card as TaskId);
        if (handed.delegation === undefined)
          return await stop(handed.refusal ?? `task ${started.card} cannot be handed over`);
        await ferretTasks.takeOver(handed.delegation, started.ferret, stop);
        return;
      }
      if (started.brief === undefined) return;
      const opened = await ferretTasks.open({
        ferret: started.ferret,
        name: started.name,
        brief: started.brief,
        parent: started.parent,
        ...(started.by === 'pack' ? { viaPack: true as const } : {}),
      });
      for (const note of opened.notes) log.info(`${started.ferret}: ${note}`);
    } catch (error) {
      log.warn(`the task of ${started.ferret} could not be made: ${String(error)}`);
    }
  },
  // A ferret with no task here is not work on a board: `signalled` answers `null` and moves nothing.
  ferretDone: async done => void (await ferretTasks.signalled(done.ferret, done.message)),
});
