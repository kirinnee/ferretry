import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/gh-scene.tsx', from: import.meta.dir, shots: 'GHM' });
const errors: string[] = [];
it('gh is missing: the item and the project page', async () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const [name, query] of [['item', ''], ['item-elsewhere', '&elsewhere=1'], ['item-limited', '&limited=1'], ['item-here', '&here=1'], ['project', '&place=project'], ['project-here', '&place=project&here=1']] as const) {
        if (width === 1280 && !['item', 'project'].includes(name)) continue;
        await scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=watercolour-${mode}&style=paint${query}`);
          await settled(page);
          await page.waitForTimeout(400);
          await run.shot(page, `${name}-${width}-${mode}`);
          const seen = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, press: document.querySelectorAll('[data-gh-install]').length, h: Math.round(document.querySelector('[data-gh-install]')?.getBoundingClientRect().height ?? 0), text: document.body.innerText.replaceAll('\n', ' | ').slice(0, 330) }));
          console.log(`${name} ${width} ${mode}: ${JSON.stringify(seen)} errors ${run.errors.length} ${run.errors[0] ?? ''}`);
          errors.push(...run.errors);
        });
      }
  expect(errors).toEqual([]);
}, 240_000);
