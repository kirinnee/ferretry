import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { moveWorld, root, seeded, stack, worldOf } from '../../support/pack-stories.ts';

/**
 * The first twelve of the random stories (see support/pack-stories.ts: running, stopped and very long ferrets looked at nine times
 * while bytes, states, reach and the clock move), as sha-256 of every answer in order. They were made by the pack as it was before
 * a running lane was kept (two folds of all its spans on every look), so a lane that is replayed must give those very bytes.
 */
const GOLDEN = [
  'a104395d0a914c046f06',
  '7e1ea73420aab31d9833',
  'b2266adef6346705473b',
  '4356e00b6ab9cfe8b4a2',
  'f05651d4615806a6acbc',
  '4836fcc6f6391f44ad41',
  '39819e4c00c370a01ba9',
  '620b9de87dd71ab8800f',
  '86756ac337d92a9870d9',
  '1605e95d83e8620f27ec',
  '7d5da3a060bbc3714b21',
  '50360f8dc27f3941c01e',
];

test('twelve seeded stories give the answers the pack gave before a running lane was kept', async () => {
  const random = seeded(1223);
  const got: string[] = [];
  for (let story = 0; story < GOLDEN.length; story += 1) {
    const world = worldOf(random, story);
    const { pack } = stack(TimePackAnalyzer, world.members, world.clock);
    const digest = createHash('sha256');
    for (let step = 0; step < 9; step += 1) {
      const { mayRead, breakdown } = moveWorld(random, world.members, world.clock);
      digest.update(JSON.stringify(await pack.analyze(root, mayRead, { breakdown })));
    }
    got.push(digest.digest('hex').slice(0, 20));
  }
  expect(got).toEqual(GOLDEN);
});
