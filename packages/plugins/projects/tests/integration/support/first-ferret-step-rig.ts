/**
 * THE "YOUR FIRST FERRET" STEP (onboarding O7) in a real browser over fake data (`fixtures/first-ferret-scene.tsx`: the REAL
 * `createFirstFerretStep` panel inside the shell's step frame, its own act ("Start ferret") as the footer's one primary).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860, for four states of the page:
 *   - `one`   one tool ready, two scan folders (no "Runs on" segment);
 *   - `two`   Claude and Codex ready (the "Runs on" segment is drawn);
 *   - `none`  the scan found nothing (a new empty project is the one row, chosen);
 *   - `off`   no tool ready (one sentence says so; Start is disabled).
 * Each look runs: the O1 frame geometry (block centred, actions 32px under the content, or stuck in view on a long page), no sideways
 * overflow, the prompt box first with ONE chip pressed, rows 44px or taller, text contrast >= 4.5:1 (a LOUD style's contrast is a
 * warning), the keyboard focus ring on every stop, and ONE primary. Then every palette on one style at 390 and 1440.
 *
 * `FY_FIRST_FERRET_REPORT=<file>` writes the pass/fail table (markdown); `FY_FIRST_FERRET_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light, and studio in every width).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { PALETTES, STYLES } from '@ferretry/app';
import {
  actionsAttached,
  blockCentred,
  onePrimary,
  sceneBuilder,
  settled,
  sharedChromium,
  textContrast,
  walkFocusRings,
} from '@ferretry/app/testing/browser';
import { setLook } from './live-look.ts';

/** The part of the matrix one file runs: the blocking file a few looks, the realworld file all of them (assertions are the same). */
export interface FirstFerretStepOptions {
  /** The (width, scheme) pairs the "every style" matrix visits. */
  readonly pairs: readonly (readonly [number, 'light' | 'dark'])[];
  /** Style ids to draw; omitted: every style. */
  readonly styles?: readonly string[];
  /** Also run "every palette on one style". */
  readonly palettes: boolean;
}

export function registerFirstFerretStep(options: FirstFerretStepOptions): void {
  setDefaultTimeout(240_000);

  const packageRoot = resolve(import.meta.dir, '../app');
  const shotsDir = process.env.FY_FIRST_FERRET_SHOTS_DIR ?? '';
  const reportFile = process.env.FY_FIRST_FERRET_REPORT ?? '';

  let browser: Browser;
  let directory = '';
  let server: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ferretry-first-ferret-'));
    const child = Bun.spawn(
      [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/first-ferret-scene.tsx'],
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

  const ALL_SCENES = ['one', 'two', 'none', 'off'] as const;
  type SceneName = (typeof ALL_SCENES)[number];
  const SCENES: readonly SceneName[] = ALL_SCENES;
  const styleList = STYLES.filter(candidate => options.styles === undefined || options.styles.includes(candidate.id));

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

  /**
   * Draws one look. `live` puts the look on the page that is already open (the scene reads style and palette once, into
   * attributes on <html>); the first look of a case loads the page for real, so the state (scene) is always read at boot.
   */
  const load = async (
    tab: Page,
    scene: SceneName,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
    live: boolean,
  ): Promise<void> => {
    if (live) await setLook(tab, style, palette);
    else {
      await tab.goto(
        `${server?.url.origin ?? ''}/?state=${scene}&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
      );
      await tab.waitForSelector('[data-scene-ready] [data-first-ferret-job]');
    }
    // Every read after this one (contrast, geometry) is of a settled page: a 120 ms colour transition still in flight on a loaded
    // runner gave "Start ferret" 1.92:1 once in CI. settled() ends every finite animation and leaves a looping one (a spinner) alone.
    await settled(tab);
  };

  /** What the page itself says, read off the DOM. */
  const read = async (tab: Page) =>
    await tab.evaluate(() => ({
      firstChild: document
        .querySelector('[data-onboarding-step-body="first-ferret"]')
        ?.firstElementChild?.getAttribute('data-first-ferret-job'),
      prompt: (document.querySelector('[data-first-ferret-prompt]') as HTMLTextAreaElement | null)?.value ?? '',
      pressed: document.querySelectorAll('[data-first-ferret-chip][aria-pressed="true"]').length,
      chips: document.querySelectorAll('[data-first-ferret-chip]').length,
      rows: [...document.querySelectorAll<HTMLElement>('[data-choice]')].map(row => ({
        id: row.getAttribute('data-choice') ?? '',
        height: Math.round(row.getBoundingClientRect().height),
        checked: row.querySelector('input')?.checked === true,
      })),
      segment: document.querySelector('[data-first-ferret-runtime]') !== null,
      refused: document.querySelector('[data-first-ferret-refused]')?.textContent ?? '',
      startDisabled: (document.querySelector('[data-step-next]') as HTMLButtonElement | null)?.disabled === true,
      label: document.querySelector('[data-step-progress]')?.textContent ?? '',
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
    live: boolean,
  ): Promise<Row> => {
    await load(tab, scene, style, palette, mode, live);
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
    if (primaries.count !== 1) fails.push(`${primaries.count} primaries, not 1 (${primaries.labels.join(', ')})`);
    else if (!/start ferret/iu.test(primaries.labels[0] ?? '')) fails.push(`the primary is ${primaries.labels[0]}`);

    const page = await read(tab);
    if (page.firstChild !== '') fails.push('the prompt box is not first');
    if (!page.prompt.startsWith('Explain what this project does')) fails.push('the first job is not prefilled');
    if (page.chips !== 4 || page.pressed !== 1)
      fails.push(`${page.pressed} of ${page.chips} chips pressed, not 1 of 4`);
    const wantRows = scene === 'none' ? 1 : 3;
    if (page.rows.length !== wantRows) fails.push(`${page.rows.length} rows, not ${wantRows}`);
    if (page.rows.filter(row => row.checked).length !== 1) fails.push('not exactly one row chosen');
    const chosen = page.rows.find(row => row.checked)?.id;
    if (scene === 'none' ? chosen !== '__new-project__' : chosen !== '/home/sam/atlas')
      fails.push(`the chosen row is ${chosen}`);
    for (const row of page.rows)
      if (row.height < 44 || row.height > 112) fails.push(`${row.id} is ${row.height}px tall`);
    if (page.segment !== (scene === 'two')) fails.push(`the tool segment ${page.segment ? 'is' : 'is not'} drawn`);
    if (scene === 'off') {
      if (!page.refused.includes('No AI tool is ready')) fails.push('no sentence says no tool is ready');
      if (!page.startDisabled) fails.push('Start is enabled with no tool ready');
    } else if (page.refused !== '' || page.startDisabled)
      fails.push('Start is refused or disabled when it should not be');
    if (!page.label.includes('First ferret')) fails.push(`the step bar is not named: ${page.label}`);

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

  describe('O7: the First ferret step, in every style, light and dark, at four widths', () => {
    for (const [width, mode] of options.pairs)
      for (const scene of SCENES)
        it(`${width}-${mode}: ${scene} in ${styleList.length} styles`, async () => {
          const { context, tab } = await session(width, mode);
          const failed: string[] = [];
          try {
            for (const [index, entry] of styleList.entries()) {
              const row = await measureLook(
                tab,
                scene,
                width,
                entry.id,
                entry.defaultPalette,
                mode,
                entry.loud === true,
                index > 0,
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

  if (options.palettes)
    describe('O7: every palette on one style', () => {
      for (const width of [390, 1_440] as const)
        for (const mode of ['light', 'dark'] as const)
          it(`${width}-${mode}: one tool ready in ${PALETTES.length} palettes of studio`, async () => {
            const { context, tab } = await session(width, mode);
            const failed: string[] = [];
            try {
              for (const [index, palette] of PALETTES.entries()) {
                const row = await measureLook(tab, 'one', width, 'studio', palette.id, mode, false, index > 0);
                rows.push(row);
                if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
              }
            } finally {
              await context.close();
            }
            expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
          });
    });
}
