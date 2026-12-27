import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(120_000);
const scene = visualScene({ entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname });
const SEL = [
  '.fy-composer-actions',
  '.fy-runtime-picker',
  '[data-runtime-chip]',
  '.fy-rings',
  '[data-composer-status]',
];
describe('measure the foot row', () => {
  for (const width of [390, 344])
    for (const model of [
      '',
      '&model=claude-fable-5-2-extended-thinking-preview-with-a-very-long-name&effort=maximum&fast=1',
    ])
      it(`${width} ${model === '' ? 'rest' : 'long'}`, () =>
        scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
          await run.goto(`/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark${model}`);
          await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
          await settled(page);
          const out = await page.evaluate(
            (sels: string[]) =>
              sels.flatMap(sel =>
                [...document.querySelectorAll<HTMLElement>(sel)].map((el, i) => {
                  const r = el.getBoundingClientRect();
                  const s = getComputedStyle(el);
                  return `${sel}[${i}] x=${Math.round(r.x)} w=${Math.round(r.width)} right=${Math.round(r.right)} sw=${el.scrollWidth} cw=${el.clientWidth} disp=${s.display} flex=${s.flex} minw=${s.minWidth} ov=${s.overflowX}`;
                }),
              ),
            SEL,
          );
          process.stdout.write(
            `MF ${width} ${model === '' ? 'rest' : 'long'}\n${out.map(l => `MF   ${l}`).join('\n')}\n`,
          );
        }));
});
