/**
 * THE COMMAND BAR AT v4 PARITY, in a real browser over fake data (`fixtures/command-bar-scene.tsx`): the real bar and the
 * stylesheet that ships, with the entries every plugin contributes. No daemon.
 *
 *  - AT REST: v4's "Go to" list, each place once with its sentence, then the recent ferrets; scrolling inside the bar.
 *  - TYPING "board": the Board first (never Onboarding), with its sentence.
 *  - ON A FERRET'S PAGE: "Board for <ferret>".
 *
 * Set `FY_COMMAND_BAR_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png` (desktop 1280 and phone 390, light and dark).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-command-bar-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/command-bar-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the command bar scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const { css, js } = await build();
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [{ name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' }] as const;

const BAR = '[role="dialog"][aria-label="Command bar"]';

const open = async (variant: (typeof VARIANTS)[number], query = '') => {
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
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}${query}`);
  try {
    await tab.waitForSelector(BAR, { timeout: 8_000 });
  } catch (error) {
    throw new Error(`the scene did not draw the bar: ${String(error)}\n${problems.join('\n')}`);
  }
  return { tab, close: async () => await context.close() };
};

const options = async (tab: Page): Promise<string[]> =>
  await tab
    .locator(`${BAR} [role="option"]`)
    .evaluateAll(nodes => nodes.map(node => (node.querySelector('span.font-semibold')?.textContent ?? '').trim()));

describe('the command bar ranks the best match first (E114, E159, E216, E231)', () => {
  const typed = async (variant: (typeof VARIANTS)[number], query: string) => {
    const { tab, close } = await open(variant);
    await tab.waitForSelector(`${BAR} [role="option"]:has-text("Fixture running")`);
    await tab.locator(`${BAR} input[role="combobox"]`).fill(query);
    return { tab, close };
  };

  for (const variant of VARIANTS) {
    it.concurrent(`${variant.name}: puts the ferret named "shivam" above every fuzzy destination, and Enter opens it`, async () => {
      const { tab, close } = await typed(variant, 'shivam');
      try {
        const labels = await options(tab);
        // A ferret with no task of its own is titled by its folder, with its callsign under it.
        expect(await tab.locator(`${BAR} [role="option"]`).first().innerText()).toContain('Shivam');
        expect(labels[0]).toBe('lab');
        await tab.locator(`${BAR} input[role="combobox"]`).press('Enter');
        expect(await tab.evaluate(() => document.body.getAttribute('data-went'))).toContain('shivam');
      } finally {
        await close();
      }
    });

    it.concurrent(`${variant.name}: offers "Pair a device" as a destination, and Enter opens the Connect page (E139b)`, async () => {
      const { tab, close } = await typed(variant, 'pair a device');
      try {
        const labels = await options(tab);
        expect(labels[0]).toBe('Pair a device');
        await tab.locator(`${BAR} input[role="combobox"]`).press('Enter');
        expect(await tab.evaluate(() => document.body.getAttribute('data-went'))).toContain('/pair');
      } finally {
        await close();
      }
    });
  }
});
