/** THROWAWAY (never merged): pictures of the calmer agenda page, 390 and 1280, light and dark; items stored before keep every word. Made-up words only. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'PICS18',
});
const KINDS = [
  'permission',
  'merge',
  'spec',
  'said',
  'closed',
  'closed-permission',
  'notice-todo',
  'item-choice',
  'item-form',
  'item-long',
  'stored-long',
] as const;

describe('the calmer agenda page', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const kind of KINDS)
        it(`${kind} at ${width} px, ${scheme}`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`/d/ws/agenda/zoe/A1?asks=1&cards=${kind}`);
            await page.waitForSelector('[data-ask-part], [data-ask-answer], [role="tablist"]', { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            await run.shot(page, `${kind}-${width}-${scheme}`);
            if (kind === 'stored-long') {
              // Every word of the stored item is still in the page, in whatever tab or fold it stands.
              const text = await page.evaluate(() => document.body.textContent ?? '');
              for (const end of ['ENDOFPREMISE', 'ENDOFCONTEXT', 'ENDOFWHERE'])
                console.log(`${end}: ${text.includes(end) ? 'kept' : 'NOT FOUND in the page text'}`);
              console.log(
                `jar number 14 of the Fern: ${text.includes('jar number 14 of the Fern') ? 'kept' : 'NOT FOUND'}`,
              );
            }
            expect(run.errors).toEqual([]);
          }));
});

const PAGES = [
  ['agenda-list', '/d/ws/agenda?asks=3'],
  ['board', '/d/ws/board'],
  ['topics', '/d/ws/topics?topic=1'],
  ['topic', '/d/ws/topic/A7?topic=1'],
  ['ask-head', '/d/ws/agenda/zoe/A1?asks=1&cards=spec'],
] as const;

describe('the small pale number beside the title and in the lists', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const [name, path] of PAGES)
        it(`${name} at ${width} px, ${scheme}`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(path);
            await page.waitForSelector('main, [role="main"], h1', { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            await run.shot(page, `num-${name}-${width}-${scheme}`);
            expect(run.errors).toEqual([]);
          }));
});

describe('the spec open: the warning and Approve', () => {
  for (const [width, scheme] of [
    [390, 'light'],
    [390, 'dark'],
    [1280, 'light'],
  ] as const)
    it(`a long spec open at ${width} px, ${scheme}`, () =>
      scene.open({ width, height: 844, scheme }, async (page, run) => {
        await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=spec-open-warning');
        await page.waitForSelector('[role="tablist"]', { timeout: 60_000 });
        await page.getByRole('tab', { name: 'Spec' }).first().click();
        await settled(page, { within: 30_000 });
        const probe = () =>
          page.evaluate(() => {
            const rect = (el: Element | null) => {
              if (el === null) return null;
              const box = el.getBoundingClientRect();
              return { top: Math.round(box.top), bottom: Math.round(box.bottom) };
            };
            const all = [...document.querySelectorAll<HTMLElement>('*')];
            const warn =
              all.find(
                el =>
                  el.children.length === 0 &&
                  (el.textContent ?? '').includes('Before you say yes') &&
                  el.getBoundingClientRect().height > 0,
              ) ?? null;
            const approve = document.querySelector('[data-answer]');
            return {
              inner: innerHeight,
              warn: rect(warn),
              approve: rect(approve),
              tabOpen: document.body.textContent?.includes('Step 40') ?? false,
            };
          });
        const scrollTo = (fraction: number) =>
          page.evaluate((at: number) => {
            const scrollers = [...document.querySelectorAll<HTMLElement>('*')].filter(el => {
              const style = getComputedStyle(el);
              return (
                (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200
              );
            });
            const big = scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
            if (big === undefined) {
              scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * at);
              return 'window';
            }
            big.scrollTop = (big.scrollHeight - big.clientHeight) * at;
            return big.tagName + '.' + big.className.toString().slice(0, 40);
          }, fraction);
        for (const [name, at] of [
          ['top', 0],
          ['mid', 0.5],
          ['end', 1],
        ] as const) {
          const scroller = await scrollTo(at);
          await settled(page, { within: 10_000 });
          await run.shot(page, `spec-open-${width}-${scheme}-${name}`);
          console.log(`SPECOPEN ${width} ${scheme} ${name} scroller=${scroller} ${JSON.stringify(await probe())}`);
        }
        expect(run.errors).toEqual([]);
      }));
});
