import { it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'A12' });

for (const [width, height] of [
  [390, 844],
  [360, 640],
  [1280, 800],
] as const)
  it(`probe ${width}x${height}`, () =>
    scene.open({ width, height, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&style=paint&item=5');
      await page.waitForSelector('[data-item-overview]', { timeout: 45_000 }).catch(async () => {
        console.log('PROBE NO OVERVIEW', await page.evaluate(() => document.body.innerText.slice(0, 600)));
        throw new Error('no overview');
      });
      await settled(page);
      const info = await page.evaluate(() => {
        const rect = (selector: string) => {
          const found = document.querySelector(selector)?.getBoundingClientRect();
          return found === undefined ? null : { top: Math.round(found.top), bottom: Math.round(found.bottom), h: Math.round(found.height) };
        };
        const tree = (node: Element, depth: number): string[] =>
          depth > 4 ? [] : [`${'  '.repeat(depth)}${node.tagName.toLowerCase()}.${String(node.className).slice(0, 60)}`, ...[...node.children].slice(0, 12).flatMap(child => tree(child, depth + 1))];
        return {
          overview: rect('[data-item-overview]'),
          cards: [...document.querySelectorAll('[data-item-card]')].map(node => ({ name: node.getAttribute('data-item-card'), ...(() => { const r = node.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height) }; })() })),
          line: rect('.fy-item__line'),
          text: document.body.innerText.slice(0, 900),
          tree: tree(document.querySelector('.fy-main') as Element, 0).slice(0, 70),
        };
      });
      console.log(`PROBE ${width}x${height} ${JSON.stringify(info, null, 1)}`);
      await page.screenshot({ path: '/tmp/probe.png' });
      const { readFileSync } = await import('node:fs');
      const b64 = readFileSync('/tmp/probe.png').toString('base64');
      console.log(`PROBEPNG ${width}x${height} START`);
      for (let at = 0; at < b64.length; at += 4000) console.log(`PNG ${b64.slice(at, at + 4000)}`);
      console.log(`PROBEPNG ${width}x${height} END`);
    }),
  );
