/**
 * THE "SIGN IN TO YOUR AI TOOLS" STEP (onboarding O6b) in a real browser over fake data (`fixtures/sign-in-step-scene.tsx`: the REAL
 * `createSignInPanel` drawn by the REAL `FlowPage`, with Logins' REAL sign-in panels placed in the slots it mounts them in).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860, for three states of the page:
 *   - `ready`    both tools signed in (the page was shown, then both signed in): every row Ready, nothing to press but Next;
 *   - `one`      Claude is Ready, Codex needs a sign-in: its row is open with Sign in and Use an API key;
 *   - `signing`  Sign in pressed on Codex: its OWN flow (the real Logins panel) shows its link inside the row's detail;
 *   - `personal` / `work`  as `one`, but every login file already names that pool (the Personal / Work choice shows it chosen).
 * Every state draws ONE two-way Personal / Work choice per login that exists (here both tools': two), nothing chosen unless a file names it.
 * Each look runs: the O1 frame geometry (block centred, actions 32px under the content, or stuck in view on a long page), no sideways
 * overflow, every row 44-88px tall, ONE pill per row, text contrast >= 4.5:1 (a LOUD style's contrast is a warning), the keyboard
 * focus ring on every stop, and ONE primary (while a flow is open its own "Finish sign-in" form answer is the second, declared). Then every palette on one style at 390 and 1440.
 *
 * `FY_SIGN_IN_STEP_REPORT=<file>` writes the pass/fail table (markdown); `FY_SIGN_IN_STEP_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light, and studio in every width).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { PALETTES, STYLES } from '@ferretry/app';
import {
  actionsAttached,
  blockCentred,
  onePrimary,
  sceneBuilder,
  sharedChromium,
  textContrast,
  walkFocusRings,
} from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SIGN_IN_STEP_SHOTS_DIR ?? '';
const reportFile = process.env.FY_SIGN_IN_STEP_REPORT ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-sign-in-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/sign-in-step-scene.tsx'],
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
    '| style | palette | mode | width | state | result |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      row =>
        `| ${row.style} | ${row.palette} | ${row.mode} | ${row.width} | ${row.scene} | ${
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

interface Row {
  readonly style: string;
  readonly palette: string;
  readonly mode: 'light' | 'dark';
  readonly width: number;
  readonly scene: string;
  readonly fails: readonly string[];
  readonly warns: readonly string[];
}
const rows: Row[] = [];

const WIDTHS = [390, 768, 1_440, 1_860] as const;
const SCENES = ['ready', 'one', 'signing', 'personal', 'work'] as const;
type SceneName = (typeof SCENES)[number];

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

const load = async (
  tab: Page,
  scene: SceneName,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
): Promise<void> => {
  await tab.goto(
    `${server?.url.origin ?? ''}/?state=${scene === 'personal' || scene === 'work' ? `one&pool=${scene}` : scene}&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
  );
  await tab.waitForSelector('[data-choice="claude-code"]');
  await tab.waitForSelector('[data-pool-choice="codex-main"]');
  if (scene === 'ready') {
    // Both tools were signed out when the page was shown; a moment later the machine says both are signed in.
    await tab.waitForSelector('[data-choice="codex"] .fy-cl__pill[data-status="ready"]');
    await tab.waitForSelector('[data-choice="claude-code"] .fy-cl__pill[data-status="ready"]');
  }
  if (scene === 'signing') {
    await tab.locator('[data-sign-in-way="sign-in"]').click();
    await tab.waitForSelector('[data-sign-in-detail="codex"] [data-sign-in-steps]');
  }
  await tab.waitForTimeout(300);
};

/** What the page itself says, read off the DOM. */
const read = async (tab: Page) =>
  await tab.evaluate(() => ({
    rows: [...document.querySelectorAll<HTMLElement>('[data-choice]')].map(row => ({
      id: row.getAttribute('data-choice') ?? '',
      height: Math.round(row.getBoundingClientRect().height),
      pills: [...row.querySelectorAll('.fy-cl__pill')].map(pill => pill.textContent ?? ''),
      status: row.querySelector('.fy-cl__pill')?.getAttribute('data-status') ?? '',
      pillWrapped: (() => {
        const title = row.querySelector('.fy-cl__title')?.getBoundingClientRect();
        const pill = row.querySelector('.fy-cl__pill')?.getBoundingClientRect();
        return title !== undefined && pill !== undefined && pill.top >= title.bottom - 1;
      })(),
      text: row.textContent ?? '',
    })),
    ways: [...document.querySelectorAll('[data-sign-in-way]')].map(way => way.getAttribute('data-sign-in-way')),
    flows: document.querySelectorAll('[data-sign-in-detail] [data-sign-in-steps]').length,
    label: document.querySelector('[data-step-progress]')?.textContent ?? '',
    pools: [...document.querySelectorAll<HTMLElement>('[data-pool-choice]')].map(group => {
      const box = group.getBoundingClientRect();
      return {
        id: group.getAttribute('data-pool-choice') ?? '',
        words: [...group.querySelectorAll('[role="radio"]')].map(radio => radio.textContent ?? ''),
        checked: [...group.querySelectorAll('[aria-checked="true"]')].map(
          radio => radio.getAttribute('data-segment') ?? '',
        ),
        segmentHeight: Math.min(
          ...[...group.querySelectorAll('[role="radio"]')].map(radio => radio.getBoundingClientRect().height),
        ),
        inside: box.left >= 0 && box.right <= document.documentElement.clientWidth,
      };
    }),
  }));

/** One look through every hard and soft check. */
const measureLook = async (
  tab: Page,
  scene: SceneName,
  width: number,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
  loud: boolean,
): Promise<Row> => {
  await load(tab, scene, style, palette, mode);
  const fails: string[] = [];
  const warns: string[] = [];
  const centre = await blockCentred(tab);
  const attached = await actionsAttached(tab);
  if (!centre.overflows) {
    // The optical centre (0.40) holds for a page with room; a tall page nearly fills the stage and the share drifts toward 0.5.
    if (centre.share < 0.3 || centre.share > 0.52) fails.push(`centred ${centre.share.toFixed(3)}`);
    if (Math.abs(centre.offset) > 2) fails.push(`offset ${centre.offset.toFixed(1)}`);
    if (Math.abs(attached.gap - 32) > 2) fails.push(`actions gap ${attached.gap.toFixed(1)}`);
  } else if (!attached.inViewport) fails.push('the actions are not in view on a long page');
  const overflow = await tab.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.body.scrollWidth - document.body.clientWidth,
    ),
  );
  if (overflow > 0) fails.push(`sideways overflow ${overflow}px`);
  const primaries = await onePrimary(tab);
  // While a flow is open its own form has ONE answer of its own (Logins' "Finish sign-in", the paste that ends the flow): the page's
  // footer Next is then refused until it is done. That second primary is the flow's, inherited unchanged from Logins' panels (declared
  // in the PR); every other state has exactly one.
  const expected = scene === 'signing' ? 2 : 1;
  if (primaries.count !== expected)
    fails.push(`${primaries.count} primaries, not ${expected} (${primaries.labels.join(', ')})`);
  if (scene === 'signing' && !primaries.labels.some(label => /finish sign-in/iu.test(label)))
    fails.push(`the open flow's own Finish is not one of the primaries (${primaries.labels.join(', ')})`);

  const page = await read(tab);
  if (page.rows.length !== 2) fails.push(`${page.rows.length} rows, not the 2 ticked tools`);
  for (const row of page.rows) {
    if (row.height < 44 || row.height > (row.pillWrapped ? 112 : 88)) fails.push(`${row.id} is ${row.height}px tall`);
    if (row.pills.length !== 1) fails.push(`${row.id} has ${row.pills.length} pills`);
  }
  if (!page.label.includes('Sign in')) fails.push(`the step bar is not named: ${page.label}`);
  if (page.pools.length !== 2) fails.push(`${page.pools.length} Personal / Work choices, not one per login (2)`);
  const pooled = scene === 'personal' || scene === 'work' ? scene : undefined;
  for (const pool of page.pools) {
    if (pool.words.join('/') !== 'Personal/Work') fails.push(`${pool.id} offers ${pool.words.join('/')}`);
    if (pool.checked.join(',') !== (pooled ?? ''))
      fails.push(`${pool.id} shows ${pool.checked.join(',') || 'nothing'} chosen`);
    if (pool.segmentHeight < 44) fails.push(`${pool.id} segments are ${pool.segmentHeight}px tall`);
    if (!pool.inside) fails.push(`${pool.id} runs off the screen`);
  }
  const statusOf = (id: string) => page.rows.find(row => row.id === id)?.status;
  if (scene === 'ready') {
    if (statusOf('claude-code') !== 'ready' || statusOf('codex') !== 'ready') fails.push('a row is not Ready');
    if (page.ways.length > 0) fails.push(`Ready rows still offer ${page.ways.join(',')}`);
  } else {
    if (statusOf('claude-code') !== 'ready') fails.push('Claude is not Ready');
    if (statusOf('codex') !== 'needs-sign-in')
      fails.push(`Codex is ${statusOf('codex') ?? 'missing'}, not needing a sign-in`);
  }
  if ((scene === 'one' || pooled !== undefined) && page.ways.join(',') !== 'sign-in,key')
    fails.push(`the open row offers ${page.ways.join(',')}`);
  if (scene === 'signing' && page.flows !== 1) fails.push(`${page.flows} flows open, not Codex's one`);

  const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
  if (text.checked < 3) fails.push(`contrast measured only ${text.checked} text runs`);
  for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
  const walk = await walkFocusRings(tab);
  for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
  for (const line of walk.violations)
    if (!(centre.overflows && line.endsWith('on its bottom'))) fails.push(`focus ring clipped: ${line}`);
  if (walk.stops.length < 1) fails.push(`the keyboard reached ${walk.stops.length} controls`);
  return { style, palette, mode, width, scene, fails, warns };
};

describe('O6b: the Sign in page, in every style, light and dark, at four widths', () => {
  for (const width of WIDTHS)
    for (const mode of ['light', 'dark'] as const)
      for (const scene of SCENES)
        it(`${width}-${mode}: ${scene} in ${STYLES.length} styles`, async () => {
          const { context, tab } = await session(width, mode);
          const failed: string[] = [];
          try {
            for (const entry of STYLES) {
              const row = await measureLook(
                tab,
                scene,
                width,
                entry.id,
                entry.defaultPalette,
                mode,
                entry.loud === true,
              );
              rows.push(row);
              if (row.fails.length > 0) failed.push(`${entry.id}: ${row.fails.join('; ')}`);
              if (
                shotsDir !== '' &&
                ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light') || entry.id === 'studio')
              )
                await tab.screenshot({ path: join(shotsDir, `${scene}-${entry.id}-${width}-${mode}.png`) });
            }
          } finally {
            await context.close();
          }
          expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
        });
});

describe('O6b: every palette on one style', () => {
  for (const width of [390, 1_440] as const)
    for (const mode of ['light', 'dark'] as const)
      it(`${width}-${mode}: one to sign in in ${PALETTES.length} palettes of studio`, async () => {
        const { context, tab } = await session(width, mode);
        const failed: string[] = [];
        try {
          for (const palette of PALETTES) {
            const row = await measureLook(tab, 'one', width, 'studio', palette.id, mode, false);
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
      });
});
