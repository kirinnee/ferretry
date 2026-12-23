import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { moveWorld, root, seeded, stack, worldOf } from '../../support/pack-stories.ts';
import { TimePackAnalyzer as OldPack } from './old/pack.ts';

const STORIES = Number(process.env.FY_STORIES ?? 300);

test(`pack: the new lane fold and the old one give the same bytes over ${String(STORIES)} random stories`, async () => {
  const random = seeded(1223);
  let looks = 0;
  let long = 0;
  let folds = 0;
  for (let story = 0; story < STORIES; story += 1) {
    const world = worldOf(random, story);
    long += world.long;
    const fresh = stack(TimePackAnalyzer, world.members, world.clock).pack;
    const old = stack(OldPack, world.members, world.clock).pack;
    const digest = createHash('sha256');
    for (let step = 0; step < 9; step += 1) {
      const { mayRead, breakdown } = moveWorld(random, world.members, world.clock);
      const [a, b] = [
        await fresh.analyze(root, mayRead, { breakdown }),
        await old.analyze(root, mayRead, { breakdown }),
      ];
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      digest.update(JSON.stringify(b));
      expect(fresh.whole(a)).toBe(old.whole(b));
      looks += 1;
    }
    folds += fresh.folded;
    if (story < 12) console.log(`GOLDEN ${String(story)} ${digest.digest('hex').slice(0, 20)}`);
  }
  console.log(
    `SAME stories ${String(STORIES)} looks ${String(looks)} long members ${String(long)} lane folds ${String(folds)}`,
  );
}, 3_000_000);
