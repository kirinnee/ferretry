/**
 * THE CONTEXT VIEW in a real browser over invented data (`fixtures/context-scene.tsx`), at 390 (touch, the first-class size)
 * and 1280, light and dark. It checks what a picture alone does not: nothing clips or overflows sideways, every text box stays
 * inside the page, the wide columns come only when the panel is wide, every estimated figure carries a "~", and a turn opens
 * to its detail. Set `FY_CONTEXT_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CONTEXT_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-usage-context-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/context-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Context scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: auto !important; overflow: visible !important; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['light', 'dark'] as const;
type Viewport = (typeof VIEWPORTS)[number];

const open = async (
  scene: string,
  viewport: { readonly width: number; readonly height: number; readonly phone: boolean },
  theme: (typeof THEMES)[number],
  pane?: number,
  shell?: string,
) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
    colorScheme: theme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(
    `${origin}/?scene=${scene}&theme=studio-${theme}${pane === undefined ? '' : `&pane=${String(pane)}`}${shell === undefined ? '' : `&shell=${shell}`}`,
  );
  await tab.waitForSelector('[data-context-panel] .ctx-kpis, [data-context-panel] .ctx-cap');
  return { context, tab };
};

/** Runs in the page: how the panel clips or overflows, as short sentences. */
const problems = async (tab: Page): Promise<string[]> =>
  await tab.evaluate(() => {
    const found: string[] = [];
    const root = document.querySelector<HTMLElement>('[data-context-panel]');
    if (root === null) return ['the panel is not on the page'];
    const bounds = root.getBoundingClientRect();
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth)
      found.push(
        `the page scrolls sideways by ${String(document.documentElement.scrollWidth - document.documentElement.clientWidth)}px`,
      );
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1 || getComputedStyle(el).display === 'none') continue;
      if (el.closest('.ctx-scope') !== null) continue; // a row of chips scrolls inside itself, by design
      if (rect.right > bounds.right + 1 || rect.left < bounds.left - 1)
        found.push(
          `"${(el.textContent ?? '').trim().slice(0, 30)}" is ${String(Math.round(Math.max(rect.right - bounds.right, bounds.left - rect.left)))}px outside the panel`,
        );
    }
    return found;
  });

const shoot = async (tab: Page, viewport: string, theme: string, name: string): Promise<void> => {
  if (shotsDir === '') return;
  await tab.waitForTimeout(250);
  await tab.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: join(shotsDir, `${viewport}-${theme}-${name}.png`),
  });
  if (name === 'pack-chart-data' || name === 'big')
    await tab.locator('[data-context-chart]').screenshot({
      animations: 'disabled',
      path: join(shotsDir, `${viewport}-${theme}-${name}-detail.png`),
    });
};

/** The compaction labels' boxes on the growth chart: none may overlap another. */
const labelOverlaps = async (tab: Page): Promise<string[]> =>
  await tab.evaluate(() => {
    const boxes = [...document.querySelectorAll<SVGTextElement>('[data-compaction-label]')].map(label => ({
      text: label.textContent ?? '',
      box: label.getBoundingClientRect(),
    }));
    const found: string[] = [];
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        if (
          a.box.left < b.box.right &&
          b.box.left < a.box.right &&
          a.box.top < b.box.bottom &&
          b.box.top < a.box.bottom
        )
          found.push(`${a.text} overlaps ${b.text}`);
    return found;
  });

/** A compaction line that runs through a label's box (its own line starts outside it): the text would be struck through. */
const labelCrossings = async (tab: Page): Promise<string[]> =>
  await tab.evaluate(() => {
    const lines = [...document.querySelectorAll<SVGLineElement>('[data-context-chart] .cmp')].map(line =>
      line.getBoundingClientRect(),
    );
    const found: string[] = [];
    for (const label of document.querySelectorAll<SVGTextElement>('[data-compaction-label]')) {
      const box = label.getBoundingClientRect();
      for (const line of lines)
        if (line.left > box.left + 0.5 && line.left < box.right - 0.5 && line.top < box.bottom && line.bottom > box.top)
          found.push(`a compaction line runs through "${label.textContent ?? ''}"`);
    }
    return found;
  });

/** Runs in the page: what the REAL side column clips or scrolls sideways (the panel scrolls up and down only), as short sentences. */
const paneProblems = async (tab: Page): Promise<string[]> =>
  await tab.evaluate(() => {
    const found: string[] = [];
    const aside = document.querySelector<HTMLElement>('[data-ferret-side]');
    const host = document.querySelector<HTMLElement>('.fy-panel[data-phone-shown]');
    if (aside === null || host === null) return ['the real side column is not on the page'];
    if (host.scrollWidth > host.clientWidth + 1)
      found.push(`the panel scrolls sideways by ${String(host.scrollWidth - host.clientWidth)}px`);
    const edge = aside.getBoundingClientRect();
    for (const el of host.querySelectorAll<HTMLElement>('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1 || getComputedStyle(el).display === 'none') continue;
      if (el.closest('.ctx-scope') !== null) continue; // a row of chips scrolls inside itself, by design
      if (rect.right > edge.right + 1 || rect.left < edge.left - 1)
        found.push(`"${(el.textContent ?? '').trim().slice(0, 30)}" is outside the column`);
    }
    return found;
  });

describe('the Context view in a browser', () => {
  // The REAL side column (`.fy-ferret-side`, the shell's own markup and rules) at its default 400, at the widest a person can drag
  // it (720), and stacked full width under the chat when the row is too narrow for both (a 700 px row: 300 + 420 > 700).
  for (const shell of ['400', '720', 'stacked'] as const)
    for (const theme of THEMES)
      it(`in the real side column (${shell}) nothing clips or scrolls sideways, and the chart labels stay legible (${theme})`, async () => {
        const window = { width: 1_280, height: 900, phone: false } as const;
        for (const scene of ['pack', 'big']) {
          const { context, tab } = await open(scene, window, theme, undefined, shell);
          try {
            expect(await paneProblems(tab), `${scene} in the ${shell} column`).toEqual([]);
            expect(await labelOverlaps(tab)).toEqual([]);
            expect(await labelCrossings(tab)).toEqual([]);
            const wide = await tab.evaluate(() => {
              const cell = document.querySelector<HTMLElement>('[data-context-fixed] th.ctx-wide');
              return cell !== null && getComputedStyle(cell).display !== 'none';
            });
            // The panel's own container decides: a 400 column is 368 px inside its padding, a 720 one 688 and a 700 row about 668 (wide from 640).
            expect(wide, 'wide columns follow the column width').toBe(shell !== '400');
            await shoot(tab, `shell${shell}`, theme, scene);
          } finally {
            await context.close();
          }
        }
      });

  // The real side pane: the page is wide, the panel is 400 or 720 px, and its layout follows the PANEL (container queries).
  for (const pane of [400, 720] as const)
    for (const theme of THEMES)
      it(`in a ${String(pane)}px side pane the layout follows the pane, nothing clips and the new sections are there (${theme})`, async () => {
        const { context, tab } = await open('pack', VIEWPORTS[0], theme, pane);
        try {
          expect(await problems(tab)).toEqual([]);
          const wideOf = (selector: string) =>
            tab.evaluate((css: string) => {
              const cell = document.querySelector<HTMLElement>(css);
              return cell !== null && getComputedStyle(cell).display !== 'none';
            }, selector);
          // A 720 px pane is 688 px inside its padding: the lighter tables go wide from 640, the turns table (about 810 px) not before 840.
          expect(await wideOf('[data-context-fixed] th.ctx-wide'), 'wide columns follow the pane width').toBe(
            pane >= 720,
          );
          expect(await wideOf('.ctx-turns th.ctx-wide'), 'the turns table keeps its phone columns in a pane').toBe(
            false,
          );
          const text = (await tab.textContent('[data-context-panel]')) ?? '';
          for (const part of ['Compared with your packs', 'Insights', 'Fixed load at start', 'Repeats', 'Sub-ferrets'])
            expect(text).toContain(part);
          expect(await labelOverlaps(tab)).toEqual([]);
          expect(await labelCrossings(tab)).toEqual([]);
          await shoot(tab, `pane${String(pane)}`, theme, 'pack');
        } finally {
          await context.close();
        }
      });

  for (const viewport of VIEWPORTS)
    for (const theme of THEMES) {
      it(`draws every section inside the panel, with the wide columns only when wide (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('pack', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          const wide = await tab.evaluate(() => {
            const cell = document.querySelector<HTMLElement>('.ctx-turns th.ctx-wide');
            return cell !== null && getComputedStyle(cell).display !== 'none';
          });
          expect(wide, 'wide columns follow the panel width').toBe(!viewport.phone);
          const text = (await tab.textContent('[data-context-panel]')) ?? '';
          for (const part of [
            'Context growth',
            'Compared with your packs',
            'Insights',
            'Where the input went',
            'Fixed load at start',
            'Turns',
            'Tools',
            'Repeats',
            'Sub-ferrets',
            '$19.57',
            '~8.73M',
            '~214k',
          ])
            expect(text).toContain(part);
          expect(await tab.locator('[data-context-sources] .ctx-t td:nth-child(2)').first().textContent()).toMatch(
            /^~/,
          );
          await shoot(tab, viewport.name, theme, 'pack');
          // A citation opens the evidence it carries, in place, and the panel still fits.
          await tab.locator('[data-context-citation]').first().click();
          await tab.waitForSelector('[data-context-evidence]');
          expect(await problems(tab)).toEqual([]);
          expect(await tab.locator('[data-context-evidence]').textContent()).toContain('read again');
          if (shotsDir !== '')
            await tab.locator('[data-context-insights]').screenshot({
              animations: 'disabled',
              path: join(shotsDir, `${viewport.name}-${theme}-pack-citation.png`),
            });
          // The fixed-load table says what it cannot know, in words.
          expect(await tab.locator('[data-context-fixed] .ctx-cap').last().textContent()).toContain('unknown');
          if (shotsDir !== '')
            await tab.locator('[data-context-fixed]').screenshot({
              animations: 'disabled',
              path: join(shotsDir, `${viewport.name}-${theme}-pack-fixed.png`),
            });
          await tab.locator('[data-context-citation]').first().click();
          // Suggest lesson opens a dialog that fits the screen, holds the editable sentence and sends nothing by itself.
          await tab.locator('[data-suggest-lesson]').first().click();
          await tab.waitForSelector('[role="dialog"] textarea');
          const fits = await tab.evaluate(() => {
            const box = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
            return (
              box !== undefined &&
              box.left >= 0 &&
              box.right <= window.innerWidth &&
              box.top >= 0 &&
              box.bottom <= window.innerHeight
            );
          });
          expect(fits, 'the dialog fits the viewport').toBe(true);
          await shoot(tab, viewport.name, theme, 'pack-suggest');
          await tab.keyboard.press('Escape');
          await tab.waitForSelector('[role="dialog"]', { state: 'detached' });
          await tab.locator('.ctx-rowbtn').nth(2).click();
          await tab.waitForSelector('.ctx-detail');
          expect(await problems(tab)).toEqual([]);
          await shoot(tab, viewport.name, theme, 'pack-turn-open');
          await tab.locator('.ctx-chart-data summary').focus();
          await tab.keyboard.press('Enter');
          await tab.waitForSelector('.ctx-chart-data[open] table');
          expect(await tab.locator('.ctx-chart-data caption').textContent()).toBe('Plotted context values and markers');
          expect(await problems(tab)).toEqual([]);
          await shoot(tab, viewport.name, theme, 'pack-chart-data');
        } finally {
          await context.close();
        }
      });

      it(`says what is missing instead of drawing zeros, and what was cut (${viewport.name}, ${theme})`, async () => {
        const empty = await open('empty', viewport, theme);
        try {
          expect(await problems(empty.tab)).toEqual([]);
          expect(await empty.tab.textContent('[data-context-panel]')).toContain('No model request was found');
          await shoot(empty.tab, viewport.name, theme, 'empty');
        } finally {
          await empty.context.close();
        }
        const partial = await open('partial', viewport, theme);
        try {
          expect(await problems(partial.tab)).toEqual([]);
          expect(await partial.tab.textContent('[data-context-notes]')).toContain('Partial: Stopped after 20 s');
          await shoot(partial.tab, viewport.name, theme, 'partial');
        } finally {
          await partial.context.close();
        }
      });

      it(`a pack of 340 ferrets: one searchable picker, six curves, a page of turns, nothing clipped (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('big', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          expect(await labelOverlaps(tab)).toEqual([]);
          expect(await labelCrossings(tab)).toEqual([]);
          const scope = await tab.evaluate(() => ({
            buttons: [...document.querySelectorAll('[data-context-scope] > button')].map(b => b.textContent),
            picker: document.querySelectorAll('[data-context-pick] [role="combobox"]').length,
            chips: document.querySelectorAll('[data-context-scope] button').length,
            rows: document.querySelectorAll('[data-context-turns] tbody tr').length,
            curves: document.querySelectorAll('[data-context-chart] svg path[stroke]').length,
          }));
          expect(scope.buttons).toEqual(['Pack', 'This ferret']);
          expect(scope.picker).toBe(1);
          expect(scope.chips).toBeLessThan(6);
          expect(scope.rows).toBe(50);
          expect(scope.curves).toBe(6);
          const text = (await tab.textContent('[data-context-panel]')) ?? '';
          expect(text).toContain('334 more ferrets have a curve that is not drawn');
          expect(text).toContain('The newest 50 of 12000 turns are shown');
          await shoot(tab, viewport.name, theme, 'big');
          // Costliest first: the daemon's own list, not the newest rows re-sorted.
          await tab.locator('[data-segment="costliest"]').click();
          await tab.waitForFunction(() => document.querySelectorAll('[data-context-turns] tbody tr').length === 25);
          expect(await problems(tab)).toEqual([]);
          await shoot(tab, viewport.name, theme, 'big-costliest');
          await tab.locator('[data-segment="newest"]').click();

          // Search the picker and choose one ferret: the phone gets a centred dialog, a desktop a popover.
          await tab.click('[data-context-pick] [role="combobox"]');
          await tab.waitForSelector('[role="option"]');
          await tab.keyboard.type('old-77');
          await tab.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 1);
          await shoot(tab, viewport.name, theme, 'big-picker');
          await tab.keyboard.press('Enter');
          await tab.waitForSelector('[data-context-pick][data-chosen]');
          expect(await problems(tab)).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
});
