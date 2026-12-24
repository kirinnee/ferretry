/**
 * What happens to a task after the owner answers a MONEY stop. The item's own buttons do their part (allow the money, ask the Board for
 * more rounds, park for a new spec, drop), and nobody tells the ferret that holds the task: a money stop raises no held item, so the
 * held item's closing words never run. This is that part, judged from what the Board and the money store hold NOW, never from a press.
 *
 *  - work again and the money released, no newer run: the holder is told to start the rounds again (once the same state has been seen
 *    on two passes, so the app's own start, which follows the allowance within moments, is never told twice);
 *  - parked for a new spec: whoever may write it is told at once; dropped: the holder is told;
 *  - anything else (still stalled, a newer or active run, the money still held): nothing yet.
 *
 * The item stays open until everybody who can be told was. One send id per task, generation and ending.
 */
import type { MoneyStore } from '../rounds/money-store.ts';
import type { RoundBoard } from '../rounds/ports.ts';
import type { RunStore } from '../rounds/run-store.ts';
import { tellAll, type TellDeps } from './tell-all.ts';
import { heldClosedMessages } from './texts.ts';

export function moneyContinuation(
  input: TellDeps & {
    readonly store: Pick<MoneyStore, 'stopSnapshot' | 'run'>;
    readonly runs: Pick<RunStore, 'get'>;
    readonly board: Pick<RoundBoard, 'hold'>;
  },
): (key: string) => Promise<boolean> {
  /** Runs seen at work with their money released, once: the app's own start has had a pass to show itself. */
  const seen = new Set<string>();
  return async key => {
    const stop = await input.store.stopSnapshot(key);
    if (stop === undefined) return true;
    let all = true;
    for (const run of stop.runs) {
      const latest = await input.runs.get(run.task);
      if (latest === undefined || latest.generation !== run.generation || latest.state === 'active') continue;
      const board = await input.board.hold(run.task);
      if (board === undefined) continue;
      const ending = board.stage;
      if (ending !== 'work' && ending !== 'parked' && ending !== 'dropped') continue;
      const mark = `${run.task}:g${String(run.generation)}`;
      if (ending === 'work') {
        const saved = await input.store.run(run.task, run.generation);
        if (board.hold !== undefined || saved === undefined || saved.stopKey !== null) continue;
        if (!seen.has(mark)) {
          seen.add(mark);
          all = false;
          continue;
        }
      }
      for (const message of heldClosedMessages({
        task: run.task,
        stage: ending,
        reason: board.lastReason,
        by: board.lastBy,
        holder: latest.lead,
        ownerFerret: board.owner,
      }))
        if (!(await tellAll(input, [message.to], `loops.money-ended:${mark}:${ending}`, message.text))) all = false;
    }
    return all;
  };
}
