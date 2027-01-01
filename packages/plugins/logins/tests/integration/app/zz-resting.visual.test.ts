import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/logins-settings-scene.tsx', from: import.meta.dir, shots: 'ZZ_RESTING' });
describe('resting cards', () => {
  for (const [width, panel, theme] of [[390, 0, 'light'], [1280, 604, 'dark'], [1280, 0, 'light']] as const)
    it(`${String(width)} ${String(panel)} ${theme}`, () =>
      scene.open({ width, scheme: theme }, async (page, run) => {
        await run.goto(`/?theme=studio-${theme}&view=resting${panel === 0 ? '' : `&panel=${String(panel)}`}`);
        await page.locator('[data-login-card-wrap="claude-rest-a"]').waitFor({ state: 'visible' });
        await settled(page);
        const seen = await page.evaluate(() => [...document.querySelectorAll('[data-login-card-wrap^="claude-rest"]')].map(card => ({ text: (card as HTMLElement).innerText.replaceAll('\n', ' | '), cut: [...card.querySelectorAll('.fy-lg-meter__words')].map(el => el.scrollWidth > el.clientWidth) })));
        console.log(`CARDS ${String(width)}/${String(panel)}: ${JSON.stringify(seen)} side ${String(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))}`);
        await run.shot(page, `resting-${String(width)}-${String(panel)}-${theme}`);
        expect(run.errors).toEqual([]);
      }));
});
