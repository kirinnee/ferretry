/** One thin instance row with one neutral selection cue, plus Info/Runtime reach in both layouts. */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { COMPACT_LAYOUT } from '@ferretry/plugin-layouts/contract';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SIDE_TABS_SHOTS_DIR ?? '';
const label = process.env.FY_SIDE_TABS_SHOT_LABEL ?? 'now';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-side-tab-hierarchy-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/ferret-asks-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the ferret scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '768', width: 768, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const MODES = ['light', 'dark'] as const;
const ASIDE = '[data-ferret-side]';

const openMorePanel = async (tab: Page, label: string): Promise<void> => {
  await tab.locator('[data-phone-new-tab]').click();
  await tab.getByRole('menuitem', { name: 'More panels…', exact: true }).click();
  await tab.getByRole('menuitem', { name: label, exact: true }).click();
};

for (const viewport of VIEWPORTS)
  for (const mode of MODES) {
    describe(`the instance row, ${viewport.name} ${mode}`, () => {
      it('uses one neutral fill, a thin single row and a visible close inside the selected pill', async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        tab.setDefaultTimeout(15_000);
        try {
          await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?theme=studio-${mode}&agenda=off&asks=0&instances=1`);
          if (!viewport.phone) {
            await tab.waitForSelector('[data-side-toggle]:visible', { timeout: 20_000 });
            await tab.locator('[data-side-toggle]:visible').click();
          }
          await tab.locator('[data-phone-new-tab]').click();
          await tab.getByRole('menuitem', { name: 'Queue', exact: true }).click();
          await tab.waitForFunction(() => document.querySelector('[data-loading]') === null);
          const look = await tab.evaluate(() => {
            const row = document.querySelector('[data-side-tab-row]') as HTMLElement;
            const active = row.querySelector('[role="tab"][aria-selected="true"]') as HTMLElement;
            const idle = row.querySelector('[role="tab"][aria-selected="false"]') as HTMLElement;
            const pill = active.closest('[data-instance-pill]') as HTMLElement;
            const close = pill.querySelector('[data-close-instance]') as HTMLElement;
            const list = row.querySelector('[data-tab-list]') as HTMLElement;
            const plus = row.querySelector('[data-phone-new-tab]') as HTMLElement;
            // The phone grid button (T6) sits between the list and +; the gap is to whichever control comes first.
            const next = (row.querySelector('[data-instance-grid-open]') ?? plus) as HTMLElement;
            const t = getComputedStyle(active);
            const bounds = (node: HTMLElement) => node.getBoundingClientRect();
            return {
              fill: t.backgroundColor,
              idleFill: getComputedStyle(idle).backgroundColor,
              border: t.borderBottomColor,
              shadow: t.boxShadow,
              ink: t.color,
              idleInk: getComputedStyle(idle).color,
              height: bounds(row).height,
              controlHeight: bounds(active).height,
              plusMid: bounds(plus).top + bounds(plus).height / 2,
              pillMid: bounds(pill).top + bounds(pill).height / 2,
              closeRight: bounds(close).right,
              listRight: bounds(list).right,
              gap: bounds(next).left - bounds(list).right,
              overflow: getComputedStyle(list).overflowX,
            };
          });
          expect(await tab.locator('[data-tab-groups]').count()).toBe(0);
          expect(look.fill, 'selection uses the neutral fill').not.toBe(look.idleFill);
          expect(look.border, 'no accent underline').toBe('rgba(0, 0, 0, 0)');
          expect(look.shadow, 'no extra selection ring').toBe('none');
          expect(look.ink, 'no second selection cue in the ink').toBe(look.idleInk);
          expect(look.height).toBeLessThanOrEqual(look.controlHeight + 6);
          expect(look.closeRight).toBeLessThanOrEqual(look.listRight + 0.5);
          expect(look.gap).toBeGreaterThanOrEqual(4);
          expect(look.gap).toBeLessThanOrEqual(6.5);
          expect(look.overflow).toBe('auto');
          expect(Math.abs(look.plusMid - look.pillMid)).toBeLessThanOrEqual(1);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${label}-${viewport.name}-${mode}.png`) });
        } finally {
          await context.close();
        }
      });
    });
  }

for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
  for (const mode of MODES) {
    describe(`Info lives in the side panel, ${viewport.name} ${mode}`, () => {
      it('Options › Info opens its own instance, and no overlay is drawn', async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        tab.setDefaultTimeout(15_000);
        try {
          await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?theme=studio-${mode}&agenda=off&asks=0`);
          await tab.getByRole('button', { name: 'Options', exact: true }).waitFor({ timeout: 20_000 });
          expect(await tab.locator(ASIDE).count(), 'the column starts shut on a desk').toBe(viewport.phone ? 0 : 0);
          await tab.getByRole('button', { name: 'Options', exact: true }).click();
          await tab.locator('[data-info-toggle]').click();
          await tab.waitForSelector('[data-info-panel][data-info-tab="info"]', { state: 'visible' });
          if (viewport.phone) {
            expect(await tab.locator('[data-phone-chip="ferrets.ferret-info"]').getAttribute('aria-selected')).toBe(
              'true',
            );
          } else {
            expect(await tab.locator('[data-tab-groups]').count()).toBe(0);
            expect(await tab.locator(`${ASIDE} [role="tab"][aria-selected="true"]`).innerText()).toBe('Info');
            expect(await tab.getByRole('tab', { name: 'Runtime', exact: true }).count()).toBe(0);
          }
          expect(await tab.locator('[data-info-row="Name"]').count(), 'the rows are drawn').toBe(1);
          expect(await tab.locator('[data-info-frame], [data-info-close], .fy-info-frame').count(), 'no overlay').toBe(
            0,
          );
          await tab.waitForFunction(() => document.querySelector('[data-loading]') === null);
          await tab.waitForTimeout(250);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${label}-info-${viewport.name}-${mode}.png`) });
          if (!viewport.phone) {
            await openMorePanel(tab, 'Runtime');
            await tab.waitForSelector('[data-info-panel][data-info-tab="runtime"]', { state: 'visible' });
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${label}-info-runtime-${viewport.name}-${mode}.png`) });
          }
        } finally {
          await context.close();
        }
      });
    });
  }
}

/** THE COMPACT LAYOUT LOSES NOTHING: it lists its own `ferret.side` panels, and Info and Runtime must be among them. */
for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
  for (const mode of MODES) {
    describe(`Info is reachable under the Compact layout, ${viewport.name} ${mode}`, () => {
      it('shows the Options › Info row and the Info and Runtime tabs', async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        tab.setDefaultTimeout(15_000);
        try {
          const listed = (COMPACT_LAYOUT.panels['ferret.side'] ?? []).join(',');
          await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?theme=studio-${mode}&agenda=off&asks=0&sidepanels=${listed}`);
          await tab.getByRole('button', { name: 'Options', exact: true }).waitFor({ timeout: 20_000 });
          await tab.getByRole('button', { name: 'Options', exact: true }).click();
          await tab.waitForTimeout(400);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${label}-compact-menu-${viewport.name}-${mode}.png`) });
          await tab.waitForSelector('[data-info-toggle]', { timeout: 8_000 });
          expect(await tab.locator('[data-info-toggle]').count(), 'the Options › Info row is offered').toBe(1);
          await tab.locator('[data-info-toggle]').click();
          await tab.waitForSelector('[data-info-panel][data-info-tab="info"]', { state: 'visible' });
          expect(await tab.locator('[data-phone-chip="ferrets.ferret-info"]').getAttribute('aria-selected')).toBe(
            'true',
          );
          expect(await tab.getByRole('tab', { name: 'Runtime', exact: true }).count()).toBe(0);
          await openMorePanel(tab, 'Runtime');
          await tab.waitForSelector('[data-info-panel][data-info-tab="runtime"]', { state: 'visible' });
          expect(await tab.getByRole('tab', { name: 'Runtime', exact: true }).count()).toBe(1);
          await tab.getByRole('tab', { name: 'Info', exact: true }).click();
          await tab.waitForSelector('[data-info-panel][data-info-tab="info"]', { state: 'visible' });
          await tab.waitForFunction(() => document.querySelector('[data-loading]') === null);
          await tab.waitForTimeout(250);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${label}-compact-${viewport.name}-${mode}.png`) });
        } finally {
          await context.close();
        }
      });
    });
  }
}
