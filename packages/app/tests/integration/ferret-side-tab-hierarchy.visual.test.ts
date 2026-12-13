/**
 * THE SIDE PANEL'S TWO ROWS READ AS TWO LEVELS, in a real browser over the real ferret page: the GROUPS (Live, Work, Setup,
 * Stats) are one quiet segmented control whose active segment is raised, with no outline; the TABS under them are plain text with
 * a 2px accent underline on the active one and no pill; the "+" sits on the groups' own centre line; and the row's own paint is
 * one flat surface. Light and dark, at 390 and 1280. A phone (390) keeps its own chip row (`phone-tab-row.tsx`), which this change does not touch: there the test only keeps the shot and checks the column's group control is absent. 768 is the narrowest width that still draws the column's own two rows, so it stands in for "narrow".
 *
 * Set `FY_SIDE_TABS_SHOTS_DIR` (and `FY_SIDE_TABS_SHOT_LABEL`, e.g. `before` / `after`) to keep `<label>-<viewport>-<mode>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { COMPACT_LAYOUT } from '@ferretry/plugin-layouts/contract';
import type { Browser } from 'playwright-core';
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

interface Look {
  readonly groupOutline: string;
  readonly groupBorder: string;
  readonly groupShadow: string;
  readonly groupFill: string;
  readonly trackFill: string;
  readonly idleGroupShadow: string;
  readonly tabUnderline: string;
  readonly tabUnderlineColour: string;
  readonly accent: string;
  readonly tabBorderTop: string;
  readonly tabFill: string;
  readonly idleTabUnderline: string;
  readonly groupSize: string;
  readonly tabSize: string;
  readonly plusMid: number;
  readonly trackMid: number;
}

for (const viewport of VIEWPORTS) {
  for (const mode of MODES) {
    describe(`the side panel's tab rows, ${viewport.name} ${mode}`, () => {
      it('draws the groups as a quiet segmented control and the tabs as underlined text', async () => {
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
          if (viewport.phone) {
            await tab.waitForSelector('[data-phone-chip]', { timeout: 20_000 });
            await tab.waitForTimeout(250);
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${label}-${viewport.name}-${mode}.png`) });
            expect(await tab.locator('[data-tab-groups]').count(), 'a phone draws no group control').toBe(0);
            return;
          }
          await tab.waitForSelector('[data-side-toggle]:visible', { timeout: 20_000 });
          await tab.locator('[data-side-toggle]:visible').click();
          await tab.waitForSelector(`${ASIDE} [role="tab"]`);
          await tab.waitForFunction(() => document.querySelector('[data-loading]') === null);
          await tab.waitForTimeout(250);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${label}-${viewport.name}-${mode}.png`) });
          const look = await tab.evaluate((aside): Look => {
            const box = (element: Element): DOMRect => element.getBoundingClientRect();
            const group = document.querySelector(`${aside} [data-tab-group][aria-pressed="true"]`) as HTMLElement;
            const idleGroup = document.querySelector(`${aside} [data-tab-group][aria-pressed="false"]`) as HTMLElement;
            const track = group.parentElement as HTMLElement;
            const active = document.querySelector(`${aside} [role="tab"][aria-selected="true"]`) as HTMLElement;
            const idle = document.querySelector(`${aside} [role="tab"][aria-selected="false"]`) as HTMLElement;
            const plus = document.querySelector(`${aside} [data-phone-new-tab]`) as HTMLElement;
            const g = getComputedStyle(group);
            const t = getComputedStyle(active);
            const probe = document.createElement('i');
            probe.style.color = 'var(--accent)';
            document.body.append(probe);
            const accent = getComputedStyle(probe).color;
            probe.remove();
            return {
              groupOutline: `${g.outlineStyle} ${g.outlineWidth}`,
              groupBorder: g.borderTopWidth,
              groupShadow: g.boxShadow,
              groupFill: g.backgroundColor,
              trackFill: getComputedStyle(track).backgroundColor,
              idleGroupShadow: getComputedStyle(idleGroup).boxShadow,
              tabUnderline: t.borderBottomWidth,
              tabUnderlineColour: t.borderBottomColor,
              accent,
              tabBorderTop: t.borderTopWidth,
              tabFill: t.backgroundColor,
              idleTabUnderline: getComputedStyle(idle).borderBottomColor,
              groupSize: getComputedStyle(group).fontSize,
              tabSize: t.fontSize,
              plusMid: box(plus).top + box(plus).height / 2,
              trackMid: box(track).top + box(track).height / 2,
            };
          }, ASIDE);
          // GROUPS: no outline of any kind on the active segment (no border, no inset ring), raised and filled apart from the track.
          expect(look.groupBorder, 'no border on the active group').toBe('0px');
          expect(look.groupOutline, 'no outline on the active group').toMatch(/^none /);
          expect(look.groupShadow, 'no 1px ring: the segment is raised, not outlined').not.toMatch(/inset/);
          expect(look.groupShadow, 'the active segment is raised').not.toBe('none');
          expect(look.groupFill, 'raised on the surface, apart from the track').not.toBe(look.trackFill);
          expect(look.trackFill, 'the track is a filled one').not.toBe('rgba(0, 0, 0, 0)');
          expect(look.idleGroupShadow, 'an idle segment is flat').toBe('none');
          // TABS: no pill, a 2px accent underline on the active one only, smaller type than the groups.
          expect(look.tabUnderline, 'the active tab has a 2px underline').toBe('2px');
          expect(look.tabUnderlineColour, 'in the accent').toBe(look.accent);
          expect(look.tabBorderTop, 'only an underline, no box').toBe('0px');
          expect(look.tabFill, 'no pill fill').toBe('rgba(0, 0, 0, 0)');
          expect(look.idleTabUnderline, 'an idle tab has no underline colour').toBe('rgba(0, 0, 0, 0)');
          expect(Number.parseFloat(look.tabSize), 'tabs are smaller than groups').toBeLessThan(
            Number.parseFloat(look.groupSize),
          );
          // "+" is on the segments' centre line.
          expect(Math.abs(look.plusMid - look.trackMid), 'the + is centred on the groups').toBeLessThanOrEqual(1);
        } finally {
          await context.close();
        }
      });
    });
  }
}

for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
  for (const mode of MODES) {
    describe(`Info lives in the side panel, ${viewport.name} ${mode}`, () => {
      it('Options › Info opens the side panel on Setup › Info, and no overlay is drawn', async () => {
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
            expect(
              await tab.locator(`${ASIDE} [data-tab-group][aria-pressed="true"]`).innerText(),
              'the Setup group',
            ).toBe('Setup');
            expect(await tab.locator(`${ASIDE} [role="tab"][aria-selected="true"]`).innerText()).toBe('Info');
            expect(await tab.locator(`${ASIDE} [role="tab"]`).allInnerTexts()).toContain('Runtime');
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
            await tab.locator(`${ASIDE} [role="tab"]`, { hasText: 'Runtime' }).click();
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
          if (viewport.phone) {
            expect(await tab.locator('[data-phone-chip="ferrets.ferret-info"]').getAttribute('aria-selected')).toBe(
              'true',
            );
            expect(await tab.locator('[data-phone-chip="ferrets.ferret-runtime"]').count(), 'Runtime chip').toBe(1);
          } else {
            expect(await tab.locator(`${ASIDE} [role="tab"][aria-selected="true"]`).innerText()).toBe('Info');
            expect(await tab.locator(`${ASIDE} [role="tab"]`).allInnerTexts()).toContain('Runtime');
          }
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
