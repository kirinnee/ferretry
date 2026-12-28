import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/val-plan-scene.tsx', from: import.meta.dir, shots: 'VAL' });
const T = process.env.VAL_TAG ?? 'after';
for (const [width, mode] of [[390, 'light'], [1280, 'dark'], [390, 'dark'], [1280, 'light']] as const) {
  it(`copy ${width} ${mode}`, async () => {
    await scene.open({ width, scheme: mode }, async (page, run) => {
      await run.goto(`/?mode=${mode}&copy=1`);
      await page.waitForSelector('[data-plan-pages]');
      await settled(page);
      await page.evaluate(() => document.querySelector('[data-plan-pages]')?.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(200);
      console.log('COPY', width, await page.evaluate(() => document.querySelector('[data-plan-pages]')?.textContent + ' yes-off=' + String((document.querySelector('[data-answer="approve"]') as HTMLButtonElement | null)?.disabled) + ' wide=' + document.documentElement.scrollWidth));
      await run.shot(page, `${T}-c1-pages-${width}-${mode}`);
      expect(run.errors).toEqual([]);
    });
  }, 120000);
  it(`first ${width} ${mode}`, async () => {
    await scene.open({ width, scheme: mode }, async (page, run) => {
      await run.goto(`/?mode=${mode}&silent=1`);
      await page.click('[data-item-tab="cost"]');
      await page.waitForSelector('[data-plan-first]');
      await page.evaluate(() => document.querySelector('[data-plan-first]')?.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(200);
      await run.shot(page, `${T}-c2-first-${width}-${mode}`);
      expect(run.errors).toEqual([]);
    });
  }, 120000);
  it(`gate ${width} ${mode}`, async () => {
    await scene.open({ width, scheme: mode }, async (page, run) => {
      await run.goto(`/?mode=${mode}&gate=1`);
      await page.waitForSelector('[data-spec-gate] a');
      await settled(page);
      await run.shot(page, `${T}-c3-gate-${width}-${mode}`);
      expect(run.errors).toEqual([]);
    });
  }, 120000);
}
