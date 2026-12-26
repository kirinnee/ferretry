/** Throwaway diagnosis: where the footer stands in my scene and in the real flow scene, and whether the ferret draws. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const mine = visualScene({ entry: 'fixtures/installing-scene.tsx', from: import.meta.dir, shots: 'DIAG' });
const flow = visualScene({ entry: 'fixtures/setup-flow-scene.tsx', from: import.meta.dir, shots: 'DIAG' });
const probe = () => {
  const r = (q: string) => {
    const e = document.querySelector(q);
    if (e === null) return null;
    const b = e.getBoundingClientRect();
    return [Math.round(b.top), Math.round(b.bottom), Math.round(b.height)];
  };
  const ferret = document.querySelector('.fy-spf__ferret');
  return {
    vh: window.innerHeight,
    root: r('.fy-sf-root'),
    spf: r('.fy-spf'),
    stage: r('.fy-spf__stage'),
    page: r('.fy-spf__page'),
    footer: r('.fy-spf__footer'),
    stuck: document.querySelector('.fy-spf__footer')?.getAttribute('data-stuck'),
    ferret: r('.fy-spf__ferret'),
    ferretStyle: ferret === null ? null : [getComputedStyle(ferret).display, getComputedStyle(ferret).visibility, getComputedStyle(ferret).opacity, ferret.tagName, ferret.children.length],
    html: getComputedStyle(document.documentElement).height,
    bodyH: document.body.getBoundingClientRect().height,
    scrollH: document.documentElement.scrollHeight,
  };
};
describe('diag', () => {
  it('mine', () =>
    mine.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&case=three');
      await page.waitForSelector('[data-step-page]');
      await settled(page);
      await page.waitForTimeout(1500);
      console.log('DIAG mine', JSON.stringify(await page.evaluate(probe)));
      expect(1).toBe(1);
    }));
  it('flow choice', () =>
    flow.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/?theme=watercolour-light&case=choice');
      await page.waitForSelector('[data-step-page]');
      await settled(page);
      await page.waitForTimeout(1500);
      console.log('DIAG flow', JSON.stringify(await page.evaluate(probe)));
      expect(1).toBe(1);
    }));
});
