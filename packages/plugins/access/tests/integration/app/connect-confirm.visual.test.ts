/**
 * Onboarding O4: the CONNECT page and the CONFIRM page, in a real browser over the pairing scene (`fixtures/pairing-scene.tsx`:
 * the REAL `PairingScreen`, fake data, the fixed fake pairing code only).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860 (the nightly grid, FY_VISUAL_GRID=full; the default
 * run samples ONE phone-light and ONE desktop-dark cell per scene, riskiest looks first, and every scene below still runs), for
 *   - `connect`        the Connect page as this width's device draws it (a phone below 600px: Scan is the primary; otherwise the pasted
 *                      link and Continue), the install disclosure CLOSED;
 *   - `connect-open`   the same page with the one disclosure "Ferretry isn't on that computer yet" OPEN;
 *   - `connect-other`  the other device kind (a computer at 390, a phone elsewhere);
 *   - `confirm`        the Confirm page: no machine-name field, the host's name is used.
 * Each look runs: the O1 frame geometry (block centred, actions 32px under the content, or stuck in view on a long page), no sideways
 * overflow, text contrast >= 4.5:1 (a LOUD style's contrast is a warning), the keyboard focus ring on every stop, and ONE primary.
 * Then every palette on one style at 390 and 1440.
 *
 * `FY_CONNECT_REPORT=<file>` writes the pass/fail table (markdown); `FY_CONNECT_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light) and the first look of each scene in every other width.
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
  cells,
  fullGrid,
  onePrimary,
  sceneBuilder,
  settled,
  sharedChromium,
  textContrast,
  walkFocusRings,
} from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CONNECT_SHOTS_DIR ?? '';
const reportFile = process.env.FY_CONNECT_REPORT ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-connect-confirm-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pairing-scene.tsx'],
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
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root" data-scroller="" style="height:100vh;overflow:auto"></div><script type="module" src="/app.js"></script></body></html>`;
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
    '| style | palette | mode | width | scene | result |',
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

/** The looks most likely to break a page, first: the sample takes the first match (a loud style, then a heavy-shadow one). */
const RISKIEST = ['exaggerated', 'neumorphism', 'antiposh', 'genz'];
const WIDTHS = [390, 768, 1_440, 1_860] as const;
const MODES = ['light', 'dark'] as const;
const SCENES = ['connect', 'connect-open', 'connect-other', 'confirm'] as const;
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

/** The scene's own query for one page: which device kind draws it and whether it is the pairing link's Confirm page. */
const queryOf = (scene: SceneName, width: number): string => {
  const phone = isPhone(width);
  const device = scene === 'connect-other' ? (phone ? 'desktop' : 'mobile') : phone ? 'mobile' : 'desktop';
  const arrival = scene === 'confirm' ? 'link' : 'cold';
  // A phone that can scan has a camera; the page opens it by itself.
  // The disclosure is hidden while the camera runs, so a phone's open-disclosure page is the one with no camera to run.
  const camera = device === 'mobile' && scene !== 'connect-open';
  return `arrival=${arrival}&device=${device}${camera ? '&scan=camera' : ''}&motion=reduced`;
};

const load = async (
  tab: Page,
  scene: SceneName,
  width: number,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
): Promise<void> => {
  await tab.goto(
    `${server?.url.origin ?? ''}/?${queryOf(scene, width)}&style=${style}&palette=${palette}&mode=${mode}`,
  );
  await tab.waitForSelector(scene === 'confirm' ? '[data-pairing-stage="confirm"]' : '[data-pairing-stage="browse"]');
  if (scene === 'connect-open') {
    await tab.locator('details[data-pair-install] summary').click();
    await tab.waitForSelector(
      'details[data-pair-install][open] [data-command-block], details[data-pair-install][open] code',
    );
  }
  // Fonts and the first paint settle before anything is measured.
  await settled(tab);
};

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
  await load(tab, scene, width, style, palette, mode);
  const fails: string[] = [];
  const warns: string[] = [];
  const centre = await blockCentred(tab);
  const attached = await actionsAttached(tab);
  if (!centre.overflows) {
    // The optical centre (0.40) holds for a page with room; an open disclosure nearly fills the stage and the share drifts toward 0.5.
    const wanted = scene === 'connect-open' ? { low: 0.38, high: 0.52 } : { low: 0.38, high: 0.42 };
    if (centre.share < wanted.low || centre.share > wanted.high) fails.push(`centred ${centre.share.toFixed(3)}`);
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
  // A phone whose camera is already running has no button to press: the viewfinder is the page's one act (nothing is primary).
  const filming = (await tab.locator('video:visible').count()) > 0;
  if (primaries.count > 1 || (primaries.count === 0 && !filming))
    fails.push(`${primaries.count} primaries (${primaries.labels.join(', ')})`);
  if (filming && primaries.count > 0) fails.push('a running camera and a primary at once');
  if (scene === 'confirm') {
    const fields = await tab.locator('[data-pairing-stage] input:not([type="hidden"])').count();
    if (fields > 0) fails.push(`Confirm has ${fields} field(s)`);
  }
  if (scene === 'connect' || scene === 'connect-other') {
    const open = await tab.locator('details[data-pair-install][open]').count();
    if (open > 0) fails.push('the install disclosure is open by default');
  }
  const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
  if (text.checked < 3) fails.push(`contrast measured only ${text.checked} text runs`);
  for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
  const walk = await walkFocusRings(tab);
  for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
  // A long page sticks its actions to the window's bottom edge, where a loud style's outer ring has no room by construction (the frame, O1).
  for (const line of walk.violations)
    if (!(centre.overflows && line.endsWith('on its bottom'))) fails.push(`focus ring clipped: ${line}`);
  if (walk.stops.length < 1) fails.push(`the keyboard reached ${walk.stops.length} controls`);
  return { style, palette, mode, width, scene, fails, warns };
};

/** One look of a matrix: the style with the palette it is measured in. */
interface Look {
  readonly style: string;
  readonly palette: string;
  readonly loud: boolean;
}

/**
 * The cells a matrix runs, grouped by width and scheme (one test per group, as before). The default run is the sample `cells()`
 * picks: the FIRST phone-light and the FIRST desktop-dark row, so the riskiest looks are listed first; the nightly run has every row.
 */
const groupedCells = (
  widths: readonly number[],
  looks: readonly Look[],
): readonly { readonly width: number; readonly mode: (typeof MODES)[number]; readonly looks: readonly Look[] }[] => {
  const all = looks.flatMap(look => widths.flatMap(width => MODES.map(scheme => ({ width, scheme, look }))));
  const groups = new Map<string, { width: number; mode: (typeof MODES)[number]; looks: Look[] }>();
  for (const cell of cells(all, { sample: ['look'] })) {
    const key = `${cell.width}-${cell.scheme}`;
    const group = groups.get(key) ?? { width: cell.width, mode: cell.scheme, looks: [] };
    group.looks.push(cell.look);
    groups.set(key, group);
  }
  return [...groups.values()];
};

/** A listed look sorts by its place in the list; every look NOT listed sorts after all of them. */
const riskRank = (id: string): number => (RISKIEST.includes(id) ? RISKIEST.indexOf(id) : RISKIEST.length);

const STYLE_LOOKS: readonly Look[] = [...STYLES]
  .sort((a, b) => riskRank(a.id) - riskRank(b.id))
  .map(entry => ({ style: entry.id, palette: entry.defaultPalette, loud: entry.loud === true }));

// The looks the default run measures (the first of each width and scheme), printed once.
if (!fullGrid())
  console.log(
    `connect-confirm default looks: ${groupedCells(WIDTHS, STYLE_LOOKS)
      .map(group => `${group.width}-${group.mode}: ${group.looks.map(look => look.style).join(',')}`)
      .join('; ')}`,
  );

describe('O4: Connect (closed and open) and Confirm, in every style, light and dark, at four widths', () => {
  // The four scenes (connect, connect-open, connect-other, confirm) are STATES: every one runs in the default run.
  for (const scene of SCENES)
    for (const group of groupedCells(WIDTHS, STYLE_LOOKS))
      it(`${group.width}-${group.mode}: ${scene} in ${group.looks.length} styles`, async () => {
        const { context, tab } = await session(group.width, group.mode);
        const failed: string[] = [];
        try {
          for (const look of group.looks) {
            // Each look loads its own page: the focus walk starts where the last one left the keyboard.
            const row = await measureLook(tab, scene, group.width, look.style, look.palette, group.mode, look.loud);
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${look.style}: ${row.fails.join('; ')}`);
            if (
              shotsDir !== '' &&
              ((group.width === 390 && group.mode === 'dark') ||
                (group.width === 1_440 && group.mode === 'light') ||
                look.style === 'studio')
            )
              await tab.screenshot({
                path: join(shotsDir, `${scene}-${look.style}-${group.width}-${group.mode}.png`),
              });
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), `looks that failed a hard check`).toBe('');
      });
});

describe('O4: every palette on one style', () => {
  const palettes: readonly Look[] = PALETTES.map(palette => ({ style: 'studio', palette: palette.id, loud: false }));
  for (const scene of ['connect', 'confirm'] as const)
    for (const group of groupedCells([390, 1_440], palettes))
      it(`${group.width}-${group.mode}: ${scene} in ${group.looks.length} palettes of studio`, async () => {
        const { context, tab } = await session(group.width, group.mode);
        const failed: string[] = [];
        try {
          for (const look of group.looks) {
            const row = await measureLook(tab, scene, group.width, 'studio', look.palette, group.mode, false);
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${look.palette}: ${row.fails.join('; ')}`);
            if (
              shotsDir !== '' &&
              ((group.width === 390 && group.mode === 'dark') || (group.width === 1_440 && group.mode === 'light'))
            )
              await tab.screenshot({
                path: join(shotsDir, `palette-${scene}-${look.palette}-${group.width}-${group.mode}.png`),
              });
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
      });
});
