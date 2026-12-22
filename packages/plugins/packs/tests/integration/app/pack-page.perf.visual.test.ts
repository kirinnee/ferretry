/**
 * HOW FAST the Pack page opens and takes a fresh read, with 150 ferrets and the processor slowed four times (Chrome's own
 * throttle). It writes its numbers on one line, `PACK-PERF <what> <ms>`, and asserts only a generous ceiling: the numbers go in the
 * pull request, measured before and after on the same server.
 */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/pack-page-scene.tsx', from: import.meta.dir, shots: 'PACKPERF' });
type Commit = { readonly at: number; readonly ms: number };
type Scened = { __commits: Commit[]; __bump: (id: string) => void };

const commitsOf = (page: Page): Promise<Commit[]> => page.evaluate(() => [...(window as unknown as Scened).__commits]);
const sum = (list: readonly Commit[]): number => Math.round(list.reduce((n, c) => n + c.ms, 0));

async function measure(page: Page, goto: (path: string) => Promise<unknown>): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const started = Date.now();
  await goto('/?big=150');
  await page.waitForSelector('[data-pack-graph], .fy-pk-overview');
  await page.waitForFunction(
    () => document.querySelectorAll('.fy-pg-card, .fy-pk-node, [data-pack-row]').length > 0,
    undefined,
    { timeout: 60_000 },
  );
  const opened = Date.now() - started;
  await page.waitForTimeout(500);
  const first = await commitsOf(page);
  console.log(`PACK-PERF open-wall-ms ${opened}`);
  console.log(`PACK-PERF open-render-ms ${sum(first)} commits ${first.length}`);
  // Open every branch (the page draws at most 150 cards), then one fresh read that changes ONE ferret.
  const openAll = page.locator('[data-pack-open-all]');
  const before = (await commitsOf(page)).length;
  if ((await openAll.count()) > 0) await openAll.click();
  await page.waitForTimeout(800);
  console.log(`PACK-PERF open-all-render-ms ${sum((await commitsOf(page)).slice(before))}`);
  const cards = await page.evaluate(
    () => document.querySelectorAll('.fy-pg-card, .fy-pg-mini, .fy-pk-node, [data-pack-row]').length,
  );
  console.log(`PACK-PERF cards-drawn ${cards}`);
  await page.evaluate(() => (window as unknown as Scened).__bump('f-tomi0'));
  const mark = (await commitsOf(page)).length;
  // The panel re-reads every ten seconds: wait for the commit that carries the change.
  await page.waitForFunction((count: number) => (window as unknown as Scened).__commits.length > count, mark, {
    timeout: 25_000,
  });
  await page.waitForTimeout(500);
  const read = (await commitsOf(page)).slice(mark);
  console.log(`PACK-PERF fresh-read-render-ms ${sum(read)} commits ${read.length}`);
  return opened;
}

describe('the Pack page with 150 ferrets, processor slowed 4×', () => {
  it(
    'opens, opens every branch, and takes one fresh read of one changed ferret',
    () =>
      scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
        let opened = 0;
        try {
          opened = await measure(page, run.goto);
        } catch (error) {
          console.log(`PACK-PERF error ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`);
          throw error;
        }
        expect(opened).toBeLessThan(30_000);
        expect(run.errors).toEqual([]);
      }),
    90_000,
  );
});
