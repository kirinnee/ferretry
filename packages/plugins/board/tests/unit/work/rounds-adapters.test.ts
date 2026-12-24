import { expect, test } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import type { RoundsSwitchFile, Task } from '../../../contract/index.ts';
import { parseRoundsEntry } from '../../../daemon/lib/work/rounds-choice.ts';
import { RoundsSwitch } from '../../../daemon/adapters/store/rounds-switch.ts';
import { TaskAskLinks } from '../../../daemon/lib/board/ask-links.ts';
import { roundsAgenda } from '../../support/rounds-agenda.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const NOW = '2026-10-30T10:01:00.000Z' as never;

const task = {
  ...workTask({}, { title: 'A long name of a task that goes on and on and on, far past any line' }),
  id: 'F2',
} as Task;

test('the question is one Asks takes, names the task and the reason, and is asked once', async () => {
  const { asks, items } = roundsAgenda();
  await asks.ask(task, 3, TOPIC, { why: 'the Warden stopped its ferret', about: 'lead', code: 'warden' });
  await asks.ask(task, 3, TOPIC, { why: 'the Warden stopped its ferret', about: 'lead', code: 'warden' });
  expect(items).toHaveLength(1);
  const [first] = items;
  expect(first?.agenda.context).toContain('the Warden stopped its ferret');
  expect(first?.agenda.links.tasks).toEqual(['F2']);
  expect(first?.agenda.rounds[0]?.after).toContain('Its ferret can still start them');
  expect(first?.agenda.rounds[0]?.action).toMatchObject({
    type: 'choice',
    options: [
      { id: 'go-on', label: 'Go on' },
      { id: 'leave', label: 'Leave it' },
    ],
    recommended: 'go-on',
  });
  expect(first?.asked).toMatchObject({ task: 'F2', version: 3, nth: 1, about: 'lead' });
  for (const other of ['spec:F2:v3', 'rounds:F2:v3:n1', 'rounds:F2:v0:n1:lead:warden', 'rounds:F2:v3:n1:other:warden'])
    expect(parseRoundsEntry(other)).toBeUndefined();
});

test('what each kind offers: only a ferret somebody else may start again has a "Go on", and Start stands only where a press can count', async () => {
  let press = false;
  const { asks, items } = roundsAgenda({ press: () => press });
  for (const about of ['lead', 'own', 'start', 'gone'] as const)
    await asks.ask(task, 3, TOPIC, { why: 'w', about, code: 'refused' });
  const options = () =>
    items.map(each => {
      const action = each.agenda.rounds[0]?.action;
      return action?.type === 'choice' ? action.options.map(option => option.id) : action?.type;
    });
  expect(options()).toEqual([['go-on', 'leave'], ['mine', 'leave'], ['go-on', 'leave'], 'got-it']);
  expect(items[1]?.agenda.rounds[0]?.after).toContain('on its own page');
  press = true;
  await asks.ask(task, 4, TOPIC, { why: 'w', about: 'own', code: 'warden' });
  expect(options().at(-1)).toEqual(['start', 'leave']);
});

test('one open question for each version: the same trouble with another amount is no new one, another trouble closes it, and a closed one is never handed back', async () => {
  const { asks, items, open } = roundsAgenda();
  await asks.ask(task, 3, TOPIC, { why: 'you spent $1 of $5', about: 'start', code: 'needs-yes' });
  await asks.ask(task, 3, TOPIC, { why: 'you spent $2 of $5', about: 'start', code: 'needs-yes' });
  expect(items).toHaveLength(1);
  await asks.ask(task, 3, TOPIC, { why: 'another reason', about: 'start', code: 'refused' });
  expect(open().map(each => each.asked.nth)).toEqual([2]);
  // also when Asks holds the answered ones no more: the last pick is on the task
  const other = roundsAgenda();
  const pick = { version: 3, nth: 4, about: 'start', said: 'go-on', at: NOW } as const;
  await other.asks.ask({ ...task, work: { ...task.work, selfStart: { pick } } } as Task, 3, TOPIC, {
    why: 'w',
    about: 'start',
    code: 'refused',
  });
  expect(other.open().map(each => each.asked.nth)).toEqual([5]);
});

const noted = (kind: 'owner' | 'ferret', at: string): Task => {
  const seq = (task.history.at(-1)?.seq ?? 0) + 1;
  const note = { seq, at, actor: { kind, id: 'lanie-1' }, type: 'note', text: 'a note' };
  return { ...task, history: [...task.history, note] } as unknown as Task;
};

test('a question the owner closed without a pick stays closed: only their own act on the task, a new stop or another trouble brings one', async () => {
  for (const state of ['answered', 'archived'] as const) {
    const { asks, items, open, shut } = roundsAgenda();
    const at = '2026-10-30T09:00:00.000Z';
    const stop = { why: 'the Warden stopped its ferret', about: 'lead', code: 'warden', at } as const;
    await asks.ask(task, 3, TOPIC, stop);
    shut(items[0]?.id as string, state, '2026-10-30T10:00:00.000Z');
    // a ferret writes on the task: the board looks again, and nobody is asked again
    for (const minute of ['01', '02', '03'])
      await asks.ask(noted('ferret', `2026-10-30T10:${minute}:00.000Z`), 3, TOPIC, stop);
    // what the owner wrote before they closed it is no answer to it
    await asks.ask(noted('owner', '2026-10-30T09:59:00.000Z'), 3, TOPIC, stop);
    expect(open()).toEqual([]);
    await asks.ask(task, 3, TOPIC, { ...stop, at: '2026-10-30T10:04:00.000Z' });
    expect(open().map(each => each.asked.nth)).toEqual([2]);
    await asks.ask(noted('owner', '2026-10-30T10:05:00.000Z'), 3, TOPIC, stop);
    expect(open().map(each => each.asked.nth)).toEqual([3]);
    await asks.ask(task, 3, TOPIC, { why: 'w', about: 'start', code: 'refused' });
    expect(open().map(each => each.asked.nth)).toEqual([4]);
  }
});

test('one the board itself closed is no answer of the owner: the same trouble is asked again', async () => {
  const { asks, open } = roundsAgenda();
  const first = { why: 'w', about: 'start', code: 'refused' } as const;
  await asks.ask(task, 3, TOPIC, first);
  await asks.ask(task, 3, TOPIC, { ...first, code: 'needs-yes' });
  await asks.ask(task, 3, TOPIC, first);
  expect(open().map(each => [each.asked.nth, each.asked.code])).toEqual([[3, 'refused']]);
});

test('what nobody can read: one item for all the tasks, at most five of them named, and closed under the same time', async () => {
  const { asks, others } = roundsAgenda();
  const tasks = Array.from({ length: 7 }, (_, each) => ({ ...task, id: `F${String(each + 2)}` }) as Task);
  await asks.askUnread(tasks, TOPIC, ['Loops is off'], NOW);
  await asks.askUnread(tasks.slice(0, 2), TOPIC, ['Loops is off'], NOW);
  expect(others).toHaveLength(1);
  expect(others[0]?.agenda.context).toContain('&F2, &F3, &F4, &F5, &F6 and 2 more');
  expect(others[0]?.agenda.context).toContain('Loops is off');
  expect(others[0]?.agenda.links.tasks).toHaveLength(5);
  await asks.closeUnread('2026-10-30T10:00:00.000Z');
  expect(others[0]?.state).toBe('open');
  await asks.closeUnread(NOW);
  expect(others[0]?.state).toBe('archived');
});

test('its questions of every version are its own, a task with a longer number is another one, and those that are over are closed', async () => {
  const { asks, open } = roundsAgenda();
  await asks.ask(task, 1, TOPIC, { why: 'w', about: 'start', code: 'refused' });
  await asks.ask(task, 2, TOPIC, { why: 'w', about: 'start', code: 'refused' });
  await asks.ask({ ...task, id: 'F21' } as Task, 1, TOPIC, { why: 'w', about: 'start', code: 'refused' });
  expect(await asks.open('F2' as never)).toHaveLength(2);
  await asks.closeOver(async each => each.version === 1);
  expect(open().map(each => `${each.asked.task}:${String(each.asked.version)}`)).toEqual(['F2:2']);
});

test('since when: kept from the first look, forgotten when it goes off, taken anew when the file is damaged', async () => {
  let kept: { ok: boolean; value?: RoundsSwitchFile } = { ok: true };
  const warned: string[] = [];
  const state = {
    read: async () => kept,
    write: async (_file: unknown, value: RoundsSwitchFile) => {
      kept = { ok: true, value };
    },
  };
  const file = {} as StateFileDef<string, RoundsSwitchFile>;
  const since = new RoundsSwitch(state as never, file, { warn: message => void warned.push(message) });
  await since.follow(false, NOW);
  expect(kept.value).toBeUndefined();
  await since.follow(true, NOW);
  await since.follow(true, '2026-10-31T10:01:00.000Z' as never);
  expect(await since.since()).toBe(NOW);
  await since.follow(false, NOW);
  expect(await since.since()).toBeUndefined();
  // since when something cannot be read stands beside it, and neither forgets the other
  await since.follow(true, NOW);
  await since.keepUnread({ since: NOW, told: true });
  expect(await since.since()).toBe(NOW);
  expect(await since.unread()).toEqual({ since: NOW, told: true });
  await since.keepUnread(undefined);
  expect(kept.value).toEqual({ format: 1, since: NOW });
  kept = { ok: false };
  expect(await since.since()).toBeUndefined();
  expect(await since.unread()).toBeUndefined();
  expect(warned).toHaveLength(1);
});

const NONE = async () => new Set<string>();

test('open questions on a task: notices are none, and a read that failed is not zero', async () => {
  const ask = (id: string, cardId: string, notice?: true) => ({ ferret: 'lead', id, cardId, notice }) as never;
  const links = new TaskAskLinks(
    {
      mentioned: async () => [ask('A1', 'F2'), ask('A2', 'F2', true), ask('A3', 'F3')],
      linked: async () => [ask('A1', 'F2'), ask('A7', 'F2'), ask('A8', 'F5')],
    },
    { warn: () => undefined },
  );
  // the agenda items that link the task count too, and the same one is counted once
  expect(await links.openOn('F2' as never, NONE)).toBe(2);
  expect(await links.openOn('F5' as never, NONE)).toBe(1);
  expect(await links.openOn('F4' as never, NONE)).toBe(0);
  const broken = new TaskAskLinks(
    { mentioned: async () => Promise.reject(new Error('off')), linked: async () => [] },
    { warn: () => undefined },
  );
  expect(await broken.openOn('F2' as never, NONE)).toBeUndefined();
  let down = true;
  const half = new TaskAskLinks(
    {
      mentioned: async () => [],
      linked: async () => (down ? Promise.reject(new Error('off')) : [ask('A7', 'F2')]),
    },
    { warn: () => undefined },
  );
  expect(await half.openOn('F2' as never, NONE)).toBeUndefined();
  // what failed is read again, and what was read is read again once Asks changed
  down = false;
  expect(await half.openOn('F2' as never, NONE)).toBe(1);
  down = true;
  half.invalidate();
  expect(await half.openOn('F2' as never, NONE)).toBeUndefined();
  // a reader that cannot read agenda items never says there are none
  const old = new TaskAskLinks({ mentioned: async () => [] }, { warn: () => undefined });
  expect(await old.openOn('F2' as never, NONE)).toBeUndefined();
});

test('the board’s own question about the rounds does not count, and a read that Asks changed under is made again', async () => {
  const row = (id: string) => ({ ferret: 'board', id, cardId: 'F2' }) as never;
  let open = [row('A1'), row('A2')];
  const links = new TaskAskLinks({ mentioned: async () => [], linked: async () => open }, { warn: () => undefined });
  expect(await links.openOn('F2' as never, async () => new Set(['A1']))).toBe(1);
  let looks = 0;
  const meanwhile = async (): Promise<ReadonlySet<string>> => {
    looks += 1;
    if (looks === 1) {
      open = [row('A1'), row('A2'), row('A3')];
      links.invalidate();
    }
    return new Set(['A1']);
  };
  expect(await links.openOn('F2' as never, meanwhile)).toBe(2);
  const never = async (): Promise<ReadonlySet<string>> => {
    links.invalidate();
    return new Set();
  };
  expect(await links.openOn('F2' as never, never)).toBeUndefined();
});
