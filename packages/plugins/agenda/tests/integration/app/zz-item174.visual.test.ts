import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'ITEM174' });
for (const width of [390, 1280])
  for (const mode of ['light', 'dark'] as const)
    it(
      `item ${width} ${mode}`,
      () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=watercolour-${mode}&style=paint&item=4`);
          await page.waitForSelector('[data-item-overview]');
          await settled(page);
          await run.shot(page, `now-${width}-${mode}`);
          const at = (selector: string) =>
            page.evaluate(s => Math.round(document.querySelector(s)?.getBoundingClientRect().top ?? -1), selector);
          console.log(
            'AT',
            width,
            mode,
            JSON.stringify({
              overview: await at('[data-item-overview]'),
              tabs: await at('[role=tablist]'),
              now: await at('[data-ask-part=now]'),
              below: await at('[data-item-below]'),
            }),
          );
          await page.click('[data-item-below-fold="history"] button');
          await page.click('[data-item-below-fold="tasks"] button');
          await settled(page);
          await run.shot(page, `history-${width}-${mode}`);
          await page.click('[data-item-tab="spec"]');
          await settled(page);
          await run.shot(page, `spec-${width}-${mode}`);
          await run.goto(`/?theme=watercolour-${mode}&style=paint&item=3`);
          await page.waitForSelector('[data-item-overview]');
          await settled(page);
          await run.shot(page, `old-${width}-${mode}`);
          expect(run.errors).toEqual([]);
        }),
      60_000,
    );
