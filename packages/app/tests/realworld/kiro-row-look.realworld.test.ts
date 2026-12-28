/** THROWAWAY look (not for merge): the Kiro row of the sign-in page in real Chrome at 390, pressed. Made-up values only. */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled as pageSettledInTime, sharedChromium, visualScene } from '../support/browser/index.ts';
import { MACHINE_A, pairLinkOf } from '../integration/fixtures/onboarding-e2e-daemon.ts';
import { IDLE_FRAME_MS, loadAware } from '../integration/fixtures/onboarding-e2e-support.ts';

setDefaultTimeout(240_000);
const scene = new URL('../integration/fixtures/onboarding-e2e-scene.tsx', import.meta.url).pathname;
const dir = process.env.FY_KIRO_SHOTS_DIR ?? '';
const sceneHost = visualScene({ entry: scene });
let origin = '';
beforeAll(async () => {
  origin = sceneHost.origin();
  if (dir !== '') await mkdir(dir, { recursive: true });
}, 120_000);

const say = async (line: string): Promise<void> => {
  console.log(`KIROLOOK ${line.slice(0, 200)}`);
  if (dir !== '') await appendFile(`${dir}/notes.txt`, `${line}\n`);
};
const settle = async (tab: Page): Promise<void> => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await tab.waitForLoadState('load');
      await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await tab.clock.fastForward(600);
      await pageSettledInTime(tab);
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 700));
    }
  }
};
const page = (tab: Page): Promise<string> =>
  tab.evaluate(() => {
    const q = (s: string) => document.querySelector(s);
    const keys = [...document.querySelectorAll('[data-sign-in-keys],[data-sign-in-way],[data-add-login-tools],[data-add-login-form],[data-choice]')].map(
      e => [...e.attributes].filter(a => a.name.startsWith('data-')).map(a => `${a.name}=${a.value}`).join(','),
    );
    const h = q('h1,h2');
    return `h="${h?.textContent?.slice(0, 60) ?? ''}" path=${location.pathname}${location.search.slice(0, 60)} marks=${keys.slice(0, 14).join(' | ')}`;
  });

describe('Kiro row look', () => {
  it('390 dark: tick Kiro only, reach the sign-in page, press Add a key', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: 'dark',
      deviceScaleFactor: 1,
      hasTouch: true,
      isMobile: true,
    });
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    await tab.clock.install();
    tab.setDefaultTimeout(loadAware(60_000, IDLE_FRAME_MS));
    let n = 0;
    const shot = async (name: string): Promise<void> => {
      if (dir === '') return;
      await new Promise(resolve => setTimeout(resolve, 400));
      n += 1;
      await tab.screenshot({ path: `${dir}/kiro-390-${n}-${name}.jpg`, type: 'jpeg', quality: 78 });
    };
    await tab.goto(`${origin}/pair?theme=studio-dark&latency=0`);
    await tab.waitForSelector('[data-slot="nav"], [data-slot="bottom"], .fy-main');
    await tab.evaluate(() => {
      history.pushState(null, '', '/');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await tab.waitForSelector('[data-pairing-stage="browse"]');
    await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_A, origin));
    await settle(tab);
    await tab.locator('[data-step-next]').click();
    await tab.locator('[data-pairing-stage="confirm"]').waitFor();
    await settle(tab);
    await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();
    await tab.waitForURL(/\/onboarding\/setup/u);
    await tab.waitForSelector('[data-step-page]', { state: 'attached' });
    await settle(tab);
    await say(`after pairing: ${await page(tab)}`);
    await shot('first-page');
    // Walk: until Kiro's tick box is there, then tick Kiro only.
    for (let i = 0; i < 4 && (await tab.locator('[data-choice="kiro"]').count()) === 0; i += 1) {
      const go = tab.locator('[data-express-go="else"]');
      if ((await go.count()) > 0) await go.click();
      else await tab.locator('[data-step-next]').click();
      await settle(tab);
      await say(`walk ${i}: ${await page(tab)}`);
    }
    await shot('agents');
    for (const key of ['claude-code', 'codex', 'antigravity', 'opencode', 'ferretry-free', 'ferretry-strict']) {
      const box = tab.locator(`[data-choice="${key}"] input`);
      if ((await box.count()) > 0 && (await box.isChecked())) await tab.locator(`[data-choice="${key}"]`).click();
    }
    const kiro = tab.locator('[data-choice="kiro"] input');
    if (!(await kiro.isChecked())) await tab.locator('[data-choice="kiro"]').click();
    await say(`ticked: kiro=${await kiro.isChecked()}`);
    await shot('kiro-ticked');
    for (let i = 0; i < 6 && (await tab.locator('[data-sign-in-way="key"], [data-sign-in-keys]').count()) === 0; i += 1) {
      await tab.locator('[data-step-next]').click();
      await settle(tab);
      await say(`next ${i}: ${await page(tab)}`);
      await shot(`next-${i}`);
    }
    await say(`on the sign-in page: ${await page(tab)}`);
    await shot('sign-in-row');
    const press = tab.locator('[data-sign-in-way="key"]');
    await say(`add-a-key buttons: ${await press.count()}`);
    await press.first().click();
    await settle(tab);
    await new Promise(resolve => setTimeout(resolve, 800));
    await settle(tab);
    const holder = tab.locator('[data-sign-in-keys="kiro"]');
    const inner = await tab.evaluate(() => {
      const h = document.querySelector('[data-sign-in-keys="kiro"]');
      return h === null ? 'NO PLACE' : `place text="${(h.textContent ?? '').replace(/\s+/gu, ' ').slice(0, 160)}" kids=${h.querySelectorAll('*').length} tiles=${h.querySelectorAll('[data-add-login-tools]').length} forms=${h.querySelectorAll('[data-add-login-form]').length} fields=${h.querySelectorAll('[data-add-login-key]').length}`;
    });
    await say(`after press: ${inner}`);
    await say(`after press page: ${await page(tab)}`);
    await shot('pressed');
    expect(await holder.count(), 'the place for the keys panel stands').toBe(1);
    await context.close();
  });
});
