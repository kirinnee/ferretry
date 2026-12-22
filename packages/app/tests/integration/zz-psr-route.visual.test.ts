import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium, settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/project-setup-scene.tsx', import.meta.url).pathname;
const MACHINE = `fy_daemon_${'c'.repeat(43)}`;
let origin = '';
const sceneHost = visualScene({ entry: scene, server: true });
beforeAll(() => {
  origin = sceneHost.origin();
});

describe('dom', () => {
  it('dumps', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    for (const path of ['/', `/d/${MACHINE}/settings`]) {
      const tab = await context.newPage();
      const t0 = performance.now();
      await tab.goto(`${origin}${path}`);
      const marks: string[] = [];
      for (let i = 0; i < 40; i += 1) {
        const info = await tab.evaluate(
          () =>
            `${location.pathname} attrs=${[...new Set([...document.querySelectorAll('*')].flatMap(e => e.getAttributeNames()).filter(n => n.startsWith('data-')))].slice(0, 25).join(',')} h=${document.querySelector('h1,h2')?.textContent ?? ''} n=${document.querySelectorAll('*').length}`,
        );
        marks.push(`${Math.round(performance.now() - t0)}ms ${info}`);
        if (i > 3 && marks.at(-1)?.split(' ').slice(1).join(' ') === marks.at(-2)?.split(' ').slice(1).join(' ')) break;
        await tab.waitForTimeout(100);
      }
      await settled(tab);
      console.error(
        `DOM ${path}\n  ${marks.join('\n  ')}\n  settled -> ${await tab.evaluate(() => location.pathname)}`,
      );
      await tab.close();
    }
    await context.close();
  });
});
