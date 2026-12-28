import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/val-plan-scene.tsx', from: import.meta.dir, shots: 'VAL' });
const T = process.env.VAL_TAG ?? 'after';
for (const width of [390, 1280]) for (const mode of ['light', 'dark'] as const)
  it(`plan ${width} ${mode}`, async () => {
    await scene.open({ width, scheme: mode }, async (page, run) => {
      await run.goto(`/?mode=${mode}${T === 'before' ? '&old=1' : ''}`);
      await page.waitForSelector('[data-ask-page] [data-answer]');
      await page.waitForTimeout(1500);
      await settled(page);
      await run.shot(page, `${T}-p1-top-${width}-${mode}`);
      const facts = () => page.evaluate(() => ({ wide: document.documentElement.scrollWidth, view: document.querySelector('[data-item-work]') !== null, yes: (document.querySelector('[data-answer="approve"]') as HTMLButtonElement | null)?.disabled, newer: document.querySelector('[data-plan-newer]')?.textContent, tabs: [...document.querySelectorAll('[data-item-tab]')].map(t => t.textContent), text: (document.querySelector('[data-ask-page]')?.textContent ?? '').includes('The ivy at the back wall is cut down to the ground') }));
      console.log('FACT', width, mode, JSON.stringify(await facts()));
      await page.evaluate(() => document.querySelector('[data-item-looked-up], [data-item-work]')?.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(200);
      await run.shot(page, `${T}-p2-plan-${width}-${mode}`);
      await page.evaluate(() => (window as never as { rewrite: () => void }).rewrite());
      await page.waitForTimeout(3500);
      await page.evaluate(() => document.querySelector('[data-plan-newer]')?.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(200);
      console.log('FACT2', width, mode, JSON.stringify(await facts()));
      await run.shot(page, `${T}-p3-newer-${width}-${mode}`);
      expect(run.errors).toEqual([]);
    });
  }, 120000);
