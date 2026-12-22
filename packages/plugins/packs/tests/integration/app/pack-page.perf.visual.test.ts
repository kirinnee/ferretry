/**
 * HOW FAST the Pack page opens and takes a fresh read, with 150 ferrets and the processor slowed four times (Chrome's own
 * throttle). It writes its numbers on one line, `PACK-PERF <what> <ms>`, and asserts only a generous ceiling: the numbers go in the
 * pull request, measured before and after on the same server.
 */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pack-page-scene.tsx', from: import.meta.dir, shots: 'PACKPERF' });
type Commit = { readonly at: number; readonly ms: number };

describe('the Pack page with 150 ferrets, processor slowed 4×', () => {
  it(
    'opens, opens every branch, and takes one fresh read of one changed ferret',
    () =>
      scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        const started = Date.now();
        await run.goto('/?big=150');
        await page.waitForSelector('[data-pack-graph]');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-pack-open], [data-pack-sheet], .fy-pk-node').length > 0,
        );
        const opened = Date.now() - started;
        const commits = async (): Promise<Commit[]> =>
          page.evaluate(() => [...(window as unknown as { __commits: Commit[] }).__commits]);
        await page.waitForTimeout(500);
        const first = await commits();
        console.log(`PACK-PERF open-wall-ms ${opened}`);
        console.log(
          `PACK-PERF open-render-ms ${Math.round(first.reduce((n, c) => n + c.ms, 0))} commits ${first.length}`,
        );
        // Open every branch (the page draws at most 150 cards), then one fresh read that changes ONE ferret.
        const openAll = page.locator('[data-pack-open-all]');
        const before = (await commits()).length;
        if ((await openAll.count()) > 0) await openAll.click();
        await page.waitForTimeout(800);
        const afterOpen = await commits();
        console.log(
          `PACK-PERF open-all-render-ms ${Math.round(afterOpen.slice(before).reduce((n, c) => n + c.ms, 0))}`,
        );
        const cards = await page.evaluate(
          () => document.querySelectorAll('.fy-pg-card, .fy-pg-mini, .fy-pk-node, [data-pack-row]').length,
        );
        console.log(`PACK-PERF cards-drawn ${cards}`);
        await page.evaluate(() => (window as unknown as { __bump: (id: string) => void }).__bump('f-tomi0'));
        const mark = (await commits()).length;
        // The panel re-reads every ten seconds: wait for the commit that carries the change.
        await page.waitForFunction(
          (count: number) => (window as unknown as { __commits: Commit[] }).__commits.length > count + 1,
          mark,
          { timeout: 20_000 },
        );
        await page.waitForTimeout(500);
        const read = (await commits()).slice(mark);
        console.log(
          `PACK-PERF fresh-read-render-ms ${Math.round(read.reduce((n, c) => n + c.ms, 0))} commits ${read.length}`,
        );
        expect(opened).toBeLessThan(30_000);
        expect(run.errors).toEqual([]);
      }),
    90_000,
  );
});
