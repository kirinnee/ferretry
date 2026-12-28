/**
 * What Board does when Ferrets tells it about a ferret's life, kept out of `wiring.ts` (a hot, oversize composition
 * root): a ferret started (`ferret.started`: its task, as today's SessionCards made it; the one rule is
 * `ferretStartedTask` in `lib/board/start-hooks.ts`, beside `start.decide`'s admission) and a ferret said `signal done`
 * (`ferret.done`: the done is recorded on that task). Both never reject: the signal or the start is already recorded.
 * A done the Board could not write, or never heard, is made up here too (`lib/board/missed-done.ts`).
 */
import {
  DONE_WITHOUT_WORDS,
  type FerretDonePayload,
  FerretIdSchema,
  type FerretsApi,
  type FerretStartedPayload,
} from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { TaskRef } from '../contract/index.ts';
import type { FerretTasks } from './lib/board/ferret-tasks.ts';
import { finishOf, isUnavailable, type MissedDonePorts, MissedDones } from './lib/board/missed-done.ts';
import { KeyedSerial } from './lib/projects/serial.ts';
import { ferretStartedTask } from './lib/board/start-hooks.ts';

export interface FerretLife {
  readonly ferretStarted: (started: FerretStartedPayload) => Promise<void>;
  readonly ferretDone: (done: FerretDonePayload) => Promise<void>;
  /** The dones the Board missed: looked for once a start, before anything gives a task away. */
  readonly missed: Pick<MissedDones, 'look' | 'through'>;
}

/** What the look for a missed done reads of the board. */
export type MissedReads = Pick<MissedDonePorts, 'task' | 'readOnly' | 'answered' | 'lastRan'> & {
  readonly focus: {
    focusOf(ferret: string): Promise<TaskRef | null>;
    focusOfAll(): Promise<ReadonlyMap<string, TaskRef | null>>;
  };
};

export const ferretLife = (
  ferretTasks: Pick<FerretTasks, 'startOn' | 'takeOver' | 'open' | 'signalled'>,
  ferrets: Pick<FerretsApi, 'stop' | 'get' | 'list' | 'summary'>,
  kernel: Pick<KernelPorts, 'clock' | 'lifecycle' | 'log'>,
  reads: MissedReads,
  tell?: (ferret: string, message: string, key: string) => Promise<void>,
): FerretLife => {
  const { log } = kernel;
  const serial = new KeyedSerial();
  const ended = async (ferret: string) => {
    const id = FerretIdSchema.safeParse(ferret);
    const found = id.success ? await ferrets.get(id.data) : undefined;
    return found === undefined ? undefined : finishOf(found);
  };
  const missed = new MissedDones({
    finished: async () => (await ferrets.list()).flatMap(ferret => finishOf(ferret) ?? []),
    finishOf: ended,
    words: async ferret => {
      const words = await ferrets.summary(FerretIdSchema.parse(ferret));
      return words === undefined || words === DONE_WITHOUT_WORDS ? undefined : words.trim();
    },
    focused: async () => new Set([...(await reads.focus.focusOfAll())].flatMap(([id, task]) => (task ? [id] : []))),
    focusOf: async ferret => await reads.focus.focusOf(ferret),
    task: reads.task,
    readOnly: reads.readOnly,
    answered: reads.answered,
    signalled: async (ferret, words, how) => await ferretTasks.signalled(ferret, words, how),
    lastRan: reads.lastRan,
    nowMs: () => kernel.clock.nowMs(),
    sleep: async (ms, signal) =>
      await kernel.clock.sleep(
        milliseconds(ms),
        signal === undefined ? kernel.lifecycle.signal : AbortSignal.any([kernel.lifecycle.signal, signal]),
      ),
    line: serial,
    info: message => log.info(message),
    warn: message => log.warn(message),
  });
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
    ferretDone: async done => {
      const heard = await serial.run(done.ferret, async () => await ferretTasks.signalled(done.ferret, done.message));
      if (isUnavailable(heard)) await missed.again(done.ferret, heard.unavailable);
    },
    missed,
  };
};
