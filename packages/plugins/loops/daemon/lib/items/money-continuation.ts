/**
 * What happens to a task after the owner answers a MONEY stop. The item's own buttons do their part (allow the money, ask the Board for
 * more rounds, park for a new spec, drop), and nobody tells the ferret that holds the task: a money stop raises no held item, so the
 * held item's closing words never run. This is that part, judged from what the Board and the money store hold NOW, never from a press.
 *
 *  - work again and the money released, no newer run: the holder is told to start the rounds again, once the same state was first seen
 *    ten seconds ago or more (the app's own start follows the allowance within moments and is never told twice);
 *  - parked for a new spec, or at `spec` with the owner's own change of mind and no yes yet: whoever may write it is told at once; the
 *    spec VERSION is part of the send id, so a second New spec in one generation is a second message;
 *  - dropped: the holder is told;
 *  - anything else (still stalled, a newer or active run, the money still held): nothing yet.
 *
 * The item stays open until everybody who can be told was. One send id per task, generation and ending.
 */
import type { MoneyStore } from '../rounds/money-store.ts';
import type { RoundBoard } from '../rounds/ports.ts';
import type { RunStore } from '../rounds/run-store.ts';
import { tellAll, type TellDeps } from './tell-all.ts';
import { heldClosedMessages } from './texts.ts';

/** How long a "work again, money allowed" state must have stood before the holder is told: the app's own start is given this time. */
const MONEY_CONTINUATION_SETTLE_MS = 10_000;

export function moneyContinuation(
  input: TellDeps & {
    readonly store: Pick<MoneyStore, 'stopSnapshot' | 'run'>;
    readonly runs: Pick<RunStore, 'get'>;
    readonly board: Pick<RoundBoard, 'hold'>;
    readonly nowMs: () => number;
  },
): (key: string) => Promise<boolean> {
  /** When each run was first seen at work with its money released. */
  const seen = new Map<string, number>();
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
      const spec = board.spec;
      const ownSpec = ending === 'spec' && spec !== undefined && !spec.approved && spec.ownerSupersede;
      if (ending !== 'work' && ending !== 'parked' && ending !== 'dropped' && !ownSpec) continue;
      const mark = `${run.task}:g${String(run.generation)}`;
      if (ending === 'work') {
        const saved = await input.store.run(run.task, run.generation);
        if (board.hold !== undefined || saved === undefined || saved.stopKey !== null) {
          seen.delete(mark);
          continue;
        }
        const first = seen.get(mark);
        if (first === undefined) seen.set(mark, input.nowMs());
        if (first === undefined || input.nowMs() - first < MONEY_CONTINUATION_SETTLE_MS) {
          all = false;
          continue;
        }
      }
      const said = ownSpec || (ending === 'parked' && spec !== undefined) ? `parked:v${String(spec?.version)}` : ending;
      for (const message of heldClosedMessages({
        task: run.task,
        stage: ending,
        reason: ownSpec ? undefined : board.lastReason,
        by: ownSpec ? { kind: 'owner' as const } : board.lastBy,
        holder: latest.lead,
        ownerFerret: board.owner,
        money: true,
      }))
        if (!(await tellAll(input, [message.to], `loops.money-ended:${mark}:${said}`, message.text))) all = false;
    }
    return all;
  };
}
