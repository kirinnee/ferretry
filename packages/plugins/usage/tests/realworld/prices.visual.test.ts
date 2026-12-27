/** The price words in a real browser over invented data. Set FY_PRICES_SHOTS_DIR to keep the pictures. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/prices-scene.tsx', from: import.meta.dir, shots: 'PRICES' });
const LOOKS = [
  { name: 'studio-light', query: 'theme=studio-light', scheme: 'light' as const },
  { name: 'studio-dark', query: 'theme=studio-dark', scheme: 'dark' as const },
  { name: 'paint-watercolour-light', query: 'look=paint-watercolour-light', scheme: 'light' as const },
];
describe('price words', () => {
  for (const width of [390, 1280])
    for (const look of LOOKS)
      for (const view of ['info', 'overview', 'table'])
        it(`${view} at ${String(width)} (${look.name})`, () =>
          scene.open(
            { width, scheme: look.scheme },
            async (page, run) => {
              await run.goto(`/?${look.query}&view=${view}`);
              await page.waitForSelector('main');
              await new Promise(done => setTimeout(done, 1_200));
              if (view === 'table')
                for (const summary of await page.locator('details > summary').all()) await summary.click();
              await settled(page);
              await page.setViewportSize({ width, height: 1_600 });
              await settled(page);
              await run.shot(page, `${view}-${String(width)}-${look.name}`, { fullPage: false } as never);
            },
            { context: { deviceScaleFactor: width >= 1_000 ? 1 : 2 } },
          ));
});
