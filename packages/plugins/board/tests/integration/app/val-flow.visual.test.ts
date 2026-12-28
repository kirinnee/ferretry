import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/val-flow-scene.tsx', from: import.meta.dir, shots: 'VAL' });
const T = process.env.VAL_TAG ?? 'after';
for (const [width, mode] of [[390, 'light'], [1280, 'dark'], [390, 'dark'], [1280, 'light']] as const)
  for (const [task, tab] of [['F12', 'discovery'], ['F13', 'from-discovery']] as const)
    it(`${task} ${width} ${mode}`, async () => {
      await scene.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/?mode=${mode}&task=${task}`);
        await page.waitForSelector('[data-task-tab]', { timeout: 10000 });
        await settled(page);
        const open = await page.evaluate(() => document.querySelector('[data-task-page]')?.getAttribute('data-task-page'));
        const there = await page.evaluate(() => [...document.querySelectorAll('[data-task-tab]')].map(t => t.getAttribute('data-task-tab')).join(' '));
        console.log(task, width, mode, 'opens on', open, '| tabs', there, '| wide', await page.evaluate(() => document.documentElement.scrollWidth));
        await page.click(`[data-task-tab="${tab}"]`).catch(() => undefined);
        await settled(page);
        await run.shot(page, `${T}-${task}-${width}-${mode}`);
        expect(run.errors).toEqual([]);
      });
    }, 120000);
