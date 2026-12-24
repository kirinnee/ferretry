import { expect, test } from 'bun:test';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { moneyWorld } from '../support/money-world.ts';

test('g3: one member whose spend cannot be read is unknown by itself; the others are read, and all are asked side by side', async () => {
  const w = await moneyWorld();
  await w.add('good', 0.4);
  await w.add('bad', 0.4);
  const asked: string[][] = [];
  const usage = {
    sessionSpend: async (ids: readonly string[]) => {
      asked.push([...ids]);
      if (ids.includes('bad')) throw new Error('its file does not answer');
      return await w.usage.sessionSpend(ids);
    },
  };
  const source = moneySource({ usage: () => usage as never, rememberFinal: async () => {} });
  const members = ['good', 'bad'].map(id => ({ id, ...w.run, endedAt: null, live: true }));
  const sessions = await source.read(members as never);
  expect(asked).toEqual([['good'], ['bad']]);
  const good = sessions.find(each => each.id === 'good');
  const bad = sessions.find(each => each.id === 'bad');
  expect(good?.unknown).toBeUndefined();
  expect(good?.usdMicros).toBe(400_000);
  expect(bad?.unknown).toBe('Usage could not be reached.');
});
