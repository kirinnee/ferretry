/** THE REQUESTS SWITCH in a real browser (`fixtures/requests-switch-scene.tsx`): six switches, no sideways scroll, nothing clipped. FY_REQSW_SHOTS keeps the pictures. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({
  entry: 'fixtures/requests-switch-scene.tsx',
  from: `${import.meta.dir}/../integration/app`,
  shots: 'REQSW',
});
const CELLS = [
  { width: 390, height: 844, mode: 'light' as const },
  { width: 390, height: 844, mode: 'dark' as const },
  { width: 1280, height: 720, mode: 'light' as const },
];

for (const cell of CELLS)
  describe(`the Requests switch ${cell.width}x${cell.height} ${cell.mode}`, () => {
    for (const kase of ['settings', 'off', 'stack'])
      it(kase, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-scene-ready]');
          await settled(page);
          await new Promise(resolve => setTimeout(resolve, 400));
          const m = await page.evaluate(() => ({
            sw: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            text: document.body.innerText,
            switches: [...document.querySelectorAll('[role="switch"]')].map(
              node => `${(node.textContent ?? '').trim().slice(0, 40)}=${node.getAttribute('aria-checked')}`,
            ),
          }));
          console.log('MEASURE', cell.width, cell.mode, kase, JSON.stringify(m.switches));
          await run.shot(page, `${cell.width}-${cell.mode}-${kase}`, { fullPage: true });
          expect(m.sw).toBeLessThanOrEqual(0);
          if (kase === 'stack') expect(m.text).toContain('3 requests wait');
          else {
            expect(m.text).toContain('Requests');
            expect(m.text).toContain('A ferret needs your yes');
            expect(m.switches.length).toBe(7);
            expect(m.switches.filter(item => item.includes('=true')).length).toBe(kase === 'off' ? 5 : 6);
          }
        }),
      );
  });
