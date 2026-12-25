import { expect, test } from 'bun:test';
import { rig } from '../support/rounds-rig.ts';

test('a money pass that fails does not stop the runs: the tick goes on and opens the round', async () => {
  const r = await rig();
  r.fakes.money.tick = async () => {
    throw new Error('the money store is busy');
  };
  await r.ticks(1);
  expect((await r.round())?.n).toBe(1);
});

test('a money check that refuses the next generation opens no round for it', async () => {
  const r = await rig();
  r.fakes.money.check = async () => ({
    kind: 'refuse',
    unknownForMs: 0,
    sentence: 'No new ferret may start until spend is known.',
    refusal: { kind: 'unknown' },
  });
  await r.ticks(2);
  expect(await r.round()).toBeUndefined();
  expect((await r.run())?.state).toBe('active');
});
