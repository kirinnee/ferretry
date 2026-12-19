/**
 * SIMPLE MODE'S SETTINGS in a real browser over fake data (`fixtures/settings-shell-scene.tsx`, `?simple=on`): the real shell over one
 * fake machine whose tabs are the real declarations of every shipped plugin. A machine in simple mode runs only the core and the chat
 * set, and Terminals and Connections (chat-set members that say `simpleModeUi: 'hidden'`) draw no tab; with simple mode off the same
 * shell lists them. No daemon, no network, everything on screen is fake.
 *
 * Set `FY_SIMPLE_MODE_SHOTS_DIR` to keep `<viewport>-<mode>.png` (laptop 1280 and phone 390, light and dark, simple and not).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SIMPLE_MODE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-simple-mode-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/settings-shell-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the settings shell scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;

type Variant = (typeof VARIANTS)[number];

const open = async (variant: Variant, path: string) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}${path}${path.includes('?') ? '&' : '?'}theme=studio-${variant.scheme}`);
  try {
    await tab.waitForSelector('nav[aria-label="Plugin settings"] .fy-tab-group', { timeout: 8_000 });
  } catch (error) {
    const seen = (
      await tab
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 600);
    throw new Error(
      `the scene did not draw the settings list: ${String(error)}\n${problems.join('\n')}\nON SCREEN: ${seen}`,
    );
  }
  return { tab, problems, close: async () => await context.close() };
};

/** Every tab link the settings list draws, by its label. The phone's collapsed groups are opened first. */
const labels = async (tab: Page): Promise<readonly string[]> => {
  await tab.evaluate(() => {
    for (const details of document.querySelectorAll<HTMLDetailsElement>('nav[aria-label="Plugin settings"] details'))
      details.open = true;
  });
  return await tab.locator('nav[aria-label="Plugin settings"] a').allInnerTexts();
};

describe('Settings in simple mode', () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: no Terminals, Ferret limits or Connection tab; the chat set's own tabs stay`, async () => {
      const { tab, problems, close } = await open(variant, '/d/ws/settings?simple=on');
      try {
        const seen = (await labels(tab)).map(label => label.trim());
        for (const hidden of ['Terminals', 'Ferret limits', 'Connection'])
          expect(seen, `${hidden} is not offered`).not.toContain(hidden);
        // What a chat needs stays (the real tabs of the chat set, with fake bodies).
        expect(seen).toContain('Runtimes');
        expect(seen.length).toBeGreaterThan(3);
        expect(problems).toEqual([]);
        if (variant.phone) await tab.setViewportSize({ width: variant.width, height: 1_400 });
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-simple.png`) });
      } finally {
        await close();
      }
    });

    it(`${variant.name}: simple mode off lists them again`, async () => {
      const { tab, close } = await open(variant, '/d/ws/settings');
      try {
        const seen = (await labels(tab)).map(label => label.trim());
        for (const shown of ['Terminals', 'Ferret limits', 'Connection'])
          expect(seen, `${shown} is offered`).toContain(shown);
        if (variant.phone) await tab.setViewportSize({ width: variant.width, height: 1_800 });
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-normal.png`) });
      } finally {
        await close();
      }
    });
  }
});
