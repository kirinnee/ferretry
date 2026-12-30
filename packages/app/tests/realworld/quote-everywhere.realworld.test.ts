/**
 * QUOTE ON EVERY SURFACE, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx`): words marked with the mouse (1280) or by
 * a finger's selection (390) in the chat, an agenda item, its topic and a task; the one button stands at them, on the screen, in nobody's way; a press puts
 * them into the message box in front under their reference, or copies them where no box is. Set FY_QUOTE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
import { BOX, boxText, BUTTON, mark, press } from '../support/browser/quote.ts';

setDefaultTimeout(180_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTE',
});

const PLACES = [
  {
    name: 'chat',
    path: '/d/ws/ferrets/zoe/chat?',
    words: 'every save looks expired',
    token: null,
  },
  {
    name: 'item',
    path: '/d/ws/agenda/zoe/A1?asks=1&cards=spec&topic=1&',
    words: 'The badge reads as an error today',
    token: '^A1',
  },
] as const;
/** Pages that have no message box of their own but a ferret that does (hadi: listed, and with no open question that would cover his chat): the quote goes behind the unsent words of that ferret. */
const TO_FERRET = [
  {
    name: 'topic',
    path: '/d/ws/topic/A7?topic=1&lead=hadi&tab=page:status&',
    words: 'The badge is drawn in the menu',
    token: '#T7',
  },
  {
    name: 'task',
    path: '/d/ws/task/F9?',
    words: 'Migrate the ledger import jobs',
    token: '&F9',
  },
] as const;
/** The ferret of the thing is not on the machine's list (gone or archived): there is no box to put it in, so it is copied. */
const COPIED = [
  {
    name: 'topic',
    path: '/d/ws/topic/A7?topic=1&lead=gone-ferret&tab=page:status&',
    words: 'The badge is drawn in the menu',
    token: '#T7',
  },
  {
    name: 'task',
    path: '/d/ws/task/F101?',
    words: 'a dropped charge is money',
    token: '&F101',
  },
] as const;

describe('quote on every surface', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280]) {
      const phone = width === 390;
      const look = `theme=watercolour-${scheme}&style=paint&palette=watercolour&mode=${scheme}`;
      for (const place of PLACES)
        it(`${place.name} at ${width} px, ${scheme}: into the message box in front`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`${place.path}${look}`);
            await page.waitForSelector(BOX, { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            await mark(page, place.words, phone);
            expect(await page.locator(BUTTON).innerText()).toContain('Quote');
            await run.shot(page, `${place.name}-marked-${width}-${scheme}`);
            await press(page, phone);
            await page.waitForFunction(selector => document.querySelector(selector) === null, BUTTON);
            const wanted = place.token === null ? `> ${place.words}` : `${place.token}\n> ${place.words}`;
            const one = (await boxText(page)).replaceAll(/\n+/gu, '\n');
            expect(one).toContain(wanted);
            // A second quote stands under the first, and nothing is lost.
            await mark(page, place.words, phone);
            await press(page, phone);
            await page.waitForFunction(selector => document.querySelector(selector) === null, BUTTON);
            expect((await boxText(page)).split(place.words)).toHaveLength(3);
            await settled(page, { within: 30_000 });
            // The chips above the box: each says its quote's first words, and none is wider than the box.
            const chips = page.locator('[data-composer-reference]');
            expect(await page.locator('[data-composer-reference-words]').allInnerTexts()).toEqual(
              place.token === null ? [] : [place.words, place.words],
            );
            const tops = await chips.evaluateAll(all => all.map(each => Math.round(each.getBoundingClientRect().top)));
            expect(new Set(tops).size, 'two chips share a row, on a phone too').toBeLessThanOrEqual(1);
            for (const chip of await chips.all()) {
              const [inner, outer] = [await chip.boundingBox(), await page.locator(BOX).last().boundingBox()];
              expect((inner?.x ?? 0) + (inner?.width ?? 0)).toBeLessThanOrEqual(
                (outer?.x ?? 0) + (outer?.width ?? 0) + 60,
              );
              expect(inner?.x ?? -1).toBeGreaterThanOrEqual(0);
            }
            await run.shot(page, `${place.name}-quoted-${width}-${scheme}`);
            expect(run.errors).toEqual([]);
          }));
      for (const place of COPIED)
        it(`${place.name} at ${width} px, ${scheme}: copied with its reference where its ferret has no box`, () =>
          scene.open(
            { width, height: 900, scheme },
            async (page, run) => {
              await run.goto(`${place.path}${look}`);
              await settled(page, { within: 30_000 });
              await mark(page, place.words, phone);
              expect(await page.locator(BUTTON).innerText()).toContain('Copy quote');
              await run.shot(page, `${place.name}-marked-${width}-${scheme}`);
              await press(page, phone);
              await page.waitForSelector('[data-page-line="answer"]');
              expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
                `${place.token}\n> ${place.words}`,
              );
              await run.shot(page, `${place.name}-copied-${width}-${scheme}`);
              expect(run.errors).toEqual([]);
            },
            { context: { permissions: ['clipboard-read', 'clipboard-write'] } },
          ));
      for (const place of TO_FERRET)
        it(`${place.name} at ${width} px, ${scheme}: put behind the words of its own ferret, which the name on the line leads to`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`${place.path}${look}`);
            await settled(page, { within: 30_000 });
            console.log(
              `PROBE page ${place.name} ${JSON.stringify((await page.locator('body').innerText()).slice(0, 700))}`,
            );
            await mark(page, place.words, phone);
            // The ferret's name comes from the machine's list, which may arrive a moment after the words are marked: the button follows it.
            const label = await page
              .waitForFunction(
                selector => {
                  const text = document.querySelector<HTMLElement>(selector)?.innerText ?? '';
                  return text.startsWith('Quote to') ? text : false;
                },
                BUTTON,
                { timeout: 20_000 },
              )
              .then(
                handle => handle.jsonValue() as Promise<string>,
                () => page.locator(BUTTON).innerText(),
              );
            expect(label).toBe('Quote to Hadi');
            await run.shot(page, `${place.name}-marked-${width}-${scheme}`);
            await press(page, phone);
            const line = page.locator('[data-page-line="answer"]');
            await line.waitFor({ timeout: 30_000 });
            expect(await line.innerText()).toContain("The quote is in Hadi's message box.");
            await run.shot(page, `${place.name}-said-${width}-${scheme}`);
            // The name is the way to the chat; the quote stands in its box, behind what was there, under its reference.
            await line.getByRole('link', { name: 'Hadi' }).click();
            await page.waitForSelector(BOX, { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            // The ferret's own box may stand under an open item of its agenda (the link leads to its chat, which that item covers).
            const boxes = () => page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)');
            const texts = () =>
              boxes().evaluateAll(all =>
                all.map(node => (node instanceof HTMLTextAreaElement ? node.value : (node as HTMLElement).innerText)),
              );
            for (
              let waited = 0;
              waited < 30_000 && !(await texts()).some(text => text.includes(place.words));
              waited += 500
            )
              await page.waitForTimeout(500);
            const found = (await texts()).find(text => text.includes(place.words)) ?? '';
            expect(found.replaceAll(/\n+/gu, '\n')).toContain(`${place.token}\n> ${place.words}`);
            await run.shot(page, `${place.name}-in-the-box-${width}-${scheme}`);
            expect(run.errors).toEqual([]);
          }));
    }
});
