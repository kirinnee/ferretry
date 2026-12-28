import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/gh-scene.tsx', from: import.meta.dir, shots: 'GHM' });
const errors: string[] = [];
it('own gh on the project page', async () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const gh of ['here', 'getting', 'failed'] as const)
        await scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=watercolour-${mode}&style=paint&gh=${gh}`);
          await settled(page);
          await page.waitForTimeout(400);
          await run.shot(page, `gh-${gh}-${width}-${mode}`);
          const seen = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, h: Math.round(document.querySelector('[data-gh-program] button')?.getBoundingClientRect().height ?? 0), text: document.body.innerText.replaceAll('\n', ' | ').slice(0, 420) }));
          console.log(`${gh} ${width} ${mode}: ${JSON.stringify(seen)} errors ${run.errors.length} ${run.errors[0] ?? ''}`);
          errors.push(...run.errors);
        });
  expect(errors).toEqual([]);
}, 240_000);
