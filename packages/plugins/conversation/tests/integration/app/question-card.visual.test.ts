import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
const SHOTS = process.env.FY_QC_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-question-card-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/question-card-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (SHOTS !== '') await mkdir(SHOTS, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const cells = [
  { w: 390, h: 844, phone: true, scheme: 'light' },
  { w: 390, h: 844, phone: true, scheme: 'dark' },
  { w: 1280, h: 800, phone: false, scheme: 'light' },
  { w: 1280, h: 800, phone: false, scheme: 'dark' },
] as const;

let shape = 'codex';
const open = async (cell: (typeof cells)[number], state: string, body: (tab: Page) => Promise<void>) => {
  const context = await browser.newContext({
    viewport: { width: cell.w, height: cell.h },
    colorScheme: cell.scheme,
    deviceScaleFactor: cell.phone ? 2 : 1,
    isMobile: cell.phone,
    hasTouch: cell.phone,
  });
  try {
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto(`${origin}/?state=${state}&shape=${shape}&theme=studio-${cell.scheme}`);
    await tab.waitForSelector('.fy-question-card');
    await body(tab);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const shot = async (tab: Page, name: string) => {
  if (SHOTS !== '') await tab.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const calls = (tab: Page) => tab.evaluate(() => (window as unknown as { __calls: string[] }).__calls);

describe('late picture and one answer (real SessionChatPage, Claude pane shape)', () => {
  for (const cell of cells.filter(each => each.scheme === 'light')) {
    it(`1 s after the press Submit is enabled and full colour; one click sends exactly one answer, No (${cell.w})`, async () => {
      shape = 'claude';
      await open(cell, 'open', async tab => {
        await tab.locator('.fy-question-card-choice').nth(1).click();
        await tab.locator('.fy-question-form').waitFor();
        await tab.waitForTimeout(1000);
        const submit = tab.locator('.fy-question-submit');
        expect(await submit.isEnabled()).toBe(true);
        const look = await submit.evaluate(element => {
          const style = getComputedStyle(element);
          return { opacity: style.opacity, disabled: (element as HTMLButtonElement).disabled, ariaDisabled: element.getAttribute('aria-disabled') };
        });
        expect(look).toEqual({ opacity: '1', disabled: false, ariaDisabled: null });
        const chevron = await tab.locator('.fy-question-drawer-line svg').first().evaluate(element => getComputedStyle(element).transform);
        console.log('LATE', cell.w, JSON.stringify(look), 'chevron', chevron);
        await shot(tab, `late-picked-no-${cell.w}-light`);
        await submit.click();
        await tab.waitForFunction(() => (window as unknown as { __bodies: unknown[] }).__bodies.length >= 1);
        await tab.waitForTimeout(500);
        const bodies = await tab.evaluate(() => (window as unknown as { __bodies: unknown[] }).__bodies);
        console.log('BODIES', cell.w, JSON.stringify(bodies));
        expect(bodies).toHaveLength(1);
        expect(JSON.stringify(bodies[0])).toContain('"labels":["No"]');
      });
    });
  }
});

describe('the chat question card (real SessionChatPage)', () => {
  for (const which of ['codex', 'claude'])
  for (const cell of cells) {
    const tag = `${which}-${cell.w}-${cell.scheme}`;
    it(`open card, press on No, answered, no control (${tag})`, async () => {
      shape = which;
      await open(cell, 'open', async tab => {
        const choices = tab.locator('.fy-question-card-choice');
        expect(await choices.count()).toBe(3);
        for (const index of [0, 1, 2])
          expect((await choices.nth(index).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(await tab.locator('.fy-question-card-hint').count()).toBe(0);
        await shot(tab, `open-${tag}`);
        await choices.nth(1).click();
        await tab.locator('.fy-question-form').waitFor();
        expect(await tab.locator('.fy-question-drawer-line').getAttribute('aria-expanded')).toBe('true');
        const picked = await tab.evaluate(() =>
          [...document.querySelectorAll<HTMLInputElement>('.fy-question-form input')].map(input => input.checked),
        );
        expect(picked).toEqual([false, true, false, false]);
        expect(await tab.evaluate(() => document.activeElement?.closest('.fy-question-form') !== null)).toBe(true);
        expect(await tab.locator('.fy-question-submit').isEnabled()).toBe(true);
        expect((await calls(tab)).filter(route => route.includes('/answer'))).toEqual([]);
        await shot(tab, `picked-no-${tag}`);
      });
      // HOLD the key on the card's own button for 2 s (focus is on the button when the key goes down; the pick moves focus to
      // the radio and the auto-repeat of the same key follows it): nothing is sent, the form stays open, No stays picked.
      for (const key of ['Enter', ' ']) {
        await open(cell, 'open', async tab => {
          await tab.locator('.fy-question-card-choice').nth(1).focus();
          for (let beat = 0; beat < 10; beat += 1) {
            await tab.keyboard.down(key);
            await tab.waitForTimeout(200);
          }
          await tab.keyboard.up(key);
          expect((await calls(tab)).filter(route => route.includes('/answer'))).toEqual([]);
          expect(await tab.locator('.fy-question-form').count()).toBe(1);
          const still = await tab.evaluate(() =>
            [...document.querySelectorAll<HTMLInputElement>('.fy-question-form input')].map(input => input.checked),
          );
          expect(still).toEqual([false, true, false, false]);
          if (key === 'Enter') await shot(tab, `held-enter-${tag}`);
        });
      }
      await open(cell, 'answered', async tab => {
        expect(await tab.locator('.fy-question-card-choice').count()).toBe(0);
        await shot(tab, `answered-${tag}`);
      });
      await open(cell, 'nocontrol', async tab => {
        expect(await tab.locator('.fy-question-card-choice').count()).toBe(0);
        await shot(tab, `no-control-${tag}`);
      });
    });
  }
});
