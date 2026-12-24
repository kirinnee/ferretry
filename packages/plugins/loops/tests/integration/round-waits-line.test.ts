import { describe, expect, test } from 'bun:test';
import { ferretId } from '../../../../core/ferrets/contract/testing/index.ts';
import { lineWorld } from '../support/line-world.ts';

const kid = ferretId('kid1');
const probe = async (name: string, enter: (w: Awaited<ReturnType<typeof lineWorld>>) => Promise<void>, end: (w: Awaited<ReturnType<typeof lineWorld>>) => boolean) => {
  const w = await lineWorld();
  await w.member('builder', 1);
  const started = await w.startHelper();
  if (!started.ok) throw new Error(JSON.stringify(started.error));
  w.open();
  await enter(w);
  const t0 = w.clock.now;
  let at: number | undefined;
  for (let n = 0; n < 200 && at === undefined; n += 1) {
    await w.look();
    if (end(w)) at = w.clock.now - t0;
  }
  console.log('PROBE', name, 'ends after ms', at, 'words', w.shown.get('kid1'), 'told', JSON.stringify(w.told), 'stops', (await w.w.store.stops()).length);
};
describe('probe', () => {
  test('unknown', async () => {
    await probe('unknown', async w => void w.unread('builder'), w => !w.line.has(kid));
  });
  test('board', async () => {
    await probe('board', async w => void (w.w.r.fakes.task = undefined), w => !w.line.has(kid));
  });
  test('lead ended', async () => {
    await probe('lead-ended', async w => void (await w.f.service.stop(w.f.id, 'now', 'x')), w => !w.line.has(kid));
  });
});
