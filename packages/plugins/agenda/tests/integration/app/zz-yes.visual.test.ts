/** Throwaway: the line of what a yes does, seen in a real Chrome at 390 and 1280. Never part of a PR. */
import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });

for (const width of [390, 1280])
  for (const item of ['4', '1'])
    it(`the yes line at ${width}, item ${item}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?theme=studio-light&item=${item}`);
        await page.waitForSelector('[data-agenda-round], .fy-ask-page__answers');
        await settled(page);
        const seen = await page.evaluate(() => {
          const yes = document.querySelector('[data-ask-yes]');
          const buttons = document.querySelector('.fy-ask-page__answers');
          const box = (node: Element | null) => (node === null ? null : node.getBoundingClientRect());
          const y = box(yes);
          const b = box(buttons);
          const pane = yes?.closest('[data-item-pane]')?.getAttribute('data-item-pane') ?? null;
          return {
            text: yes?.textContent ?? null,
            pane,
            yesTop: y === null ? null : Math.round(y.top),
            yesBottom: y === null ? null : Math.round(y.bottom),
            buttonsTop: b === null ? null : Math.round(b.top),
            height: window.innerHeight,
            lines: y === null ? null : Math.round(y.height),
            after:
              document
                .querySelector('[data-agenda-after]')
                ?.closest('[data-item-pane]')
                ?.getAttribute('data-item-pane') ?? null,
          };
        });
        process.stdout.write(`YESWALK ${width} item ${item}: ${JSON.stringify(seen)}\n`);
        await run.shot(page, `yes-${item}-${width}`);
        if (item === '4') {
          expect(seen.text).toContain('On a yes: I delete the old branch for good');
          expect(seen.yesBottom ?? 9999).toBeLessThanOrEqual(seen.buttonsTop ?? 0);
        } else expect(seen.text).toBeNull();
        expect(run.errors).toEqual([]);
      }));
