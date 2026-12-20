/**
 * "Copy settings to…" in a real browser (Projects design, "Same project elsewhere"): the REAL dialog, the "waiting for you"
 * card and the project row over a scripted daemon (fake names, no network), at 390 and 1280, light and dark, in the default look
 * (Studio) and in the two roundest looks (Gen Z, Neumorphism), asserting the round-safe rule and no sideways scroll.
 *
 *   dialog   pick a machine (one is away); what goes; what is left out and why; the account is not copied
 *   sent     the same after Send: "It waits there for you to confirm."
 *   waiting  the other machine's card: who it is from, the changes line by line, Apply and Discard
 *   row      a project row with its machine chips and the "Copy settings to…" button
 *
 * Set `FY_COPY_SETTINGS_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { describeRoundMisses, roundSafeMisses, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_COPY_SETTINGS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-copy-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/copy-settings-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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

const LOOKS = [
  { style: 'studio', palette: 'studio' },
  { style: 'genz', palette: 'vaporwave' },
  { style: 'neumorphism', palette: 'afterglow' },
] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;

const STATES: readonly {
  name: string;
  query: string;
  act?: (page: Page) => Promise<void>;
  waitFor: string;
  check: (page: Page) => Promise<void>;
}[] = [
  {
    name: 'invalid',
    query: 'view=invalid',
    act: async page => {
      await page.waitForSelector('[data-copy-settings-left-out]');
      await page.click('[data-copy-settings-target="box"] input');
    },
    waitFor: '[data-copy-settings-left-out]',
    check: async page => {
      expect(await page.locator('[data-copy-settings-left-out]').innerText()).toContain('project settings schema');
      expect(await page.locator('[data-copy-settings-file]').innerText()).toBe('Loop and review rules');
      expect(await page.locator('[data-copy-settings-send]').isDisabled()).toBe(false);
      expect(await page.locator('[data-copy-settings-sheet]').innerText()).not.toContain('Reading');
    },
  },
  {
    name: 'malformed',
    query: 'view=malformed',
    waitFor: '[data-settings-proposal-file-error]',
    check: async page => {
      expect(await page.locator('[data-settings-proposal] h2').innerText()).toContain('waiting for you');
      expect(await page.locator('[data-settings-proposal-file="projects"]').innerText()).toContain('Cannot apply');
      expect(await page.locator('[data-settings-proposal-file="loop-projects"]').innerText()).toContain('rounds: 2');
      expect(await page.locator('[data-settings-proposal-read-again]').isEnabled()).toBe(true);
      expect(await page.locator('[data-settings-proposal-discard]').isEnabled()).toBe(true);
      expect(await page.locator('[data-settings-proposal-apply]').innerText()).toBe('Apply available files');
    },
  },
  {
    name: 'refused',
    query: 'view=refused',
    act: async page => {
      await page.waitForSelector('[data-settings-proposal-apply]');
      await page.click('[data-settings-proposal-apply]');
    },
    waitFor: '[data-settings-proposal] [role="status"]',
    check: async page => {
      expect(await page.locator('[data-settings-proposal]').innerText()).toContain(
        'The file changed since it was read.',
      );
      expect(await page.locator('[data-settings-proposal-read-again]').innerText()).toBe('Read again');
      expect(await page.locator('[data-diff="del"]').allTextContents()).not.toContain('- setup:');
    },
  },
  {
    name: 'dialog',
    query: 'view=dialog',
    waitFor: '[data-copy-settings-left-out]',
    check: async page => {
      expect(await page.locator('[data-copy-settings-target]').count()).toBe(3);
      expect(await page.locator('[data-copy-settings-target="tablet"]').innerText()).toContain(
        'tablet is not answering',
      );
      expect(await page.locator('[data-copy-settings-file]').count()).toBe(1);
      expect(await page.locator('[data-copy-settings-left-out]').innerText()).toContain('Loop and review rules');
      expect(await page.locator('[data-copy-settings-sheet]').innerText()).not.toContain('ghp_');
      expect(await page.locator('[data-copy-settings-send]').isDisabled(), 'no machine chosen yet').toBe(true);
    },
  },
  {
    name: 'sent',
    query: 'view=dialog',
    act: async page => {
      await page.waitForSelector('[data-copy-settings-file]');
      await page.click('[data-copy-settings-target="box"] input');
      await page.click('[data-copy-settings-send]');
    },
    waitFor: '[data-copy-settings-sent]',
    check: async page => {
      expect(await page.locator('[data-copy-settings-sent]').innerText()).toContain('Sent to box.');
    },
  },
  {
    name: 'waiting',
    query: 'view=waiting',
    waitFor: '[data-settings-proposal-file]',
    check: async page => {
      expect(await page.locator('[data-settings-proposal] h2').innerText()).toBe(
        'Settings from laptop, waiting for you',
      );
      expect(await page.locator('[data-diff="add"]').count()).toBeGreaterThan(0);
      expect(await page.locator('[data-settings-proposal-apply]').count()).toBe(1);
      expect(await page.locator('[data-settings-proposal-discard]').count()).toBe(1);
    },
  },
  {
    name: 'row',
    query: 'view=row',
    waitFor: '[data-copy-settings-row]',
    check: async page => {
      expect(await page.locator('[data-machine-chip]').count()).toBe(3);
      const box = await page.locator('[data-copy-settings-row]').boundingBox();
      expect(box?.height ?? 0, 'a tap target').toBeGreaterThanOrEqual(36);
    },
  },
];

for (const look of LOOKS)
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      describe(`copy settings: ${look.style} ${viewport.name} ${scheme}`, () => {
        for (const state of STATES)
          it(state.name, async () => {
            const context = await browser.newContext({
              viewport: { width: viewport.width, height: viewport.height },
              deviceScaleFactor: viewport.phone ? 2 : 1,
              hasTouch: viewport.phone,
              isMobile: viewport.phone,
              colorScheme: scheme,
              reducedMotion: 'reduce',
            });
            try {
              const origin = server?.url.origin ?? '';
              await context.route('**/*', async route =>
                new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
              );
              const page = await context.newPage();
              await page.goto(`${origin}/?theme=${look.palette}-${scheme}&${state.query}`);
              await page.evaluate(style => document.documentElement.setAttribute('data-style', style), look.style);
              await page.waitForSelector('[data-scene-ready]');
              await page.evaluate(async () => await document.fonts.ready);
              await state.act?.(page);
              await page.waitForSelector(state.waitFor);
              await page.waitForTimeout(400);
              if (shotsDir !== '')
                await page.screenshot({
                  path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}.png`),
                  fullPage: true,
                });
              await state.check(page);
              const misses = await roundSafeMisses(page);
              expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
              const overflow = await page.evaluate(
                () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
              );
              expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
            } finally {
              await context.close();
            }
          });
      });
