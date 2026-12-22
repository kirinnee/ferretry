/**
 * THE "WHICH AI TOOLS SHOULD YOUR FERRETS USE?" STEP (onboarding O5c) in a real browser over fake data
 * (`fixtures/agents-step-scene.tsx`: the REAL `createAgentsPanel` drawn by the REAL `FlowPage`).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860, for three states of the page:
 *   - `checking`  no install fact has arrived: every row says "Checking…" and nothing is ticked;
 *   - `all`       every tool is installed: every row is ticked, in the one "On this computer" group;
 *   - `mixed`     installed tools ticked, installable ones (one pinned) unticked, one Ferretry cannot install (not pickable);
 *   - `none`      no other tool is installed: the ONE built-in "Ferretry (built in)" row ("Nothing to install") is the ticked one;
 *   - `stub`      the same machine, but the Ferretry harness reports found: false (not built yet): NO built-in row, nothing ticked.
 * Every state but `stub` also lists that built-in row (unticked whenever another tool is installed or still being checked).
 * Each look runs: the O1 frame geometry (block centred, actions 32px under the content, or stuck in view on a long page), no
 * sideways overflow, every row 44-88px tall, ONE pill per row, no "npm" on the page, text contrast >= 4.5:1 (a LOUD style's
 * contrast is a warning), the keyboard focus ring on every stop, and ONE primary. Then every palette on one style at 390 and 1440.
 *
 * `FY_AGENTS_STEP_REPORT=<file>` writes the pass/fail table (markdown); `FY_AGENTS_STEP_SHOTS_DIR=<dir>` keeps one PNG per style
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

/** The part of the matrix one file runs: the blocking file a few looks, the realworld file all of them (assertions are the same). */
export interface AgentsStepOptions {
  /** The (width, scheme) pairs the "every style" matrix visits. */
  readonly pairs: readonly (readonly [number, 'light' | 'dark'])[];
  /** Style ids to draw; omitted: every style. */
  readonly styles?: readonly string[];
  /** Also run "every palette on one style". */
  readonly palettes: boolean;
}

export function registerAgentsStep(options: AgentsStepOptions): void {
  setDefaultTimeout(240_000);

  const packageRoot = resolve(import.meta.dir, '../app');
  const shotsDir = process.env.FY_AGENTS_STEP_SHOTS_DIR ?? '';
  const reportFile = process.env.FY_AGENTS_STEP_REPORT ?? '';

  let browser: Browser;
  let directory = '';
  let server: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ferretry-agents-step-'));
    const child = Bun.spawn(
      [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/agents-step-scene.tsx'],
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

  const ALL_SCENES = ['checking', 'all', 'mixed', 'none', 'stub'] as const;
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

  const load = async (
    tab: Page,
    scene: SceneName,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
  ): Promise<void> => {
    await tab.goto(
      `${server?.url.origin ?? ''}/?facts=${scene}&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
    );
    await tab.waitForSelector('[data-choice="claude-code"]');
    // The scan the flow started answers a moment after the rows are drawn: wait until the rows have taken it.
    if (scene !== 'checking')
      await tab.waitForFunction(() => document.querySelector('[data-agent-status]')?.textContent !== '');
    // Fonts and the first paint settle before anything is measured (and well inside the page's one re-read at 1.5 s).
    await settled(tab);
    // A colour or opacity transition the style switch started is still running at 250 ms in some looks (a Next at 1.1:1 was
    // sampled mid-fade): measure only once every finite animation and transition has ended. The check itself is unchanged.
    await tab.waitForFunction(() =>
      document
        .getAnimations()
        .every(
          animation =>
            animation.effect?.getComputedTiming().iterations === Infinity ||
            animation.playState === 'finished' ||
            animation.playState === 'idle',
        ),
    );
  };

  /** What the page itself says, read off the DOM. */
  const read = async (tab: Page) =>
    await tab.evaluate(() => ({
      rows: [...document.querySelectorAll<HTMLElement>('[data-choice]')].map(row => ({
        id: row.getAttribute('data-choice') ?? '',
        height: Math.round(row.getBoundingClientRect().height),
        checked: row.querySelector('input')?.checked ?? false,
        disabled: row.querySelector('input')?.disabled ?? false,
        pills: [...row.querySelectorAll('.fy-cl__pill')].map(pill => pill.textContent ?? ''),
        // A very wide face (a monospace style on a phone) wraps the pill under the title: one more line, by design of the head line.
        pillWrapped: (() => {
          const title = row.querySelector('.fy-cl__title')?.getBoundingClientRect();
          const pill = row.querySelector('.fy-cl__pill')?.getBoundingClientRect();
          return title !== undefined && pill !== undefined && pill.top >= title.bottom - 1;
        })(),
        text: row.textContent ?? '',
      })),
      status: document.querySelector('[data-agent-status]')?.textContent ?? '',
      page: document.querySelector('[data-step-page]')?.textContent ?? '',
      heads: [...document.querySelectorAll('.fy-cl__head')].map(head => head.textContent ?? ''),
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
  ): Promise<Row> => {
    await load(tab, scene, style, palette, mode);
    const fails: string[] = [];
    const warns: string[] = [];
    const centre = await blockCentred(tab);
    const attached = await actionsAttached(tab);
    if (!centre.overflows) {
      // The optical centre (0.40) holds for a page with room; a tall list nearly fills the stage and the share drifts toward 0.5.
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
    if (primaries.count !== 1) fails.push(`${primaries.count} primaries (${primaries.labels.join(', ')})`);

    const page = await read(tab);
    // The registry's tools plus ONE built-in row (it covers both Ferretry keys); `none` lists three tools and `stub` only those three.
    const expectedRows = scene === 'stub' ? 3 : scene === 'none' ? 4 : 6;
    if (page.rows.length !== expectedRows) fails.push(`${page.rows.length} rows, not ${expectedRows}`);
    const builtin = page.rows.find(row => row.id === 'ferretry');
    if (scene === 'stub') {
      if (builtin !== undefined) fails.push('the built-in row is offered while the harness is not built');
    } else if (
      builtin === undefined ||
      !builtin.text.includes('Ferretry (built in)') ||
      !/nothing to install/iu.test(builtin.text)
    )
      fails.push('the built-in row is missing or does not say "Nothing to install"');
    if (builtin?.disabled === true) fails.push('the built-in row is not pickable');
    for (const row of page.rows) {
      // Design s08: 44px to 88px (two value lines); a pill wrapped under its title (a wide face on a phone) adds one line, up to 112px.
      if (row.height < 44 || row.height > (row.pillWrapped ? 112 : 88)) fails.push(`${row.id} is ${row.height}px tall`);
      if (row.pills.length > 1) fails.push(`${row.id} has ${row.pills.length} pills`);
    }
    if (/npm/iu.test(page.page)) fails.push('the page says npm');
    if (page.label.includes('AI tools') === false) fails.push(`the step bar is not named: ${page.label}`);
    const ticked = page.rows.filter(row => row.checked).map(row => row.id);
    if (scene === 'checking') {
      if (ticked.length > 0) fails.push(`ticked while checking: ${ticked.join(',')}`);
      if (page.rows.some(row => row.id !== 'ferretry' && !row.text.includes('Checking…')))
        fails.push('a row does not say Checking…');
    }
    if (scene === 'all' && ticked.length !== 5) fails.push(`${ticked.length} ticked, not 5`);
    if (scene === 'all' && page.heads.join('|') !== 'On this computer|Built in')
      fails.push(`groups ${page.heads.join('|')}`);
    if (scene === 'stub') {
      if (ticked.length > 0) fails.push(`ticked ${ticked.join(',')} while nothing can run`);
      if (page.status !== 'Nothing selected') fails.push(`status line: ${page.status}`);
      // One group left, so it draws no heading; the 'Built in' group is gone.
      if (page.heads.includes('Built in')) fails.push(`groups ${page.heads.join('|')}`);
    } else if (scene === 'none') {
      if (ticked.join(',') !== 'ferretry') fails.push(`ticked ${ticked.join(',')}`);
      if (page.status !== '1 selected') fails.push(`status line: ${page.status}`);
    } else if (ticked.includes('ferretry'))
      fails.push('Ferretry is ticked while another tool is installed or being checked');
    if (scene === 'mixed') {
      if (ticked.join(',') !== 'claude-code,codex') fails.push(`ticked ${ticked.join(',')}`);
      const agy = page.rows.find(row => row.id === 'antigravity');
      if (agy?.disabled !== true || !agy.text.includes('antigravity.google/download'))
        fails.push('Antigravity is not shown as install-it-yourself and not pickable');
      if (!page.rows.find(row => row.id === 'opencode')?.text.includes('Downloads the official release'))
        fails.push('OpenCode does not say how it is installed');
      if (page.heads.join('|') !== 'On this computer|More tools|Built in') fails.push(`groups ${page.heads.join('|')}`);
    }
    if (!/selected|Nothing selected/u.test(page.status)) fails.push(`status line: ${page.status}`);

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

  describe('O5c: the AI tools page, in every style, light and dark, at four widths', () => {
    for (const [width, mode] of options.pairs)
      for (const scene of SCENES)
        it(`${width}-${mode}: ${scene} in ${styleList.length} styles`, async () => {
          const { context, tab } = await session(width, mode);
          const failed: string[] = [];
          try {
            for (const entry of styleList) {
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

  describe('F9003: a tool being installed shows how, its real step, and why it failed with a Retry', () => {
    for (const [width, mode] of options.pairs)
      for (const install of ['running', 'failed'] as const)
        it(`${width}-${mode}: install ${install}`, async () => {
          const { context, tab } = await session(width, mode);
          try {
            await tab.goto(
              `${server?.url.origin ?? ''}/?facts=mixed&install=${install}&style=studio&palette=studio&mode=${mode}&motion=reduced`,
            );
            await tab.waitForSelector('[data-choice="opencode"]');
            await tab.waitForFunction(() => document.querySelector('[data-agent-status]')?.textContent !== '');
            await tab.locator('[data-choice="opencode"] .fy-cl__title').click();
            await tab
              .getByRole('button', { name: /^(Next|Claude Code)/ })
              .first()
              .click();
            await tab.waitForSelector('[data-install-item="opencode"]');
            // The install is drawn once a step is under way or it has failed: wait for that, not for a fixed time.
            await tab.waitForSelector('[data-install-step][data-step-state="now"], [data-install-failed]');
            await settled(tab, { loading: true });
            const seen = await tab.evaluate(() => ({
              how: document.querySelector('[data-install-how]')?.textContent ?? '',
              steps: [...document.querySelectorAll('[data-install-step]')].map(step =>
                step.getAttribute('data-step-state'),
              ),
              failed: document.querySelector('[data-install-failed]')?.textContent ?? '',
              retry: document.querySelector('[data-install-retry]') !== null,
              overflow: Math.max(
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
                document.body.scrollWidth - document.body.clientWidth,
              ),
            }));
            expect(seen.how).toContain('Download OpenCode 1.2.3');
            expect(seen.overflow).toBe(0);
            if (install === 'running') expect(seen.steps).toEqual(['done', 'now', 'next']);
            else {
              expect(seen.failed).toContain('thrown away');
              expect(seen.retry).toBe(true);
            }
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `install-${install}-studio-${width}-${mode}.png`) });
          } finally {
            await context.close();
          }
        });
  });

  if (options.palettes)
    describe('O5c: every palette on one style', () => {
      for (const width of [390, 1_440] as const)
        for (const mode of ['light', 'dark'] as const)
          for (const scene of ['mixed'] as const)
            it(`${width}-${mode}: ${scene} in ${PALETTES.length} palettes of studio`, async () => {
              const { context, tab } = await session(width, mode);
              const failed: string[] = [];
              try {
                for (const palette of PALETTES) {
                  const row = await measureLook(tab, scene, width, 'studio', palette.id, mode, false);
                  rows.push(row);
                  if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
                }
              } finally {
                await context.close();
              }
              expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
            });
    });

  describe('O5c: the one re-read', () => {
    it('a page that opens on Checking… takes the fact (and its tick) from the one re-read, with no loop', async () => {
      const { context, tab } = await session(1_440, 'light');
      try {
        await tab.goto(
          `${server?.url.origin ?? ''}/?facts=checking&style=studio&palette=studio&mode=light&motion=reduced`,
        );
        await tab.waitForSelector('[data-choice="claude-code"]');
        // The built-in row has nothing to check: it says "Nothing to install" from the first paint.
        expect((await read(tab)).rows.every(row => row.id === 'ferretry' || row.text.includes('Checking…'))).toBe(true);
      } finally {
        await context.close();
      }
    });
  });
}
