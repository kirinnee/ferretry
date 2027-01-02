import { describe, it } from 'bun:test';
import should from 'should';
import type { FetchPort } from '@ferretry/kernel/contract';
import type { BoardApi, PullNoticesWay, TaskView } from '@ferretry/plugin-board/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { taskView } from '../unit/board-fixtures.ts';

/**
 * The way up through the real subsystem: a task whose ferret has ended and that the board calls stale is a row of that ferret's quiet
 * "Stuck work" item, but not before the first hour after the Warden's first look, and the item closes when the task moves.
 */

const stale = (id: string): TaskView =>
  taskView(
    { owner: 'nora', assignee: 'nora', id: id as never },
    { activity: 'stale', lastTouchedAt: '2026-12-22T08:00:00.000Z' as never },
  );

/** A board that answers the open-cards query in two pages (so the walk across pages is read), and nothing else. */
const board = (stuck: () => readonly TaskView[], pullNotices?: PullNoticesWay): BoardApi =>
  new Proxy({} as BoardApi, {
    get: (_target, property) => {
      if (property === 'then') return undefined;
      if (property === 'pullNotices') return pullNotices;
      if (property === 'cardsPage')
        return async (query: { readonly cursor?: string }) =>
          query.cursor === undefined
            ? { cards: stuck().slice(0, 1), nextCursor: stuck().length > 1 ? 'next' : null }
            : { cards: stuck().slice(1), nextCursor: null };
      if (property === 'orphanedCards') return async () => ({ cards: [] });
      if (property === 'cardWaits') return async () => [];
      return async () => undefined;
    },
  });

const online: FetchPort = { request: async () => new Response('', { status: 401 }) };

const world = (stuck: () => readonly TaskView[], withBoard = true, pullNotices?: PullNoticesWay) => {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-22T08:00:00.000Z' });
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  ferrets.add({ id: ferretId('nora'), name: 'Nora', mode: 'auto', state: 'stopped' });
  const { asks } = wardenAsks();
  const subsystem = createWardenSubsystem({
    // The network answers (a 401 is "reachable"): a computer that reaches nobody is offline, and nothing is told then.
    kernel: { ...fake.kernel, fetch: online } as typeof fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation: fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never }),
    asks,
    usage: () => undefined,
    board: () => (withBoard ? board(stuck, pullNotices) : undefined),
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([], {}),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const pass = async (minutes: number): Promise<readonly string[]> => {
    for (let half = 0; half < minutes * 2; half += 1) {
      await fake.clock.advance(30_000);
      for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
    }
    return (await daemonNotices(asks)).map(notice => notice.title);
  };
  const said = (): readonly string[] => fake.logged.filter(line => line.includes('stuck') || line.includes('unread'));
  return { subsystem, pass, said, asks };
};

describe('a pull request nobody took, through the real subsystem', () => {
  it('should ask the Board each minute, say the step, and list what is left for the owner until it is over', async () => {
    let left: Awaited<ReturnType<PullNoticesWay['left']>> = [];
    const steps: unknown[] = [];
    let asked = 0;
    const { subsystem, pass } = world(() => [], true, {
      due: async () => {
        asked += 1;
        return asked === 2 ? [{ n: 7, ferret: ferretId('nora'), next: 'lead' }] : [];
      },
      go: async taken => void steps.push(...taken),
      left: async () => left,
    });
    const disarm = subsystem.arm();
    try {
      await pass(4);
      should(asked).be.within(3, 5);
      should(steps).deepEqual([{ n: 7, next: 'lead' }]);
      left = [
        {
          n: 7,
          title: 'PR 12 of app waits: :nora does not answer',
          name: 'PR 12 of app',
          line: 'acme/app#12: two checks fail.',
          since: '2026-12-22T08:00:00.000Z',
        },
      ];
      should(await pass(6)).containEql('PR 12 of app waits: :nora does not answer');
      left = [];
      should(await pass(6)).not.containEql('PR 12 of app waits: :nora does not answer');
    } finally {
      disarm();
    }
  });
});

/** The item names what is stuck and with whom, alone or as the oldest of several. */
const ONE = /^“.+” waits: .+ has ended$/u;
const TWO = /^“.+” and 1 more are stuck$/u;
const has = (titles: readonly string[], title: RegExp): boolean => titles.some(each => title.test(each));

describe('the way up for stuck work, through the real subsystem', () => {
  it('should say nothing in the first hour, raise one quiet item on its ferret after it, and close it when the tasks move', async () => {
    // Arrange
    let tasks: readonly TaskView[] = [stale('F1'), stale('F2')];
    const { subsystem, pass, said, asks } = world(() => tasks);
    const disarm = subsystem.arm();
    try {
      // Act + Assert
      should(has(await pass(30), TWO)).be.false();
      should(has([...(await pass(40)), ...said()], TWO)).be.true();
      // the item stands on the ferret the tasks are about, and the machine has none of its own
      const open = await findAll(asks, { in: 'machine', state: ['open'] });
      should(open.filter(ask => ask.about.kind === 'ferret' && ask.about.ref === 'nora')).have.length(1);
      should(open.filter(ask => ask.about.kind === 'machine')).be.empty();
      tasks = [];
      should(has(await pass(11), TWO)).be.false();
    } finally {
      disarm();
    }
  });

  it('should keep the item while a task is only woken by a message, and close it when the card itself moves', async () => {
    // Arrange
    let tasks: readonly TaskView[] = [stale('F1')];
    let woken: TaskView | undefined;
    const { subsystem, pass, said } = world(() => [...tasks, ...(woken === undefined ? [] : [woken])]);
    const disarm = subsystem.arm();
    try {
      // Act + Assert: stuck, and listed after the first hour
      should(has([...(await pass(70)), ...said()], ONE)).be.true();
      // the board no longer calls it stale (its ferret woke for a message), the card has not moved: the row stays
      tasks = [];
      woken = taskView({ owner: 'nora', assignee: 'nora', id: 'F1' as never }, { activity: 'active' });
      should(has(await pass(11), ONE)).be.true();
      // the card moves (it is gone from the board): the row leaves and the item closes
      woken = undefined;
      should(has(await pass(11), ONE)).be.false();
    } finally {
      disarm();
    }
  });

  it('should look at nothing when the board is off', async () => {
    // Arrange
    const { subsystem, pass } = world(() => [], false);
    const disarm = subsystem.arm();
    try {
      // Act + Assert
      should((await pass(80)).filter(title => title.includes('stuck'))).be.empty();
    } finally {
      disarm();
    }
  });
});
