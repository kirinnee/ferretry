/**
 * The Requests page at 390 and 1280, the Agenda on and off: the number in one line, each Request once with who asks and when in the same
 * place, Open as the primary button and Later / Put away as ordinary quiet ones, a closed Later group, the ended ones folded, one closing
 * sentence, nothing sideways. One more picture has the Agenda off with the cards registered (each Request has its Open).
 */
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
          await run.goto(`/?theme=studio-light&agenda=${agenda}&later=1&ended=1&cards=1`);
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
            line: document.querySelector('[data-requests-line]')?.textContent ?? null,
            closing: document.querySelector('[data-requests-closing], [data-asks-empty]')?.textContent ?? null,
            endedFolded:
              (document.querySelector('[data-requests-ended-group]') as HTMLDetailsElement | null)?.open === false,
            who: Object.fromEntries(
              [...document.querySelectorAll('[data-requests-open] [data-request]')].map(row => [
                row.getAttribute('data-request'),
                row.querySelector('[data-request-who]')?.textContent,
              ]),
            ),
            // The time sits in the same place (the second line, right under the title) and in capitals, in every row.
            metaSecond: [...document.querySelectorAll('[data-request]')].every(row =>
              row.children[1]?.hasAttribute('data-request-meta'),
            ),
            lowerClock: /\d:\d\d (am|pm)\b/u.test(document.body.textContent ?? ''),
            sizes: (() => {
              const high = (selector: string) =>
                Math.round(document.querySelector(selector)?.getBoundingClientRect().height ?? 0);
              return {
                open: high('[data-request="A14"] [data-request-open]'),
                later: high('[data-request="A14"] [data-request-later]'),
              };
            })(),
            wide: document.documentElement.scrollWidth > window.innerWidth,
          }));
          expect(read.open.map(row => row.id)).toEqual(['A11', 'A12', 'A13', 'A14', 'A15', 'A16', 'A17']);
          expect(read.open.find(row => row.id === 'A14')?.buttons).toContain('Put away');
          expect(read.open.find(row => row.id === 'A12')?.buttons).not.toContain('Put away');
          for (const row of read.open) expect(row.buttons, `${row.id} offers Later`).toContain('Later');
          expect(read.gotIt, 'no one-tap Got it').toBe(false);
          expect(read.line, 'the number in one line, as the menu wears it').toBe('7 requests wait for you.');
          expect(read.who.A16, 'a ferret is named').toBe(agenda === 'on' ? 'Ms-98' : 'Ferret-1');
          expect(read.who.A12, 'the machine says so').toBe('This computer');
          expect(read.metaSecond, 'who and when are the second line of every row').toBe(true);
          expect(read.lowerClock, 'one form of time: AM and PM in capitals').toBe(false);
          expect(read.endedFolded, 'the ended ones are folded').toBe(true);
          expect(read.closing).toBe('Nothing else is waiting on you.');
          expect(read.sizes.open, 'Open is the house button, the same size as Later').toBe(read.sizes.later);
          expect(read.sizes.open, 'at the ordinary tap size').toBeGreaterThanOrEqual(size.width === 390 ? 40 : 28);
          expect(read.laterOpen, 'the Later group is closed by default').toBe(false);
          expect(read.later).toEqual(['A31', 'A32']);
          expect(read.ended).toEqual(['A41', 'A42']);
          expect(read.wide, 'nothing scrolls sideways').toBe(false);
          await run.shot(page, `requests-${size.width}-agenda-${agenda}`, { fullPage: true });
          // Open the Later group: its rows show their time and Bring back.
          await page.click('[data-requests-later] summary');
          await page.click('[data-requests-ended-group] summary');
          await settled(page);
          expect(await page.locator('[data-request-bring-back]').count()).toBe(2);
          await run.shot(page, `requests-${size.width}-agenda-${agenda}-later-open`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }));
    });
