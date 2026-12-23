/**
 * SCRATCH, not for merge: the PARTS' speed against the base. Run once per tree (FY_SPEED_LABEL); the orchestrator alternates trees.
 * Scenarios, CPU slowed 6x, light, Watercolour, 200 rows with ten Needs-you rows: col1280 (the wide column scrolls), list390 (the
 * phone's list scrolls, 3x), type1280 (60 characters into the message box). Per scenario: Chrome's own processor time of the page
 * and drawing process per frame (SystemInfo.getProcessInfo), rAF gaps p95, long frames over 33.5 ms. A warm-up first.
 */
import { it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const scene = visualScene({ entry: join(here, 'zz-paint-scene.tsx'), shots: 'PARTSSPEED' });
const LABEL = process.env.FY_SPEED_LABEL ?? 'x';
const ROUND = Number(process.env.FY_SPEED_ROUND ?? '1');
const OUT = process.env.FY_SPEED_OUT ?? '';
const RATE = Number(process.env.FY_SPEED_RATE ?? '6');
const REPS = Number(process.env.FY_SPEED_REPS ?? '3');
const r2 = (n: number): number => Math.round(n * 100) / 100;
const p95 = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] ?? Number.NaN;
};

it(`parts speed ${LABEL} r${ROUND}`, async () => {
  const browser = await sharedChromium();
  const bcdp = await (
    browser as unknown as {
      newBrowserCDPSession(): Promise<{
        send(m: string): Promise<{ processInfo: { type: string; cpuTime: number }[] }>;
      }>;
    }
  ).newBrowserCDPSession();
  const cpu = async () => {
    const { processInfo } = await bcdp.send('SystemInfo.getProcessInfo');
    const t = (type: string) => processInfo.filter(p => p.type === type).reduce((a, p) => a + p.cpuTime, 0);
    return t('renderer') + t('GPU');
  };
  const scenarios: {
    name: string;
    width: number;
    dsf: number;
    path: string;
    ready: string;
    kind: 'scroll' | 'type';
  }[] = [
    {
      name: 'col1280',
      width: 1280,
      dsf: 1,
      path: '/d/ws/ferrets?rows=200',
      ready: '[data-sbar-session]',
      kind: 'scroll',
    },
    {
      name: 'list390',
      width: 390,
      dsf: 3,
      path: '/d/ws/ferrets?rows=200',
      ready: '[data-sbar-session]',
      kind: 'scroll',
    },
    {
      name: 'type1280',
      width: 1280,
      dsf: 1,
      path: '/d/ws/ferrets/mika/chat?rows=200',
      ready: '.fy-composer-row',
      kind: 'type',
    },
  ];
  const only = process.env.FY_SPEED_ONLY ?? '';
  for (const sc of scenarios) {
    if (only !== '' && sc.name !== only) continue;
    const ctx = await browser.newContext({
      viewport: { width: sc.width, height: 800 },
      deviceScaleFactor: sc.dsf,
      colorScheme: 'light',
    });
    const page = await ctx.newPage();
    const sep = sc.path.includes('?') ? '&' : '?';
    await page.goto(`${scene.origin()}${sc.path}${sep}style=paint&palette=watercolour&mode=light`);
    await page.waitForSelector(sc.ready, { timeout: 60_000 });
    await settled(page, { within: 60_000 });
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
    if (sc.path.includes('rows='))
      await page.waitForSelector('[data-sbar-needs-you]', { timeout: 20_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const info = await page.evaluate(() => ({
      rows: document.querySelectorAll('[data-sbar-session]').length,
      needs: document.querySelectorAll('[data-sbar-needs-you]').length,
    }));
    if (sc.kind === 'scroll') {
      await page.evaluate(() => {
        const row = document.querySelector('[data-sbar-session]');
        let el: HTMLElement | null = row instanceof HTMLElement ? row.parentElement : null;
        while (el !== null && el !== document.body) {
          const oy = getComputedStyle(el).overflowY;
          if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 4) break;
          el = el.parentElement;
        }
        el?.setAttribute('data-speed-scroller', '1');
      });
    }
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
    const run = (frames: number) =>
      page.evaluate(
        async ({ n, kind }) => {
          const gaps: number[] = [];
          let last = 0;
          const frame = () =>
            new Promise<void>(done =>
              requestAnimationFrame(t => {
                if (last > 0) gaps.push(t - last);
                last = t;
                done();
              }),
            );
          if (kind === 'scroll') {
            const el = document.querySelector('[data-speed-scroller]') as HTMLElement;
            const max = el.scrollHeight - el.clientHeight;
            el.scrollTop = 0;
            let dir = 1;
            for (let i = 0; i < n; i += 1) {
              await frame();
              const next = el.scrollTop + dir * 40;
              if (next >= max) dir = -1;
              if (next <= 0) dir = 1;
              el.scrollTop = Math.max(0, Math.min(max, next));
            }
          }
          return gaps;
        },
        { n: frames, kind: sc.kind },
      );
    for (let rep = 0; rep < REPS + 1; rep += 1) {
      let gaps: number[] = [];
      const before = await cpu();
      let units = 200;
      if (sc.kind === 'scroll') gaps = await run(200);
      else {
        await page
          .locator('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable]')
          .first()
          .focus({ timeout: 10_000 });
        units = 60;
        const rec = page.evaluate(
          () =>
            new Promise<number[]>(done => {
              const g: number[] = [];
              let last = 0;
              const w = window as unknown as { __stop: boolean };
              w.__stop = false;
              const tick = (t: number) => {
                if (last > 0) g.push(t - last);
                last = t;
                if (w.__stop) done(g);
                else requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }),
        );
        await page.keyboard.type('the quick brown fox jumps over the lazy dog, again and again!!!!', { delay: 0 });
        await page.evaluate(() => {
          (window as unknown as { __stop: boolean }).__stop = true;
        });
        gaps = await rec;
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Delete');
      }
      const after = await cpu();
      if (rep === 0) continue; // the warm-up
      const line = {
        label: LABEL,
        round: ROUND,
        scenario: sc.name,
        rep,
        rows: info.rows,
        needs: info.needs,
        cpuPerUnitMs: r2(((after - before) * 1000) / units),
        p95: r2(p95(gaps)),
        long: gaps.filter(g => g > 33.5).length,
        frames: gaps.length,
      };
      console.log(`PSPEED ${JSON.stringify(line)}`);
      if (OUT !== '') appendFileSync(OUT, `${JSON.stringify(line)}\n`);
    }
    await ctx.close();
  }
});
