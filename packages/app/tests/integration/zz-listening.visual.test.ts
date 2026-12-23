import { it, setDefaultTimeout } from 'bun:test';
import { visualScene } from '../support/browser/index.ts';
setDefaultTimeout(180_000);
const scene = visualScene({ entry: 'fixtures/zz-listening-scene.tsx', from: import.meta.dir, shots: 'LISTEN' });
for (const width of [390, 1280]) for (const style of ['studio', 'paint']) for (const mode of ['light', 'dark'] as const)
  it(`${width} ${style} ${mode}`, () => scene.open({ width, height: 1100, scheme: mode }, async (page, run) => {
    await run.goto(`/?style=${style}&palette=${style}&mode=${mode}`);
    await page.waitForSelector('[data-ready]');
    await page.waitForTimeout(400);
    console.log('WORDS', width, style, mode, JSON.stringify(await page.evaluate(() => ({ t: [...document.querySelectorAll('.fy-call-bar__state')].map(e => e.textContent), all: document.body.innerText.slice(0, 400), sw: document.documentElement.scrollWidth }))), run.errors.join('|'));
    await run.shot(page, `${width}-${style}-${mode}`);
  }));
