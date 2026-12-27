/** THE INSTALLING PAGE in a real browser (`fixtures/installing-scene.tsx`): nothing scrolls. FY_INSTALLING_SHOTS_DIR keeps the pictures. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import { TOOL_ORDER } from '@ferretry/plugin-logins/contract';

const scene = visualScene({
  entry: 'fixtures/installing-scene.tsx',
  from: `${import.meta.dir}/../integration/app`,
  shots: 'INSTALLING',
});
// 'all' is every agent the tool order offers, and EACH one in turn is the one that failed: a longer name cannot push the page past the window.
const CASES = ['three', 'seven', 'all', 'failed', 'ready', ...TOOL_ORDER.map(key => `all&failed=${key}`)];
const CELLS = [
  { width: 1280, height: 720, mode: 'light' as const },
  { width: 390, height: 844, mode: 'light' as const },
  { width: 390, height: 844, mode: 'dark' as const },
];
for (const cell of CELLS)
  describe(`installing ${cell.width}x${cell.height} ${cell.mode}`, () => {
    for (const kase of CASES)
      it(kase, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-step-page]');
          await settled(page);
          // The ferret is drawn a moment after the page: the pictures and the measure wait for it.
          await page.waitForFunction(() => (document.querySelector('.fy-spf__ferret')?.childElementCount ?? 0) > 0);
          const m = await page.evaluate(() => {
            const box = (q: string): number[] | null => {
              const e = document.querySelector(q);
              if (e === null) return null;
              const b = e.getBoundingClientRect();
              return [Math.round(b.top), Math.round(b.bottom), Math.round(b.left), Math.round(b.right)];
            };
            const rows = [...document.querySelectorAll('[data-install-item]')].map(e => e.getBoundingClientRect());
            return {
              vh: innerHeight,
              sh: document.documentElement.scrollHeight,
              sw: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              lastRow: rows.length === 0 ? 0 : Math.round(Math.max(...rows.map(r => r.bottom))),
              rows: rows.length,
              footer: box('[data-step-footer]'),
              runs: box('[data-installing-runs]'),
              acts: box('[data-install-retry]'),
              head: box('.fy-spf__line'),
              ferret: box('.fy-spf__ferret'),
              list: box('.fy-iv__rows'),
              scrolls: (() => {
                const out: string[] = [];
                for (
                  let e: Element | null = document.querySelector('[data-step-page]');
                  e !== null;
                  e = e.parentElement
                ) {
                  const y = getComputedStyle(e).overflowY;
                  if (e.scrollHeight > e.clientHeight + 1 && y !== 'visible' && y !== 'hidden')
                    out.push(`${e.tagName}.${String(e.className).slice(0, 24)} ${e.scrollHeight}>${e.clientHeight}`);
                }
                return out;
              })(),
            };
          });
          console.log('MEASURE', cell.width, cell.mode, kase, JSON.stringify(m));
          if (!kase.includes('&')) await run.shot(page, `${cell.width}-${cell.mode}-${kase}`, { fullPage: true });
          expect(m.ferret, `${kase}: the ferret is on the page`).not.toBeNull();
          expect(m.sw, `${kase}: no sideways scroll`).toBeLessThanOrEqual(0);
          expect(m.sh, `${kase}: nothing scrolls (page ${m.sh} high in a window ${m.vh} high)`).toBeLessThanOrEqual(
            m.vh,
          );
          expect(m.scrolls, `${kase}: no part of the page scrolls`).toEqual([]);
          expect(m.runs?.[1] ?? 0, `${kase}: What runs ends above the buttons`).toBeLessThanOrEqual(m.footer?.[0] ?? 0);
          expect(m.footer?.[1] ?? 0, `${kase}: the buttons are in view`).toBeLessThanOrEqual(m.vh);
          if (m.acts !== null) {
            // A failed row: ONE short sentence, the daemon's whole sentence behind a CLOSED "Why", and its buttons are as high as each other.
            const reason = await page.evaluate(() => {
              const why = document.querySelector('[data-install-failed]');
              const whole = document.querySelector('[data-install-whole]');
              const buttons = [...document.querySelectorAll('[data-install-retry], [data-install-go-on]')].map(e =>
                Math.round(e.getBoundingClientRect().height),
              );
              return {
                text: why?.textContent ?? '',
                lines:
                  why === null
                    ? 0
                    : Math.round(why.getBoundingClientRect().height / parseFloat(getComputedStyle(why).lineHeight)),
                font: why === null ? 0 : parseFloat(getComputedStyle(why).fontSize),
                whole: whole === null ? 'none' : whole.hasAttribute('open') ? 'open' : 'closed',
                buttons,
              };
            });
            expect(reason.text.length, `${kase}: one short sentence (${reason.text})`).toBeLessThanOrEqual(100);
            expect(reason.whole, `${kase}: the whole sentence is behind a closed Why`).not.toBe('open');
            expect(
              reason.font,
              `${kase}: the reason is not smaller than the other setup rows (14px)`,
            ).toBeGreaterThanOrEqual(14);
            expect(
              new Set(reason.buttons).size,
              `${kase}: the buttons of the row are equally high ${reason.buttons}`,
            ).toBe(1);
          }
        }),
      );
    // With Why OPEN the page may be taller, but the buttons of the failed row and the bottom button stay in view.
    for (const kase of ['failed', 'all&failed=dsh'])
      it(`${kase} with Why open`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-install-whole]');
          await settled(page);
          await page.locator('[data-install-whole] summary').click();
          await page.waitForTimeout(200);
          const m = await page.evaluate(() => {
            const bottom = (q: string): number => document.querySelector(q)?.getBoundingClientRect().bottom ?? 99_999;
            return {
              vh: innerHeight,
              retry: bottom('[data-install-retry]'),
              goOn: bottom('[data-install-go-on]'),
              next: bottom('[data-step-next]'),
            };
          });
          expect(m.retry, `${kase}: Try again in view`).toBeLessThanOrEqual(m.vh);
          expect(m.goOn, `${kase}: Go on without in view`).toBeLessThanOrEqual(m.vh);
          expect(m.next, `${kase}: Next in view`).toBeLessThanOrEqual(m.vh);
        }));
  });
