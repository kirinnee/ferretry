/**
 * B5-19 S11 in a real browser: a project's Settings screen and the "finish setting up" banner on its page. The REAL screens
 * over a scripted daemon (fake names, no network), at 390 and 1280, light and dark, in the default look (Studio) and in the two
 * roundest looks (Gen Z, Neumorphism), asserting the round-safe rule and no sideways scroll in each state.
 *
 *   settings        every section (a desktop draws them all; a phone folds each to one line)
 *   phone-open      390 only: the Defaults section opened from its summary
 *   rename-refused  a name typed and saved, the daemon refusing: its sentence beside Save, the typed name kept
 *   remove-ask      Remove asks first and says what stays
 *   banner          the project page of a project that was never through its steps
 *
 * Set `FY_PROJECT_SETTINGS_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { describeRoundMisses, roundSafeMisses, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PROJECT_SETTINGS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-project-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-settings-scene.tsx'],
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

/** Opens a section on a phone (a desktop already shows it). */
const open = async (page: Page, phone: boolean, id: string): Promise<void> => {
  if (phone) await page.click(`[data-settings-toggle="${id}"]`);
};

const STATES: readonly {
  name: string;
  query: string;
  phoneOnly?: boolean;
  act?: (page: Page, phone: boolean) => Promise<void>;
  waitFor: (phone: boolean) => string;
  check: (page: Page, phone: boolean) => Promise<void>;
}[] = [
  {
    name: 'settings',
    query: 'view=settings&setup=done',
    waitFor: phone => (phone ? '[data-settings-summary="defaults"]' : '[data-defaults-runtime] button'),
    check: async (page, phone) => {
      expect(await page.locator('[data-settings-section]').count()).toBe(13);
      for (const id of ['loops', 'tools', 'pulls', 'board'])
        expect(await page.locator(`[data-settings-section="${id}"]`).count(), `the ${id} file panel`).toBe(1);
      expect(await page.locator('[data-settings-section="archive"]').count(), 'the archive section').toBe(1);
      expect(await page.locator('[data-settings-section="merging"]').count(), 'the merge-consent section').toBe(1);
      expect(await page.locator('[data-settings-section="browser"]').count(), 'the home-profile section').toBe(1);
      if (phone) {
        expect(await page.locator('[data-settings-summary="repos"]').innerText()).toBe('3 repos');
        expect(await page.locator('[data-settings-name]').count(), 'folded: no body').toBe(0);
      } else {
        expect(await page.locator('[data-settings-name]').count()).toBe(1);
        await page.waitForSelector('[data-github-accounts]');
      }
    },
  },
  {
    name: 'domain-files',
    query: 'view=settings&setup=done',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="pulls"]' : '[data-domain-panel="pulls"]');
      await open(page, phone, 'pulls');
    },
    waitFor: () => '[data-domain-summary="pulls"]',
    check: async page => {
      expect(await page.locator('[data-domain-summary="pulls"]').innerText()).toBe(
        'Watching. Alerts: CI failed, approved. You chose this.',
      );
      expect(await page.locator('[data-domain-file="pulls"]').innerText()).toContain('pulls.yaml');
      expect(await page.locator('[data-domain-editor="screen"]').count(), 'the owner’s screen is linked').toBe(1);
      expect(await page.locator('[data-domain-files-gap]').count(), 'the domains with no file are named').toBe(1);
    },
  },
  {
    name: 'tools-panel',
    query: 'view=settings&setup=done',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="tools"]' : '[data-domain-panel="tools"]');
      await open(page, phone, 'tools');
    },
    waitFor: () => '[data-domain-summary="tools"]',
    check: async page => {
      expect(await page.locator('[data-domain-summary="tools"]').innerText()).toBe('Installed: aws · work, gh · fake.');
      expect(await page.locator('[data-domain-file="tools"]').innerText()).toContain('tool-installs');
      expect(await page.locator('[data-domain-files-gap]').innerText()).toContain('shared catalog');
    },
  },
  {
    name: 'broken-file',
    query: 'view=settings&setup=done&loops=broken',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="loops"]' : '[data-domain-panel="loops"]');
      await open(page, phone, 'loops');
    },
    waitFor: () => '[data-domain-summary="loops"]',
    check: async page => {
      const line = await page.locator('[data-domain-summary="loops"]').innerText();
      expect(line).toContain('run.minutes must be a number of minutes');
      expect(line).toContain('last good version stays in effect');
      expect(await page.locator('[data-domain-summary="loops"]').getAttribute('data-domain-tone')).toBe('attention');
    },
  },
  {
    name: 'read-only-device',
    query: 'view=settings&setup=done&grants=read',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="pulls"]' : '[data-domain-panel="pulls"]');
      await open(page, phone, 'pulls');
    },
    waitFor: () => '[data-domain-read-only="pulls"]',
    check: async page => {
      expect(await page.locator('[data-domain-editor="screen"]').count(), 'no change link').toBe(0);
      expect(await page.locator('[data-domain-read-only="pulls"]').innerText()).toContain('not change it');
      expect(await page.locator('[role="switch"]').count(), 'no enabled board switch').toBe(0);
    },
  },
  {
    name: 'home-profile',
    query: 'view=settings&setup=done',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="browser"]' : '[data-home-profile] button');
      await open(page, phone, 'browser');
    },
    waitFor: () => '[data-home-profile] button',
    check: async page => {
      expect(await page.locator('[data-home-profile-sentence]').innerText()).toBe(
        'Ferrets in this project sign in from this profile.',
      );
      expect(await page.locator('[data-home-profile] button').first().innerText()).toContain('work');
      expect(await page.locator('[data-save="browser"]').count()).toBe(1);
    },
  },
  {
    name: 'repo-order',
    query: 'view=settings&setup=done',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="repos"]' : '[data-repo-order]');
      await open(page, phone, 'repos');
      await page.waitForSelector('[data-repo-order-row]');
      // The first repo moves down one place: the list follows the daemon's answer.
      await page.click('[data-repo-order-down]');
    },
    waitFor: () => '[data-repo-order-row]:nth-child(1)[data-repo-order-row="fake-org/nitroso.docs"]',
    check: async page => {
      const rows = await page
        .locator('[data-repo-order-row]')
        .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-repo-order-row')));
      expect(rows).toEqual(['fake-org/nitroso.docs', 'fake-org/nitroso.zinc', 'fake-org/nitroso.infra']);
      expect(await page.locator('[data-repo-order-up]').first().isDisabled(), 'the first cannot move up').toBe(true);
    },
  },
  {
    name: 'phone-open',
    query: 'view=settings&setup=done',
    phoneOnly: true,
    act: async page => {
      await page.waitForSelector('[data-settings-toggle="defaults"]');
      await page.click('[data-settings-toggle="defaults"]');
    },
    waitFor: () => '[data-defaults-runtime] button',
    check: async page => {
      expect(await page.locator('[data-settings-toggle="defaults"]').getAttribute('aria-expanded')).toBe('true');
      expect(await page.locator('[data-save="defaults"]').count()).toBe(1);
    },
  },
  {
    name: 'rename-refused',
    query: 'view=settings&setup=done&rename=refused',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="name"]' : '[data-settings-name] input');
      await open(page, phone, 'name');
      await page.fill('[data-settings-name] input', 'Nitroso Two');
      await page.click('[data-save="name"]');
    },
    waitFor: () => '[data-save-error="name"]',
    check: async page => {
      expect(await page.locator('[data-save-error="name"]').innerText()).toContain(
        'This device may not rename projects.',
      );
      expect(await page.inputValue('[data-settings-name] input')).toBe('Nitroso Two');
    },
  },
  {
    name: 'remove-ask',
    query: 'view=settings&setup=done',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="remove"]' : '[data-remove-ask]');
      await open(page, phone, 'remove');
      await page.click('[data-remove-ask]');
    },
    waitFor: () => '[data-remove-confirm]',
    check: async page => {
      expect(await page.locator('[data-settings-remove]').innerText()).toContain(
        'The folder and everything in it stay',
      );
    },
  },
  {
    name: 'unscanned-settings',
    query: 'view=settings&setup=done&repos=unscanned',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="repos"]' : '[data-settings-section]');
      await open(page, phone, 'repos');
    },
    waitFor: () => '[data-repo-row]',
    check: async page => {
      expect(await page.locator('[data-repo-row]').count()).toBe(3);
    },
  },
  {
    name: 'unscanned-detail',
    query: 'view=detail&setup=done&repos=unscanned',
    waitFor: () => '[data-project-repo]',
    check: async page => {
      expect(await page.locator('[data-project-repo]').count()).toBe(3);
    },
  },
  {
    name: 'scanning-settings',
    query: 'view=settings&setup=done&repos=scanning',
    act: async (page, phone) => {
      await page.waitForSelector(phone ? '[data-settings-toggle="repos"]' : '[data-settings-section]');
      await open(page, phone, 'repos');
    },
    waitFor: () => '[data-step-wait-detail]',
    check: async page => {
      expect(await page.locator('[data-step-wait-detail]').first().innerText()).toBe(
        '312 folders checked · 3 repos found',
      );
    },
  },
  {
    name: 'banner',
    query: 'view=detail&setup=none',
    waitFor: () => '[data-setup-banner]',
    check: async page => {
      expect(await page.locator('[data-setup-banner]').innerText()).toContain('Finish setting up nitroso');
      expect(await page.locator('[data-setup-steps]').count()).toBe(1);
      expect(await page.locator('[data-setup-settings]').count()).toBe(1);
    },
  },
];

for (const look of LOOKS)
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      describe(`project settings: ${look.style} ${viewport.name} ${scheme}`, () => {
        for (const state of STATES.filter(each => !each.phoneOnly || viewport.phone))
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
              await state.act?.(page, viewport.phone);
              await page.waitForSelector(state.waitFor(viewport.phone));
              await page.waitForTimeout(400);
              if (shotsDir !== '') {
                // The screen scrolls inside its own box; the window is made as tall as the screen, so the shot takes all of it.
                const tall = await page.evaluate(
                  () => document.querySelector('[data-project-settings], [data-project-detail]')?.scrollHeight ?? 0,
                );
                await page.setViewportSize({
                  width: viewport.width,
                  height: Math.min(Math.max(tall, viewport.height), 6_000),
                });
                await page.waitForTimeout(300);
                await page.screenshot({
                  path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}.png`),
                  fullPage: true,
                });
              }
              await state.check(page, viewport.phone);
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
