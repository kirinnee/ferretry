import { expect, test } from 'bun:test';
import { LoopsPort } from '../../contract/index.ts';
import { world } from '../support/world.ts';

test('the port Board asks, hasRunFor, answers from the money store of the wired daemon: no run there is "no"', async () => {
  const w = await world();
  const loops = w.host.provided(LoopsPort);
  expect(loops.hasRunFor).toBeDefined();
  expect(await loops.hasRunFor?.('F404', 1)).toBe('no');
});
