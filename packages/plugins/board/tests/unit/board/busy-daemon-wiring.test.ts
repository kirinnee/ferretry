import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { Task } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { as, boot, makeTask, TEST_IDENTITY } from '../../integration/daemon/harness.ts';
import { boardTask, PROJECT } from './support.ts';

/**
 * The busy-daemon fix, held at the PRODUCTION wiring (`assemble`, the way the daemon builds it): the board's gate list
 * is ONE sweep for the whole board and the sweep stops with the daemon. The seam counted is Asks, the port every
 * ledger read goes through, so a board of N tasks reading its ledgers once per task is a number, not a feeling.
 */

const TASKS = 3000;

/**
 * Runs a job on the test host's driven clock. A pass gives the event loop a turn between asks (`clock.sleep(0)`, bs-M), and
 * a driven clock only moves when it is wound: it is wound here until the job settles.
 */
const driven = async (host: { readonly clock: { advance(by: number): Promise<void> } }, job: Promise<unknown>) => {
  let settled = false;
  const result = job.finally(() => {
    settled = true;
  });
  // The cards answer from a real worker thread: give the loop a real turn (not just microtasks) so its replies land.
  while (!settled) {
    await host.clock.advance(0);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return await result;
};
const FERRETS = 20;

/**
 * The board's view of Asks, counting every call made through it by method (the stub store does the work). `onCall` runs
 * on each call with its method and its running count, before the call is made.
 */
const counting = (
  onCall: (method: string, count: number) => void = () => undefined,
): { readonly through: (view: AsksApiV2) => AsksApiV2; readonly calls: Map<string, number> } => {
  const calls = new Map<string, number>();
  const through = (target: AsksApiV2): AsksApiV2 =>
    new Proxy(target, {
      get: (self, key) => {
        const value = Reflect.get(self, key, self) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const count = (calls.get(String(key)) ?? 0) + 1;
          calls.set(String(key), count);
          onCall(String(key), count);
          return (value as (...all: unknown[]) => unknown).apply(self, args);
        };
      },
    });
  return { through, calls };
};

/**
 * Generated tasks in Todo over `ferrets` ferrets, written into Board's own state before the daemon first reads it. The
 * first `gated` of them sit in the default board's try-it gate lane instead, with what that gate needs to ask the owner.
 */
const seed = async (
  store: Awaited<ReturnType<typeof boot>>['store'],
  ferrets: number,
  gated = 0,
): Promise<readonly Task[]> => {
  const tasks = Array.from({ length: TASKS }, (_, i) => {
    const base = {
      id: `F${i + 1}`,
      machineId: TEST_IDENTITY.daemonId,
      projectId: (i < gated ? 'unfiled' : PROJECT) as Task['projectId'],
      owner: `ferret-${i % ferrets}`,
      assignee: `ferret-${(i + 1) % ferrets}`,
    };
    return i >= gated
      ? boardTask(base)
      : boardTask({
          ...base,
          laneId: 'to-test',
          summary: `Gate card ${String(i + 1)}`,
          howToTest: '1. Open the Inbox\n2. Answer the card',
          history: [
            { seq: 1, at: boardTask().createdAt, actor: boardTask().createdBy, type: 'created', laneId: 'to-test' },
          ],
        });
  });
  for (const each of tasks) await store.write(each.id, async () => ({ task: each, result: null }));
  return tasks;
};

describe('the board gate list through the real wiring (G1)', () => {
  it('should read every ledger once for 3000 cards, not once per card', async () => {
    // Arrange: the daemon's own Board half over a counting Asks, with 3000 tasks on disk, 5 of them at a gate
    const { through, calls } = counting();
    const world = await boot({ through });
    const tasks = await seed(world.store, FERRETS, 5);
    const job = world.jobs.get('board-gates');
    if (job === undefined) throw new Error('Board registers no board-gates job');
    should(tasks).have.length(TASKS);

    // Act: the gate reconcile, whose task list is `gateBoard.cards()`
    await driven(world.host, job.run(new AbortController().signal));

    // Assert: a constant number of whole-board reads (three of the open asks: the pass's own `openAll`, and the two a
    // derivation and the stray sweep make; the answered ones come from the answers feed, not a scan), then each of the 5
    // raises looks only at its OWN gate key (one indexed Find). A per-card derivation reads 3000 times that.
    should(calls.get('find')).equal(3 + 5);
    // And the tasks at a gate came out of that one list with their content: each asks the owner about its own task
    const raised = world.openAsks();
    should(raised.map(each => each.raiseKey).sort()).eql(
      [1, 2, 3, 4, 5].map(n => `board.gate:F${String(n)}:to-test:1`).sort(),
    );
    should(raised.map(each => each.title).sort()).eql(
      [1, 2, 3, 4, 5].map(n => `Try it: Gate card ${String(n)}`).sort(),
    );
  }, 120_000);
});

describe('the board sweep reads the board afresh on every pass (G3)', () => {
  it('should raise the ask of a card that reached its gate between two passes, without the write hook having asked', async () => {
    // Arrange: a task in Todo and a first pass over it. Asks refuses a raise while `refusing`, so the write that moves
    // the task to its gate (which tells the gates, and is swallowed when they cannot ask) leaves it at the gate unasked.
    let refusing = false;
    const through = (target: AsksApiV2): AsksApiV2 =>
      new Proxy(target, {
        get: (self, key) => {
          const value = Reflect.get(self, key, self) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) =>
            key === 'raise' && refusing
              ? Promise.reject(new Error('Asks is down'))
              : (value as (...all: unknown[]) => unknown).apply(self, args);
        },
      });
    const world = await boot({ through });
    const job = world.jobs.get('board-sweep');
    if (job === undefined) throw new Error('Board registers no board-sweep job');
    const made = await makeTask(world.host, { howToTest: 'Open the badge and look at its colour.' });
    const move = async (to: string) =>
      await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
        body: { action: 'move', to, reason: 'for the test' },
        headers: as('owner'),
      });
    await driven(world.host, job.run(new AbortController().signal));
    should(world.openAsks()).have.length(0);

    // Act: the task moves to the gate while Asks refuses, then pass two runs with Asks back
    refusing = true;
    should((await move('doing')).status).equal(200);
    should((await move('to-test')).status).equal(200);
    await world.host.settle();
    refusing = false;
    should(world.openAsks()).have.length(0);
    await driven(world.host, job.run(new AbortController().signal));

    // Assert: pass two read the task where it is now, so its ask is raised (a task list kept from pass one would
    // judge it by Todo and raise nothing)
    const open = world.openAsks();
    should(open).have.length(1);
    should(open[0]?.raiseKey?.startsWith(`board.gate:${made.id}:to-test:`)).be.true();
  }, 120_000);
});

/** Asks that stops the sweep the moment its first ledger is read, the way the daemon's stop does mid-pass. */
const stoppedAtFirstRead = () => {
  const stop = new AbortController();
  const { through, calls } = counting(method => {
    if (method === 'find') stop.abort();
  });
  return { stop, through, calls };
};

describe('the board sweep stops with the daemon (G2)', () => {
  it('should make the one card-ask read and no more once stopped at that read', async () => {
    // Arrange: 3000 tasks over 100 ferrets; the stop comes with the first (and only) Asks read
    const { stop, through, calls } = stoppedAtFirstRead();
    const world = await boot({ through });
    await seed(world.store, 100);
    const job = world.jobs.get('board-sweep');
    if (job === undefined) throw new Error('Board registers no board-sweep job');

    // Act: the job as the kernel runs it, with the stop signal
    const outcome = await job.run(stop.signal).then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert: the sweep ended with the stop's own reason, at the one Asks read; nothing was read after it
    should(outcome).equal(stop.signal.reason);
    // the one whole-board read of the open asks, and the one of the answered ones the same pass makes before it looks at the stop
    should(calls.get('find')).equal(2);
  }, 120_000);

  it('should plan, nudge and remember nothing once the stop came before the plan', async () => {
    // Arrange: the stop lands in the only Asks read; the sweep must end the tick before it plans or writes its memory
    const { stop, through } = stoppedAtFirstRead();
    const world = await boot({ through });
    await seed(world.store, 10);
    const job = world.jobs.get('board-sweep');
    const memory = manifest.data.state.find(file => file.name === 'sweep');
    if (job === undefined || memory === undefined) throw new Error('Board registers no board-sweep job or sweep file');

    // Act
    const outcome = await job.run(stop.signal).then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should(outcome).equal(stop.signal.reason);
    should(world.host.state('board').raw(memory)).be.undefined();
  }, 120_000);
});
