/**
 * ONE item for a run that has stood still for 45 minutes (a step that throws at every look, a lead nobody can read, a computer with no room):
 * the line on the run reaches nobody who reads only the agenda. It is closed by PROOF only: a step of that run worked again, or the run is
 * over. A list that is merely empty (a daemon that just started has no memory of the standstill) closes nothing.
 */
import { clipAtWord, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { StuckRun } from '../rounds/step-failing.ts';
import { titledItem } from './texts.ts';

const STUCK_PREFIX = 'loops.stuck:';

/** One standstill of one run: the key says WHICH one (when it began), so a second standstill of the same run is a new item. */
const keyOfRun = (run: Pick<StuckRun, 'task' | 'generation'>): string =>
  `${STUCK_PREFIX}${run.task}:g${String(run.generation)}:`;
const keyOf = (run: Pick<StuckRun, 'task' | 'generation' | 'sinceMs'>): string =>
  `${keyOfRun(run)}${String(run.sinceMs)}`;

/** The task named by its own title (which task, to an owner who reads only the agenda); the plain sentence when the Board gave none. */
const titleOf = (run: StuckRun, taskTitle: string | undefined): string =>
  run.kind === 'busy'
    ? run.cause === 'disk'
      ? titledItem(taskTitle, ' waits: the disk is nearly full', 'A task waits: the disk is nearly full')
      : titledItem(taskTitle, ' is waiting for this computer', 'A task is waiting for this computer')
    : titledItem(taskTitle, ' has stopped moving', 'A task has stopped moving');

export function stuckRunItems(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  /** The task's own title, for the item's title (never its id); a read that fails or finds none leaves the plain sentence. */
  readonly titleOf?: (task: string) => Promise<string | undefined>;
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
}): {
  reconcile(found: {
    readonly stuck: readonly StuckRun[];
    /** The tasks whose latest step worked (proof that an item of theirs is over). */
    readonly recovered: readonly string[];
    /** The tasks with an active run now, or `undefined` when that could not be read (nothing is closed on it). */
    readonly active: ReadonlySet<string> | undefined;
  }): Promise<void>;
} {
  return {
    reconcile: async ({ stuck, recovered, active }) => {
      const asks = input.asks();
      if (asks === undefined) return;
      for (const run of stuck) {
        const key = keyOf(run);
        try {
          const known = await asks.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 });
          if (known.rows.length > 0) continue;
          // An item of this run that is still open IS this standstill (a restart gives the same one a new start time).
          const open = await asks.find({ keyPrefix: keyOfRun(run), state: ['open'], limit: 1 });
          if (open.rows.length > 0) continue;
          await asks.raise(
            {
              kind: 'reply',
              title: clipAtWord(
                titleOf(run, await input.titleOf?.(run.task).catch(() => undefined)),
                NOTICE_TITLE_LENGTH,
              ),
              why: clipAtWord(run.line, NOTICE_LINE_LENGTH),
              context: [
                run.line,
                ...(run.cause === 'disk'
                  ? ['Free some space on this computer: the start goes on by itself after that.']
                  : []),
                'The item closes by itself when the rounds move again.',
              ].join('\n'),
              urgency: 2,
              about: { kind: 'task' as const, ref: run.task },
              raisedBy: 'daemon',
            },
            { requestId: `stuck-run:${run.task}:g${String(run.generation)}:${String(run.sinceMs)}`, raiseKey: key },
          );
        } catch (error) {
          input.warn?.('a stuck-run item could not be raised', { task: run.task, error: String(error) });
        }
      }
      try {
        const open = await asks.find({ keyPrefix: STUCK_PREFIX, state: ['open'], limit: 100 });
        for (const item of open.rows) {
          const full = await asks.show(item.id);
          const key = full?.raiseKey;
          if (key === undefined) continue;
          const task = key.slice(STUCK_PREFIX.length).split(':')[0] ?? '';
          const over = recovered.includes(task) || (active !== undefined && !active.has(task));
          if (!over) continue;
          await asks.close(item.id, { reason: 'withdrawn' }, { requestId: `stuck-run-closed:${key}:${item.id}` });
        }
      } catch (error) {
        input.warn?.('a stuck-run item could not be settled', { error: String(error) });
      }
    },
  };
}
