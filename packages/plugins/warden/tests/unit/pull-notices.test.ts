/** THE WARDEN AND THE PULL REQUESTS NOBODY TOOK: it says the next step by what it knows of the ferret, and asking is its sign of life. */
import { describe, expect, it } from 'bun:test';
import type { PullNoticeDue, PullNoticesWay } from '@ferretry/plugin-board/contract';
import { holdersOf, lookAtPullNotices, pullNoticeRows, pullNoticeStep } from '../../daemon/lib/pull-notices.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';

const due = (over: Partial<PullNoticeDue> = {}): PullNoticeDue => ({
  n: 4,
  ferret: 'f1' as never,
  next: 'again',
  ...over,
});
const view = (status: string, turnState?: string): WardenSessionView =>
  ({ config: { id: 'f1' }, state: { status, turnState }, hasLiveMonitor: true }) as never;

describe('the step the Warden says', () => {
  it.each([
    ['one at rest is woken', due(), view('awaiting_user', 'your-turn'), true, 'again'],
    ['one it does not know is woken', due(), undefined, true, 'again'],
    ['out of quota', due(), view('rate_limited'), true, 'lead'],
    ['signed out', due(), view('login_ended'), true, 'lead'],
    ['before a question', due(), view('awaiting_question', 'needs-input'), true, 'lead'],
    ['ended with a question', due(), view('completed', 'needs-input'), true, 'again'],
    ['its lead is next', due({ next: 'lead' }), view('awaiting_user'), true, 'lead'],
    ['it may write to nobody', due(), view('awaiting_user'), false, 'owner'],
  ] as const)('%s', (_name, notice, of, mayNudge, step) => {
    expect(pullNoticeStep(notice, of, mayNudge)).toBe(step);
  });
});

const rig = (over: { isOn?: boolean; isOffline?: boolean; due?: readonly PullNoticeDue[]; fails?: boolean } = {}) => {
  const did: unknown[] = [];
  const way: PullNoticesWay = {
    due: async () => {
      if (over.fails === true) throw new Error('the board is not there');
      did.push('asked');
      return over.due ?? [due()];
    },
    go: async steps => void did.push(steps),
    left: async () => [],
  };
  const look = async (of: () => PullNoticesWay | undefined = () => way) =>
    await lookAtPullNotices({
      way: of,
      fleet: async () => [view('rate_limited')],
      enabled: async () => over.isOn ?? true,
      mayNudge: async () => true,
      offline: async () => over.isOffline ?? false,
      log: (type, data) => void did.push([type, data]),
    });
  return { did, look };
};

describe('one look', () => {
  it('should ask, say the step and write it down', async () => {
    const { did, look } = rig();
    await look();
    expect(did).toEqual([
      'asked',
      [{ n: 4, next: 'lead' }],
      ['warden.pull_notices_step', { next: 'lead', notices: 1 }],
    ]);
  });

  it('should not ask while the Warden is off, or the Board has no such list', async () => {
    const { did, look } = rig({ isOn: false });
    await look();
    await rig().look(() => undefined);
    expect(did).toEqual([]);
  });

  it('should only ask while the internet is down, or nothing is due', async () => {
    for (const over of [{ isOffline: true }, { due: [] }]) {
      const { did, look } = rig(over);
      await look();
      expect(did).toEqual(['asked']);
    }
  });

  it('should say a failure and go on', async () => {
    const { did, look } = rig({ fails: true });
    await look();
    expect(did).toEqual([['warden.pull_notices_failed', { reason: 'the board is not there' }]]);
  });
});

it('what is left is a row of the item, by its number, on the ferret that holds its task', () => {
  const left = [
    { n: 4, title: 'PR 1 of app waits', name: 'PR 1 of app', line: 'acme/app#1: two checks fail.', since: 's' },
    {
      n: 5,
      title: 'PR 2 of app waits',
      name: 'PR 2 of app',
      line: 'acme/app#2: a check fails.',
      since: 's',
      task: 'F7',
    },
    {
      n: 6,
      title: 'PR 3 of app waits',
      name: 'PR 3 of app',
      line: 'acme/app#3: a check fails.',
      since: 's',
      task: 'F8',
    },
  ] as never;
  const rows = pullNoticeRows(left, new Map([['F7', 'ada']]));
  // a pull request with no task, or whose task names no holder, names no ferret
  expect(rows.map(row => [row.key, row.ferret])).toEqual([
    ['pull-notice:4', undefined],
    ['pull-notice:5', 'ada'],
    ['pull-notice:6', undefined],
  ]);
  expect(rows[0]).toEqual({
    key: 'pull-notice:4',
    title: 'PR 1 of app waits',
    name: 'PR 1 of app',
    line: 'acme/app#1: two checks fail.',
    since: 's',
  });
});

it('the holder of a task is its assignee, else its owner, and a task the Board no longer has has none', async () => {
  const cards = new Map([
    ['F7', { owner: 'ada', assignee: 'cy' }],
    ['F8', { owner: 'bo' }],
  ]);
  const held = await holdersOf(
    [{ task: 'F7' }, { task: 'F8' }, { task: 'F9' }, {}, { task: 'F7' }] as never,
    { card: async (task: string) => cards.get(task) } as never,
  );
  expect([...held]).toEqual([
    ['F7', 'cy'],
    ['F8', 'bo'],
  ]);
});
