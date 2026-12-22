import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import type { BrowserContext } from 'playwright-core';
import { sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/project-setup-scene.tsx', import.meta.url).pathname;
const MACHINE = `fy_daemon_${'c'.repeat(43)}`;
let origin = '';
const sceneHost = visualScene({ entry: scene, server: true });
beforeAll(() => {
  origin = sceneHost.origin();
});

const URLX = () => `${origin}/d/${MACHINE}/onboarding/setup?phase=daemon&journey=add-daemon`;
const variants: { name: string; apply: (c: BrowserContext) => Promise<void> }[] = [
  { name: 'none', apply: async () => {} },
  {
    name: 'route-all(current)',
    apply: async c => {
      await c.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
    },
  },
  {
    name: 'route-regex-foreign-only',
    apply: async c => {
      const escaped = origin.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      await c.route(new RegExp(`^(?!${escaped}(?:/|$))`), async route => await route.abort());
    },
  },
];

describe('route cost', () => {
  it('compares', async () => {
    const browser = await sharedChromium();
    for (const round of [0, 1, 2]) {
      for (const v of variants) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        });
        await v.apply(context);
        const tab = await context.newPage();
        let foreign = 0;
        tab.on('requestfailed', r => {
          if (!r.url().startsWith(origin)) foreign += 1;
        });
        const t0 = performance.now();
        await tab.goto(URLX());
        const ms = Math.round(performance.now() - t0);
        const t1 = performance.now();
        await tab.reload();
        const ms2 = Math.round(performance.now() - t1);
        const nav = await tab.evaluate(() => {
          const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
          return Math.round(n.domContentLoadedEventEnd);
        });
        console.error(`ROUTE round=${round} ${v.name} goto=${ms}ms reload=${ms2}ms dcl(reload)=${nav}`);
        await context.close();
      }
    }
  });
});
