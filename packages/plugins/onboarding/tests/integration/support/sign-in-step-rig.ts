/**
 * THE "SIGN IN TO YOUR AI TOOLS" STEP (onboarding O6b) in a real browser over fake data (`fixtures/sign-in-step-scene.tsx`: the REAL
 * `createSignInPanel` drawn by the REAL `FlowPage`, with Logins' REAL sign-in panels placed in the slots it mounts them in).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860, for three states of the page:
 *   - `ready`    both tools signed in (the page was shown, then both signed in): every row Ready, nothing to press but Next;
 *   - `one`      Claude is Ready, Codex needs a sign-in: its row is open with Sign in and Use an API key;
 *   - `signing`  Sign in pressed on Codex: its OWN flow (the real Logins panel) shows its link inside the row's detail;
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
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { PALETTES, STYLES } from '@ferretry/app';
import { SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import {
  actionsAttached,
  blockCentred,
  cells,
  onePrimary,
  sceneBuilder,
  settled,
  sharedChromium,
  textContrast,
  walkFocusRings,
} from '@ferretry/app/testing/browser';

/** The part of the matrix one file runs: the blocking file a few looks, the realworld file all of them (assertions are the same). */
export interface SignInStepOptions {
  /** The (width, scheme) pairs the "every style" matrices visit. */
  readonly pairs: readonly (readonly [number, 'light' | 'dark'])[];
  /** Style ids to draw; omitted: every style. */
  readonly styles?: readonly string[];
  /** Also run the three "every palette on one style" sweeps. */
  readonly palettes: boolean;
  /**
   * Sample the (look x width x scheme) grid with `cells()`: the first phone-light and the first desktop-dark row, so list the riskiest
   * style FIRST. Every state (scene) still runs; `FY_VISUAL_GRID=full` runs every row. The realworld file leaves it off.
   */
  readonly sample?: boolean;
  /** Which of the three matrices this file runs; omitted: all of them (a file over 30 s is split by this). */
  readonly parts?: readonly ('sign-in' | 'agy' | 'builtin')[];
}

/**
 * A press holds the block's top (`data-pinned`, use-step-frame-marks.ts) only when the block has been the same height for 400 ms, so whether a
 * scene's press holds it depends on how fast the runner got there: a held top reads "centred 0.747", a free one 0.4. The held top is
 * the design (the stepper tests own it); the O1 centring check measures the centred block. A window `resize` is the hook's own way to let
 * go of a held top, so the rig lets go before it measures and every run reads the same state.
 */
async function releaseHeldTop(tab: Page): Promise<void> {
  await tab.evaluate(
    () =>
      new Promise<void>(done => {
        window.dispatchEvent(new Event('resize'));
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

export function registerSignInStep(options: SignInStepOptions): void {
  const styleList = STYLES.filter(candidate => options.styles === undefined || options.styles.includes(candidate.id));

  setDefaultTimeout(240_000);

  const wants = (part: 'sign-in' | 'agy' | 'builtin'): boolean =>
    options.parts === undefined || options.parts.includes(part);
  /** The rows each (width, scheme) page walks: every listed look, or the sample of them (one look per cell). */
  const cellGroups = (() => {
    const rows = options.pairs.flatMap(([width, mode]) => styleList.map(look => ({ look, width, mode })));
    const picked = options.sample === true ? cells(rows, { sample: ['look'] }) : rows;
    const out: { width: number; mode: 'light' | 'dark'; looks: (typeof STYLES)[number][] }[] = [];
    for (const row of picked) {
      const found = out.find(group => group.width === row.width && group.mode === row.mode);
      if (found === undefined) out.push({ width: row.width, mode: row.mode, looks: [row.look] });
      else found.looks.push(row.look);
    }
    return out;
  })();

  const packageRoot = resolve(import.meta.dir, '../app');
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

  const SCENES = ['ready', 'one', 'signing'] as const;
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
      `${server?.url.origin ?? ''}/?state=${scene}&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
    );
    await tab.waitForSelector('[data-choice="claude-code"]');
    await tab.waitForSelector('[data-choice="codex"]');
    if (scene === 'ready') {
      // Both tools were signed out when the page was shown; a moment later the machine says both are signed in.
      await tab.waitForSelector('[data-choice="codex"] .fy-cl__pill[data-status="ready"]');
      await tab.waitForSelector('[data-choice="claude-code"] .fy-cl__pill[data-status="ready"]');
    }
    if (scene === 'signing') {
      await tab.locator('[data-sign-in-way="sign-in"]').click();
      await tab.waitForSelector('[data-sign-in-detail="codex"] [data-sign-in-steps]');
    }
    await settled(tab);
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
    await releaseHeldTop(tab);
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
    const statusOf = (id: string) => page.rows.find(row => row.id === id)?.status;
    if (scene === 'ready') {
      if (statusOf('claude-code') !== 'ready' || statusOf('codex') !== 'ready') fails.push('a row is not Ready');
      if (page.ways.length > 0) fails.push(`Ready rows still offer ${page.ways.join(',')}`);
    } else {
      if (statusOf('claude-code') !== 'ready') fails.push('Claude is not Ready');
      if (statusOf('codex') !== 'needs-sign-in')
        fails.push(`Codex is ${statusOf('codex') ?? 'missing'}, not needing a sign-in`);
    }
    if (scene === 'one' && page.ways.join(',') !== 'sign-in,key')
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

  if (wants('sign-in'))
    describe('O6b: the Sign in page, in every style, light and dark, at four widths', () => {
      for (const { width, mode, looks } of cellGroups)
        for (const scene of SCENES)
          it(`${width}-${mode}: ${scene} in ${looks.length} style(s)`, async () => {
            const { context, tab } = await session(width, mode);
            const failed: string[] = [];
            try {
              for (const entry of looks) {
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

  if (options.palettes && wants('sign-in'))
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

  // ── Antigravity: the row for a tool whose OWN CLI holds the machine's sign-in (install PR4b) ────────────────────────────────────────

  const AGY_SCENES = ['closed', 'pressed', 'codex', 'codex-pressed', 'driven'] as const;
  type AgyScene = (typeof AGY_SCENES)[number];
  const AGY_COMMAND = 'agy';

  const loadAgy = async (
    tab: Page,
    scene: AgyScene,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
  ): Promise<void> => {
    const state = scene === 'driven' ? 'agy-driven' : scene.startsWith('codex') ? 'agy-codex' : 'agy';
    await tab.goto(
      `${server?.url.origin ?? ''}/?state=${state}&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
    );
    await tab.waitForSelector('[data-choice="antigravity"]');
    if (scene === 'codex-pressed') await tab.locator('[data-choice="antigravity"]').click();
    if (scene === 'pressed' || scene === 'codex-pressed') {
      await tab.locator('[data-sign-in-detail="antigravity"] [data-sign-in-way="sign-in"]').click();
      // The daemon drives the sign-in, so the terminal steps are folded beneath it: this scene opens them.
      await tab.waitForSelector('[data-sign-in-terminal] > summary');
      await tab.locator('[data-sign-in-terminal] > summary').click();
      await tab.waitForSelector('[data-sign-in-command]');
    }
    if (scene === 'driven') {
      await tab.locator('[data-sign-in-detail="antigravity"] [data-sign-in-way="sign-in"]').click();
      await tab.locator('[data-antigravity-start]').click();
      await tab.waitForSelector('[data-antigravity-sign-in="awaiting-code"]');
    }
    await settled(tab);
  };

  /** One Antigravity look through every hard and soft check. */
  const measureAgy = async (
    tab: Page,
    scene: AgyScene,
    width: number,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
    loud: boolean,
  ): Promise<Row> => {
    await loadAgy(tab, scene, style, palette, mode);
    const fails: string[] = [];
    const warns: string[] = [];
    await releaseHeldTop(tab);
    const centre = await blockCentred(tab);
    const attached = await actionsAttached(tab);
    if (!centre.overflows) {
      const highest = scene.startsWith('codex') ? 0.6 : 0.52;
      if (centre.share < 0.3 || centre.share > highest) fails.push(`centred ${centre.share.toFixed(3)}`);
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

    const page = await tab.evaluate(() => {
      const code = document.querySelector<HTMLElement>('[data-sign-in-command]');
      const detail = document.querySelector<HTMLElement>('[data-sign-in-detail="antigravity"]');
      const copy = document.querySelector('[data-sign-in-machine] [data-onboarding-copy]');
      const codeBox = code?.getBoundingClientRect();
      const detailBox = detail?.getBoundingClientRect();
      return {
        rows: [...document.querySelectorAll<HTMLElement>('[data-choice]')].map(row => ({
          id: row.getAttribute('data-choice') ?? '',
          height: Math.round(row.getBoundingClientRect().height),
          pills: [...row.querySelectorAll('.fy-cl__pill')].map(pill => pill.textContent ?? ''),
          text: row.textContent ?? '',
        })),
        ways: [...document.querySelectorAll('[data-sign-in-detail="antigravity"] [data-sign-in-way]')].map(way =>
          way.getAttribute('data-sign-in-way'),
        ),
        command: code?.textContent ?? null,
        commandOverflow: code === null || code === undefined ? 0 : code.scrollWidth - code.clientWidth,
        commandInside:
          codeBox === undefined || detailBox === undefined
            ? true
            : codeBox.left >= detailBox.left - 1 && codeBox.right <= detailBox.right + 1,
        commandLines:
          code === null || code === undefined
            ? 0
            : Math.round((codeBox?.height ?? 0) / Number.parseFloat(getComputedStyle(code).lineHeight)),
        copyShown: copy !== null,
        copyBeside:
          copy === null || codeBox === undefined
            ? false
            : copy.getBoundingClientRect().left >= codeBox.right - 1 &&
              copy.getBoundingClientRect().right <= innerWidth,
        check: document.querySelector('[data-sign-in-check]') !== null,
        terminalSentence: (document.querySelector('[data-sign-in-machine]')?.textContent ?? '').includes(
          'open a terminal',
        ),
        phoneNote: (document.querySelector('[data-sign-in-phone]')?.textContent ?? '').includes(
          'From a phone: not yet',
        ),
        // The main text and the short name never carry a host path; only the closed "Show full command" does.
        hostPath: /\/home\/|\.ferretry|downloads/u.test(
          (() => {
            const shown = document.querySelector('[data-sign-in-machine]')?.cloneNode(true) as HTMLElement | undefined;
            for (const full of shown?.querySelectorAll('[data-sign-in-full]') ?? []) full.remove();
            return shown?.textContent ?? '';
          })(),
        ),
        fullCommandShown: document.querySelector('[data-sign-in-full] summary')?.textContent === 'Show full command',
      };
    });
    const expectedRows = scene.startsWith('codex') ? 2 : 1;
    if (page.rows.length !== expectedRows) fails.push(`${page.rows.length} rows, not ${expectedRows}`);
    const agy = page.rows.find(row => row.id === 'antigravity');
    if (agy === undefined) fails.push('no Antigravity row');
    else {
      if (!agy.text.includes('Ferretry stores nothing')) fails.push('the row does not say Ferretry stores nothing');
      if (agy.pills.length !== 1 || agy.pills[0] !== 'Sign in') fails.push(`pill ${agy.pills.join('|')}`);
      if (agy.height < 44 || agy.height > 400) fails.push(`the row is ${agy.height}px tall`);
    }
    if (page.ways.includes('key')) fails.push('the Antigravity row offers an API key');
    const pressed = scene === 'pressed' || scene === 'codex-pressed';
    if (scene === 'driven') {
      // The daemon drives the sign-in: Google's link and a code field come first, the terminal steps are folded beneath, no phone excuse.
      const driven = await tab.evaluate(() => ({
        link: document.querySelector<HTMLAnchorElement>('[data-antigravity-link]')?.href ?? null,
        field: document.querySelector<HTMLInputElement>('#antigravity-code')?.type ?? null,
        folded: document.querySelector<HTMLDetailsElement>('[data-sign-in-terminal]')?.open === false,
        phone: document.querySelector('[data-sign-in-phone]') !== null,
        send: document.querySelector('[data-antigravity-send]') !== null,
        cancel: document.querySelector('[data-antigravity-cancel]') !== null,
      }));
      if (driven.link === null || !driven.link.startsWith('https://accounts.google.com/')) fails.push('no Google link');
      if (driven.field !== 'password') fails.push('no masked code field');
      if (!driven.folded) fails.push('the terminal steps are not folded beneath it');
      if (driven.phone) fails.push('the phone excuse is still shown');
      if (!driven.send || !driven.cancel) fails.push('Finish sign-in or Cancel is missing');
    } else if (pressed) {
      const expected = AGY_COMMAND;
      if (page.command !== expected) fails.push(`the command is ${page.command ?? 'missing'}`);
      if (!page.copyShown || !page.copyBeside) fails.push('the Copy button is missing or not beside the command');
      if (!page.check) fails.push('no Check again');
      if (!page.terminalSentence) fails.push('no "open a terminal" sentence');
      if (page.phoneNote) fails.push('the "From a phone" excuse is still shown beside a driven sign-in');
      if (page.hostPath) fails.push('a path on the host is shown in the main text');
      if (!page.fullCommandShown) fails.push('no "Show full command" for the pinned copy');
      if (page.commandOverflow > 0) fails.push(`the command overflows its box by ${page.commandOverflow}px`);
      if (!page.commandInside) fails.push('the command box leaves the row');
    } else if (page.command !== null) fails.push('a command is shown before the press');

    const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
    if (text.checked < 3) fails.push(`contrast measured only ${text.checked} text runs`);
    for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
    const walk = await walkFocusRings(tab);
    for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
    for (const line of walk.violations)
      if (!(centre.overflows && line.endsWith('on its bottom'))) fails.push(`focus ring clipped: ${line}`);
    if (walk.stops.length < 1) fails.push(`the keyboard reached ${walk.stops.length} controls`);
    return { style, palette, mode, width, scene: `agy-${scene}`, fails, warns };
  };

  if (wants('agy'))
    describe('Antigravity row: the Sign in page, in every style, light and dark, at four widths', () => {
      for (const { width, mode, looks } of cellGroups)
        for (const scene of AGY_SCENES)
          it(`${width}-${mode}: ${scene} in ${looks.length} style(s)`, async () => {
            const { context, tab } = await session(width, mode);
            const failed: string[] = [];
            try {
              for (const entry of looks) {
                const row = await measureAgy(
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
                  await tab.screenshot({ path: join(shotsDir, `agy-${scene}-${entry.id}-${width}-${mode}.png`) });
              }
            } finally {
              await context.close();
            }
            expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
          });
    });

  if (options.palettes && wants('agy'))
    describe('Antigravity row: every palette on one style', () => {
      for (const width of [390, 1_440] as const)
        for (const mode of ['light', 'dark'] as const)
          it(`${width}-${mode}: the pressed row in ${PALETTES.length} palettes of studio`, async () => {
            const { context, tab } = await session(width, mode);
            const failed: string[] = [];
            try {
              for (const palette of PALETTES) {
                const row = await measureAgy(tab, 'pressed', width, 'studio', palette.id, mode, false);
                rows.push(row);
                if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
              }
            } finally {
              await context.close();
            }
            expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
          });
    });

  // ── The built-in Ferretry row: keys only, and the subscription sentence (PR K3) ──────────────────────────────────────────────────────

  const BUILTIN_SCENES = ['alone', 'key', 'beside'] as const;
  type BuiltinScene = (typeof BUILTIN_SCENES)[number];

  const loadBuiltin = async (
    tab: Page,
    scene: BuiltinScene,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
  ): Promise<void> => {
    await tab.goto(
      `${server?.url.origin ?? ''}/?state=${scene === 'beside' ? 'builtin-claude' : 'builtin'}&style=${style}&palette=${palette}&mode=${mode}&motion=reduced`,
    );
    await tab.waitForSelector('[data-choice="ferretry"]');
    if (scene === 'key') {
      await tab.locator('[data-sign-in-detail="ferretry"] [data-sign-in-way="key"]').click();
      await tab.waitForSelector('[data-sign-in-builtin-keys]');
    }
    await settled(tab);
  };

  /** One built-in-row look through every hard and soft check. */
  const measureBuiltin = async (
    tab: Page,
    scene: BuiltinScene,
    width: number,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
    loud: boolean,
  ): Promise<Row> => {
    await loadBuiltin(tab, scene, style, palette, mode);
    const fails: string[] = [];
    const warns: string[] = [];
    await releaseHeldTop(tab);
    const centre = await blockCentred(tab);
    const attached = await actionsAttached(tab);
    if (!centre.overflows) {
      if (centre.share < 0.3 || centre.share > 0.6) fails.push(`centred ${centre.share.toFixed(3)}`);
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

    const page = await tab.evaluate(() => {
      const sentence = document.querySelector<HTMLElement>('[data-sign-in-refusal]');
      const box = sentence?.getBoundingClientRect();
      return {
        rows: [...document.querySelectorAll<HTMLElement>('[data-choice]')].map(row => ({
          id: row.getAttribute('data-choice') ?? '',
          height: Math.round(row.getBoundingClientRect().height),
          pills: [...row.querySelectorAll('.fy-cl__pill')].map(pill => pill.textContent ?? ''),
          text: row.textContent ?? '',
        })),
        ways: [...document.querySelectorAll('[data-sign-in-detail="ferretry"] [data-sign-in-way]')].map(way =>
          way.getAttribute('data-sign-in-way'),
        ),
        sentence: sentence?.textContent ?? null,
        sentenceInside: box === undefined || (box.left >= 0 && box.right <= document.documentElement.clientWidth),
        keysHint: document.querySelector('[data-sign-in-builtin-keys]') !== null,
        subscriptionButtons: document.querySelectorAll('[data-sign-in-way="sign-in"]').length,
      };
    });
    const expectedRows = scene === 'beside' ? 2 : 1;
    if (page.rows.length !== expectedRows) fails.push(`${page.rows.length} rows, not ${expectedRows}`);
    const builtin = page.rows.find(row => row.id === 'ferretry');
    if (builtin === undefined) fails.push('no built-in Ferretry row');
    else {
      if (!builtin.text.includes('Ferretry (built in)')) fails.push('the row is not named Ferretry (built in)');
      if (builtin.pills.length !== 1) fails.push(`${builtin.pills.length} pills`);
      if (builtin.height < 44) fails.push(`the row is ${builtin.height}px tall`);
    }
    if (page.subscriptionButtons > 0) fails.push('a subscription Sign in button is offered');
    if (scene === 'key' ? page.ways.join(',') !== '' : page.ways.join(',') !== 'key')
      fails.push(`the built-in row offers ${page.ways.join(',') || 'nothing'}`);
    if (page.sentence !== SUBSCRIPTION_REFUSAL) fails.push(`the sentence is ${page.sentence ?? 'missing'}`);
    if (!page.sentenceInside) fails.push('the sentence runs off the screen');
    if (page.keysHint !== (scene === 'key')) fails.push(`the keys hint is ${page.keysHint ? 'shown' : 'missing'}`);

    const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
    if (text.checked < 3) fails.push(`contrast measured only ${text.checked} text runs`);
    for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
    const walk = await walkFocusRings(tab);
    for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
    for (const line of walk.violations)
      if (!(centre.overflows && line.endsWith('on its bottom'))) fails.push(`focus ring clipped: ${line}`);
    if (walk.stops.length < 1) fails.push(`the keyboard reached ${walk.stops.length} controls`);
    return { style, palette, mode, width, scene: `builtin-${scene}`, fails, warns };
  };

  if (wants('builtin'))
    describe('Built-in row: the Sign in page, in every style, light and dark, at four widths', () => {
      for (const { width, mode, looks } of cellGroups)
        for (const scene of BUILTIN_SCENES)
          it(`${width}-${mode}: ${scene} in ${looks.length} style(s)`, async () => {
            const { context, tab } = await session(width, mode);
            const failed: string[] = [];
            try {
              for (const entry of looks) {
                const row = await measureBuiltin(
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
                  await tab.screenshot({ path: join(shotsDir, `builtin-${scene}-${entry.id}-${width}-${mode}.png`) });
              }
            } finally {
              await context.close();
            }
            expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
          });
    });

  if (options.palettes && wants('builtin'))
    describe('Built-in row: every palette on one style', () => {
      for (const width of [390, 1_440] as const)
        for (const mode of ['light', 'dark'] as const)
          it(`${width}-${mode}: the row in ${PALETTES.length} palettes of studio`, async () => {
            const { context, tab } = await session(width, mode);
            const failed: string[] = [];
            try {
              for (const palette of PALETTES) {
                const row = await measureBuiltin(tab, 'alone', width, 'studio', palette.id, mode, false);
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
