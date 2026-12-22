/**
 * SETTINGS › PLUGINS in a real browser, on a phone and a desktop, in light and dark, over fake data
 * (`fixtures/plugins-scene.tsx`): the real view and the stylesheet that ships; no daemon.
 *
 * Each state fits the width (no sideways scroll at 390), keeps its words on screen, names each switch by its plugin, and keeps
 * its content inside every rounded box (round-safe). Set `FY_PLUGINS_SHOTS_DIR` to keep `<viewport>-<scheme>-<view>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  sharedChromium,
} from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PLUGINS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-plugins-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/plugins-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
/** Width x scheme: the default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport => (['light', 'dark'] as const).map(scheme => ({ ...viewport, scheme }))),
);

const VIEWS = [
  {
    view: 'list',
    words: ['Live replies', 'Needed by: Speaker', 'Built in', 'Required', 'Words appear as the agent writes them.'],
  },
  {
    view: 'restart',
    words: [
      'Restart to apply',
      'Starts: Warden.',
      'Stops: Live replies.',
      'Restart now',
      'Turns off after the restart',
    ],
  },
  { view: 'restarting', words: ['Restarting…', 'This page checks by itself'] },
  { view: 'applied', words: ['Applied'] },
  { view: 'confirm', words: ['Turn off Voice and Speaker?', 'Turning it off turns Speaker off too.', 'Cancel'] },
  { view: 'held', words: ['Waiting for the owner to confirm', 'turns warden on'] },
  { view: 'problem', words: ['core piece', 'Restart it on the machine: fy daemon restart'] },
] as const;

const open = async (viewport: (typeof VIEWPORTS)[number], scheme: 'light' | 'dark', view: string, theme?: string) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: scheme,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab: Page = await context.newPage();
  await tab.goto(`${origin}/?theme=${theme ?? `studio-${scheme}`}&view=${view}`);
  await tab.waitForSelector('[data-scene-ready] *');
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return { tab, close: async () => await context.close() };
};

describe('Settings › Plugins', () => {
  for (const { scheme, ...viewport } of CELLS)
    for (const { view, words } of VIEWS)
      it.concurrent(`draws ${view} whole, with its words and no sideways scroll (${viewport.name}, ${scheme})`, async () => {
        const { tab, close } = await open(viewport, scheme, view);
        try {
          const text = await tab.evaluate(() => document.body.innerText);
          for (const word of words) expect(text.toLowerCase(), `${view} says "${word}"`).toContain(word.toLowerCase());
          const overflow = await tab.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'the page does not scroll sideways').toBeLessThanOrEqual(0);
          if (view === 'list' || view === 'restart') {
            // Every switch is named by its plugin's title, is a 44px target, and the core rows have none.
            const switches = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('[role="switch"]')].map(button => {
                const box = button.getBoundingClientRect();
                const label = document.getElementById(button.getAttribute('aria-labelledby') ?? '')?.textContent ?? '';
                const row = button.closest('[data-setting-row]')?.getBoundingClientRect();
                return {
                  label,
                  // How far the switch ends from the right edge of its row: the same column on every row.
                  gap: row === undefined ? Number.NaN : row.right - box.right,
                  width: box.width,
                  height: box.height,
                  inside: box.left >= 0 && box.right <= window.innerWidth,
                };
              }),
            );
            expect(switches.map(entry => entry.label)).toEqual([
              'Live replies',
              'Speaker',
              'Updates',
              'Voice',
              'Warden',
            ]);
            // Pinned to the row's right end, beside the (i) slot: one column down the list, not floating mid-row.
            const gaps = switches.map(entry => Math.round(entry.gap));
            expect(new Set(gaps).size, `the switches end in one column (${gaps.join(', ')})`).toBe(1);
            expect(gaps[0] ?? 0, 'the switch is at the row end').toBeLessThanOrEqual(64);
            for (const entry of switches) {
              expect(entry.width).toBeGreaterThanOrEqual(44);
              expect(entry.height).toBeGreaterThanOrEqual(44);
              expect(entry.inside, `${entry.label}'s switch is inside the window`).toBe(true);
            }
            const always = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('[data-plugin-always-on]')].map(
                mark =>
                  (mark.closest('[data-setting-row]')?.getBoundingClientRect().right ?? Number.NaN) -
                  mark.getBoundingClientRect().right,
              ),
            );
            expect(always).toHaveLength(2);
            // "Required" ends in the switches' column (a switch's track sits a few px inside its 44px target).
            for (const gap of always)
              expect(
                Math.abs(gap - (gaps[0] ?? 0)),
                `"Required" is in the switch column (${gap} vs ${gaps[0]})`,
              ).toBeLessThanOrEqual(8);
          }
          if (view === 'restart') {
            // The list is long: the banner stays in view while the person scrolls to the row they changed.
            const position = await tab.evaluate(
              () => getComputedStyle(document.querySelector('[data-plugins-banner]') as Element).position,
            );
            expect(position).toBe('sticky');
            const button = await tab.evaluate(() => {
              const box = [...document.querySelectorAll('button')]
                .find(candidate => candidate.textContent?.trim() === 'Restart now')
                ?.getBoundingClientRect();
              return box === undefined ? undefined : { height: box.height, inside: box.right <= window.innerWidth };
            });
            expect(button?.height ?? 0).toBeGreaterThanOrEqual(44);
            expect(button?.inside).toBe(true);
          }
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${view}.png`) });
        } finally {
          await close();
        }
      });

  // The roundest looks, on a phone: nothing leaves the inner rounded rectangle of the banner or the confirm box.
  for (const theme of ['genz-light', 'neumorphism-light'])
    for (const { view } of VIEWS)
      it.concurrent(`keeps ${view} inside its rounded boxes (${theme}, 390)`, async () => {
        const { tab, close } = await open(VIEWPORTS[1], 'light', view, theme);
        try {
          const misses = await roundSafeMisses(tab);
          expect(describeRoundMisses(misses), 'round-safe').toBe('');
        } finally {
          await close();
        }
      });
});
