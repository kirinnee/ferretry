/**
 * "BRING YOUR SETUP OVER?" IN A REAL BROWSER: the real page in the app's own step frame over a fixed fake machine
 * (`fixtures/your-setup-scene.tsx`), at 390 / 768 / 1440 / 1860, light and dark, in every style x its default palette, for the
 * three states the design names: one tool, two tools, and Choose open. Each look runs:
 *
 *   - the block is centred (0.40 above / below) and the actions sit 32px under it, when the page fits;
 *   - no sideways overflow;
 *   - text contrast >= 4.5:1 (a LOUD style's contrast is a warning, `StyleEntry.loud`) and the keyboard focus ring on every stop;
 *   - ONE primary (the footer's Next): the page draws no button of its own;
 *   - every choice row is at least 44px tall.
 *
 * `FY_YOUR_SETUP_REPORT=<file>` writes the pass/fail table (markdown); `FY_YOUR_SETUP_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light) for each state.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STYLES } from '@ferretry/app';
import {
  actionsAttached,
  blockCentred,
  onePrimary,
  sceneBuilder,
  sharedChromium,
  textContrast,
  walkFocusRings,
} from '@ferretry/app/testing/browser';
import type { Browser, BrowserContext, Page } from 'playwright-core';

setDefaultTimeout(180_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_YOUR_SETUP_SHOTS_DIR ?? '';
const reportFile = process.env.FY_YOUR_SETUP_REPORT ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-your-setup-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/your-setup-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the your-setup scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const STATES = [
  { state: 'one-tool', scene: 'one', choose: false },
  { state: 'two-tools', scene: 'two', choose: false },
  { state: 'choose-open', scene: 'one', choose: true },
] as const;
type State = (typeof STATES)[number];

interface Row {
  readonly style: string;
  readonly mode: string;
  readonly width: number;
  readonly state: string;
  readonly fails: readonly string[];
  readonly warns: readonly string[];
}
const rows: Row[] = [];

const session = async (width: number, scheme: 'light' | 'dark'): Promise<{ context: BrowserContext; tab: Page }> => {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 800 : 900 },
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    isMobile: phone,
    colorScheme: scheme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  return { context, tab };
};

const measureLook = async (
  tab: Page,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
  width: number,
  entry: State,
  loud: boolean,
): Promise<Row> => {
  await tab.goto(`${server?.url.origin ?? ''}/?scene=${entry.scene}&style=${style}&palette=${palette}&mode=${mode}`);
  await tab.waitForSelector('[data-your-setup-tool]');
  if (entry.choose) {
    await tab.locator('[data-your-setup-tool] [data-choice="choose"]').first().click();
    await tab.waitForSelector('[data-found-list]');
  }
  // The frame holds the top only once the page has stood at one height for 400 ms (it centres while content still arrives).
  await tab.waitForTimeout(700);
  const fails: string[] = [];
  const warns: string[] = [];
  const tools = await tab.locator('[data-your-setup-tool]').count();
  if (tools !== (entry.scene === 'two' ? 2 : 1)) fails.push(`${tools} tool lists`);
  const centre = await blockCentred(tab);
  if (!centre.overflows) {
    if (Math.abs(centre.share - 0.4) > 0.02) fails.push(`centred ${centre.share.toFixed(3)}`);
    if (Math.abs(centre.offset) > 2) fails.push(`offset ${centre.offset.toFixed(1)}`);
    const attached = await actionsAttached(tab);
    if (Math.abs(attached.gap - 32) > 2) fails.push(`actions gap ${attached.gap.toFixed(1)}`);
  }
  const overflow = await tab.evaluate(() => {
    const scroller = (document.querySelector('[data-scroller]') ?? document.documentElement) as HTMLElement;
    return Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      scroller.scrollWidth - scroller.clientWidth,
    );
  });
  if (overflow > 0) fails.push(`sideways overflow ${overflow}px`);
  const primary = await onePrimary(tab);
  if (primary.count !== 1) fails.push(`primaries ${primary.count}`);
  const ownButtons = await tab.locator('[data-your-setup] button').count();
  if (ownButtons > 0) fails.push(`the page draws ${ownButtons} button(s) of its own`);
  const shortRows = await tab.evaluate(
    () =>
      [...document.querySelectorAll('[data-your-setup-tool] .fy-cl__row')].filter(
        row => row.getBoundingClientRect().height < 44,
      ).length,
  );
  if (shortRows > 0) fails.push(`${shortRows} choice rows under 44px`);
  const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
  if (text.checked < 4) fails.push(`contrast measured only ${text.checked} text runs`);
  for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
  const walk = await walkFocusRings(tab);
  for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
  for (const line of walk.violations) fails.push(`focus ring clipped: ${line}`);
  if (walk.stops.length < 2) fails.push(`the keyboard reached ${walk.stops.length} controls`);
  return { style, mode, width, state: entry.state, fails, warns };
};

describe('Bring your setup over?: every style x its default palette x light + dark x one tool, two tools, Choose open', () => {
  for (const width of [390, 768, 1_440, 1_860] as const)
    for (const mode of ['light', 'dark'] as const)
      for (const entry of STATES)
        it(`${width}-${mode}: ${entry.state} in ${STYLES.length} styles`, async () => {
          const { context, tab } = await session(width, mode);
          const failed: string[] = [];
          try {
            for (const style of STYLES) {
              const row = await measureLook(
                tab,
                style.id,
                style.defaultPalette,
                mode,
                width,
                entry,
                style.loud === true,
              );
              rows.push(row);
              if (row.fails.length > 0) failed.push(`${style.id}: ${row.fails.join('; ')}`);
              if (shotsDir !== '' && ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light')))
                await tab.screenshot({ path: join(shotsDir, `${entry.state}-${style.id}-${width}-${mode}.png`) });
            }
          } finally {
            await context.close();
          }
          expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
        });
});

afterAll(async () => {
  if (reportFile === '') return;
  const failed = rows.filter(row => row.fails.length > 0);
  const lines = [
    '| width | mode | state | looks | hard fails | warnings |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...new Set(rows.map(row => `${row.width}|${row.mode}|${row.state}`))].map(key => {
      const [width, mode, state] = key.split('|');
      const group = rows.filter(row => `${row.width}|${row.mode}|${row.state}` === key);
      const bad = group.filter(row => row.fails.length > 0).length;
      const soft = group.filter(row => row.warns.length > 0).length;
      return `| ${width} | ${mode} | ${state} | ${group.length} | ${bad === 0 ? 'PASS (0)' : `FAIL (${bad})`} | ${soft} |`;
    }),
    '',
    `${rows.length} looks, ${failed.length} hard fails.`,
    ...failed.map(row => `- ${row.width} ${row.mode} ${row.state} ${row.style}: ${row.fails.join('; ')}`),
  ];
  await writeFile(reportFile, `${lines.join('\n')}\n`);
});
