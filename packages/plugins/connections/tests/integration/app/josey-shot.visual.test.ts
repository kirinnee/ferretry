import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'josey-scene.tsx', from: import.meta.dir });
const out = '/home/kirin/runs/josey-shots-tn'; mkdirSync(out, { recursive: true });
for (const [width, scheme] of [[390, 'light'], [1280, 'light'], [390, 'dark']] as const)
  it(`shots ${width} ${scheme}`, () => scene.open({ width, scheme }, async (page, run) => {
    for (const s of ['off', 'relayonly', 'coming', 'missing', 'other', 'unused', 'connecting', 'moving', 'arrived', 'never']) {
      await run.goto(`/?s=${s}&theme=studio-${scheme}`);
      await page.waitForSelector('[data-ready]');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const small = await page.evaluate(() => [...document.querySelectorAll('button,a')].map(e => [e.textContent, Math.round(e.getBoundingClientRect().height)]));
      console.log('SHOT', width, scheme, s, 'overflow', wide, JSON.stringify(small));
      const card = await page.evaluate(() => { const c = document.querySelector('[data-tunnel-state],[data-tunnel-offer]'); return c === null ? 'none' : [Math.round(c.getBoundingClientRect().top), Math.round(c.getBoundingClientRect().height), document.documentElement.scrollHeight]; });
      console.log('CARD', width, scheme, s, JSON.stringify(card));
      expect(wide).toBe(0);
      await page.screenshot({ path: `${out}/${s}-${width}-${scheme}.jpg`, type: 'jpeg', quality: 70, fullPage: true });
    }
    expect(run.errors).toEqual([]);
  }), 120_000);
