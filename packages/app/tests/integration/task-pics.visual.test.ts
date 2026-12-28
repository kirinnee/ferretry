import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(200_000);
const DIR = process.env.FY_TASK_SHOTS_DIR ?? '/tmp/none';
const scene = visualScene({ entry: 'fixtures/task-scene.tsx', from: import.meta.dir, shots: 'TASK' });
const look = (mode: string) => `style=paint&palette=watercolour&mode=${mode}`;
const say = (name: string, value: unknown) => { mkdirSync(DIR, { recursive: true }); writeFileSync(`${DIR}/${name}.json`, JSON.stringify(value, null, 1)); console.log(name, JSON.stringify(value)); };
describe('pictures', () => {
  for (const width of [1280, 390] as const)
    for (const mode of ['light', 'dark'] as const)
      it(`${width} ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          const at = `${width}-${mode}`;
          const step = async (name: string, act: () => Promise<unknown>) => {
            try { await act(); } catch (error) { say(`miss-${at}-${name}`, { error: String(error).slice(0, 400), url: page.url(), text: (await page.locator('body').innerText()).slice(0, 1500), errors: run.errors }); }
            await settled(page).catch(() => undefined);
            await run.shot(page, `${at}-${name}`);
          };
          await run.goto(`/d/ws/ferrets/zoe/chat?${look(mode)}`);
          await step('0-chat', () => page.getByText('I start with the poster').waitFor({ timeout: 60_000 }));
          await step('1-reference', async () => { await page.locator('a[data-fy-reference]', { hasText: 'F21' }).first().click({ timeout: 20_000 }); await page.locator('.fy-board-detail__title').first().waitFor({ timeout: 20_000 }); await page.waitForTimeout(800); });
          say(`${at}-after-reference`, { url: page.url(), tabs: await page.locator('[data-phone-chip]').allInnerTexts(), mode: await page.locator('.fy-board-detail').first().getAttribute('data-mode').catch(() => null) });
          if (width === 390) await step('2-back', async () => { await page.locator('.fy-board-detail__close').first().click({ timeout: 10_000 }); await page.getByText('I start with the poster').waitFor({ timeout: 20_000 }); });
          // the Tasks panel
          await run.goto(`/d/ws/ferrets/zoe/chat?${look(mode)}`);
          await page.getByText('I start with the poster').waitFor({ timeout: 60_000 }).catch(() => undefined);
          await step('3-tasks', async () => {
            if (width === 1280 && (await page.locator('[data-side-toggle], [aria-controls*="side"]').count()) > 0 && (await page.locator('[data-ferret-side]').count()) === 0) await page.locator('[data-side-toggle], [aria-controls*="side"]').first().click();
            await page.locator('[data-new-tab], [aria-label^="New tab"], [aria-label^="Open a"]').first().click({ timeout: 10_000 });
            await page.getByText('Tasks', { exact: true }).last().click({ timeout: 10_000 });
            await page.locator('[data-task="F23"]').first().waitFor({ timeout: 20_000 });
          });
          const measure = await page.evaluate(() => [...document.querySelectorAll('[data-task="F23"] .fy-board-card__meta')].map(meta => { const m = meta.getBoundingClientRect(); const pill = meta.querySelector('[data-seg="kind"]')?.getBoundingClientRect(); return { meta: [m.top, m.bottom], pill: pill && [pill.top, pill.bottom] }; }));
          say(`${at}-row`, measure);
          await run.shot(page.locator('[data-task="F23"]').first(), `${at}-4-row`).catch(() => undefined);
          await step('5-from-tasks', async () => { await page.locator('[data-task="F22"] a').first().click({ timeout: 10_000 }); await page.locator('.fy-board-detail__title').first().waitFor({ timeout: 20_000 }); await page.waitForTimeout(800); });
          say(`${at}-after-tasks`, { url: page.url(), tabs: await page.locator('[data-phone-chip]').allInnerTexts() });
          // the Board: Back keeps the scroll place
          await run.goto(`/d/ws/board?view=list&${look(mode)}`);
          await step('6-board', async () => { await page.locator('[data-task="F120"]').first().waitFor({ timeout: 30_000 }); });
          const top = () => page.evaluate(() => document.querySelector('.fy-board')?.scrollTop ?? -1);
          await step('7-board-press', async () => { await page.locator('[data-task="F120"]').first().scrollIntoViewIfNeeded(); await page.evaluate(() => document.querySelector('.fy-board')?.scrollBy(0, 150)); await page.waitForTimeout(400); say(`${at}-board-scroll-before`, await top()); await page.locator('[data-task="F120"] a').first().click({ timeout: 10_000 }); await page.locator('.fy-board-detail__title').first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(800); });
          say(`${at}-board-pressed`, { url: page.url() });
          await page.goBack(); await page.waitForTimeout(1500);
          await step('8-board-back', async () => { await page.locator('[data-task="F120"]').first().waitFor({ timeout: 20_000 }); });
          say(`${at}-board-scroll-after`, { top: await top(), url: page.url(), errors: run.errors });
        }));
});
