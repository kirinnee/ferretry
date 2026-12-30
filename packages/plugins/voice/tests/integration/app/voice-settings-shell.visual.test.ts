/**
 * VOICE SETTINGS inside the REAL Settings shell (`fixtures/voice-settings-shell-scene.tsx`): the real app shell over one fake
 * machine, Voice's real tab over fixed fake data, on a phone (390, light). The rule under test is the owner's: lay out by the
 * SETTINGS PANEL's width, so nothing in the panel overflows it and the page does not scroll sideways. No console error.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-settings-shell-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the voice settings scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

type Viewport = { readonly name: string; readonly width: number; readonly height: number; readonly phone: boolean };

const open = async (viewport: Viewport, scheme: 'light' | 'dark', tab: string, query = '') => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
    colorScheme: scheme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${origin}/d/ws/settings/voice/${tab}?theme=studio-${scheme}${query}`);
  try {
    await page.waitForSelector('.fy-settings-page [data-setting-group], .fy-settings-page [data-testid]', {
      timeout: 8_000,
    });
  } catch (error) {
    const seen = (
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 600);
    throw new Error(`the Voice tab ${tab} did not draw: ${String(error)}\n${problems.join('\n')}\nON SCREEN: ${seen}`);
  }
  return { page, problems, close: async () => await context.close() };
};

/** Every visible thing inside the settings panel that sticks out past its right (or left) edge. */
const overflowing = async (page: Page): Promise<readonly string[]> =>
  await page.evaluate(() => {
    const panel = document.querySelector('.fy-settings-page');
    if (panel === null) return ['no panel'];
    const edge = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const element of panel.querySelectorAll<HTMLElement>('*')) {
      if (element.closest('.sr-only') !== null || element.classList.contains('sr-only')) continue;
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (getComputedStyle(element).position === 'absolute' && element.tagName === 'INPUT') continue;
      if (box.right > edge.right + 1 || box.left < edge.left - 1)
        out.push(
          `${element.tagName.toLowerCase()}.${String(element.className).slice(0, 40)} ${Math.round(box.left)}..${Math.round(box.right)} vs ${Math.round(edge.left)}..${Math.round(edge.right)}`,
        );
    }
    return out.slice(0, 8);
  });

const VIEWPORTS: readonly Viewport[] = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1280, height: 900, phone: false },
];

describe('Voice settings in the real Settings shell', () => {
  for (const viewport of VIEWPORTS) {
    for (const scheme of ['light', 'dark'] as const) {
      it(`Voice (this device) fits the panel and draws its engine cards with the one TinyASR card (${viewport.name}, ${scheme})`, async () => {
        const { page, problems, close } = await open(viewport, scheme, 'voice');
        try {
          await page.waitForSelector('.fy-engine-card');
          // Parakeet 110M, the Google engine, the ONE TinyASR card (the pack of the page's language, English) and the browser's voice.
          expect(await page.locator('.fy-engine-card').count()).toBe(4);
          const tiny = page.locator('.fy-engine-card[data-engine^="tinyasr-"]');
          expect(await tiny.count()).toBe(1);
          const words = (await tiny.innerText()).replace(/\s+/gu, ' ');
          expect(words).toContain('Small download, faster on a weak phone.');
          expect(words).toContain('Makes more mistakes and often misses short words.');
          expect(words).toContain('Hears one language at a time.');
          // Pressing it chooses it (a card is a choice); nothing else is chosen for anyone by the page.
          expect(await page.locator('.fy-engine-card[data-selected="true"]').count()).toBe(1);
          expect(await page.locator('#stt-language').count()).toBe(1);
          expect(await overflowing(page), 'nothing sticks out of the panel').toEqual([]);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
            'no sideways scroll',
          ).toBeLessThanOrEqual(0);
          const shots = process.env.FY_VOICE_SHOTS;
          if (shots !== undefined && shots !== '')
            await tiny.screenshot({ path: join(shots, `tinyasr-card-${viewport.name}-${scheme}.png`) });
          expect(problems).toEqual([]);
        } finally {
          await close();
        }
      });
    }
  }
});
