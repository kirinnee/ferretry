/** The Requests page at 390 and 1280, the Agenda on and off: each Request once with its buttons, a closed Later group, nothing sideways. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/requests-scene.tsx', from: import.meta.dir, shots: 'REQUESTS_PAGE' });

const SIZES = [
  { width: 390, scheme: 'light' },
  { width: 1280, scheme: 'light' },
] as const;

for (const size of SIZES)
  for (const agenda of ['on', 'off'] as const)
    describe(`the Requests page at ${size.width}px, the Agenda ${agenda}`, () => {
      it('shows each Request once with Open, Later and Put away where it may, a closed Later group and the ended ones, and nothing scrolls sideways', () =>
        scene.open(size, async (page, run) => {
          await run.goto(`/?theme=studio-light&agenda=${agenda}&later=1&ended=1`);
          await page.waitForSelector('[data-requests-open] [data-request]');
          await settled(page);
          const read = await page.evaluate(() => ({
            open: [...document.querySelectorAll('[data-requests-open] [data-request]')].map(row => ({
              id: row.getAttribute('data-request'),
              buttons: [...row.querySelectorAll('button, a')].map(each => each.textContent?.trim()),
            })),
            laterOpen: (document.querySelector('[data-requests-later]') as HTMLDetailsElement | null)?.open ?? null,
            later: [...document.querySelectorAll('[data-requests-later] [data-request]')].map(row =>
              row.getAttribute('data-request'),
            ),
            ended: [...document.querySelectorAll('[data-requests-ended] [data-request]')].map(row =>
              row.getAttribute('data-request'),
            ),
            gotIt: document.body.textContent?.includes('Got it') ?? false,
            wide: document.documentElement.scrollWidth > window.innerWidth,
          }));
          expect(read.open.map(row => row.id)).toEqual(['A11', 'A12', 'A13', 'A14', 'A15', 'A16', 'A17']);
          expect(read.open.find(row => row.id === 'A14')?.buttons).toContain('Put away');
          expect(read.open.find(row => row.id === 'A12')?.buttons).not.toContain('Put away');
          for (const row of read.open) expect(row.buttons, `${row.id} offers Later`).toContain('Later');
          expect(read.gotIt, 'no one-tap Got it').toBe(false);
          expect(read.laterOpen, 'the Later group is closed by default').toBe(false);
          expect(read.later).toEqual(['A31', 'A32']);
          expect(read.ended).toEqual(['A41', 'A42']);
          expect(read.wide, 'nothing scrolls sideways').toBe(false);
          await run.shot(page, `requests-${size.width}-agenda-${agenda}`, { fullPage: true });
          // Open the Later group: its rows show their time and Bring back.
          await page.click('[data-requests-later] summary');
          await settled(page);
          expect(await page.locator('[data-request-bring-back]').count()).toBe(2);
          await run.shot(page, `requests-${size.width}-agenda-${agenda}-later-open`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }));
    });
