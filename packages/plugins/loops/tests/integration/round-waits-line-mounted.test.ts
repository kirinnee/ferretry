/**
 * ROUND_WAITS, section B, MOUNTED: the start line of the real Ferrets daemon with the real Loops money service as its door
 * (`support/line-mounted.ts`). One test per row: TOLD (the line words, once), WAKES (nothing starts without the fact; with it, soon),
 * and the END where the row has one.
 */
import { expect, test } from 'bun:test';
import { mountedLine } from '../support/line-mounted.ts';

const MONEY = /waiting for the money check of its task/u;

test('line-unknown: the builder\u2019s figure is not read yet', async () => {
  const w = await mountedLine();
  try {
    w.open();
    const builder = await w.startHelper();
    w.read(builder, 1);
    w.hold();
    const helper = await w.startHelper();
    expect(await w.waits(helper)).toBe(true);
    w.unread(builder);
    w.open();
    await w.looksFor(5);
    expect(await w.words(helper)).toMatch(MONEY);
    expect(w.runner.starts).toBe(2);
    w.read(builder, 1);
    await w.looksFor(1);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(3);
  } finally {
    console.log('ROW DONE');
    await Promise.race([w.host.stop(), Bun.sleep(5_000)]);
    console.log('STOPPED');
  }
});
