/**
 * THE CLOSING PAGE'S "SET FOR YOU" LIST AND THE GITHUB OFFER (onboarding O6a) in a real browser over fake data
 * (`fixtures/end-page-scene.tsx`, `?case=defaults`: the REAL `EndPage` in the REAL `StepPageFrame`).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860. Each look runs: no sideways overflow, ONE primary,
 * the list is there with Permissions FIRST and a Change link on every row (a 44px-tall target that stays inside the screen), one row
 * left for later says "Set up", the GitHub offer is drawn once, text contrast >= 4.5:1 (a LOUD style's contrast is a warning), and the
 * keyboard focus ring on every stop. Then every palette on one style at 390 and 1440.
 *
 * `FY_END_DEFAULTS_REPORT=<file>` writes the pass/fail table (markdown); `FY_END_DEFAULTS_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light, and studio in every width).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { PALETTES, STYLES } from '@ferretry/app';
import { onePrimary, sceneBuilder, sharedChromium, textContrast, walkFocusRings } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_END_DEFAULTS_SHOTS_DIR ?? '';
const reportFile = process.env.FY_END_DEFAULTS_REPORT ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

interface Row {
  readonly style: string;
  readonly palette: string;
  readonly mode: 'light' | 'dark';
  readonly width: number;
  readonly fails: readonly string[];
  readonly warns: readonly string[];
}
const rows: Row[] = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-end-defaults-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/end-page-scene.tsx'],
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
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
  if (reportFile === '' || rows.length === 0) return;
  const table = [
    '| style | palette | mode | width | result |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      row =>
        `| ${row.style} | ${row.palette} | ${row.mode} | ${row.width} | ${
          row.fails.length > 0
            ? `FAIL: ${row.fails.join('; ')}`
            : row.warns.length > 0
              ? `warn (loud): ${row.warns.length} contrast`
              : 'pass'
        } |`,
    ),
  ];
  await writeFile(reportFile, `${table.join('\n')}\n`);
});

const WIDTHS = [390, 768, 1_440, 1_860] as const;
const isPhone = (width: number): boolean => width < 600;

const session = async (width: number, scheme: 'light' | 'dark'): Promise<{ context: BrowserContext; tab: Page }> => {
  const context = await browser.newContext({
    viewport: { width, height: isPhone(width) ? 800 : 900 },
    deviceScaleFactor: isPhone(width) ? 2 : 1,
    hasTouch: isPhone(width),
    isMobile: isPhone(width),
    colorScheme: scheme,
    reducedMotion: 'reduce',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  return { context, tab };
};

/** One look through every hard and soft check. */
const measureLook = async (
  tab: Page,
  width: number,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
  loud: boolean,
  shot?: string,
): Promise<Row> => {
  await tab.goto(
    `${server?.url.origin ?? ''}/?case=defaults&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
  );
  await tab.waitForSelector('[data-defaults-row]');
  // The shell paints the default look first and the picked one a moment later; fonts settle before anything is measured.
  await tab.waitForTimeout(300);
  // The top of the page is reachable: scrolled to the start, the heading is on screen (a long list never hangs above the top edge).
  await tab.evaluate(() => {
    for (const node of document.querySelectorAll<HTMLElement>('*')) if (node.scrollTop > 0) node.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await tab.waitForTimeout(100);
  const fails: string[] = [];
  const warns: string[] = [];
  const titleTop = await tab.evaluate(
    () => document.querySelector('.fy-spf__title')?.getBoundingClientRect().top ?? -1,
  );
  if (titleTop < 0) fails.push(`the heading starts ${Math.round(-titleTop)}px above the top of the screen`);
  if (shot !== undefined) {
    // The picture is of the WHOLE page: the window is made as tall as the page for one shot (the page scrolls inside the frame, so a
    // full-page capture cannot see past the first screen), then put back.
    const page = await tab.evaluate(() =>
      Math.max(...[...document.querySelectorAll<HTMLElement>('*')].map(node => node.scrollHeight)),
    );
    const before = tab.viewportSize();
    await tab.setViewportSize({ width, height: Math.min(Math.max(page, 800), 3_000) });
    await tab.waitForTimeout(300);
    await tab.screenshot({ path: shot });
    if (before !== null) await tab.setViewportSize(before);
    await tab.waitForTimeout(200);
  }
  const overflow = await tab.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.body.scrollWidth - document.body.clientWidth,
      ...[...document.querySelectorAll<HTMLElement>('[data-flow-end] *')].map(
        node => node.getBoundingClientRect().right - document.documentElement.clientWidth,
      ),
    ),
  );
  if (overflow > 0.5) fails.push(`sideways overflow ${Math.round(overflow)}px`);
  const primaries = await onePrimary(tab);
  if (primaries.count !== 1) fails.push(`${primaries.count} primaries (${primaries.labels.join(', ')})`);

  const page = await tab.evaluate(() => ({
    keys: [...document.querySelectorAll('[data-defaults-row]')].map(row => row.getAttribute('data-defaults-row') ?? ''),
    states: [...document.querySelectorAll('[data-defaults-row]')].map(
      row => row.getAttribute('data-defaults-state') ?? '',
    ),
    links: [...document.querySelectorAll<HTMLElement>('[data-defaults-change]')].map(link => {
      const box = link.getBoundingClientRect();
      return {
        key: link.getAttribute('data-defaults-change') ?? '',
        height: Math.round(box.height),
        href: link.getAttribute('href') ?? '',
      };
    }),
    offers: document.querySelectorAll('[data-flow-end-offer="github"]').length,
    heading: document.querySelector('.fy-spf__title')?.textContent ?? '',
  }));
  if (page.keys[0] !== 'onboarding.permissions') fails.push(`the list starts with ${page.keys[0]}, not permissions`);
  if (page.keys.length !== 8) fails.push(`${page.keys.length} rows, not 8`);
  if (page.links.length !== page.keys.length) fails.push('a row has no Change link');
  for (const link of page.links) {
    if (link.height < 44) fails.push(`${link.key} link is ${link.height}px tall`);
    if (!link.href.startsWith('/d/studio-mac/settings')) fails.push(`${link.key} links to ${link.href}`);
  }
  if (page.states.filter(state => state === 'later').length !== 1) fails.push('one row should be left for later');
  if (page.offers !== 1) fails.push(`${page.offers} GitHub offers`);

  const text = await textContrast(tab, { within: '[data-flow-end]', floor: 4.5 });
  if (text.checked < 5) fails.push(`contrast measured only ${text.checked} text runs`);
  for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
  const walk = await walkFocusRings(tab);
  for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
  for (const line of walk.violations) fails.push(`focus ring clipped: ${line}`);
  if (walk.stops.length < 1) fails.push(`the keyboard reached ${walk.stops.length} controls`);
  return { style, palette, mode, width, fails, warns };
};

describe('O6a: the closing page lists the defaults, in every style, light and dark, at four widths', () => {
  for (const width of WIDTHS)
    for (const mode of ['light', 'dark'] as const)
      it(`${width}-${mode}: ${STYLES.length} styles`, async () => {
        const { context, tab } = await session(width, mode);
        const failed: string[] = [];
        try {
          for (const entry of STYLES) {
            const keep =
              shotsDir !== '' &&
              ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light') || entry.id === 'studio');
            const row = await measureLook(
              tab,
              width,
              entry.id,
              entry.defaultPalette,
              mode,
              entry.loud === true,
              keep ? join(shotsDir, `defaults-${entry.id}-${width}-${mode}.png`) : undefined,
            );
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${entry.id}: ${row.fails.join('; ')}`);
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
      });
});

describe('O6a: every palette on one style', () => {
  for (const width of [390, 1_440] as const)
    for (const mode of ['light', 'dark'] as const)
      it(`${width}-${mode}: ${PALETTES.length} palettes of studio`, async () => {
        const { context, tab } = await session(width, mode);
        const failed: string[] = [];
        try {
          for (const palette of PALETTES) {
            const row = await measureLook(tab, width, 'studio', palette.id, mode, false);
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
      });
});
