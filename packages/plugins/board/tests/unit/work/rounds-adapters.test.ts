import { expect, test } from 'bun:test';
import { AgendaCreateSchema } from '@ferretry/core-asks/contract/v2';
import type { StateFileDef } from '@ferretry/kernel/contract';
import type { RoundsSwitchFile, Task } from '../../../contract/index.ts';
import { isRoundsEntry, RoundsAsks } from '../../../daemon/adapters/rounds-asks.ts';
import { RoundsSwitch } from '../../../daemon/adapters/store/rounds-switch.ts';
import { entryOfKey } from '../../../daemon/adapters/asks.ts';
import { TaskAskLinks } from '../../../daemon/lib/board/ask-links.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const NOW = '2026-10-30T10:01:00.000Z' as never;

test('the question is one Asks takes, names the task and the reason, and has one key for each version', async () => {
  const raised: { input: unknown; meta: { requestId: string; raiseKey: string } }[] = [];
  const closed: unknown[] = [];
  const asks = new RoundsAsks({
    raiseAgenda: async (input: unknown, meta: never) => void raised.push({ input, meta }),
    find: async (query: { key: string }) => ({
      rows: raised.some(each => each.meta.raiseKey === query.key) ? [{ id: 'A9' }] : [],
    }),
    close: async (...all: unknown[]) => void closed.push(all),
  } as never);
  const task = {
    ...workTask({}, { title: 'A long name of a task that goes on and on and on, far past any line' }),
    id: 'F2',
  } as Task;
  await asks.ask(task, 3, TOPIC, 'you stopped its lead');
  await asks.ask(task, 3, TOPIC, 'you stopped its lead');
  const [first] = raised;
  if (first === undefined) throw new Error('nothing was raised');
  const { input, meta } = first;
  const parsed = AgendaCreateSchema.parse(input);
  expect(parsed.agenda.context).toContain('you stopped its lead');
  expect(parsed.agenda.links.tasks).toEqual(['F2']);
  expect(raised[1]?.meta).toEqual(meta);
  expect(isRoundsEntry(entryOfKey(meta.raiseKey))).toBe(true);
  expect(isRoundsEntry('spec:F2:v3')).toBe(false);
  await asks.answered('F2' as never, 2);
  expect(closed).toEqual([]);
  await asks.answered('F2' as never, 3);
  expect(closed).toHaveLength(1);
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
  kept = { ok: false };
  expect(await since.since()).toBeUndefined();
  expect(warned).toHaveLength(1);
});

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
  expect(await links.openOn('F2' as never)).toBe(2);
  expect(await links.openOn('F5' as never)).toBe(1);
  expect(await links.openOn('F4' as never)).toBe(0);
  const broken = new TaskAskLinks(
    { mentioned: async () => Promise.reject(new Error('off')), linked: async () => [] },
    { warn: () => undefined },
  );
  expect(await broken.openOn('F2' as never)).toBeUndefined();
  let down = true;
  const half = new TaskAskLinks(
    {
      mentioned: async () => [],
      linked: async () => (down ? Promise.reject(new Error('off')) : [ask('A7', 'F2')]),
    },
    { warn: () => undefined },
  );
  expect(await half.openOn('F2' as never)).toBeUndefined();
  // what failed is read again, and what was read is read again once Asks changed
  down = false;
  expect(await half.openOn('F2' as never)).toBe(1);
  down = true;
  half.invalidate();
  expect(await half.openOn('F2' as never)).toBeUndefined();
  // a reader that cannot read agenda items never says there are none
  const old = new TaskAskLinks({ mentioned: async () => [] }, { warn: () => undefined });
  expect(await old.openOn('F2' as never)).toBeUndefined();
});
