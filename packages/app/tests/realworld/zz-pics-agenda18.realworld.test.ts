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
