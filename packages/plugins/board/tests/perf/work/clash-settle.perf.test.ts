import { describe, expect, it } from 'bun:test';
import type { BoardProjectId, LaneSet, Task } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { planClashes, settleClashes } from '../../../daemon/lib/board/clash-queue.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT } from '../../unit/board/support.ts';

/**
 * THE CLASH SETTLE BOUND (3492 round 9). The owner's budget: the event loop is never blocked for 200 ms
 * (docs/standards/testing/index.md). One settle scan is `settleClashes` on every claimant of a board (`clash-settler.ts`), and each
 * call asks the one cycle rule for every clash it plans. Fix 8 had that rule rebuild the whole board's graph per ask: 1000 cards with
 * 40 claimants took 2,205 ms against 66 ms before. The rule is now ONE lazy view per `planClashes`, so a scan costs the cards its
 * walks reach. Measured locally at load ~50: 75-150 ms for the scan below (it was 2,205 ms at the round-8 head); the bound is the owner's 200 ms.
 */
const BUDGET_MS = 200;
const laneSets: ReadonlyMap<BoardProjectId, LaneSet> = new Map([[PROJECT as BoardProjectId, lanes()]]);

const board = (open: number, claimants: number): Task[] =>
  Array.from({ length: open }, (_, i) =>
    boardTask({
      id: `F${String(i + 1)}` as Task['id'],
      laneId: 'todo',
      files: i < claimants ? ['shared.ts'] : [],
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
    }),
  );

describe('the clash settle scan stays inside the event-loop budget', () => {
  it('should settle every claimant of 1000 open cards with 40 claimants in under 200 ms', () => {
    const cards = board(1000, 40);
    const index = new BoardIndex(cards, MACHINE);
    const started = performance.now();
    let changed = 0;
    for (const card of cards) {
      if (card.files.length > 0 && settleClashes(card, { index, laneSets, now: NOW }) !== card) changed += 1;
    }
    const took = performance.now() - started;
    console.log(
      `GATE settle scan 1000/40: ${took.toFixed(1)} ms (limit ${String(BUDGET_MS)}), ${String(changed)} queued`,
    );
    expect(changed).toBeGreaterThan(0);
    expect(took).toBeLessThan(BUDGET_MS);
  });

  it('should plan one claimant against 1000 earlier claimants in under 200 ms', () => {
    const cards = board(1001, 1001);
    const subject = cards[1000] as Task;
    const index = new BoardIndex(cards, MACHINE);
    const started = performance.now();
    planClashes(subject, ['shared.ts'], index, laneSets);
    const took = performance.now() - started;
    console.log(`GATE plan 1000 claimants: ${took.toFixed(1)} ms (limit ${String(BUDGET_MS)})`);
    expect(took).toBeLessThan(BUDGET_MS);
  });
});
