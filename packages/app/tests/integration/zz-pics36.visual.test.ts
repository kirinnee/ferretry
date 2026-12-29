/** THROWAWAY (never merged): the bottom that allows, walked in Chrome over the scene. */
import { beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(500_000);
const out = '/home/kirin/runs/marcell-pics38';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
let origin = '';
beforeAll(async () => { origin = sceneHost.origin(); await mkdir(out, { recursive: true }); }, 400_000);
for (const [width, height] of [[390, 660], [390, 844], [1280, 900]] as const)
  for (const kind of ['gh-while', 'permission', 'cards-pick'] as const)
    it(`${kind} ${width}x${height}`, async () => {
      const phone = width === 390;
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
      const tab = await context.newPage();
      const name = `${kind}-${width}x${height}`;
      const say = (what: string, value: unknown) => console.log(`PIC ${name} ${what} ${JSON.stringify(value)}`);
      const posts = () => tab.evaluate(() => (window as unknown as { __fakeRequests: string[] }).__fakeRequests.filter(each => each.startsWith('POST') && each.includes('agenda')));
      const look = () => tab.evaluate(() => { const box = (e: Element | null | undefined) => { const r = e?.getBoundingClientRect(); return r === undefined ? null : [Math.round(r.top), Math.round(r.bottom)]; }; return {
        answers: [...document.querySelectorAll<HTMLButtonElement>('[data-answer]')].map(b => [b.textContent, b.disabled, ...(box(b) ?? [])]),
        line: [document.querySelector('[data-read-first]')?.textContent, document.querySelector('[data-read-first]')?.getAttribute('data-note-line')],
        text: box(document.querySelector('[data-read-to-end]')), dock: box(document.querySelector('.fy-ask-reply')), sheet: box(document.querySelector('.fy-ask-sheet')) }; });
      await tab.goto(`${origin}/d/ws/agenda/zoe/A1?asks=1&cards=${kind}&theme=studio-dark`);
      await tab.waitForSelector(kind === 'cards-pick' ? '[data-form-field="pick"]' : '[data-answer]', { timeout: 60_000 });
      await tab.screenshot({ path: `${out}/${name}-first.png` });
      say('first', await look());
      await tab.waitForTimeout(1_500); await settled(tab, { within: 20_000 }).catch(() => undefined);
      say('stood', await look());
      if (kind === 'cards-pick') {
        await tab.locator('[data-form-field="pick"] label').nth(1).click(); await tab.waitForTimeout(300);
        await tab.locator('[data-form-field="pick"] label').nth(3).scrollIntoViewIfNeeded();
        await tab.screenshot({ path: `${out}/${name}-picked.png` });
        expect(await posts()).toEqual([]);
        await tab.locator(':is(textarea, [contenteditable="true"], [role="textbox"]):visible').last().fill('Only in the morning.');
        const send = tab.locator('button:visible[aria-label^="Send"], button:visible[title^="Send"]').last(); if (await send.count() === 0) say('buttons', await tab.evaluate(() => [...document.querySelectorAll('button')].slice(-8).map(b => b.outerHTML.slice(0, 160)))); await send.click({ timeout: 10_000 });
        await tab.waitForTimeout(800); say('sent', await posts());
      } else {
        const yes = tab.locator('[data-answer]').first();
        if (await yes.isDisabled()) { await tab.locator('[data-read-first]').click(); await tab.waitForTimeout(1_500); say('led', await look()); }
        const at = await look();
        expect(await yes.isDisabled(), 'the yes comes free once its end was seen').toBe(false);
        expect(at.text?.[1] ?? 9_999, 'nothing covers the end of the text').toBeLessThanOrEqual(at.dock?.[0] ?? 0);
        await tab.screenshot({ path: `${out}/${name}-free.png` });
        // The box grows under the finger: Enter and the moved row send nothing.
        await tab.waitForTimeout(800);
        const area = tab.locator(':is(textarea, [contenteditable="true"], [role="textbox"]):visible').last();
        await area.fill('one\ntwo\nthree\nfour'); await tab.waitForTimeout(60);
        await yes.click({ timeout: 10_000, force: true, noWaitAfter: true });
        await tab.waitForTimeout(300); say('moved', { posts: await posts(), ...(await look()) });
        await tab.screenshot({ path: `${out}/${name}-moved.png` });
        expect(await posts(), 'a press on a row that moved is none').toEqual([]);
        await area.fill(''); await tab.waitForTimeout(1_200); await yes.click(); await tab.waitForTimeout(800);
        say('pressed', { posts: await posts(), words: (await tab.locator('[data-ask-page]').innerText()).slice(-260) });
        expect((await posts()).length, 'a quiet press counts').toBeGreaterThan(0);
      }
      await context.close();
    });
