/**
 * What Board does when Ferrets tells it about a ferret's life, kept out of `wiring.ts` (a hot, oversize composition
 * root): a ferret started (`ferret.started`: its task, as today's SessionCards made it; the one rule is
 * `ferretStartedTask` in `lib/board/start-hooks.ts`, beside `start.decide`'s admission) and a ferret said `signal done`
 * (`ferret.done`: the done is recorded on that task). Both never reject: the signal or the start is already recorded.
 */
import type { FerretDonePayload, FerretsApi, FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import type { FerretTasks } from './lib/board/ferret-tasks.ts';
import { KeyedSerial } from './lib/projects/serial.ts';
import { ferretStartedTask } from './lib/board/start-hooks.ts';

export interface FerretLife {
  readonly ferretStarted: (started: FerretStartedPayload) => Promise<void>;
  readonly ferretDone: (done: FerretDonePayload) => Promise<void>;
}

export const ferretLife = (
  ferretTasks: Pick<FerretTasks, 'startOn' | 'takeOver' | 'open' | 'signalled'>,
  ferrets: Pick<FerretsApi, 'stop' | 'get'>,
  log: { readonly info: (message: string) => void; readonly warn: (message: string) => void },
  tell?: (ferret: string, message: string, key: string) => Promise<void>,
  /** Deals with the done of a tiny task itself (`tiny-wiring.ts`); `true` when it did. */
  tinyDone?: (ferret: string, message: string | undefined) => Promise<boolean>,
): FerretLife => {
  const serial = new KeyedSerial();
  return {
    ferretStarted: async started =>
      await serial.run(
        started.ferret,
        async () =>
          await ferretStartedTask(
            {
              tasks: ferretTasks,
              ferrets,
              diagnostics: { warn: message => log.warn(message) },
              info: message => log.info(message),
              ...(tell === undefined ? {} : { tell }),
            },
            started,
          ),
      ),
    // A ferret with no task here is not work on a board: `signalled` answers `null` and moves nothing.
    ferretDone: async done =>
      await serial.run(done.ferret, async () => {
        if ((await tinyDone?.(done.ferret, done.message)) !== true)
          await ferretTasks.signalled(done.ferret, done.message);
      }),
  };
};
