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

const open = async (scene: string, viewport: Viewport, theme: (typeof THEMES)[number]) => {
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
  await tab.goto(`${origin}/?scene=${scene}&theme=studio-${theme}`);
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
  if (name === 'pack-chart-data')
    await tab.locator('[data-context-chart]').screenshot({
      animations: 'disabled',
      path: join(shotsDir, `${viewport}-${theme}-${name}-detail.png`),
    });
};

describe('the Context view in a browser', () => {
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
          for (const part of ['Context growth', 'Where the input went', 'Turns', 'Tools', '$19.57', '~8.73M', '~214k'])
            expect(text).toContain(part);
          expect(await tab.locator('[data-context-sources] .ctx-t td:nth-child(2)').first().textContent()).toMatch(
            /^~/,
          );
          await shoot(tab, viewport.name, theme, 'pack');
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
