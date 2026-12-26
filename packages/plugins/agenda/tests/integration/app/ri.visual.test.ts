import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });
for (const width of [390, 1280]) it('risky ' + width, () => scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
  await run.goto('/?theme=watercolour-dark&style=paint&item=1'); await page.waitForSelector('[data-ask-confirm]'); await settled(page);
  const seen = await page.evaluate(() => { const h = document.documentElement; const c = getComputedStyle(document.querySelector('.fy-ask-sheet')!).backgroundColor; return { style: h.dataset.style, ground: c, grain: getComputedStyle(h).getPropertyValue('--pp-grain') !== '' }; });
  console.log('RISKY ' + width + ' ' + JSON.stringify(seen)); expect(seen.style).toBe('paint');
  await run.shot(page, 'risky-' + width);
}));
