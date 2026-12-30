import { it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'NB' });
it('probe notice', () =>
  scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
    await run.goto('/?theme=studio-light&item=6');
    await page.waitForSelector('.fy-main', { timeout: 20_000 });
    await new Promise(resolve => setTimeout(resolve, 2500));
    await settled(page);
    const info = await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 700),
      parts: [...document.querySelectorAll('[data-ask-part]')].map(node => node.getAttribute('data-ask-part')),
      top: [...document.querySelectorAll('[data-ask-part] .fy-ask-part__text')].map(node => `${node.getAttribute('data-brief')}/${node.hasAttribute('data-top')}/${node.clientHeight}/${node.scrollHeight}`),
    }));
    console.log(`PROBE2 ${JSON.stringify(info.parts)} ${JSON.stringify(info.top)}`);
    console.log(`PROBE ERRORS ${JSON.stringify(run.errors).slice(0, 300)}`);
  }),
);
